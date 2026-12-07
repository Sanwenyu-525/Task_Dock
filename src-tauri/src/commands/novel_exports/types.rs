use serde::{Deserialize, Serialize};

pub const MAX_EXPORT_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_SELECTION_BYTES: usize = 256 * 1024;

fn book_scope() -> String {
    "book".into()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelExportRecord {
    pub id: String,
    pub project_id: String,
    pub project_name: String,
    pub relative_path: String,
    pub file_name: String,
    pub format: String,
    pub encoding: String,
    #[serde(default = "book_scope")]
    pub scope_kind: String,
    pub content_sha256: String,
    pub byte_count: i64,
    pub word_count: i64,
    pub chapter_count: i64,
    pub created_by: String,
    pub created_at: String,
    /// 从当前数据库所属目录计算，不持久化本机绝对路径。
    pub file_path: String,
    pub file_exists: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NovelExportChapter {
    pub position: i64,
    /// 以下 ID 是历史标识，不随章节/正文快照删除而置空或级联删除。
    pub chapter_id: String,
    pub chapter_title: String,
    pub volume_id: Option<String>,
    pub volume_title: String,
    pub revision_id: String,
    pub revision_no: i64,
    pub content_sha256: String,
    pub word_count: i64,
    pub char_count: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelExportDetail {
    pub record: NovelExportRecord,
    pub chapters: Vec<NovelExportChapter>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelExportList {
    pub items: Vec<NovelExportRecord>,
    pub total: i64,
    pub truncated: bool,
    #[serde(default)]
    pub supports_chapter_selection: bool,
}
