use super::*;

/// 组件库：本地已接入的全局作用域组件源索引（组件 / Hook / 样式与 Token）。
///
/// 内置目录体积大且只在构建期生成，由前端静态索引合并；这里只读 SQLite 中
/// `component_entries` / `component_tokens` 的已发布扫描条目，不读源码正文。
/// 项目作用域组件源不进入全局搜索，避免跨项目结果跳到当前项目不可见的来源。
pub fn search_components(
    conn: &Connection,
    q: &str,
    pat: &str,
    limit: i64,
) -> AppResult<Vec<Candidate>> {
    let mut out: Vec<Candidate> = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT e.id, e.source_id, s.name, e.name, e.export_name, e.relative_file_path, \
                e.category, e.description, e.updated_at, e.asset_metadata_json \
         FROM component_entries e JOIN component_sources s ON s.id = e.source_id \
         WHERE s.scope = 'global' \
           AND (e.name LIKE ?1 ESCAPE '\\' OR e.export_name LIKE ?1 ESCAPE '\\' \
                OR e.description LIKE ?1 ESCAPE '\\' OR e.relative_file_path LIKE ?1 ESCAPE '\\' \
                OR e.category LIKE ?1 ESCAPE '\\' OR s.name LIKE ?1 ESCAPE '\\') \
         ORDER BY e.updated_at DESC, e.name COLLATE NOCASE ASC, e.id ASC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![pat, limit], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, String>(7)?,
            r.get::<_, String>(8)?,
            r.get::<_, String>(9)?,
        ))
    })?;
    for row in rows {
        let (
            id,
            source_id,
            source_name,
            name,
            export_name,
            path,
            category,
            description,
            updated_at,
            metadata_json,
        ) = row?;
        let asset_type = serde_json::from_str::<serde_json::Value>(&metadata_json)
            .ok()
            .and_then(|value| {
                value
                    .get("assetType")
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
            });
        let (kind, kind_label) = match asset_type.as_deref() {
            Some("hook") => ("hook", "Hook"),
            Some("style") => ("style", "样式"),
            _ => ("component", "组件"),
        };
        let body = [
            description.as_str(),
            path.as_str(),
            category.as_str(),
            source_name.as_str(),
            export_name.as_str(),
        ]
        .join(" ");
        let rank = rank_match(q, &name, &body);
        let subtitle = format!("{kind_label} · {source_name}");
        let snippet = if description.trim().is_empty() {
            path.clone()
        } else {
            description
        };
        out.push((
            rank,
            GlobalSearchResult {
                id: id.clone(),
                category: "components".into(),
                kind: kind.into(),
                title: truncate(name.trim(), TITLE_MAX_CHARS),
                subtitle: truncate(&subtitle, SNIPPET_MAX_CHARS),
                snippet: truncate(snippet.trim(), SNIPPET_MAX_CHARS),
                occurred_at: Some(updated_at),
                status: None,
                priority: None,
                target_id: Some(id),
                parent_id: Some(source_id),
                workspace_project_id: None,
            },
        ));
    }

    let mut token_stmt = conn.prepare(
        "SELECT t.id, t.source_id, s.name, t.token_name, t.raw_value, t.relative_file_path, \
                t.category, t.updated_at \
         FROM component_tokens t JOIN component_sources s ON s.id = t.source_id \
         WHERE s.scope = 'global' \
           AND (t.token_name LIKE ?1 ESCAPE '\\' OR t.raw_value LIKE ?1 ESCAPE '\\' \
                OR t.relative_file_path LIKE ?1 ESCAPE '\\' OR s.name LIKE ?1 ESCAPE '\\') \
         ORDER BY t.updated_at DESC, t.token_name COLLATE NOCASE ASC, t.id ASC LIMIT ?2",
    )?;
    let token_rows = token_stmt.query_map(params![pat, limit], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, String>(7)?,
        ))
    })?;
    for row in token_rows {
        let (id, source_id, source_name, token_name, raw_value, path, category, updated_at) = row?;
        let body = format!("{raw_value} {path} {category} {source_name}");
        let rank = rank_match(q, &token_name, &body);
        let subtitle = format!("Token · {source_name}");
        let snippet = if raw_value.trim().is_empty() {
            path
        } else {
            raw_value
        };
        out.push((
            rank,
            GlobalSearchResult {
                id: id.clone(),
                category: "components".into(),
                kind: "token".into(),
                title: truncate(token_name.trim(), TITLE_MAX_CHARS),
                subtitle: truncate(&subtitle, SNIPPET_MAX_CHARS),
                snippet: truncate(snippet.trim(), SNIPPET_MAX_CHARS),
                occurred_at: Some(updated_at),
                status: None,
                priority: None,
                target_id: Some(id),
                parent_id: Some(source_id),
                workspace_project_id: None,
            },
        ));
    }
    Ok(out)
}
