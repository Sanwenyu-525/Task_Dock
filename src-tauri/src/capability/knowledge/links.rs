//! 文档关联与反向链接。

use super::*;

// ── 关联 ───────────────────────────────────────────────────────────

/// 项目根路径（解析项目/计划 id 后读取 `root_path`）；空路径视为无根。
pub fn project_root_path(conn: &Connection, project: &str) -> AppResult<Option<String>> {
    let Some(root_id) = crate::project_hub::service::resolve_project_root(conn, project)? else {
        return Ok(None);
    };
    let root: Option<String> = conn
        .query_row(
            "SELECT root_path FROM workspace_projects WHERE id=?1",
            [&root_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(root.filter(|p| !p.trim().is_empty()))
}

pub fn canonical_best_effort(path: &Path) -> PathBuf {
    if let Ok(canonical) = std::fs::canonicalize(path) {
        return canonical;
    }
    // 文件可能尚不存在：规范化父目录后拼回文件名，仍能识别 `..`/符号链接逃逸。
    if let Some(parent) = path.parent() {
        if let Ok(canonical_parent) = std::fs::canonicalize(parent) {
            return canonical_parent.join(path.file_name().unwrap_or_default());
        }
    }
    path.to_path_buf()
}

pub fn comparable_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

/// 文件是否确实位于项目根之下：规范化路径并拒绝 `..`、同名前缀与符号链接逃逸。
///
/// 仅比较字符串前缀会误放行 `root\..\secret` 与 `root-backup\x`；这里用
/// `canonicalize`（父目录兜底）后按路径分隔符比较，大小写按 Windows 语义忽略。
pub fn path_within_project_root(path: &str, root: &str) -> bool {
    let (Ok(path), Ok(root)) = (
        crate::file_workspace::validate_abs_path(path),
        crate::file_workspace::validate_abs_path(root),
    ) else {
        return false;
    };
    let path = comparable_path(&canonical_best_effort(&path));
    let root = comparable_path(&canonical_best_effort(&root));
    if root.is_empty() {
        return false;
    }
    path == root || path.starts_with(&format!("{root}\\"))
}

/// 单条关联在项目视图下是否可见。
pub fn link_visible_in_project(
    conn: &Connection,
    link: &KnowledgeLink,
    project: &str,
) -> AppResult<bool> {
    match link.target_kind.as_str() {
        "project" => Ok(link.target_id == project),
        "task" => conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM workspace_task_links tl \
                 WHERE tl.task_id=?1 AND tl.project_id=?2)",
                params![link.target_id, project],
                |r| r.get::<_, bool>(0),
            )
            .map_err(AppError::from),
        "file" => match project_root_path(conn, project)? {
            Some(root) => Ok(path_within_project_root(&link.target_id, &root)),
            None => Ok(false),
        },
        // note / agent_session / workflow 没有项目归属，项目视图一律隐藏（fail-closed）。
        _ => Ok(false),
    }
}

/// 读取文档关联。
///
/// `project = None` 是全局管理视图，返回全部关联（一个全局文档可以同时关联多个项目）。
/// `project = Some(p)` 是项目视图：只返回「该项目合法可见」的关联，绝不泄露其他项目的
/// 关联 id / 标签 / 资源元数据：
/// - `project`：目标就是当前项目；
/// - `task`：任务确实关联到当前项目（`workspace_task_links`）；
/// - `file`：路径规范化后确实位于该项目 `root_path` 之下（拒绝 `..`/符号链接逃逸）；
/// - 其余类型（note / agent_session / workflow）在项目视图下一律隐藏（fail-closed）。
/// 这条规则只作用于「关联元数据」，文档正文与文档可见性仍由 `project_doc_visibility`
/// 独立判定，两者不互相放行。
pub fn read_links(
    conn: &Connection,
    doc_id: &str,
    project: Option<&str>,
) -> AppResult<Vec<KnowledgeLink>> {
    let mut stmt = conn.prepare(
        "SELECT l.id, l.doc_id, l.target_kind, l.target_id, l.label, l.created_at \
         FROM knowledge_links l WHERE l.doc_id=?1 ORDER BY l.created_at, l.id",
    )?;
    let rows = stmt.query_map(params![doc_id], |r| {
        Ok(KnowledgeLink {
            id: r.get(0)?,
            doc_id: r.get(1)?,
            target_kind: r.get(2)?,
            target_id: r.get(3)?,
            label: r.get(4)?,
            created_at: r.get(5)?,
        })
    })?;
    let mut links = Vec::new();
    for row in rows {
        let link = row?;
        if let Some(project) = project {
            if !link_visible_in_project(conn, &link, project)? {
                continue;
            }
        }
        links.push(link);
    }
    Ok(links)
}

