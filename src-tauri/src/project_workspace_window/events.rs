//! 窗口事件、失焦收起与前台探测。

use super::*;

/// 失焦后延迟复核的等待：让最小化/任务栏动作先稳定下来，避免把「用户自己最小化」
/// 误判成「点击窗口外」而重复收起（见 `attach_events` 的 `Focused(false)` 分支）。
pub(crate) const COLLAPSE_ON_BLUR_DELAY: Duration = Duration::from_millis(120);

/// 工作台关闭探测事件：`CloseRequested` 后由 Rust 发给工作台前端，载荷 `{ seq }`。
///
/// 为什么需要它（2026-12-26，dev server 退出后窗口关不掉）：工作台注册过
/// `onCloseRequested` 后，Tauri 2 的 Rust 侧看到 JS 监听就对每次 `CloseRequested`
/// 无条件 `prevent_close()`，把放行交给 JS 调 `destroy()`；而监听注册只在窗口销毁时
/// 清理，页面重新加载（例如 dev server 退出后刷新到错误页）或 WebView 崩溃/卡死时
/// 页面里已没有 JS 能放行，窗口就永远关不掉，只能结束进程。前端收到探测立刻回执
/// `workbench_close_probe_ack`；超时没有回执就由 Rust 直接销毁窗口兜底。
pub(crate) const EVENT_WORKBENCH_CLOSE_PROBE: &str = "workbench-close-probe";

/// 探测等待上限：前端收到事件后在事件循环里同步回执，正常在毫秒级；
/// 给足主线程繁忙的余量，又让无响应页面在数秒内可被关闭。
pub(crate) const CLOSE_PROBE_TIMEOUT: Duration = Duration::from_millis(2500);

static CLOSE_PROBE_SEQ: AtomicU64 = AtomicU64::new(0);
static CLOSE_PROBE_ACK: AtomicU64 = AtomicU64::new(0);

/// 记录前端对关闭探测的回执（递增序号；迟到的旧回执不会让后续探测误判存活）。
pub(crate) fn note_close_probe_ack(seq: u64) {
    CLOSE_PROBE_ACK.fetch_max(seq, Ordering::SeqCst);
}

/// 发起一次关闭探测并启动兜底计时。
///
/// 前端回执到 `seq` ⇒ 页面 JS 仍活着，关闭的放行/拦截继续由关闭协调器负责；
/// 超时仍未回执 ⇒ 直接销毁同一句柄的窗口（重新创建的窗口句柄不同，不误伤）。
fn arm_close_probe_fallback(app: &AppHandle, hwnd: Option<isize>, seq: u64) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(CLOSE_PROBE_TIMEOUT);
        if CLOSE_PROBE_ACK.load(Ordering::SeqCst) >= seq {
            return;
        }
        tracing::warn!(
            label = WINDOW_LABEL,
            seq,
            "WORKBENCH_CLOSE_FRONTEND_UNRESPONSIVE"
        );
        crate::diagnostics::event(
            crate::diagnostics::DiagLevel::Warn,
            "workbench",
            "window-close",
            "frontend-unresponsive",
        )
        .window(WINDOW_LABEL)
        .message("WORKBENCH_CLOSE_FRONTEND_UNRESPONSIVE".to_string())
        .emit();
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(w) = app_for_main.get_webview_window(WINDOW_LABEL) else {
                return;
            };
            if let (Some(expected), Ok(current)) = (hwnd, w.hwnd()) {
                if expected != current.0 as isize {
                    return;
                }
            }
            let _ = w.destroy();
        });
    });
}

