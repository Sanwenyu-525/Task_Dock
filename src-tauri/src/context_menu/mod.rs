//! 液态玻璃右键菜单（v0.6）：独立透明弹出窗口 + 统一锚点定位。
//!
//! 取代原托盘原生 `Menu`（Windows 深灰系统样式）。悬浮栏右键与托盘右键
//! 共用同一个 `context-menu` 窗口（tauri.conf.json 声明、DB 托管后创建并隐藏）：
//!
//! - **可回收**：窗口常驻复用，关闭只是 `hide()`，不存在反复创建/销毁的
//!   窗口与 WebView 泄漏；内容高度通过 `fit_context_menu` 一次性回传
//!   （宽度是设计常量，不回传，避免测量回环漂移）。
//! - **定位**：`geometry::place_menu` 纯函数 —— 菜单优先在锚点**上方**展开，
//!   空间不足翻到下方，仍放不下则收进工作区；水平方向以锚点为中心、
//!   左右越界时收进工作区。物理像素 = 逻辑尺寸 × 锚点所在显示器缩放，
//!   多显示器按 `monitor_from_point` 取工作区（100%~200% DPI 均按此换算）。
//! - **材质**：默认不挂原生材质（`apply_menu_material` 只清理残留），
//!   桌面模糊会越过区域在圆角外留下暗楔；表面可读性由 CSS 高不透明度
//!   柔光层承担（见 styles-context-menu.css）。
//! - **圆角**：Win32 区域使用与主窗同一套「CSS 圆角像素支撑形状」
//!   （`window_shape::apply_with_radius`），DWM 角偏好固定 DONOTROUND；
//!   区域成功后不再有第二层系统弧/系统边框（2026-11-04 真机修复）。
//! - **动作**：`actions::perform_menu_action` 与原托盘 `on_menu_event` 一一对应，
//!   复用同一批 inner 函数（apply_mode_inner / set_autostart_inner /
//!   request_exit），不创建第二份状态源；失败返回错误、成功才广播事件
//!   并回传最新快照（不虚假显示成功）。
//! - **关闭**：Escape（弹窗内处理）、点击有效菜单项、失焦（弹窗 Focused(false)）、
//!   **前台切换钩子**（EVENT_SYSTEM_FOREGROUND：点击桌面/其他应用时即使弹窗
//!   从未获得焦点也能收到通知，事件驱动、无轮询）。所有路径都经
//!   BLUR_TOKEN 延迟合并：右键重开时 show 取消未决关闭，不闪烁。
//! - **显示幂等**（2026-11-28）：`show_target` 由 `show_state::decide_show` 裁决，
//!   不再「来一次事件就完整显示一次」——隐藏 → 显示 = `First`（`seq` 递增，
//!   载荷 `first_show=true`，前端据此只播放一次入场动画）；已显示且锚点/变体
//!   未变 = `Coalesced`（合并重复请求：不 show / 不 set_position / 不 emit）；
//!   已显示但锚点或变体变了 = `Reposition`（只重定位，`first_show=false` 不重放）。
//!   托盘右键被重复投递时因此既不会二次显示，也不会二次播动画。
//!
//! **模块划分**（2026-11-28 拆分，行为与公开路径不变）：
//! - `mod.rs`（本文件）：窗口生命周期、显示/隐藏入口、命令层；
//! - `geometry.rs`：定位纯函数、工作区高度收放、窗口尺寸/位置写入与 DPI 重算；
//! - `show_state.rs`：显示状态机（首次 / 重定位 / 合并的纯决策）；
//! - `actions.rs`：菜单项业务分支、极简标签动作转发与结果回执、设置快照。

mod actions;
mod geometry;
mod show_state;

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindowBuilder};

use self::geometry::{
    apply_window_height, compute_position, current_target, desired_size, note_natural_height,
    refit_visible, set_target, Target, MAX_NATURAL_HEIGHT, MIN_WINDOW_HEIGHT,
};
use self::show_state::{
    decide_show, effective_state, note_hidden, note_shown, same_target, ShowDecision,
};

pub use self::actions::{MenuActionResult, MenuSnapshot};
pub use self::geometry::{max_window_height, place_menu, resolve_menu_height, WorkArea};

