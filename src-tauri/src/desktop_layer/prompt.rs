//! 桌面层重命名临时窗口（`desktop-layer-prompt`）：桌面层窗口本身不放文本输入，
//! 重命名时按需创建一个普通可聚焦小窗，提交后由后端校验并调用既有重命名逻辑。
//!
//! 生命周期：桌面层打开 → 创建/显示；提交成功 → 销毁并广播结果事件；
//! Esc / 失焦 / 桌面层关闭 → 清理状态并销毁。失败时保留窗口与请求，供用户修正重试。

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, WebviewWindow};

use super::windows;
use crate::error::{AppError, AppResult};

/// 重命名成功事件（payload：`{ request_id, path, target }`），桌面层据此刷新桌面文件。
pub const EVENT_PROMPT_RESULT: &str = "desktop-layer://prompt-result";
/// 窗口刚显示时可能出现的瞬态失焦宽限；超过后失焦才视为用户取消。
const FOCUS_GRACE: Duration = Duration::from_millis(450);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Opening,
    Ready,
    Submitting,
    Closing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Action {
    None,
    Hide,
    Destroy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SubmissionOutcome {
    Success,
    Failure,
    Unknown,
}

struct PromptState {
    request_id: String,
    path: PathBuf,
    name: String,
    is_dir: bool,
    opened_at: Instant,
    phase: Phase,
    close_requested: bool,
    window_destroyed: bool,
    focus_revision: u64,
    focused: bool,
    // Captured at construction; never destroy/hide by a label that can be reused.
    window: Option<WebviewWindow>,
}

impl PromptState {
    fn finish_open(&mut self, shown: bool) -> Action {
        if shown && !self.close_requested && !self.window_destroyed {
            self.phase = Phase::Ready;
            self.opened_at = Instant::now();
            Action::None
        } else {
            self.phase = Phase::Closing;
            Action::Destroy
        }
    }

    fn observe_focus(&mut self, focused: bool) -> u64 {
        self.focus_revision = self.focus_revision.wrapping_add(1);
        self.focused = focused;
        self.focus_revision
    }

    fn blur_still_current(&self, revision: u64, elapsed: Duration) -> bool {
        self.phase == Phase::Ready
            && !self.close_requested
            && !self.window_destroyed
            && !self.focused
            && self.focus_revision == revision
            && elapsed >= FOCUS_GRACE
    }

    fn begin_submit(&mut self) -> AppResult<PathBuf> {
        if self.phase != Phase::Ready || self.close_requested || self.window_destroyed {
            return Err(AppError::Conflict("重命名正在处理或已关闭".into()));
        }
        self.phase = Phase::Submitting;
        // A previously posted blur cannot close a known-failure retry.
        self.focus_revision = self.focus_revision.wrapping_add(1);
        Ok(self.path.clone())
    }

    fn finish_submit(&mut self, outcome: SubmissionOutcome) -> Action {
        if self.phase != Phase::Submitting {
            return Action::None;
        }
        if outcome == SubmissionOutcome::Failure && !self.close_requested && !self.window_destroyed
        {
            self.phase = Phase::Ready;
            Action::None
        } else {
            // Unknown outcomes (e.g. worker panic) must not make a destructive
            // operation retryable; the source may already have been renamed.
            self.phase = Phase::Closing;
            Action::Destroy
        }
    }

    fn request_close(&mut self, force: bool) -> Action {
        match self.phase {
            Phase::Opening => {
                // The creation owner will dispose of the window, if it was created.
                self.close_requested = true;
                Action::None
            }
            Phase::Ready => {
                self.phase = Phase::Closing;
                Action::Destroy
            }
            Phase::Submitting if force => {
                // Cannot cancel a dispatched rename. Hide only this window; keep
                // the slot until the actual operation has completed.
                self.close_requested = true;
                Action::Hide
            }
            Phase::Closing if force => Action::Destroy,
            _ => Action::None,
        }
    }

    /// Destroy merely queues a native event. Release ownership only at the
    /// actual Destroyed callback (or when creation failed with no window).
    fn destroyed(&mut self) -> bool {
        self.window = None;
        self.window_destroyed = true;
        self.close_requested = true;
        matches!(self.phase, Phase::Ready | Phase::Closing)
    }
}

fn reserve_open(slot: &mut Option<PromptState>, state: PromptState) -> AppResult<()> {
    if slot.is_some() {
        return Err(AppError::Conflict(
            "已有重命名窗口，请先完成或取消当前操作".into(),
        ));
    }
    *slot = Some(state);
    Ok(())
}

fn matching_state<'a>(
    slot: &'a mut Option<PromptState>,
    request_id: &str,
) -> Option<&'a mut PromptState> {
    slot.as_mut().filter(|state| state.request_id == request_id)
}

