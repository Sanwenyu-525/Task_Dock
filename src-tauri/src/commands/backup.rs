//! 流式分块备份（JSONL bundle）与完整性校验。
//!
//! 格式（每行一个 JSON，最后一行是完整性校验行）：
//! - header：格式版本、备份类型（quick/full）、是否部分、导出时间、各表行数；
//! - section：`rows` 分块（默认 500 行/块），事件/通知可达到十万级而不占满内存；
//! - archive：事件归档 JSONL 按 1 MiB 文本块写入，导入时先落暂存目录并校验 SHA-256；
//! - clipboard_sealed：剪贴板段的 BEK 信封密文（可选，需备份口令才能恢复，见
//!   `crate::clipboard::backup_crypto`）；同表的行合并为单个记录，不再逐表写 section；
//! - asset_sealed：密封备份中的剪贴板图片资产分块（BEK 逐块 AEAD，读取时解密后按原
//!   分块校验 SHA-256 暂存，语义与 `asset` 一致；未密封备份仍写明文 `asset`）；
//! - integrity：对所有前序行（含换行）的 SHA-256，缺行/截断/篡改一律拒绝。
//!
//! 可靠性：
//! - 先写临时文件，完成后原子替换；目标已存在时先轮换为 `.previous`，
//!   替换失败会恢复旧文件，失败绝不覆盖有效备份；
//! - 快速备份始终标记 partial=true（不含完整事件/通知/归档），完整备份缺任何数据即报错；
//! - 导入先校验完整性、结构与引用，再自动备份当前数据、单事务替换，归档暂存后提交。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};

use base64::Engine as _;
use chrono::SecondsFormat;
use rusqlite::types::ValueRef;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::clipboard::{backup_crypto, secure};
use crate::commands::data::{self, EventRow, RunRow, TaskRow};
use crate::db::Db;
use crate::error::{AppError, AppResult};

mod assets;
pub(crate) mod capability_assets;
mod commit;
pub(crate) mod device_tables;
mod metadata;
mod read_bundle;
mod read_support;
mod schema;
mod types;
mod write_bundle;
mod write_core;
mod write_options;

pub use assets::*;
pub use commit::*;
pub use metadata::*;
pub use read_bundle::*;
pub use read_support::*;
pub use schema::*;
pub use types::*;
pub use write_options::*;
pub use write_core::*;

#[cfg(test)]
mod tests;
