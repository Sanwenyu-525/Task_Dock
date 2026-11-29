//! 试玩会话、观察与分诊输入契约。

use serde::{Deserialize, Serialize};
/// W4b：会话内某个对象的稳定身份与可选设计版本绑定。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestSessionObject {
    pub object_id: String,
    pub object_type: String,
    pub name: String,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub design_version_status: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestObservation {
    pub id: String,
    pub project_id: String,
    pub session_id: String,
    pub object_id: String,
    pub description: String,
    pub expected: String,
    pub actual: String,
    pub category: String,
    pub impact_scope: String,
    pub evidence_asset_id: Option<String>,
    pub evidence_asset_name: Option<String>,
    pub evidence_asset_path: Option<String>,
    pub evidence_asset_status: Option<String>,
    pub evidence_timecode: String,
    pub confidence: String,
    pub status: String,
    pub note: String,
    pub item_id: Option<String>,
    pub item_title: Option<String>,
    pub item_status: Option<String>,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestSession {
    pub id: String,
    pub project_id: String,
    pub build_id: Option<String>,
    pub build_target: Option<String>,
    pub build_status: Option<String>,
    pub external_version: String,
    pub environment: String,
    pub goal: String,
    pub participants: String,
    pub played_at: String,
    pub source: String,
    pub notes: String,
    pub objects: Vec<GamePlaytestSessionObject>,
    /// 列表按当前对象过滤；创建/全量读取时包含该会话全部观察。
    pub observations: Vec<GamePlaytestObservation>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestSessionList {
    pub sessions: Vec<GamePlaytestSession>,
    pub total: i64,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestObjectLinkInput {
    pub object_id: String,
    pub design_version_id: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestSessionCreateInput {
    pub project_id: String,
    #[serde(default)]
    pub object_links: Vec<GamePlaytestObjectLinkInput>,
    pub build_id: Option<String>,
    pub external_version: Option<String>,
    pub environment: Option<String>,
    pub goal: Option<String>,
    pub participants: Option<String>,
    pub played_at: Option<String>,
    pub source: Option<String>,
    pub notes: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestObservationCreateInput {
    pub project_id: String,
    pub session_id: String,
    pub object_id: String,
    pub description: Option<String>,
    pub expected: Option<String>,
    pub actual: Option<String>,
    pub category: String,
    pub impact_scope: Option<String>,
    pub evidence_asset_id: Option<String>,
    pub evidence_timecode: Option<String>,
    pub confidence: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestObservationStatusInput {
    pub project_id: String,
    pub observation_id: String,
    pub expected_revision: Option<i64>,
    pub status: String,
    pub note: Option<String>,
    pub item_id: Option<String>,
}
