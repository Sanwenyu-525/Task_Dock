use super::*;
use std::time::Duration;

fn local() -> ShellState {
    let mut state = ShellState::initial();
    state.enabled = true;
    state
}

fn primary() -> (RectPx, f64) {
    (
        RectPx {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        },
        1.0,
    )
}

fn secondary_screen() -> (RectPx, f64) {
    (
        RectPx {
            left: -1600,
            top: -100,
            right: 0,
            bottom: 800,
        },
        1.25,
    )
}

fn open(state: &mut ShellState, kind: PanelKind) -> PanelOpen {
    state
        .begin_panel_open(kind, None, Some(primary()), None, Instant::now())
        .unwrap()
}

fn captured(state: &ShellState) -> PanelSessionId {
    let wire = state.current_panel_stamp().session_wire().unwrap();
    state
        .capture_launch_session(windows::MENU_LABEL, Some(&wire))
        .unwrap()
}

/// 和两个真实 IPC 共用的纯会话解释、真实 ShellState 转移；不创建实际窗口。
fn conditional_close(state: &mut ShellState, expected: Option<&str>) -> Option<PanelClose> {
    match CloseIntent::from_wire(expected) {
        CloseIntent::Manual => state.begin_panel_close(None),
        CloseIntent::Session(session) => state.begin_panel_close(Some(session)),
        CloseIntent::Ignore => None,
    }
}

#[test]
fn failed_navigation_result_keeps_original_session_and_success_closes_once() {
    let mut state = local();
    let opened = open(&mut state, PanelKind::Menu);
    let origin = captured(&state);
    // 用真正统一导航结果的失败状态，不把正常返回 Result::Ok 当业务成功。
    let failure =
        crate::navigation::NavigationResult::failure("fixture", "open_app", "unavailable");
    assert!(!failure.success);
    assert_eq!(
        launch_completion_session(failure.success, Some(origin)),
        None
    );
    assert_eq!(state.panel, Some(PanelKind::Menu));
    assert_eq!(state.current_panel_session(), Some(origin));
    assert!(state.panel_open_effect_is_current(opened.stamp));

    let token = launch_completion_session(true, Some(origin)).unwrap();
    let closed = state.begin_panel_close(Some(token)).unwrap();
    assert_eq!(closed.previous, Some(PanelKind::Menu));
    assert_eq!(closed.stamp.session(), Some(origin));
    assert!(state.panel_close_effect_is_current(closed.stamp));
    assert!(state.begin_panel_close(Some(token)).is_none());
    assert_eq!(state.panel, None);
}

#[test]
fn old_launch_cannot_close_new_different_panel() {
    let mut state = local();
    let first = open(&mut state, PanelKind::Menu);
    let origin = captured(&state);
    let newer = open(&mut state, PanelKind::Search);
    assert_ne!(first.stamp.session(), newer.stamp.session());
    let late = launch_completion_session(true, Some(origin)).unwrap();
    assert!(state.begin_panel_close(Some(late)).is_none());
    assert_eq!(state.panel, Some(PanelKind::Search));
    assert!(state.panel_open_effect_is_current(newer.stamp));
    assert!(!state.panel_open_effect_is_current(first.stamp));
}

#[test]
fn no_origin_and_non_menu_callers_never_get_automatic_close_right() {
    let mut state = local();
    assert_eq!(
        state.capture_launch_session(windows::MENU_LABEL, None),
        None
    );
    let no_origin = state.capture_launch_session(windows::DOCK_LABEL, None);
    let opened = open(&mut state, PanelKind::Quick);
    let valid = opened.stamp.session_wire().unwrap();
    assert_eq!(launch_completion_session(true, no_origin), None);
    // 无 token 的共享 MENU 或其它壳层，即便提供了当前 token 也不能获得自动关闭权。
    assert_eq!(
        state.capture_launch_session(windows::MENU_LABEL, None),
        None
    );
    for label in [
        windows::DOCK_LABEL,
        windows::DOCKPOP_LABEL,
        "desktop-shell-secondary-2",
        "workspace",
    ] {
        assert_eq!(state.capture_launch_session(label, Some(&valid)), None);
        assert_eq!(state.capture_launch_session(label, None), None);
    }
    assert_eq!(state.panel, Some(PanelKind::Quick));
    assert!(state.panel_open_effect_is_current(opened.stamp));
}

