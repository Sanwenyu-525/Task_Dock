//! A passive tray-only tooltip surface. Native lifecycle generations and
//! request sequences reject late hover updates and late layout acknowledgments.
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager};

use super::{geometry, windows};
use crate::error::{AppError, AppResult};

pub const EVENT: &str = "desktop-shell://tray-tooltip";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TipSpec {
    text: String,
    anchor_right: f64,
    above: f64,
}

impl TipSpec {
    fn valid(&self) -> bool {
        !self.text.trim().is_empty()
            && self.text.len() <= 16_384
            && self.anchor_right.is_finite()
            && (0.0..=geometry::TRAY_MAX_WIDTH).contains(&self.anchor_right)
            && self.above.is_finite()
            && (0.0..=geometry::DOCK_HEIGHT + 24.0).contains(&self.above)
    }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    epoch: u64,
    seq: u64,
    active: bool,
    spec: Option<TipSpec>,
}

impl Snapshot {
    const fn new() -> Self {
        Self { epoch: 0, seq: 0, active: false, spec: None }
    }

    fn reset(&mut self, active: bool) {
        self.epoch = self.epoch.saturating_add(1);
        self.seq = 0;
        self.active = active;
        self.spec = None;
    }

    fn set_active_for_shell(&mut self, requested: bool, enabled: bool, native_preview: bool, exists: bool) -> bool {
        let active = requested && enabled && !native_preview && exists;
        if self.active == active { return false; }
        self.reset(active);
        true
    }

    fn update(&mut self, enabled: bool, native_preview: bool, epoch: u64, seq: u64, spec: Option<TipSpec>) -> bool {
        if !enabled || native_preview || !self.active || self.epoch != epoch || seq <= self.seq
            || spec.as_ref().is_some_and(|tip| !tip.valid())
        {
            return false;
        }
        self.seq = seq;
        self.spec = spec;
        true
    }

    fn is_current(&self, epoch: u64, seq: u64) -> bool {
        self.epoch == epoch && self.seq == seq
    }

    fn if_current(&self, epoch: u64, seq: u64, action: impl FnOnce()) {
        if self.is_current(epoch, seq) { action(); }
    }

    fn may_show(&self, enabled: bool, native_preview: bool, epoch: u64, seq: u64) -> bool {
        enabled && !native_preview && self.active && self.is_current(epoch, seq) && self.spec.is_some()
    }
}

static STATE: Mutex<Snapshot> = Mutex::new(Snapshot::new());

fn state() -> MutexGuard<'static, Snapshot> {
    STATE.lock().unwrap_or_else(|error| error.into_inner())
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Request {
    SourceReady,
    SourceUpdate { epoch: u64, seq: u64, spec: Option<TipSpec> },
    SurfaceReady,
    LayoutReady { epoch: u64, seq: u64 },
}

fn allowed(label: &str, request: &Request) -> bool {
    match request {
        Request::SourceReady | Request::SourceUpdate { .. } => label == windows::TRAY_LABEL,
        Request::SurfaceReady | Request::LayoutReady { .. } => label == windows::TRAYTIP_LABEL,
    }
}

fn hide_surface(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(windows::TRAYTIP_LABEL) {
        let _ = window.hide();
    }
}

fn emit_surface(app: &AppHandle, snapshot: &Snapshot) {
    if let Err(error) = app.emit_to(windows::TRAYTIP_LABEL, EVENT, snapshot) {
        let current = state();
        current.if_current(snapshot.epoch, snapshot.seq, || hide_surface(app));
        tracing::debug!("tray tooltip event unavailable: {error}");
    }
}

fn emit_reset(app: &AppHandle, snapshot: &Snapshot) {
    emit_surface(app, snapshot);
    let _ = app.emit_to(windows::TRAY_LABEL, EVENT, snapshot);
}

/// Opening the passive window is deferred until its current content is laid
/// out. On shell hide or native-preview reset, immediately hide/invalidate it.
/// No taskbar frame, popup interaction flag or real system action is changed.
pub(super) fn set_active(app: &AppHandle, requested: bool) {
    let exists = windows::tray_tip_surface_available(app);
    let snapshot = {
        // Canonical order: tooltip state, then shell state. Drop the shell
        // guard BEFORE any native window calls, even on an inactive request.
        let mut state = state();
        let (enabled, preview) = if requested {
            let shell = super::lock_state();
            (shell.enabled, shell.native_preview)
        } else {
            (false, false)
        };
        if !state.set_active_for_shell(requested, enabled, preview, exists) {
            if !state.active { hide_surface(app); }
            return;
        }
        hide_surface(app);
        state.clone()
    };
    emit_reset(app, &snapshot);
}