pub fn target_exists(conn: &Connection, kind: &str, id: &str) -> AppResult<bool> {
    let sql = match kind {
        "task" => "SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1)",
        "project" => "SELECT EXISTS(SELECT 1 FROM workspace_projects WHERE id=?1)",
        "note" => "SELECT EXISTS(SELECT 1 FROM notes WHERE id=?1)",
        "agent_session" => "SELECT EXISTS(SELECT 1 FROM agent_sessions WHERE id=?1)",
        "workflow" => "SELECT EXISTS(SELECT 1 FROM workflows WHERE id=?1)",
        "file" => {
            let path = crate::file_workspace::validate_abs_path(id)?;
            return Ok(path.exists());
        }
        _ => return Err(AppError::Validation(format!("关联目标类型非法: {kind}"))),
    };
    conn.query_row(sql, [id], |r| r.get(0))
        .map_err(AppError::from)
}

/// 文档在项目视图中是否可见（与列表 / 详情同一口径）。供写入前校验复用。
pub fn doc_visible_in_project(conn: &Connection, doc_id: &str, project: &str) -> AppResult<bool> {
    conn.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM knowledge_documents d \
             JOIN knowledge_bases kb ON kb.id = d.kb_id \
             WHERE d.id = ?1 AND {})",
            project_doc_visibility("d", "kb", 2)
        ),
        params![doc_id, project],
        |r| r.get(0),
    )
    .map_err(AppError::from)
}

pub fn add_link_impl(
    db: &Db,
    doc_id: &str,
    target_kind: &str,
    target_id: &str,
    label: &str,
    project_id: Option<&str>,
) -> AppResult<Vec<KnowledgeLink>> {
    let target_id = target_id.trim();
    if target_id.is_empty() || target_id.chars().count() > 4096 {
        return Err(AppError::Validation("关联目标标识非法".into()));
    }
    if label.chars().count() > 120 || label.chars().any(char::is_control) {
        return Err(AppError::Validation(
            "关联标签超过 120 字符或含控制字符".into(),
        ));
    }
    let project = normalize_project_ref(project_id);
    db.with_conn(|conn| {
        let doc = read_doc(conn, doc_id)?;
        let base = read_base(conn, &doc.kb_id)?;
        if let Some(project) = project {
            if !doc_visible_in_project(conn, doc_id, project)? {
                return Err(AppError::NotFound(format!("知识文档不存在: {doc_id}")));
            }
        }
        // 项目私有文档只能关联到所属项目：跨项目共享必须另行设计显式授权，
        // 不能靠一条 knowledge_links 记录把私有内容“关联”给其他项目。
        if target_kind == "project" {
            if let Some(owner) = base.project_id.as_deref().or(base.workspace_id.as_deref()) {
                if owner != target_id {
                    return Err(AppError::Validation(
                        "项目私有知识文档只能关联到所属项目；跨项目共享需要独立授权".into(),
                    ));
                }
            }
        }
        if !target_exists(conn, target_kind, target_id)? {
            return Err(AppError::NotFound(format!(
                "关联目标不存在: {target_kind}/{target_id}"
            )));
        }
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT OR IGNORE INTO knowledge_links(id,doc_id,target_kind,target_id,label,created_at) \
             VALUES (?1,?2,?3,?4,?5,?6)",
            params![id, doc_id, target_kind, target_id, label.trim(), now_iso()],
        )?;
        read_links(conn, doc_id, project)
    })
}