/// Extract the exact window dispatcher and release the mutex BEFORE invoking Tauri.
/// The Closing slot remains until Destroyed, preventing a live replacement.
fn window_action(
    slot: &mut Option<PromptState>,
    action: Action,
) -> Option<(WebviewWindow, Action)> {
    let state = slot.as_ref()?;
    if action == Action::None {
        return None;
    }
    match state.window.as_ref() {
        Some(window) => Some((window.clone(), action)),
        None => {
            if action == Action::Destroy && state.phase == Phase::Closing {
                // Construction failed or the window was already destroyed.
                *slot = None;
            }
            None
        }
    }
}

fn dispatch_window_action(action: Option<(WebviewWindow, Action)>) {
    if let Some((window, action)) = action {
        let result = match action {
            Action::Hide => window.hide(),
            Action::Destroy => window.destroy(),
            Action::None => return,
        };
        if let Err(error) = result {
            // Do not release a Closing slot merely because dispatch failed.
            // A later force_close can retry on the same captured window.
            tracing::warn!("重命名窗口关闭操作失败: {error}");
        }
    }
}

/// 重命名窗口初始数据（不返回完整路径）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PromptInitial {
    pub request_id: String,
    pub name: String,
    pub is_dir: bool,
}

/// 重命名成功事件载荷。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PromptResult {
    pub request_id: String,
    pub path: String,
    pub target: String,
}

static PROMPT: Mutex<Option<PromptState>> = Mutex::new(None);

fn lock_prompt() -> MutexGuard<'static, Option<PromptState>> {
    PROMPT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 提交重命名前的最终校验与执行（可单测）：绝对路径 + 保护目录 + 既有 rename 逻辑。
pub fn apply_rename(raw_path: &Path, new_name: &str, protected: &[PathBuf]) -> AppResult<PathBuf> {
    let display = raw_path.to_string_lossy();
    let path = crate::file_workspace::validate_abs_path(&display)?;
    crate::file_workspace::ensure_not_protected(&path, protected)?;
    crate::file_workspace::rename(&path, new_name)
}

/// 当前重命名窗口的初始数据；窗口页面挂载后读取。
pub fn initial() -> Option<PromptInitial> {
    lock_prompt()
        .as_ref()
        .filter(|state| state.phase != Phase::Closing && !state.window_destroyed)
        .map(|state| PromptInitial {
            request_id: state.request_id.clone(),
            name: state.name.clone(),
            is_dir: state.is_dir,
        })
}

/// 打开重命名窗口：校验目标路径并创建全新临时窗口。
pub fn open(app: &AppHandle, raw_path: String) -> AppResult<PromptInitial> {
    let path = crate::file_workspace::validate_abs_path(&raw_path)?;
    let protected = crate::commands::file_workspace::protected_dirs(app);
    crate::file_workspace::ensure_not_protected(&path, &protected)?;
    let meta = std::fs::symlink_metadata(&path)
        .map_err(|error| AppError::NotFound(format!("路径不存在或已被移动：{error}")))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_owned)
        .ok_or_else(|| AppError::Validation("无法读取当前项目名称".into()))?;
    let request_id = uuid::Uuid::new_v4().to_string();
    let initial = PromptInitial {
        request_id: request_id.clone(),
        name: name.clone(),
        is_dir: meta.is_dir(),
    };
    {
        let mut slot = lock_prompt();
        reserve_open(
            &mut slot,
            PromptState {
                request_id: request_id.clone(),
                path,
                name,
                is_dir: initial.is_dir,
                opened_at: Instant::now(),
                phase: Phase::Opening,
                close_requested: false,
                window_destroyed: false,
                focus_revision: 0,
                focused: false,
                window: None,
            },
        )?;
    }

    let window = match windows::create_prompt_window(app, &request_id) {
        Ok(window) => window,
        Err(error) => {
            complete_open(&request_id, false);
            return Err(AppError::Unavailable(error));
        }
    };
    let can_show = {
        let mut slot = lock_prompt();
        match matching_state(&mut slot, &request_id) {
            Some(state) if !state.window_destroyed => {
                state.window = Some(window.clone());
                !state.close_requested
            }
            _ => false,
        }
    };
    let result = if can_show {
        windows::show_prompt_window(&window)
    } else {
        Err("重命名请求已取消".into())
    };
    let ready = complete_open(&request_id, result.is_ok());
    result.map_err(AppError::Unavailable)?;
    if !ready {
        return Err(AppError::Conflict("重命名请求已关闭".into()));
    }
    Ok(initial)
}

