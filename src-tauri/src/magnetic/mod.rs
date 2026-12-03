//! 拖拽磁力（磁吸吸引 + 脱离阻力），基于 `WM_MOVING` 修正移动矩形。
//!
//! ## 为什么在原生层做
//!
//! 窗口拖拽走 `data-tauri-drag-region` → `start_dragging` → tao 的
//! `PostMessageW(WM_NCLBUTTONDOWN, HTCAPTION)`，系统随即进入**模态移动循环**。
//! 该循环每帧向窗口发 `WM_MOVING`，`lParam` 是「本次提议的窗口矩形」——改写它
//! 就能让窗口偏离鼠标 1:1 轨迹，这就是磁力的物理载体。
//!
//! 关键事实（`tao-0.37.2/src/platform_impl/windows/`）：
//! - `handle_os_dragging()` 用 `PostMessageW` 起拖，因此 IPC 线程不被阻塞；
//! - tao 只处理 `WM_ENTERSIZEMOVE` / `WM_EXITSIZEMOVE`（置位/清位
//!   `MARKER_IN_SIZE_MOVE`），**不处理 `WM_MOVING`**，该消息原样落到
//!   `DefWindowProc`。子类化后由我们改写 `lParam` 再交回原窗口过程即可。
//!
//! 之所以不在 React 里高频 `setPosition`：那会与系统拖拽循环争抢窗口位置
//! （循环每帧把窗口拉回鼠标轨迹），既抖动又必然丢帧。
//!
//! ## Windows Snap 抑制（停靠期）
//!
//! 停靠态的胶囊齐平贴在屏幕边上，用户向外拖动时**原生拖拽循环的起点光标就落在
//! 系统贴靠区里**（顶边 = Snap Bar，左右边 = 贴靠飞出）。窗口若具备"可最大化"
//! 资格，Windows 11 会在拖拽悬停时弹出分屏布局——这正是"解除吸附误触发系统
//! 分屏"的根因；系统在移动循环里给出的贴靠矩形也会改窗口尺寸，与磁力锚点冲突。
//!
//! 处理（按窗口、按状态，不动系统设置、不影响其他窗口）：
//! - Aero Snap / Snap Layouts 只作用于**可最大化**窗口（顶部贴靠 = 最大化）。
//!   停靠期间清除主窗的 `WS_MAXIMIZEBOX`，系统即不再为它提供任何贴靠 UI；
//!   该样式与 `WS_SIZEBOX`（手动缩放）互相独立，普通拖拽与尺寸能力不受影响。
//! - 停靠事务提交（`set_dock(Some)`）时清除，解除（`set_dock(None)`）时恢复。
//! - 解除若发生在**拖拽循环内**（用户拖出阈值触发），恢复推迟到
//!   `WM_EXITSIZEMOVE`：保证"从吸附状态拖出"的整个手势期间贴靠 UI 不介入。
//! - `WM_ENTERSIZEMOVE` 时若仍停靠则重申清除（自愈：tao 侧任何标志位重算
//!   都会整窗重写样式并还原该位，见 `WindowFlags::apply_diff`）。
//!
//! ## 两种手感，两套曲线
//!
//! | | 自由窗口（吸引） | 停靠窗口（阻力） |
//! |---|---|---|
//! | 目标 | 窗口**领先**鼠标，主动靠向屏幕边 | 窗口**落后**鼠标，被磁力拉住 |
//! | 曲线 | `lead = M·smoothstep(1 − d/R)`，且 `lead ≤ d` | `disp = d²/(2·D)`（d < D） |
//! | 边界 | `d = R` 处 lead = 0（连续），`d ≤ M` 时贴平 | `d = D` 处一次性释放 |
//!
//! 两者都用**停靠边法向坐标**计算：沿边方向不参与任何磁力/解除判定
//! （否则沿边滑动胶囊会被误判成拖离）。
//!
//! ## 无位置反馈环
//!
//! 模型只读「系统提议矩形 + 本次拖拽内累积的游标位移」，**从不读窗口实际位置**。
//! 系统移动循环的锚点（`ptDrag`）在循环开始时固定，我们的改写不会回灌到下一次
//! 提议矩形，因此不存在"越吸越偏"的累积。这一点由 `TASK_DOCK_MAGNET_TRACE=1`
//! 的轨迹（proposed vs applied）在真机上验证。
//!
//! ## 拖离解除的鼠标锚定（v0.7）
//!
//! 拖离解除发生在**原生拖拽循环内**：前端判定拖离意图后走 `set_undock_anchor`
//! 挂起一次锚定请求，`WM_MOVING` 在下一帧把窗口一次性改写为「模式尺寸 +
//! 标题栏中心对齐光标」的目标矩形（`undock_anchor_rect`）。这样：
//! - 恢复尺寸与重新定位在同一个拖拽帧内原子完成，不出现"先按旧尺寸跟手、
//!   松手后再瞬移"的两段式跳变；
//! - `DragAnchor` 立即重锚到目标矩形，后续帧继续 1:1 跟手，用户无需松手重抓；
//! - 尺寸/位置只由原生拖拽循环写，React 不参与逐帧定位（无争抢）。
//!
//! 请求的生命周期：`request_undock_anchor` 置位 → 下一帧 `WM_MOVING` 消费并置
//! `ANCHOR_APPLIED` → 前端在尺寸恢复确认后 `take_undock_anchor_applied` 查询；
//! 若请求时拖拽已结束（`WM_EXITSIZEMOVE` 先到），请求就地作废，由前端按实际
//! 恢复后的尺寸自行定位（`undockAnchorTarget`，跨端同口径）。`WM_ENTERSIZEMOVE`
//! 会清掉陈旧请求——它只可能来自上一轮已收尾的解除，不得影响新一轮拖拽。
//! 按钮解除 / 打开完整页 / 托盘唤回等非拖拽路径**不**发起该请求。

pub(crate) use std::cell::RefCell;
pub(crate) use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, Ordering};
pub(crate) use std::sync::Mutex;

mod geometry;
mod runtime;
#[cfg(windows)]
mod win;

pub use geometry::*;
pub use runtime::*;

// ── 窗口过程（子类化）───────────────────────────────────────

#[cfg(windows)]
pub use win::{in_size_move, install, installed, uninstall};

#[cfg(not(windows))]
pub fn in_size_move(_hwnd: isize) -> bool {
    false
}

#[cfg(not(windows))]
pub fn install(_hwnd: isize) -> bool {
    false
}
#[cfg(not(windows))]
pub fn uninstall(_hwnd: isize) {}
#[cfg(not(windows))]
pub fn installed() -> bool {
    false
}

/// 窗口销毁时卸载子类化：句柄被系统复用后，残留的原窗口过程指针会把
/// 新窗口的 wndproc 写坏（`window_shape::watch_destroy` 同一动机）。
pub fn watch_destroy<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>) {
    let hwnd = win.hwnd().map(|h| h.0 as isize).ok();
    win.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            uninstall(hwnd.unwrap_or(0));
        }
    });
}

#[cfg(test)]
#[cfg(test)]
mod tests;
