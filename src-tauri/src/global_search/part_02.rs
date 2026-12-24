use super::*;

pub fn search_planning(
    conn: &Connection,
    q: &str,
    pat: &str,
    limit: i64,
    scope: Option<&str>,
) -> AppResult<Vec<Candidate>> {
    let mut out = Vec::new();
    // 项目（含归档，前端/文档标注语义；不修改任何规划数据）。
    {
        let mut stmt = conn.prepare(
            "SELECT p.id, p.name, p.description, p.status, p.archived, p.updated_at, p.workspace_project_id \
             FROM planning_projects p \
             WHERE (p.name LIKE ?1 ESCAPE '\\' OR p.description LIKE ?1 ESCAPE '\\') \
               AND (?3 IS NULL OR p.workspace_project_id = ?3) \
             ORDER BY p.archived ASC, p.updated_at DESC, p.id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![pat, limit, scope], |r| {
            let id: String = r.get(0)?;
            let name: String = r.get(1)?;
            let description: Option<String> = r.get(2)?;
            let status: String = r.get(3)?;
            let archived: i64 = r.get(4)?;
            let updated_at: String = r.get(5)?;
            let root_id: Option<String> = r.get(6)?;
            Ok((id, name, description, status, archived, updated_at, root_id))
        })?;
        for row in rows {
            let (id, name, description, status, archived, updated_at, root_id) = row?;
            let body = description.clone().unwrap_or_default();
            let rank = rank_match(q, &name, &body);
            let mut subtitle = "项目".to_string();
            if archived != 0 {
                subtitle.push_str(" · 已归档");
            }
            out.push((
                rank,
                GlobalSearchResult {
                    id: id.clone(),
                    category: "planning".into(),
                    kind: "project".into(),
                    title: truncate(&name, TITLE_MAX_CHARS),
                    subtitle,
                    snippet: truncate(body.trim(), SNIPPET_MAX_CHARS),
                    occurred_at: Some(updated_at),
                    status: Some(status),
                    priority: None,
                    target_id: Some(id),
                    parent_id: None,
                    workspace_project_id: root_id,
                },
            ));
        }
    }
    // 功能。
    {
        let mut stmt = conn.prepare(
            "SELECT f.id, f.project_id, f.title, f.description, f.status, f.priority, p.name, f.updated_at, p.workspace_project_id \
             FROM planning_features f JOIN planning_projects p ON p.id = f.project_id \
             WHERE (f.title LIKE ?1 ESCAPE '\\' OR f.description LIKE ?1 ESCAPE '\\') \
               AND (?3 IS NULL OR p.workspace_project_id = ?3) \
             ORDER BY f.updated_at DESC, f.id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![pat, limit, scope], |r| {
            let id: String = r.get(0)?;
            let project_id: String = r.get(1)?;
            let title: String = r.get(2)?;
            let description: Option<String> = r.get(3)?;
            let status: String = r.get(4)?;
            let priority: Option<String> = r.get(5)?;
            let project_name: String = r.get(6)?;
            let updated_at: String = r.get(7)?;
            let root_id: Option<String> = r.get(8)?;
            Ok((
                id,
                project_id,
                title,
                description,
                status,
                priority,
                project_name,
                updated_at,
                root_id,
            ))
        })?;
        for row in rows {
            let (
                id,
                project_id,
                title,
                description,
                status,
                priority,
                project_name,
                updated_at,
                root_id,
            ) = row?;
            let body = description.clone().unwrap_or_default();
            let rank = rank_match(q, &title, &body);
            out.push((
                rank,
                GlobalSearchResult {
                    id: id.clone(),
                    category: "planning".into(),
                    kind: "feature".into(),
                    title: truncate(&title, TITLE_MAX_CHARS),
                    subtitle: format!("功能 · {project_name}"),
                    snippet: truncate(body.trim(), SNIPPET_MAX_CHARS),
                    occurred_at: Some(updated_at),
                    status: Some(status),
                    priority: priority.map(|p| match p.as_str() {
                        "P0" => 0,
                        "P1" => 1,
                        "P2" => 2,
                        _ => 3,
                    }),
                    target_id: Some(id),
                    parent_id: Some(project_id),
                    workspace_project_id: root_id,
                },
            ));
        }
    }
    // 里程碑。
    {
        let mut stmt = conn.prepare(
            "SELECT m.id, m.project_id, m.name, m.description, p.name, m.updated_at, p.workspace_project_id \
             FROM planning_milestones m JOIN planning_projects p ON p.id = m.project_id \
             WHERE (m.name LIKE ?1 ESCAPE '\\' OR m.description LIKE ?1 ESCAPE '\\') \
               AND (?3 IS NULL OR p.workspace_project_id = ?3) \
             ORDER BY m.updated_at DESC, m.id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![pat, limit, scope], |r| {
            let id: String = r.get(0)?;
            let project_id: String = r.get(1)?;
            let name: String = r.get(2)?;
            let description: Option<String> = r.get(3)?;
            let project_name: String = r.get(4)?;
            let updated_at: String = r.get(5)?;
            let root_id: Option<String> = r.get(6)?;
            Ok((
                id,
                project_id,
                name,
                description,
                project_name,
                updated_at,
                root_id,
            ))
        })?;
        for row in rows {
            let (id, project_id, name, description, project_name, updated_at, root_id) = row?;
            let body = description.clone().unwrap_or_default();
            let rank = rank_match(q, &name, &body);
            out.push((
                rank,
                GlobalSearchResult {
                    id: id.clone(),
                    category: "planning".into(),
                    kind: "milestone".into(),
                    title: truncate(&name, TITLE_MAX_CHARS),
                    subtitle: format!("里程碑 · {project_name}"),
                    snippet: truncate(body.trim(), SNIPPET_MAX_CHARS),
                    occurred_at: Some(updated_at),
                    status: None,
                    priority: None,
                    target_id: Some(id),
                    parent_id: Some(project_id),
                    workspace_project_id: root_id,
                },
            ));
        }
    }
    Ok(out)
}

