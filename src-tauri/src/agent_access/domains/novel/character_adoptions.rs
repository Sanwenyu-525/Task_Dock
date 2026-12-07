//! 人物调研采纳的 CLI 用例：沿用人物版本、笔记权限和完整响应冻结事务。
use super::super::{idempotency, policy::resource_access_error};
use super::{
    read_snapshot, resolve_authorized_project, AppError, AppResult, Db, DomainKind, Page, Principal,
};
use crate::agent_access::{store::WriteGuard, Identity};
use crate::commands::novel_workspace::character_adoptions as business;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveCharacterWithAdoptionsInput {
    pub id: Option<String>,
    pub expected_revision: i64,
    pub draft: business::CharacterResearchDraft,
    pub adoptions: Vec<business::CharacterAdoptionDraft>,
}

fn authorize_save(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    notes: &[String],
) -> AppResult<String> {
    let project = resolve_authorized_project(conn, principal, project, DomainKind::Novel, true)?;
    for note in notes {
        super::brief::require_note(conn, principal, note)?;
    }
    Ok(project)
}

pub fn save_character_with_adoptions(
    db: &Db,
    principal: &Principal,
    project: &str,
    input: SaveCharacterWithAdoptionsInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    let notes: Vec<_> = input
        .adoptions
        .iter()
        .map(|row| row.note_id.clone())
        .collect();
    idempotency::execute_authorized(
        db,
        principal,
        "novel.character.save_with_adoptions",
        "novel.character",
        project,
        request,
        &payload,
        guard,
        |conn| authorize_save(conn, principal, project, &notes).map(|_| ()),
        |_, _, _| {
            Err(AppError::Conflict(
                "人物采纳结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = authorize_save(conn, principal, project, &notes)?;
            let saved = business::save_character_with_adoptions_as_actor_in_conn(
                conn,
                &project,
                input.id,
                input.expected_revision,
                input.draft,
                input.adoptions,
                principal,
            )
            .map_err(super::hide_missing_resource)?;
            let result = super::objects::character_value(conn, &project, &saved.id)?;
            stacked.record_operation_at_revision(
                conn,
                "novel.character",
                &saved.id,
                saved.revision,
            )?;
            stacked.record_response(conn, &serde_json::to_string(&result)?)?;
            Ok(result)
        },
    )
}

fn readable_history_notes(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    character: Option<&str>,
) -> AppResult<Option<String>> {
    if matches!(
        principal.identity,
        Identity::LocalHuman | Identity::SystemInternal
    ) {
        return Ok(None);
    }
    let mut statement = conn.prepare(
        "SELECT DISTINCT note_id FROM novel_character_adoptions WHERE project_id=?1
         AND (?2 IS NULL OR character_id=?2)",
    )?;
    let ids = statement.query_map(params![project, character], |row| row.get::<_, String>(0))?;
    let mut readable = Vec::new();
    for id in ids {
        let id = id?;
        if super::brief::can_read_note(conn, principal, &id)? {
            readable.push(id);
        }
    }
    Ok(Some(serde_json::to_string(&readable)?))
}

pub fn list_character_adoptions(
    db: &Db,
    principal: &Principal,
    project: &str,
    character: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<business::CharacterAdoption>, Page)> {
    let (limit, offset) = super::page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        let readable = readable_history_notes(conn, principal, &project, character)?;
        let total: u32 = conn.query_row(
            "SELECT COUNT(*) FROM novel_character_adoptions WHERE project_id=?1
             AND (?2 IS NULL OR character_id=?2)
             AND (?3 IS NULL OR note_id IN (SELECT value FROM json_each(?3)))",
            params![project, character, readable],
            |row| row.get(0),
        )?;
        let rows = business::list_character_adoptions_for_notes_in_conn(
            conn,
            &project,
            character,
            i64::from(limit),
            i64::from(offset),
            readable.as_deref(),
        )?;
        Ok((rows, Page::new(limit, offset, total)))
    })
}

pub fn get_character_adoption_note(
    db: &Db,
    principal: &Principal,
    project: &str,
    adoption: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        let note: String = conn
            .query_row(
                "SELECT note_id FROM novel_character_adoptions WHERE project_id=?1 AND id=?2",
                params![project, adoption],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(resource_access_error)?;
        super::brief::require_note(conn, principal, &note)?;
        let note = business::read_character_adoption_note_in_conn(conn, &project, adoption)
            .map_err(super::hide_missing_resource)?;
        Ok(json!(note))
    })
}
