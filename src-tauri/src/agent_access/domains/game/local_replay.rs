//! 新增游戏 CLI 写入的本机请求回放。注册 Agent 沿用统一请求缓存。

use serde_json::Value;

use crate::agent_access::Identity;

use super::super::idempotency;
use super::*;

#[allow(clippy::too_many_arguments)]
pub(super) fn execute(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    operation: &'static DomainOperationDef,
    request_id: &str,
    payload: &Value,
    guard: &dyn WriteGuard,
    write: impl FnOnce(&Connection, &dyn WriteGuard, &str) -> AppResult<Value>,
) -> AppResult<Value> {
    if principal.identity != Identity::LocalHuman {
        return idempotency::execute_atomic(
            db,
            principal,
            operation.id,
            project_ref,
            request_id,
            payload,
            guard,
            |_conn, _, _| Err(resource_access_error()),
            |conn, stacked| {
                let project = resolve_authorized_project(
                    conn,
                    principal,
                    project_ref,
                    DomainKind::Game,
                    true,
                )?;
                write(conn, stacked, &project)
            },
        );
    }

    if request_id.trim().is_empty() {
        return Err(AppError::Validation("requestId 不能为空".into()));
    }
    let request_hash = idempotency::fingerprint(operation.id, payload);
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
        let cached = conn
            .query_row(
                "SELECT request_hash, response_json FROM game_cli_local_requests
                 WHERE request_id = ?1 AND expires_at > unixepoch()",
                [request_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        if let Some((cached_hash, response)) = cached {
            if cached_hash != request_hash {
                return Err(AppError::Conflict(
                    "IDEMPOTENCY_KEY_REUSED: 相同 requestId 不能提交不同内容".into(),
                ));
            }
            return serde_json::from_str(&response)
                .map_err(|_| AppError::Conflict("已提交的本机游戏 CLI 回执无法读取".into()));
        }

        conn.execute(
            "DELETE FROM game_cli_local_requests WHERE expires_at <= unixepoch()",
            [],
        )?;
        let response = write(conn, guard, &project)?;
        conn.execute(
            "INSERT INTO game_cli_local_requests
             (request_id, project_id, request_hash, response_json, expires_at)
             VALUES (?1, ?2, ?3, ?4, unixepoch() + 86400)",
            rusqlite::params![
                request_id,
                project,
                request_hash,
                serde_json::to_string(&response)?
            ],
        )?;
        guard.complete(conn)?;
        Ok(response)
    })
}