pub const WINDOW_LABEL: &str = "context-menu";
/// 后端 → 菜单窗口：即将在锚点处显示（刷新设置快照 + 是否重放入场动画 + 回传尺寸）。
pub const SHOW_EVENT: &str = "context-menu-show";
/// 后端 → 主窗：执行一条极简标签菜单动作，载荷 `{ id, action }`。
/// 主窗必须用 `tab_menu_action_result` 回传**真实事务结果**。
pub const TAB_ACTION_EVENT: &str = "edge-tab-action";

/// show 事件载荷：`tray` = 托盘/悬浮栏完整菜单，`tab` = 极简标签三项快捷菜单。
/// 两个变体共用同一个窗口与同一套键盘/关闭路径，只在条目与定位上不同。
#[derive(Clone, Copy, Debug, Serialize)]
pub struct ShowPayload {
    pub variant: &'static str,
    /// 显示序号：只在「隐藏 → 显示」时递增；重复请求保持同值。
    /// 前端据此对「同一帧事件被重复投递」再兜一层（同一 seq 只播一次动画）。
    pub seq: u64,
    /// 本次是否为「从隐藏到显示」的首帧：`true` 才重放一次入场动画。
    /// 已显示状态下的重复请求（重新聚焦/重定位）恒为 `false`。
    pub first_show: bool,
}

/// 菜单 CSS 圆角（逻辑像素），与 styles-context-menu.css 的 border-radius 一致；
/// Win32 区域按该逻辑半径 × DPI 生成逐行像素支撑形状（不再用 GDI 硬边椭圆）。
pub const MENU_RADIUS: f64 = 16.0;
/// 菜单边缘与屏幕锚点的间距（物理像素）。
pub const ANCHOR_GAP: f64 = 8.0;
/// 工作区安全边距（物理像素）。
pub const EDGE_MARGIN: f64 = 6.0;
/// 失焦延迟关闭毫秒数：覆盖「主窗口夺焦 → contextmenu 重开」的竞态窗口。
pub const BLUR_CLOSE_DELAY_MS: u64 = 160;

/// 弹窗默认逻辑尺寸（与 tauri.conf.json 的 width/height 保持一致）。
/// 宽度是设计常量（250px，规范建议 230–250）；高度取内容自然高度，
/// 再按锚点所在显示器工作区收放（见 `resolve_menu_height`），
/// 宽度不再回环（避免 测量→set_size→再测量 的舍入漂移）。
const DEFAULT_SIZE: (f64, f64) = (250.0, 620.0);

/// 失焦延迟关闭令牌：show/fit/hide 都会 bump 使未决任务失效。
static BLUR_TOKEN: AtomicU64 = AtomicU64::new(0);
/// 弹窗材质方案是否已初始化（失败在下次显示时重试，不阻塞打开路径）。
static MATERIAL_APPLIED: AtomicBool = AtomicBool::new(false);
/// 弹窗 Win32 句柄（前台钩子回调里做 O(1) 比较，避免在回调内查询 Tauri 状态）。
static MENU_HWND: AtomicIsize = AtomicIsize::new(0);
/// 前台钩子回调使用的应用句柄（钩子只在此处取句柄，不做其他查询）。
static HOOK_APP: OnceLock<AppHandle> = OnceLock::new();

// ── 窗口生命周期 ─────────────────────────────────────────────

/// 菜单弹窗的原生材质：**默认不挂**（v0.6 整改的真机矩阵结论）——
/// DWM blur/acrylic 都按整个窗口矩形合成、透明像素按黑处理，
/// 在区域圆角处留下黑楔；菜单玻璃由 CSS 半透明承担（桌面色彩可透出）。
/// 显式 `TASK_DOCK_GLASS_BACKEND` 时按指定后端应用（矩阵对照/回归用）。
/// 幂等，已处理则跳过；失败不阻塞打开。
pub fn apply_material(app: &AppHandle) {
    if MATERIAL_APPLIED.load(Ordering::Relaxed) {
        return;
    }
    let Some(win) = menu_window(app) else { return };
    let result = crate::commands::system::apply_menu_material(app, &win);
    // 默认路径 effect=none 表示「按设计不挂原生材质」，视为已初始化；
    // 显式后端的清理/应用失败则留待下次显示重试，不伪装成功。
    if result.effect == "none" || result.applied {
        MATERIAL_APPLIED.store(true, Ordering::Relaxed);
    } else {
        tracing::debug!(effect = %result.effect, "右键菜单原生材质未生效，下次显示重试");
    }
    tracing::debug!(
        effect = %result.effect,
        applied = result.applied,
        "右键菜单原生材质"
    );
}

fn menu_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(WINDOW_LABEL)
}

