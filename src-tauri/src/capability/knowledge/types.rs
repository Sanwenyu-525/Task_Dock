//! 知识库、文档与检索类型。

use super::*;

// ── 类型 ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeBase {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub project_id: Option<String>,
    /// 工作区类型知识库的真实绑定；复用 `workspace_projects.id`。
    pub workspace_id: Option<String>,
    /// 归属分类（派生字段，不落库）：`global` / `project` / `workspaceLegacy` / `unowned`。
    /// `workspaceLegacy` 是历史命名：`workspace_id` 实际复用 `workspace_projects.id`，
    /// 授权与项目视图都按项目归属处理（MCP 侧同样要求项目 Grant），不代表无主或全局。
    /// 项目删除后 `project_id/workspace_id` 被置空的知识库必须显示为 `unowned`，
    /// 绝不能被当成全局知识库（否则会静默扩大可见范围）。
    pub ownership: String,
    pub favorite: bool,
    pub doc_count: i64,
    pub indexed_count: i64,
    pub failed_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeBaseDetail {
    #[serde(flatten)]
    pub base: KnowledgeBase,
    pub recent_documents: Vec<KnowledgeDocument>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDocument {
    pub id: String,
    pub kb_id: String,
    pub title: String,
    pub source_kind: String,
    pub source_mode: String,
    pub source_path: Option<String>,
    pub mime: String,
    pub size_bytes: i64,
    pub content_hash: String,
    pub status: String,
    pub error: String,
    pub chunk_count: i64,
    pub indexed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDocumentDetail {
    #[serde(flatten)]
    pub document: KnowledgeDocument,
    pub content: String,
    pub truncated: bool,
    pub links: Vec<KnowledgeLink>,
}

/// 来源健康与文档索引状态相互独立；仅按需计算，不持久化检查结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum KnowledgeSourceStatus {
    Current,
    Changed,
    Missing,
    Inaccessible,
    Unsupported,
    Standalone,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSourceCheck {
    pub doc_id: String,
    pub source_kind: String,
    pub source_mode: String,
    pub status: KnowledgeSourceStatus,
    pub checked_at: String,
    pub indexed_at: Option<String>,
    pub source_hash: Option<String>,
    pub indexed_hash: String,
    /// 稳定诊断码供客户端本地化；reason 为不含本机路径的兜底说明。
    pub reason_code: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeLink {
    pub id: String,
    pub doc_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub label: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeBacklink {
    pub link_id: String,
    pub doc_id: String,
    pub title: String,
    pub kb_id: String,
    pub kb_name: String,
    pub target_kind: String,
    pub target_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentPage {
    pub documents: Vec<KnowledgeDocument>,
    pub total: i64,
    pub offset: usize,
    pub limit: usize,
    pub has_more: bool,
}

/// 文档索引分块（只读诊断）。`start_offset` 是原文字符偏移，不是 Token 数量。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDocumentChunk {
    pub ordinal: i64,
    pub start_offset: i64,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDocumentChunkPage {
    pub chunks: Vec<KnowledgeDocumentChunk>,
    pub total: i64,
    pub offset: usize,
    pub limit: usize,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    pub path: String,
    pub status: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub imported: usize,
    pub skipped: usize,
    pub duplicates: usize,
    pub failed: usize,
    pub items: Vec<ImportItem>,
    pub documents: Vec<KnowledgeDocument>,
}

impl ImportReport {
    pub(crate) fn new() -> Self {
        Self {
            imported: 0,
            skipped: 0,
            duplicates: 0,
            failed: 0,
            items: Vec::new(),
            documents: Vec::new(),
        }
    }

    pub(crate) fn push(&mut self, path: &str, status: &str, reason: &str) {
        match status {
            "imported" => self.imported += 1,
            "duplicate" => self.duplicates += 1,
            "skipped" => self.skipped += 1,
            _ => self.failed += 1,
        }
        if self.items.len() < MAX_REPORT_ITEMS {
            self.items.push(ImportItem {
                path: path.to_string(),
                status: status.to_string(),
                reason: reason.to_string(),
            });
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteKbReport {
    pub deleted_docs: usize,
    pub deleted_copies: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteDocReport {
    pub deleted_copy: bool,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeStats {
    pub kb_count: i64,
    pub doc_count: i64,
    pub indexed_count: i64,
    pub failed_count: i64,
    pub chunk_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildReport {
    pub indexed: usize,
    pub failed: usize,
    pub skipped: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSearchHit {
    pub doc_id: String,
    pub kb_id: String,
    pub kb_name: String,
    pub title: String,
    pub source_kind: String,
    pub source_path: Option<String>,
    pub snippet: String,
    pub chunk_offset: i64,
    /// 0=标题精确 1=标题前缀 2=标题包含 3=正文命中
    pub rank: u8,
    pub status: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSearchPage {
    pub query: String,
    pub hits: Vec<KnowledgeSearchHit>,
    pub total: i64,
    pub limit: usize,
    pub offset: usize,
    pub has_more: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeBaseInput {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeBasePatch {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
}
