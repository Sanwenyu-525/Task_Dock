//! 构建记录的登记与读取。

use super::*;

// ── 构建记录 ────────────────────────────────────────────────────────────

pub(crate) fn row_to_build(
    row: &rusqlite::Row<'_>,
    conn: &Connection,
) -> rusqlite::Result<GameBuild> {
    let mut build = row_to_build_metadata(row, conn)?;
    build.log_exists = path_exists(&build.log_path);
    build.artifact_exists = path_exists(&build.artifact_path);
    Ok(build)
}

pub(crate) fn row_to_build_metadata(
    row: &rusqlite::Row<'_>,
    conn: &Connection,
) -> rusqlite::Result<GameBuild> {
    let log_path: String = row.get("log_path")?;
    let artifact_path: String = row.get("artifact_path")?;
    let item_id: Option<String> = row.get("item_id")?;
    let item_exists = weak_ref_exists(conn, "workspace_items", item_id.as_deref());
    Ok(GameBuild {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        target: row.get("target")?,
        engine: row.get("engine")?,
        config: row.get("config")?,
        status: row.get("status")?,
        built_at: row.get("built_at")?,
        log_path,
        log_summary: row.get("log_summary")?,
        artifact_path,
        source: row.get("source")?,
        item_id,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        log_exists: false,
        artifact_exists: false,
        item_exists,
    })
}

pub(crate) fn game_build_get_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<GameBuild>> {
    ensure_game_project(conn, project_id, false)?;
    Ok(conn
        .query_row(
            "SELECT id, project_id, target, engine, config, status, built_at, log_path,
                log_summary, artifact_path, source, item_id, note, created_at, updated_at
         FROM game_builds WHERE project_id = ?1 AND id = ?2",
            params![project_id, id],
            |r| row_to_build_metadata(r, conn),
        )
        .optional()?)
}

pub(crate) fn game_build_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<GameBuild>, u32)> {
    ensure_game_project(conn, project_id, false)?;
    let total = conn.query_row(
        "SELECT COUNT(*) FROM game_builds WHERE project_id = ?1",
        [project_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, target, engine, config, status, built_at, log_path,
                log_summary, artifact_path, source, item_id, note, created_at, updated_at
         FROM game_builds WHERE project_id = ?1 ORDER BY built_at DESC, id LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt.query_map(params![project_id, limit, offset], |r| {
        row_to_build_metadata(r, conn)
    })?;
    Ok((rows.collect::<Result<Vec<_>, _>>()?, total))
}

pub fn game_build_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<GameBuild>> {
    db.with_read(|conn| {
        ensure_game_project(conn, project_id, false)?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, target, engine, config, status, built_at, log_path,
                    log_summary, artifact_path, source, item_id, note, created_at, updated_at
             FROM game_builds
             WHERE project_id = ?1
             ORDER BY built_at DESC, id
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![project_id, MAX_LIST_ROWS], |r| {
            row_to_build(r, conn)
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

#[allow(clippy::too_many_arguments)]
pub fn game_build_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    target: String,
    engine: Option<String>,
    config: Option<String>,
    status: String,
    built_at: Option<String>,
    log_path: Option<String>,
    log_summary: Option<String>,
    artifact_path: Option<String>,
    item_id: Option<String>,
    note: Option<String>,
) -> AppResult<GameBuild> {
    let mut saved = db.with_transaction(|conn| {
        game_build_save_in_conn(
            conn,
            id,
            project_id,
            target,
            engine,
            config,
            status,
            built_at,
            log_path,
            log_summary,
            artifact_path,
            item_id,
            note,
            "manual",
        )
    })?;
    saved.log_exists = path_exists(&saved.log_path);
    saved.artifact_exists = path_exists(&saved.artifact_path);
    Ok(saved)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn game_build_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    target: String,
    engine: Option<String>,
    config: Option<String>,
    status: String,
    built_at: Option<String>,
    log_path: Option<String>,
    log_summary: Option<String>,
    artifact_path: Option<String>,
    item_id: Option<String>,
    note: Option<String>,
    source: &str,
) -> AppResult<GameBuild> {
    let project_id = project_id.trim().to_string();
    let target = validate_text(&target, "构建目标", MAX_TEXT_CHARS, false)?;
    let engine = validate_text(&engine.unwrap_or_default(), "引擎", MAX_TEXT_CHARS, true)?;
    let config = validate_text(
        &config.unwrap_or_default(),
        "构建配置",
        MAX_TEXT_CHARS,
        true,
    )?;
    let status = validate_enum(&status, "构建状态", BUILD_STATUSES)?;
    let log_path = validate_optional_path(log_path, "日志路径")?;
    let artifact_path = validate_optional_path(artifact_path, "产物路径")?;
    let log_summary = validate_text(
        &log_summary.unwrap_or_default(),
        "日志摘要",
        MAX_NOTE_CHARS,
        true,
    )?;
    let item_id = normalize_optional_id(item_id, "关联事项")?;
    let note = validate_text(&note.unwrap_or_default(), "备注", MAX_NOTE_CHARS, true)?;
    let built_at = match built_at.map(|s| s.trim().to_string()) {
        Some(s) if !s.is_empty() => s,
        _ => now_iso(),
    };
    if built_at.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation("构建时间含非法控制字符".into()));
    }

    let saved_id = {
        ensure_game_project(conn, &project_id, true)?;
        ensure_item_belongs(conn, &project_id, item_id.as_deref())?;
        let now = now_iso();
        let source = validate_enum(source, "记录来源", &["manual", "imported"])?;

        let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        match id {
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO game_builds
                     (id, project_id, target, engine, config, status, built_at, log_path,
                      log_summary, artifact_path, source, item_id, note, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
                    params![
                        id,
                        project_id,
                        target,
                        engine,
                        config,
                        status,
                        built_at,
                        log_path,
                        log_summary,
                        artifact_path,
                        source,
                        item_id,
                        note,
                        now
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM game_builds WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(existing_project) = existing else {
                    return Err(AppError::NotFound(format!("构建记录不存在: {id}")));
                };
                if existing_project != project_id {
                    return Err(AppError::Validation("构建记录所属项目不可变更".into()));
                }
                conn.execute(
                    "UPDATE game_builds
                     SET target = ?1, engine = ?2, config = ?3, status = ?4, built_at = ?5,
                         log_path = ?6, log_summary = ?7, artifact_path = ?8, item_id = ?9,
                         note = ?10, updated_at = ?11
                     WHERE id = ?12",
                    params![
                        target,
                        engine,
                        config,
                        status,
                        built_at,
                        log_path,
                        log_summary,
                        artifact_path,
                        item_id,
                        note,
                        now,
                        id
                    ],
                )?;
                Ok(id)
            }
        }
    }?;

    {
        conn.query_row(
            "SELECT id, project_id, target, engine, config, status, built_at, log_path,
                    log_summary, artifact_path, source, item_id, note, created_at, updated_at
             FROM game_builds WHERE id = ?1",
            params![saved_id],
            |r| row_to_build_metadata(r, conn),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("构建记录不存在: {saved_id}")))
    }
}

pub fn game_build_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let project_id: Option<String> = conn
            .query_row(
                "SELECT project_id FROM game_builds WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(project_id) = project_id else {
            return Err(AppError::NotFound(format!("构建记录不存在: {id}")));
        };
        ensure_game_project(conn, &project_id, true)?;
        conn.execute("DELETE FROM game_builds WHERE id = ?1", params![id])?;
        Ok(())
    })
}