/// 在 DB/缓存等状态托管完成后创建菜单窗口。
///
/// 根因：`context-menu` 若由 Tauri 配置在 setup 前创建，其首屏会在
/// `handle.manage(db)` 之前调用 `get_settings`，命令直接报
/// `state not managed for field 'db'`，菜单主题/勾选态可能停在默认值。
/// 因此配置改为 `create:false`，由本函数在 `context_menu::init` 中
/// 按同一份窗口配置延迟创建；创建仍失败时保持 `None`，调用方只告警，
/// 不阻断托盘/工作台启动。
fn ensure_menu_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let cfg = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == WINDOW_LABEL)
        .cloned()?;
    match WebviewWindowBuilder::from_config(app, &cfg) {
        Ok(builder) => match builder.build() {
            Ok(win) => Some(win),
            Err(error) => {
                tracing::warn!("context-menu 窗口创建失败: {error}");
                None
            }
        },
        Err(error) => {
            tracing::warn!("context-menu 窗口配置读取失败: {error}");
            None
        }
    }
}

fn cancel_pending_blur_close() {
    BLUR_TOKEN.fetch_add(1, Ordering::SeqCst);
}

/// 失焦后延迟关闭。直接在 Focused(false) 里 hide 会打断
/// 「主窗口夺焦 → contextmenu 事件 → show 重开」的正常序列。
/// 主窗口夺焦（= 菜单外点击 / 右键重开）也走同一条延迟路径：
/// show 会 bump 令牌取消未决关闭，因此重开不闪烁。
pub fn schedule_blur_close(app: &AppHandle) {
    let token = BLUR_TOKEN.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(BLUR_CLOSE_DELAY_MS)).await;
        // 期间发生过 show/hide/再次失焦：本任务已过期
        if BLUR_TOKEN.load(Ordering::SeqCst) != token {
            return;
        }
        // 标签菜单动作正在主窗执行：此刻关闭会把失败反馈藏进不可见窗口。
        // 成功后由动作路径 hide；失败保持菜单可见，让用户读到原因。
        if actions::tab_actions_in_flight() > 0 {
            return;
        }
        if let Some(win) = menu_window(&app) {
            // 焦点在延迟期间回到菜单（例如 show 紧随其后）则不关
            if win.is_visible().unwrap_or(false) && !win.is_focused().unwrap_or(true) {
                let _ = win.hide();
            }
            // 无论本次是否真的 hide（窗口可能已被其他路径关掉），都按真实
            // 可见性对齐状态：下次打开必须重新走 First（重新播动画）
            if !win.is_visible().unwrap_or(false) {
                note_hidden();
            }
        }
    });
}

// ── 前台切换钩子（事件驱动的「菜单外点击关闭」）──────────────
//
// 背景：点击桌面空白处/其他应用时，Windows 前台转移走；若弹窗因受限前台
// 策略从未真正获得焦点，它收不到自己的 Focused(false)，菜单就会残留。
// EVENT_SYSTEM_FOREGROUND（SetWinEventHook）在**前台窗口变化**时回调，
// 是操作系统的事件通知而非轮询；回调里只做 O(1) 句柄比较，实际关闭走
// 既有的延迟令牌路径（show 可取消，右键重开不闪烁）。

#[cfg(windows)]
mod foreground_hook {
    use super::{schedule_blur_close, HOOK_APP, MENU_HWND};
    use std::sync::atomic::Ordering;
    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::Accessibility::SetWinEventHook;

    const EVENT_SYSTEM_FOREGROUND: u32 = 0x0003;
    const OBJID_WINDOW: i32 = 0;
    const WINEVENT_OUTOFCONTEXT: u32 = 0x0000;

    /// 回调运行在安装线程（Tauri 主线程）的消息泵上：
    /// 只允许 O(1) 比较 + 令牌调度，禁止任何会泵消息的 Win32/Tauri 查询。
    unsafe extern "system" fn on_foreground(
        _hook: *mut core::ffi::c_void,
        event: u32,
        hwnd: HWND,
        id_object: i32,
        _id_child: i32,
        _thread: u32,
        _time: u32,
    ) {
        if event != EVENT_SYSTEM_FOREGROUND || id_object != OBJID_WINDOW {
            return;
        }
        let fg = hwnd as isize;
        if fg == 0 || fg == MENU_HWND.load(Ordering::Relaxed) {
            // 前台切到菜单自身（show 后正常获得焦点）：不 bump 令牌，
            // 否则会取消正在等待的合法关闭。
            return;
        }
        if let Some(app) = HOOK_APP.get() {
            schedule_blur_close(app);
        }
    }

