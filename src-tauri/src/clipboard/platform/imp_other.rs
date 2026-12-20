//! 非 Windows 剪贴板占位实现（原 platform.rs 内 mod imp）。

use super::*;

/// 非 Windows 平台没有 CF_HDROP 语义。
pub const SUPPORTS_FILE_EXPORT: bool = false;

pub fn current_sequence() -> u32 {
    0
}

pub fn read_clipboard(_ignore_markers: bool) -> ClipboardRead {
    ClipboardRead::Empty("当前平台不支持剪贴板读取")
}

pub fn read_file_clipboard() -> Option<FileClipboardRead> {
    None
}

pub fn write_files_guarded_notifying(
    _payload: &ClipboardPayload,
    _guard: WriteGuard<'_>,
    _self_write: &AtomicU32,
    _cut: bool,
) -> AppResult<WriteOutcome> {
    Err(AppError::Validation("当前平台不支持剪贴板写入".into()))
}

pub fn read_clipboard_for_event(
    _ignore_markers: bool,
    _event_sequence: u32,
    _self_write: &AtomicU32,
) -> ClipboardRead {
    ClipboardRead::Empty("当前平台不支持剪贴板读取")
}

pub fn clipboard_match(_expected: &ClipboardPayload) -> ClipboardMatch {
    ClipboardMatch::Unavailable
}

pub fn write_guarded(
    _payload: &ClipboardPayload,
    _guard: WriteGuard<'_>,
) -> AppResult<WriteOutcome> {
    Err(AppError::Validation("当前平台不支持剪贴板写入".into()))
}

pub fn write_guarded_notifying(
    _payload: &ClipboardPayload,
    _guard: WriteGuard<'_>,
    _self_write: &AtomicU32,
) -> AppResult<WriteOutcome> {
    Err(AppError::Validation("当前平台不支持剪贴板写入".into()))
}

pub fn try_scrub_text_if_digest(_digest: &[u8; 32], _self_write: &AtomicU32) -> ScrubOutcome {
    ScrubOutcome::Unavailable
}

pub fn restore_if_own_content(
    _snapshot_payload: &ClipboardPayload,
    _last_written: &ClipboardPayload,
    _self_write: &AtomicU32,
) -> AppResult<RestoreOutcome> {
    Err(AppError::Validation("当前平台不支持剪贴板恢复".into()))
}

pub fn snapshot() -> Snapshot {
    Snapshot {
        sequence: 0,
        payload: None,
        state: SnapshotState::Unreadable,
    }
}

pub fn snapshot_probe() -> SnapshotProbe {
    SnapshotProbe {
        snapshot: Some(snapshot()),
        unsupported_formats: Vec::new(),
        // 非 Windows 平台没有真实剪贴板语义，不能证明可恢复：fail-closed。
        reconstruction: Err("当前平台不支持剪贴板探测，无法确认可完整恢复".into()),
    }
}

pub fn send_ctrl_v() -> AppResult<()> {
    Err(AppError::Validation("当前平台不支持粘贴自动化".into()))
}

pub fn foreground_target() -> Option<TargetWindow> {
    None
}

pub fn is_foreground(_hwnd: isize) -> bool {
    false
}

pub fn window_target(_hwnd: isize) -> Option<TargetWindow> {
    None
}

pub fn window_pid(_hwnd: isize) -> Option<u32> {
    None
}

pub fn process_elevated(_pid: u32) -> bool {
    false
}

pub fn current_elevated() -> bool {
    false
}

pub struct ClipboardMonitor;

impl ClipboardMonitor {
    pub fn start(_sink: Arc<CaptureSink>) -> AppResult<Self> {
        Err(AppError::Validation("当前平台不支持剪贴板监听".into()))
    }
    pub fn is_alive(&self) -> bool {
        false
    }
    pub fn stop(self) {}
}