pub(crate) fn attach_events(app: &AppHandle, win: &WebviewWindow) {
    let app = app.clone();
    let w = win.clone();
    // 失焦收起（见下方 `Focused` 分支）：只有真正拿到过焦点的窗口才参与判定。
    // 窗口以 `visible(false)` 创建，揭示时若前台被其他应用占着，会直接收到一次
    // `Focused(false)`——那不是用户在窗口外点击，不能把刚揭示的窗口收起。
    let was_focused = Arc::new(AtomicBool::new(false));
    // 这次聚焦持续了多久：启动揭示的瞬时激活不算「用户进入了工作台」。
    let focused_at_ms = Arc::new(AtomicU64::new(0));
    win.on_window_event(move |event| match event {
        tauri::WindowEvent::Focused(true) => {
            was_focused.store(true, Ordering::SeqCst);
            focused_at_ms.store(mono_ms(), Ordering::SeqCst);
        }
        // 未置顶 = 浮层语义：点击窗口外（前台换到别的进程）即收起；置顶 = 常驻最前。
        // 收起用最小化而不是 `hide()`：任务栏按钮与 Alt-Tab 身份都保留，点任务栏即可回来，
        // 不会出现「窗口从任务栏消失、只能靠托盘找」的失联状态。
        // 复核放在 120ms 之后（主线程）：最小化/任务栏动作会**先失焦**再改窗口状态，
        // 前台句柄也可能晚一拍才更新；立即收起会把「最小化」变成「已经最小化」的重复判定。
        tauri::WindowEvent::Focused(false) => {
            if !was_focused.swap(false, Ordering::SeqCst) {
                return;
            }
            // 只持续了一瞬的聚焦是揭示过程被前台锁打断，不是「用户点到别处」。
            // 必须在这里就判掉：否则刚显示的窗口会在 120ms 后被自己最小化。
            let focused_for_ms = mono_ms().saturating_sub(focused_at_ms.load(Ordering::SeqCst));
            if focused_for_ms < COLLAPSE_MIN_FOCUS_MS {
                return;
            }
            if w.is_always_on_top().unwrap_or(false) {
                return;
            }
            // 线程里只带 `AppHandle`，窗口在主线程按 label 重新取（不跨线程移动窗口对象）。
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(COLLAPSE_ON_BLUR_DELAY);
                let app_for_main = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let w = match app_for_main.get_webview_window(WINDOW_LABEL) {
                        Some(w) => w,
                        // 窗口已被关闭/销毁：没有可收起的对象。
                        None => return,
                    };
                    // 判定拆成纯函数（`decide_blur_collapse`）：窗口自身状态 + 前台窗口分类。
                    // 已重新聚焦 / 已被最小化 / 期间被置顶 / 已不可见都不是「点击窗口外」；
                    // 前台是本进程窗口（原生对话框、快速捕获、右键菜单、通知）或外部
                    // 临时浮层（截图工具覆盖层、系统浮出面板）也不是用户主动离开工作台。
                    let probe = foreground_probe();
                    let decision = decide_blur_collapse(
                        probe.as_ref(),
                        w.is_focused().unwrap_or(false),
                        w.is_minimized().unwrap_or(false),
                        w.is_always_on_top().unwrap_or(false),
                        w.is_visible().unwrap_or(false),
                    );
                    log_blur_decision(decision, probe.as_ref());
                    if decision == BlurCollapseDecision::Minimize {
                        // 最小化到任务栏：任务栏按钮保留，点按钮即可回来（不像 `hide()` 那样断掉入口）。
                        let _ = w.minimize();
                    }
                });
            });
        }
        tauri::WindowEvent::CloseRequested { api, .. } => {
            // 关闭策略（2026-11-22）：`window_close_behavior = quit_app` 时，
            // 工作台的关闭入口（自绘 X 经前端 quitApp 命令、Alt+F4 经本事件）
            // 统一转入 request_exit：prevent_close 后由退出握手（app-before-exit
            // 正文保存 + 管线排空）完成收尾，保存失败会取消退出并广播
            // app-exit-blocked。前端关闭协调器在该模式下不拦截（见
            // workbenchCloseGuard 的 `isQuitExit`），两条入口不会互相竞争。
            if app
                .try_state::<Arc<Db>>()
                .map(|db| crate::commands::settings::window_close_behavior_is_quit(db.inner()))
                .unwrap_or(false)
            {
                api.prevent_close();
                tracing::info!(label = WINDOW_LABEL, "CLOSE_REQUESTED_QUIT_APP");
                crate::diagnostics::event(
                    crate::diagnostics::DiagLevel::Info,
                    "workbench",
                    "window-close",
                    "requested-quit-app",
                )
                .window(WINDOW_LABEL)
                .message("CLOSE_REQUESTED_QUIT_APP".to_string())
                .emit();
                crate::request_exit(&app);
                return;
            }
            // 关闭按钮 / Alt+F4：保存几何后正常销毁；不在这里 prevent_close。
            // 正文保存门禁由 WorkbenchShell 的 onCloseRequested 前端握手负责：
            // 有脏稿时同步 preventDefault → await flush → 成功后才二次 close；
            // 失败保持窗口。Rust 若同时 prevent_close 会与前端二次 close 竞争。
            //
            // 关闭专项诊断（2026-11-19）：终端 tracing 是主证据，四段日志用来区分
            // 「按钮没触发 close」、「触发但几何快照/落库卡住」、「销毁事件未到」。
            // Alt+F4 与自绘按钮共用本事件，两者都会走到这里。
            //
            // 顺序约束（P0）：快照只做 Win32 查询 + 内存判断，**不在主线程写库**；
            // 落库交给后台线程，最多等 CLOSE_GEOMETRY_WAIT 就放行销毁。
            tracing::info!(label = WINDOW_LABEL, "CLOSE_REQUESTED");
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Info,
                "workbench",
                "window-close",
                "requested",
            )
            .window(WINDOW_LABEL)
            .message("CLOSE_REQUESTED".to_string())
            .emit();

            // 前端存活探测与兜底销毁（2026-12-26，见 EVENT_WORKBENCH_CLOSE_PROBE）：
            // 注册过 onCloseRequested 后 Tauri 会因 JS 监听自动 prevent_close；
            // 页面已不在（dev server 退出后刷新到错误页 / WebView 崩溃）时前端
            // 无法回执，超时后直接销毁窗口，避免只能结束进程。
            let probe_seq = CLOSE_PROBE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
            let _ = app.emit_to(
                WINDOW_LABEL,
                EVENT_WORKBENCH_CLOSE_PROBE,
                serde_json::json!({ "seq": probe_seq }),
            );
            let window_hwnd = w.hwnd().ok().map(|h| h.0 as isize);
            arm_close_probe_fallback(&app, window_hwnd, probe_seq);

            let snapshot_started = Instant::now();
            tracing::info!(label = WINDOW_LABEL, "CLOSE_GEOMETRY_SNAPSHOT_STARTED");
            // 先通知诊断中心（非阻塞入队），再取快照：即使快照异常也能留下起点。
            let snapshot = resolve_geometry_snapshot(&app, &w);
            tracing::info!(
                label = WINDOW_LABEL,
                duration_ms = snapshot_started.elapsed().as_millis() as u64,
                has_geometry = snapshot.is_some(),
                "CLOSE_GEOMETRY_SNAPSHOT_COMPLETED"
            );

            let Some(geometry) = snapshot else {
                tracing::warn!(label = WINDOW_LABEL, "CLOSE_GEOMETRY_PERSIST_SKIPPED");
                crate::diagnostics::event(
                    crate::diagnostics::DiagLevel::Warn,
                    "workbench",
                    "window-close",
                    "geometry-unavailable",
                )
                .window(WINDOW_LABEL)
                .message("CLOSE_GEOMETRY_PERSIST_SKIPPED".to_string())
                .emit();
                return;
            };

            let persist_started = Instant::now();
            tracing::info!(label = WINDOW_LABEL, "CLOSE_GEOMETRY_PERSIST_STARTED");
            match app.try_state::<Arc<Db>>() {
                Some(db) => {
                    ensure_geometry_writer(db.inner().clone());
                    let revision = stage_geometry(geometry);
                    let drained = wait_geometry_drain(CLOSE_GEOMETRY_WAIT);
                    let duration_ms = persist_started.elapsed().as_millis() as u64;
                    if drained {
                        tracing::info!(
                            label = WINDOW_LABEL,
                            duration_ms,
                            revision,
                            "CLOSE_GEOMETRY_PERSIST_COMPLETED"
                        );
                        crate::diagnostics::event(
                            crate::diagnostics::DiagLevel::Info,
                            "workbench",
                            "window-close",
                            "geometry-persisted",
                        )
                        .window(WINDOW_LABEL)
                        .message("CLOSE_GEOMETRY_PERSIST_COMPLETED".to_string())
                        .metadata("durationMs", serde_json::json!(duration_ms))
                        .emit();
                    } else if let Some(error) = geometry_last_error() {
                        // 真失败：写入线程报错且队列仍未清空。数据仍在内存里，
                        // 但必须如实记录，不能把「没写进去」说成完成。
                        tracing::warn!(
                            label = WINDOW_LABEL,
                            duration_ms,
                            revision,
                            error = %error,
                            "CLOSE_GEOMETRY_PERSIST_FAILED"
                        );
                        crate::diagnostics::event(
                            crate::diagnostics::DiagLevel::Warn,
                            "workbench",
                            "window-close",
                            "geometry-persist-failed",
                        )
                        .window(WINDOW_LABEL)
                        .message("CLOSE_GEOMETRY_PERSIST_FAILED".to_string())
                        .metadata("durationMs", serde_json::json!(duration_ms))
                        .emit();
                    } else {
                        // 排队未完成：不是失败，后台继续写；关窗不被它拖住。
                        tracing::warn!(
                            label = WINDOW_LABEL,
                            duration_ms,
                            revision,
                            "CLOSE_GEOMETRY_PERSIST_DEFERRED"
                        );
                    }
                }
                None => {
                    tracing::warn!(label = WINDOW_LABEL, "CLOSE_GEOMETRY_PERSIST_FAILED");
                    crate::diagnostics::event(
                        crate::diagnostics::DiagLevel::Warn,
                        "workbench",
                        "window-close",
                        "geometry-persist-failed",
                    )
                    .window(WINDOW_LABEL)
                    .message("CLOSE_GEOMETRY_PERSIST_FAILED".to_string())
                    .emit();
                }
            }
        }
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
            save_geometry(&app, &w, false);
            // 尺寸/DPI/最大化状态变化后按新的物理像素重算区域，否则区域会停在
            // 旧尺寸上把内容裁掉（主窗同样契约，见 `window_shape::apply`）。
            let _ = sync_workbench_frame(&w);
        }
        tauri::WindowEvent::Destroyed => {
            // 关闭专项诊断：CLOSE_REQUESTED 之后是否真的走到销毁（含 Alt+F4 对照）。
            tracing::info!(label = WINDOW_LABEL, "WINDOW_DESTROYED");
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Info,
                "workbench",
                "window-close",
                "destroyed",
            )
            .window(WINDOW_LABEL)
            .message("WINDOW_DESTROYED".to_string())
            .emit();
            // 工作台专属状态必须随窗口销毁一起清掉：否则下次创建（或句柄被系统
            // 复用时）会命中旧几何指纹/旧区域缓存，新窗口停在上一轮的裁剪形状上。
            reset_workbench_frame_state();
            if let Ok(h) = w.hwnd() {
                crate::window_shape::forget_window(h.0 as isize);
                crate::window_shadow::detach(h.0 as isize);
            }
            // 窗口销毁后不再有待兑现的启动揭示（避免 watchdog 对已销毁窗口 show）。
            STARTUP_REVEAL.store(false, Ordering::SeqCst);
            // 窗口销毁后队列里的请求已无接收方：逐个以 cancelled 收敛，
            // 调用方不会永久停在 pending；同时避免下次打开执行过期导航。
            for request in drain_workbench_nav_requests() {
                emit_nav_ack_event(
                    &app,
                    request.request_id,
                    ACK_STATUS_CANCELLED,
                    Some("工作台窗口已关闭，导航已取消".to_string()),
                );
            }
            if let Some(main) = app.get_webview_window(MAIN_LABEL) {
                let _ = main.emit(EVENT_WINDOW_CLOSED, ());
            }
        }
        _ => {}
    });
}

