//! 行映射与公共校验。

use super::*;

// ── 行映射与公共校验 ─────────────────────────────────────────────────

pub fn row_to_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkspaceProject> {
    let root_path: String = row.get("root_path")?;
    let dev_project_id: Option<String> = row.get("dev_project_id")?;
    let dev_project_name: Option<String> = row.get("dev_project_name")?;
    Ok(WorkspaceProject {
        id: row.get("id")?,
        name: row.get("name")?,
        kind: row.get("kind")?,
        status: row.get("status")?,
        revision: row.get("revision")?,
        root_exists: !root_path.is_empty() && Path::new(&root_path).is_dir(),
        root_path,
        dev_project_exists: dev_project_name.is_some(),
        dev_project_name,
        dev_project_id,
        note: row.get("note")?,
        item_count: row.get("item_count")?,
        task_link_count: row.get("task_link_count")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn row_to_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkspaceItem> {
    let raw_metadata: String = row.get("metadata_json")?;
    let metadata_json = match serde_json::from_str::<serde_json::Value>(&raw_metadata) {
        Ok(value) if value.is_object() => raw_metadata,
        _ => "{}".to_string(),
    };
    Ok(WorkspaceItem {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        parent_id: row.get("parent_id")?,
        title: row.get("title")?,
        stage: row.get("stage")?,
        status: row.get("status")?,
        sort_order: row.get("sort_order")?,
        metadata_json,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        revision: 0,
    })
}

pub fn validate_enum(value: &str, field: &str, allowed: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if allowed.contains(&value) {
        Ok(value.to_string())
    } else {
        Err(AppError::Validation(format!(
            "{} 只允许 {} 之一，收到 {:?}",
            field,
            allowed.join(" | "),
            value
        )))
    }
}

pub fn validate_text(
    value: &str,
    field: &str,
    max_chars: usize,
    allow_empty: bool,
) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() && !allow_empty {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{field}超过 {max_chars} 字符"
        )));
    }
    if value.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{field}含非法控制字符")));
    }
    Ok(value.to_string())
}

pub fn normalize_json_object(
    raw: Option<String>,
    field: &str,
    max_bytes: usize,
) -> AppResult<String> {
    let Some(s) = raw else {
        return Ok("{}".to_string());
    };
    let s = s.trim();
    if s.is_empty() {
        return Ok("{}".to_string());
    }
    if s.len() > max_bytes {
        return Err(AppError::Validation(format!("{field}超过大小上限")));
    }
    let value: serde_json::Value = serde_json::from_str(s)
        .map_err(|_| AppError::Validation(format!("{field}必须是合法 JSON")))?;
    if !value.is_object() {
        return Err(AppError::Validation(format!("{field}必须是 JSON 对象")));
    }
    Ok(s.to_string())
}

pub fn normalize_optional_id(raw: Option<String>, field: &str) -> AppResult<Option<String>> {
    match raw {
        None => Ok(None),
        Some(value) => {
            let value = value.trim();
            if value.is_empty() {
                return Ok(None);
            }
            if value.chars().count() > 64 || value.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation(format!("{field}格式非法")));
            }
            Ok(Some(value.to_string()))
        }
    }
}

pub fn validate_root_path(raw: Option<String>) -> AppResult<String> {
    let raw = raw.unwrap_or_default();
    let root_path = raw.trim();
    if root_path.is_empty() {
        return Ok(String::new());
    }
    if root_path.chars().count() > MAX_PATH_CHARS {
        return Err(AppError::Validation("项目路径过长".into()));
    }
    // 路径策略唯一来源：拒绝 UNC / `\\?\` / 盘符相对 / 非法字符（与创建服务同一口径）。
    if let Some(reason) = crate::project_hub::service::root_path_violation(root_path) {
        return Err(AppError::Validation(
            crate::project_hub::service::root_path_error(reason),
        ));
    }
    Ok(root_path.to_string())
}

pub fn ensure_project_exists(conn: &Connection, project_id: &str) -> AppResult<()> {
    let exists = conn
        .query_row(
            "SELECT 1 FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if exists {
        Ok(())
    } else {
        Err(AppError::NotFound(format!(
            "工作空间项目不存在: {project_id}"
        )))
    }
}

/// 小说专用命令的统一类型/状态门禁：
/// - 只有 `kind = novel` 的项目可读写小说卷/章；
/// - `require_active` 为 true 时（所有写入）还要求 `status = active`；
///   读取允许归档项目，保证归档后正文仍可查看。
pub fn ensure_novel_project(
    conn: &Connection,
    project_id: &str,
    require_active: bool,
) -> AppResult<()> {
    let (kind, status): (String, String) = conn
        .query_row(
            "SELECT kind, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
    if kind != "novel" {
        return Err(AppError::Validation("该操作仅对小说项目开放".to_string()));
    }
    if require_active && status != "active" {
        return Err(AppError::Validation(
            "项目已归档，正文与章节只读；恢复为进行中后才能修改".to_string(),
        ));
    }
    Ok(())
}

/// 仅按章节 ID 操作时，先取所属项目再做类型/状态检查，避免先读出正文再拒绝。
pub fn chapter_project_id(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM novel_chapters WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

pub fn read_project(conn: &Connection, id: &str) -> AppResult<WorkspaceProject> {
    conn.query_row(
        "SELECT p.id, p.name, p.kind, p.status, p.root_path, p.dev_project_id,
                p.note, p.created_at, p.updated_at, p.revision,
                d.name AS dev_project_name,
                (SELECT COUNT(*) FROM workspace_items i WHERE i.project_id = p.id) AS item_count,
                (SELECT COUNT(*) FROM workspace_task_links l WHERE l.project_id = p.id) AS task_link_count
         FROM workspace_projects p
         LEFT JOIN dev_projects d ON d.id = p.dev_project_id
         WHERE p.id = ?1",
        params![id],
        row_to_project,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {id}")))
}

/// 设置当前工作空间项目（空 = 清除）。只接受存在项目的 ID 或空串，
/// 避免把任意字符串写成活跃项目。
pub fn set_active_project(conn: &Connection, project_id: &str) -> AppResult<()> {
    let now = now_iso();
    if project_id.is_empty() {
        conn.execute(
            "DELETE FROM application_settings WHERE key = 'workspace_active_project'",
            [],
        )?;
        return Ok(());
    }
    ensure_project_exists(conn, project_id)?;
    let value = serde_json::to_string(project_id)?;
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES ('workspace_active_project', ?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![value, now],
    )?;
    Ok(())
}
