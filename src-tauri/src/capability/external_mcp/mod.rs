//! 外部 MCP Server 管理：TaskDock 作为 MCP **Client**（v1 仅 stdio）。
//!
//! 与 `src-tauri/src/mcp/`（TaskDock 作为 Server）严格区分：
//! - 本模块不注册任何对外工具，不触碰 Agent 身份/token；
//! - 连接与调用使用短生命周期子进程：initialize → 能力发现 / tools/call → 关闭；
//! - 超时强制 kill + wait，绝不留下孤儿进程；
//! - 环境变量值用 Windows DPAPI（当前用户）加密后落库，列表/日志只返回值掩码；
//! - 工具返回内容一律视为不可信数据，只回传展示。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::mcp_auth;
use super::{check_text, now_iso, truncate_chars};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const CALL_TIMEOUT: Duration = Duration::from_secs(60);
/// 现代协议发现阶段的独立超时：不响应的 Server 立即回退 legacy，不无限等待。
const DISCOVER_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_ARGS_JSON: usize = 64 * 1024;
const MAX_ENV_VALUE: usize = 4096;
const MAX_STDERR_LINES: usize = 20;
/// 列表分页上限（防恶意 Server 无限 nextCursor）。
const MAX_PAGES: usize = 64;
/// 现代 MCP 协议版本（server/discover + per-request metadata）。
const MODERN_PROTOCOL: &str = "2026-07-28";
/// 客户端 legacy 协商版本；Server 可以返回 2025-11-25 等兼容版本。
const LEGACY_PROTOCOL: &str = "2025-06-18";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProtocolMode {
    Modern,
    Legacy,
}

mod discovery;
mod dpapi;
mod persistence;
mod policy;
mod session;
mod types;

pub use discovery::*;
pub(crate) use dpapi::*;
pub use persistence::*;
pub use policy::*;
pub(crate) use session::*;
pub use types::*;

#[cfg(test)]
mod tests;