fn complete_open(request_id: &str, shown: bool) -> bool {
    let (ready, action) = {
        let mut slot = lock_prompt();
        let Some(state) = matching_state(&mut slot, request_id) else {
            return false;
        };
        let action = state.finish_open(shown);
        (
            state.phase == Phase::Ready,
            window_action(&mut slot, action),
        )
    };
    dispatch_window_action(action);
    ready
}

fn complete_submit(request_id: &str, outcome: SubmissionOutcome) {
    let action = {
        let mut slot = lock_prompt();
        let Some(state) = matching_state(&mut slot, request_id) else {
            return;
        };
        let action = state.finish_submit(outcome);
        window_action(&mut slot, action)
    };
    dispatch_window_action(action);
}

// The blocking worker, not the IPC waiter, owns the submission lease. Even if
// the webview disappears or its future is dropped, a dispatched rename must
// finish once and release its state. An unwinding worker closes fail-closed.
struct SubmissionLease {
    request_id: String,
    finished: bool,
}

impl SubmissionLease {
    fn finish(&mut self, outcome: SubmissionOutcome) {
        self.finished = true;
        complete_submit(&self.request_id, outcome);
    }
}

impl Drop for SubmissionLease {
    fn drop(&mut self) {
        if !self.finished {
            complete_submit(&self.request_id, SubmissionOutcome::Unknown);
        }
    }
}

/// 提交重命名；失败时保留窗口与状态并把错误返回给输入窗口。
pub async fn submit(app: AppHandle, request_id: String, new_name: String) -> AppResult<String> {
    let path = {
        let mut slot = lock_prompt();
        matching_state(&mut slot, &request_id)
            .ok_or_else(|| AppError::Validation("重命名请求已失效".into()))?
            .begin_submit()?
    };
    let mut lease = SubmissionLease {
        request_id: request_id.clone(),
        finished: false,
    };
    let protected = crate::commands::file_workspace::protected_dirs(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let result = apply_rename(&path, &new_name, &protected);
        lease.finish(if result.is_ok() {
            SubmissionOutcome::Success
        } else {
            SubmissionOutcome::Failure
        });
        let target = result?;
        let target_string = target.to_string_lossy().into_owned();
        let _ = app.emit(
            EVENT_PROMPT_RESULT,
            PromptResult {
                request_id,
                path: path.to_string_lossy().into_owned(),
                target: target_string.clone(),
            },
        );
        Ok(target_string)
    })
    .await
    .map_err(|_| AppError::Agent("重命名任务失败".into()))?
}

/// 取消重命名（Esc / 取消按钮）；请求不匹配或提交已发出时忽略。
pub fn cancel(_app: &AppHandle, request_id: &str) {
    let action = {
        let mut slot = lock_prompt();
        let Some(state) = matching_state(&mut slot, request_id) else {
            return;
        };
        let action = state.request_close(false);
        window_action(&mut slot, action)
    };
    dispatch_window_action(action);
}

/// 桌面层关闭 / 退出：提交中的窗口立即隐藏，但不能取消或释放运行中的磁盘操作。
pub fn force_close(_app: &AppHandle) {
    let action = {
        let mut slot = lock_prompt();
        let Some(state) = slot.as_mut() else {
            return;
        };
        let action = state.request_close(true);
        window_action(&mut slot, action)
    };
    dispatch_window_action(action);
}

