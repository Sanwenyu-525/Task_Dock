use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::{params, OptionalExtension};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::super::guarded_read::{read_opened, GuardedFile};
use super::super::classify::MaterialCandidate;
use super::{Counters, ExistingFile, PendingRow, RootConfig, ScanCancellation};
pub(super) fn load_root(db: &Db, project_id: &str, root_id: &str) -> AppResult<RootConfig> {
    db.with_read(|conn| {
        let row = conn
            .query_row(
                "SELECT folder_path, recursive, max_depth, include_hidden,
                        include_extensions_json, exclude_patterns_json, enabled
                 FROM novel_source_root_settings
                 WHERE id = ?1 AND project_id = ?2",
                params![root_id, project_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("来源目录不存在".into()))?;
        Ok(RootConfig {
            id: root_id.to_string(),
            project_id: project_id.to_string(),
            folder_path: row.0,
            recursive: row.1 != 0,
            max_depth: row.2.clamp(1, 32),
            include_hidden: row.3 != 0,
            include_extensions: serde_json::from_str(&row.4).unwrap_or_default(),
            exclude_patterns: serde_json::from_str(&row.5).unwrap_or_default(),
            enabled: row.6 != 0,
        })
    })
}

pub(super) fn load_existing(db: &Db, root_id: &str) -> AppResult<HashMap<String, ExistingFile>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, relative_path, size_bytes, modified_ms, content_hash, parse_status,
                    file_identity, candidate_kind, candidate_reason
             FROM novel_source_files WHERE root_id = ?1",
        )?;
        let rows = stmt.query_map(params![root_id], |row| {
            Ok(ExistingFile {
                id: row.get(0)?,
                relative_path: row.get(1)?,
                size_bytes: row.get(2)?,
                modified_ms: row.get(3)?,
                content_hash: row.get(4)?,
                parse_status: row.get(5)?,
                file_identity: row.get(6)?,
                candidate_kind: row.get(7)?,
                candidate_reason: row.get(8)?,
            })
        })?;
        let mut out = HashMap::new();
        for row in rows {
            let row = row?;
            out.insert(row.relative_path.to_lowercase(), row);
        }
        Ok(out)
    })
}

pub(super) fn flush_rows(
    db: &Db,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
    rows: &mut Vec<PendingRow>,
    counters: &Counters,
    cancellation: &ScanCancellation<'_>,
) -> AppResult<()> {
    let now = now_iso();
    db.with_transaction(|conn| {
        cancellation.check_in_conn(conn)?;
        for row in rows.drain(..) {
            let PendingRow {
                file,
                previous,
                parse_status,
                content_hash,
                error_code: error,
                candidate_kind,
                candidate_reason,
            } = row;
            let signature = format!(
                "{}:{}",
                file.size_bytes,
                file.modified_ms.map(|v| v.to_string()).unwrap_or_default()
            );
            match previous {
                Some(previous) => {
                    let changed_hash = previous.content_hash.as_deref() != content_hash.as_deref();
                    conn.execute(
                        "UPDATE novel_source_files
                         SET relative_path = ?2, absolute_path = ?3, file_name = ?4, ext = ?5,
                             size_bytes = ?6, modified_ms = ?7, content_hash = ?8,
                             quick_signature = ?9, parse_status = ?10, last_scan_id = ?11,
                             last_seen_at = ?12, updated_at = ?12, error_code = ?13,
                             section_count = CASE WHEN ?14 THEN 0 ELSE section_count END,
                             file_identity = ?15, candidate_kind = ?16, candidate_reason = ?17
                         WHERE id = ?1",
                        params![
                            previous.id,
                            file.relative_path,
                            file.absolute_path.to_string_lossy(),
                            file.file_name,
                            file.ext,
                            file.size_bytes as i64,
                            file.modified_ms,
                            content_hash,
                            signature,
                            parse_status,
                            scan_id,
                            now,
                            error,
                            if changed_hash { 1 } else { 0 },
                            file.file_identity,
                            candidate_kind,
                            candidate_reason
                        ],
                    )?;
                    if changed_hash {
                        conn.execute(
                            "DELETE FROM novel_source_file_sections WHERE file_id = ?1",
                            params![previous.id],
                        )?;
                    }
                }
                None => {
                    let id = uuid::Uuid::new_v4().to_string();
                    conn.execute(
                        "INSERT INTO novel_source_files
                         (id, project_id, root_id, relative_path, absolute_path, file_name, ext,
                          size_bytes, modified_ms, content_hash, quick_signature, parse_status,
                          section_count, imported_chapter_count, last_scan_id, last_seen_at,
                          first_seen_at, updated_at, error_code, file_identity,
                          candidate_kind, candidate_reason)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                                 0, 0, ?13, ?14, ?14, ?14, ?15, ?16, ?17, ?18)",
                        params![
                            id,
                            project_id,
                            root_id,
                            file.relative_path,
                            file.absolute_path.to_string_lossy(),
                            file.file_name,
                            file.ext,
                            file.size_bytes as i64,
                            file.modified_ms,
                            content_hash,
                            signature,
                            parse_status,
                            scan_id,
                            now,
                            error,
                            file.file_identity,
                            candidate_kind,
                            candidate_reason
                        ],
                    )?;
                }
            }
        }
        conn.execute(
            "UPDATE novel_source_scan_runs
             SET files_seen = ?2, files_skipped = ?3, files_failed = ?4,
                 files_new = ?5, files_changed = ?6, files_unchanged = ?7,
                 files_duplicate = ?8, bytes_read = ?9, budget_exceeded = ?10
             WHERE id = ?1",
            params![
                scan_id,
                counters.files_seen,
                counters.files_skipped,
                counters.files_failed,
                counters.files_new,
                counters.files_changed,
                counters.files_unchanged,
                counters.files_duplicate,
                counters.bytes_read,
                if counters.budget_exceeded { 1 } else { 0 }
            ],
        )?;
        Ok(())
    })
}

