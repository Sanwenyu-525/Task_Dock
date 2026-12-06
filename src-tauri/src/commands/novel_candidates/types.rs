use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelCandidate {
    pub note_id: String,
    pub sample: String,
    pub research_note_ids: Vec<String>,
    pub status: String,
    pub reason: String,
    pub project_id: Option<String>,
    pub revision: i64,
    pub history: Vec<CandidateDecision>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CandidateDecision {
    pub status: String,
    pub reason: String,
}

#[derive(Clone, Debug)]
pub struct SaveCandidate {
    pub note_id: String,
    pub sample: String,
    pub research_note_ids: Vec<String>,
    pub status: String,
    pub reason: String,
    pub expected_revision: i64,
}
