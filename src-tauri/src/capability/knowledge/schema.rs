//! 列投影、归属与只读访问。

use super::*;

/// v140：受管副本删除意图与业务删除同事务保存，独立于已删除的知识库/文档。
/// 本机队列不带外键或路径唯一约束；跨设备备份不继承删除意图。
pub(crate) const MIGRATION_140: &str = r#"
CREATE TABLE knowledge_managed_delete_jobs (
  id INTEGER PRIMARY KEY,
  kb_id TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  managed_rel_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','failed','done')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_knowledge_managed_delete_jobs_retry
  ON knowledge_managed_delete_jobs(attempts, id) WHERE status IN ('pending','failed');
"#;

pub fn row_to_base(row: &rusqlite::Row<'_>) -> rusqlite::Result<KnowledgeBase> {
    let kind: String = row.get(3)?;
    let project_id: Option<String> = row.get(4)?;
    let workspace_id: Option<String> = row.get(5)?;
    let ownership =
        classify_ownership(&kind, project_id.as_deref(), workspace_id.as_deref()).to_string();
    Ok(KnowledgeBase {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        kind,
        project_id,
        workspace_id,
        ownership,
        favorite: row.get::<_, i64>(6)? != 0,
        doc_count: row.get(7)?,
        indexed_count: row.get(8)?,
        failed_count: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

/// 归属分类：旧 `workspace` 类型仍按项目绑定资源兼容呈现，并标记为 legacy。
pub fn classify_ownership(
    kind: &str,
    project_id: Option<&str>,
    workspace_id: Option<&str>,
) -> &'static str {
    match kind {
        "personal" => "global",
        "project" if project_id.is_some() => "project",
        "workspace" if workspace_id.is_some() => "workspaceLegacy",
        _ => "unowned",
    }
}

/// 列表作用域：管理列表与项目视图必须是不同查询意图（规范 §9.5）。
pub(crate) fn normalize_list_scope(scope: Option<&str>) -> AppResult<&'static str> {
    match scope.map(str::trim).filter(|s| !s.is_empty()) {
        // 缺省保持旧行为（管理界面全量）；项目视图必须显式传 scope。
        None | Some("all") => Ok("all"),
        Some("global") => Ok("global"),
        Some("project") => Ok("project"),
        Some("unowned") => Ok("unowned"),
        Some(other) => Err(AppError::Validation(format!(
            "知识库列表作用域非法: {other}（允许 all|global|project|unowned）"
        ))),
    }
}

/// 知识库列表及其派生资源共用的作用域谓词；None 表示管理全量。
/// 别名与参数序号只能由内部调用方提供，用户值仍使用 SQL 绑定。
pub(crate) fn kb_scope_predicate(
    kb_alias: &str,
    scope: &str,
    project_param: usize,
) -> AppResult<Option<String>> {
    Ok(match normalize_list_scope(Some(scope))? {
        "global" => Some(format!("{kb_alias}.kind = 'personal'")),
        "unowned" => Some(format!(
            "{kb_alias}.kind IN ('project','workspace') \
             AND {kb_alias}.project_id IS NULL AND {kb_alias}.workspace_id IS NULL"
        )),
        "project" => Some(project_kb_visibility(kb_alias, project_param)),
        _ => None,
    })
}

pub const BASE_COLUMNS: &str =
    "kb.id, kb.name, kb.description, kb.kind, kb.project_id, kb.workspace_id, \
    kb.favorite, \
    (SELECT COUNT(*) FROM knowledge_documents d WHERE d.kb_id = kb.id), \
    (SELECT COUNT(*) FROM knowledge_documents d WHERE d.kb_id = kb.id AND d.status = 'indexed'), \
    (SELECT COUNT(*) FROM knowledge_documents d WHERE d.kb_id = kb.id AND d.status = 'failed'), \
    kb.created_at, kb.updated_at";

/// 项目视图下的知识库可见范围（列表 / 详情共用同一口径）：
///
/// 1. 归属该项目的知识库（含旧 `workspace` 绑定）；
/// 2. 全局知识库中**被明确关联到该项目**的文档来源。
///
/// `knowledge_links` 是资源关联，不是权限授权：其他项目的私有知识库即使有一条
/// 文档被关联到本项目，也不能整库进入项目视图（P1 跨项目泄露根因）。
pub fn project_kb_visibility(kb_alias: &str, project_param: usize) -> String {
    let p = project_param;
    format!(
        "({kb}.project_id = ?{p} OR {kb}.workspace_id = ?{p} OR (\
           {kb}.kind = 'personal' AND {kb}.project_id IS NULL AND {kb}.workspace_id IS NULL \
           AND EXISTS(SELECT 1 FROM knowledge_links l JOIN knowledge_documents d ON d.id = l.doc_id \
                      WHERE l.target_kind = 'project' AND l.target_id = ?{p} AND d.kb_id = {kb}.id)))",
        kb = kb_alias,
        p = p
    )
}

/// 单篇文档在项目视图下的可见范围（文档列表 / 详情 / 检索 / 反向链接共用）：
///
/// 1. 所属知识库归属该项目；
/// 2. 所属知识库是全局库，且该文档被明确关联到该项目。
///
/// 其他项目私有库中的文档**即使被关联**也不可见——关联不等于授权。
pub(crate) fn project_doc_visibility(
    doc_alias: &str,
    kb_alias: &str,
    project_param: usize,
) -> String {
    let p = project_param;
    format!(
        "({kb}.project_id = ?{p} OR {kb}.workspace_id = ?{p} OR (\
           {kb}.kind = 'personal' AND {kb}.project_id IS NULL AND {kb}.workspace_id IS NULL \
           AND EXISTS(SELECT 1 FROM knowledge_links l WHERE l.doc_id = {doc}.id \
                      AND l.target_kind = 'project' AND l.target_id = ?{p})))",
        doc = doc_alias,
        kb = kb_alias,
        p = p
    )
}

pub fn normalize_project_ref<'a>(project_id: Option<&'a str>) -> Option<&'a str> {
    project_id.map(str::trim).filter(|v| !v.is_empty())
}

