//! 冲突列表与解决：keep_local / use_source / unlink（merge 留到 Phase 3 人工合并）。
//!
//! 解决动作同样先校验当前哈希：冲突产生后源或章节再次变化时拒绝执行，
//! 要求用户重新预览/扫描，避免把旧冲突决策套到新内容上。

use rusqlite::{params, Connection, OptionalExtension};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::files::{read_file_content, section_content};
use super::gate::{ensure_project_readable, ensure_project_writable};
use super::read::conflict_from_row;
use super::splitter::parse_source;
use super::types::{
    NovelImportConflict, NovelImportConflictList, NovelImportConflictResolveResult,
};

const MAX_CONFLICT_ROWS: i64 = 200;

#[derive(Debug, Clone)]
struct ConflictSnapshot {
    id: String,
    chapter_id: Option<String>,
    provenance_id: Option<String>,
    source_file_id: Option<String>,
    source_hash: Option<String>,
    local_hash: Option<String>,
    status: String,
    kind: String,
    relative_path: Option<String>,
    section_key: Option<String>,
}

pub fn list_conflicts_impl(
    db: &Db,
    project_id: &str,
    status: Option<&str>,
    limit: Option<u32>,
) -> AppResult<NovelImportConflictList> {
    if let Some(status) = status {
        if !matches!(status, "open" | "resolved" | "dismissed") {
            return Err(AppError::Validation("冲突状态筛选值非法".into()));
        }
    }
    let limit = limit.unwrap_or(100).clamp(1, MAX_CONFLICT_ROWS as u32) as i64;
    db.with_read(|conn| {
        ensure_project_readable(conn, project_id)?;
        let where_sql = "WHERE c.project_id = ?1 AND (?2 IS NULL OR c.status = ?2)";
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM novel_import_conflicts c {where_sql}"),
            params![project_id, status],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "SELECT c.id, c.project_id, c.chapter_id, ch.title, c.provenance_id,
                    p.relative_path, p.section_key, c.kind, c.status, c.resolution,
                    c.source_hash, c.local_hash, c.base_source_hash, c.base_local_hash,
                    c.detail, c.detected_at, c.resolved_at
             FROM novel_import_conflicts c
             LEFT JOIN novel_chapters ch ON ch.id = c.chapter_id
             LEFT JOIN novel_chapter_source_provenance p ON p.id = c.provenance_id
             {where_sql}
             ORDER BY c.detected_at DESC LIMIT ?3"
        ))?;
        let rows = stmt.query_map(params![project_id, status, limit], conflict_from_row)?;
        let items = rows.collect::<Result<Vec<_>, _>>()?;
        Ok(NovelImportConflictList { items, total })
    })
}

pub fn resolve_conflict_impl(
    db: &Db,
    project_id: &str,
    conflict_id: &str,
    resolution: &str,
) -> AppResult<NovelImportConflictResolveResult> {
    db.with_transaction(|conn| resolve_conflict_in_conn(conn, project_id, conflict_id, resolution))
}