pub(super) fn read_and_hash(
    opened: GuardedFile,
    cancel: &AtomicBool,
    bytes_read: &mut i64,
) -> AppResult<(String, String, MaterialCandidate)> {
    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::Validation("scan_cancelled".into()));
    }
    // Failed decoding/hash checks still consume the scan's read budget.
    *bytes_read += opened
        .size
        .min(super::super::types::MAX_SOURCE_FILE_BYTES + 1) as i64;
    let content = read_opened(opened, None)?;
    let candidate = super::super::classify::classify_text(&content.text);
    Ok((content.hash, content.encoding, candidate))
}

pub(super) fn rebind_moved_provenance(
    conn: &rusqlite::Connection,
    project_id: &str,
    root_id: &str,
    old_file_id: &str,
    new_relative_path: &str,
    content_hash: &str,
    now: &str,
) -> AppResult<bool> {
    let new_file: Option<(String, String)> = conn
        .query_row(
            "SELECT id, file_name FROM novel_source_files
             WHERE project_id = ?1 AND root_id = ?2 AND relative_path = ?3
               AND content_hash = ?4 AND parse_status <> 'missing'",
            params![project_id, root_id, new_relative_path, content_hash],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((new_file_id, new_file_name)) = new_file else {
        return Ok(false);
    };
    // 同哈希存在多个新路径时不猜测归属；由 source_moved 冲突留给人工重绑。
    let same_hash_files: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_source_files
         WHERE project_id = ?1 AND content_hash = ?2 AND parse_status <> 'missing'",
        params![project_id, content_hash],
        |row| row.get(0),
    )?;
    if same_hash_files != 1 {
        return Ok(false);
    }
    let updated = conn.execute(
        "UPDATE novel_chapter_source_provenance
         SET relative_path = ?2, source_file_id = ?3, source_file_name = ?4, updated_at = ?5
         WHERE project_id = ?1 AND source_file_id = ?6",
        params![
            project_id,
            new_relative_path,
            new_file_id,
            new_file_name,
            now,
            old_file_id
        ],
    )?;
    if updated == 0 {
        return Ok(false);
    }
    conn.execute(
        "UPDATE novel_source_files
         SET imported_chapter_count = (
             SELECT COUNT(*) FROM novel_chapter_source_provenance
             WHERE project_id = ?1 AND source_file_id = novel_source_files.id
         )
         WHERE id IN (?2, ?3) AND project_id = ?1",
        params![project_id, new_file_id, old_file_id],
    )?;
    Ok(true)
}

pub(super) fn create_source_conflict(
    conn: &rusqlite::Connection,
    project_id: &str,
    file_id: &str,
    kind: &str,
    source_hash: Option<&str>,
    local_hash: Option<&str>,
    base_hash: Option<&str>,
    detail: &str,
    operation_id: &str,
) -> AppResult<()> {
    // 同一文件可关联多个章节。已有旧节提醒不能屏蔽后来关联的其他章节。
    let provenance: Vec<String> = conn
        .prepare(
            "SELECT id FROM novel_chapter_source_provenance
             WHERE project_id = ?1 AND source_file_id = ?2 AND sync_enabled = 1",
        )?
        .query_map(params![project_id, file_id], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?;
    for provenance_id in provenance {
        conn.execute(
            "INSERT INTO novel_import_conflicts
             (id, project_id, provenance_id, chapter_id, source_file_id, source_hash,
              local_hash, base_source_hash, base_local_hash, kind, status, resolution,
              detail, operation_id, detected_at, resolved_at)
             SELECT ?1, ?2, ?3, p.chapter_id, ?4, ?5, ?6, ?7, NULL, ?8, 'open', NULL,
                    ?9, ?10, ?11, NULL
             FROM novel_chapter_source_provenance p
             WHERE p.id=?3 AND p.project_id=?2 AND p.source_file_id=?4 AND p.sync_enabled=1
               AND NOT EXISTS (
                   SELECT 1 FROM novel_import_conflicts c
                   WHERE c.project_id=?2 AND c.provenance_id=?3 AND c.chapter_id=p.chapter_id
                     AND c.source_file_id=?4 AND c.kind=?8 AND c.status='open' AND c.detail=?9
                     AND c.source_hash IS ?5 AND c.local_hash IS ?6
                     AND c.base_source_hash IS ?7 AND c.base_local_hash IS NULL
               )",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                provenance_id,
                file_id,
                source_hash,
                local_hash,
                base_hash,
                kind,
                detail,
                operation_id,
                now_iso()
            ],
        )?;
    }
    Ok(())
}

pub(super) fn mark_root_status(
    db: &Db,
    root_id: &str,
    status: &str,
    cancellation: &ScanCancellation<'_>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        cancellation.check_in_conn(conn)?;
        conn.execute(
            "UPDATE novel_source_root_settings SET status = ?2, updated_at = ?3 WHERE id = ?1",
            params![root_id, status, now_iso()],
        )?;
        Ok(())
    })
}
