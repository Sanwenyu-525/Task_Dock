use super::{action_ok, invalid, PendingScope};
use crate::commands::{
    novel_chapter_research::{self, ChapterResearchAnchor},
    novel_object_research, novel_research_source as source,
    project_workspace::content_sha256,
};
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChapterInput {
    project_id: String,
    chapter_id: String,
    expected_content_sha256: String,
    source: source::ResearchSourceDraft,
    anchor: Option<ChapterResearchAnchor>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ObjectInput {
    project_id: String,
    target_kind: String,
    target_id: String,
    source: source::ResearchSourceDraft,
}
pub(super) fn validate(c: &Connection, a: &str, s: &PendingScope, v: &Value) -> AppResult<Value> {
    match a {
        "chapter_research" => {
            let i: ChapterInput = serde_json::from_value(v.clone()).map_err(|_| invalid())?;
            if s.target_kind != "chapter"
                || s.project_id != i.project_id
                || s.target_id != i.chapter_id
            {
                return Err(invalid());
            }
            let body = source::current_research_chapter_content(c, &s.project_id, &s.target_id)?
                .ok_or_else(invalid)?;
            if content_sha256(&body) != i.expected_content_sha256 {
                return Err(AppError::Conflict("正文已变化，请重新选取范围".into()));
            }
            if let Some(anchor) = &i.anchor {
                novel_chapter_research::anchor::validate_anchor(&body, anchor.clone())?;
            }
            let normalized = source::normalize_source(i.source.clone())?;
            source::read_source_title(c, &s.project_id, &normalized)?;
            if !source::supports_ui_request(c, source::ResearchKind::Chapter)? {
                return Err(invalid());
            }
            Ok(serde_json::to_value(&i)?)
        }
        "object_research" => {
            let i: ObjectInput = serde_json::from_value(v.clone()).map_err(|_| invalid())?;
            if s.target_kind != i.target_kind
                || s.project_id != i.project_id
                || s.target_id != i.target_id
            {
                return Err(invalid());
            }
            let (table, _) = novel_object_research::target_descriptor(&i.target_kind)?;
            let ok: bool = c.query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE project_id=?1 AND id=?2)"),
                params![s.project_id, s.target_id],
                |r| r.get(0),
            )?;
            if !ok {
                return Err(invalid());
            }
            if s.target_kind == "scene" {
                source::ensure_research_scene_available(c, &s.project_id, &s.target_id)?;
            }
            let normalized = source::normalize_source(i.source.clone())?;
            source::read_source_title(c, &s.project_id, &normalized)?;
            if !source::supports_ui_request(c, source::ResearchKind::Object)? {
                return Err(invalid());
            }
            Ok(serde_json::to_value(&i)?)
        }
        _ => Err(invalid()),
    }
}
// In the scoped author's journal the canonical body is exactly the original
// v184 fingerprint input. An identically worded business row is not evidence.
pub(super) fn observed(
    c: &Connection,
    a: &str,
    s: &PendingScope,
    id: &str,
    v: &Value,
) -> AppResult<bool> {
    action_ok(s, a, id)?;
    let kind = match a {
        "chapter_research" => source::ResearchKind::Chapter,
        "object_research" => source::ResearchKind::Object,
        _ => return Err(invalid()),
    };
    let req = source::ui_request(c, kind, id, v.clone())?;
    Ok(source::previous_ui_record_id(c, kind, &s.project_id, &req)?.is_some())
}
