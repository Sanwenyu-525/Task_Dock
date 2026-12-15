use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryMeta {
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub sequence: i64,
    pub base_sha256: String,
    pub content_sha256: String,
    pub updated_at: String,
    pub selection_start: i64,
    pub selection_end: i64,
    pub scroll_top: f64,
    /// 由本机运行态登记计算，不写入数据库或备份。
    pub owner_active: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDetail {
    #[serde(flatten)]
    pub meta: RecoveryMeta,
    pub content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecoveryWrite {
    pub project_id: String,
    pub chapter_id: String,
    pub id: String,
    pub sequence: i64,
    pub base_sha256: String,
    pub content: String,
    pub selection_start: i64,
    pub selection_end: i64,
    pub scroll_top: f64,
}
