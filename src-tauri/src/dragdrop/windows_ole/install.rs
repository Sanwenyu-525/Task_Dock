//! 桥接状态、窗口槽位与安装。

use super::*;

pub(crate) struct Bridge {
    pub(crate) app: AppHandle,
    pub(crate) label: String,
    pub(crate) state: Arc<DragDropState>,
    /// 顶层窗口句柄的原始值：HWND 是裸指针、不实现 Send，静态桥只能存数值，
    /// 使用时再重建 `HWND`。坐标换算以它为锚点。
    hwnd_raw: isize,
}

pub(crate) static BRIDGE: LazyLock<Mutex<Option<Bridge>>> = LazyLock::new(|| Mutex::new(None));

/// 当前拖拽会话的探测结果（`enter` 算一次，`over` 复用，`drop`/`leave` 清空）。
pub(crate) struct Session {
    pub(crate) probe: DragProbe,
    pub(crate) last_over: Option<Instant>,
}

pub(crate) static SESSION: LazyLock<Mutex<Option<Session>>> = LazyLock::new(|| Mutex::new(None));

/// 原生桥是否已安装（供诊断与前端降级提示）。
pub fn bridge_active() -> bool {
    INSTALLED.load(Ordering::SeqCst) > 0
}

/// 成功接管 `IDropTarget` 的窗口数（含 WebView 子窗口）。
///
/// 这个数字是「桥是否真的盖住鼠标下的窗口」的唯一运行时证据：
/// 只接管顶层窗口时，WebView 子窗口仍由 wry 那个只认路径的处理器接管。
pub fn installed_windows() -> usize {
    INSTALLED.load(Ordering::SeqCst)
}

/// 注册失败的窗口数（`installed_windows() > 0 && failed_windows() > 0` 即部分接管）。
pub fn failed_windows() -> usize {
    FAILED.load(Ordering::SeqCst)
}

pub(crate) fn bridge() -> Option<(AppHandle, String, Arc<DragDropState>, isize)> {
    let guard = BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .as_ref()
        .map(|b| (b.app.clone(), b.label.clone(), b.state.clone(), b.hwnd_raw))
}

pub(crate) fn point_of(hwnd: HWND, pt: &POINTL) -> Option<PointPx> {
    let mut p = POINT { x: pt.x, y: pt.y };
    // ScreenToClient 返回 BOOL：失败时宁可没有坐标，也不臆造 (0,0)。
    if !unsafe { ScreenToClient(hwnd, &mut p) }.as_bool() {
        return None;
    }
    Some(PointPx { x: p.x, y: p.y })
}

/// 安装结果：**分别**记录真实接管情况。
///
/// 只返回「装了几个窗口」不够：顶层成功、WebView 子窗口全失败时，鼠标下命中的
/// 仍是 wry 的路径专用处理器。失败数必须单独暴露，不能把「部分接管」说成成功。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct InstallReport {
    pub total: usize,
    pub installed: usize,
    pub failed: usize,
    /// 首次注册失败、重试后成功的窗口数。
    pub recovered: usize,
    /// 顶层窗口是否被本桥接管。
    pub top_level_ok: bool,
}

impl InstallReport {
    /// 部分接管：有窗口成功、也有窗口失败。
    pub fn partial(&self) -> bool {
        self.installed > 0 && self.failed > 0
    }
}

/// 一个待接管的窗口。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TargetSlot {
    pub(crate) hwnd: HWND,
    pub(crate) top_level: bool,
}

/// 顶层窗口 + 全部子窗口（顶层在首位）。
///
/// WebView2 会在导航/加载过程中创建子窗口，所以每次安装都重新枚举，
/// 不使用缓存。
pub(crate) fn collect_targets(hwnd: HWND) -> Vec<TargetSlot> {
    let mut slots = vec![TargetSlot {
        hwnd,
        top_level: true,
    }];
    let mut collected: Vec<HWND> = Vec::new();
    unsafe {
        let ptr = &mut collected as *mut Vec<HWND>;
        let _ = EnumChildWindows(Some(hwnd), Some(enum_child), LPARAM(ptr as isize));
    }
    for child in collected {
        if child == hwnd {
            continue;
        }
        slots.push(TargetSlot {
            hwnd: child,
            top_level: false,
        });
    }
    slots
}

