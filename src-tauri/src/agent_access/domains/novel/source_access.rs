use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::agent_access::store::WriteGuard;
use crate::agent_access::{permissions, Identity, Principal};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::mcp::permissions::{root_containing, Capability};

use super::super::policy::resource_access_error;
use super::super::{idempotency, registry::DomainOperationDef};

fn canonical(path: &str) -> AppResult<PathBuf> {
    Path::new(path)
        .canonicalize()
        .map_err(|_| resource_access_error())
}

pub(crate) fn require_workspace(
    conn: &Connection,
    principal: &Principal,
    project: &str,
) -> AppResult<()> {
    permissions::require_in_conn(conn, principal, Capability::WorkspaceRead, project)
}

fn require_granted_path(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    path: &Path,
) -> AppResult<()> {
    if principal.identity == Identity::LocalHuman {
        return Ok(());
    }
    require_workspace(conn, principal, project)?;
    let agent = principal
        .agent_row_id
        .as_deref()
        .ok_or_else(resource_access_error)?;
    root_containing(conn, agent, path)?.ok_or_else(resource_access_error)?;
    Ok(())
}

pub(crate) fn require_root(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    root_id: &str,
) -> AppResult<()> {
    let path: String = conn
        .query_row(
            "SELECT folder_path FROM novel_source_root_settings WHERE project_id = ?1 AND id = ?2",
            params![project, root_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(resource_access_error)?;
    if principal.identity == Identity::LocalHuman {
        return Ok(());
    }
    require_granted_path(conn, principal, project, &canonical(&path)?)
}

pub(crate) fn require_file(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    file_id: &str,
) -> AppResult<()> {
    let (source, root, enabled): (String, String, bool) = conn
        .query_row(
            "SELECT f.absolute_path, r.folder_path, r.enabled
         FROM novel_source_files f JOIN novel_source_root_settings r ON r.id = f.root_id
         WHERE f.project_id = ?1 AND f.id = ?2 AND r.project_id = ?1",
            params![project, file_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(resource_access_error)?;
    if !enabled {
        return Err(AppError::Forbidden("来源目录已停用，请先重新授权".into()));
    }
    let source = canonical(&source)?;
    let root = canonical(&root)?;
    if source == root || !source.starts_with(&root) {
        return Err(resource_access_error());
    }
    require_granted_path(conn, principal, project, &source)
}

pub(crate) fn require_import_files(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    request: &Value,
) -> AppResult<()> {
    let selections = request["selections"]
        .as_array()
        .ok_or_else(resource_access_error)?;
    for selection in selections {
        if let Some(id) = selection["fileId"].as_str() {
            require_file(conn, principal, project, id)?;
        }
    }
    Ok(())
}

pub(crate) fn conflict_file(
    conn: &Connection,
    project: &str,
    conflict_id: &str,
) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT source_file_id FROM novel_import_conflicts WHERE project_id = ?1 AND id = ?2",
        params![project, conflict_id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(resource_access_error)
}

/// The existing request cache belongs to registered agents. Local CLI receipts carry
/// the same atomic response contract without creating a synthetic Agent identity.
#[allow(clippy::too_many_arguments)]
pub(crate) fn write(
    db: &Db,
    principal: &Principal,
    def: &DomainOperationDef,
    project: &str,
    request_id: &str,
    input: &Value,
    guard: &dyn WriteGuard,
    authorize: impl Fn(&Connection) -> AppResult<()>,
    body: impl FnOnce(&Connection, &dyn WriteGuard) -> AppResult<Value>,
) -> AppResult<Value> {
    let payload = serde_json::json!({"projectId": project, "input": input});
    if principal.identity != Identity::LocalHuman {
        // Check again when serving a cached response as well as when mutating data.
        return idempotency::execute_authorized(
            db,
            principal,
            def.id,
            def.resource_kind,
            project,
            request_id,
            &payload,
            guard,
            &authorize,
            |_, _, _| {
                Err(AppError::Conflict(
                    "原请求已提交，请读取当前资源状态".into(),
                ))
            },
            |conn, stacked| {
                authorize(conn)?;
                let result = body(conn, stacked)?;
                stacked.record_response(conn, &result.to_string())?;
                Ok(result)
            },
        );
    }
    let fingerprint = idempotency::fingerprint(def.id, &payload);
    db.with_transaction(|conn| {
        authorize(conn)?;
        guard.check(conn)?;
        let now = chrono::Utc::now().timestamp();
        let cached: Option<(String, String)> = conn.query_row(
            "SELECT fingerprint, response_json FROM novel_source_cli_requests
             WHERE project_id = ?1 AND request_id = ?2 AND expires_at > ?3",
            params![project, request_id, now],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        if let Some((previous, response)) = cached {
            if previous != fingerprint {
                return Err(AppError::Conflict("IDEMPOTENCY_KEY_REUSED: 相同 requestId 不能提交不同内容".into()));
            }
            return Ok(serde_json::from_str(&response)?);
        }
        conn.execute("DELETE FROM novel_source_cli_requests WHERE expires_at <= ?1", [now])?;
        let result = body(conn, guard)?;
        conn.execute(
            "INSERT INTO novel_source_cli_requests (project_id,request_id,fingerprint,response_json,expires_at)
             VALUES (?1,?2,?3,?4,?5)",
            params![project, request_id, fingerprint, result.to_string(), now + 86_400],
        )?;
        guard.complete(conn)?;
        Ok(result)
    })
}
