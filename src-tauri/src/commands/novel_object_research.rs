//! 世界观（含地点）、时间线事件与场景共用的不可变调研记录。
use super::novel_research_source as source;
pub use super::novel_research_source::ResearchSourceDraft as ObjectResearchSourceDraft;
use crate::agent_access::{Principal, Source};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::notes::store::Note;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

mod deletion;
mod reads;
pub(super) mod store;
pub(crate) use deletion::*;
pub use reads::*;
pub use store::*;

const MAX_HISTORY_LIMIT: i64 = 200;
const MAX_HISTORY_OFFSET: i64 = 1_000_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectResearchRecord {
    pub id: String,
    pub target_kind: String,
    pub target_id: String,
    pub target_title: String,
    pub target_available: bool,
    pub link_id: String,
    pub note_id: String,
    pub note_revision: i64,
    pub note_title: String,
    pub source_excerpts: Vec<String>,
    pub applied_text: String,
    pub created_at: String,
    pub source_available: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectResearchPage {
    pub items: Vec<ObjectResearchRecord>,
    pub has_more: bool,
    pub supports_request_id: bool,
    pub supports_pending_operations: bool,
}

#[tauri::command]
pub fn novel_object_research_save<R:tauri::Runtime>(
    webview:tauri::Webview<R>, db: State<'_, Arc<Db>>,
    project_id: String,
    target_kind: String,
    target_id: String,
    source: ObjectResearchSourceDraft,
    request_id: Option<String>,
    pending_guard: Option<super::novel_pending_operations::DispatchGuard>,
) -> AppResult<ObjectResearchRecord> {
    if pending_guard.is_some(){crate::development_lifecycle::links::require_receipt_webview(&webview,"调研原请求")?;}
    store::save_object_research_guarded(&db, &project_id, &target_kind, &target_id, source, request_id.as_deref(),pending_guard.as_ref())
}

#[tauri::command]
pub fn novel_object_research_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    target_kind: Option<String>,
    target_id: Option<String>,
    limit: i64,
    offset: i64,
) -> AppResult<ObjectResearchPage> {
    object_research_list_impl(
        &db,
        &project_id,
        target_kind.as_deref(),
        target_id.as_deref(),
        limit,
        offset,
    )
}

#[tauri::command]
pub fn novel_object_research_note(
    db: State<'_, Arc<Db>>,
    project_id: String,
    record_id: String,
) -> AppResult<Note> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        read_object_research_note_in_conn(&tx, &project_id, &record_id)
    })
}

pub(super) fn target_descriptor(kind: &str) -> AppResult<(&'static str, &'static str)> {
    match kind {
        "worldview" => Ok(("novel_worldview_entries", "name")),
        "timeline_event" => Ok(("novel_timeline_events", "title")),
        "scene" => Ok(("novel_scene_plans", "title")),
        _ => Err(AppError::Validation("调研目标类型不受支持".into())),
    }
}

fn validate_filter(kind: Option<&str>, id: Option<&str>) -> AppResult<()> {
    if let Some(kind) = kind {
        target_descriptor(kind)?;
    }
    if let Some(id) = id {
        if kind.is_none() {
            return Err(AppError::Validation(
                "按目标 ID 读取时必须同时提供目标类型".into(),
            ));
        }
        source::validate_id(id)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
