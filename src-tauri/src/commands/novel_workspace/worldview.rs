//! 世界观设定 CRUD 与筛选。

use super::*;

// ── 世界观设定 ───────────────────────────────────────────────────────

pub fn row_to_worldview(row: &rusqlite::Row) -> rusqlite::Result<NovelWorldviewEntry> {
    let tags: String = row.get("tags")?;
    Ok(NovelWorldviewEntry {
        revision: crate::agent_access::store::effective_revision(
            row.get("revision_counter")?,
            &row.get::<_, String>("revision_at")?,
            &row.get::<_, String>("updated_at")?,
        ),
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        kind: row.get("kind")?,
        name: row.get("name")?,
        description: row.get("description")?,
        tags: parse_tags(&tags),
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub const WORLDVIEW_SELECT: &str = "
    SELECT id, project_id, kind, name, description, tags, sort_order, created_at, updated_at
    , COALESCE((SELECT revision FROM agent_resource_revisions WHERE resource_kind='novel.worldview' AND resource_id=novel_worldview_entries.id),0) AS revision_counter
    , COALESCE((SELECT updated_at FROM agent_resource_revisions WHERE resource_kind='novel.worldview' AND resource_id=novel_worldview_entries.id),'') AS revision_at
    FROM novel_worldview_entries";

/// 世界观列表「最近编辑」排序：`updated_at` 倒序；缺更新时间时由 `created_at DESC, id` 兜底稳定排序。
pub const WORLDVIEW_UPDATED_ORDER: &str = "ORDER BY updated_at DESC, created_at DESC, id";

/// 服务端 `GROUP BY kind` 聚合各类型计数（整项目口径，不随 kind/query 筛选变化）。
pub fn load_worldview_kind_counts(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelWorldviewKindCounts> {
    let mut counts = NovelWorldviewKindCounts::default();
    let mut stmt = conn.prepare(
        "SELECT kind, COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1 GROUP BY kind",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        let kind: String = row.get(0)?;
        let count: i64 = row.get(1)?;
        Ok((kind, count))
    })?;
    for row in rows {
        let (kind, count) = row?;
        match kind.as_str() {
            "location" => counts.location = count,
            "faction" => counts.faction = count,
            "item" => counts.item = count,
            "ability" => counts.ability = count,
            "event" => counts.event = count,
            "custom" => counts.custom = count,
            _ => {}
        }
    }
    // 全量以独立 COUNT 为准，避免历史脏类型被漏算。
    counts.total = conn.query_row(
        "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    Ok(counts)
}

/// The list's page, filtered total, whole-project total and per-kind badges
/// must describe the same snapshot even while another connection saves a
/// worldview entry. The reader pool lock is not a SQLite read transaction.
fn worldview_snapshot<T>(
    db: &Db,
    read: impl FnOnce(&Connection) -> AppResult<T>,
) -> AppResult<T> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = read(&tx)?;
        tx.commit()?;
        Ok(value)
    })
}

pub fn novel_worldview_list_impl(
    db: &Db,
    project_id: &str,
    kind: Option<&str>,
    query: Option<&str>,
    order: Option<&str>,
    include_kind_counts: bool,
    window: (u32, u32),
) -> AppResult<NovelWorldviewList> {
    worldview_snapshot(db, |conn| {
        ensure_novel_project(conn, project_id, false)?;
        let (limit, offset) = normalize_list_window(Some(window.0), Some(window.1));
        let window = (limit, offset);
        let (sql, values) = novel_worldview_query(project_id, kind, query)?;
        let order_sql = resolve_list_order(order, NOVEL_MASTER_LIST_ORDER, WORLDVIEW_UPDATED_ORDER);
        let (entries, filtered_total) =
            novel_list_page(conn, &sql, order_sql, &values, window, row_to_worldview)?;
        // 旧 `total` 语义：全项目设定总量，忽略 kind/query 筛选，保持不变；
        // 过滤后的命中数放在 `filtered_total`。
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        let kind_counts = if include_kind_counts {
            load_worldview_kind_counts(conn, project_id)?
        } else {
            NovelWorldviewKindCounts::default()
        };
        let truncated = (offset + entries.len() as u32) < filtered_total;
        Ok(NovelWorldviewList {
            entries,
            total,
            filtered_total: filtered_total as i64,
            limit,
            offset,
            truncated,
            kind_counts,
        })
    })
}

/// 旧签名兼容入口：默认窗口、manual 排序、不返回 kindCounts，仅返回条目向量。
/// 新代码请走 [`novel_worldview_list_impl`] 的分页口径。
pub fn novel_worldview_list_vec_impl(
    db: &Db,
    project_id: &str,
    kind: Option<&str>,
    query: Option<&str>,
) -> AppResult<Vec<NovelWorldviewEntry>> {
    Ok(novel_worldview_list_impl(
        db,
        project_id,
        kind,
        query,
        None,
        false,
        (DEFAULT_LIST_LIMIT, 0),
    )?
    .entries)
}

pub fn novel_worldview_query(
    project_id: &str,
    kind: Option<&str>,
    query: Option<&str>,
) -> AppResult<(String, Vec<String>)> {
    let mut sql = format!("{WORLDVIEW_SELECT} WHERE project_id = ?1");
    let mut values = vec![project_id.to_string()];
    if let Some(kind) = kind {
        values.push(validate_enum(kind, "设定类型", WORLDVIEW_KINDS)?);
        sql.push_str(" AND kind = ?2");
    }
    if let Some(keyword) = query.map(str::trim).filter(|value| !value.is_empty()) {
        values.push(like_pattern(keyword));
        let idx = values.len();
        sql.push_str(&format!(
            " AND (name LIKE ?{idx} ESCAPE '\\' OR description LIKE ?{idx} ESCAPE '\\' OR tags LIKE ?{idx} ESCAPE '\\')"
        ));
    }
    Ok((sql, values))
}

pub fn novel_worldview_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    kind: Option<&str>,
    query: Option<&str>,
    window: (u32, u32),
) -> AppResult<(Vec<NovelWorldviewEntry>, u32)> {
    let (sql, values) = novel_worldview_query(project_id, kind, query)?;
    novel_list_page(
        conn,
        &sql,
        NOVEL_MASTER_LIST_ORDER,
        &values,
        window,
        row_to_worldview,
    )
}

