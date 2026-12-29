//! 任务栏自动隐藏（原型 v5/v7）：开启后三岛隐藏到主屏底边之外，仅保留底部触发热区；
//! 光标进入热区或岛屿矩形立即呼出；离开且无弹层打开时延迟约 650ms 隐藏。
//!
//! 边界与节奏：
//! - 仅主屏三岛（weather / dock / tray），副屏任务栏不参与自动隐藏。
//! - 协调线程只在壳层启用且自动隐藏开启时运行，按 100ms 低频读取光标位置，
//!   不做窗口枚举轮询；关闭自动隐藏 / 停用壳层 / 进入原生预览 / 退出时立即停止。
//! - 显隐通过 Tauri 窗口 `show()` / `hide()`，窗口不销毁；岛屿窗口本就不聚焦、
//!   不可聚焦，呼出时不抢当前应用焦点。

use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use super::geometry::{self, RectPx};
use super::windows;

/// 设置键：任务栏自动隐藏开关（application_settings，JSON 布尔，默认关）。
pub const AUTO_HIDE_SETTING_KEY: &str = "desktop_shell_auto_hide";
/// 协调轮询间隔（低频；热区命中要求 120ms 内响应）。
const TICK_INTERVAL: Duration = Duration::from_millis(100);
/// 光标离开岛屿且无弹层后的隐藏延迟（迟滞，避免边缘抖动）。
pub const HIDE_DELAY: Duration = Duration::from_millis(650);
/// 底部触发热区高度（DIP）：光标 y ≥ 主屏底边 − 该高度即呼出三岛。
const HOT_ZONE_HEIGHT_DIP: f64 = 4.0;
/// 岛屿本地弹层（溢出 / 预览 / 右键菜单）展开时舞台高度超出胶囊基准的判定余量（CSS px）。
const POPOVER_HEIGHT_EPSILON_CSS: f64 = 8.0;

// ── 纯函数判定（可单测） ────────────────────────────────────

/// 光标相对主屏与三岛的归属区域。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Region {
    /// 光标在任一三岛窗口矩形内（含透明投影边距）。
    Island,
    /// 光标在主屏底边触发热区条带内，但不在岛屿矩形内。
    HotZone,
    /// 光标在两者之外。
    Outside,
}

fn rect_contains(rect: &RectPx, x: i32, y: i32) -> bool {
    x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
}

/// 纯函数：按主屏矩形、三岛矩形、光标位置与热区高度（物理像素）判定区域归属。
pub fn cursor_region(
    monitor: &RectPx,
    islands: &[RectPx],
    cursor: (i32, i32),
    hot_zone_px: i32,
) -> Region {
    let (x, y) = cursor;
    if islands.iter().any(|rect| rect_contains(rect, x, y)) {
        return Region::Island;
    }
    if x >= monitor.left
        && x <= monitor.right
        && y >= monitor.bottom - hot_zone_px
        && y <= monitor.bottom
    {
        return Region::HotZone;
    }
    Region::Outside
}

/// 自动隐藏状态机本轮动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HideDecision {
    /// 保持当前可见性（隐藏态继续隐藏；可见态处于迟滞等待）。
    Keep,
    /// 立即呼出三岛。
    Show,
    /// 满足隐藏条件，立即收起三岛。
    Hide,
}

/// 纯函数：状态机判定。
///
/// - 光标在岛屿 / 热区 → [`HideDecision::Show`]（呼出）。
/// - 弹层打开（共享浮层或岛屿本地弹层）→ [`HideDecision::Keep`]（保持可见，
///   弹层关闭后再按延迟隐藏）。
/// - 光标离开且无弹层：离开时长未到 [`HIDE_DELAY`] → `Keep`；达到延迟 → `Hide`。
pub fn decide(
    visible: bool,
    region: Region,
    popover_open: bool,
    outside_since: Option<Instant>,
    now: Instant,
) -> HideDecision {
    match region {
        Region::Island | Region::HotZone => HideDecision::Show,
        Region::Outside => {
            if popover_open {
                return HideDecision::Keep;
            }
            match outside_since {
                Some(since) if now.duration_since(since) >= HIDE_DELAY => HideDecision::Hide,
                // 已隐藏态无延迟缓冲；可见态未到延迟则保持等待。
                _ if !visible => HideDecision::Hide,
                _ => HideDecision::Keep,
            }
        }
    }
}

// ── 协调线程生命周期 ────────────────────────────────────────

struct CoordHandle {
    stop: Arc<Mutex<bool>>,
    join: Option<JoinHandle<()>>,
}

