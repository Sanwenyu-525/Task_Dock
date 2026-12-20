//! 同步事件与冲突（自 store.rs 拆分）。

use super::*;

// ── 同步事件 / 冲突 ──────────────────────────────────────────────

pub struct SyncEvent<'a> {
    pub workspace_row_id: &'a str,
    pub direction: &'a str,
    pub event_kind: &'a str,
    pub rel_path: &'a str,
    pub resource_kind: &'a str,
    pub resource_id: &'a str,
    pub revision: Option<i64>,
    pub status: &'a str,
    pub message: &'a str,
    pub content_hash: &'a str,
    pub request_id: &'a str,
}

pub fn record_sync_event(conn: &Connection, event: &SyncEvent<'_>) -> AppResult<()> {
    conn.execute(
        "INSERT INTO agent_sync_events
           (id, workspace_row_id, direction, event_kind, rel_path, resource_kind, resource_id,
            revision, status, message, content_hash, request_id, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            event.workspace_row_id,
            event.direction,
            event.event_kind,
            event.rel_path,
            event.resource_kind,
            event.resource_id,
            event.revision,
            event.status,
            truncate(event.message, 500),
            event.content_hash,
            event.request_id,
            crate::agents::now_iso(),
        ],
    )
    .map_err(AppError::from)?;
    Ok(())
}

#[derive(Clone, Debug, Serialize)]
pub struct SyncEventRecord {
    pub id: String,
    pub direction: String,
    pub event_kind: String,
    pub rel_path: String,
    pub resource_kind: String,
    pub resource_id: String,
    pub revision: Option<i64>,
    pub status: String,
    pub message: String,
    pub content_hash: String,
    pub created_at: String,
}

pub fn list_sync_events(
    db: &Db,
    workspace_row_id: &str,
    limit: u32,
) -> AppResult<Vec<SyncEventRecord>> {
    db.with_read(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, direction, event_kind, rel_path, resource_kind, resource_id,
                        revision, status, message, content_hash, created_at
                 FROM agent_sync_events WHERE workspace_row_id = ?1
                 ORDER BY created_at DESC, id DESC LIMIT ?2",
            )
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(rusqlite::params![workspace_row_id, limit as i64], |r| {
                Ok(SyncEventRecord {
                    id: r.get(0)?,
                    direction: r.get(1)?,
                    event_kind: r.get(2)?,
                    rel_path: r.get(3)?,
                    resource_kind: r.get(4)?,
                    resource_id: r.get(5)?,
                    revision: r.get(6)?,
                    status: r.get(7)?,
                    message: r.get(8)?,
                    content_hash: r.get(9)?,
                    created_at: r.get(10)?,
                })
            })
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

#[derive(Clone, Debug, Serialize)]
pub struct SyncConflict {
    pub id: String,
    pub rel_path: String,
    pub resource_kind: String,
    pub resource_id: String,
    pub db_revision: i64,
    pub file_revision: i64,
    pub db_hash: String,
    pub file_hash: String,
    pub status: String,
    pub resolution: String,
    pub detail_json: String,
    pub detected_at: String,
    pub resolved_at: Option<String>,
}

const CONFLICT_COLS: &str =
    "id, rel_path, resource_kind, resource_id, db_revision, file_revision, \
     db_hash, file_hash, status, resolution, detail_json, detected_at, resolved_at";

fn conflict_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SyncConflict> {
    Ok(SyncConflict {
        id: row.get(0)?,
        rel_path: row.get(1)?,
        resource_kind: row.get(2)?,
        resource_id: row.get(3)?,
        db_revision: row.get(4)?,
        file_revision: row.get(5)?,
        db_hash: row.get(6)?,
        file_hash: row.get(7)?,
        status: row.get(8)?,
        resolution: row.get(9)?,
        detail_json: row.get(10)?,
        detected_at: row.get(11)?,
        resolved_at: row.get(12)?,
    })
}

pub fn list_conflicts(db: &Db, workspace_row_id: &str) -> AppResult<Vec<SyncConflict>> {
    db.with_read(|conn| {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {CONFLICT_COLS} FROM agent_sync_conflicts
                 WHERE workspace_row_id = ?1 ORDER BY detected_at DESC"
            ))
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(rusqlite::params![workspace_row_id], conflict_from_row)
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

pub fn upsert_conflict(
    conn: &Connection,
    workspace_row_id: &str,
    conflict: &SyncConflict,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO agent_sync_conflicts
           (id, workspace_row_id, rel_path, resource_kind, resource_id, db_revision, file_revision,
            db_hash, file_hash, status, resolution, detail_json, detected_at, resolved_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'open','',?10,?11,NULL)
         ON CONFLICT(workspace_row_id, rel_path) DO UPDATE SET
           resource_kind = excluded.resource_kind,
           resource_id = excluded.resource_id,
           db_revision = excluded.db_revision,
           file_revision = excluded.file_revision,
           db_hash = excluded.db_hash,
           file_hash = excluded.file_hash,
           status = 'open',
           resolution = '',
           detail_json = excluded.detail_json,
           detected_at = excluded.detected_at,
           resolved_at = NULL",
        rusqlite::params![
            conflict.id,
            workspace_row_id,
            conflict.rel_path,
            conflict.resource_kind,
            conflict.resource_id,
            conflict.db_revision,
            conflict.file_revision,
            conflict.db_hash,
            conflict.file_hash,
            conflict.detail_json,
            conflict.detected_at,
        ],
    )
    .map_err(AppError::from)?;
    Ok(())
}

pub fn get_conflict(db: &Db, id: &str) -> AppResult<SyncConflict> {
    db.with_read(|conn| {
        conn.query_row(
            &format!("SELECT {CONFLICT_COLS} FROM agent_sync_conflicts WHERE id = ?1"),
            rusqlite::params![id],
            conflict_from_row,
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::NotFound(format!("冲突不存在: {id}")))
    })
}

