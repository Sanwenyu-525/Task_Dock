//! 本章调研记录：绑定已存正文版本与原笔记快照，不写入或复制整章正文。
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

use crate::agent_access::{Principal, Source};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::notes::store::Note;

pub(super) mod anchor;
mod reads;
use super::novel_research_source as source;
pub use super::novel_research_source::ResearchSourceDraft as ChapterResearchSourceDraft;
mod store;
pub use reads::*;
pub use store::*;

const MAX_ANCHOR_CHARS: usize = 20_000;
const MAX_HISTORY_LIMIT: i64 = 200;
const MAX_HISTORY_OFFSET: i64 = 1_000_000;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChapterResearchAnchor {
    pub start: u32,
    pub end: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterResearchRecord {
    pub id: String,
    pub chapter_id: String,
    pub chapter_title: String,
    pub chapter_available: bool,
    pub location_current: bool,
    pub content_sha256: String,
    pub anchor: Option<ChapterResearchAnchor>,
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
pub struct ChapterResearchPage {
    pub items: Vec<ChapterResearchRecord>,
    pub has_more: bool,
    pub supports_request_id: bool,
    pub supports_pending_operations: bool,
}

#[tauri::command]
pub fn novel_chapter_research_save<R:tauri::Runtime>(
    webview:tauri::Webview<R>, db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    expected_content_sha256: String,
    source: ChapterResearchSourceDraft,
    anchor: Option<ChapterResearchAnchor>,
    request_id: Option<String>,
    pending_guard: Option<super::novel_pending_operations::DispatchGuard>,
) -> AppResult<ChapterResearchRecord> {
    if pending_guard.is_some(){crate::development_lifecycle::links::require_receipt_webview(&webview,"调研原请求")?;}
    store::save_chapter_research_guarded(
        &db,
        &project_id,
        &chapter_id,
        &expected_content_sha256,
        source,
        anchor,
        request_id.as_deref(), pending_guard.as_ref(),
    )
}

#[tauri::command]
pub fn novel_chapter_research_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: Option<String>,
    limit: i64,
    offset: i64,
) -> AppResult<ChapterResearchPage> {
    chapter_research_list_impl(&db, &project_id, chapter_id.as_deref(), limit, offset)
}

#[tauri::command]
pub fn novel_chapter_research_note(
    db: State<'_, Arc<Db>>,
    project_id: String,
    record_id: String,
) -> AppResult<Note> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        read_chapter_research_note_in_conn(&tx, &project_id, &record_id)
    })
}

#[cfg(test)]
mod tests;
