//! 作者的写作统计经小说项目权限读取，配置与清除使用公共写入回放协议。
use super::super::idempotency;
use super::{
    read_snapshot, resolve_authorized_project, AppError, AppResult, Db, DomainKind, Principal,
};
use crate::agent_access::{store::WriteGuard, Identity};
use crate::commands::novel_writing_activity as activity;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const RESOURCE_KIND: &str = "novel.writing_activity";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SaveSettings {
    enabled: bool,
    timezone: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ClearHistory {
    date: Option<String>,
    preview_hash: String,
    confirm: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Change {
    Settings(SaveSettings),
    Clear(ClearHistory),
}

pub(crate) fn get(
    db: &Db,
    principal: &Principal,
    project: &str,
    month: Option<&str>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        Ok(serde_json::to_value(activity::get_in_conn(
            conn, &project, month,
        )?)?)
    })
}

pub(crate) fn clear_preview(
    db: &Db,
    principal: &Principal,
    project: &str,
    date: Option<&str>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        Ok(serde_json::to_value(activity::clear_preview_in_conn(
            conn, &project, date,
        )?)?)
    })
}

pub(crate) fn write(
    db: &Db,
    principal: &Principal,
    project: &str,
    change: Change,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let operation = match &change {
        Change::Settings(_) => "novel.writing_activity.settings_save",
        Change::Clear(_) => "novel.writing_activity.clear",
    };
    let payload = json!({ "projectId": project, "change": change });
    if principal.identity == Identity::LocalHuman {
        if request_id.trim().is_empty() {
            return Err(AppError::Validation("requestId 不能为空".into()));
        }
        let fingerprint = idempotency::fingerprint(operation, &payload);
        return db.with_transaction(|conn| {
            guard.check(conn)?;
            let project =
                resolve_authorized_project(conn, principal, project, DomainKind::Novel, true)?;
            let cached: Option<(String, String)> = conn
                .query_row(
                    "SELECT request_hash,response_json FROM novel_writing_activity_cli_requests
                 WHERE request_id=?1 AND expires_at>unixepoch()",
                    [request_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            if let Some((previous, response)) = cached {
                if previous != fingerprint {
                    return Err(AppError::Conflict("相同 requestId 不能提交不同内容".into()));
                }
                return serde_json::from_str(&response)
                    .map_err(|_| AppError::Conflict("无法读取已提交的写作活动回执".into()));
            }
            conn.execute(
                "DELETE FROM novel_writing_activity_cli_requests WHERE expires_at<=unixepoch()",
                [],
            )?;
            let result = apply_change(conn, guard, &project, change)?;
            conn.execute(
                "INSERT INTO novel_writing_activity_cli_requests
                 (request_id,project_id,request_hash,response_json,expires_at)
                 VALUES (?1,?2,?3,?4,unixepoch()+86400)",
                params![
                    request_id,
                    project,
                    fingerprint,
                    serde_json::to_string(&result)?
                ],
            )?;
            guard.complete(conn)?;
            Ok(result)
        });
    }
    idempotency::execute_authorized(
        db,
        principal,
        operation,
        RESOURCE_KIND,
        project,
        request_id,
        &payload,
        guard,
        |conn| {
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, true)
                .map(|_| ())
        },
        |_, _, _| Err(AppError::Conflict("写作记录操作须使用原始响应重放".into())),
        |conn, stacked| {
            let project =
                resolve_authorized_project(conn, principal, project, DomainKind::Novel, true)?;
            apply_change(conn, stacked, &project, change)
        },
    )
}

fn apply_change(
    conn: &Connection,
    guard: &dyn WriteGuard,
    project: &str,
    change: Change,
) -> AppResult<Value> {
    let result = match change {
        Change::Settings(input) => serde_json::to_value(activity::settings_save_in_conn(
            conn,
            project,
            input.enabled,
            &input.timezone,
        )?)?,
        Change::Clear(input) => {
            if !input.confirm {
                return Err(AppError::Validation(
                    "清除写作记录须明确 confirm=true".into(),
                ));
            }
            let date = input.date.as_deref();
            let current = activity::clear_preview_in_conn(conn, project, date)?;
            if current.preview_hash != input.preview_hash {
                return Err(AppError::Conflict("写作记录已变化，请重新预览".into()));
            }
            serde_json::to_value(activity::clear_in_conn(conn, project, date)?)?
        }
    };
    guard.record_operation(conn, RESOURCE_KIND, project)?;
    guard.record_response(conn, &serde_json::to_string(&result)?)?;
    Ok(result)
}