pub fn row_to_doc(row: &rusqlite::Row<'_>) -> rusqlite::Result<KnowledgeDocument> {
    Ok(KnowledgeDocument {
        id: row.get(0)?,
        kb_id: row.get(1)?,
        title: row.get(2)?,
        source_kind: row.get(3)?,
        source_mode: row.get(4)?,
        source_path: row.get(5)?,
        mime: row.get(6)?,
        size_bytes: row.get(7)?,
        content_hash: row.get(8)?,
        status: row.get(9)?,
        error: row.get(10)?,
        chunk_count: row.get(11)?,
        indexed_at: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

pub const DOC_COLUMNS: &str = "id, kb_id, title, source_kind, source_mode, source_path, mime, \
    size_bytes, content_hash, status, error, chunk_count, indexed_at, created_at, updated_at";

/// 带表别名的文档列（顺序必须与 [`row_to_doc`] 的索引一致）。
pub fn doc_columns(alias: &str) -> String {
    DOC_COLUMNS
        .split(", ")
        .map(|column| format!("{alias}.{column}"))
        .collect::<Vec<_>>()
        .join(", ")
}

pub fn read_base(conn: &Connection, id: &str) -> AppResult<KnowledgeBase> {
    conn.query_row(
        &format!("SELECT {BASE_COLUMNS} FROM knowledge_bases kb WHERE kb.id = ?1"),
        [id],
        row_to_base,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("知识库不存在: {id}")))
}

/// 项目视图下读取知识库：不可见与不存在使用同一文案，避免泄露存在性。
pub fn read_base_scoped(conn: &Connection, id: &str, project: &str) -> AppResult<KnowledgeBase> {
    conn.query_row(
        &format!(
            "SELECT {BASE_COLUMNS} FROM knowledge_bases kb \
             WHERE kb.id = ?1 AND {}",
            project_kb_visibility("kb", 2)
        ),
        params![id, project],
        row_to_base,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("知识库不存在: {id}")))
}

pub fn read_doc(conn: &Connection, id: &str) -> AppResult<KnowledgeDocument> {
    conn.query_row(
        &format!("SELECT {DOC_COLUMNS} FROM knowledge_documents WHERE id = ?1"),
        [id],
        row_to_doc,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("知识文档不存在: {id}")))
}

pub fn ensure_kb(conn: &Connection, kb_id: &str) -> AppResult<()> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM knowledge_bases WHERE id = ?1)",
            [kb_id],
            |r| r.get(0),
        )
        .map_err(AppError::from)?;
    if !exists {
        return Err(AppError::NotFound(format!("知识库不存在: {kb_id}")));
    }
    Ok(())
}