/// 逐槽注册（纯逻辑，注册动作由调用方注入，便于测试失败分支）。
///
/// 失败后重试一次：真实环境里最常见的失败是「刚撤销/刚创建」的时序竞争。
/// 重试仍失败则如实计入 `failed`——绝不把失败窗口算进 `installed`。
/// OLE 没有「取回上一个处理器」的 API，因此撤销后无法恢复 wry 的对象；
/// 这一点是平台限制，只能在报告与诊断中如实说明，不能声称 fail-safe。
pub(crate) fn install_slots(
    slots: &[TargetSlot],
    mut register: impl FnMut(&TargetSlot) -> Result<(), String>,
) -> (InstallReport, Option<String>) {
    let mut report = InstallReport {
        total: slots.len(),
        ..Default::default()
    };
    let mut last_error: Option<String> = None;
    for slot in slots {
        match register(slot) {
            Ok(()) => {
                report.installed += 1;
                if slot.top_level {
                    report.top_level_ok = true;
                }
            }
            Err(_first) => match register(slot) {
                Ok(()) => {
                    report.installed += 1;
                    report.recovered += 1;
                    if slot.top_level {
                        report.top_level_ok = true;
                    }
                }
                Err(second) => {
                    report.failed += 1;
                    last_error = Some(second);
                }
            },
        }
    }
    (report, last_error)
}

/// 安装原生接收桥：接管顶层窗口与全部子窗口的 `IDropTarget`。
///
/// 返回逐窗口的真实接管结果。全部失败时把桥状态还原为「未安装」并返回错误；
/// 部分失败时桥仍然可用，但会写一条 `DRAG_NATIVE_BRIDGE_PARTIAL` 诊断并暴露
/// 失败窗口数。
///
/// **平台限制**：接管必须先撤销原处理器，注册失败的窗口无法恢复 wry 的处理器
/// （OLE 没有取回 API）。因此这里不声称 fail-safe，只保证：重试一次、如实计数、
/// 不把失败窗口算作成功、不释放撤销失败的接口对象。
///
/// 重复安装是安全的：先撤销上一次的注册（OLE 每窗口只允许一个 drop target）。
pub fn install(
    app: &AppHandle,
    label: &str,
    hwnd: isize,
    state: Arc<DragDropState>,
) -> Result<InstallReport, String> {
    let hwnd = HWND(hwnd as *mut core::ffi::c_void);
    // 重复安装：先撤干净，否则 RegisterDragDrop 会因为已有处理器而全部失败。
    uninstall_registered();
    {
        let mut guard = BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(Bridge {
            app: app.clone(),
            label: label.to_string(),
            state,
            hwnd_raw: hwnd.0 as isize,
        });
    }

    let slots = collect_targets(hwnd);
    let mut registered: Vec<(HWND, IDropTarget)> = Vec::new();
    let (report, last_error) = install_slots(&slots, |slot| {
        let target: IDropTarget = BridgeTarget.into();
        // 撤销 wry 或其他组件的处理器；撤销失败说明本来就没注册，继续即可。
        let revoked = unsafe { RevokeDragDrop(slot.hwnd) };
        match unsafe { RegisterDragDrop(slot.hwnd, &target) } {
            Ok(()) => {
                registered.push((slot.hwnd, target));
                // 不记录 HWND：句柄属于运行时身份，匿名诊断只需层级与计数。
                tracing::debug!(
                    top_level = slot.top_level,
                    revoked = revoked.is_ok(),
                    "拖入接收已挂接"
                );
                Ok(())
            }
            Err(e) => Err(format!("{e}")),
        }
    });

    INSTALLED.store(report.installed, Ordering::SeqCst);
    FAILED.store(report.failed, Ordering::SeqCst);
    if report.installed == 0 {
        *BRIDGE.lock().unwrap_or_else(|e| e.into_inner()) = None;
        return Err(last_error.unwrap_or_else(|| "没有可注册的窗口".into()));
    }
    TARGETS.with(|list| list.borrow_mut().extend(registered));
    if report.partial() {
        report_install_partial(&report);
    }
    Ok(report)
}

/// 撤销本进程登记过的全部拖入接管（只在安装线程/主线程调用）。
///
/// 幂等：列表里的项撤销成功后即被移除；撤销失败的项保留，避免在可能仍被
/// COM 引用的窗口上释放接口。`uninstall_registered` 不会触碰 `BRIDGE`，
/// 供 `install` 的重复安装复用。
pub(crate) fn uninstall_registered() {
    TARGETS.with(|list| {
        let mut list = list.borrow_mut();
        // retain 的谓词返回 true 表示「保留」：只有撤销失败才保留。
        list.retain(|(hwnd, _)| unsafe { RevokeDragDrop(*hwnd) }.is_err());
    });
    INSTALLED.store(0, Ordering::SeqCst);
    FAILED.store(0, Ordering::SeqCst);
}

/// 窗口销毁/程序退出时解除接管。
///
/// 关闭程序本身会由系统回收注册；这里显式撤销是为了「窗口销毁后在进程内
/// 重建」的场景不留下指向已销毁窗口的注册。对已销毁句柄调用只会返回
/// `DRAGDROP_E_INVALIDHWND`，不会崩溃。
pub fn uninstall() {
    uninstall_registered();
    *BRIDGE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

unsafe extern "system" fn enum_child(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let list = &mut *(lparam.0 as *mut Vec<HWND>);
    list.push(hwnd);
    // 继续枚举：漏掉一个子窗口就等于漏掉一条拖入通道。
    BOOL(1)
}