static COORD: Mutex<Option<CoordHandle>> = Mutex::new(None);

fn coord_lock() -> MutexGuard<'static, Option<CoordHandle>> {
    COORD.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 当前自动隐藏开关状态（读取壳层运行态）。
pub fn is_enabled() -> bool {
    super::lock_state().auto_hide
}

/// 读 DB 原始设置并归一为布尔（缺失 / 损坏按默认 false）。
pub fn read_setting(db: &crate::db::Db) -> bool {
    db.get_setting(AUTO_HIDE_SETTING_KEY)
        .ok()
        .flatten()
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
}

/// 写入设置并同步协调线程：开启且壳层运行时启动协调；关闭时停止并立即显示三岛。
pub fn apply_setting(app: &AppHandle, db: &crate::db::Db, enabled: bool) -> crate::error::AppResult<()> {
    db.set_setting(AUTO_HIDE_SETTING_KEY, serde_json::json!(enabled))?;
    {
        let mut state = super::lock_state();
        state.auto_hide = enabled;
    }
    if enabled {
        if super::lock_state().enabled {
            start(app);
        }
    } else {
        stop_and_show(app);
    }
    super::emit_settings_changed(app, &[AUTO_HIDE_SETTING_KEY]);
    Ok(())
}

/// 壳层启用完成后接线：若自动隐藏开启则启动协调线程。
pub fn start_if_enabled(app: &AppHandle) {
    let state = super::lock_state();
    if state.enabled && state.auto_hide {
        start(app);
    }
}

/// 退出原生预览后接线：若自动隐藏开启则恢复协调线程。
pub fn resume_if_enabled(app: &AppHandle) {
    let state = super::lock_state();
    if state.enabled && state.auto_hide {
        start(app);
    }
}

/// 停止协调线程并立即显示三岛（停用壳层 / 关闭自动隐藏 / 进入预览 / 退出应用调用）。
pub fn stop_and_show(app: &AppHandle) {
    stop();
    windows::show_primary_islands(app);
}

fn start(app: &AppHandle) {
    let mut guard = coord_lock();
    if guard.is_some() {
        return;
    }
    let stop = Arc::new(Mutex::new(false));
    let app_clone = app.clone();
    let stop_clone = stop.clone();
    let join = std::thread::spawn(move || run(app_clone, stop_clone));
    *guard = Some(CoordHandle {
        stop,
        join: Some(join),
    });
}

fn stop() {
    let mut guard = coord_lock();
    let Some(handle) = guard.take() else {
        return;
    };
    if let Ok(mut stop_flag) = handle.stop.lock() {
        *stop_flag = true;
    }
    if let Some(join) = handle.join {
        let _ = join.join();
    }
}

// ── 协调循环 ────────────────────────────────────────────────

/// 本轮协调所需的快照（在壳层状态锁内一次性读取）。
struct Snapshot {
    coord_active: bool,
    monitor: RectPx,
    islands: Vec<RectPx>,
    hot_zone_px: i32,
    popover_open: bool,
}

fn capture_snapshot(app: &AppHandle) -> Option<Snapshot> {
    let (coord_active, popover_open) = {
        let state = super::lock_state();
        let local_popover = state.dock_pop_open
            || state.dock_frame.size().1 > geometry::DOCK_HEIGHT + POPOVER_HEIGHT_EPSILON_CSS
            || state.tray_size.1 > geometry::DOCK_HEIGHT + POPOVER_HEIGHT_EPSILON_CSS
            || state.weather_size.1 > geometry::WEATHER_HEIGHT + POPOVER_HEIGHT_EPSILON_CSS;
        (
            state.enabled && state.auto_hide && !state.native_preview,
            state.menu_open || state.panel.is_some() || local_popover,
        )
    };
    let (monitor, scale) = windows::primary_monitor_info(app)?;
    let islands = island_rects(app);
    let hot_zone_px = geometry::scale_px(HOT_ZONE_HEIGHT_DIP, scale);
    Some(Snapshot {
        coord_active,
        monitor,
        islands,
        hot_zone_px,
        popover_open,
    })
}

fn island_rects(app: &AppHandle) -> Vec<RectPx> {
    [windows::WEATHER_LABEL, windows::DOCK_LABEL, windows::TRAY_LABEL]
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .filter_map(|window| {
            let pos = window.outer_position().ok()?;
            let size = window.outer_size().ok()?;
            Some(RectPx {
                left: pos.x,
                top: pos.y,
                right: pos.x + size.width as i32,
                bottom: pos.y + size.height as i32,
            })
        })
        .collect()
}

