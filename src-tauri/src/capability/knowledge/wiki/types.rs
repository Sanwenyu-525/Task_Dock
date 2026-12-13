//! Wiki 页的桌面 IPC 契约；列表不包含正文。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPageSummary {
    pub id: String,
    pub kb_id: String,
    pub page_type: String,
    pub slug: String,
    pub title: String,
    pub summary: String,
    pub status: String,
    pub revision: i64,
    pub content_hash: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPage {
    #[serde(flatten)]
    pub metadata: WikiPageSummary,
    pub content: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPageList {
    pub pages: Vec<WikiPageSummary>,
    pub total: i64,
    pub offset: usize,
    pub limit: usize,
    pub has_more: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPageInput {
    pub kb_id: String,
    pub page_type: String,
    pub slug: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub content: String,
    #[serde(default = "draft_status")]
    pub status: String,
}

fn draft_status() -> String {
    "draft".into()
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPagePatch {
    pub expected_revision: i64,
    pub page_type: Option<String>,
    pub slug: Option<String>,
    pub title: Option<String>,
    pub summary: Option<String>,
    pub content: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPageDeleteResult {
    pub page_id: String,
    pub kb_id: String,
    pub deleted: bool,
    /// 实际删除的版本，便于调用方确认 CAS 结果。
    pub revision: i64,
}
