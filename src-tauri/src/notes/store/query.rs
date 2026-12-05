//! 快速笔记数据层：query 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 查询 ────────────────────────────────────────────────────

/// 列表 / 搜索。`query` 匹配标题或正文（`%` `_` 按字面量处理）。
pub fn list(db: &Db, filter: &ListFilter) -> AppResult<Vec<NoteSummary>> {
    db.with_read(|conn| list_in_conn(conn, filter))
}

pub(crate) fn list_in_conn(conn: &Connection, filter: &ListFilter) -> AppResult<Vec<NoteSummary>> {
    let mut sql = format!("SELECT {} FROM notes WHERE 1 = 1", SUMMARY_COLUMNS);
    let mut values: Vec<Value> = Vec::new();
    push_filters(&mut sql, &mut values, filter);

    sql.push_str(" ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ? OFFSET ?");
    values.push(Value::Integer(clamp_limit(filter.limit)));
    values.push(Value::Integer(offset_of(filter.offset)));

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), row_to_summary)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// 与 `list_in_conn` 共用同一套过滤条件，供分页总数使用，避免两套 SQL 漂移。
pub(crate) fn push_filters(sql: &mut String, values: &mut Vec<Value>, filter: &ListFilter) {
    if let Some(query) = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|q| !q.is_empty())
    {
        sql.push_str(" AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')");
        let pattern = like_pattern(query);
        values.push(Value::Text(pattern.clone()));
        values.push(Value::Text(pattern));
    }
    if filter.pinned_only {
        sql.push_str(" AND pinned = 1");
    }
    if filter.favorite_only {
        sql.push_str(" AND favorite = 1");
    }
    if let Some(task_id) = filter
        .task_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(" AND task_id = ?");
        values.push(Value::Text(task_id.to_string()));
    }
    if let Some(workspace_id) = filter
        .workspace_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(" AND workspace_id = ?");
        values.push(Value::Text(workspace_id.to_string()));
    }
    if let Some(category) = filter
        .category_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        if category == "none" {
            sql.push_str(" AND category_id IS NULL");
        } else {
            sql.push_str(" AND category_id = ?");
            values.push(Value::Text(category.to_string()));
        }
    }
    if let Some(tag) = filter
        .tag
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(
            " AND EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id = notes.id AND t.tag = ? COLLATE NOCASE)",
        );
        values.push(Value::Text(tag.to_string()));
    }
}

/// 当前过滤条件下的真实总数；只读，不改变列表返回结构。
pub fn count(db: &Db, filter: &ListFilter) -> AppResult<u32> {
    db.with_read(|conn| {
        let mut sql = String::from("SELECT COUNT(*) FROM notes WHERE 1 = 1");
        let mut values: Vec<Value> = Vec::new();
        push_filters(&mut sql, &mut values, filter);
        let n: i64 = conn.query_row(&sql, params_from_iter(values), |r| r.get(0))?;
        Ok(n.max(0) as u32)
    })
}

/// 全局搜索的稳定查询接口：只读连接可用，字段见 [`NoteSummary`]。
/// 集成会话在全局搜索私有模块内调用本函数并映射为搜索结果，不需要改本模块。
pub fn search_in_conn(conn: &Connection, query: &str, limit: i64) -> AppResult<Vec<NoteSummary>> {
    let filter = ListFilter {
        query: Some(query.to_string()),
        limit: Some(limit.clamp(1, MAX_LIST_LIMIT as i64) as u32),
        ..Default::default()
    };
    list_in_conn(conn, &filter)
}

