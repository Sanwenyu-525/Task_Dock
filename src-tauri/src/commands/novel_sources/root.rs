//! 来源根登记：列表 / 保存 / 删除。解除绑定只删本表（文件缓存级联），不删章节。

use rusqlite::{params, Connection, OptionalExtension};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::gate::{ensure_project_readable, ensure_project_writable, normalize_root_draft};
use super::read::root_from_row;
use super::types::{NovelSourceRoot, NovelSourceRootDraft, NovelSourceRootList};

const ROOT_SELECT: &str = "
SELECT r.id, r.project_id, r.folder_path, r.source_kind, r.role, r.enabled, r.recursive,
       r.max_depth, r.include_hidden, r.include_extensions_json, r.exclude_patterns_json,
       r.status, r.last_scan_at, r.last_scan_id,
       (SELECT COUNT(*) FROM novel_source_files f WHERE f.root_id = r.id),
       (SELECT COUNT(*) FROM novel_source_files f
         WHERE f.root_id = r.id AND f.parse_status IN ('pending','parsed')),
       r.created_at, r.updated_at
FROM novel_source_root_settings r
";

pub fn list_roots_impl(db: &Db, project_id: &str) -> AppResult<NovelSourceRootList> {
    db.with_read(|conn| {
        ensure_project_readable(conn, project_id)?;
        let mut stmt = conn.prepare(&format!(
            "{ROOT_SELECT} WHERE r.project_id = ?1 ORDER BY r.created_at ASC"
        ))?;
        let rows = stmt.query_map(params![project_id], root_from_row)?;
        let items = rows.collect::<Result<Vec<_>, _>>()?;
        Ok(NovelSourceRootList {
            total: items.len(),
            items,
        })
    })
}

pub fn save_root_impl(
    db: &Db,
    project_id: &str,
    draft: NovelSourceRootDraft,
) -> AppResult<NovelSourceRoot> {
    db.with_transaction(|conn| save_root_in_conn(conn, project_id, &draft))
}

/// 自动扫描激活时把工作空间绑定目录登记为默认来源；已登记时保持原配置不变。
pub fn ensure_root_for_path_impl(
    db: &Db,
    project_id: &str,
    folder_path: &str,
) -> AppResult<NovelSourceRoot> {
    let draft = NovelSourceRootDraft {
        root_id: None,
        folder_path: folder_path.to_string(),
        role: None,
        enabled: None,
        recursive: None,
        max_depth: None,
        include_hidden: None,
        include_extensions: None,
        exclude_patterns: None,
    };
    let normalized = super::gate::normalize_root_draft(&draft)?;
    db.with_transaction(|conn| {
        ensure_project_writable(conn, project_id)?;
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM novel_source_root_settings
                 WHERE project_id = ?1 AND folder_path = ?2 COLLATE NOCASE",
                params![project_id, normalized.folder_path],
                |row| row.get(0),
            )
            .optional()?;
        match existing {
            Some(id) => read_root_in_conn(conn, project_id, &id),
            None => save_root_in_conn(conn, project_id, &draft),
        }
    })
}

