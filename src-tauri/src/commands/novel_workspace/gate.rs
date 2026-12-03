//! 小说项目门禁与归属校验。

use super::*;

// ── 门禁与校验 ──────────────────────────────────────────────────────

/// 小说专业命令统一类型/状态门禁（与 `project_workspace.rs::ensure_novel_project` 同语义，
/// 按契约在本文件内本地复制，不依赖他模块私有函数）：
/// - 只有 `kind = novel` 的项目可读写人物/世界观/引用；
/// - `require_active` 为 true 时（所有写入）还要求 `status = active`；
///   读取允许归档项目，保证归档后数据仍可查看。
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
        .ok_or_else(|| AppError::NotFound("工作空间项目不存在".to_string()))?;
    if kind != "novel" {
        return Err(AppError::Validation("该操作仅对小说项目开放".to_string()));
    }
    if require_active && status != "active" {
        return Err(AppError::Validation(
            "项目已归档，人物与世界观只读；恢复为进行中后才能修改".to_string(),
        ));
    }
    Ok(())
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

pub fn validate_enum(value: &str, field: &str, whitelist: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if !whitelist.contains(&value) {
        return Err(AppError::Validation(format!("{field}取值非法")));
    }
    Ok(value.to_string())
}

/// 校验并归一化标签：去空白、去重、限数量与长度；存储为 JSON 数组文本。
pub fn normalize_tags(tags: Vec<String>) -> AppResult<String> {
    let mut seen: Vec<String> = Vec::new();
    for raw in tags {
        let tag = raw.trim().to_string();
        if tag.is_empty() {
            continue;
        }
        if tag.chars().count() > MAX_TAG_CHARS {
            return Err(AppError::Validation(format!(
                "单个标签超过 {MAX_TAG_CHARS} 字符"
            )));
        }
        if tag.chars().any(|c| c.is_control()) {
            return Err(AppError::Validation("标签含非法控制字符".into()));
        }
        if !seen.contains(&tag) {
            seen.push(tag);
        }
    }
    if seen.len() > MAX_TAGS {
        return Err(AppError::Validation(format!("标签最多 {MAX_TAGS} 个")));
    }
    Ok(serde_json::to_string(&seen)?)
}

pub fn parse_tags(stored: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(stored)
        .unwrap_or_default()
        .into_iter()
        .filter(|t| !t.is_empty())
        .collect()
}

pub fn owner_of_character(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM novel_characters WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("人物不存在或已被删除".into()))
}

pub fn owner_of_worldview(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM novel_worldview_entries WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("设定不存在或已被删除".into()))
}

pub fn owner_of_chapter(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM novel_chapters WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

pub fn next_sort_order(conn: &Connection, table: &str, project_id: &str) -> AppResult<i64> {
    // 表名由本文件内部固定传入，不接受外部拼接。
    let max: i64 = conn.query_row(
        &format!("SELECT COALESCE(MAX(sort_order), -1) FROM {table} WHERE project_id = ?1"),
        params![project_id],
        |row| row.get(0),
    )?;
    Ok(max.saturating_add(1))
}