// ── 失焦收起判定（纯函数）──────────────────────────────────────────────
//
// 背景（2026-11-29，Snipaste 截图期间工作台被最小化到任务栏）：
// 「点击窗口外即收起」原先只区分「前台是否本进程」。截图工具的**临时覆盖层**
//（截图期间全屏置顶，Ctrl+C / Esc 结束时销毁）属于别的进程，被误判成
//「用户离开了工作台」：工作台在覆盖层背后被最小化，截图结束才暴露出来。
// 鼠标可能根本没有点过工作台外面——用户只是在截屏。
//
// 判定改为组合识别：窗口自身状态（复核时已重新获焦/已最小化/期间置顶/已不可见）
// 优先；其后按前台窗口的**进程身份 + 扩展样式 + 覆盖范围**区分「用户真的去了别处」
// 与「临时浮层 / 自身窗口」。真实外部交互语义不变：点击桌面、任务栏或普通应用窗口
// 仍然收起。
//
// Windows 平台限制（如实记录）：失焦瞬间无法确定浮层会驻留多久，因此只有
// **铺满整块显示器**的覆盖层（截图选区层、录屏/投屏全屏层）按浮层保持；任务栏
// （实测 Shell_TrayWnd 为 TOOLWINDOW+TOPMOST，0x88）与置顶小窗（截图贴图、画中画）
// 不满足覆盖条件，仍按「点击窗口外」收起。浮层关闭后前台通常回到工作台，窗口
// 重新获焦并重新武装判定。若真实 Snipaste 覆盖层不属于下列任一形态（待授权
// 验证），分类型需按实测收紧。

