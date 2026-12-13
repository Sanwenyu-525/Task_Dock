//! Proposal-owned uploads and retryable cleanup. Legacy specimens have no staging
//! row and are never TTL-managed. Linked assets become live in the version transaction.
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::{fs, sync::Mutex};

use super::proposal;
use super::{
    is_managed_id, is_redirected, metadata, row_metadata, unavailable, AppError, AppResult,
    DesignMetadata, DesignStore, META, SCHEMA_VERSION,
};

const LEASE_SECONDS: i64 = 24 * 60 * 60;
const CLEANUP_BATCH: i64 = 32;
const RETRY_SECONDS: i64 = 600;
const MAX_PENDING_PER_SESSION: i64 = 24;
const CLEANED_RECEIPT_SECONDS: i64 = 7 * 24 * 60 * 60;

pub(super) const SCHEMA_V3: &str = "
CREATE TABLE design_preview_staging (
    upload_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES design_sessions(id),
    specimen_id TEXT UNIQUE REFERENCES specimens(id) ON DELETE SET NULL,
    digest TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('staged','live','cleanup_pending','cleaned')),
    expires_at INTEGER NOT NULL,
    retry_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX design_preview_expiration ON design_preview_staging(state, expires_at, retry_at);
CREATE INDEX design_preview_session ON design_preview_staging(session_id, state);
CREATE INDEX design_previews_specimen ON design_previews(specimen_id);
CREATE TABLE design_version_receipts (
    session_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    version_id TEXT NOT NULL,
    PRIMARY KEY(session_id, request_id),
    FOREIGN KEY(session_id, version_id) REFERENCES design_scheme_versions(session_id,id)
);";

#[derive(Clone, Copy)]
pub(super) struct Stage<'a> {
    pub session_id: &'a str,
    pub upload_id: &'a str,
}

pub(super) fn digest(parts: &[&[u8]]) -> String {
    let mut h = Sha256::new();
    for part in parts {
        h.update((part.len() as u64).to_be_bytes());
        h.update(part);
    }
    format!("{:x}", h.finalize())
}

pub(super) fn version(conn: &Connection) -> AppResult<i64> {
    Ok(conn.pragma_query_value(None, "user_version", |row| row.get(0))?)
}

