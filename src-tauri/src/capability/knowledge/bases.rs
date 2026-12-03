//! 知识库 CRUD。

use super::*;

// ── 知识库 CRUD ────────────────────────────────────────────────────

pub fn list_bases_impl(
    db: &Db,
    query: Option<&str>,
    kind: Option<&str>,
) -> AppResult<Vec<KnowledgeBase>> {
    let q = query.map(str::trim).filter(|v| !v.is_empty());
    let kind = kind.map(str::trim).filter(|v| !v.is_empty());
    if let Some(k) = kind {
        normalize_kind(k)?;
    }
    db.with_read(|conn| {
        let sql = format!(
            "SELECT {BASE_COLUMNS} FROM knowledge_bases kb \
             WHERE (?1 IS NULL OR kb.name LIKE ?1 ESCAPE '\\' OR kb.description LIKE ?1 ESCAPE '\\') \
               AND (?2 IS NULL OR kb.kind = ?2) \
             ORDER BY kb.favorite DESC, kb.updated_at DESC, kb.id"
        );
        let pat = q.map(like_pattern);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![pat, kind], row_to_base)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

/// 按作用域列出知识库（规范 §9.4 / §9.5）：管理全量、全局、项目、未归属是四种查询意图。
///
/// 项目视图必须显式传 `project_id`：返回「该项目拥有（含旧 workspace 绑定）」以及
/// 「全局知识库中确有文档明确关联到该项目」的知识库。
///
/// 其他项目的私有知识库**不会**因为一条文档关联就整库出现在结果里：关联不是授权。
pub fn list_bases_scoped_impl(
    db: &Db,
    query: Option<&str>,
    kind: Option<&str>,
    scope: Option<&str>,
    project_id: Option<&str>,
) -> AppResult<Vec<KnowledgeBase>> {
    let q = query.map(str::trim).filter(|v| !v.is_empty());
    let kind = kind.map(str::trim).filter(|v| !v.is_empty());
    if let Some(k) = kind {
        normalize_kind(k)?;
    }
    let scope = normalize_list_scope(scope)?;
    let project = project_id.map(str::trim).filter(|v| !v.is_empty());
    if scope == "project" && project.is_none() {
        return Err(AppError::Validation("项目视图需要 projectId".into()));
    }
    let pat = q.map(like_pattern);
    let mut sql = format!(
        "SELECT {BASE_COLUMNS} FROM knowledge_bases kb \
         WHERE (?1 IS NULL OR kb.name LIKE ?1 ESCAPE '\\' OR kb.description LIKE ?1 ESCAPE '\\') \
           AND (?2 IS NULL OR kb.kind = ?2)"
    );
    let mut values: Vec<Box<dyn rusqlite::ToSql>> =
        vec![Box::new(pat), Box::new(kind.map(str::to_string))];
    match scope {
        "global" => sql.push_str(" AND kb.kind = 'personal'"),
        "unowned" => sql.push_str(
            " AND kb.kind IN ('project','workspace') \
               AND kb.project_id IS NULL AND kb.workspace_id IS NULL",
        ),
        "project" => {
            sql.push_str(" AND ");
            sql.push_str(&project_kb_visibility("kb", 3));
            values.push(Box::new(project.unwrap_or_default().to_string()));
        }
        _ => {}
    }
    sql.push_str(" ORDER BY kb.favorite DESC, kb.updated_at DESC, kb.id");
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&sql)?;
        let refs: Vec<&dyn rusqlite::ToSql> = values.iter().map(|v| v.as_ref()).collect();
        let rows = stmt.query_map(refs.as_slice(), row_to_base)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

/// 知识库详情。`project_id` 非空时按项目视图过滤：
/// 全局库只返回明确关联到该项目的文档，其他项目私有库直接不可见。
pub fn get_base_impl(
    db: &Db,
    id: &str,
    project_id: Option<&str>,
) -> AppResult<KnowledgeBaseDetail> {
    let project = normalize_project_ref(project_id);
    db.with_read(|conn| {
        let base = match project {
            Some(project) => read_base_scoped(conn, id, project)?,
            None => read_base(conn, id)?,
        };
        let sql = format!(
            "SELECT {} FROM knowledge_documents d JOIN knowledge_bases kb ON kb.id = d.kb_id \
             WHERE d.kb_id = ?1 AND (?2 IS NULL OR {}) \
             ORDER BY d.updated_at DESC, d.id LIMIT 20",
            doc_columns("d"),
            project_doc_visibility("d", "kb", 2)
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![id, project], row_to_doc)?;
        let docs = rows.collect::<Result<Vec<_>, _>>()?;
        Ok(KnowledgeBaseDetail {
            base,
            recent_documents: docs,
        })
    })
}

pub fn create_base_impl(db: &Db, input: KnowledgeBaseInput) -> AppResult<KnowledgeBase> {
    let name = check_text(&input.name, "知识库名称", 80)?;
    if input.description.chars().count() > 500 {
        return Err(AppError::Validation("知识库描述超过 500 字符".into()));
    }
    let kind = normalize_kind(&input.kind)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        let (project_id, workspace_id) =
            super::normalize_kb_binding(conn, kind, input.project_id.as_deref(), input.workspace_id.as_deref())?;
        conn.execute(
            "INSERT INTO knowledge_bases(id,name,description,kind,project_id,workspace_id,favorite,created_at,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,0,?7,?7)",
            params![id, name, input.description.trim(), kind, project_id, workspace_id, now],
        )?;
        read_base(conn, &id)
    })
}