/// 前台窗口元数据：进程身份 + 扩展样式位 + 覆盖范围。
#[derive(Debug, Clone)]
pub struct ForegroundProbe {
    pub hwnd: isize,
    pub pid: u32,
    pub own_process: bool,
    pub exe: String,
    pub class_name: String,
    pub ex_toolwindow: bool,
    pub ex_noactivate: bool,
    pub ex_layered: bool,
    pub ex_topmost: bool,
    /// UWP 挂起等系统「隐身」窗口：不可交互。
    pub cloaked: bool,
    pub visible: bool,
    /// 窗口矩形覆盖所在显示器完整边界（截屏覆盖层、全屏浮层的典型形态）。
    pub covers_monitor: bool,
}

impl ForegroundProbe {
    /// 单行诊断字符串：只含窗口元数据，不含窗口标题/剪贴板正文/截图内容。
    fn trace_string(&self) -> String {
        format!(
            "hwnd=0x{:x} pid={} own={} exe={} class={} style=[{}{}{}{}] cloaked={} visible={} fullscreen={}",
            self.hwnd,
            self.pid,
            self.own_process,
            if self.exe.is_empty() { "?" } else { &self.exe },
            if self.class_name.is_empty() { "?" } else { &self.class_name },
            if self.ex_toolwindow { "TOOLWINDOW " } else { "" },
            if self.ex_noactivate { "NOACTIVATE " } else { "" },
            if self.ex_layered { "LAYERED " } else { "" },
            if self.ex_topmost { "TOPMOST " } else { "" },
            self.cloaked,
            self.visible,
            self.covers_monitor,
        )
    }
}

