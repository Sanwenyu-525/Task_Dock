//! 时间线、场景与快照类型。

use super::*;

// ── 数据结构 ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelTimelineEvent {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub summary: String,
    pub time_kind: String,
    pub start_value: String,
    pub end_value: String,
    pub time_precision: String,
    pub calendar_ref: String,
    pub relative_anchor_event_id: Option<String>,
    pub relative_offset: String,
    pub location_id: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NovelTimelineEventDraft {
    pub title: String,
    pub summary: String,
    pub time_kind: String,
    pub start_value: String,
    pub end_value: String,
    pub time_precision: String,
    pub calendar_ref: String,
    pub relative_anchor_event_id: Option<String>,
    pub relative_offset: String,
    pub location_id: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelTimelineRelation {
    pub id: String,
    pub project_id: String,
    pub from_event_id: String,
    pub to_event_id: String,
    pub relation_type: String,
    pub hard_constraint: bool,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NovelTimelineRelationDraft {
    pub from_event_id: String,
    pub to_event_id: String,
    pub relation_type: String,
    pub hard_constraint: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelEventLink {
    pub id: String,
    pub project_id: String,
    pub event_id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub role: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NovelEventLinkDraft {
    pub entity_type: String,
    pub entity_id: String,
    pub role: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelEventPresentation {
    pub id: String,
    pub project_id: String,
    pub event_id: String,
    pub chapter_id: String,
    pub scene_id: Option<String>,
    pub presentation_order: i64,
    pub presentation_mode: String,
    pub disclosure_level: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NovelEventPresentationDraft {
    pub event_id: String,
    pub chapter_id: String,
    pub scene_id: Option<String>,
    pub presentation_order: i64,
    pub presentation_mode: String,
    pub disclosure_level: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelTimelineSnapshot {
    pub timeline_revision: i64,
    pub events: Vec<NovelTimelineEvent>,
    pub relations: Vec<NovelTimelineRelation>,
    pub presentations: Vec<NovelEventPresentation>,
    pub event_links: Vec<NovelEventLink>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelScenePlan {
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub title: String,
    pub summary: String,
    pub sort_order: i64,
    pub scene_goal: String,
    pub preconditions: String,
    pub conflict: String,
    pub outcome: String,
    pub pov_character_id: Option<String>,
    pub location_id: Option<String>,
    pub story_time_ref: String,
    pub target_word_count: i64,
    pub emotional_start: String,
    pub emotional_end: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(test, derive(Default))]
pub struct NovelScenePlanDraft {
    pub chapter_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub append_to_chapter: Option<bool>,
    pub title: String,
    pub summary: String,
    pub sort_order: i64,
    pub scene_goal: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preconditions: Option<String>,
    pub conflict: String,
    pub outcome: String,
    pub pov_character_id: Option<String>,
    pub location_id: Option<String>,
    pub story_time_ref: String,
    pub target_word_count: i64,
    pub emotional_start: String,
    pub emotional_end: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSceneLink {
    pub id: String,
    pub project_id: String,
    pub scene_id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub role: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NovelSceneLinkDraft {
    pub entity_type: String,
    pub entity_id: String,
    pub role: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelScenePlanningSnapshot {
    pub scene_revision: i64,
    pub scenes: Vec<NovelScenePlan>,
    pub links: Vec<NovelSceneLink>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NovelTimelineSceneOk {
    pub ok: bool,
}