/// Shell transitions acquire this BEFORE the shell state lock. Invalidate
/// while changing enabled/native_preview, then finish after dropping that
/// lock. Never call native/UI APIs while holding ShellState. Holding the small
/// tooltip guard serializes against a layout ack already about to show.
pub(super) struct TransitionGuard {
    tip: MutexGuard<'static, Snapshot>,
}
pub(super) fn begin_transition() -> TransitionGuard {
    TransitionGuard { tip: state() }
}
impl TransitionGuard {
    pub(super) fn invalidate(&mut self) { self.tip.reset(false); }
    pub(super) fn finish(self, app: &AppHandle) {
        hide_surface(app);
        let snapshot = self.tip.clone();
        drop(self);
        emit_reset(app, &snapshot);
    }
}

pub fn request(app: &AppHandle, label: &str, request: Request) -> AppResult<Snapshot> {
    if !allowed(label, &request) {
        return Err(AppError::Forbidden("窗口无权操作托盘提示".into()));
    }
    match request {
        Request::SourceReady => {
            let snapshot = {
                let mut state = state();
                let active = {
                    let shell = super::lock_state();
                    state.active && shell.enabled && !shell.native_preview
                };
                state.reset(active);
                hide_surface(app);
                state.clone()
            };
            // Source reload invalidates every earlier hover request.
            emit_reset(app, &snapshot);
            Ok(snapshot)
        }
        Request::SourceUpdate { epoch, seq, spec } => {
            let (accepted, snapshot) = {
                let mut state = state();
                let accepted = {
                    let shell = super::lock_state();
                    state.update(shell.enabled, shell.native_preview, epoch, seq, spec)
                };
                // Invalidate old pixels immediately, including a source clear.
                // Only a new layout acknowledgment may present another tip.
                if accepted { hide_surface(app); }
                (accepted, state.clone())
            };
            if accepted {
                // Reconcile the independent fixed rect before the UI measures.
                // Stable rects are short-circuited by place_window.
                if snapshot.spec.is_some() && !windows::place_tray_tip_surface(app) {
                    // Geometry can fail after a newer tip has already been
                    // accepted or presented. Only the exact request may hide.
                    let current = state();
                    current.if_current(snapshot.epoch, snapshot.seq, || hide_surface(app));
                }
                emit_surface(app, &snapshot);
            }
            Ok(snapshot)
        }
        Request::SurfaceReady => Ok(state().clone()),
        Request::LayoutReady { epoch, seq } => {
            // Keep the private tooltip state locked across visibility change:
            // a concurrent native hide cannot be undone by an old ack.
            let state = state();
            let permitted = {
                let shell = super::lock_state();
                state.may_show(shell.enabled, shell.native_preview, epoch, seq)
            };
            if permitted
                && app.get_webview_window(windows::TRAY_LABEL)
                    .is_some_and(|window| window.is_visible().unwrap_or(false))
            {
                if let Some(window) = app.get_webview_window(windows::TRAYTIP_LABEL) {
                    if windows::tray_tip_surface_available(app)
                        && windows::place_tray_tip_surface(app)
                    {
                        match window.is_visible() {
                            Ok(true) => {}
                            Ok(false) => {
                                if let Err(error) = window.show() {
                                    tracing::debug!("托盘提示显示不可用: {error}");
                                    let _ = window.hide();
                                }
                            }
                            Err(_) => { let _ = window.hide(); }
                        }
                    } else {
                        let _ = window.hide();
                    }
                }
            }
            Ok(state.clone())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> TipSpec {
        TipSpec { text: "托盘提示".into(), anchor_right: 25.0, above: 60.0 }
    }
    #[test]
    fn tray_tip_accepts_only_current_ordered_requests_and_current_layout_ack() {
        let mut model = Snapshot::new();
        assert!(!model.update(true, false, 0, 1, Some(sample())));
        model.reset(true);
        assert!(model.update(true, false, 1, 2, Some(sample())));
        assert!(!model.update(true, false, 1, 1, Some(sample())));
        assert!(!model.may_show(true, false, 1, 1));
        assert!(model.may_show(true, false, 1, 2));
        assert!(model.update(true, false, 1, 3, None));
        assert!(!model.may_show(true, false, 1, 2));
        assert!(!model.may_show(true, false, 1, 3));
        model.reset(false);
        model.reset(true);
        assert!(!model.update(true, false, 1, 4, Some(sample())));
        assert!(!model.may_show(true, false, 1, 2));
        assert!(model.update(true, false, 3, 1, Some(sample())));
    }
    #[test]
    fn tray_tip_stale_preplacement_failure_cannot_hide_current_presentation() {
        let mut model = Snapshot::new();
        model.reset(true);
        let epoch = model.epoch;
        assert!(model.update(true, false, epoch, 1, Some(sample())));
        assert!(model.update(true, false, epoch, 2, Some(sample())));
        let mut hides = 0;
        model.if_current(epoch, 1, || hides += 1);
        assert_eq!(hides, 0);
        assert!(model.may_show(true, false, epoch, 2));
        model.if_current(epoch, 2, || hides += 1);
        assert_eq!(hides, 1);
        model.reset(false);
        model.reset(true);
        assert!(model.update(true, false, model.epoch, 1, Some(sample())));
        model.if_current(epoch, 2, || hides += 1);
        assert_eq!(hides, 1);
    }

    #[test]
    fn tray_tip_roles_are_disjoint_and_unrelated_windows_cannot_publish() {
        for (label, source, surface) in [
            (windows::TRAY_LABEL, true, false),
            (windows::TRAYTIP_LABEL, false, true),
            (windows::DOCKPOP_LABEL, false, false),
            ("main", false, false),
        ] {
            assert_eq!(allowed(label, &Request::SourceReady), source);
            assert_eq!(allowed(label, &Request::SourceUpdate { epoch: 1, seq: 1, spec: Some(sample()) }), source);
            assert_eq!(allowed(label, &Request::SurfaceReady), surface);
            assert_eq!(allowed(label, &Request::LayoutReady { epoch: 1, seq: 1 }), surface);
        }
    }
    #[test]
    fn tray_tip_rejects_invalid_spec_without_consuming_sequence() {
        let mut model = Snapshot::new();
        model.reset(true);
        let mut bad = sample();
        bad.anchor_right = f64::INFINITY;
        assert!(!model.update(true, false, 1, 1, Some(bad)));
        assert_eq!(model.seq, 0);
        assert!(model.update(true, false, 1, 1, Some(sample())));
    }

    #[test]
    fn exit_restore_three_islands_does_not_reactivate_tip_or_accept_old_ack() {
        let mut model = Snapshot::new();
        assert!(model.set_active_for_shell(true, true, false, true));
        let old_epoch = model.epoch;
        assert!(model.update(true, false, old_epoch, 1, Some(sample())));
        // The production guard also independently checks actual ShellState:
        // even before reset, disabled cannot publish or present stale content.
        assert!(!model.update(false, false, old_epoch, 2, Some(sample())));
        assert!(!model.may_show(false, false, old_epoch, 1));
        // disable/shutdown invalidate under the shell transition lock.
        model.reset(false);
        // autohide::stop_and_show calls show_primary_islands while disabled.
        assert!(!model.set_active_for_shell(true, false, false, true));
        assert!(!model.active);
        assert!(!model.update(false, false, old_epoch, 3, Some(sample())));
        assert!(!model.may_show(false, false, old_epoch, 1));
        // A legitimate later enable is a different epoch, not an old ack.
        assert!(model.set_active_for_shell(true, true, false, true));
        assert!(!model.update(true, false, old_epoch, 4, Some(sample())));
        assert!(!model.may_show(true, false, old_epoch, 1));
        assert!(model.update(true, false, model.epoch, 1, Some(sample())));
        assert!(model.may_show(true, false, model.epoch, 1));
    }

    #[test]
    fn native_preview_stop_and_show_does_not_reactivate_until_actual_exit() {
        let mut model = Snapshot::new();
        assert!(model.set_active_for_shell(true, true, false, true));
        let old_epoch = model.epoch;
        assert!(model.update(true, false, old_epoch, 1, Some(sample())));
        // Independent real flag gate even if the previous tooltip was active.
        assert!(!model.update(true, true, old_epoch, 2, Some(sample())));
        assert!(!model.may_show(true, true, old_epoch, 1));
        model.reset(false);
        assert!(!model.set_active_for_shell(true, true, true, true));
        assert!(!model.active);
        // Exiting preview shows islands *before* secondary_watch clears the
        // native flag. Only an actual false preview flag may activate.
        assert!(!model.set_active_for_shell(true, true, true, true));
        assert!(model.set_active_for_shell(true, true, false, true));
        assert!(!model.update(true, false, old_epoch, 9, Some(sample())));
        assert!(!model.may_show(true, false, old_epoch, 1));
        assert!(model.update(true, false, model.epoch, 1, Some(sample())));
    }
}