/// 失焦收起的最终动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlurCollapseDecision {
    Minimize,
    Skip(&'static str),
}

impl BlurCollapseDecision {
    fn reason(self) -> &'static str {
        match self {
            Self::Minimize => "minimize",
            Self::Skip(reason) => reason,
        }
    }
}

/// 失焦收起判定（纯函数）：窗口自身状态 → 前台目标分类，顺序即优先级。
///
/// 收起只在「前台是普通应用窗口/桌面且工作台自身状态正常」时发生；
/// 重新获焦、主动最小化/置顶、已隐藏、本进程窗口、临时浮层都保持窗口。
pub fn decide_blur_collapse(
    probe: Option<&ForegroundProbe>,
    focused: bool,
    minimized: bool,
    always_on_top: bool,
    visible: bool,
) -> BlurCollapseDecision {
    if focused {
        return BlurCollapseDecision::Skip("refocused");
    }
    if minimized {
        return BlurCollapseDecision::Skip("already-minimized");
    }
    if always_on_top {
        return BlurCollapseDecision::Skip("always-on-top");
    }
    if !visible {
        return BlurCollapseDecision::Skip("hidden");
    }
    let Some(probe) = probe else {
        // 前台探测失败的过渡态：不臆断「用户离开」，保持窗口。
        return BlurCollapseDecision::Skip("foreground-unknown");
    };
    if probe.own_process {
        // 原生文件对话框、快速捕获、右键菜单、通知等自身窗口。
        return BlurCollapseDecision::Skip("own-process-window");
    }
    if probe.cloaked {
        return BlurCollapseDecision::Skip("cloaked-window");
    }
    if probe.ex_noactivate {
        return BlurCollapseDecision::Skip("noactivate-overlay");
    }
    // 全屏覆盖是「临时覆盖层」的关键判据：任务栏（Shell_TrayWnd）同样带
    // TOOLWINDOW+TOPMOST（实测 exstyle 0x88），但只占屏幕边缘，点击任务栏仍应收起；
    // 截图工具的选区覆盖层铺满整块显示器，才按浮层处理。
    if probe.ex_toolwindow && probe.covers_monitor {
        return BlurCollapseDecision::Skip("toolwindow-fullscreen-overlay");
    }
    if probe.ex_topmost && probe.covers_monitor {
        // 未带 TOOLWINDOW 的置顶全屏浮层（部分截图/录屏工具的实现）。
        return BlurCollapseDecision::Skip("topmost-fullscreen-overlay");
    }
    BlurCollapseDecision::Minimize
}

