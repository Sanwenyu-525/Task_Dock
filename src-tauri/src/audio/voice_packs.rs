//! 用户托管的通知语音片段。
//!
//! TTS 合成缓存仍由 `cache.rs` 管理；本模块只管理用户导入的 MP3/WAV 及其包/事件绑定。

use std::collections::HashSet;

use std::fs::{self, File, OpenOptions};

use std::io::{Read, Write};

use std::path::{Path, PathBuf};

use std::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

use rusqlite::{params, Connection, OptionalExtension};

use serde::Serialize;

use sha2::{Digest, Sha256};

use symphonia::core::codecs::audio::AudioDecoderOptions;

use symphonia::core::errors::Error as SymphoniaError;

use symphonia::core::formats::probe::Hint;

use symphonia::core::formats::{FormatOptions, TrackType};

use symphonia::core::io::MediaSourceStream;

use symphonia::core::meta::MetadataOptions;

use crate::db::Db;

use crate::error::{AppError, AppResult};

const MAX_ASSET_BYTES: u64 = 15 * 1024 * 1024;

const MAX_ASSET_DURATION_MS: u64 = 60_000;

const LONG_ASSET_DURATION_MS: u64 = 15_000;

const MAX_PACK_ASSETS: u64 = 32;

const MAX_PACK_BYTES: u64 = 256 * 1024 * 1024;

const COPY_BUFFER_BYTES: usize = 64 * 1024;

const VOICE_TABLES: &[&str] = &[
    "voice_packs",
    "voice_assets",
    "voice_pack_assets",
    "voice_bindings",
];

pub const EVENT_KINDS: &[&str] = &[
    "agent_started",
    "agent_done",
    "agent_done_multiple",
    "agent_waiting",
    "agent_failed",
    "agent_disconnected",
    "task_due",
    "reminder",
];

/// 语音包 CRUD、备份快照和资产文件提交共用门禁。
/// - 读取/备份持有读锁；
/// - 包/资产变更与恢复持有写锁。
static ASSET_GATE: RwLock<()> = RwLock::new(());

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
