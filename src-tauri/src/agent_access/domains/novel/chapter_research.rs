//! 正文调研记录的独立 CLI 用例；历史与冻结响应均受原笔记权限约束。
use super::super::{idempotency, policy::resource_access_error};
use super::{
    read_snapshot, resolve_authorized_project, AppError, AppResult, Db, DomainKind, Page, Principal,
};
use crate::agent_access::{store::WriteGuard, Identity};
use crate::commands::novel_chapter_research as business;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveChapterResearchInput {
    pub chapter_id: String,
    pub expected_content_sha256: String,
    pub source: business::ChapterResearchSourceDraft,
    pub anchor: Option<business::ChapterResearchAnchor>,
}

fn authorize_save(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    note: &str,
) -> AppResult<String> {
    let project = resolve_authorized_project(conn, principal, project, DomainKind::Novel, true)?;
    super::brief::require_note(conn, principal, note)?;
    Ok(project)
}

pub fn save_chapter_research(
    db: &Db,
    principal: &Principal,
    project: &str,
    input: SaveChapterResearchInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    let note = input.source.note_id.clone();
    idempotency::execute_authorized(
        db,
        principal,
        "novel.chapter_research.save",
        "novel.chapter_research",
        project,
        request,
        &payload,
        guard,
        |conn| authorize_save(conn, principal, project, &note).map(|_| ()),
        |_, _, _| {
            Err(AppError::Conflict(
                "正文调研结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = authorize_save(conn, principal, project, &note)?;
            let saved = business::save_chapter_research_in_conn(
                conn,
                &project,
                &input.chapter_id,
                &input.expected_content_sha256,
                input.source,
                input.anchor,
                principal,
            )
            .map_err(super::hide_missing_resource)?;
            let result = json!(saved);
            stacked.record_operation(conn, "novel.chapter_research", &saved.id)?;
            stacked.record_response(conn, &serde_json::to_string(&result)?)?;
            Ok(result)
        },
    )
}

fn readable_history_notes(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    chapter: Option<&str>,
) -> AppResult<Option<String>> {
    if matches!(
        principal.identity,
        Identity::LocalHuman | Identity::SystemInternal
    ) {
        return Ok(None);
    }
    let mut statement = conn.prepare(
        "SELECT DISTINCT note_id FROM novel_chapter_research WHERE project_id=?1
         AND (?2 IS NULL OR chapter_id=?2)",
    )?;
    let ids = statement.query_map(params![project, chapter], |row| row.get::<_, String>(0))?;
    let mut readable = Vec::new();
    for id in ids {
        let id = id?;
        if super::brief::can_read_note(conn, principal, &id)? {
            readable.push(id);
        }
    }
    Ok(Some(serde_json::to_string(&readable)?))
}

pub fn list_chapter_research(
    db: &Db,
    principal: &Principal,
    project: &str,
    chapter: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<business::ChapterResearchRecord>, Page)> {
    let (limit, offset) = super::page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        let readable = readable_history_notes(conn, principal, &project, chapter)?;
        let total: u32 = conn.query_row(
            "SELECT COUNT(*) FROM novel_chapter_research WHERE project_id=?1
             AND (?2 IS NULL OR chapter_id=?2)
             AND (?3 IS NULL OR note_id IN (SELECT value FROM json_each(?3)))",
            params![project, chapter, readable],
            |row| row.get(0),
        )?;
        let rows = business::list_chapter_research_for_notes_in_conn(
            conn,
            &project,
            chapter,
            i64::from(limit),
            i64::from(offset),
            readable.as_deref(),
        )?;
        Ok((rows, Page::new(limit, offset, total)))
    })
}

pub fn get_chapter_research_note(
    db: &Db,
    principal: &Principal,
    project: &str,
    record: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        let note: String = conn
            .query_row(
                "SELECT note_id FROM novel_chapter_research WHERE project_id=?1 AND id=?2",
                params![project, record],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(resource_access_error)?;
        super::brief::require_note(conn, principal, &note)?;
        let note = business::read_chapter_research_note_in_conn(conn, &project, record)
            .map_err(super::hide_missing_resource)?;
        Ok(json!(note))
    })
}
