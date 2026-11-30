//! 概览及项目字数目标 CLI 用例；目标清除后仍保留项目级资源版本。
use super::super::{
    idempotency,
    policy::{read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::{bump_revision_from, read_revision_snapshot},
};
use crate::agent_access::{store::WriteGuard, Principal};
use crate::commands::novel_workspace as business;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const KIND: &str = "novel.project_goal";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveGoalInput {
    pub target_words: i64,
    pub expected_revision: i64,
}

fn overview_value(conn: &Connection, project: &str) -> AppResult<Value> {
    Ok(json!(business::novel_overview_stats_in_conn(
        conn, project
    )?))
}

pub fn overview_stats(db: &Db, p: &Principal, project: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        overview_value(conn, &project)
    })
}

pub fn save_goal(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveGoalInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.project_goal.save",
        project,
        request,
        &payload,
        guard,
        |conn, kind, id| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
            if kind != KIND || id != project {
                return Err(super::super::policy::resource_access_error());
            }
            overview_value(conn, &project)
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let before = business::novel_goal_updated_at(conn, &project)?;
            if read_revision_snapshot(conn, KIND, &project, &before)?.revision
                != input.expected_revision
            {
                return Err(AppError::Conflict("版本冲突，请重新读取后提交".into()));
            }
            business::novel_project_goal_save_in_conn(conn, &project, input.target_words)?;
            let after = business::novel_goal_updated_at(conn, &project)?;
            bump_revision_from(
                conn,
                KIND,
                &project,
                Some(input.expected_revision),
                p,
                &before,
                &after,
                "",
            )?;
            stacked.record_operation(conn, KIND, &project)?;
            overview_value(conn, &project)
        },
    )
}
