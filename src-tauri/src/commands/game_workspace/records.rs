//! 测试记录与概览统计。

use super::*;

// ── 测试记录 ──────────────────────────────────────────────────────────

pub(crate) fn row_to_test(
    row: &rusqlite::Row<'_>,
    conn: &Connection,
) -> rusqlite::Result<GameTestRecord> {
    let build_id: Option<String> = row.get("build_id")?;
    let item_id: Option<String> = row.get("item_id")?;
    let build_exists = weak_ref_exists(conn, "game_builds", build_id.as_deref());
    let item_exists = weak_ref_exists(conn, "workspace_items", item_id.as_deref());
    Ok(GameTestRecord {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        build_id,
        title: row.get("title")?,
        scope: row.get("scope")?,
        result: row.get("result")?,
        tested_at: row.get("tested_at")?,
        summary: row.get("summary")?,
        defect_count: row.get("defect_count")?,
        item_id,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        build_exists,
        item_exists,
    })
}

pub(crate) fn game_test_get_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<GameTestRecord>> {
    ensure_game_project(conn, project_id, false)?;
    Ok(conn
        .query_row(
            "SELECT id, project_id, build_id, title, scope, result, tested_at, summary,
                defect_count, item_id, note, created_at, updated_at
         FROM game_tests WHERE project_id = ?1 AND id = ?2",
            params![project_id, id],
            |r| row_to_test(r, conn),
        )
        .optional()?)
}

