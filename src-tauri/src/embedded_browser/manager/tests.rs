use super::*;

#[test]
fn tab_id_validation_rejects_unsafe_labels() {
    assert!(validate_tab_id("b1-ab_2").is_ok());
    assert!(validate_tab_id("").is_err());
    assert!(validate_tab_id("bad id").is_err());
    assert!(validate_tab_id("bad/id").is_err());
    assert!(validate_tab_id(&"a".repeat(41)).is_err());
    assert_eq!(tab_label("t1"), "browser-tab-t1");
}

#[test]
fn bounds_sanitize_non_finite_and_tiny_sizes() {
    let b = Bounds {
        x: f64::NAN,
        y: f64::INFINITY,
        width: 0.0,
        height: -5.0,
    };
    let s = b.sanitized();
    assert_eq!(s.x, 0.0);
    assert_eq!(s.y, 0.0);
    assert_eq!(s.width, 1.0);
    assert_eq!(s.height, 1.0);
}

#[test]
fn deferred_suspend_token_cancels_on_show_and_reschedule() {
    let state = BrowserState::new();
    state.insert_tab("t1", "https://example.com/");
    state.insert_tab("t2", "https://example.com/");
    state.mark_visible("t2");

    // 隐藏的 t1 登记一次挂起，到点可消费（只放行一次）
    let token1 = state.begin_deferred_suspend("t1").expect("隐藏标签应可登记挂起");
    assert!(state.take_deferred_suspend("t1", token1));
    assert!(!state.take_deferred_suspend("t1", token1));

    // 窗口期内重新显示（切回）→ 旧 token 作废
    let token2 = state.begin_deferred_suspend("t1").expect("t1 仍隐藏可再次登记");
    state.mark_visible("t1");
    assert!(!state.take_deferred_suspend("t1", token2));

    // 重新调度（例如反复重新激活其它标签）→ 旧 token 作废，新 token 生效
    state.mark_visible("t2");
    let token3 = state.begin_deferred_suspend("t1").unwrap();
    let token4 = state.begin_deferred_suspend("t1").unwrap();
    assert_ne!(token3, token4);
    assert!(!state.take_deferred_suspend("t1", token3));
    assert!(state.take_deferred_suspend("t1", token4));

    // 当前可见标签不登记挂起；全部隐藏（clear_visible）后恢复可登记
    assert!(state.begin_deferred_suspend("t2").is_none());
    state.clear_visible();
    assert!(state.begin_deferred_suspend("t2").is_some());

    // 关闭标签后 token 失效
    let token5 = state.begin_deferred_suspend("t1").unwrap();
    state.remove_tab("t1");
    assert!(!state.take_deferred_suspend("t1", token5));
}

#[test]
fn audio_state_updates_dedupe_and_keep_other_field() {
    let state = BrowserState::new();
    state.insert_tab("t1", "https://example.com/");
    assert!(state.update_audio_state("missing", Some(true), None).is_none());

    let playing = state
        .update_audio_state("t1", Some(true), None)
        .expect("播放状态变化应返回补丁");
    assert_eq!(playing.playing, Some(true));
    assert_eq!(playing.muted, None);
    // 同值重复上报不产生补丁（命令与 WebView2 事件去重）
    assert!(state.update_audio_state("t1", Some(true), None).is_none());

    let muted = state
        .update_audio_state("t1", None, Some(true))
        .expect("静音状态变化应返回补丁");
    assert_eq!(muted.playing, None);
    assert_eq!(muted.muted, Some(true));

    let both = state
        .update_audio_state("t1", Some(false), Some(false))
        .expect("两个字段同时变化");
    assert_eq!(both.playing, Some(false));
    assert_eq!(both.muted, Some(false));
    assert!(state.update_audio_state("t1", Some(false), Some(false)).is_none());
}