    /// 在主线程安装钩子（进程生命周期内有效；进程退出由系统回收）。
    pub fn install(app: &AppHandle) {
        let hook_app = app.clone();
        let _ = app.run_on_main_thread(move || {
            HOOK_APP.set(hook_app).ok();
            let hook = unsafe {
                SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_FOREGROUND,
                    std::ptr::null_mut(),
                    Some(on_foreground),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                )
            };
            if hook.is_null() {
                tracing::debug!(
                    "EVENT_SYSTEM_FOREGROUND 钩子安装失败（依赖 Focused 事件路径关闭）"
                );
            } else {
                tracing::debug!("前台切换钩子已安装（菜单外点击关闭）");
            }
        });
    }
}

#[cfg(not(windows))]
mod foreground_hook {
    pub fn install(_app: &AppHandle) {}
}

// ── 显示 / 隐藏 ───────────────────────────────────────────────

/// 在锚点处显示菜单（托盘右键与悬浮栏右键共用）。
pub fn show_at(app: &AppHandle, anchor: (f64, f64)) {
    show_target(app, Target::Anchor(anchor.0, anchor.1), "tray");
}

/// 在极简标签旁显示三项快捷菜单（同一窗口、同一套动作执行与关闭路径）。
pub fn show_at_tab(app: &AppHandle, tab: crate::tab_popups::ScreenRect, edge: u8) {
    show_target(app, Target::Tab { tab, edge }, "tab");
}

fn show_target(app: &AppHandle, target: Target, variant: &'static str) {
    let Some(win) = menu_window(app) else {
        tracing::warn!("context-menu 窗口不存在（init 未执行或创建失败）");
        return;
    };
    // ── 显示幂等：后端裁决本次请求是「显示 / 重定位 / 合并」──────────
    // 自维护状态 **且** 窗口真实可见：只有两者都成立才算「已显示」。
    // 窗口被系统或其他路径隐藏后，即使状态残留 visible 也会重新走 First，
    // 不会把一次真实打开当成重复请求吞掉。
    let previous = effective_state(win.is_visible().unwrap_or(false));
    let target_changed = previous.variant != variant || !same_target(current_target(), target);
    let decision = decide_show(previous, target_changed);
    if decision == ShowDecision::Coalesced {
        // 重复请求（同一目标）：保持已显示状态 —— 不 show、不 set_position、
        // 不重发 SHOW_EVENT（前端不重挂载，也就不重放入场动画）。
        // 仍取消未决失焦关闭：关闭途中再次右键要保持菜单稳定。
        cancel_pending_blur_close();
        if !win.is_focused().unwrap_or(false) {
            let _ = win.set_focus();
        }
        tracing::info!(
            variant,
            seq = previous.seq,
            "右键菜单：合并重复显示请求（保持显示，不重放动画）"
        );
        return;
    }
    let first_show = matches!(decision, ShowDecision::First { .. });
    let seq = match decision {
        ShowDecision::First { seq } => seq,
        _ => previous.seq,
    };
    tracing::info!(
        target = ?target,
        variant,
        seq,
        first_show,
        "右键菜单：{}",
        if first_show {
            "首次显示（播放入场动画）"
        } else {
            "已显示，仅重定位（不重放动画）"
        }
    );
    set_target(target);
    // 右键重开：取消未决失焦关闭，避免「关闭-显示」竞态闪烁
    cancel_pending_blur_close();
    apply_material(app);
    // 显示前先按**目标所在显示器工作区**收放高度：小屏/高 DPI 下即使用户还没
    // 回传实测高度，也不会先显示一个超出工作区的窗口。
    let size = desired_size(app);
    apply_window_height(&win, size.1);
    if let Some(pos) = compute_position(app, target, size) {
        tracing::debug!(pos = ?pos, "右键菜单：定位完成");
        let _ = win.set_position(pos);
    }
    if let Err(e) = win.show() {
        tracing::warn!("显示右键菜单失败: {e}");
        return;
    }
    // 首次显示不一定触发 Resized 事件：显示时确保圆角区域与当前尺寸一致
    crate::window_shape::apply_with_radius(&win, MENU_RADIUS);
    let _ = win.set_focus();
    // 先落定显示状态再通知前端：即使事件回环再次进入本函数，也按「已显示」裁决
    note_shown(seq, variant);
    // 内容收到事件后刷新设置快照；`first_show` 决定是否重放入场动画，
    // 并回传实测尺寸（fit）。重复请求不会走到这里。
    let _ = app.emit_to(
        WINDOW_LABEL,
        SHOW_EVENT,
        ShowPayload {
            variant,
            seq,
            first_show,
        },
    );
}