pub(crate) fn game_test_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<GameTestRecord>, u32)> {
    ensure_game_project(conn, project_id, false)?;
    let total = conn.query_row(
        "SELECT COUNT(*) FROM game_tests WHERE project_id = ?1",
        [project_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, build_id, title, scope, result, tested_at, summary,
                defect_count, item_id, note, created_at, updated_at
         FROM game_tests WHERE project_id = ?1 ORDER BY tested_at DESC, id LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt.query_map(params![project_id, limit, offset], |r| row_to_test(r, conn))?;
    Ok((rows.collect::<Result<Vec<_>, _>>()?, total))
}

pub fn game_test_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<GameTestRecord>> {
    db.with_read(|conn| {
        ensure_game_project(conn, project_id, false)?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, build_id, title, scope, result, tested_at, summary,
                    defect_count, item_id, note, created_at, updated_at
             FROM game_tests
             WHERE project_id = ?1
             ORDER BY tested_at DESC, id
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![project_id, MAX_LIST_ROWS], |r| row_to_test(r, conn))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

#[allow(clippy::too_many_arguments)]
pub fn game_test_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    build_id: Option<String>,
    title: String,
    scope: Option<String>,
    result: String,
    tested_at: Option<String>,
    summary: Option<String>,
    defect_count: Option<i64>,
    item_id: Option<String>,
    note: Option<String>,
) -> AppResult<GameTestRecord> {
    db.with_transaction(|conn| {
        game_test_save_in_conn(
            conn,
            id,
            project_id,
            build_id,
            title,
            scope,
            result,
            tested_at,
            summary,
            defect_count,
            item_id,
            note,
        )
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn game_test_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    build_id: Option<String>,
    title: String,
    scope: Option<String>,
    result: String,
    tested_at: Option<String>,
    summary: Option<String>,
    defect_count: Option<i64>,
    item_id: Option<String>,
    note: Option<String>,
) -> AppResult<GameTestRecord> {
    let project_id = project_id.trim().to_string();
    let build_id = normalize_optional_id(build_id, "关联构建")?;
    let title = validate_text(&title, "测试标题", MAX_NAME_CHARS, false)?;
    let scope = validate_text(&scope.unwrap_or_default(), "测试范围", MAX_TEXT_CHARS, true)?;
    let result = validate_enum(&result, "测试结果", TEST_RESULTS)?;
    let summary = validate_text(
        &summary.unwrap_or_default(),
        "测试摘要",
        MAX_NOTE_CHARS,
        true,
    )?;
    if matches!(result.as_str(), "failed" | "blocked" | "skipped") && summary.is_empty() {
        return Err(AppError::Validation(
            "失败、阻塞或跳过的测试须在结果摘要中说明原因".into(),
        ));
    }
    let item_id = normalize_optional_id(item_id, "关联事项")?;
    let note = validate_text(&note.unwrap_or_default(), "备注", MAX_NOTE_CHARS, true)?;
    let defect_count = defect_count.unwrap_or(0).clamp(0, 100_000);
    let tested_at = match tested_at.map(|s| s.trim().to_string()) {
        Some(s) if !s.is_empty() => s,
        _ => now_iso(),
    };
    if tested_at.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation("测试时间含非法控制字符".into()));
    }

    let saved_id = {
        ensure_game_project(conn, &project_id, true)?;
        ensure_build_belongs(conn, &project_id, build_id.as_deref())?;
        ensure_item_belongs(conn, &project_id, item_id.as_deref())?;
        let now = now_iso();

        let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        match id {
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO game_tests
                     (id, project_id, build_id, title, scope, result, tested_at, summary,
                      defect_count, item_id, note, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                    params![
                        id,
                        project_id,
                        build_id,
                        title,
                        scope,
                        result,
                        tested_at,
                        summary,
                        defect_count,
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
                        "SELECT project_id FROM game_tests WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(existing_project) = existing else {
                    return Err(AppError::NotFound(format!("测试记录不存在: {id}")));
                };
                if existing_project != project_id {
                    return Err(AppError::Validation("测试记录所属项目不可变更".into()));
                }
                conn.execute(
                    "UPDATE game_tests
                     SET build_id = ?1, title = ?2, scope = ?3, result = ?4, tested_at = ?5,
                         summary = ?6, defect_count = ?7, item_id = ?8, note = ?9,
                         updated_at = ?10
                     WHERE id = ?11",
                    params![
                        build_id,
                        title,
                        scope,
                        result,
                        tested_at,
                        summary,
                        defect_count,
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
            "SELECT id, project_id, build_id, title, scope, result, tested_at, summary,
                    defect_count, item_id, note, created_at, updated_at
             FROM game_tests WHERE id = ?1",
            params![saved_id],
            |r| row_to_test(r, conn),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("测试记录不存在: {saved_id}")))
    }
}

pub fn game_test_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let project_id: Option<String> = conn
            .query_row(
                "SELECT project_id FROM game_tests WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(project_id) = project_id else {
            return Err(AppError::NotFound(format!("测试记录不存在: {id}")));
        };
        ensure_game_project(conn, &project_id, true)?;
        conn.execute("DELETE FROM game_tests WHERE id = ?1", params![id])?;
        Ok(())
    })
}

// ── 项目概览统计（项目中枢「专业工作进展」摘要）────────────────────────

/// 游戏项目概览统计：单次只读聚合，不加载资源/构建/测试行，不扫描产物与日志。
///
/// 隔离：每条 SQL 都带 `project_id = ?1`；门禁复用 `ensure_game_project`，
/// `require_active = false` 使归档项目仍可查看概览（只读 ≠ 不可见）。
pub fn game_overview_stats_impl(db: &Db, project_id: &str) -> AppResult<GameOverviewStats> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;

        let asset_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_assets WHERE project_id = ?1",
            params![project_id],
            |r| r.get(0),
        )?;

        let (build_count, successful_build_count, failed_build_count, planned_build_count): (
            i64,
            i64,
            i64,
            i64,
        ) = conn.query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN status = 'planned' THEN 1 ELSE 0 END), 0)
             FROM game_builds WHERE project_id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;

        let (test_count, passed_test_count, failed_test_count, blocked_test_count): (
            i64,
            i64,
            i64,
            i64,
        ) = conn.query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN result = 'passed' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN result = 'failed' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN result = 'blocked' THEN 1 ELSE 0 END), 0)
             FROM (
               SELECT result FROM game_tests WHERE project_id = ?1
               UNION ALL
               SELECT result FROM game_test_runs WHERE project_id = ?1
             )",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;

        // 最近一次构建：与 `game_build_list_impl` 相同的排序口径（build 时间优先），
        // 无记录时两个字段都是 None，不填默认状态。
        let latest: Option<(String, String)> = conn
            .query_row(
                "SELECT built_at, status FROM game_builds
                 WHERE project_id = ?1
                 ORDER BY built_at DESC, id
                 LIMIT 1",
                params![project_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (latest_build_at, latest_build_status) = match latest {
            Some((at, status)) => (Some(at), Some(status)),
            None => (None, None),
        };

        // 最近一次领域数据更新时间；全空时 MAX 为 NULL，如实返回 None。
        let updated_at: Option<String> = conn.query_row(
            "SELECT MAX(updated_at) FROM (
                 SELECT MAX(updated_at) AS updated_at FROM game_assets WHERE project_id = ?1
                 UNION ALL SELECT MAX(updated_at) FROM game_builds WHERE project_id = ?1
                 UNION ALL SELECT MAX(updated_at) FROM game_tests WHERE project_id = ?1
                 UNION ALL SELECT MAX(created_at) FROM game_test_runs WHERE project_id = ?1
                 UNION ALL SELECT MAX(updated_at) FROM game_project_facts WHERE project_id = ?1
             )",
            params![project_id],
            |r| r.get::<_, Option<String>>(0),
        )?;

        Ok(GameOverviewStats {
            project_id,
            asset_count,
            build_count,
            successful_build_count,
            failed_build_count,
            planned_build_count,
            test_count,
            passed_test_count,
            failed_test_count,
            blocked_test_count,
            latest_build_at,
            latest_build_status,
            updated_at,
        })
    })
}
