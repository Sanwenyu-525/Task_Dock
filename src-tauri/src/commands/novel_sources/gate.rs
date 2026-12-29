//! 来源根校验与项目门禁。
//!
//! 写入（登记/扫描/导入/冲突解决）要求 `kind=novel` 且 `status=active`；
//! 读取（列表/预览/冲突列表）允许归档项目，归档 = 只读。

use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};

use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::types::NovelSourceRootDraft;

pub const DEFAULT_MAX_DEPTH: i64 = 8;
pub const MAX_EXCLUDE_PATTERNS: usize = 20;
pub const MAX_PATTERN_CHARS: usize = 120;

#[derive(Debug, Clone)]
pub struct NormalizedRoot {
    pub folder_path: String,
    pub role: String,
    pub enabled: bool,
    pub recursive: bool,
    pub max_depth: i64,
    pub include_hidden: bool,
    pub include_extensions: Vec<String>,
    pub exclude_patterns: Vec<String>,
}

pub fn normalize_root_draft(draft: &NovelSourceRootDraft) -> AppResult<NormalizedRoot> {
    let canonical = super::scan::normalize_root_path(&draft.folder_path)?;
    let folder_path = canonical.to_string_lossy().to_string();
    let role = draft.role.as_deref().unwrap_or("source").trim().to_string();
    if !matches!(role.as_str(), "source" | "reference" | "documents") {
        return Err(AppError::Validation("来源角色取值非法".into()));
    }
    let max_depth = draft.max_depth.unwrap_or(DEFAULT_MAX_DEPTH);
    if !(1..=32).contains(&max_depth) {
        return Err(AppError::Validation("扫描深度必须在 1–32 之间".into()));
    }
    let mut extensions = Vec::new();
    for raw in draft
        .include_extensions
        .clone()
        .unwrap_or_else(|| vec!["txt".into(), "md".into()])
    {
        let ext = raw.trim().trim_start_matches('.').to_lowercase();
        if ext.is_empty() {
            continue;
        }
        if !matches!(ext.as_str(), "txt" | "md" | "markdown") {
            return Err(AppError::Validation(format!(
                "Phase 1 仅支持 txt/md，收到 .{ext}"
            )));
        }
        if !extensions.contains(&ext) {
            extensions.push(ext);
        }
    }
    if extensions.is_empty() {
        extensions = vec!["txt".into(), "md".into()];
    }
    let mut patterns = Vec::new();
    let mut seen_patterns: HashSet<String> = HashSet::new();
    for raw in draft.exclude_patterns.clone().unwrap_or_default() {
        let pattern = raw.trim().to_string();
        if pattern.is_empty() {
            continue;
        }
        if pattern.chars().count() > MAX_PATTERN_CHARS {
            return Err(AppError::Validation(format!(
                "排除规则超过 {MAX_PATTERN_CHARS} 字符"
            )));
        }
        if pattern.chars().any(|c| c.is_control()) {
            return Err(AppError::Validation("排除规则含非法控制字符".into()));
        }
        if seen_patterns.insert(pattern.clone()) {
            patterns.push(pattern);
        }
    }
    if patterns.len() > MAX_EXCLUDE_PATTERNS {
        return Err(AppError::Validation(format!(
            "排除规则最多 {MAX_EXCLUDE_PATTERNS} 条"
        )));
    }

    Ok(NormalizedRoot {
        folder_path,
        role,
        enabled: draft.enabled.unwrap_or(true),
        recursive: draft.recursive.unwrap_or(true),
        max_depth,
        include_hidden: draft.include_hidden.unwrap_or(false),
        include_extensions: extensions,
        exclude_patterns: patterns,
    })
}

pub fn ensure_root_exists(
    conn: &rusqlite::Connection,
    project_id: &str,
    root_id: &str,
) -> AppResult<()> {
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM novel_source_root_settings WHERE id = ?1 AND project_id = ?2",
            params![root_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    if found.is_none() {
        return Err(AppError::NotFound("来源目录不存在或已被删除".into()));
    }
    Ok(())
}

pub fn ensure_project_writable(conn: &rusqlite::Connection, project_id: &str) -> AppResult<()> {
    ensure_novel_project(conn, project_id, true)
}

pub fn ensure_project_readable(conn: &rusqlite::Connection, project_id: &str) -> AppResult<()> {
    ensure_novel_project(conn, project_id, false)
}

/// 自动扫描和冲突处理可并行提交。计数、行、归属和预览确认共用同一 SQLite 读快照。
pub(super) fn read_source_snapshot<T>(db: &Db, read: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = read(&tx)?;
        tx.commit()?;
        Ok(result)
    })
}