#[test]
fn same_screen_focus_preserves_session_but_cross_screen_relocation_changes_it() {
    let time = Instant::now();
    let mut state = local();
    let first = state
        .begin_panel_open(PanelKind::Menu, None, Some(primary()), Some(1), time)
        .unwrap();
    assert_eq!(first.action, PanelOpening::Changed);
    let focus = state
        .begin_panel_open(
            PanelKind::Menu,
            Some(primary()),
            Some(primary()),
            Some(2),
            time + Duration::from_secs(1),
        )
        .unwrap();
    assert_eq!(focus.action, PanelOpening::FocusOnly);
    assert_eq!(focus.stamp, first.stamp);
    assert_eq!(state.panel_opened_at, Some(time));
    assert_eq!(state.panel_return_hwnd, 1);
    let relocated = state
        .begin_panel_open(
            PanelKind::Menu,
            Some(secondary_screen()),
            Some(primary()),
            Some(3),
            time + Duration::from_secs(2),
        )
        .unwrap();
    assert_eq!(relocated.action, PanelOpening::Relocated);
    assert_ne!(relocated.stamp.session(), first.stamp.session());
    assert_eq!(state.panel_opened_at, Some(time + Duration::from_secs(2)));
    assert_eq!(state.panel_return_hwnd, 1);
    assert_eq!(state.flyout_monitor, Some(secondary_screen()));
    assert!(state.begin_panel_close(first.stamp.session()).is_none());
    assert_eq!(state.panel, Some(PanelKind::Menu));
    assert!(state.panel_open_effect_is_current(relocated.stamp));
}

#[test]
fn main_thread_queued_hide_and_foreground_effects_recheck_transition() {
    let mut state = local();
    let first = open(&mut state, PanelKind::Menu);
    let closed = state.begin_panel_close(first.stamp.session()).unwrap();
    assert!(state.panel_close_effect_is_current(closed.stamp));
    assert!(!state.panel_open_effect_is_current(first.stamp));
    let second = open(&mut state, PanelKind::Search);
    // 真实 hide 主线程闭包使用此判定；旧隐藏和旧置前都应跳过，不能影响新窗口。
    assert!(!state.panel_close_effect_is_current(closed.stamp));
    assert!(!state.panel_open_effect_is_current(first.stamp));
    assert!(state.panel_open_effect_is_current(second.stamp));
    let second_closed = state.begin_panel_close(second.stamp.session()).unwrap();
    // 即使后来第二个会话也已关闭，第一条 hide 仍是旧代。
    assert!(!state.panel_close_effect_is_current(closed.stamp));
    assert!(state.panel_close_effect_is_current(second_closed.stamp));
}

#[test]
fn optional_close_token_rejects_malformed_or_stale_without_manual_fallback() {
    let mut state = local();
    let first = open(&mut state, PanelKind::Search);
    let wire = first.stamp.session_wire().unwrap();
    for bad in [
        "",
        "0",
        "01",
        "+1",
        "-1",
        " 1",
        "1 ",
        "18446744073709551616",
        "真实",
    ] {
        assert!(PanelSessionId::parse(bad).is_none());
        assert!(conditional_close(&mut state, Some(bad)).is_none());
        assert!(state
            .capture_launch_session(windows::MENU_LABEL, Some(bad))
            .is_none());
    }
    assert!(conditional_close(&mut state, Some(&wire)).is_some());
    let second = open(&mut state, PanelKind::Search);
    assert_ne!(second.stamp, first.stamp);
    assert!(conditional_close(&mut state, Some(&wire)).is_none());
    assert_eq!(
        state.capture_launch_session(windows::MENU_LABEL, Some(&wire)),
        None
    );
    // 普通即时close依旧支持无参。
    assert!(conditional_close(&mut state, None).is_some());
    assert!(state.panel.is_none());
}

