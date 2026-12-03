//! 右键菜单显示状态机（2026-11-28）：把「该不该显示」收敛为后端一次纯决策。
//!
//! 背景：旧 `show_target` 收到一次事件就完整执行 show + set_focus + emit，
//! 没有任何「已经在显示」的判定；前端再用 `document.visibilityState` 反推是否
//! 首次显示。两处都不够可靠：托盘右键被重复投递时窗口会二次显示/二次播动画，
//! 而 WebView2 在 `hide()` 后的可见性上报并不稳定（可能永远 "visible"，导致
//! 再也不会播动画）。因此状态只有这里一个权威来源，前端只消费 `first_show`。

use std::sync::Mutex;

use super::geometry::Target;

/// 菜单显示状态：`seq` 只在「隐藏 → 显示」递增，`variant` 记录当前变体。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct MenuShowState {
    visible: bool,
    pub(super) seq: u64,
    pub(super) variant: &'static str,
}

impl MenuShowState {
    const INITIAL: Self = Self {
        visible: false,
        seq: 0,
        variant: "tray",
    };
}

/// 一次显示请求的裁决结果。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ShowDecision {
    /// 隐藏 → 显示：完整显示流程，前端播放一次入场动画（`seq` 递增）。
    First { seq: u64 },
    /// 已显示但锚点/变体变化：只重定位并由工作区收放高度，不重放动画。
    Reposition,
    /// 已显示且目标未变：合并重复请求，不改几何、不再发 show 事件。
    Coalesced,
}

/// 显示状态的唯一权威来源（`visible` 表示窗口处于「已显示」状态）。
static SHOW_STATE: Mutex<MenuShowState> = Mutex::new(MenuShowState::INITIAL);

pub(super) fn decide_show(state: MenuShowState, target_changed: bool) -> ShowDecision {
    if !state.visible {
        ShowDecision::First {
            seq: state.seq.saturating_add(1),
        }
    } else if target_changed {
        ShowDecision::Reposition
    } else {
        ShowDecision::Coalesced
    }
}

/// 同一目标判定：物理像素差 <0.5 视为同一点（吸收托盘 rect 浮点/取整抖动）。
pub(super) fn same_target(a: Target, b: Target) -> bool {
    const EPS: f64 = 0.5;
    match (a, b) {
        (Target::Anchor(ax, ay), Target::Anchor(bx, by)) => {
            (ax - bx).abs() <= EPS && (ay - by).abs() <= EPS
        }
        (Target::Tab { tab: t1, edge: e1 }, Target::Tab { tab: t2, edge: e2 }) => {
            e1 == e2 && t1.x == t2.x && t1.y == t2.y && t1.w == t2.w && t1.h == t2.h
        }
        _ => false,
    }
}

/// 事实对齐后的显示状态：自维护状态 **且** 窗口真实可见才算「已显示」。
/// 窗口被系统或其他路径隐藏后，即使状态残留 `visible` 也会重新走 `First`，
/// 不会把一次真实打开当成重复请求吞掉。
pub(super) fn effective_state(observed_visible: bool) -> MenuShowState {
    let state = *SHOW_STATE.lock().unwrap_or_else(|e| e.into_inner());
    MenuShowState {
        visible: state.visible && observed_visible,
        ..state
    }
}

/// 成功 show 之后写回「已显示」；`seq` 沿用本次裁决值，重复请求不再递增。
pub(super) fn note_shown(seq: u64, variant: &'static str) {
    let mut state = SHOW_STATE.lock().unwrap_or_else(|e| e.into_inner());
    *state = MenuShowState {
        visible: true,
        seq,
        variant,
    };
}

/// 任何隐藏路径（hide 命令 / 失焦延迟关闭 / 窗口销毁）都回写「已隐藏」，
/// 使下一次显示重新走 `First`（重新播放入场动画）。
pub(super) fn note_hidden() {
    let mut state = SHOW_STATE.lock().unwrap_or_else(|e| e.into_inner());
    state.visible = false;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tab_popups::ScreenRect;

    fn state(visible: bool, seq: u64) -> MenuShowState {
        MenuShowState {
            visible,
            seq,
            variant: "tray",
        }
    }

    fn tab_rect() -> ScreenRect {
        ScreenRect {
            x: 10,
            y: 20,
            w: 32,
            h: 120,
        }
    }

    #[test]
    fn hidden_menu_shows_and_bumps_seq() {
        // 隐藏 → 显示：完整显示流程，seq 递增（前端据此播一次入场动画）
        assert_eq!(
            decide_show(state(false, 0), false),
            ShowDecision::First { seq: 1 }
        );
        // 关闭后再次打开始终是新的一次「首帧」，seq 持续递增（不回绕）
        assert_eq!(
            decide_show(state(false, 1), false),
            ShowDecision::First { seq: 2 }
        );
        // 目标变化不影响「隐藏 → 显示」的判定：仍是首帧
        assert_eq!(
            decide_show(state(false, 5), true),
            ShowDecision::First { seq: 6 }
        );
    }

    #[test]
    fn visible_menu_coalesces_duplicate_show_requests() {
        // 同一次右键被重复投递：已显示且目标未变 → 合并（不 show / 不 emit / 不重播动画）
        assert_eq!(decide_show(state(true, 1), false), ShowDecision::Coalesced);
        assert_eq!(decide_show(state(true, 7), false), ShowDecision::Coalesced);
    }

    #[test]
    fn visible_menu_repositions_without_replaying_animation() {
        // 已显示但锚点/变体变了：只重定位，仍不重放动画（seq 不递增）
        assert_eq!(decide_show(state(true, 3), true), ShowDecision::Reposition);
    }

    #[test]
    fn same_anchor_tolerates_subpixel_jitter() {
        // 托盘 rect 的浮点/取整抖动 <0.5 物理像素视为同一锚点（否则每次右键都重定位）
        assert!(same_target(
            Target::Anchor(100.0, 200.0),
            Target::Anchor(100.4, 199.7)
        ));
        // 明显不同的锚点（例如托盘移到另一处）必须判为变化
        assert!(!same_target(
            Target::Anchor(100.0, 200.0),
            Target::Anchor(103.0, 200.0)
        ));
        assert!(!same_target(
            Target::Anchor(100.0, 200.0),
            Target::Anchor(100.0, 260.0)
        ));
    }

    #[test]
    fn tab_target_compares_rect_and_edge() {
        let rect = tab_rect();
        assert!(same_target(
            Target::Tab { tab: rect, edge: 1 },
            Target::Tab { tab: rect, edge: 1 }
        ));
        // 换停靠边 = 展开方向变了，必须重定位
        assert!(!same_target(
            Target::Tab { tab: rect, edge: 1 },
            Target::Tab { tab: rect, edge: 3 }
        ));
        // 标签移动 = 锚点变化
        let moved = ScreenRect { x: 40, ..rect };
        assert!(!same_target(
            Target::Tab { tab: rect, edge: 1 },
            Target::Tab {
                tab: moved,
                edge: 1
            }
        ));
        // 托盘锚点与标签菜单不是同一目标：变体切换必须重定位
        assert!(!same_target(
            Target::Anchor(0.0, 0.0),
            Target::Tab { tab: rect, edge: 1 }
        ));
    }
}
