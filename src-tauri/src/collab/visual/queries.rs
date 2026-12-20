//! 文档读取、列表与检索（自 visual.rs 1476–1639 行拆分）。

use super::*;

pub fn load_document(conn: &Connection, id: &str) -> AppResult<VisualDocument> {
    let mut document = conn
        .query_row(
            &format!("SELECT {COLS} FROM collab_visual_docs WHERE id=?1"),
            rusqlite::params![id],
            map_doc_row,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("可视化文档不存在".to_string()))?;
    document.template_origin =
        super::super::visual_resources::create::load_template_origin(conn, &document)?;
    Ok(document)
}

pub fn get_document(conn: &Connection, actor: &Actor, id: &str) -> AppResult<VisualDocument> {
    actor.require(Capability::VisualRead)?;
    let doc = load_accessible_document(conn, actor, id, false)?;
    Ok(doc)
}

/// 新工作空间入口：按项目根读取单文档，跨根一律拒绝。
pub fn get_document_in_workspace(
    conn: &Connection,
    actor: &Actor,
    workspace_project_id: &str,
    id: &str,
) -> AppResult<VisualDocument> {
    actor.require(Capability::VisualRead)?;
    super::super::actor::conceal_object_existence(
        actor,
        (|| {
            assert_workspace_scope(conn, actor, workspace_project_id)?;
            let scope = resolve_workspace_scope(conn, workspace_project_id)?;
            let doc = load_accessible_document(conn, actor, id, false)?;
            let doc_scope = document_scope(conn, &doc)?;
            match doc_scope {
                Some(doc_scope) if doc_scope.workspace_project_id == scope.workspace_project_id => {
                    Ok(doc)
                }
                Some(_) => Err(AppError::Forbidden("可视化文档不属于该项目".to_string())),
                None => Err(AppError::NotFound(
                    "可视化文档不存在或尚未映射到项目".to_string(),
                )),
            }
        })(),
    )
}

pub fn list_documents(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    kind: Option<&str>,
    page: Option<i64>,
    page_size: Option<i64>,
) -> AppResult<Page<VisualDocument>> {
    actor.require(Capability::VisualRead)?;
    assert_project_scope(conn, actor, project_id)?;
    let (page, size, offset) = page_args(page, page_size);
    let total: i64 = match kind {
        Some(k) => {
            validate_enum(k, "可视化类型", VISUAL_KINDS)?;
            conn.query_row(
                "SELECT COUNT(*) FROM collab_visual_docs WHERE project_id=?1 AND kind=?2",
                rusqlite::params![project_id, k],
                |r| r.get(0),
            )?
        }
        None => conn.query_row(
            "SELECT COUNT(*) FROM collab_visual_docs WHERE project_id=?1",
            rusqlite::params![project_id],
            |r| r.get(0),
        )?,
    };
    let sql = match kind {
        Some(_) => format!(
            "SELECT {COLS} FROM collab_visual_docs WHERE project_id=?1 AND kind=?2 \
             ORDER BY updated_at DESC LIMIT ?3 OFFSET ?4"
        ),
        None => format!(
            "SELECT {COLS} FROM collab_visual_docs WHERE project_id=?1 \
             ORDER BY updated_at DESC LIMIT ?2 OFFSET ?3"
        ),
    };
    let mut stmt = conn.prepare(&sql)?;
    let items = match kind {
        Some(k) => stmt
            .query_map(rusqlite::params![project_id, k, size, offset], map_doc_row)?
            .collect::<Result<Vec<_>, _>>()?,
        None => stmt
            .query_map(rusqlite::params![project_id, size, offset], map_doc_row)?
            .collect::<Result<Vec<_>, _>>()?,
    };
    Ok(Page::new(items, total, page, size))
}

/// 新工作空间入口：按项目根聚合其下所有计划的文档。
///
/// 旧行 `workspace_project_id=''` 时按 `project_id` 现算归属，避免 v78 回填遗漏导致
/// 工作空间列表“看得见项目、看不见文档”。
pub fn list_documents_in_workspace(
    conn: &Connection,
    actor: &Actor,
    workspace_project_id: &str,
    kind: Option<&str>,
    page: Option<i64>,
    page_size: Option<i64>,
) -> AppResult<Page<VisualDocument>> {
    search_documents_in_workspace(
        conn,
        actor,
        workspace_project_id,
        kind,
        page,
        page_size,
        None,
    )
}

pub fn search_documents_in_workspace(
    conn: &Connection,
    actor: &Actor,
    workspace_project_id: &str,
    kind: Option<&str>,
    page: Option<i64>,
    page_size: Option<i64>,
    query: Option<&str>,
) -> AppResult<Page<VisualDocument>> {
    actor.require(Capability::VisualRead)?;
    let scope = resolve_workspace_scope(conn, workspace_project_id)?;
    assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
    if let Some(kind) = kind {
        validate_enum(kind, "可视化类型", VISUAL_KINDS)?;
    }
    let query = query.map(str::trim).filter(|query| !query.is_empty());
    if query.is_some_and(|query| query.chars().count() > 256) {
        return Err(AppError::Validation(
            "可视化搜索最多 256 个字符".to_string(),
        ));
    }
    let (page, size, offset) = page_args(page, page_size);
    let filters = "(workspace_project_id=?1 OR (workspace_project_id='' AND project_id IN \
                     (SELECT id FROM planning_projects WHERE workspace_project_id=?1))) \
                   AND (?2 IS NULL OR kind=?2) \
                   AND (?3 IS NULL OR instr(lower(title),lower(?3))>0 \
                                   OR instr(lower(description),lower(?3))>0)";
    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM collab_visual_docs WHERE {filters}"),
        rusqlite::params![workspace_project_id, kind, query],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM collab_visual_docs WHERE {filters} \
         ORDER BY updated_at DESC, id DESC LIMIT ?4 OFFSET ?5"
    ))?;
    let items = stmt
        .query_map(
            rusqlite::params![workspace_project_id, kind, query, size, offset],
            map_doc_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Page::new(items, total, page, size))
}

