use crate::collab::actor::Actor;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Serialize};
use sha2::{Digest, Sha256};

pub fn request_digest(value: &impl Serialize) -> AppResult<String> {
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(value)?)))
}
pub fn operation_replay<T: DeserializeOwned>(
    conn: &Connection,
    actor: &Actor,
    root: &str,
    operation_id: &str,
    action: &str,
    digest: &str,
) -> AppResult<Option<T>> {
    if operation_id.trim().is_empty() || operation_id.len() > 128 {
        return Err(AppError::Validation("操作标识不能为空或过长".into()));
    }
    let old: Option<(String, String, String)> = conn
        .query_row(
            "SELECT action,request_digest,result_json FROM development_lifecycle_operations
         WHERE workspace_project_id=?1 AND actor_id=?2 AND operation_id=?3",
            params![root, actor.id, operation_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    match old {
        Some((old_action, old_digest, result)) if old_action == action && old_digest == digest => {
            Ok(Some(serde_json::from_str(&result)?))
        }
        Some(_) => Err(AppError::Conflict(
            "操作标识已用于不同请求，请使用新的操作标识".into(),
        )),
        None => Ok(None),
    }
}
pub fn record_operation<T: Serialize>(
    conn: &Connection,
    actor: &Actor,
    root: &str,
    operation_id: &str,
    action: &str,
    digest: &str,
    result: &T,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO development_lifecycle_operations
        (workspace_project_id,actor_id,operation_id,action,request_digest,result_json,created_at)
        VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![
            root,
            actor.id,
            operation_id,
            action,
            digest,
            serde_json::to_string(result)?,
            crate::agents::now_iso()
        ],
    )?;
    Ok(())
}
