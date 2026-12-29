//! 项目工作区返回模型。

use super::*;

// ── 返回模型 ─────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceProject {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub revision: i64,
    /// 只登记路径，绝不写入；空串 = 未设置。
    pub root_path: String,
    /// 读时计算：root_path 当前是否存在且为目录（不落库）。
    pub root_exists: bool,
    /// 弱引用 `dev_projects.id`；目标被删除后保留原 ID。
    pub dev_project_id: Option<String>,
    /// 读时计算：关联的开发项目当前是否存在。
    pub dev_project_exists: bool,
    /// 读时计算的开发项目名称（目标不存在时为 None）。
    pub dev_project_name: Option<String>,
    pub note: String,
    pub item_count: i64,
    pub task_link_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInstance {
    pub project_id: String,
    pub active_module: String,
    /// 模块布局 JSON（库内为对象字符串；损坏行读侧降级为 "{}"）。
    pub layout_json: String,
    pub last_opened_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceItem {
    pub id: String,
    pub project_id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub stage: String,
    pub status: String,
    pub sort_order: i64,
    pub metadata_json: String,
    pub created_at: String,
    pub updated_at: String,
    /// 有效版本号：由 `agent_resource_revisions` 的计数器与业务行 `updated_at`
    /// 共同推导，桌面端写回时据此做 expectedRevision 校验。
    pub revision: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTaskLink {
    pub project_id: String,
    pub task_id: String,
    pub title: String,
    pub status: String,
    pub priority: i64,
    pub due_at: Option<String>,
    pub created_at: String,
}

/// 当前持久化事实的只读进度，不把 Agent completed 当作任务完成，也不自动完成父事项。
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceProjectProgress {
    pub project_id: String,
    pub items_total: i64,
    pub items_todo: i64,
    pub items_doing: i64,
    pub items_blocked: i64,
    pub items_done: i64,
    pub items_archived: i64,
    /// 分母不含 archived；没有有效事项时为 null，不能显示为 100%。
    pub items_percent: Option<i64>,
    pub linked_tasks_total: i64,
    pub linked_tasks_completed: i64,
    pub linked_tasks_percent: Option<i64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelVolume {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// 章节列表项：不含正文，避免打开项目时把整本正文全部读入内存。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterSummary {
    pub id: String,
    pub project_id: String,
    pub volume_id: Option<String>,
    pub title: String,
    /// 非空白字符数，由正文保存时更新。
    pub word_count: i64,
    /// 作者设置的本章目标；未设置为 null，不从全书或场景目标推导。
    #[serde(default)]
    pub target_words: Option<i64>,
    /// 章级目标独立版本；正文保存、移动和改名不推进此版本。
    #[serde(default)]
    pub goal_revision: i64,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// 正文 SHA-256（小写十六进制）。读取正文时返回；旧行在首次正文保存前可能为 null。
    pub content_sha256: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapter {
    #[serde(flatten)]
    pub summary: NovelChapterSummary,
    pub content: String,
}

// ── 命令响应包装 ─────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct WorkspaceProjectList {
    pub projects: Vec<WorkspaceProject>,
}

#[derive(Serialize)]
pub struct WorkspaceProjectSaved {
    pub project: WorkspaceProject,
}

#[derive(Serialize)]
pub struct WorkspaceInstanceGot {
    pub instance: WorkspaceInstance,
}

#[derive(Serialize)]
pub struct WorkspaceItemList {
    pub items: Vec<WorkspaceItem>,
}

#[derive(Serialize)]
pub struct WorkspaceItemSaved {
    pub item: WorkspaceItem,
}

#[derive(Serialize)]
pub struct WorkspaceTaskLinkList {
    pub links: Vec<WorkspaceTaskLink>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceOk {
    pub ok: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceActiveProject {
    pub project_id: String,
}

#[derive(Serialize)]
pub struct NovelVolumeList {
    pub volumes: Vec<NovelVolume>,
    /// 是否因防御性上限截断（当前卷列表无上限，恒为 false；字段 additive）。
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct NovelVolumeSaved {
    pub volume: NovelVolume,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterList {
    pub chapters: Vec<NovelChapterSummary>,
    /// 当前窗口后仍有章节；旧无参调用最多返回 `MAX_NOVEL_CHAPTER_ROWS` 条。
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volumes: Option<Vec<NovelVolume>>,
    /// 仅首批目录快照返回；不含首批，第 i 项对应 offset=(i+1)*limit。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_tokens: Option<Vec<String>>,
}

#[derive(Serialize)]
pub struct NovelChapterSaved {
    pub chapter: NovelChapterSummary,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterGot {
    pub chapter: NovelChapter,
    /// Only present after the scoped current-chapter query verifies membership.
    /// The legacy/raw history response remains exactly { chapter }.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_project_id: Option<String>,
}
