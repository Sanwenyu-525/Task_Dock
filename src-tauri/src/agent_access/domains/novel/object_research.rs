//! 三类对象的只追加调研记录；不修改目标字段、正文或目标版本。
use super::super::{idempotency, policy::resource_access_error};
use super::{
    read_snapshot, resolve_authorized_project, AppError, AppResult, Db, DomainKind, Page, Principal,
};
use crate::agent_access::{store::WriteGuard, Identity};
use crate::commands::novel_object_research as business;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveObjectResearchInput {
    pub target_kind: String,
    pub target_id: String,
    pub source: business::ObjectResearchSourceDraft,
}

fn authorize_save(
    conn: &Connection,
    p: &Principal,
    project: &str,
    note: &str,
) -> AppResult<String> {
    let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
    super::brief::require_note(conn, p, note)?;
    Ok(project)
}

pub fn save_object_research(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveObjectResearchInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    let note = input.source.note_id.clone();
    idempotency::execute_authorized(
        db,
        p,
        "novel.object_research.save",
        "novel.object_research",
        project,
        request,
        &payload,
        guard,
        |conn| authorize_save(conn, p, project, &note).map(|_| ()),
        |_, _, _| {
            Err(AppError::Conflict(
                "对象调研结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = authorize_save(conn, p, project, &note)?;
            let saved = business::save_object_research_in_conn(
                conn,
                &project,
                &input.target_kind,
                &input.target_id,
                input.source,
                p,
            )
            .map_err(super::hide_missing_resource)?;
            let result = json!(saved);
            stacked.record_operation(conn, "novel.object_research", &saved.id)?;
            stacked.record_response(conn, &serde_json::to_string(&result)?)?;
            Ok(result)
        },
    )
}

fn readable_history_notes(
    conn: &Connection,
    p: &Principal,
    project: &str,
    kind: Option<&str>,
    target: Option<&str>,
) -> AppResult<Option<String>> {
    if matches!(p.identity, Identity::LocalHuman | Identity::SystemInternal) {
        return Ok(None);
    }
    let mut statement = conn.prepare(
        "SELECT DISTINCT note_id FROM novel_object_research WHERE project_id=?1
         AND (?2 IS NULL OR target_kind=?2) AND (?3 IS NULL OR target_id=?3)",
    )?;
    let ids = statement.query_map(params![project, kind, target], |row| {
        row.get::<_, String>(0)
    })?;
    let mut readable = Vec::new();
    for id in ids {
        let id = id?;
        if super::brief::can_read_note(conn, p, &id)? {
            readable.push(id);
        }
    }
    Ok(Some(serde_json::to_string(&readable)?))
}

pub fn list_object_research(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: Option<&str>,
    target: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<business::ObjectResearchRecord>, Page)> {
    if kind.is_some_and(|value| !matches!(value, "worldview" | "timeline_event" | "scene"))
        || (target.is_some() && kind.is_none())
    {
        return Err(AppError::Validation(
            "对象类型非法，单对象筛选必须同时指定类型和 ID".into(),
        ));
    }
    let (limit, offset) = super::page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let readable = readable_history_notes(conn, p, &project, kind, target)?;
        let total: u32 = conn.query_row(
            "SELECT COUNT(*) FROM novel_object_research WHERE project_id=?1
             AND (?2 IS NULL OR target_kind=?2) AND (?3 IS NULL OR target_id=?3)
             AND (?4 IS NULL OR note_id IN (SELECT value FROM json_each(?4)))",
            params![project, kind, target, readable],
            |row| row.get(0),
        )?;
        let rows = business::list_object_research_for_notes_in_conn(
            conn,
            &project,
            kind,
            target,
            i64::from(limit),
            i64::from(offset),
            readable.as_deref(),
        )?;
        Ok((rows, Page::new(limit, offset, total)))
    })
}

pub fn get_object_research_note(
    db: &Db,
    p: &Principal,
    project: &str,
    record: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let note: String = conn
            .query_row(
                "SELECT note_id FROM novel_object_research WHERE project_id=?1 AND id=?2",
                params![project, record],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(resource_access_error)?;
        super::brief::require_note(conn, p, &note)?;
        let note = business::read_object_research_note_in_conn(conn, &project, record)
            .map_err(super::hide_missing_resource)?;
        Ok(json!(note))
    })
}
