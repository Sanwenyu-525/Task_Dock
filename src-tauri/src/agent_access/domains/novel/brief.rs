//! 企划与项目一对一；完整替换必须携带从规划快照读到的版本。
use super::super::{
    idempotency,
    policy::{read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_story_planning as business,
    db::Db,
    error::{AppError, AppResult},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveBriefInput {
    pub expected_revision: i64,
    pub draft: business::NovelStoryBriefDraft,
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
