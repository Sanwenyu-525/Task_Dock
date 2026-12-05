//! 快速笔记数据层：models 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 数据模型（IPC 序列化，字段 snake_case，与仓库既有命令一致）──

/// 列表摘要（不含完整正文，避免长文列表传输）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteSummary {
    pub id: String,
    pub title: String,
    pub excerpt: String,
    pub pinned: bool,
    pub favorite: bool,
    pub task_id: Option<String>,
    pub workspace_id: Option<String>,
    pub source_capture_id: Option<String>,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
    /// 正文字符数（SQLite `length()` 对 TEXT 按字符计）。
    pub content_chars: i64,
    pub category_id: Option<String>,
    pub tags: Vec<String>,
}

/// 完整笔记。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub content: String,
    pub pinned: bool,
    pub favorite: bool,
    pub task_id: Option<String>,
    pub workspace_id: Option<String>,
    pub source_capture_id: Option<String>,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
    pub category_id: Option<String>,
    pub tags: Vec<String>,
}

/// 笔记分类（单选）。`note_count` 为当前分类下笔记数，供筛选/管理展示。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteCategory {
    pub id: String,
    pub name: String,
    pub color_token: String,
    pub icon_key: String,
    pub sort_order: i64,
    pub note_count: i64,
}

/// 标签聚合（小写比较、保留用户首次输入的大小写）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteTagCount {
    pub tag: String,
    pub note_count: i64,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct CreateNoteInput {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    /// `None` / `"none"` = 未分类；其余必须是已存在分类 id。
    #[serde(default)]
    pub category_id: Option<String>,
}

/// 更新入参。
///
/// `expected_revision`：自动保存携带的基线版本；为 `None` 不做并发检查。
/// `force`：冲突后用户显式选择覆盖；为 `true` 时忽略 `expected_revision`。
#[derive(Debug, Clone, Deserialize, Default)]
pub struct UpdateNoteInput {
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub expected_revision: Option<i64>,
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ListFilter {
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub pinned_only: bool,
    #[serde(default)]
    pub favorite_only: bool,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    /// `None` / `"all"` = 不限；`"none"` = 未分类；其余为分类 id。
    #[serde(default)]
    pub category_id: Option<String>,
    /// 精确标签过滤（忽略大小写）。
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub limit: Option<u32>,
    #[serde(default)]
    pub offset: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteTemplate {
    pub id: String,
    pub name: String,
    pub content: String,
}

/// 收集箱转笔记结果；`duplicate = true` 表示同一原条目此前已转过，本次未新建。
#[derive(Debug, Clone, Serialize)]
pub struct ConvertResult {
    pub note: Note,
    pub duplicate: bool,
}