/// 快速笔记：复用 notes 模块已公开的稳定查询接口（LIKE 转义在 notes 内部完成，
/// 这里不重复拼 pattern）。笔记是用户长期记录，分类与收集箱（临时）严格区分。
pub fn search_notes(conn: &Connection, q: &str, limit: i64) -> AppResult<Vec<Candidate>> {
    let mut out = Vec::new();
    for note in crate::notes::store::search_in_conn(conn, q, limit)? {
        let raw_title = note.title.trim();
        let title = if raw_title.is_empty() {
            "无标题笔记".to_string()
        } else {
            raw_title.to_string()
        };
        let mut subtitle = "笔记".to_string();
        if note.favorite {
            subtitle.push_str(" · 收藏");
        } else if note.pinned {
            subtitle.push_str(" · 置顶");
        }
        let rank = rank_match(q, &title, &note.excerpt);
        out.push((
            rank,
            GlobalSearchResult {
                id: note.id.clone(),
                category: "notes".into(),
                kind: "note".into(),
                title: truncate(&title, TITLE_MAX_CHARS),
                subtitle,
                snippet: truncate(note.excerpt.trim(), SNIPPET_MAX_CHARS),
                occurred_at: Some(note.updated_at),
                status: None,
                priority: None,
                target_id: Some(note.id),
                parent_id: None,
                workspace_project_id: None,
            },
        ));
    }
    Ok(out)
}

