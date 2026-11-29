//! 剪贴板持久化：条目/资产/分组/排序/任务关联/粘贴审计/清理。
//!
//! 文字与元数据入库，图片原图与缩略图落盘（`clipboard_assets` 只存相对路径）。
//! 所有删除路径都先查引用（分组/任务关联/收藏置顶），避免误删仍被使用的内容。

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::engine::{self, CollectFamily, GroupAction, GroupCandidate, GroupSession};
use super::image;
use super::secure;
use super::{
    CaptureOutcome, CapturedContent, CleanupReport, ClearReport, ClipboardGroup,
    ClipboardGroupItemPosition, ClipboardGroupPage, ClipboardItem, ClipboardStats, ClipboardView,
    DeleteReport, GroupKindCounts, KIND_FILES, KIND_IMAGE, KIND_URL, MAX_AUTO_GROUP_ITEMS,
    MAX_HTML_BYTES, MAX_TEXT_BYTES, PREVIEW_MAX_BYTES, PREVIEW_MAX_EDGE,
    PREVIEW_MAX_SOURCE_PIXELS,
};
use crate::db::{Db, Settings};
use crate::error::{AppError, AppResult};
use zeroize::Zeroizing;

/// 640px 预览派生的缓存角色名：只用于加密 AAD 绑定，不写入 `clipboard_assets`。
const PREVIEW_CACHE_ROLE: &str = "preview640";

const ITEM_FIELDS: &str =
    "i.id, i.kind, i.text, i.html, i.preview, i.title, i.title_source, i.byte_size,
 i.source_app, i.source_title, i.image_width, i.image_height, i.file_paths, i.favorite, i.pinned,
 i.copy_count, i.created_at, i.last_seen_at,
 EXISTS(SELECT 1 FROM clipboard_assets a WHERE a.item_id = i.id AND a.role = 'image') AS has_image,
 EXISTS(SELECT 1 FROM clipboard_assets a WHERE a.item_id = i.id AND a.role = 'thumb') AS has_thumb,
 i.source_kind";

/// 分页查询字段：不读取 `text`/`html`，避免把大正文带进 IPC；`text` 用 `preview` 填充，
/// 与既有列表接口的 compact 语义一致。
const PAGE_ITEM_FIELDS: &str =
    "i.id, i.kind, i.preview, i.title, i.title_source, i.byte_size,
     i.source_app, i.source_title, i.image_width, i.image_height, i.file_paths,
     i.favorite, i.pinned, i.copy_count, i.created_at, i.last_seen_at,
     EXISTS(SELECT 1 FROM clipboard_assets a WHERE a.item_id = i.id AND a.role = 'image') AS has_image,
     EXISTS(SELECT 1 FROM clipboard_assets a WHERE a.item_id = i.id AND a.role = 'thumb') AS has_thumb,
     i.source_kind";

const GROUP_FIELDS: &str = "g.id, g.name, g.mode, g.status, g.favorite, g.pinned, g.created_at,
 g.updated_at, g.closed_at,
 (SELECT COUNT(*) FROM clipboard_group_items gi WHERE gi.group_id = g.id) AS item_count,
 (SELECT COUNT(*) FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
   WHERE gi.group_id = g.id AND i.kind = 'image') AS image_count,
 COALESCE((SELECT i.preview FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
   WHERE gi.group_id = g.id ORDER BY gi.position LIMIT 1), '') AS preview,
 COALESCE((SELECT i.id FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
   WHERE gi.group_id = g.id ORDER BY gi.position LIMIT 1), '') AS preview_item_id";


mod query;
mod groups;
mod assets;
mod capture;
mod record;
mod items;
mod group_ops;
mod links;
mod jobs;
mod job_steps;
mod cleanup;
mod asset_read;

pub use query::*;
pub use groups::*;
pub use assets::*;
pub use capture::*;
pub use record::*;
pub use items::*;
pub use group_ops::*;
pub use links::*;
pub use jobs::*;
pub use job_steps::*;
pub use cleanup::*;
pub use asset_read::*;

#[cfg(test)]
mod tests;