pub(crate) fn save_root_in_conn(
    conn: &Connection,
    project_id: &str,
    draft: &NovelSourceRootDraft,
) -> AppResult<NovelSourceRoot> {
    let normalized = normalize_root_draft(draft)?;
    let root_id = draft
        .root_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let now = now_iso();
    let saved_id = {
        ensure_project_writable(conn, project_id)?;
        let extensions_json = serde_json::to_string(&normalized.include_extensions)?;
        let patterns_json = serde_json::to_string(&normalized.exclude_patterns)?;
        let status = if normalized.enabled {
            "ready"
        } else {
            "disabled"
        };
        match root_id {
            Some(id) => {
                let previous_path: Option<String> = conn
                    .query_row(
                        "SELECT folder_path FROM novel_source_root_settings WHERE id = ?1 AND project_id = ?2",
                        params![id, project_id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let previous_path = previous_path
                    .ok_or_else(|| AppError::NotFound("来源目录不存在或已被删除".into()))?;
                let scanning: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM novel_source_scan_runs WHERE root_id = ?1
                     AND status IN ('queued','running') AND julianday(started_at) >= julianday('now','-10 minutes'))",
                    [&id],
                    |row| row.get(0),
                )?;
                if scanning {
                    return Err(AppError::Conflict(
                        "scan_running: 请先等待扫描结束或取消扫描，再修改来源配置".into(),
                    ));
                }
                ensure_path_not_duplicated(conn, project_id, &normalized.folder_path, Some(&id))?;
                if previous_path != normalized.folder_path {
                    conn.execute("DELETE FROM novel_source_files WHERE root_id = ?1", [&id])?;
                    conn.execute(
                        "UPDATE novel_source_root_settings SET last_scan_at = NULL, last_scan_id = NULL WHERE id = ?1",
                        [&id],
                    )?;
                }
                conn.execute(
                    "UPDATE novel_source_root_settings
                     SET folder_path = ?2, role = ?3, enabled = ?4, recursive = ?5,
                         max_depth = ?6, include_hidden = ?7, include_extensions_json = ?8,
                         exclude_patterns_json = ?9, status = ?10, updated_at = ?11
                     WHERE id = ?1 AND project_id = ?12",
                    params![
                        id,
                        normalized.folder_path,
                        normalized.role,
                        if normalized.enabled { 1 } else { 0 },
                        if normalized.recursive { 1 } else { 0 },
                        normalized.max_depth,
                        if normalized.include_hidden { 1 } else { 0 },
                        extensions_json,
                        patterns_json,
                        status,
                        now,
                        project_id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
            None => {
                ensure_path_not_duplicated(conn, project_id, &normalized.folder_path, None)?;
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_source_root_settings
                     (id, project_id, folder_path, source_kind, role, enabled, recursive,
                      max_depth, include_hidden, include_extensions_json, exclude_patterns_json,
                      status, last_scan_at, last_scan_id, created_at, updated_at)
                     VALUES (?1, ?2, ?3, 'project_folder', ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                             ?11, NULL, NULL, ?12, ?12)",
                    params![
                        id,
                        project_id,
                        normalized.folder_path,
                        normalized.role,
                        if normalized.enabled { 1 } else { 0 },
                        if normalized.recursive { 1 } else { 0 },
                        normalized.max_depth,
                        if normalized.include_hidden { 1 } else { 0 },
                        extensions_json,
                        patterns_json,
                        status,
                        now
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    }?;
    read_root_in_conn(conn, project_id, &saved_id)
}

pub fn delete_root_impl(db: &Db, project_id: &str, root_id: &str) -> AppResult<bool> {
    db.with_transaction(|conn| delete_root_in_conn(conn, project_id, root_id))
}

pub(crate) fn delete_root_in_conn(
    conn: &Connection,
    project_id: &str,
    root_id: &str,
) -> AppResult<bool> {
    ensure_project_writable(conn, project_id)?;
    let changed = conn.execute(
        "DELETE FROM novel_source_root_settings WHERE id = ?1 AND project_id = ?2",
        params![root_id, project_id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("来源目录不存在或已被删除".into()));
    }
    Ok(true)
}

fn read_root_in_conn(
    conn: &Connection,
    project_id: &str,
    root_id: &str,
) -> AppResult<NovelSourceRoot> {
    ensure_project_readable(conn, project_id)?;
    let mut stmt = conn.prepare(&format!(
        "{ROOT_SELECT} WHERE r.id = ?1 AND r.project_id = ?2"
    ))?;
    let mut rows = stmt.query(params![root_id, project_id])?;
    let row = rows
        .next()?
        .ok_or_else(|| AppError::NotFound("来源目录不存在或已被删除".into()))?;
    root_from_row(row).map_err(AppError::from)
}

fn ensure_path_not_duplicated(
    conn: &Connection,
    project_id: &str,
    folder_path: &str,
    exclude_id: Option<&str>,
) -> AppResult<()> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM novel_source_root_settings
             WHERE project_id = ?1 AND folder_path = ?2 COLLATE NOCASE
               AND (?3 IS NULL OR id <> ?3)",
            params![project_id, folder_path, exclude_id],
            |row| row.get(0),
        )
        .optional()?;
    if existing.is_some() {
        return Err(AppError::Validation("该目录已登记为当前项目的来源".into()));
    }
    Ok(())
}