pub fn remove_link_impl(
    db: &Db,
    doc_id: &str,
    link_id: &str,
    project_id: Option<&str>,
) -> AppResult<Vec<KnowledgeLink>> {
    let project = normalize_project_ref(project_id);
    db.with_conn(|conn| {
        // 项目视图下只能操作本项目可见的文档；跨项目删除一律按不存在处理，
        // 不区分「无权」与「不存在」，避免形成跨项目探测入口。
        if let Some(project) = project {
            if !doc_visible_in_project(conn, doc_id, project)? {
                return Err(AppError::NotFound(format!("知识文档不存在: {doc_id}")));
            }
            // 项目视图只允许删除本项目可见的关联（与 read_links 同一口径）；
            // 跨项目/越界路径一律按不存在处理，不形成探测入口。
            let links = read_links(conn, doc_id, Some(project))?;
            if !links.iter().any(|link| link.id == link_id) {
                return Err(AppError::NotFound("知识关联不存在".into()));
            }
        } else {
            read_doc(conn, doc_id)?;
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM knowledge_links WHERE id=?1 AND doc_id=?2)",
                params![link_id, doc_id],
                |r| r.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound("知识关联不存在".into()));
            }
        }
        conn.execute(
            "DELETE FROM knowledge_links WHERE id=?1 AND doc_id=?2",
            params![link_id, doc_id],
        )?;
        read_links(conn, doc_id, project)
    })
}

pub fn list_links_impl(
    db: &Db,
    doc_id: &str,
    project_id: Option<&str>,
) -> AppResult<Vec<KnowledgeLink>> {
    let project = normalize_project_ref(project_id);
    db.with_read(|conn| {
        if let Some(project) = project {
            if !doc_visible_in_project(conn, doc_id, project)? {
                return Err(AppError::NotFound(format!("知识文档不存在: {doc_id}")));
            }
        } else {
            read_doc(conn, doc_id)?;
        }
        read_links(conn, doc_id, project)
    })
}

/// 反向链接（某任务/项目/笔记关联了哪些知识文档）。
///
/// `project_id` 非空时按项目视图过滤；`target_kind='project'` 默认以目标项目作为
/// 作用域——反向链接本身属于项目视图，不能让其他项目的私有文档标题出现在这里。
pub fn backlinks_impl(
    db: &Db,
    target_kind: &str,
    target_id: &str,
    project_id: Option<&str>,
) -> AppResult<Vec<KnowledgeBacklink>> {
    let project = normalize_project_ref(project_id).or_else(|| {
        if target_kind == "project" {
            normalize_project_ref(Some(target_id))
        } else {
            None
        }
    });
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&format!(
            "SELECT l.id, d.id, d.title, d.kb_id, kb.name, l.target_kind, l.target_id \
             FROM knowledge_links l JOIN knowledge_documents d ON d.id = l.doc_id \
             JOIN knowledge_bases kb ON kb.id = d.kb_id \
             WHERE l.target_kind=?1 AND l.target_id=?2 AND (?3 IS NULL OR {}) \
             ORDER BY d.updated_at DESC",
            project_doc_visibility("d", "kb", 3)
        ))?;
        let rows = stmt.query_map(params![target_kind, target_id, project], |r| {
            Ok(KnowledgeBacklink {
                link_id: r.get(0)?,
                doc_id: r.get(1)?,
                title: r.get(2)?,
                kb_id: r.get(3)?,
                kb_name: r.get(4)?,
                target_kind: r.get(5)?,
                target_id: r.get(6)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

pub fn stats_impl(db: &Db) -> AppResult<KnowledgeStats> {
    db.with_read(|conn| {
        Ok(KnowledgeStats {
            kb_count: conn.query_row("SELECT COUNT(*) FROM knowledge_bases", [], |r| r.get(0))?,
            doc_count: conn
                .query_row("SELECT COUNT(*) FROM knowledge_documents", [], |r| r.get(0))?,
            indexed_count: conn.query_row(
                "SELECT COUNT(*) FROM knowledge_documents WHERE status='indexed'",
                [],
                |r| r.get(0),
            )?,
            failed_count: conn.query_row(
                "SELECT COUNT(*) FROM knowledge_documents WHERE status='failed'",
                [],
                |r| r.get(0),
            )?,
            chunk_count: conn
                .query_row("SELECT COUNT(*) FROM knowledge_chunks", [], |r| r.get(0))?,
        })
    })
}

/// MCP 工具复用：按知识库授权范围检索。`allowed: None` 表示全局授权。
pub fn search_for_agent(
    db: &Db,
    query: &str,
    allowed_kb_ids: Option<&[String]>,
    limit: u32,
) -> AppResult<KnowledgeSearchPage> {
    let ids = allowed_kb_ids.unwrap_or(&[]);
    if allowed_kb_ids.is_some() && ids.is_empty() {
        return Err(AppError::Validation("没有可访问的知识库".into()));
    }
    search_impl(db, query, ids, None, None, limit, 0)
}