/// 知识库文档：只搜已索引文档，返回文档级摘要与知识库来源。
pub fn search_knowledge(
    conn: &Connection,
    q: &str,
    pat: &str,
    limit: i64,
) -> AppResult<Vec<Candidate>> {
    let mut stmt = conn.prepare(
        "SELECT d.id, d.kb_id, d.title, d.source_kind, d.source_path, \
                substr(d.content, 1, 400), d.updated_at, kb.name \
         FROM knowledge_documents d JOIN knowledge_bases kb ON kb.id = d.kb_id \
         WHERE d.status = 'indexed' \
           AND (d.title LIKE ?1 ESCAPE '\\' OR d.content LIKE ?1 ESCAPE '\\') \
         ORDER BY d.updated_at DESC, d.id DESC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![pat, limit], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, String>(7)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, kb_id, title, source_kind, source_path, content, updated_at, kb_name) = row?;
        let rank = rank_match(q, &title, &content);
        let mut subtitle = format!("知识库：{kb_name} · {source_kind}");
        if let Some(path) = &source_path {
            subtitle.push_str(" · ");
            subtitle.push_str(path);
        }
        out.push((
            rank,
            GlobalSearchResult {
                id: id.clone(),
                category: "knowledge".into(),
                kind: source_kind,
                title: truncate(&title, TITLE_MAX_CHARS),
                subtitle: truncate(&subtitle, SNIPPET_MAX_CHARS),
                snippet: truncate(content.trim(), SNIPPET_MAX_CHARS),
                occurred_at: Some(updated_at),
                status: None,
                priority: None,
                target_id: Some(id),
                parent_id: Some(kb_id),
                workspace_project_id: None,
            },
        ));
    }
    Ok(out)
}

