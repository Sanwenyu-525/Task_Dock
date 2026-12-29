use super::*;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityObservationRule {
    pub id: String,
    pub version: i64,
}

impl ContinuityObservationRule {
    /// 未命中时冻结的是上次命中的原证据，实际执行的版本单独保存在 baseline.rules。
    pub(super) fn covers_evidence(&self, id: &str, version: i64, not_matched: bool) -> bool {
        self.id == id && (self.version == version ||
            (not_matched && matches!(id, interval_time::RULE | interval_time::ORDER_RULE | "event.relative_anchor_missing") && self.version == 2 && version == 1))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityObservationChapterBaseline {
    pub chapter_id: String,
    pub available: bool,
    pub content_sha256: Option<String>,
    pub revision: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityObservationBaseline {
    pub version: u32,
    pub scope_kind: String,
    pub scope_id: Option<String>,
    /// structured_rules 只证明既有结构规则；ai_suggestion 不构成规则验证。
    pub coverage: String,
    pub rules: Vec<ContinuityObservationRule>,
    pub structure_sha256: String,
    /// 仅保存实际观察涉及的章；不保存正文或整本结构快照。
    pub chapters: Vec<ContinuityObservationChapterBaseline>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContinuityObservationFinding {
    pub id: String,
    pub rule_id: String,
    pub rule_version: i64,
    pub rule_title: String,
    pub source: String,
    pub severity: String,
    pub confidence: f64,
    pub title: String,
    pub explanation: String,
    pub target_type: String,
    pub target_id: String,
    pub target_label: String,
    pub scope_chapter_id: Option<String>,
    pub scope_scene_id: Option<String>,
    pub status: String,
    pub status_reason: String,
    pub fingerprint: String,
    pub evidence: Vec<NovelContinuityEvidence>,
}

impl From<&NovelContinuityFinding> for ContinuityObservationFinding {
    fn from(row: &NovelContinuityFinding) -> Self {
        Self {
            id: row.id.clone(),
            rule_id: row.rule_id.clone(),
            rule_version: row.rule_version,
            rule_title: row.rule_title.clone(),
            source: row.source.clone(),
            severity: row.severity.clone(),
            confidence: row.confidence,
            title: row.title.clone(),
            explanation: row.explanation.clone(),
            target_type: row.target_type.clone(),
            target_id: row.target_id.clone(),
            target_label: row.target_label.clone(),
            scope_chapter_id: row.scope_chapter_id.clone(),
            scope_scene_id: row.scope_scene_id.clone(),
            status: row.status.clone(),
            status_reason: row.status_reason.clone(),
            fingerprint: row.fingerprint.clone(),
            evidence: row.evidence.clone(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityObservationSummary {
    pub id: String,
    pub run_id: String,
    pub sequence: i64,
    pub outcome: String,
    pub coverage: String,
    pub repeated_after_resolution: bool,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityObservation {
    pub id: String,
    pub project_id: String,
    pub finding_id: String,
    pub finding_revision: i64,
    pub run_id: String,
    pub baseline_id: String,
    pub sequence: i64,
    pub outcome: String,
    pub repeated_after_resolution: bool,
    pub finding_available: bool,
    pub run_available: bool,
    pub run_scope_name: Option<String>,
    pub snapshot: ContinuityObservationFinding,
    pub baseline: ContinuityObservationBaseline,
    pub created_by: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityObservationPage {
    pub items: Vec<NovelContinuityObservation>,
    pub limit: u32,
    pub offset: u32,
    pub total: u64,
    pub has_more: bool,
}