/// 只有对应窗口的 Destroyed 事件才可以释放 Closing slot。
pub fn on_prompt_destroyed(request_id: &str) {
    let mut slot = lock_prompt();
    if let Some(state) = matching_state(&mut slot, request_id) {
        if state.destroyed() {
            *slot = None;
        }
    }
}

/// 延迟失焦收起：同一请求重新聚焦或再次失焦都会使此前定时回调失效。
pub fn on_prompt_focus_changed(app: &AppHandle, request_id: &str, focused: bool) {
    let revision = {
        let mut slot = lock_prompt();
        let Some(state) = matching_state(&mut slot, request_id) else {
            return;
        };
        let revision = state.observe_focus(focused);
        if focused
            || state.phase != Phase::Ready
            || state.opened_at.elapsed() < Duration::from_millis(250)
        {
            return;
        }
        revision
    };
    let app_for_thread = app.clone();
    let request_id = request_id.to_owned();
    let spawned = std::thread::Builder::new()
        .name("taskdock-layer-prompt-blur".into())
        .spawn(move || {
            std::thread::sleep(Duration::from_millis(180));
            let _ = app_for_thread.run_on_main_thread(move || {
                cancel_after_blur(&request_id, revision);
            });
        });
    if let Err(error) = spawned {
        // Failed scheduling is not evidence that a user continued to lose focus.
        tracing::warn!("重命名窗口失焦检查未启动: {error}");
    }
}