/// 生活效率系统 v1：商品（含最近购买/次数）、生活事件、票据名称。
///
/// 只查有效记录（`deleted_at IS NULL`），参数化 LIKE 并限制每类条数；
/// 结果携带稳定 target_id，供前端打开生活详情。
pub fn search_life(conn: &Connection, q: &str, pat: &str, limit: i64) -> AppResult<Vec<Candidate>> {
    let mut out: Vec<Candidate> = Vec::new();
    let short_date = |iso: &str| -> String { iso.chars().take(10).collect() };

    // 商品：名称 / 归一化名 / 别名 命中；最近购买来自真实事件。
    {
        let mut stmt = conn.prepare(
            "SELECT i.id, i.name, i.note, i.category,
                    (SELECT COUNT(DISTINCT e.id) FROM life_event_items ei
                       JOIN life_events e ON e.id = ei.event_id
                       WHERE ei.item_id = i.id AND e.event_type = 'purchase'
                         AND e.deleted_at IS NULL) AS cnt,
                    (SELECT MAX(e.occurred_at) FROM life_event_items ei
                       JOIN life_events e ON e.id = ei.event_id
                       WHERE ei.item_id = i.id AND e.event_type = 'purchase'
                         AND e.deleted_at IS NULL) AS last_at
             FROM life_items i
             WHERE i.deleted_at IS NULL
               AND (i.name LIKE ?1 ESCAPE '\\' OR i.normalized_name LIKE ?1 ESCAPE '\\'
                    OR i.aliases LIKE ?1 ESCAPE '\\')
             ORDER BY (last_at IS NOT NULL) DESC, last_at DESC, i.name ASC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![pat, limit], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })?;
        for row in rows {
            let (id, name, note, category, count, last_at) = row?;
            let subtitle = match last_at.as_deref() {
                Some(value) if count > 0 => {
                    format!("最近购买 {} · 共 {} 次", short_date(value), count)
                }
                _ => "尚无购买记录".to_string(),
            };
            let snippet = if note.trim().is_empty() {
                category.trim().to_string()
            } else {
                note.trim().to_string()
            };
            let rank = rank_match(q, &name, &snippet);
            out.push((
                rank,
                GlobalSearchResult {
                    id: id.clone(),
                    category: "life".into(),
                    kind: "life_item".into(),
                    title: truncate(&name, TITLE_MAX_CHARS),
                    subtitle,
                    snippet: truncate(&snippet, SNIPPET_MAX_CHARS),
                    occurred_at: last_at,
                    status: None,
                    priority: None,
                    target_id: Some(id),
                    parent_id: None,
                    workspace_project_id: None,
                },
            ));
        }
    }

    // 生活事件：标题 / 描述 / 商家。
    {
        let mut stmt = conn.prepare(
            "SELECT e.id, e.event_type, e.title, e.description, e.occurred_at, e.merchant,
                    (SELECT GROUP_CONCAT(ei.item_name_snapshot, '、')
                       FROM life_event_items ei WHERE ei.event_id = e.id)
             FROM life_events e
             WHERE e.deleted_at IS NULL
               AND (e.title LIKE ?1 ESCAPE '\\' OR e.description LIKE ?1 ESCAPE '\\'
                    OR e.merchant LIKE ?1 ESCAPE '\\')
             ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![pat, limit], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })?;
        for row in rows {
            let (id, event_type, title, description, occurred_at, merchant, names) = row?;
            let kind_label = match event_type.as_str() {
                "purchase" => "购买",
                "maintenance" => "维护",
                _ => "生活",
            };
            let mut subtitle = format!("{} · {}", kind_label, short_date(&occurred_at));
            if !merchant.trim().is_empty() {
                subtitle.push_str(" · ");
                subtitle.push_str(merchant.trim());
            }
            let body = names
                .unwrap_or_default()
                .split('、')
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("、");
            let snippet = if body.is_empty() {
                description.trim().to_string()
            } else {
                body
            };
            let display_title = if title.trim().is_empty() {
                "生活记录".to_string()
            } else {
                title.trim().to_string()
            };
            let rank = rank_match(q, &display_title, &snippet);
            out.push((
                rank,
                GlobalSearchResult {
                    id: id.clone(),
                    category: "life".into(),
                    kind: "life_event".into(),
                    title: truncate(&display_title, TITLE_MAX_CHARS),
                    subtitle,
                    snippet: truncate(&snippet, SNIPPET_MAX_CHARS),
                    occurred_at: Some(occurred_at),
                    status: None,
                    priority: None,
                    target_id: Some(id),
                    parent_id: None,
                    workspace_project_id: None,
                },
            ));
        }
    }

    // 票据：按票据名称/引用查询；返回关联的生活记录 target_id。
    {
        let mut stmt = conn.prepare(
            "SELECT l.id, l.document_name, l.owner_type, l.owner_id, l.transfer_state,
                    l.created_at,
                    (SELECT e.title FROM life_events e
                       WHERE e.id = l.owner_id AND e.deleted_at IS NULL)
             FROM life_document_links l
             WHERE l.deleted_at IS NULL
               AND (l.document_name LIKE ?1 ESCAPE '\\' OR l.document_ref LIKE ?1 ESCAPE '\\')
             ORDER BY l.created_at DESC, l.id DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![pat, limit], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })?;
        for row in rows {
            let (id, name, owner_type, owner_id, transfer_state, created_at, event_title) = row?;
            let display_name = if name.trim().is_empty() {
                "生活票据".to_string()
            } else {
                name.trim().to_string()
            };
            let owner_label = match event_title.as_deref() {
                Some(title) if !title.trim().is_empty() => title.trim().to_string(),
                _ if owner_type == "item" => "关联商品".to_string(),
                _ => "关联记录".to_string(),
            };
            let subtitle = format!("票据 · 关联 {}", owner_label);
            let rank = rank_match(q, &display_name, &owner_label);
            out.push((
                rank,
                GlobalSearchResult {
                    id: id.clone(),
                    category: "life".into(),
                    kind: "life_receipt".into(),
                    title: truncate(&display_name, TITLE_MAX_CHARS),
                    subtitle,
                    snippet: String::new(),
                    occurred_at: Some(created_at),
                    status: Some(transfer_state),
                    priority: None,
                    target_id: Some(owner_id),
                    parent_id: Some(id),
                    workspace_project_id: None,
                },
            ));
        }
    }

    Ok(out)
}