pub(crate) fn resolve_conflict_in_conn(
    conn: &Connection,
    project_id: &str,
    conflict_id: &str,
    resolution: &str,
) -> AppResult<NovelImportConflictResolveResult> {
    if !matches!(resolution, "keep_local" | "use_source" | "unlink" | "merge") {
        return Err(AppError::Validation("冲突解决方式取值非法".into()));
    }
    if resolution == "merge" {
        return Err(AppError::Validation(
            "merge_unsupported: Phase 1 不提供自动合并，请手工合并后选择保留本地/采用来源".into(),
        ));
    }

    ensure_project_writable(conn, project_id)?;
    let current = load_conflict(conn, project_id, conflict_id)?;
    if current.status != "open" {
        return Err(AppError::Conflict("该冲突已处理，不能重复解决".into()));
    }
    let sync_allowed = current.chapter_id.as_deref().map_or(Ok(true), |chapter_id| {
        super::import::source_sync_allowed(conn, project_id, chapter_id)
    })?;
    if !sync_allowed && resolution != "keep_local" {
        return Err(AppError::Conflict("章节已参与合章，此冲突只能保留现稿".into()));
    }

    let chapter_hash: Option<String> = if let Some(chapter_id) = current.chapter_id.as_deref() {
        conn.query_row(
            "SELECT content_sha256 FROM novel_chapters WHERE id = ?1 AND project_id = ?2",
            params![chapter_id, project_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten()
    } else {
        None
    };

    let action;
    match resolution {
        "keep_local" => {
            if let (true, Some(provenance_id), Some(chapter_hash)) =
                (sync_allowed, current.provenance_id.as_deref(), chapter_hash.as_deref())
            {
                conn.execute(
                    "UPDATE novel_chapter_source_provenance
                         SET last_imported_source_hash = COALESCE(?2, last_imported_source_hash),
                             last_synced_chapter_hash = ?3, updated_at = ?4
                         WHERE id = ?1",
                    params![provenance_id, current.source_hash, chapter_hash, now_iso()],
                )?;
            }
            action = "keep_local".to_string();
        }
        "use_source" => {
            let chapter_id = current
                .chapter_id
                .as_deref()
                .ok_or_else(|| AppError::Conflict("章节已被删除，无法采用来源".into()))?;
            if let Some(local) = current.local_hash.as_deref() {
                if chapter_hash.as_deref() != Some(local) {
                    return Err(AppError::Conflict(
                        "import_conflict_stale: 章节在冲突后再次变化，请重新预览".into(),
                    ));
                }
            }
            let prepared = prepare_source_content(conn, project_id, &current)?;
            let content = section_content(
                &prepared.text,
                prepared.start_scalar,
                prepared.end_scalar,
                prepared.content_hash.as_str(),
            )?;
            let previous_at =
                crate::commands::project_workspace::novel_chapter_updated_at(conn, chapter_id)?;
            let (_, saved_at) =
                crate::commands::project_workspace::novel_chapter_save_content_in_conn(
                    conn, chapter_id, content,
                )?;
            crate::agent_access::domains::revision::note_ui_write(
                conn,
                "novel.chapter",
                chapter_id,
                &previous_at,
                &saved_at,
            )?;
            if let Some(provenance_id) = current.provenance_id.as_deref() {
                conn.execute(
                    "UPDATE novel_chapter_source_provenance
                         SET last_imported_source_hash = ?2, last_synced_chapter_hash = ?3,
                             imported_at = ?4, updated_at = ?4
                         WHERE id = ?1",
                    params![
                        provenance_id,
                        current.source_hash,
                        prepared.content_hash,
                        now_iso()
                    ],
                )?;
            }
            action = "use_source".to_string();
        }
        "unlink" => {
            if let Some(provenance_id) = current.provenance_id.as_deref() {
                // Unlink ends the association while preserving its resolution history.
                conn.execute(
                    "UPDATE novel_import_conflicts SET provenance_id = NULL,
                         status = CASE WHEN status = 'open' THEN 'dismissed' ELSE status END,
                         resolution = CASE WHEN status = 'open' THEN 'unlink' ELSE resolution END,
                         resolved_at = CASE WHEN status = 'open' THEN ?3 ELSE resolved_at END
                     WHERE project_id = ?1 AND provenance_id = ?2",
                    params![project_id, provenance_id, now_iso()],
                )?;
                conn.execute(
                    "DELETE FROM novel_chapter_source_provenance WHERE id = ?1 AND project_id = ?2",
                    params![provenance_id, project_id],
                )?;
            }
            action = "unlink".to_string();
        }
        _ => unreachable!(),
    }

    conn.execute(
        "UPDATE novel_import_conflicts
             SET status = 'resolved', resolution = ?2, resolved_at = ?3
             WHERE id = ?1",
        params![conflict_id, resolution, now_iso()],
    )?;
    let resolved = read_conflict(conn, project_id, conflict_id)?;
    Ok(NovelImportConflictResolveResult {
        conflict: resolved,
        chapter_id: current.chapter_id.clone(),
        action,
    })
}

struct PreparedSource {
    text: String,
    start_scalar: usize,
    end_scalar: usize,
    content_hash: String,
}

fn prepare_source_content(
    conn: &Connection,
    project_id: &str,
    conflict: &ConflictSnapshot,
) -> AppResult<PreparedSource> {
    let (absolute_path, section_key, expected_hash) = {
        let file_id = conflict.source_file_id.as_deref().ok_or_else(|| {
            AppError::Conflict("source_file_missing: 冲突没有关联来源文件".into())
        })?;
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT absolute_path, content_hash FROM novel_source_files
                 WHERE id = ?1 AND project_id = ?2",
                params![file_id, project_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((path, file_hash)) = row else {
            return Err(AppError::Conflict(
                "source_file_missing: 来源文件记录已不存在，请重新扫描".into(),
            ));
        };
        (
            path,
            conflict.section_key.clone().unwrap_or_default(),
            file_hash,
        )
    };
    let content = read_file_content(&absolute_path, expected_hash.as_deref()).map_err(|_| {
        AppError::Conflict("import_conflict_stale: 来源文件已变化，请重新扫描/预览".into())
    })?;
    let (start_scalar, end_scalar, content_hash) = if super::chapter_files::is_key(&section_key) {
        (0, content.text.chars().count(), content.hash)
    } else {
        let section = parse_source(&content.text)?
            .sections
            .into_iter()
            .find(|section| section.key == section_key)
            .ok_or_else(|| {
                AppError::Conflict("import_conflict_stale: 来源分节已不存在，请重新预览".into())
            })?;
        (
            section.start_scalar,
            section.end_scalar,
            section.content_hash,
        )
    };
    if conflict
        .source_hash
        .as_ref()
        .is_some_and(|hash| hash != &content_hash)
    {
        return Err(AppError::Conflict(
            "import_conflict_stale: 来源分节内容已变化，请重新预览".into(),
        ));
    }
    Ok(PreparedSource {
        text: content.text,
        start_scalar,
        end_scalar,
        content_hash,
    })
}

fn load_conflict(
    conn: &rusqlite::Connection,
    project_id: &str,
    conflict_id: &str,
) -> AppResult<ConflictSnapshot> {
    let row = conn
        .query_row(
            "SELECT id, chapter_id, provenance_id, source_file_id, source_hash, local_hash,
                    status, kind, (SELECT relative_path FROM novel_chapter_source_provenance p
                                  WHERE p.id = c.provenance_id),
                    (SELECT section_key FROM novel_chapter_source_provenance p
                     WHERE p.id = c.provenance_id)
             FROM novel_import_conflicts c
             WHERE c.id = ?1 AND c.project_id = ?2",
            params![conflict_id, project_id],
            |row| {
                Ok(ConflictSnapshot {
                    id: row.get(0)?,
                    chapter_id: row.get(1)?,
                    provenance_id: row.get(2)?,
                    source_file_id: row.get(3)?,
                    source_hash: row.get(4)?,
                    local_hash: row.get(5)?,
                    status: row.get(6)?,
                    kind: row.get(7)?,
                    relative_path: row.get(8)?,
                    section_key: row.get(9)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("冲突不存在或已被删除".into()))?;
    Ok(row)
}

fn read_conflict(
    conn: &rusqlite::Connection,
    project_id: &str,
    conflict_id: &str,
) -> AppResult<NovelImportConflict> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.project_id, c.chapter_id, ch.title, c.provenance_id,
                p.relative_path, p.section_key, c.kind, c.status, c.resolution,
                c.source_hash, c.local_hash, c.base_source_hash, c.base_local_hash,
                c.detail, c.detected_at, c.resolved_at
         FROM novel_import_conflicts c
         LEFT JOIN novel_chapters ch ON ch.id = c.chapter_id
         LEFT JOIN novel_chapter_source_provenance p ON p.id = c.provenance_id
         WHERE c.id = ?1 AND c.project_id = ?2",
    )?;
    let mut rows = stmt.query(params![conflict_id, project_id])?;
    let Some(row) = rows.next()? else {
        return Err(AppError::NotFound("冲突不存在或已被删除".into()));
    };
    conflict_from_row(row).map_err(AppError::from)
}