/// 每次失焦判定的审计日志：一行，含决策原因与前台窗口元数据。
/// 只在失焦事件（用户级频率）输出，不轮询、不含窗口标题。
pub(crate) fn log_blur_decision(decision: BlurCollapseDecision, probe: Option<&ForegroundProbe>) {
    tracing::info!(
        label = WINDOW_LABEL,
        reason = decision.reason(),
        foreground = %probe.map(ForegroundProbe::trace_string).unwrap_or_else(|| "none".to_string()),
        "BLUR_COLLAPSE_DECISION"
    );
}

/// 读取前台窗口元数据；无前台或探测失败返回 None（只读，不抢焦点）。
#[cfg(windows)]
pub fn foreground_probe() -> Option<ForegroundProbe> {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetWindowLongW, GetWindowRect, IsWindowVisible, GWL_EXSTYLE, WS_EX_LAYERED,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    };
    let hwnd = crate::navigation::window_manager::foreground_window();
    if hwnd == 0 {
        return None;
    }
    let pid = crate::clipboard::platform::window_pid(hwnd)?;
    let exe = crate::navigation::window_manager::exe_path_of(pid)
        .map(|path| {
            std::path::Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default()
        })
        .unwrap_or_default();
    let (class_name, exstyle, visible, cloaked, covers_monitor) = unsafe {
        let mut cls = [0u16; 64];
        let cn = GetClassNameW(hwnd as HWND, cls.as_mut_ptr(), 64);
        let class_name = String::from_utf16_lossy(&cls[..cn.max(0) as usize]);
        let exstyle = GetWindowLongW(hwnd as HWND, GWL_EXSTYLE);
        let visible = IsWindowVisible(hwnd as HWND) != 0;
        let mut cloaked: u32 = 0;
        let hr = DwmGetWindowAttribute(
            hwnd as HWND,
            DWMWA_CLOAKED as u32,
            &mut cloaked as *mut u32 as *mut core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
        let mut rect: RECT = std::mem::zeroed();
        let has_rect = GetWindowRect(hwnd as HWND, &mut rect) != 0;
        let monitor = MonitorFromWindow(hwnd as HWND, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        let has_monitor = !monitor.is_null() && GetMonitorInfoW(monitor, &mut info) != 0;
        let covers_monitor = has_rect
            && has_monitor
            && rect.left <= info.rcMonitor.left
            && rect.top <= info.rcMonitor.top
            && rect.right >= info.rcMonitor.right
            && rect.bottom >= info.rcMonitor.bottom;
        (
            class_name,
            exstyle,
            visible,
            hr == 0 && cloaked != 0,
            covers_monitor,
        )
    };
    Some(ForegroundProbe {
        hwnd,
        pid,
        own_process: pid == std::process::id(),
        exe,
        class_name,
        ex_toolwindow: exstyle & (WS_EX_TOOLWINDOW as i32) != 0,
        ex_noactivate: exstyle & (WS_EX_NOACTIVATE as i32) != 0,
        ex_layered: exstyle & (WS_EX_LAYERED as i32) != 0,
        ex_topmost: exstyle & (WS_EX_TOPMOST as i32) != 0,
        cloaked,
        visible,
        covers_monitor,
    })
}

#[cfg(not(windows))]
pub fn foreground_probe() -> Option<ForegroundProbe> {
    None
}
