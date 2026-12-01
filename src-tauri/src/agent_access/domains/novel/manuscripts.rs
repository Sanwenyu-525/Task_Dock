//! 正文历史的项目授权、一致读取与原子快照创建。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, page_window, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Page, Principal},
    commands::{novel_revisions as business, project_workspace::read_chapter_summary_in_project},
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) const RESOURCE: &str = "novel.manuscript_revision";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateManuscriptInput {
    pub chapter_id: String,
    pub expected_revision: i64,
    #[serde(default = "manual")]
    pub source: String,
    #[serde(default)]
    pub note: String,
}
fn manual() -> String {
    "manual".into()
}
pub(super) fn require_chapter(conn: &Connection, project: &str, id: &str) -> AppResult<()> {
    read_chapter_summary_in_project(conn, project, id).map_err(hide_missing_resource)?;
    Ok(())
}
pub fn list_manuscripts(
    db: &Db,
    p: &Principal,
    project: &str,
    chapter: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Value, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        require_chapter(conn, &project, chapter)?;
        let result = business::revision_list_in_conn(conn, &project, chapter)?;
        let total = result.revisions.len() as u32;
        let revisions = result
            .revisions
            .into_iter()
            .skip(offset as usize)
            .take(limit as usize)
            .collect::<Vec<_>>();
        Ok((
            json!({"chapter":result.chapter,"revisions":revisions}),
            Page::new(limit, offset, total),
        ))
    })
}
pub fn get_manuscript(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        Ok(json!(
            business::revision_get_in_conn(conn, &project, id).map_err(hide_missing_resource)?
        ))
    })
}
pub fn diff_manuscript(
    db: &Db,
    p: &Principal,
    project: &str,
    chapter: &str,
    from: &str,
    to: Option<&str>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        require_chapter(conn, &project, chapter)?;
        Ok(json!(business::revision_diff_in_conn(
            conn, &project, chapter, from, to
        )
        .map_err(hide_missing_resource)?))
    })
}
pub fn create_manuscript(
    db: &Db,
    p: &Principal,
    project: &str,
    input: CreateManuscriptInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.manuscript_revision.create",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("快照创建须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            require_chapter(conn, &project, &input.chapter_id)?;
            let draft = business::NovelManuscriptRevisionDraft {
                source: input.source,
                note: input.note,
            };
            let saved = business::revision_create_in_conn(
                conn,
                &project,
                &input.chapter_id,
                draft,
                Some(input.expected_revision),
                p,
            )?;
            stacked.record_operation(conn, RESOURCE, &saved.id)?;
            Ok(json!(saved))
        },
    )
}
