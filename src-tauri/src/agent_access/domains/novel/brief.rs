//! 企划与项目一对一；完整替换必须携带从规划快照读到的版本。
use super::super::{
    idempotency,
    policy::{read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Identity, Page, Principal},
    commands::novel_story_planning as business,
    db::Db,
    error::{AppError, AppResult},
};
use business::brief_adoptions as adoptions;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveBriefInput {
    pub expected_revision: i64,
    pub draft: business::NovelStoryBriefDraft,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveBriefWithAdoptionsInput {
    pub expected_revision: i64,
    pub draft: business::NovelStoryBriefDraft,
    pub adoptions: Vec<adoptions::BriefAdoptionDraft>,
}

pub(super) fn can_read_note(conn: &Connection, p: &Principal, note: &str) -> AppResult<bool> {
    match p.identity {
        Identity::LocalHuman | Identity::SystemInternal => Ok(true),
        Identity::RegisteredAgent => crate::mcp::permissions::can_read_note(
            conn,
            p.agent_row_id
                .as_deref()
                .ok_or_else(super::super::policy::resource_access_error)?,
            note,
        ),
        Identity::FileImport => Err(super::super::policy::resource_access_error()),
    }
}

pub(super) fn require_note(conn: &Connection, p: &Principal, note: &str) -> AppResult<()> {
    if can_read_note(conn, p, note)? {
        Ok(())
    } else {
        Err(super::super::policy::resource_access_error())
    }
}

fn authorize_adoption_save(
    conn: &Connection,
    p: &Principal,
    project: &str,
    note_ids: &[String],
) -> AppResult<String> {
    let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
    for note_id in note_ids {
        require_note(conn, p, note_id)?;
    }
    Ok(project)
}

/// 先按既有笔记权限过滤 ID，再分页；隐藏来源不进入总数或正文查询。
fn readable_notes(
    conn: &Connection,
    p: &Principal,
    project: &str,
    history: bool,
) -> AppResult<Option<String>> {
    if matches!(p.identity, Identity::LocalHuman | Identity::SystemInternal) {
        return Ok(None);
    }
    let sql = if history {
        "SELECT DISTINCT note_id FROM novel_brief_adoptions WHERE project_id=?1"
    } else {
        "SELECT l.target FROM workspace_resource_links l JOIN notes n ON n.id=l.target
         WHERE l.project_id=?1 AND l.kind='note'"
    };
    let mut statement = conn.prepare(sql)?;
    let ids = statement.query_map([project], |row| row.get::<_, String>(0))?;
    let mut readable = Vec::new();
    for id in ids {
        let id = id?;
        if can_read_note(conn, p, &id)? {
            readable.push(id);
        }
    }
    Ok(Some(serde_json::to_string(&readable)?))
}

pub fn save_brief_with_adoptions(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveBriefWithAdoptionsInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    let note_ids: Vec<_> = input
        .adoptions
        .iter()
        .map(|row| row.note_id.clone())
        .collect();
    idempotency::execute_authorized(
        db,
        p,
        "novel.story_brief.save_with_adoptions",
        "novel.story_brief",
        project,
        request,
        &payload,
        guard,
        |conn| authorize_adoption_save(conn, p, project, &note_ids).map(|_| ()),
        |_, _, _| {
            Err(AppError::Conflict(
                "企划采纳结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = authorize_adoption_save(conn, p, project, &note_ids)?;
            adoptions::save_brief_with_adoptions_in_conn(
                conn,
                &project,
                input.draft,
                input.expected_revision,
                input.adoptions,
                p,
            )?;
            let result = brief_value(conn, &project)?;
            stacked.record_operation(conn, "novel.story_brief", &project)?;
            stacked.record_response(conn, &serde_json::to_string(&result)?)?;
            Ok(result)
        },
    )
}

pub fn list_brief_adoptions(
    db: &Db,
    p: &Principal,
    project: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<adoptions::BriefAdoption>, Page)> {
    let (limit, offset) = super::super::policy::page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let readable = readable_notes(conn, p, &project, true)?;
        let total: u32 = conn.query_row(
            "SELECT COUNT(*) FROM novel_brief_adoptions WHERE project_id=?1
             AND (?2 IS NULL OR note_id IN (SELECT value FROM json_each(?2)))",
            params![project, readable],
            |row| row.get(0),
        )?;
        let rows = adoptions::list_brief_adoptions_for_notes_in_conn(
            conn,
            &project,
            i64::from(limit),
            i64::from(offset),
            readable.as_deref(),
        )?;
        Ok((rows, Page::new(limit, offset, total)))
    })
}

pub fn get_brief_adoption_note(
    db: &Db,
    p: &Principal,
    project: &str,
    adoption_id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let note_id: String = conn
            .query_row(
                "SELECT note_id FROM novel_brief_adoptions WHERE project_id=?1 AND id=?2",
                params![project, adoption_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(super::super::policy::resource_access_error)?;
        require_note(conn, p, &note_id)?;
        let note = adoptions::read_brief_adoption_note_in_conn(conn, &project, adoption_id)
            .map_err(super::super::policy::hide_missing_resource)?;
        Ok(json!(note))
    })
}

pub fn list_brief_source_notes(
    db: &Db,
    p: &Principal,
    project: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<Value>, Page)> {
    let (limit, offset) = super::super::policy::page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let readable = readable_notes(conn, p, &project, false)?;
        let filter = "FROM workspace_resource_links l JOIN notes n ON n.id=l.target
            WHERE l.project_id=?1 AND l.kind='note'
              AND (?2 IS NULL OR n.id IN (SELECT value FROM json_each(?2)))";
        let total: u32 = conn.query_row(
            &format!("SELECT COUNT(*) {filter}"),
            params![project, readable],
            |row| row.get(0),
        )?;
        let mut statement = conn.prepare(&format!(
            "SELECT l.id,n.id,n.title,n.revision {filter}
             ORDER BY l.updated_at DESC,l.id LIMIT ?3 OFFSET ?4"
        ))?;
        let rows = statement
            .query_map(params![project, readable, limit, offset], |row| {
                Ok(
                    json!({"linkId":row.get::<_, String>(0)?,"noteId":row.get::<_, String>(1)?,
                "title":row.get::<_, String>(2)?,"revision":row.get::<_, i64>(3)?}),
                )
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((rows, Page::new(limit, offset, total)))
    })
}

pub fn get_brief_source_note(
    db: &Db,
    p: &Principal,
    project: &str,
    link_id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let note_id: String = conn
            .query_row(
                "SELECT l.target FROM workspace_resource_links l JOIN notes n ON n.id=l.target
             WHERE l.id=?1 AND l.project_id=?2 AND l.kind='note'",
                params![link_id, project],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(super::super::policy::resource_access_error)?;
        require_note(conn, p, &note_id)?;
        let note = crate::notes::store::get_in_conn(conn, &note_id)?;
        Ok(json!({"linkId":link_id,"note":note}))
    })
}
fn brief_value(conn: &rusqlite::Connection, project: &str) -> AppResult<Value> {
    let row = business::read_story_brief_in_conn(conn, project)
        .map_err(super::super::policy::hide_missing_resource)?;
    let mut value = json!(row);
    value["revision"] = json!(business::story_brief_revision_in_conn(conn, project)?);
    Ok(value)
}
pub fn get_brief(db: &Db, p: &Principal, project: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        brief_value(conn, &project)
    })
}
pub fn save_brief(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveBriefInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.story_brief.save",
        project,
        request,
        &payload,
        guard,
        |_, _, _| {
            Err(AppError::Conflict(
                "企划保存结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            business::story_brief_save_in_conn(
                conn,
                &project,
                input.draft,
                Some(input.expected_revision),
                p,
            )?;
            let result = brief_value(conn, &project)?;
            stacked.record_operation(conn, "novel.story_brief", &project)?;
            Ok(result)
        },
    )
}
