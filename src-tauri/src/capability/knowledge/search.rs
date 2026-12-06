//! 检索与摘要。

use super::*;

// ── 检索 ───────────────────────────────────────────────────────────

pub fn snippet_of(content: &str, query: &str) -> String {
    let lower = content.to_lowercase();
    let q = query.to_lowercase();
    let mut byte_pos = lower.find(&q).unwrap_or(0).min(content.len());
    while byte_pos > 0 && !content.is_char_boundary(byte_pos) {
        byte_pos -= 1;
    }
    let char_pos = content[..byte_pos].chars().count();
    let chars: Vec<char> = content.chars().collect();
    let start = char_pos.saturating_sub(80);
    let end = (char_pos + query.chars().count() + 140).min(chars.len());
    let mut text: String = chars[start..end].iter().collect();
    if start > 0 {
        text.insert(0, '…');
    }
    if end < chars.len() {
        text.push('…');
    }
    text.replace('\n', " ")
}

#[allow(clippy::too_many_arguments)]
pub fn search_impl(
    db: &Db,
    query: &str,
    kb_ids: &[String],
    source_kind: Option<&str>,
    project_id: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<KnowledgeSearchPage> {
    db.with_read(|conn| search_in_conn(conn, query, kb_ids, source_kind, project_id, limit, offset))
}

/// 在已持有的连接内检索（供上下文装配等同一只读事务复用，避免嵌套取连接）。
pub fn search_in_conn(
    conn: &Connection,
    query: &str,
    kb_ids: &[String],
    source_kind: Option<&str>,
    project_id: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<KnowledgeSearchPage> {
    search_scoped_in_conn(
        conn,
        query,
        kb_ids,
        source_kind,
        project_id,
        if project_id.is_some() {
            "project"
        } else {
            "all"
        },
        limit,
        offset,
    )
}

/// 明确查询意图：all 供管理检索；global/project 供界面与执行层共用。
#[allow(clippy::too_many_arguments)]
pub fn search_scoped_impl(
    db: &Db,
    query: &str,
    kb_ids: &[String],
    source_kind: Option<&str>,
    project_id: Option<&str>,
    scope: &str,
    limit: u32,
    offset: u32,
) -> AppResult<KnowledgeSearchPage> {
    db.with_read(|conn| {
        search_scoped_in_conn(
            conn,
            query,
            kb_ids,
            source_kind,
            project_id,
            scope,
            limit,
            offset,
        )
    })
}

#[allow(clippy::too_many_arguments)]
pub fn search_scoped_in_conn(
    conn: &Connection,
    query: &str,
    kb_ids: &[String],
    source_kind: Option<&str>,
    project_id: Option<&str>,
    scope: &str,
    limit: u32,
    offset: u32,
) -> AppResult<KnowledgeSearchPage> {
    let project_id = normalize_project_ref(project_id);
    match scope {
        "project" if project_id.is_none() => {
            return Err(AppError::Validation("项目检索需要 projectId".into()))
        }
        "global" | "project" | "all" | "unowned" => {}
        _ => {
            return Err(AppError::Validation(
                "检索作用域必须为 global|project|all|unowned".into(),
            ))
        }
    }
    if scope == "project" {
        super::super::check_project(conn, project_id)?;
    }
    // 全局查询不得因传入项目编号或空 kbIds 变成全量管理查询。
    let project_id = if scope == "project" { project_id } else { None };
    let q = query.trim();
    if q.is_empty() {
        return Err(AppError::Validation("搜索关键词不能为空".into()));
    }
    let q = truncate_chars(q, 100);
    if let Some(k) = source_kind.map(str::trim).filter(|v| !v.is_empty()) {
        normalize_source_kind(k)?;
    }
    let project = project_id.map(str::trim).filter(|v| !v.is_empty());
    let limit = limit.clamp(1, MAX_SEARCH_LIMIT) as usize;
    let offset = offset.min(10_000) as usize;
    let pat = like_pattern(&q);
    let prefix = format!(
        "{}%",
        q.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );

    let mut kb_filter = String::new();
    let global_filter = if scope == "global" {
        " AND kb.kind='personal' AND kb.project_id IS NULL AND kb.workspace_id IS NULL"
    } else if scope == "unowned" {
        " AND kb.kind IN ('project','workspace') AND kb.project_id IS NULL AND kb.workspace_id IS NULL"
    } else {
        ""
    };
    if !kb_ids.is_empty() {
        // 显式编号必须接在 ?1..?7 之后：匿名 ? 会与后面的 ?6/?7 复用编号，
        // 造成参数个数与绑定值不一致（SQLite InvalidParameterCount）。
        let placeholders = (8..8 + kb_ids.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",");
        kb_filter = format!(" AND d.kb_id IN ({placeholders})");
    }

    {
        let hit_scope = project_doc_visibility("d", "kb", 5);
        // 检索契约是「一篇文档最多一条命中」，因此必须先按文档归并、再按文档分页。
        // 旧实现直接对 chunk 行 LIMIT/OFFSET 后再去重，offset 单位是 chunk 行，
        // 与 COUNT(DISTINCT d.id) 的文档单位不一致；limit*4 只是不可靠的补偿。
        // CTE 内为每篇文档挑选一条命中分块：优先正文真实命中的块，其次最小 ordinal，
        // 这样标题命中也有稳定分块可展示，且重叠窗口不会产生第二条文档命中。
        let sql = format!(
            "WITH matched AS ( \
                SELECT c.doc_id, c.kb_id, kb.name AS kb_name, d.title, d.source_kind, d.source_path, \
                       c.content, c.start_offset, d.status, d.updated_at, c.ordinal, \
                       CASE WHEN d.title = ?1 THEN 0 WHEN d.title LIKE ?2 ESCAPE '\\' THEN 1 \
                            WHEN d.title LIKE ?3 ESCAPE '\\' THEN 2 ELSE 3 END AS rank, \
                       CASE WHEN c.content LIKE ?3 ESCAPE '\\' THEN 0 ELSE 1 END AS body_match \
                FROM knowledge_chunks c \
                JOIN knowledge_documents d ON d.id = c.doc_id \
                JOIN knowledge_bases kb ON kb.id = d.kb_id \
                WHERE d.status = 'indexed' \
                  AND (?4 IS NULL OR d.source_kind = ?4) \
                  AND (?5 IS NULL OR {hit_scope}) \
                  AND (c.content LIKE ?3 ESCAPE '\\' OR d.title LIKE ?3 ESCAPE '\\'){kb_filter}{global_filter} \
             ), ranked AS ( \
                SELECT *, ROW_NUMBER() OVER ( \
                    PARTITION BY doc_id ORDER BY body_match ASC, ordinal ASC \
                ) AS rn \
                FROM matched \
             ) \
             SELECT doc_id, kb_id, kb_name, title, source_kind, source_path, content, start_offset, \
                    status, updated_at, rank \
             FROM ranked \
             WHERE rn = 1 \
             ORDER BY rank ASC, updated_at DESC, doc_id ASC \
             LIMIT ?6 OFFSET ?7"
        );
        let mut values: Vec<Box<dyn rusqlite::ToSql>> = vec![
            Box::new(q.clone()),
            Box::new(prefix.clone()),
            Box::new(pat.clone()),
            Box::new(source_kind.map(str::to_string)),
            Box::new(project.map(str::to_string)),
            Box::new(limit as i64),
            Box::new(offset as i64),
        ];
        for id in kb_ids {
            values.push(Box::new(id.clone()));
        }
        let refs: Vec<&dyn rusqlite::ToSql> = values.iter().map(|v| v.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, i64>(10)?,
            ))
        })?;
        let mut hits: Vec<KnowledgeSearchHit> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for row in rows {
            let (
                doc_id,
                kb_id,
                kb_name,
                title,
                source_kind,
                source_path,
                chunk,
                offset_chars,
                status,
                updated_at,
                rank,
            ) = row?;
            if !seen.insert(doc_id.clone()) {
                continue;
            }
            hits.push(KnowledgeSearchHit {
                doc_id,
                kb_id,
                kb_name,
                title: title.clone(),
                source_kind,
                source_path,
                snippet: snippet_of(&chunk, &q),
                chunk_offset: offset_chars,
                rank: rank.clamp(0, 3) as u8,
                status,
                updated_at,
            });
            if hits.len() >= limit {
                break;
            }
        }
        // 同一过滤条件下的文档总数（去重）。
        let count_scope = project_doc_visibility("d", "kb", 2);
        let mut count_sql = format!(
            "SELECT COUNT(DISTINCT d.id) FROM knowledge_chunks c \
             JOIN knowledge_documents d ON d.id = c.doc_id \
             JOIN knowledge_bases kb ON kb.id = d.kb_id \
             WHERE d.status='indexed' \
               AND (?1 IS NULL OR d.source_kind = ?1) \
               AND (?2 IS NULL OR {count_scope}) \
               AND (c.content LIKE ?3 ESCAPE '\\' OR d.title LIKE ?3 ESCAPE '\\'){global_filter}",
        );
        if !kb_ids.is_empty() {
            count_sql.push_str(&format!(
                " AND d.kb_id IN ({})",
                vec!["?"; kb_ids.len()].join(",")
            ));
        }
        let mut count_values: Vec<Box<dyn rusqlite::ToSql>> = vec![
            Box::new(source_kind.map(str::to_string)),
            Box::new(project.map(str::to_string)),
            Box::new(pat.clone()),
        ];
        for id in kb_ids {
            count_values.push(Box::new(id.clone()));
        }
        let count_refs: Vec<&dyn rusqlite::ToSql> =
            count_values.iter().map(|v| v.as_ref()).collect();
        let total: i64 = conn.query_row(&count_sql, count_refs.as_slice(), |r| r.get(0))?;
        Ok(KnowledgeSearchPage {
            query: q.clone(),
            total,
            has_more: offset.saturating_add(hits.len()) < total as usize,
            hits,
            limit,
            offset,
        })
    }
}