pub fn update_base_impl(db: &Db, id: &str, input: KnowledgeBasePatch) -> AppResult<KnowledgeBase> {
    let name = check_text(&input.name, "知识库名称", 80)?;
    if input.description.chars().count() > 500 {
        return Err(AppError::Validation("知识库描述超过 500 字符".into()));
    }
    let kind = normalize_kind(&input.kind)?;
    let now = now_iso();
    db.with_conn(|conn| {
        ensure_kb(conn, id)?;
        let (project_id, workspace_id) = super::normalize_kb_binding(
            conn,
            kind,
            input.project_id.as_deref(),
            input.workspace_id.as_deref(),
        )?;
        conn.execute(
            "UPDATE knowledge_bases SET name=?2, description=?3, kind=?4, project_id=?5, \
             workspace_id=?6, updated_at=?7 WHERE id=?1",
            params![
                id,
                name,
                input.description.trim(),
                kind,
                project_id,
                workspace_id,
                now
            ],
        )?;
        read_base(conn, id)
    })
}

pub fn set_favorite_impl(db: &Db, id: &str, favorite: bool) -> AppResult<KnowledgeBase> {
    db.with_conn(|conn| {
        ensure_kb(conn, id)?;
        conn.execute(
            "UPDATE knowledge_bases SET favorite=?2, updated_at=?3 WHERE id=?1",
            params![id, i64::from(favorite), now_iso()],
        )?;
        read_base(conn, id)
    })
}

/// 删除知识库：级联删除文档/分块/关联；导入模式的受管副本一并删除，原文件永不删除。
pub fn delete_base_impl(db: &Db, data_dir: &Path, id: &str) -> AppResult<DeleteKbReport> {
    let managed: Vec<String> = db.with_read(|conn| {
        ensure_kb(conn, id)?;
        let mut stmt = conn.prepare(
            "SELECT managed_rel_path FROM knowledge_documents \
             WHERE kb_id = ?1 AND managed_rel_path IS NOT NULL AND managed_rel_path <> ''",
        )?;
        let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })?;
    let deleted_docs = db.with_conn(|conn| {
        ensure_kb(conn, id)?;
        let n = conn.execute("DELETE FROM knowledge_bases WHERE id = ?1", [id])?;
        Ok::<_, AppError>(n)
    })?;
    let mut deleted_copies = 0usize;
    let root = knowledge_root(data_dir);
    for rel in managed {
        if let Some(path) = safe_managed_path(&root, &rel) {
            if std::fs::remove_file(&path).is_ok() {
                deleted_copies += 1;
            }
        }
    }
    let _ = std::fs::remove_dir(root.join(id));
    Ok(DeleteKbReport {
        deleted_docs,
        deleted_copies,
    })
}