#[test]
fn invalidation_across_disable_enable_never_reuses_session_and_never_hides_new() {
    let mut state = local();
    let first = open(&mut state, PanelKind::Menu);
    state.enabled = false;
    let disabled = state.invalidate_panel();
    assert_eq!(disabled.stamp.session(), first.stamp.session());
    assert!(state.panel_close_effect_is_current(disabled.stamp));
    assert!(state
        .begin_panel_open(PanelKind::Menu, None, Some(primary()), None, Instant::now())
        .is_err());
    state.enabled = true;
    state.invalidate_panel(); // 真实启用分支也作废旧代
    let second = open(&mut state, PanelKind::Menu);
    assert_ne!(second.stamp.session(), first.stamp.session());
    assert!(!state.panel_close_effect_is_current(disabled.stamp));
    assert!(state.begin_panel_close(first.stamp.session()).is_none());
}

#[test]
fn event_payload_uses_same_opaque_session_and_monotonic_seq_as_state() {
    let mut state = local();
    let menu = open(&mut state, PanelKind::Menu);
    assert_eq!(menu.stamp, state.current_panel_stamp());
    let open_event = serde_json::to_value(PanelEvent::new(
        Some(PanelKind::Menu),
        true,
        "ui",
        true,
        menu.stamp,
    ))
    .unwrap();
    assert_eq!(
        open_event,
        serde_json::json!({
            "panel":"menu","open":true,"reason":"ui","focusSearch":true,
            "sessionId":"1","transitionSeq":"1"
        })
    );
    let search = open(&mut state, PanelKind::Search);
    let compat = serde_json::to_value(MenuVisibilityEvent::new(
        false,
        "ui",
        false,
        search.stamp.with_session(search.previous_session),
    ))
    .unwrap();
    assert_eq!(
        compat,
        serde_json::json!({
            "open":false,"reason":"ui","focusSearch":false,"sessionId":"1","transitionSeq":"2"
        })
    );
    assert_eq!(
        state.current_panel_stamp().session_wire().as_deref(),
        Some("2")
    );
    assert_eq!(state.current_panel_stamp().transition_wire(), "2");
    let closed = state.begin_panel_close(search.stamp.session()).unwrap();
    let close = serde_json::to_value(PanelEvent::new(
        closed.previous,
        false,
        "launch",
        false,
        closed.stamp,
    ))
    .unwrap();
    assert_eq!(
        close,
        serde_json::json!({
            "panel":"search","open":false,"reason":"launch","focusSearch":false,
            "sessionId":"2","transitionSeq":"3"
        })
    );
    assert_eq!(state.current_panel_stamp().session_wire(), None);
    assert_eq!(state.current_panel_stamp().transition_wire(), "3");
    let disabled = state.invalidate_panel();
    let disable_event = serde_json::to_value(PanelEvent::new(
        None,
        false,
        "disable",
        false,
        disabled.stamp,
    ))
    .unwrap();
    assert_eq!(disable_event["sessionId"], serde_json::Value::Null);
    assert_eq!(disable_event["transitionSeq"], "4");
}

#[test]
fn sequence_exhaustion_never_reuses_token_or_prevents_last_cleanup() {
    let mut state = local();
    state.panel_transition_seq = u64::MAX - 2;
    let opened = open(&mut state, PanelKind::Menu);
    assert_eq!(opened.stamp.transition, u64::MAX - 1);
    let closed = state.begin_panel_close(opened.stamp.session()).unwrap();
    assert_eq!(closed.stamp.transition, u64::MAX);
    assert!(state.panel.is_none());
    assert!(state
        .begin_panel_open(PanelKind::Menu, None, Some(primary()), None, Instant::now())
        .is_err());
    assert_eq!(state.current_panel_stamp().transition, u64::MAX);
    state.invalidate_panel();
    assert_eq!(state.current_panel_stamp().transition, u64::MAX);
}