fn cancel_after_blur(request_id: &str, revision: u64) {
    let window = {
        let mut slot = lock_prompt();
        let Some(state) = matching_state(&mut slot, request_id) else {
            return;
        };
        if !state.blur_still_current(revision, state.opened_at.elapsed()) {
            return;
        }
        state.window.clone()
    };
    // Query the captured window outside the mutex on the main thread. If focus
    // already returned or readback failed, preserving the draft is safer.
    let Some(window) = window else {
        return;
    };
    if !matches!(window.is_focused(), Ok(false)) {
        return;
    }
    let action = {
        let mut slot = lock_prompt();
        let Some(state) = matching_state(&mut slot, request_id) else {
            return;
        };
        if !state.blur_still_current(revision, state.opened_at.elapsed()) {
            return;
        }
        // Recheck and transition under the same short mutex, before dispatch.
        let action = state.request_close(false);
        window_action(&mut slot, action)
    };
    dispatch_window_action(action);
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "taskdock-layer-prompt-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn prompt_state(request_id: &str, path: PathBuf) -> PromptState {
        PromptState {
            request_id: request_id.into(),
            path,
            name: "old.txt".into(),
            is_dir: false,
            opened_at: Instant::now(),
            phase: Phase::Opening,
            close_requested: false,
            window_destroyed: false,
            focus_revision: 0,
            focused: false,
            window: None,
        }
    }

    #[test]
    fn duplicate_submit_is_rejected_even_if_original_path_is_recreated() {
        let dir = TempDir::new();
        let file = dir.0.join("old.txt");
        std::fs::write(&file, "original").unwrap();
        let mut slot = None;
        reserve_open(&mut slot, prompt_state("A", file.clone())).unwrap();
        let state = matching_state(&mut slot, "A").unwrap();
        assert_eq!(state.finish_open(true), Action::None);
        let source = state.begin_submit().unwrap();
        assert!(state.begin_submit().is_err());
        let renamed = apply_rename(&source, "renamed.txt", &[]).unwrap();
        std::fs::write(&file, "new object").unwrap();
        assert!(state.begin_submit().is_err());
        assert_eq!(
            state.finish_submit(SubmissionOutcome::Success),
            Action::Destroy
        );
        assert!(state.begin_submit().is_err());
        assert!(reserve_open(&mut slot, prompt_state("B", file.clone())).is_err());
        assert_eq!(std::fs::read_to_string(file).unwrap(), "new object");
        assert_eq!(std::fs::read_to_string(renamed).unwrap(), "original");
    }

    #[test]
    fn known_failure_allows_retry_but_unknown_outcome_closes() {
        let mut state = prompt_state("A", PathBuf::from("synthetic"));
        state.finish_open(true);
        state.begin_submit().unwrap();
        assert_eq!(state.request_close(false), Action::None);
        assert_eq!(
            state.finish_submit(SubmissionOutcome::Failure),
            Action::None
        );
        state.begin_submit().unwrap();
        assert_eq!(
            state.finish_submit(SubmissionOutcome::Unknown),
            Action::Destroy
        );
        assert!(state.begin_submit().is_err());
    }

    #[test]
    fn force_close_and_destroyed_window_keep_submission_owner_until_completion() {
        let mut slot = Some(prompt_state("A", PathBuf::from("synthetic")));
        let state = slot.as_mut().unwrap();
        state.finish_open(true);
        state.begin_submit().unwrap();
        assert_eq!(state.request_close(true), Action::Hide);
        assert!(!state.destroyed()); // physical closure cannot release active rename
        assert!(reserve_open(&mut slot, prompt_state("B", PathBuf::from("other"))).is_err());
        let state = slot.as_mut().unwrap();
        assert_eq!(
            state.finish_submit(SubmissionOutcome::Failure),
            Action::Destroy
        );
        assert_eq!(state.phase, Phase::Closing);
        assert!(window_action(&mut slot, Action::Destroy).is_none());
        assert!(slot.is_none());
        reserve_open(&mut slot, prompt_state("B", PathBuf::from("other"))).unwrap();
        assert!(matching_state(&mut slot, "A").is_none());
        assert_eq!(slot.unwrap().request_id, "B");
    }

    #[test]
    fn close_during_opening_never_turns_into_ready_request() {
        let mut state = prompt_state("A", PathBuf::from("synthetic"));
        assert_eq!(state.request_close(true), Action::None);
        assert_eq!(state.finish_open(true), Action::Destroy);
        assert!(state.begin_submit().is_err());
        assert!(state.destroyed());
    }

    #[test]
    fn delayed_blur_is_invalidated_by_refocus_and_second_blur() {
        let mut state = prompt_state("A", PathBuf::from("synthetic"));
        state.finish_open(true);
        let first = state.observe_focus(false);
        assert!(state.blur_still_current(first, FOCUS_GRACE));
        state.observe_focus(true);
        assert!(!state.blur_still_current(first, FOCUS_GRACE));
        let second = state.observe_focus(false);
        assert_ne!(first, second);
        assert!(!state.blur_still_current(first, FOCUS_GRACE));
        assert!(!state.blur_still_current(second, FOCUS_GRACE - Duration::from_millis(1)));
        assert!(state.blur_still_current(second, FOCUS_GRACE));
    }

    #[test]
    fn delayed_blur_cannot_close_submitting_closing_or_destroyed_request() {
        let mut state = prompt_state("A", PathBuf::from("synthetic"));
        state.finish_open(true);
        let revision = state.observe_focus(false);
        state.begin_submit().unwrap();
        assert!(!state.blur_still_current(revision, FOCUS_GRACE));
        state.finish_submit(SubmissionOutcome::Failure);
        assert!(!state.blur_still_current(revision, FOCUS_GRACE));
        let newer = state.observe_focus(false);
        assert!(state.blur_still_current(newer, FOCUS_GRACE));
        state.request_close(false);
        assert!(!state.blur_still_current(newer, FOCUS_GRACE));
        state.destroyed();
        assert!(!state.blur_still_current(revision, FOCUS_GRACE));
    }

    #[test]
    fn apply_rename_validates_protected_and_renames_existing_target() {
        let dir = TempDir::new();
        let file = dir.0.join("old.txt");
        std::fs::write(&file, "data").unwrap();
        let target = apply_rename(&file, "new.txt", &[]).expect("合法重命名应成功");
        assert_eq!(target.file_name().unwrap(), "new.txt");
        assert!(dir.0.join("new.txt").exists());
        assert!(!file.exists());

        let protected = vec![dir.0.clone()];
        let other = dir.0.join("blocked.txt");
        std::fs::write(&other, "x").unwrap();
        assert!(matches!(
            apply_rename(&other, "blocked2.txt", &protected),
            Err(AppError::Validation(_))
        ));
        assert!(apply_rename(&other, "", &[]).is_err());
        assert!(apply_rename(&other, "..\\escape.txt", &[]).is_err());
    }
}