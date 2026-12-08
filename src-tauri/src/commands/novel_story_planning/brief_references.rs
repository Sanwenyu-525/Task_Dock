//! 大纲明确采用企划字段：保存原值与取证版本，按字段值判断是否需要复核。
use super::*;
use serde_json::{json, Value};

pub const SCHEMA: &str = include_str!("brief_references/schema.sql");

const BRIEF_FIELDS: &[&str] = &[
    "title",
    "genre",
    "audience",
    "premise",
    "logline",
    "theme",
    "synopsis",
    "tone",
    "povStrategy",
    "tense",
    "plannedDeadline",
    "constraints",
    "status",
];

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CapturedBriefField {
    field: String,
    captured_value: Value,
    captured_brief_revision: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineBriefFieldRef {
    pub field: String,
    pub captured_value: Value,
    pub current_value: Value,
    pub captured_brief_revision: i64,
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineBriefNodeRefs {
    pub node_id: String,
    pub node_title: String,
    pub chapter_id: Option<String>,
    pub refs_version: i64,
    pub fields: Vec<OutlineBriefFieldRef>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineBriefRefsSnapshot {
    pub project_id: String,
    pub brief_revision: i64,
    pub nodes: Vec<OutlineBriefNodeRefs>,
}

#[tauri::command]
pub fn novel_outline_brief_refs_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    node_id: Option<String>,
    chapter_id: Option<String>,
) -> AppResult<OutlineBriefRefsSnapshot> {
    outline_brief_refs_list_impl(&db, &project_id, node_id.as_deref(), chapter_id.as_deref())
}

#[tauri::command]
pub fn novel_outline_brief_refs_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    node_id: String,
    fields: Vec<String>,
    expected_brief_revision: i64,
    expected_refs_version: i64,
) -> AppResult<OutlineBriefNodeRefs> {
    outline_brief_refs_save_impl(
        &db,
        &project_id,
        &node_id,
        fields,
        expected_brief_revision,
        expected_refs_version,
    )
}

fn validated_id(value: &str) -> AppResult<&str> {
    let value = value.trim();
    if value.is_empty() || value.len() > 128 || value.chars().any(char::is_control) {
        return Err(AppError::Validation("项目、节点或章节标识非法".into()));
    }
    Ok(value)
}

fn brief_field_value(brief: &NovelStoryBrief, field: &str) -> AppResult<Value> {
    Ok(match field {
        "title" => json!(brief.title),
        "genre" => json!(brief.genre),
        "audience" => json!(brief.audience),
        "premise" => json!(brief.premise),
        "logline" => json!(brief.logline),
        "theme" => json!(brief.theme),
        "synopsis" => json!(brief.synopsis),
        "tone" => json!(brief.tone),
        "povStrategy" => json!(brief.pov_strategy),
        "tense" => json!(brief.tense),
        "plannedDeadline" => json!(brief.planned_deadline),
        "constraints" => json!(brief.constraints),
        "status" => json!(brief.status),
        _ => return Err(AppError::Validation("采用的企划字段不受支持".into())),
    })
}

mod reads;
pub use reads::{outline_brief_refs_list_impl, outline_brief_refs_list_in_conn};
mod writes;
pub use writes::{outline_brief_refs_save_impl, outline_brief_refs_save_in_conn};

#[cfg(test)]
mod tests;
