//! 逐项粘贴队列：整组复制 → 依次写入剪贴板 → 切换目标窗口 → 发送 Ctrl+V。
//!
//! 诚实边界：
//! - 只对「按键动作已发送」负责，目标应用是否接收无法自动验证，状态文案必须说明；
//! - 每一项都经过 `pending → preparing → clipboard_written → input_sent → settling →
//!   unverified` 状态机；没有可靠完成信号时绝不标记为 confirmed；
//! - 写入使用内容守卫 `write_guarded`：内容校验与 `EmptyClipboard` 在同一个
//!   剪贴板锁内完成，用户在此之后复制的新内容不会被覆盖；
//! - 最后一项发送后先进入独立收尾阶段（等待目标消费），再尝试恢复原剪贴板；
//! - 已经写入过剪贴板的条目不会留在待处理列表里，恢复任务时不会被盲目重发。

pub(crate) use std::path::{Path, PathBuf};
pub(crate) use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
pub(crate) use std::sync::{mpsc, Arc, Mutex};
pub(crate) use std::thread::JoinHandle;
pub(crate) use std::time::{Duration, Instant};

pub(crate) use serde::Serialize;
pub(crate) use tauri::{AppHandle, Emitter};

pub(crate) use super::engine;
pub(crate) use super::platform::{
    self, ClipboardMatch, ClipboardPayload, RestoreOutcome, Snapshot, SnapshotState, TargetWindow,
    WriteGuard, WriteOutcome,
};
pub(crate) use super::resolve;
pub(crate) use super::store;
pub(crate) use super::{ClipboardItem, KIND_FILES, KIND_HTML, KIND_IMAGE};
pub(crate) use crate::db::{Db, Settings};
pub(crate) use crate::error::{AppError, AppResult};

mod io;
mod manager;
mod payload;
mod run;
mod types;

pub(crate) use io::{finish_event_status, run_job};
pub use manager::{precheck_target, PasteManager, PasteStartReport};
pub(crate) use manager::{Active, WorkerSlot};
pub use payload::payload_for_item;
pub(crate) use payload::{ensure_send_target, ensure_target_pid, focus_target};
pub(crate) use run::*;
pub(crate) use types::*;
pub use types::{ItemState, PasteTiming};

#[cfg(test)]
mod tests;