/// 项目内设定总数（忽略类型/关键词），与筛选结果数并列展示。
pub fn novel_worldview_count_impl(db: &Db, project_id: &str) -> AppResult<i64> {
    worldview_snapshot(db, |conn| {
        ensure_novel_project(conn, project_id, false)?;
        let total = conn.query_row(
            "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        Ok(total)
    })
}

pub fn novel_worldview_get_impl(db: &Db, id: &str) -> AppResult<NovelWorldviewEntry> {
    worldview_snapshot(db, |conn| {
        let project_id = owner_of_worldview(conn, id)?;
        ensure_novel_project(conn, &project_id, false)?;
        conn.query_row(
            &format!("{WORLDVIEW_SELECT} WHERE id = ?1"),
            params![id],
            row_to_worldview,
        )
        .map_err(AppError::from)
    })
}

pub fn novel_worldview_get_in_project(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelWorldviewEntry> {
    conn.query_row(
        &format!("{WORLDVIEW_SELECT} WHERE project_id = ?1 AND id = ?2"),
        params![project_id, id],
        row_to_worldview,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("资源不存在".into()))
}

pub fn novel_worldview_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    description: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelWorldviewEntry> {
    novel_worldview_save_checked_impl(
        db,
        id,
        project_id,
        kind,
        name,
        description,
        tags,
        sort_order,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn novel_worldview_save_checked_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    description: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
    expected_revision: Option<i64>,
) -> AppResult<NovelWorldviewEntry> {
    db.with_transaction(|conn| {
        let before = id
            .as_deref()
            .filter(|id| !id.trim().is_empty())
            .map(|id| {
                conn.query_row(
                    "SELECT updated_at FROM novel_worldview_entries WHERE id = ?1",
                    params![id.trim()],
                    |row| row.get::<_, String>(0),
                )
                .optional()
            })
            .transpose()?
            .flatten()
            .unwrap_or_default();
        check_entity_save_expected(
            conn,
            "novel.worldview",
            id.as_deref(),
            &before,
            expected_revision,
        )?;
        let mut saved = novel_worldview_save_with_actor_in_conn(
            conn,
            id,
            project_id,
            kind,
            name,
            description,
            tags,
            sort_order,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )?;
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "novel.worldview",
            &saved.id,
            &before,
            &saved.updated_at,
        )?;
        saved.revision = crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.worldview",
            &saved.id,
            &saved.updated_at,
        )?
        .revision;
        Ok(saved)
    })
}

#[allow(clippy::too_many_arguments)]
pub fn novel_worldview_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    description: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelWorldviewEntry> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let kind = validate_enum(&kind, "设定类型", WORLDVIEW_KINDS)?;
    let name = validate_text(&name, "设定名称", MAX_NAME_CHARS, false)?;
    let description = validate_text(&description, "设定描述", MAX_LONG_TEXT_CHARS, true)?;
    let tags_json = normalize_tags(tags)?;
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let saved_id = (|| {
        ensure_novel_project(conn, &project_id, true)?;
        let now = now_iso();
        match id {
            None => {
                let order = match sort_order {
                    Some(value) => value,
                    None => next_sort_order(conn, "novel_worldview_entries", &project_id)?,
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_worldview_entries
                     (id, project_id, kind, name, description, tags, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                    params![id, project_id, kind, name, description, tags_json, order, now],
                )?;
                Ok::<String, AppError>(id)
            }
            Some(id) => {
                let existing: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM novel_worldview_entries WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(owner) = existing else {
                    return Err(AppError::NotFound("设定不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("设定不属于当前项目".into()));
                }
                validate_worldview_kind_change(conn, &project_id, &id, &kind)?;
                let order = match sort_order {
                    Some(value) => value,
                    None => conn.query_row(
                        "SELECT sort_order FROM novel_worldview_entries WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )?,
                };
                conn.execute(
                    "UPDATE novel_worldview_entries
                     SET kind = ?2, name = ?3, description = ?4, tags = ?5, sort_order = ?6,
                         updated_at = ?7
                     WHERE id = ?1 AND project_id = ?8",
                    params![
                        id,
                        kind,
                        name,
                        description,
                        tags_json,
                        order,
                        now,
                        project_id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })()?;

    conn.query_row(
        &format!("{WORLDVIEW_SELECT} WHERE id = ?1"),
        params![saved_id],
        row_to_worldview,
    )
    .map_err(AppError::from)
}
pub fn novel_worldview_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project = owner_of_worldview(conn, id)?;
        entity_delete_in_conn(
            conn,
            &project,
            NovelEntityKind::Worldview,
            id,
            None,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
        .map(|_| ())
    })
}

#[cfg(test)]
mod snapshot_consistency_tests {
    use super::*;
    use crate::commands::project_workspace::workspace_project_save_impl;
    use std::{fs, path::PathBuf};

    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }

    #[test]
    fn worldview_page_and_badges_keep_one_view_of_concurrent_kind_changes() {
        let root = std::env::temp_dir().join(format!("taskdock-worldview-snapshot-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let dir = Scratch(root);
        let path = dir.0.join("synthetic.db");
        let db = Db::open(&path).unwrap();
        let project = workspace_project_save_impl(&db, None, "Worldview".into(), "novel".into(), None, None, None).unwrap().id;
        let place = novel_worldview_save_impl(&db, None, project.clone(), "location".into(), "Square".into(), String::new(), vec![], None).unwrap();
        worldview_snapshot(&db, |conn| {
            assert!(!conn.is_autocommit());
            let (page, filtered_total) = novel_worldview_list_page_in_conn(conn, &project, Some("location"), None, (50, 0))?;
            assert_eq!(filtered_total, 1);
            assert_eq!(page.len(), 1);
            let writer = rusqlite::Connection::open(&path)?;
            assert_eq!(writer.execute("UPDATE novel_worldview_entries SET kind='item' WHERE id=?1 AND project_id=?2", params![place.id, project])?, 1);
            let counts = load_worldview_kind_counts(conn, &project)?;
            assert_eq!((counts.total, counts.location, counts.item), (1, 1, 0));
            let (same, total) = novel_worldview_list_page_in_conn(conn, &project, Some("location"), None, (50, 0))?;
            assert_eq!(total, 1);
            assert_eq!(same[0].id, place.id);
            Ok(())
        }).unwrap();
        let current = novel_worldview_list_impl(&db, &project, Some("location"), None, None, true, (50, 0)).unwrap();
        assert_eq!((current.total, current.filtered_total, current.kind_counts.location, current.kind_counts.item), (1, 0, 0, 1));
        assert!(current.entries.is_empty());
    }
}