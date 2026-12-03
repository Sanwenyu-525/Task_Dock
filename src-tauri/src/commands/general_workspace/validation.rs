//! 校验与项目门禁。

use super::*;

// ── 校验与门禁 ─────────────────────────────────────────────────────────

pub(crate) fn validate_text(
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

pub(crate) fn validate_optional_id(raw: Option<String>, field: &str) -> AppResult<Option<String>> {
    match raw {
        None => Ok(None),
        Some(value) => {
            let value = value.trim();
            if value.is_empty() {
                return Ok(None);
            }
            if value.chars().count() > MAX_REF_ID_CHARS || value.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation(format!("{field}格式非法")));
            }
            Ok(Some(value.to_string()))
        }
    }
}

pub(crate) fn validate_date(raw: Option<String>) -> AppResult<Option<String>> {
    let Some(raw) = raw else { return Ok(None) };
    let raw = raw.trim().to_string();
    if raw.is_empty() {
        return Ok(None);
    }
    let digits: Vec<char> = raw.chars().collect();
    let ok = digits.len() == 10
        && digits[4] == '-'
        && digits[7] == '-'
        && digits[0..4].iter().all(|c| c.is_ascii_digit())
        && digits[5..7].iter().all(|c| c.is_ascii_digit())
        && digits[8..10].iter().all(|c| c.is_ascii_digit());
    if !ok {
        return Err(AppError::Validation(
            "目标日期必须是 YYYY-MM-DD 格式".into(),
        ));
    }
    Ok(Some(raw))
}

/// 通用项目统一门禁：`kind = general`；`require_active` 为 true 时（所有写入）
/// 还要求 `status = active`；读取允许归档项目。
pub(crate) fn ensure_general_project(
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
    if kind != "general" {
        return Err(AppError::Validation("该操作仅对通用项目开放".to_string()));
    }
    if require_active && status != "active" {
        return Err(AppError::Validation(
            "项目已归档，阶段与资料只读；恢复为进行中后才能修改".to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn milestone_project_id(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM general_milestones WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("里程碑不存在或已被删除".into()))
}

pub(crate) fn material_project_id(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM general_materials WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("资料关联不存在或已被删除".into()))
}

// ── 读取组装 ───────────────────────────────────────────────────────────

pub(crate) fn row_to_milestone(
    conn: &Connection,
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<GeneralMilestone> {
    let id: String = row.get("id")?;
    let linked_item_id: Option<String> = row.get("linked_item_id")?;
    let linked_task_id: Option<String> = row.get("linked_task_id")?;
    let (linked_item_exists, linked_item_title) = match &linked_item_id {
        Some(item_id) => {
            let title: Option<String> = conn
                .query_row(
                    "SELECT title FROM workspace_items WHERE id = ?1",
                    params![item_id],
                    |r| r.get(0),
                )
                .optional()?;
            (title.is_some(), title)
        }
        None => (false, None),
    };
    let (linked_task_exists, linked_task_title) = match &linked_task_id {
        Some(task_id) => {
            let title: Option<String> = conn
                .query_row(
                    "SELECT title FROM tasks WHERE id = ?1",
                    params![task_id],
                    |r| r.get(0),
                )
                .optional()?;
            (title.is_some(), title)
        }
        None => (false, None),
    };
    Ok(GeneralMilestone {
        id,
        project_id: row.get("project_id")?,
        title: row.get("title")?,
        target_date: row.get("target_date")?,
        status: row.get("status")?,
        note: row.get("note")?,
        sort_order: row.get("sort_order")?,
        linked_item_id,
        linked_item_exists,
        linked_item_title,
        linked_task_id,
        linked_task_exists,
        linked_task_title,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub(crate) fn material_alive(
    conn: &Connection,
    kind: &str,
    path: &str,
) -> (bool, Option<String>, Option<String>) {
    match kind {
        "file" | "folder" => {
            let exists = Path::new(path).exists();
            if exists {
                (true, None, None)
            } else {
                (
                    false,
                    Some("文件或文件夹已不存在或被移动".to_string()),
                    None,
                )
            }
        }
        "link" => match validate_url(path) {
            Ok(()) => (true, None, None),
            Err(_) => (false, Some("链接地址无效或已失效".to_string()), None),
        },
        "note" => {
            let title: Option<String> = conn
                .query_row(
                    "SELECT title FROM notes WHERE id = ?1",
                    params![path],
                    |r| r.get(0),
                )
                .optional()
                .unwrap_or(None);
            match title {
                Some(title) => (true, None, Some(title)),
                None => (false, Some("关联笔记已被删除".to_string()), None),
            }
        }
        _ => (false, Some("资料类型未知".to_string()), None),
    }
}

pub(crate) fn row_to_material(
    conn: &Connection,
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<GeneralMaterial> {
    let kind: String = row.get("kind")?;
    let path: String = row.get("path")?;
    let (alive, alive_reason, linked_title) = material_alive(conn, &kind, &path);
    Ok(GeneralMaterial {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        kind,
        title: row.get("title")?,
        path,
        note: row.get("note")?,
        alive,
        alive_reason,
        linked_title,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}