// Check only uncommitted uploads, after scope/session checks and inside the
// writer transaction. A stale receipt must not renew or publish a missing image.
fn verify_staged_image(store: &DesignStore, conn: &Connection, id: &str) -> AppResult<()> {
    let invalid = || AppError::NotFound("预览暂存图片已丢失或损坏，请重新上传".into());
    let (title, requirement, file_name, mime, size, hash): (
        String,
        String,
        String,
        String,
        i64,
        String,
    ) = conn
        .query_row(
            "SELECT s.title,s.requirement,s.file_name,s.mime,s.byte_count,u.digest
             FROM specimens s JOIN design_preview_staging u ON u.specimen_id=s.id
             WHERE s.id=?1 AND u.state='staged'",
            [id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(invalid)?;
    let bytes = store
        .read_managed_bytes(id, &mime, size)
        .map_err(|err| match err {
            AppError::NotFound(_) | AppError::Unavailable(_) => invalid(),
            other => other,
        })?;
    if digest(&[
        title.as_bytes(),
        requirement.as_bytes(),
        file_name.as_bytes(),
        &bytes,
    ]) != hash
    {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn replay_stage(
    store: &DesignStore,
    conn: &Connection,
    scope: &str,
    stage: Stage<'_>,
    hash: &str,
    now: i64,
) -> AppResult<Option<DesignMetadata>> {
    proposal::require_upload_session(conn, scope, stage.session_id)?;
    let prior: Option<(String, Option<String>, String, String)> = conn.query_row(
        "SELECT session_id,specimen_id,digest,state FROM design_preview_staging WHERE upload_id=?1",
        [stage.upload_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).optional()?;
    if let Some((session, specimen, previous_hash, state)) = prior {
        if session != stage.session_id || previous_hash != hash {
            return Err(AppError::Conflict(
                "预览上传标识与会话或图片内容不一致".into(),
            ));
        }
        if !matches!(state.as_str(), "staged" | "live") {
            return Err(AppError::Conflict("预览暂存已回收，请重新上传".into()));
        }
        let id = specimen.ok_or_else(unavailable)?;
        let row = conn
            .query_row(
                &format!("SELECT {META} FROM specimens WHERE id=?1 AND scope=?2"),
                params![id, scope],
                row_metadata,
            )
            .optional()?
            .ok_or_else(unavailable)?;
        if state == "staged" {
            verify_staged_image(store, conn, &id)?;
            conn.execute(
                "UPDATE design_preview_staging SET expires_at=?1 WHERE upload_id=?2",
                params![now.saturating_add(LEASE_SECONDS), stage.upload_id],
            )?;
        }
        return Ok(Some(row));
    }
    let active: i64 = conn.query_row(
        "SELECT count(*) FROM design_preview_staging WHERE session_id=?1 AND state='staged'",
        [stage.session_id],
        |r| r.get(0),
    )?;
    if active >= MAX_PENDING_PER_SESSION {
        return Err(AppError::Overloaded(
            "此会话待提交的图片过多，请先保存现有图片或等暂存回收".into(),
        ));
    }
    Ok(None)
}

pub(super) fn record_stage(
    conn: &Connection,
    stage: Stage<'_>,
    specimen: &str,
    hash: &str,
    now: i64,
) -> AppResult<()> {
    conn.execute("INSERT INTO design_preview_staging(upload_id,session_id,specimen_id,digest,state,expires_at)
        VALUES (?1,?2,?3,?4,'staged',?5)",params![stage.upload_id,stage.session_id,specimen,hash,now.saturating_add(LEASE_SECONDS)])?;
    Ok(())
}

pub(super) fn claim_for_version(
    store: &DesignStore,
    conn: &Connection,
    scope: &str,
    session: &str,
    specimen: &str,
    has_receipt: bool,
) -> AppResult<()> {
    let ownership: Option<(Option<String>, Option<String>, Option<i64>)> = conn
        .query_row(
            "SELECT u.session_id,u.state,u.expires_at FROM specimens s
         LEFT JOIN design_preview_staging u ON u.specimen_id=s.id WHERE s.id=?1 AND s.scope=?2",
            params![specimen, scope],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let missing = || AppError::NotFound("未找到此范围内的可用预览图".into());
    let Some((owner, state, expires)) = ownership else {
        return Err(missing());
    };
    match state.as_deref() {
        None | Some("live") => Ok(()),
        Some("staged") if owner.as_deref() == Some(session) => {
            if !has_receipt {
                return Err(AppError::Validation(
                    "暂存预览须与可重试的版本提交同时保存".into(),
                ));
            }
            if !expires.is_some_and(|e| e > chrono::Utc::now().timestamp()) {
                return Err(AppError::Conflict("预览暂存已过期，请重试上传".into()));
            }
            verify_staged_image(store, conn, specimen)?;
            let changed = conn.execute("UPDATE design_preview_staging SET state='live' WHERE specimen_id=?1 AND state='staged'",
                [specimen])?;
            if changed == 1 {
                Ok(())
            } else {
                Err(unavailable())
            }
        }
        Some("cleanup_pending") if owner.as_deref() == Some(session) => {
            Err(AppError::Conflict("预览暂存已回收，请重新上传".into()))
        }
        _ => Err(missing()),
    }
}

pub(super) type CleanupClock = Mutex<Option<std::time::Instant>>;

pub(crate) fn spawn_maintenance(store: std::sync::Arc<DesignStore>) {
    tauri::async_runtime::spawn(async move {
        while !crate::agents::shutdown_signal::is_set() {
            let store = store.clone();
            let _ =
                tauri::async_runtime::spawn_blocking(move || store.maintain_existing_previews())
                    .await;
            tokio::select! {
                () = crate::agents::shutdown_signal::wait() => break,
                () = tokio::time::sleep(std::time::Duration::from_secs(15 * 60)) => {}
            }
        }
    });
}

impl DesignStore {
    pub(crate) fn maintain_existing_previews(&self) {
        let Ok(mut gate) = self.cleanup_clock.try_lock() else {
            return;
        };
        if gate.is_some_and(|last| last.elapsed() < std::time::Duration::from_secs(60)) {
            return;
        }
        *gate = Some(std::time::Instant::now());
        if let Err(err) = self.clean_expired_previews(chrono::Utc::now().timestamp()) {
            tracing::warn!(kind = %err.category().as_str(), "Design preview cleanup deferred");
        }
    }

    pub(super) fn clean_expired_previews(&self, now: i64) -> AppResult<()> {
        // A maintenance-only call does not create a sidecar or upgrade a V1/V2 sidecar.
        let Some(existing) = self.open(false)? else {
            return Ok(());
        };
        if version(&existing)? != SCHEMA_VERSION {
            return Ok(());
        }
        drop(existing);

        let mut conn = self.open(true)?.ok_or_else(unavailable)?;
        let claim = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        claim.execute("DELETE FROM design_preview_staging WHERE upload_id IN (
             SELECT upload_id FROM design_preview_staging WHERE state='cleaned' AND retry_at<=?1 LIMIT ?2)",
            params![now,CLEANUP_BATCH])?;
        claim.execute("UPDATE design_preview_staging SET state='cleanup_pending', retry_at=?1 WHERE upload_id IN (
            SELECT u.upload_id FROM design_preview_staging u
            WHERE u.state='staged' AND u.expires_at<=?1 AND u.specimen_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM design_previews p WHERE p.specimen_id=u.specimen_id)
            ORDER BY u.expires_at,u.upload_id LIMIT ?2)", params![now,CLEANUP_BATCH])?;
        let pending: Vec<(String, String, String)> = {
            let mut rows = claim.prepare("SELECT u.upload_id,s.id,s.mime FROM design_preview_staging u
                JOIN specimens s ON s.id=u.specimen_id WHERE u.state='cleanup_pending' AND u.retry_at<=?1
                AND NOT EXISTS (SELECT 1 FROM design_previews p WHERE p.specimen_id=s.id)
                ORDER BY u.retry_at,u.upload_id LIMIT ?2")?;
            let pending = rows
                .query_map(params![now, CLEANUP_BATCH], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            pending
        };
        claim.commit()?;

        // Transaction is released before filesystem work. A pending row is no longer
        // attachable, so another writer/cleaner cannot revive it or claim it for a version.
        for (upload, id, mime) in pending {
            if let Err(err) = self.unlink_owned_preview(&id, &mime) {
                conn.execute("UPDATE design_preview_staging SET retry_at=?1 WHERE upload_id=?2 AND state='cleanup_pending'",
                    params![now.saturating_add(RETRY_SECONDS),upload])?;
                tracing::warn!(kind = %err.category().as_str(), "Managed design image unlink will be retried");
                continue;
            }
            let finalize = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let marked = finalize.execute("UPDATE design_preview_staging SET state='cleaned',retry_at=?1 WHERE upload_id=?2
                AND state='cleanup_pending' AND specimen_id=?3 AND NOT EXISTS (SELECT 1 FROM design_previews WHERE specimen_id=?3)",
                params![now.saturating_add(CLEANED_RECEIPT_SECONDS),upload,id])?;
            if marked == 1 {
                finalize.execute("DELETE FROM specimens WHERE id=?1", [&id])?;
            }
            finalize.commit()?;
        }
        Ok(())
    }

    fn unlink_owned_preview(&self, id: &str, mime: &str) -> AppResult<()> {
        if !is_managed_id(id) {
            return Err(unavailable());
        }
        let ext = super::mime_extension(mime)?;
        // Recheck ownership boundary immediately before removing, even after a crash-retry.
        let root = metadata(&self.directory)?.ok_or_else(unavailable)?;
        if !root.is_dir() || is_redirected(&root) {
            return Err(unavailable());
        }
        let path = self.directory.join(format!("{id}.{ext}"));
        if let Some(meta) = metadata(&path)? {
            if !meta.is_file() || is_redirected(&meta) {
                return Err(unavailable());
            }
        }
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}