pub fn hide(app: &AppHandle) {
    cancel_pending_blur_close();
    note_hidden();
    if let Some(win) = menu_window(app) {
        let _ = win.hide();
    }
}

/// 初始化时创建窗口（DB 等状态已托管）并挂接事件：失焦延迟关闭 + 尺寸/DPI
/// 变化重算圆角区域，预应用原生材质（失败不致命，show 时还会重试），
/// 安装前台切换钩子（点击桌面/其他应用关闭菜单，事件驱动），
/// 并在销毁时清理区域缓存。
pub fn init(app: &AppHandle) {
    // 只在 DB 等状态托管完成后创建（见 ensure_menu_window 的根因说明）；
    // 若窗口已存在（例如旧配置仍自动创建），直接复用，不重复 build。
    if let Some(win) = menu_window(app).or_else(|| ensure_menu_window(app)) {
        if let Ok(h) = win.hwnd() {
            MENU_HWND.store(h.0 as isize, Ordering::Relaxed);
        }
        // 原生外部阴影：菜单区域（MENU_RADIUS 圆角）是阴影形状来源。
        crate::window_shadow::attach(&win);
        let w = win.clone();
        win.on_window_event(move |event| match event {
            tauri::WindowEvent::Focused(false) => schedule_blur_close(w.app_handle()),
            tauri::WindowEvent::Resized(_) => {
                crate::window_shape::apply_with_radius(&w, MENU_RADIUS);
            }
            tauri::WindowEvent::ScaleFactorChanged { .. } => {
                // DPI / 显示器变化：圆角按新 scale 重算，窗口高度与位置也按新工作区重算
                // （这里不调 fit_context_menu，避免与前端测量形成 resize 回环）。
                crate::window_shape::apply_with_radius(&w, MENU_RADIUS);
                refit_visible(w.app_handle());
            }
            tauri::WindowEvent::Destroyed => {
                if let Ok(h) = w.hwnd() {
                    crate::window_shape::forget_window(h.0 as isize);
                }
                MENU_HWND.store(0, Ordering::Relaxed);
                note_hidden();
            }
            _ => {}
        });
        apply_material(app);
    }
    foreground_hook::install(app);
}

// ── 命令 ─────────────────────────────────────────────────────

#[tauri::command]
pub fn hide_context_menu(app: AppHandle) {
    hide(&app);
}

/// 菜单内容把实测**自然高度**回传给后端：实际窗口高度 =
/// min(自然高度, 锚点所在显示器工作区可用高度)，超出部分由菜单内部滚动承担。
/// 宽度是设计常量（DEFAULT_SIZE.0），不由前端回传，避免测量回环漂移。
/// 高度未变化时不做任何事（重复 show / 小屏钳制都不会反复 resize）。
#[tauri::command]
pub fn fit_context_menu(app: AppHandle, height: f64) {
    if !height.is_finite() {
        return;
    }
    // 自然高度只做合理性夹取，不再当作窗口裁剪上限：小屏回到大屏后可直接恢复。
    note_natural_height(height.clamp(MIN_WINDOW_HEIGHT, MAX_NATURAL_HEIGHT));

    let Some(win) = menu_window(&app) else { return };
    let target = current_target();
    let size = desired_size(&app);
    if !apply_window_height(&win, size.1) {
        // 自然高度变了但窗口高度未变（被工作区钳制）：不 resize、不重定位。
        return;
    }
    if win.is_visible().unwrap_or(false) {
        if let Some(pos) = compute_position(&app, target, size) {
            let _ = win.set_position(pos);
        }
    }
}

/// 菜单项动作（业务分支见 `actions::perform_menu_action`）。
#[tauri::command]
pub async fn context_menu_action(app: AppHandle, action: String) -> MenuActionResult {
    actions::perform_menu_action(&app, action).await
}

/// 主窗回传标签菜单动作的**真实事务结果**（与 `TAB_ACTION_EVENT` 的 id 对应）。
#[tauri::command]
pub fn tab_menu_action_result(id: u64, ok: bool, error: Option<String>) -> bool {
    actions::complete_tab_action_result(id, ok, error)
}