pub fn safe_managed_path(root: &Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.split(['/', '\\']).any(|p| p == ".." || p.is_empty()) {
        return None;
    }
    let path = root.join(rel);
    // 词法上必须仍在受管根内（rel 由后端生成，此处是防御性检查）。
    if !path.starts_with(root) {
        return None;
    }
    Some(path)
}

// ── 文档列表与详情 ────────────────────────────────────────────────

/// 列出知识库文档。`project_id` 非空时执行项目视图作用域：
/// 只能列出该项目可见的文档（全局库仅限明确关联的文档），
/// 其他项目的私有库与不存在使用同一文案。
#[allow(clippy::too_many_arguments)]
pub fn list_documents_impl(
    db: &Db,
    kb_id: &str,
    query: Option<&str>,
    status: Option<&str>,
    source_kind: Option<&str>,
    offset: usize,
    limit: usize,
    project_id: Option<&str>,
) -> AppResult<DocumentPage> {
    let limit = limit.clamp(1, 200);
    let q = query.map(str::trim).filter(|v| !v.is_empty());
    let project = normalize_project_ref(project_id);
    if let Some(s) = status.map(str::trim).filter(|v| !v.is_empty()) {
        if !matches!(s, "pending" | "indexed" | "failed") {
            return Err(AppError::Validation("文档状态筛选非法".into()));
        }
    }
    if let Some(k) = source_kind.map(str::trim).filter(|v| !v.is_empty()) {
        normalize_source_kind(k)?;
    }
    db.with_read(|conn| {
        match project {
            Some(project) => {
                // 不可见的库按「不存在」处理，避免跨项目探测。
                read_base_scoped(conn, kb_id, project)?;
            }
            None => ensure_kb(conn, kb_id)?,
        }
        let pat = q.map(like_pattern);
        let status = status.map(str::trim).filter(|v| !v.is_empty());
        let source_kind = source_kind.map(str::trim).filter(|v| !v.is_empty());
        let total: i64 = conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM knowledge_documents d \
                 JOIN knowledge_bases kb ON kb.id = d.kb_id WHERE d.kb_id=?1 \
                 AND (?2 IS NULL OR d.title LIKE ?2 ESCAPE '\\') \
                 AND (?3 IS NULL OR d.status=?3) AND (?4 IS NULL OR d.source_kind=?4) \
                 AND (?5 IS NULL OR {})",
                project_doc_visibility("d", "kb", 5)
            ),
            params![kb_id, pat, status, source_kind, project],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM knowledge_documents d JOIN knowledge_bases kb ON kb.id = d.kb_id \
             WHERE d.kb_id=?1 \
             AND (?2 IS NULL OR d.title LIKE ?2 ESCAPE '\\') \
             AND (?3 IS NULL OR d.status=?3) AND (?4 IS NULL OR d.source_kind=?4) \
             AND (?7 IS NULL OR {}) \
             ORDER BY d.updated_at DESC, d.id LIMIT ?5 OFFSET ?6",
            doc_columns("d"),
            project_doc_visibility("d", "kb", 7)
        ))?;
        let rows = stmt.query_map(
            params![
                kb_id,
                pat,
                status,
                source_kind,
                limit as i64,
                offset as i64,
                project
            ],
            row_to_doc,
        )?;
        let documents = rows.collect::<Result<Vec<_>, _>>()?;
        let has_more = offset.saturating_add(documents.len()) < total as usize;
        Ok(DocumentPage {
            documents,
            total,
            offset,
            limit,
            has_more,
        })
    })
}
