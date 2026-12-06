use serde::Serialize;

pub(super) const MAX_ROUNDS: usize = 200;
pub(super) const MAX_FEEDBACK: usize = 2000;
pub(super) const SOURCE_MARKER: &str = "试读反馈：";

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BetaReadRound {
    pub id: String,
    pub project_id: String,
    pub export_id: String,
    pub reader: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BetaReadFeedback {
    pub id: String,
    pub project_id: String,
    pub round_id: String,
    pub chapter_id: Option<String>,
    pub title: String,
    pub body: String,
    pub created_at: String,
    pub issue_id: Option<String>,
    pub issue_available: bool,
    pub source_available: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BetaReadSnapshot {
    pub rounds: Vec<BetaReadRound>,
    pub feedback: Vec<BetaReadFeedback>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BetaReadConversion {
    pub issue_id: String,
    pub created: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BetaReadIssueSource {
    pub round_id: String,
    pub feedback_id: String,
    pub export_id: String,
    pub reader: String,
    pub chapter_title: String,
    pub revision_no: Option<i64>,
}

pub(super) struct ExportChapter {
    pub title: String,
    pub revision_id: String,
    pub revision_no: i64,
    pub content_sha256: String,
}