/// 兼容入口：不带项目作用域的全局搜索（既有调用方与测试保持原签名）。
pub fn run_search(
    db: &Db,
    query: &str,
    categories: &[String],
    limit_per_category: u32,
) -> AppResult<GlobalSearchResponse> {
    run_search_scoped(db, query, categories, limit_per_category, None)
}

pub fn run_search_scoped(
    db: &Db,
    query: &str,
    categories: &[String],
    limit_per_category: u32,
    workspace_project_id: Option<&str>,
) -> AppResult<GlobalSearchResponse> {
    for c in categories {
        if !CATEGORIES.contains(&c.as_str()) {
            return Err(invalid_category(c));
        }
    }
    // 空白按未指定处理。未知项目由关联过滤返回空组，无需额外查库。
    let scope = workspace_project_id
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let trimmed = query.trim();
    let query = truncate(trimmed, MAX_QUERY_CHARS);
    let empty = |q: String| GlobalSearchResponse {
        query: q,
        groups: Vec::new(),
        total_returned: 0,
    };
    // 超长的非空 ID 仍表示项目搜索，不能丢弃作用域后查全局。
    if trimmed.is_empty() || scope.is_some_and(|id| id.chars().nth(64).is_some()) {
        return Ok(empty(query));
    }
    let pat = like_pattern(&query);
    let limit = norm_limit(limit_per_category);
    // limit+1：多取一条用于 has_more 探测（结果在 finish_group 截回 limit）。
    let sql_limit = limit as i64 + 1;
    let want = |c: &str| {
        if scope.is_some() && !SCOPE_CATEGORIES.contains(&c) {
            return false;
        }
        categories.is_empty() || categories.iter().any(|x| x == c)
    };

    let mut groups: Vec<GlobalSearchGroup> = Vec::new();
    db.with_read(|conn| {
        // 组顺序固定；仅收录有命中的分组。
        let mut push = |category: &str, candidates: AppResult<Vec<Candidate>>| -> AppResult<()> {
            if let Some(g) = finish_group(category, candidates?, limit) {
                groups.push(g);
            }
            Ok(())
        };
        if want("tasks") {
            push("tasks", search_tasks(conn, &query, &pat, sql_limit, scope))?;
        }
        if want("clipboard") {
            push("clipboard", search_clipboard(conn, &query, &pat, sql_limit))?;
        }
        if want("capture") {
            push("capture", search_capture(conn, &query, &pat, sql_limit))?;
        }
        if want("shelf") {
            push("shelf", search_shelf(conn, &query, &pat, sql_limit, scope))?;
        }
        if want("apps") {
            push("apps", search_apps(conn, &query, &pat, sql_limit))?;
        }
        if want("websites") {
            push("websites", search_websites(conn, &query, &pat, sql_limit))?;
        }
        if want("components") {
            push(
                "components",
                search_components(conn, &query, &pat, sql_limit),
            )?;
        }
        if want("agents") {
            push("agents", search_agents(conn, &query, &pat, sql_limit))?;
        }
        if want("workspace") {
            push(
                "workspace",
                search_workspace(conn, &query, &pat, sql_limit, scope),
            )?;
        }
        if want("planning") {
            push(
                "planning",
                search_planning(conn, &query, &pat, sql_limit, scope),
            )?;
        }
        if want("notes") {
            push("notes", search_notes(conn, &query, sql_limit))?;
        }
        if want("life") {
            push("life", search_life(conn, &query, &pat, sql_limit))?;
        }
        if want("knowledge") {
            push("knowledge", search_knowledge(conn, &query, &pat, sql_limit))?;
        }
        Ok(())
    })?;

    let total_returned = groups.iter().map(|g| g.items.len()).sum();
    Ok(GlobalSearchResponse {
        query,
        groups,
        total_returned,
    })
}