#[cfg(windows)]
fn cursor_pos() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut point: POINT = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetCursorPos(&mut point) };
    if ok == 0 {
        None
    } else {
        Some((point.x, point.y))
    }
}

#[cfg(not(windows))]
fn cursor_pos() -> Option<(i32, i32)> {
    None
}

fn run(app: AppHandle, stop: Arc<Mutex<bool>>) {
    let mut visible = true;
    let mut outside_since: Option<Instant> = None;
    loop {
        if stopped(&stop) {
            break;
        }
        std::thread::sleep(TICK_INTERVAL);
        if stopped(&stop) {
            break;
        }
        let Some(snapshot) = capture_snapshot(&app) else {
            continue;
        };
        if !snapshot.coord_active {
            // 壳层停用 / 原生预览 / 开关关闭：保证三岛可见，等待调用方停止本线程。
            if !visible {
                windows::show_primary_islands(&app);
                visible = true;
            }
            outside_since = None;
            continue;
        }
        let Some(cursor) = cursor_pos() else {
            continue;
        };
        let region = cursor_region(&snapshot.monitor, &snapshot.islands, cursor, snapshot.hot_zone_px);
        let now = Instant::now();
        match decide(visible, region, snapshot.popover_open, outside_since, now) {
            HideDecision::Show => {
                visible = true;
                outside_since = None;
                windows::show_primary_islands(&app);
            }
            HideDecision::Hide => {
                visible = false;
                outside_since = None;
                windows::hide_primary_islands(&app);
            }
            HideDecision::Keep => {
                if region == Region::Outside && !snapshot.popover_open {
                    if outside_since.is_none() {
                        outside_since = Some(now);
                    }
                } else {
                    outside_since = None;
                }
            }
        }
    }
}

fn stopped(stop: &Arc<Mutex<bool>>) -> bool {
    stop.lock().map(|flag| *flag).unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor() -> RectPx {
        RectPx {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        }
    }

    fn islands() -> Vec<RectPx> {
        vec![
            RectPx { left: 24, top: 1000, right: 182, bottom: 1072 },
            RectPx { left: 680, top: 1000, right: 1240, bottom: 1072 },
            RectPx { left: 1420, top: 1000, right: 1900, bottom: 1072 },
        ]
    }

    #[test]
    fn cursor_region_hits_island_rect() {
        let region = cursor_region(&monitor(), &islands(), (700, 1050), 16);
        assert_eq!(region, Region::Island);
    }

    #[test]
    fn cursor_region_hits_bottom_hot_zone_outside_islands() {
        // 岛屿之间的底边条带：不在任何岛屿矩形内，但属于热区。
        let region = cursor_region(&monitor(), &islands(), (500, 1076), 16);
        assert_eq!(region, Region::HotZone);
    }

    #[test]
    fn cursor_region_outside_monitor_is_outside() {
        let region = cursor_region(&monitor(), &islands(), (500, 500), 16);
        assert_eq!(region, Region::Outside);
        let offscreen = cursor_region(&monitor(), &islands(), (2000, 1076), 16);
        assert_eq!(offscreen, Region::Outside);
    }

    #[test]
    fn decide_shows_on_island_or_hot_zone() {
        let now = Instant::now();
        assert_eq!(
            decide(false, Region::Island, false, None, now),
            HideDecision::Show
        );
        assert_eq!(
            decide(false, Region::HotZone, true, Some(now), now),
            HideDecision::Show
        );
    }

    #[test]
    fn decide_keeps_visible_while_popover_open() {
        let now = Instant::now();
        // 弹层打开期间即使光标离开也保持显示，不因离开时长触发隐藏。
        assert_eq!(
            decide(true, Region::Outside, true, Some(now - HIDE_DELAY), now),
            HideDecision::Keep
        );
    }

    #[test]
    fn decide_hides_only_after_delay_without_popover() {
        let now = Instant::now();
        // 离开未满延迟：保持可见等待。
        assert_eq!(
            decide(true, Region::Outside, false, Some(now - HIDE_DELAY / 2), now),
            HideDecision::Keep
        );
        // 离开满延迟：收起。
        assert_eq!(
            decide(true, Region::Outside, false, Some(now - HIDE_DELAY), now),
            HideDecision::Hide
        );
    }

    #[test]
    fn decide_stays_hidden_when_already_hidden_and_outside() {
        let now = Instant::now();
        // 隐藏态下光标在外部：延迟已过即继续隐藏（Show 仅由热区/岛屿触发）。
        assert_eq!(
            decide(false, Region::Outside, false, Some(now - HIDE_DELAY), now),
            HideDecision::Hide
        );
    }
}
