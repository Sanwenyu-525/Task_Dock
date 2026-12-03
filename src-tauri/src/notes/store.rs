//! 快速笔记数据层：新建、编辑（乐观并发）、自动保存目标、置顶/收藏、搜索、
//! 任务 / 工作现场弱关联、删除、收集箱转笔记。
//!
//! 边界与约束：
//! - 纯文本 + 简单 Markdown 原文存储，不做富文本 / 双向链接 / 知识图谱；
//! - 正文只存库，错误信息不回显正文，长度校验只报上限；
//! - 时间统一 UTC RFC3339（`crate::agents::now_iso`），列表按置顶 + 最近更新；
//! - 「收集箱转笔记」只读取原条目，绝不修改原条目，靠 `source_capture_id` 唯一
//!   索引保证重试幂等；
//! - 自动保存的并发检测靠 `revision`：携带 `expected_revision` 不匹配时返回
//!   `CONFLICT`，前端保留草稿并允许显式覆盖。
//!
//! 本模块不修改 `db/mod.rs`：表结构由集成会话追加迁移，草稿见
//! `tmp/acceptance/quick-notes/schema.sql`（与 [`schema::NOTES_SCHEMA`] 一致）。

use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

/// 标题上限（字符数）。
pub const MAX_TITLE: usize = 200;
/// 正文上限（字符数）。纯文本长期记录，留足长文空间。
pub const MAX_CONTENT: usize = 200_000;
/// 列表默认条数与上限。
pub const DEFAULT_LIST_LIMIT: u32 = 50;
pub const MAX_LIST_LIMIT: u32 = 200;
/// 标签约束：每个笔记最多 20 个，每个最多 32 字符；比较与去重忽略大小写。
pub const MAX_TAGS_PER_NOTE: usize = 20;
pub const MAX_TAG_CHARS: usize = 32;
/// 分类名上限（与暂存分区同名约束，便于 UI 复用输入框）。
pub const MAX_CATEGORY_NAME: usize = 40;
/// 追加收集来源的上限与来源正文上限。
pub const MAX_APPEND_CAPTURES: usize = 20;

const SUMMARY_COLUMNS: &str = "id, title, pinned, favorite, task_id, workspace_id, \
     source_capture_id, revision, created_at, updated_at, length(content), substr(content, 1, 240), \
     category_id, (SELECT group_concat(tag, char(31)) FROM note_tags WHERE note_id = notes.id)";
const NOTE_COLUMNS: &str = "id, title, content, pinned, favorite, task_id, workspace_id, \
     source_capture_id, revision, created_at, updated_at, category_id, \
     (SELECT group_concat(tag, char(31)) FROM note_tags WHERE note_id = notes.id)";

// ── 数据模型（IPC 序列化，字段 snake_case，与仓库既有命令一致）──

/// 列表摘要（不含完整正文，避免长文列表传输）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteSummary {
    pub id: String,
    pub title: String,
    pub excerpt: String,
    pub pinned: bool,
    pub favorite: bool,
    pub task_id: Option<String>,
    pub workspace_id: Option<String>,
    pub source_capture_id: Option<String>,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
    /// 正文字符数（SQLite `length()` 对 TEXT 按字符计）。
    pub content_chars: i64,
    pub category_id: Option<String>,
    pub tags: Vec<String>,
}

/// 完整笔记。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub content: String,
    pub pinned: bool,
    pub favorite: bool,
    pub task_id: Option<String>,
    pub workspace_id: Option<String>,
    pub source_capture_id: Option<String>,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
    pub category_id: Option<String>,
    pub tags: Vec<String>,
}

/// 笔记分类（单选）。`note_count` 为当前分类下笔记数，供筛选/管理展示。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteCategory {
    pub id: String,
    pub name: String,
    pub color_token: String,
    pub icon_key: String,
    pub sort_order: i64,
    pub note_count: i64,
}

/// 标签聚合（小写比较、保留用户首次输入的大小写）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteTagCount {
    pub tag: String,
    pub note_count: i64,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct CreateNoteInput {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    /// `None` / `"none"` = 未分类；其余必须是已存在分类 id。
    #[serde(default)]
    pub category_id: Option<String>,
}

/// 更新入参。
///
/// `expected_revision`：自动保存携带的基线版本；为 `None` 不做并发检查。
/// `force`：冲突后用户显式选择覆盖；为 `true` 时忽略 `expected_revision`。
#[derive(Debug, Clone, Deserialize, Default)]
pub struct UpdateNoteInput {
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub expected_revision: Option<i64>,
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ListFilter {
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub pinned_only: bool,
    #[serde(default)]
    pub favorite_only: bool,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    /// `None` / `"all"` = 不限；`"none"` = 未分类；其余为分类 id。
    #[serde(default)]
    pub category_id: Option<String>,
    /// 精确标签过滤（忽略大小写）。
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub limit: Option<u32>,
    #[serde(default)]
    pub offset: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteTemplate {
    pub id: String,
    pub name: String,
    pub content: String,
}

/// 收集箱转笔记结果；`duplicate = true` 表示同一原条目此前已转过，本次未新建。
#[derive(Debug, Clone, Serialize)]
pub struct ConvertResult {
    pub note: Note,
    pub duplicate: bool,
}

// ── 校验与工具 ──────────────────────────────────────────────

fn validate(title: &str, content: &str) -> AppResult<()> {
    if title.chars().count() > MAX_TITLE {
        return Err(AppError::Validation(format!("标题超过 {} 字符", MAX_TITLE)));
    }
    if content.chars().count() > MAX_CONTENT {
        return Err(AppError::Validation(format!(
            "正文超过 {} 字符",
            MAX_CONTENT
        )));
    }
    Ok(())
}

fn excerpt_of(preview: &str) -> String {
    let flat = preview.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 120 {
        let head: String = flat.chars().take(120).collect();
        format!("{}…", head)
    } else {
        flat
    }
}

fn like_pattern(query: &str) -> String {
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{}%", escaped)
}

fn clamp_limit(limit: Option<u32>) -> i64 {
    limit.unwrap_or(DEFAULT_LIST_LIMIT).clamp(1, MAX_LIST_LIMIT) as i64
}

fn offset_of(offset: Option<u32>) -> i64 {
    offset.unwrap_or(0) as i64
}

/// 空白字符串归一化为 `None`，用于关联 ID。
fn normalize_link(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn ensure_task_exists(conn: &Connection, task_id: &str) -> AppResult<()> {
    let exists: Option<i64> = conn
        .query_row("SELECT 1 FROM tasks WHERE id = ?1", [task_id], |r| r.get(0))
        .optional()?;
    if exists.is_none() {
        return Err(AppError::NotFound("关联任务不存在或已删除".into()));
    }
    Ok(())
}

fn ensure_workspace_exists(conn: &Connection, workspace_id: &str) -> AppResult<()> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM workspace_snapshots WHERE id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(AppError::NotFound("关联工作现场不存在或已删除".into()));
    }
    Ok(())
}

fn split_tags(raw: Option<String>) -> Vec<String> {
    raw.map(|s| {
        s.split('\u{1f}')
            .map(str::trim)
            .filter(|tag| !tag.is_empty())
            .map(str::to_string)
            .collect()
    })
    .unwrap_or_default()
}

fn row_to_summary(row: &Row<'_>) -> rusqlite::Result<NoteSummary> {
    let preview: String = row.get(11)?;
    Ok(NoteSummary {
        id: row.get(0)?,
        title: row.get(1)?,
        excerpt: excerpt_of(&preview),
        pinned: row.get::<_, i64>(2)? != 0,
        favorite: row.get::<_, i64>(3)? != 0,
        task_id: row.get(4)?,
        workspace_id: row.get(5)?,
        source_capture_id: row.get(6)?,
        revision: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        content_chars: row.get(10)?,
        category_id: row.get(12)?,
        tags: split_tags(row.get(13)?),
    })
}

fn row_to_note(row: &Row<'_>) -> rusqlite::Result<Note> {
    Ok(Note {
        id: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        pinned: row.get::<_, i64>(3)? != 0,
        favorite: row.get::<_, i64>(4)? != 0,
        task_id: row.get(5)?,
        workspace_id: row.get(6)?,
        source_capture_id: row.get(7)?,
        revision: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        category_id: row.get(11)?,
        tags: split_tags(row.get(12)?),
    })
}

pub(crate) fn get_in_conn(conn: &Connection, id: &str) -> AppResult<Note> {
    conn.query_row(
        &format!("SELECT {} FROM notes WHERE id = ?1", NOTE_COLUMNS),
        [id],
        row_to_note,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("笔记不存在或已删除".into()))
}

// ── 查询 ────────────────────────────────────────────────────

/// 列表 / 搜索。`query` 匹配标题或正文（`%` `_` 按字面量处理）。
pub fn list(db: &Db, filter: &ListFilter) -> AppResult<Vec<NoteSummary>> {
    db.with_read(|conn| list_in_conn(conn, filter))
}

pub(crate) fn list_in_conn(conn: &Connection, filter: &ListFilter) -> AppResult<Vec<NoteSummary>> {
    let mut sql = format!("SELECT {} FROM notes WHERE 1 = 1", SUMMARY_COLUMNS);
    let mut values: Vec<Value> = Vec::new();
    push_filters(&mut sql, &mut values, filter);

    sql.push_str(" ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ? OFFSET ?");
    values.push(Value::Integer(clamp_limit(filter.limit)));
    values.push(Value::Integer(offset_of(filter.offset)));

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), row_to_summary)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// 与 `list_in_conn` 共用同一套过滤条件，供分页总数使用，避免两套 SQL 漂移。
fn push_filters(sql: &mut String, values: &mut Vec<Value>, filter: &ListFilter) {
    if let Some(query) = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|q| !q.is_empty())
    {
        sql.push_str(" AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')");
        let pattern = like_pattern(query);
        values.push(Value::Text(pattern.clone()));
        values.push(Value::Text(pattern));
    }
    if filter.pinned_only {
        sql.push_str(" AND pinned = 1");
    }
    if filter.favorite_only {
        sql.push_str(" AND favorite = 1");
    }
    if let Some(task_id) = filter
        .task_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(" AND task_id = ?");
        values.push(Value::Text(task_id.to_string()));
    }
    if let Some(workspace_id) = filter
        .workspace_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(" AND workspace_id = ?");
        values.push(Value::Text(workspace_id.to_string()));
    }
    if let Some(category) = filter
        .category_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        if category == "none" {
            sql.push_str(" AND category_id IS NULL");
        } else {
            sql.push_str(" AND category_id = ?");
            values.push(Value::Text(category.to_string()));
        }
    }
    if let Some(tag) = filter
        .tag
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(
            " AND EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id = notes.id AND t.tag = ? COLLATE NOCASE)",
        );
        values.push(Value::Text(tag.to_string()));
    }
}

/// 当前过滤条件下的真实总数；只读，不改变列表返回结构。
pub fn count(db: &Db, filter: &ListFilter) -> AppResult<u32> {
    db.with_read(|conn| {
        let mut sql = String::from("SELECT COUNT(*) FROM notes WHERE 1 = 1");
        let mut values: Vec<Value> = Vec::new();
        push_filters(&mut sql, &mut values, filter);
        let n: i64 = conn.query_row(&sql, params_from_iter(values), |r| r.get(0))?;
        Ok(n.max(0) as u32)
    })
}

/// 全局搜索的稳定查询接口：只读连接可用，字段见 [`NoteSummary`]。
/// 集成会话在全局搜索私有模块内调用本函数并映射为搜索结果，不需要改本模块。
pub fn search_in_conn(conn: &Connection, query: &str, limit: i64) -> AppResult<Vec<NoteSummary>> {
    let filter = ListFilter {
        query: Some(query.to_string()),
        limit: Some(limit.clamp(1, MAX_LIST_LIMIT as i64) as u32),
        ..Default::default()
    };
    list_in_conn(conn, &filter)
}

// ── 分类 / 标签 ─────────────────────────────────────────────

const CATEGORY_ICONS: &[&str] = &["tag", "folder", "book", "star", "idea", "work"];
const CATEGORY_COLORS: &[&str] = &["neutral", "accent", "green", "amber", "red", "blue"];

fn validate_category_visuals(icon_key: &str, color_token: &str) -> AppResult<(String, String)> {
    let icon = icon_key.trim();
    let color = color_token.trim();
    if !CATEGORY_ICONS.contains(&icon) {
        return Err(AppError::Validation(format!("未知的分类图标: {icon}")));
    }
    if !CATEGORY_COLORS.contains(&color) {
        return Err(AppError::Validation(format!("未知的分类颜色: {color}")));
    }
    Ok((icon.to_string(), color.to_string()))
}

fn validate_category_name(name: &str) -> AppResult<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_CATEGORY_NAME {
        return Err(AppError::Validation(format!(
            "分类名需为 1~{MAX_CATEGORY_NAME} 字符"
        )));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::Validation("分类名含非法控制字符".into()));
    }
    Ok(trimmed.to_string())
}

pub fn list_categories(db: &Db) -> AppResult<Vec<NoteCategory>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT c.id, c.name, c.color_token, c.icon_key, c.sort_order, \
                    (SELECT COUNT(*) FROM notes n WHERE n.category_id = c.id) \
             FROM note_categories c ORDER BY c.sort_order ASC, c.created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(NoteCategory {
                id: r.get(0)?,
                name: r.get(1)?,
                color_token: r.get(2)?,
                icon_key: r.get(3)?,
                sort_order: r.get(4)?,
                note_count: r.get(5)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(AppError::from)
    })
}

pub fn create_category(
    db: &Db,
    name: &str,
    icon_key: &str,
    color_token: &str,
) -> AppResult<NoteCategory> {
    let name = validate_category_name(name)?;
    let (icon, color) = validate_category_visuals(icon_key, color_token)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let dup: i64 = tx.query_row(
            "SELECT COUNT(*) FROM note_categories WHERE name = ?1 COLLATE NOCASE",
            [&name],
            |r| r.get(0),
        )?;
        if dup > 0 {
            return Err(AppError::Conflict(format!("分类已存在: {name}")));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let sort: i64 = tx.query_row(
            "SELECT COALESCE(MAX(sort_order),0)+1 FROM note_categories",
            [],
            |r| r.get(0),
        )?;
        tx.execute(
            "INSERT INTO note_categories \
             (id, name, color_token, icon_key, sort_order, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, name, color, icon, sort, now_iso()],
        )?;
        tx.commit()?;
        Ok(NoteCategory {
            id,
            name,
            color_token: color,
            icon_key: icon,
            sort_order: sort,
            note_count: 0,
        })
    })
}

pub fn update_category(
    db: &Db,
    id: &str,
    name: &str,
    icon_key: &str,
    color_token: &str,
) -> AppResult<()> {
    let name = validate_category_name(name)?;
    let (icon, color) = validate_category_visuals(icon_key, color_token)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let dup: i64 = tx.query_row(
            "SELECT COUNT(*) FROM note_categories WHERE name = ?1 COLLATE NOCASE AND id <> ?2",
            params![name, id],
            |r| r.get(0),
        )?;
        if dup > 0 {
            return Err(AppError::Conflict(format!("分类已存在: {name}")));
        }
        let n = tx.execute(
            "UPDATE note_categories SET name = ?1, icon_key = ?2, color_token = ?3 WHERE id = ?4",
            params![name, icon, color, id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound("笔记分类不存在".into()));
        }
        tx.commit()?;
        Ok(())
    })
}

/// 删除分类：笔记留在原处并变为「未分类」，不删笔记正文。
pub fn delete_category(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let n = tx.execute("DELETE FROM note_categories WHERE id = ?1", [id])?;
        if n == 0 {
            return Err(AppError::NotFound("笔记分类不存在".into()));
        }
        tx.commit()?;
        Ok(())
    })
}

pub fn reorder_categories(db: &Db, ordered_ids: &[String]) -> AppResult<()> {
    if ordered_ids.is_empty() {
        return Err(AppError::Validation("分类排序列表不能为空".into()));
    }
    let mut seen = std::collections::HashSet::with_capacity(ordered_ids.len());
    for id in ordered_ids {
        if !seen.insert(id.as_str()) {
            return Err(AppError::Validation("分类排序列表含重复 id".into()));
        }
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let existing: Vec<String> = {
            let mut stmt = tx.prepare("SELECT id FROM note_categories")?;
            let rows = stmt.query_map([], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if existing.len() != ordered_ids.len()
            || !existing
                .iter()
                .all(|id| ordered_ids.iter().any(|ordered| ordered == id))
        {
            return Err(AppError::Validation(
                "分类排序必须提交当前全部分类 id".into(),
            ));
        }
        for (index, id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE note_categories SET sort_order = ?1 WHERE id = ?2",
                params![(index as i64) + 1, id],
            )?;
        }
        tx.commit()?;
        Ok(())
    })
}

/// 设置笔记分类（单选）。元数据更新，不递增正文 revision、不改 updated_at。
pub fn set_note_category(db: &Db, note_id: &str, category_id: Option<String>) -> AppResult<Note> {
    db.with_conn(|conn| {
        let category = normalize_category_id(conn, category_id.as_deref())?;
        let changed = conn.execute(
            "UPDATE notes SET category_id = ?2 WHERE id = ?1",
            params![note_id, category],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        get_in_conn(conn, note_id)
    })
}

fn normalize_tags(tags: &[String]) -> AppResult<Vec<String>> {
    if tags.len() > MAX_TAGS_PER_NOTE {
        return Err(AppError::Validation(format!(
            "每条笔记最多 {MAX_TAGS_PER_NOTE} 个标签"
        )));
    }
    let mut seen = std::collections::HashSet::with_capacity(tags.len());
    let mut out = Vec::with_capacity(tags.len());
    for raw in tags {
        let tag = raw.trim();
        if tag.is_empty() {
            continue;
        }
        if tag.chars().count() > MAX_TAG_CHARS {
            return Err(AppError::Validation(format!(
                "单个标签最多 {MAX_TAG_CHARS} 字符"
            )));
        }
        if tag.chars().any(char::is_control) {
            return Err(AppError::Validation("标签含非法控制字符".into()));
        }
        if seen.insert(tag.to_lowercase()) {
            out.push(tag.to_string());
        }
    }
    if out.len() > MAX_TAGS_PER_NOTE {
        return Err(AppError::Validation(format!(
            "每条笔记最多 {MAX_TAGS_PER_NOTE} 个标签"
        )));
    }
    Ok(out)
}

/// 替换笔记标签；忽略大小写去重，空标签自动丢弃。不递增 revision。
pub fn set_note_tags(db: &Db, note_id: &str, tags: &[String]) -> AppResult<Note> {
    let normalized = normalize_tags(tags)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let exists: i64 =
            tx.query_row("SELECT COUNT(*) FROM notes WHERE id = ?1", [note_id], |r| {
                r.get(0)
            })?;
        if exists == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        tx.execute("DELETE FROM note_tags WHERE note_id = ?1", [note_id])?;
        let now = now_iso();
        for tag in &normalized {
            tx.execute(
                "INSERT INTO note_tags (note_id, tag, created_at) VALUES (?1, ?2, ?3)",
                params![note_id, tag, now],
            )?;
        }
        tx.commit()?;
        get_in_conn(conn, note_id)
    })
}

pub fn list_tags(db: &Db) -> AppResult<Vec<NoteTagCount>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT tag, COUNT(DISTINCT note_id) AS n FROM note_tags \
             GROUP BY tag ORDER BY n DESC, tag COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(NoteTagCount {
                tag: r.get(0)?,
                note_count: r.get(1)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(AppError::from)
    })
}

/// 命令层搜索入口（同一查询语义，供前端 / 插件复用）。
pub fn search(db: &Db, query: &str, limit: Option<u32>) -> AppResult<Vec<NoteSummary>> {
    let filter = ListFilter {
        query: Some(query.to_string()),
        limit,
        ..Default::default()
    };
    list(db, &filter)
}

pub fn get(db: &Db, id: &str) -> AppResult<Note> {
    db.with_read(|conn| get_in_conn(conn, id))
}

// ── 写入 ────────────────────────────────────────────────────

pub fn create(db: &Db, input: CreateNoteInput) -> AppResult<Note> {
    db.with_conn(|conn| create_in_conn(conn, input))
}

fn normalize_category_id(conn: &Connection, raw: Option<&str>) -> AppResult<Option<String>> {
    let id = match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("none") | Some("all") => return Ok(None),
        Some(id) => id,
    };
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM note_categories WHERE id = ?1",
        [id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        return Err(AppError::Validation(format!("笔记分类不存在: {id}")));
    }
    Ok(Some(id.to_string()))
}

/// 在调用方连接/事务内创建笔记（MCP 写工具与命令层共用同一校验与列定义）。
/// 不自行开启事务：调用方的审计与业务写入必须同事务提交。
pub fn create_in_conn(conn: &Connection, input: CreateNoteInput) -> AppResult<Note> {
    let title = input.title.unwrap_or_default();
    let content = input.content.unwrap_or_default();
    validate(&title, &content)?;
    let category_id = normalize_category_id(conn, input.category_id.as_deref())?;

    let now = now_iso();
    let note = Note {
        id: uuid::Uuid::new_v4().to_string(),
        title,
        content,
        pinned: false,
        favorite: false,
        task_id: None,
        workspace_id: None,
        source_capture_id: None,
        revision: 1,
        created_at: now.clone(),
        updated_at: now,
        category_id,
        tags: Vec::new(),
    };

    conn.execute(
        "INSERT INTO notes (id, title, content, pinned, favorite, task_id, workspace_id, \
         source_capture_id, revision, created_at, updated_at, category_id) \
         VALUES (?1, ?2, ?3, 0, 0, NULL, NULL, NULL, 1, ?4, ?4, ?5)",
        params![
            note.id,
            note.title,
            note.content,
            note.created_at,
            note.category_id
        ],
    )?;
    Ok(note)
}

/// 更新标题 / 正文。内容未变化时不写库、不递增 revision。
pub fn update(db: &Db, id: &str, input: UpdateNoteInput) -> AppResult<Note> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let note = update_in_conn(&tx, id, input)?;
        tx.commit()?;
        Ok(note)
    })
}

/// 在调用方事务内更新笔记；并发检测与「内容未变不递增」语义与命令层完全一致。
pub fn update_in_conn(conn: &Connection, id: &str, input: UpdateNoteInput) -> AppResult<Note> {
    validate(&input.title, &input.content)?;
    let now = now_iso();
    let current = get_in_conn(conn, id)?;

    if !input.force {
        if let Some(expected) = input.expected_revision {
            if expected != current.revision {
                return Err(AppError::Conflict(
                    "笔记已在其他位置更新，请查看最新内容后再保存".into(),
                ));
            }
        }
    }

    if current.title == input.title && current.content == input.content {
        return Ok(current);
    }

    let changed = conn.execute(
        "UPDATE notes SET title = ?2, content = ?3, revision = revision + 1, updated_at = ?4 \
         WHERE id = ?1 AND revision = ?5",
        params![id, input.title, input.content, now, current.revision],
    )?;
    if changed == 0 {
        return Err(AppError::Conflict(
            "笔记已在其他位置更新，请查看最新内容后再保存".into(),
        ));
    }
    get_in_conn(conn, id)
}

/// 置顶 / 收藏。两者都不改变 `revision` 与 `updated_at`（不是内容编辑）。
pub fn set_flags(
    db: &Db,
    id: &str,
    pinned: Option<bool>,
    favorite: Option<bool>,
) -> AppResult<Note> {
    db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE notes SET pinned = COALESCE(?2, pinned), \
             favorite = COALESCE(?3, favorite) WHERE id = ?1",
            params![id, pinned, favorite],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        get_in_conn(conn, id)
    })
}

/// 关联任务；`task_id = None` 表示取消关联。
pub fn set_task_link(db: &Db, id: &str, task_id: Option<String>) -> AppResult<Note> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let note = set_task_link_in_conn(&tx, id, task_id)?;
        tx.commit()?;
        Ok(note)
    })
}

/// 在调用方事务内关联任务（外键存在性校验与命令层一致）。
pub fn set_task_link_in_conn(
    conn: &Connection,
    id: &str,
    task_id: Option<String>,
) -> AppResult<Note> {
    let link = normalize_link(task_id);
    if let Some(task_id) = link.as_deref() {
        ensure_task_exists(conn, task_id)?;
    }
    let changed = conn.execute(
        "UPDATE notes SET task_id = ?2 WHERE id = ?1",
        params![id, link],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("笔记不存在或已删除".into()));
    }
    get_in_conn(conn, id)
}

/// 关联工作现场；`workspace_id = None` 表示取消关联。
pub fn set_workspace_link(db: &Db, id: &str, workspace_id: Option<String>) -> AppResult<Note> {
    let link = normalize_link(workspace_id);
    db.with_conn(|conn| {
        if let Some(workspace_id) = link.as_deref() {
            ensure_workspace_exists(conn, workspace_id)?;
        }
        let changed = conn.execute(
            "UPDATE notes SET workspace_id = ?2 WHERE id = ?1",
            params![id, link],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        get_in_conn(conn, id)
    })
}

/// 删除笔记。返回是否实际删除（重复调用幂等）。
pub fn delete(db: &Db, id: &str) -> AppResult<bool> {
    db.with_conn(|conn| Ok(conn.execute("DELETE FROM notes WHERE id = ?1", [id])? > 0))
}

// ── 收集箱转笔记 ────────────────────────────────────────────

fn find_by_source(conn: &Connection, capture_id: &str) -> AppResult<Option<Note>> {
    conn.query_row(
        &format!(
            "SELECT {} FROM notes WHERE source_capture_id = ?1",
            NOTE_COLUMNS
        ),
        [capture_id],
        row_to_note,
    )
    .optional()
    .map_err(AppError::from)
}

fn is_unique_violation(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(e, _)
            if e.code == rusqlite::ErrorCode::ConstraintViolation
    )
}

fn first_line_title(content: &str) -> String {
    let line = content.lines().next().unwrap_or("").trim();
    let title: String = line.chars().take(MAX_TITLE).collect();
    if title.is_empty() {
        "收集箱笔记".to_string()
    } else {
        title
    }
}

/// 把收集箱条目转为独立笔记。
///
/// - 原条目不做任何修改（默认保留在收集箱，用户可自行处理）；
/// - 同一 `capture_id` 重试只返回已有笔记（`duplicate = true`），不会重复创建；
/// - 链接条目的 URL / 备注会追加在正文末尾，正文原文完整保留。
pub fn convert_capture(db: &Db, capture_id: &str) -> AppResult<ConvertResult> {
    let capture_id = capture_id.trim();
    if capture_id.is_empty() {
        return Err(AppError::Validation("收集箱条目 ID 不能为空".into()));
    }

    match convert_capture_inner(db, capture_id) {
        Ok(result) => Ok(result),
        Err(AppError::Db(err)) if is_unique_violation(&err) => {
            // 并发竞争兜底：唯一索引命中说明另一请求已创建，按重复返回。
            match db.with_read(|conn| find_by_source(conn, capture_id))? {
                Some(note) => Ok(ConvertResult {
                    note,
                    duplicate: true,
                }),
                None => Err(AppError::Db(err)),
            }
        }
        Err(err) => Err(err),
    }
}

fn convert_capture_inner(db: &Db, capture_id: &str) -> AppResult<ConvertResult> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        if let Some(note) = find_by_source(&tx, capture_id)? {
            tx.commit()?;
            return Ok(ConvertResult {
                note,
                duplicate: true,
            });
        }

        let item = tx
            .query_row(
                "SELECT content, url, note FROM quick_capture_items WHERE id = ?1",
                [capture_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((content, url, note_text)) = item else {
            return Err(AppError::NotFound("收集箱条目不存在或已删除".into()));
        };

        let title = first_line_title(&content);
        let mut body = content;
        if let Some(url) = normalize_link(url) {
            if !body.contains(&url) {
                body.push_str("\n\n");
                body.push_str(&url);
            }
        }
        if let Some(extra) = normalize_link(note_text) {
            body.push_str("\n\n备注：");
            body.push_str(&extra);
        }
        validate(&title, &body)?;

        let now = now_iso();
        let note = Note {
            id: uuid::Uuid::new_v4().to_string(),
            title,
            content: body,
            pinned: false,
            favorite: false,
            task_id: None,
            workspace_id: None,
            source_capture_id: Some(capture_id.to_string()),
            revision: 1,
            created_at: now.clone(),
            updated_at: now,
            category_id: None,
            tags: Vec::new(),
        };
        tx.execute(
            "INSERT INTO notes (id, title, content, pinned, favorite, task_id, workspace_id, \
             source_capture_id, revision, created_at, updated_at) \
             VALUES (?1, ?2, ?3, 0, 0, NULL, NULL, ?4, 1, ?5, ?5)",
            params![
                note.id,
                note.title,
                note.content,
                note.source_capture_id,
                note.created_at
            ],
        )?;
        // 来源关系与笔记同事务写入：旧列 source_capture_id 保留为兼容读，
        // 新关系表承载转换来源与后续追加的顺序。
        tx.execute(
            "INSERT OR IGNORE INTO note_capture_sources \
             (note_id, capture_id, relation_kind, position, created_at) \
             VALUES (?1, ?2, 'converted_from', 0, ?3)",
            params![note.id, capture_id, note.created_at],
        )?;
        tx.commit()?;
        Ok(ConvertResult {
            note,
            duplicate: false,
        })
    })
}

/// 追加收集来源结果；`skipped` 为已在来源关系中的重复条目数。
#[derive(Debug, Clone, Serialize)]
pub struct AppendCapturesResult {
    pub note: Note,
    pub appended: usize,
    pub skipped: usize,
}

/// 笔记的收集来源追踪视图（6.1）。
///
/// - 关系来自 `note_capture_sources`；来源条目被删除时不报错，只把 `exists`
///   置为 `false`，保留弱引用与旧 `capture_id`；
/// - `kind` / `preview` 仅在来源仍存在时给出；`preview` 为正文首行安全摘要，
///   不回显长正文；已删除来源只返回弱引用字段。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteCaptureSource {
    pub capture_id: String,
    pub relation_kind: String,
    pub position: i64,
    pub created_at: String,
    pub exists: bool,
    pub kind: Option<String>,
    pub preview: Option<String>,
}

/// 来源摘要截断字符数（首行）。
const SOURCE_PREVIEW_LIMIT: usize = 60;

fn source_preview_of(
    content: Option<&str>,
    url: Option<&str>,
    note: Option<&str>,
) -> Option<String> {
    let first_line = content
        .unwrap_or("")
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_string();
    let base = if !first_line.is_empty() {
        first_line
    } else {
        url.or(note).unwrap_or("").trim().to_string()
    };
    if base.is_empty() {
        return None;
    }
    let mut chars = base.chars();
    let head: String = chars.by_ref().take(SOURCE_PREVIEW_LIMIT).collect();
    Some(if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    })
}

/// 笔记引用的暂存条目解析视图（不持久化磁盘路径）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteShelfLinkView {
    pub note_id: String,
    pub shelf_item_id: String,
    /// `active` = 条目仍在；`missing` = 已被删除 / 清空，只保留弱引用记录。
    pub state: String,
    pub kind: Option<String>,
    pub display_name: Option<String>,
    pub exists_state: Option<String>,
    pub group_id: Option<String>,
    pub group_name: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 把收集箱条目按创建时间正序追加到笔记正文。
///
/// - 单事务、最多 20 条、正文最终不超过 `MAX_CONTENT`；
/// - 重复来源（含历史 `source_capture_id` 回填关系）跳过，不重复追加；
/// - 附件不迁移，只追加正文 / URL / 备注文本；
/// - `expected_revision`：会改写正文的新增追加必须携带基线 revision 做 CAS；
///   纯重复（无新增、只 skipped）保持幂等，不要求基线。携带 `None` 但存在新增
///   内容时返回 Validation，不允许无并发基线覆盖他人刚保存的正文。
pub fn append_captures(
    db: &Db,
    note_id: &str,
    capture_ids: &[String],
    expected_revision: Option<i64>,
) -> AppResult<AppendCapturesResult> {
    if capture_ids.is_empty() {
        return Err(AppError::Validation("至少选择 1 条收集记录".into()));
    }
    if capture_ids.len() > MAX_APPEND_CAPTURES {
        return Err(AppError::Validation(format!(
            "一次最多追加 {MAX_APPEND_CAPTURES} 条收集记录"
        )));
    }
    let mut seen = std::collections::HashSet::with_capacity(capture_ids.len());
    let unique: Vec<&str> = capture_ids
        .iter()
        .map(String::as_str)
        .filter(|id| !id.trim().is_empty() && seen.insert(*id))
        .collect();
    if unique.is_empty() {
        return Err(AppError::Validation("收集记录 ID 不能为空".into()));
    }

    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let current = get_in_conn(&tx, note_id)?;

        let mut existing: std::collections::HashSet<String> = {
            let mut stmt =
                tx.prepare("SELECT capture_id FROM note_capture_sources WHERE note_id = ?1")?;
            let rows = stmt.query_map([note_id], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<std::collections::HashSet<_>>>()?
        };
        // 历史兼容：旧列 source_capture_id 指向的转换来源同样视为已存在，不重复追加。
        if let Some(legacy) = current.source_capture_id.as_deref() {
            if !legacy.is_empty() {
                existing.insert(legacy.to_string());
            }
        }

        let mut selected = Vec::new();
        for capture_id in &unique {
            let row = tx
                .query_row(
                    "SELECT content, url, note, created_at FROM quick_capture_items WHERE id = ?1",
                    [capture_id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, Option<String>>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    },
                )
                .optional()?;
            let Some(row) = row else {
                return Err(AppError::NotFound(format!(
                    "收集记录不存在或已删除: {capture_id}"
                )));
            };
            selected.push((capture_id.to_string(), row));
        }
        selected.sort_by(|a, b| a.1 .3.cmp(&b.1 .3).then_with(|| a.0.cmp(&b.0)));

        let mut body = current.content.clone();
        let mut appended = 0usize;
        let mut skipped = 0usize;
        let mut next_position: i64 = tx.query_row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM note_capture_sources WHERE note_id = ?1",
            [note_id],
            |r| r.get(0),
        )?;
        let now = now_iso();
        for (capture_id, (content, url, note_text, created_at)) in selected {
            if existing.contains(&capture_id) {
                skipped += 1;
                continue;
            }
            let mut block = String::from("\n\n---\n\n【收集箱追加 · ");
            block.push_str(&created_at);
            block.push_str("】\n");
            if content.trim().is_empty() {
                block.push_str("(无正文)");
            } else {
                block.push_str(content.trim());
            }
            if let Some(url) = normalize_link(url) {
                block.push_str("\n");
                block.push_str(&url);
            }
            if let Some(extra) = normalize_link(note_text) {
                block.push_str("\n备注：");
                block.push_str(&extra);
            }
            body.push_str(&block);
            tx.execute(
                "INSERT INTO note_capture_sources \
                 (note_id, capture_id, relation_kind, position, created_at) \
                 VALUES (?1, ?2, 'appended', ?3, ?4)",
                params![note_id, capture_id, next_position, now],
            )?;
            next_position += 1;
            appended += 1;
        }

        if appended == 0 {
            tx.commit()?;
            return Ok(AppendCapturesResult {
                note: current,
                appended: 0,
                skipped,
            });
        }
        validate(&current.title, &body)?;
        match expected_revision {
            Some(expected) => {
                if expected != current.revision {
                    return Err(AppError::Conflict(
                        "笔记已在其他位置更新，请查看最新内容后再追加".into(),
                    ));
                }
            }
            None => {
                return Err(AppError::Validation(
                    "追加必须携带 expected_revision 基线".into(),
                ));
            }
        }
        let changed = tx.execute(
            "UPDATE notes SET content = ?2, revision = revision + 1, updated_at = ?3 \
             WHERE id = ?1 AND revision = ?4",
            params![note_id, body, now, current.revision],
        )?;
        if changed == 0 {
            return Err(AppError::Conflict(
                "笔记已在其他位置更新，请查看最新内容后再追加".into(),
            ));
        }
        let note = get_in_conn(&tx, note_id)?;
        tx.commit()?;
        Ok(AppendCapturesResult {
            note,
            appended,
            skipped,
        })
    })
}

/// 列出笔记的全部收集来源（6.1）。
///
/// 关系表为空时回退读取历史列 `notes.source_capture_id`（只读展示，不回填关系行）；
/// 来源条目已被删除的行保留为弱引用：`exists=false`，`kind` / `preview` 为 `None`。
pub fn list_capture_sources(db: &Db, note_id: &str) -> AppResult<Vec<NoteCaptureSource>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT s.capture_id, s.relation_kind, s.position, s.created_at, \
                    c.id, c.kind, c.content, c.url, c.note \
             FROM note_capture_sources s \
             LEFT JOIN quick_capture_items c ON c.id = s.capture_id \
             WHERE s.note_id = ?1 \
             ORDER BY s.position ASC, s.created_at ASC, s.capture_id ASC",
        )?;
        let rows = stmt.query_map([note_id], |r| {
            let capture_id: String = r.get(0)?;
            let relation_kind: String = r.get(1)?;
            let position: i64 = r.get(2)?;
            let created_at: String = r.get(3)?;
            let item_id: Option<String> = r.get(4)?;
            let kind: Option<String> = r.get(5)?;
            let content: Option<String> = r.get(6)?;
            let url: Option<String> = r.get(7)?;
            let note_text: Option<String> = r.get(8)?;
            let exists = item_id.is_some();
            let preview =
                source_preview_of(content.as_deref(), url.as_deref(), note_text.as_deref());
            Ok(NoteCaptureSource {
                capture_id,
                relation_kind,
                position,
                created_at,
                exists,
                kind,
                preview,
            })
        })?;
        let mut out: Vec<NoteCaptureSource> = rows.collect::<rusqlite::Result<_>>()?;

        if out.is_empty() {
            // 旧库兼容：没有关系行时按历史 source_capture_id 回退，只读不写。
            let legacy: Option<String> = conn
                .query_row(
                    "SELECT source_capture_id FROM notes WHERE id = ?1",
                    [note_id],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten()
                .filter(|s| !s.is_empty());
            if let Some(capture_id) = legacy {
                let row = conn
                    .query_row(
                        "SELECT kind, content, url, note, created_at FROM quick_capture_items \
                         WHERE id = ?1",
                        [&capture_id],
                        |r| {
                            Ok((
                                r.get::<_, Option<String>>(0)?,
                                r.get::<_, Option<String>>(1)?,
                                r.get::<_, Option<String>>(2)?,
                                r.get::<_, Option<String>>(3)?,
                                r.get::<_, String>(4)?,
                            ))
                        },
                    )
                    .optional()?;
                match row {
                    Some((kind, content, url, note_text, created_at)) => {
                        out.push(NoteCaptureSource {
                            capture_id,
                            relation_kind: "converted_from".into(),
                            position: 0,
                            created_at,
                            exists: true,
                            kind,
                            preview: source_preview_of(
                                content.as_deref(),
                                url.as_deref(),
                                note_text.as_deref(),
                            ),
                        })
                    }
                    None => out.push(NoteCaptureSource {
                        capture_id,
                        relation_kind: "converted_from".into(),
                        position: 0,
                        created_at: String::new(),
                        exists: false,
                        kind: None,
                        preview: None,
                    }),
                }
            }
        }
        Ok(out)
    })
}

/// 列出笔记的暂存引用；失效引用保留并标记 `missing`，不伪造路径或内容。
pub fn list_shelf_links(db: &Db, note_id: &str) -> AppResult<Vec<NoteShelfLinkView>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT l.note_id, l.shelf_item_id, i.id, i.kind, i.display_name, i.exists_state, \
                    i.group_id, g.name, l.created_at, l.updated_at \
             FROM note_shelf_links l \
             LEFT JOIN shelf_items i ON i.id = l.shelf_item_id \
             LEFT JOIN shelf_groups g ON g.id = i.group_id \
             WHERE l.note_id = ?1 \
             ORDER BY l.created_at ASC, l.shelf_item_id ASC",
        )?;
        let rows = stmt.query_map([note_id], |r| {
            let item_id: Option<String> = r.get(2)?;
            Ok(NoteShelfLinkView {
                note_id: r.get(0)?,
                shelf_item_id: r.get(1)?,
                state: if item_id.is_some() {
                    "active".into()
                } else {
                    "missing".into()
                },
                kind: r.get(3)?,
                display_name: r.get(4)?,
                exists_state: r.get(5)?,
                group_id: r.get(6)?,
                group_name: r.get(7)?,
                created_at: r.get(8)?,
                updated_at: r.get(9)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(AppError::from)
    })
}

/// 新建 / 刷新笔记到暂存条目的弱引用；条目必须当前存在，但不复制文件。
pub fn link_shelf(db: &Db, note_id: &str, shelf_item_id: &str) -> AppResult<()> {
    let shelf_item_id = shelf_item_id.trim();
    if shelf_item_id.is_empty() {
        return Err(AppError::Validation("暂存条目 ID 不能为空".into()));
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let note_exists: i64 =
            tx.query_row("SELECT COUNT(*) FROM notes WHERE id = ?1", [note_id], |r| {
                r.get(0)
            })?;
        if note_exists == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        let item_exists: i64 = tx.query_row(
            "SELECT COUNT(*) FROM shelf_items WHERE id = ?1",
            [shelf_item_id],
            |r| r.get(0),
        )?;
        if item_exists == 0 {
            return Err(AppError::NotFound("暂存条目不存在或已删除".into()));
        }
        let now = now_iso();
        tx.execute(
            "INSERT INTO note_shelf_links (note_id, shelf_item_id, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?3) \
             ON CONFLICT(note_id, shelf_item_id) DO UPDATE SET updated_at = excluded.updated_at",
            params![note_id, shelf_item_id, now],
        )?;
        tx.commit()?;
        Ok(())
    })
}

pub fn unlink_shelf(db: &Db, note_id: &str, shelf_item_id: &str) -> AppResult<bool> {
    db.with_conn(|conn| {
        Ok(conn.execute(
            "DELETE FROM note_shelf_links WHERE note_id = ?1 AND shelf_item_id = ?2",
            params![note_id, shelf_item_id],
        )? > 0)
    })
}

// ── 模板（内置轻量文本模板，不单独建表）────────────────────

pub fn templates() -> Vec<NoteTemplate> {
    vec![
        NoteTemplate {
            id: "meeting".into(),
            name: "会议记录".into(),
            content: "## 会议记录\n时间：\n参与人：\n议题：\n\n## 结论\n\n## 待办\n- ".into(),
        },
        NoteTemplate {
            id: "reading".into(),
            name: "阅读摘录".into(),
            content: "## 摘录\n来源：\n\n## 要点\n- \n\n## 我的想法\n".into(),
        },
        NoteTemplate {
            id: "weekly".into(),
            name: "本周回顾".into(),
            content:
                "## 本周完成\n- \n\n## 进行中\n- \n\n## 下周计划\n- \n\n## 风险 / 需要支持\n- "
                    .into(),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db(tag: &str) -> (std::path::PathBuf, Db) {
        let dir = std::env::temp_dir().join(format!("td-notes-{}-{}", tag, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("创建临时目录失败");
        // notes 表由迁移 v25 创建（见 `tmp/acceptance/quick-notes/schema.sql`）
        let db = Db::open(&dir.join("t.db")).expect("打开临时数据库失败");
        (dir, db)
    }

    fn cleanup(dir: &std::path::Path) {
        let _ = std::fs::remove_dir_all(dir);
    }

    fn new_note(db: &Db, title: &str, content: &str) -> Note {
        create(
            db,
            CreateNoteInput {
                title: Some(title.into()),
                content: Some(content.into()),
                category_id: None,
            },
        )
        .expect("创建笔记失败")
    }

    fn update_input(title: &str, content: &str, revision: Option<i64>) -> UpdateNoteInput {
        UpdateNoteInput {
            title: title.into(),
            content: content.into(),
            expected_revision: revision,
            force: false,
        }
    }

    fn insert_task(db: &Db, id: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
                params![id, format!("任务{}", id), now_iso()],
            )?;
            Ok(())
        })
        .expect("插入任务失败");
    }

    fn insert_workspace(db: &Db, id: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_snapshots (id, name, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, ?3)",
                params![id, format!("现场{}", id), now_iso()],
            )?;
            Ok(())
        })
        .expect("插入工作现场失败");
    }

    fn insert_capture(db: &Db, id: &str, content: &str, url: Option<&str>, note: Option<&str>) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO quick_capture_items \
                 (id, client_id, kind, content, url, note, status, created_at, updated_at) \
                 VALUES (?1, ?1, 'text', ?2, ?3, ?4, 'inbox', ?5, ?5)",
                params![id, content, url, note, now_iso()],
            )?;
            Ok(())
        })
        .expect("插入收集箱条目失败");
    }

    #[test]
    fn schema_and_crud_roundtrip() {
        let (dir, db) = temp_db("crud");
        let note = new_note(&db, "标题", "第一行\n第二行");
        assert_eq!(note.revision, 1);
        assert!(!note.pinned && !note.favorite);

        let fetched = get(&db, &note.id).expect("读取笔记失败");
        assert_eq!(fetched.content, "第一行\n第二行");

        let updated =
            update(&db, &note.id, update_input("新标题", "新正文", Some(1))).expect("更新失败");
        assert_eq!(updated.revision, 2);
        assert_eq!(updated.title, "新标题");

        assert!(delete(&db, &note.id).expect("删除失败"));
        assert!(!delete(&db, &note.id).expect("重复删除应幂等"));
        assert!(matches!(get(&db, &note.id), Err(AppError::NotFound(_))));

        cleanup(&dir);
    }

    #[test]
    fn empty_note_is_allowed_but_limits_are_enforced() {
        let (dir, db) = temp_db("limits");
        let empty = create(&db, CreateNoteInput::default()).expect("空笔记应允许创建");
        assert_eq!(empty.title, "");
        assert_eq!(empty.content, "");

        let too_long_title = "字".repeat(MAX_TITLE + 1);
        let err = create(
            &db,
            CreateNoteInput {
                title: Some(too_long_title),
                content: None,
                category_id: None,
            },
        )
        .expect_err("超长标题应拒绝");
        assert!(matches!(err, AppError::Validation(_)));

        let too_long_content = "字".repeat(MAX_CONTENT + 1);
        let err = create(
            &db,
            CreateNoteInput {
                title: None,
                content: Some(too_long_content),
                category_id: None,
            },
        )
        .expect_err("超长正文应拒绝");
        assert!(matches!(err, AppError::Validation(_)));
        cleanup(&dir);
    }

    #[test]
    fn long_text_roundtrip() {
        let (dir, db) = temp_db("long");
        let content = "长文".repeat(30_000); // 60,000 字符
        let note = new_note(&db, "长文", &content);
        let fetched = get(&db, &note.id).expect("读取长文失败");
        assert_eq!(fetched.content.chars().count(), content.chars().count());
        let list = list(&db, &ListFilter::default()).expect("列表失败");
        assert_eq!(list[0].content_chars as usize, content.chars().count());
        cleanup(&dir);
    }

    #[test]
    fn noop_update_does_not_bump_revision() {
        let (dir, db) = temp_db("noop");
        let note = new_note(&db, "标题", "正文");
        let same = update(&db, &note.id, update_input("标题", "正文", Some(1))).expect("更新失败");
        assert_eq!(same.revision, 1);
        cleanup(&dir);
    }

    #[test]
    fn revision_conflict_detected_and_force_overrides() {
        let (dir, db) = temp_db("conflict");
        let note = new_note(&db, "标题", "正文");
        update(&db, &note.id, update_input("标题", "别人改过", None)).expect("更新失败");

        let err = update(&db, &note.id, update_input("我的标题", "我的正文", Some(1)))
            .expect_err("旧版本应冲突");
        assert!(matches!(err, AppError::Conflict(_)));

        let forced = update(
            &db,
            &note.id,
            UpdateNoteInput {
                title: "我的标题".into(),
                content: "我的正文".into(),
                expected_revision: Some(1),
                force: true,
            },
        )
        .expect("显式覆盖应成功");
        assert_eq!(forced.title, "我的标题");
        assert_eq!(forced.revision, 3);
        cleanup(&dir);
    }

    #[test]
    fn pin_and_favorite_ordering() {
        let (dir, db) = temp_db("flags");
        let a = new_note(&db, "A", "");
        let b = new_note(&db, "B", "");
        let c = new_note(&db, "C", "");
        set_flags(&db, &a.id, Some(true), None).expect("置顶失败");
        set_flags(&db, &c.id, None, Some(true)).expect("收藏失败");

        let all = list(&db, &ListFilter::default()).expect("列表失败");
        assert_eq!(all[0].id, a.id, "置顶优先");
        assert_eq!(all.len(), 3);

        let pinned = list(
            &db,
            &ListFilter {
                pinned_only: true,
                ..Default::default()
            },
        )
        .expect("置顶筛选失败");
        assert_eq!(pinned.len(), 1);
        assert_eq!(pinned[0].id, a.id);

        let favorites = list(
            &db,
            &ListFilter {
                favorite_only: true,
                ..Default::default()
            },
        )
        .expect("收藏筛选失败");
        assert_eq!(favorites.len(), 1);
        assert_eq!(favorites[0].id, c.id);

        let b_after = get(&db, &b.id).expect("读取失败");
        assert_eq!(b_after.revision, 1);
        cleanup(&dir);
    }

    #[test]
    fn search_matches_title_and_content_and_escapes_wildcards() {
        let (dir, db) = temp_db("search");
        let a = new_note(&db, "会议纪要", "讨论了发布计划");
        let _b = new_note(&db, "读书", "100% 完成");
        let _c = new_note(&db, "备忘", "周末采购清单");
        let hits = search(&db, "发布", None).expect("搜索失败");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, a.id);

        // `%` 按字面量匹配，不能变成通配符
        let literal = search(&db, "100%", None).expect("搜索失败");
        assert_eq!(literal.len(), 1);

        let none = search(&db, "不存在的关键词", None).expect("搜索失败");
        assert!(none.is_empty());

        // 总数与列表共用过滤条件：分页窗口不改变 count
        assert_eq!(count(&db, &ListFilter::default()).expect("总数失败"), 3);
        assert_eq!(
            count(
                &db,
                &ListFilter {
                    query: Some("发布".into()),
                    ..Default::default()
                },
            )
            .expect("搜索总数失败"),
            1
        );
        assert_eq!(
            count(
                &db,
                &ListFilter {
                    limit: Some(1),
                    offset: Some(2),
                    ..Default::default()
                },
            )
            .expect("分页总数失败"),
            3
        );
        cleanup(&dir);
    }

    #[test]
    fn links_validate_and_clear() {
        let (dir, db) = temp_db("links");
        insert_task(&db, "t1");
        insert_workspace(&db, "w1");
        let note = new_note(&db, "关联", "正文");

        let linked = set_task_link(&db, &note.id, Some("t1".into())).expect("关联任务失败");
        assert_eq!(linked.task_id.as_deref(), Some("t1"));
        let linked = set_workspace_link(&db, &note.id, Some("w1".into())).expect("关联现场失败");
        assert_eq!(linked.workspace_id.as_deref(), Some("w1"));

        let by_task = list(
            &db,
            &ListFilter {
                task_id: Some("t1".into()),
                ..Default::default()
            },
        )
        .expect("按任务筛选失败");
        assert_eq!(by_task.len(), 1);

        let cleared = set_task_link(&db, &note.id, None).expect("取消关联失败");
        assert!(cleared.task_id.is_none());

        let err =
            set_task_link(&db, &note.id, Some("missing".into())).expect_err("不存在的任务应拒绝");
        assert!(matches!(err, AppError::NotFound(_)));
        cleanup(&dir);
    }

    #[test]
    fn convert_capture_preserves_source_and_is_idempotent() {
        let (dir, db) = temp_db("convert");
        insert_capture(
            &db,
            "cap1",
            "这是一条收集箱想法\n第二行",
            Some("https://example.com/a"),
            Some("补充备注"),
        );

        let first = convert_capture(&db, "cap1").expect("转换失败");
        assert!(!first.duplicate);
        assert_eq!(first.note.title, "这是一条收集箱想法");
        assert_eq!(first.note.source_capture_id.as_deref(), Some("cap1"));
        assert!(first.note.content.contains("https://example.com/a"));
        assert!(first.note.content.contains("补充备注"));

        // 原条目保持不变
        let original = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT content, status FROM quick_capture_items WHERE id = 'cap1'",
                    [],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .map_err(AppError::from)
            })
            .expect("读取原条目失败");
        assert_eq!(original.0, "这是一条收集箱想法\n第二行");
        assert_eq!(original.1, "inbox");

        // 重试不重复创建
        let second = convert_capture(&db, "cap1").expect("重试失败");
        assert!(second.duplicate);
        assert_eq!(second.note.id, first.note.id);
        let relation: String = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT relation_kind FROM note_capture_sources \
                     WHERE note_id = ?1 AND capture_id = 'cap1'",
                    [&first.note.id],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .expect("读取转笔记来源关系失败");
        assert_eq!(relation, "converted_from");
        let count = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM notes WHERE source_capture_id = 'cap1'",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(AppError::from)
            })
            .expect("统计失败");
        assert_eq!(count, 1);

        let err = convert_capture(&db, "missing").expect_err("不存在的条目应失败");
        assert!(matches!(err, AppError::NotFound(_)));
        cleanup(&dir);
    }

    #[test]
    fn categories_tags_and_revision_isolation() {
        let (dir, db) = temp_db("taxonomy");
        let cat = create_category(&db, "工作", "work", "blue").expect("创建分类失败");
        assert!(
            create_category(&db, "工作", "folder", "neutral").is_err(),
            "分类名必须大小写不敏感去重"
        );
        assert!(create_category(&db, "  ", "folder", "neutral").is_err());
        assert!(create_category(&db, "太长分类", "不存在的图标", "neutral").is_err());

        let note = create(
            &db,
            CreateNoteInput {
                title: Some("分类笔记".into()),
                content: Some("正文".into()),
                category_id: Some(cat.id.clone()),
            },
        )
        .expect("按分类创建失败");
        assert_eq!(note.category_id.as_deref(), Some(cat.id.as_str()));
        let revision_before = note.revision;

        let tagged = set_note_tags(
            &db,
            &note.id,
            &[" Alpha ".into(), "alpha".into(), "Beta".into()],
        )
        .expect("设置标签失败");
        assert_eq!(tagged.tags.len(), 2, "trim + NOCASE 去重后应只剩两个标签");
        assert_eq!(tagged.revision, revision_before, "标签不递增正文 revision");
        let tags = list_tags(&db).expect("读取标签失败");
        assert!(tags
            .iter()
            .any(|item| item.tag == "Alpha" && item.note_count == 1));

        let too_many: Vec<String> = (0..21).map(|i| format!("tag-{i}")).collect();
        assert!(
            set_note_tags(&db, &note.id, &too_many).is_err(),
            "最多 20 个标签"
        );

        let updated = set_note_category(&db, &note.id, None).expect("清除分类失败");
        assert_eq!(updated.category_id, None);
        assert_eq!(updated.revision, revision_before, "分类不递增正文 revision");
        delete_category(&db, &cat.id).expect("删除分类失败");
        assert_eq!(
            get(&db, &note.id).unwrap().category_id,
            None,
            "删除分类后笔记归未分类"
        );

        let second = create_category(&db, "学习", "book", "green").unwrap();
        reorder_categories(&db, &[second.id.clone(), cat.id.clone()])
            .expect_err("已删除分类不能参与重排");
        cleanup(&dir);
    }

    #[test]
    fn append_captures_blocks_duplicates_and_cas() {
        let (dir, db) = temp_db("append");
        insert_capture(&db, "c1", "第一条收集", None, None);
        insert_capture(&db, "c2", "第二条收集", Some("https://example.com"), None);
        insert_capture(&db, "c3", "第三条收集", None, None);
        let note = new_note(&db, "目标笔记", "原正文");
        let result = append_captures(
            &db,
            &note.id,
            &["c1".into(), "c2".into()],
            Some(note.revision),
        )
        .expect("追加失败");
        assert_eq!(result.appended, 2);
        assert_eq!(result.skipped, 0);
        assert!(result.note.content.starts_with("原正文"));
        assert!(result.note.content.contains("【收集箱追加 ·"));
        assert!(result.note.content.contains("第一条收集"));
        assert!(result.note.content.contains("https://example.com"));
        assert!(result.note.revision > note.revision);

        // 契约：入参先去重，重复条目只跳过、不重复计数；c1 已在来源关系中 → skipped=1。
        let duplicate = append_captures(
            &db,
            &note.id,
            &["c1".into(), "c1".into()],
            Some(result.note.revision),
        )
        .expect("重复追加应幂等");
        assert_eq!(duplicate.appended, 0);
        assert_eq!(duplicate.skipped, 1);

        // 旧 revision 必须冲突：用尚未关联的新来源 c3，避免被纯重复幂等短路。
        let stale = append_captures(&db, &note.id, &["c3".into()], Some(1))
            .expect_err("旧 revision 必须冲突");
        assert!(matches!(stale, AppError::Conflict(_)));
        assert!(append_captures(&db, &note.id, &[], None).is_err());

        // 来源关系：converted_from 由转笔记写入，appended 由追加写入。
        let relation_count: i64 = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM note_capture_sources WHERE note_id = ?1",
                    params![note.id],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(relation_count, 2);
        cleanup(&dir);
    }

    #[test]
    fn shelf_links_are_weak_and_report_missing() {
        let (dir, db) = temp_db("shelflinks");
        let note = new_note(&db, "引用笔记", "正文");
        let shelf_item =
            crate::shelf::add_text(&db, "被引用文本", "manual", None).expect("创建暂存条目失败");
        link_shelf(&db, &note.id, &shelf_item.id).expect("建立引用失败");
        let links = list_shelf_links(&db, &note.id).expect("读取引用失败");
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].state, "active");
        assert_eq!(links[0].display_name.as_deref(), Some("被引用文本"));

        // 条目不存在时列表标 missing，不保存磁盘路径。
        db.with_conn(|conn| {
            conn.execute(
                "DELETE FROM shelf_items WHERE id = ?1",
                params![shelf_item.id],
            )?;
            Ok(())
        })
        .unwrap();
        let links = list_shelf_links(&db, &note.id).unwrap();
        assert_eq!(links[0].state, "missing");
        assert!(unlink_shelf(&db, &note.id, &shelf_item.id).unwrap());
        assert!(link_shelf(&db, &note.id, "missing-shelf").is_err());
        cleanup(&dir);
    }

    #[test]
    fn capture_sources_track_existing_missing_and_legacy_fallback() {
        let (dir, db) = temp_db("sources");
        insert_capture(
            &db,
            "cap-a",
            "第一条收集想法\n第二行",
            Some("https://example.com/a"),
            Some("备注"),
        );
        let converted = convert_capture(&db, "cap-a").expect("转换失败");

        let sources = list_capture_sources(&db, &converted.note.id).expect("读取来源失败");
        assert_eq!(sources.len(), 1);
        let first = &sources[0];
        assert!(first.exists);
        assert_eq!(first.relation_kind, "converted_from");
        assert_eq!(first.kind.as_deref(), Some("text"));
        assert!(first.preview.as_deref().unwrap().contains("第一条收集想法"));

        // 来源条目删除后：关系行保留为弱引用，exists=false，不回显正文摘要。
        db.with_conn(|conn| {
            conn.execute("DELETE FROM quick_capture_items WHERE id = 'cap-a'", [])?;
            Ok(())
        })
        .unwrap();
        let sources = list_capture_sources(&db, &converted.note.id).expect("读取失效来源失败");
        assert_eq!(sources.len(), 1);
        assert!(!sources[0].exists);
        assert!(sources[0].kind.is_none());
        assert!(sources[0].preview.is_none());

        // 旧库兼容：无关系行时回退读 notes.source_capture_id（只读，不回填关系行）。
        let legacy = new_note(&db, "旧笔记", "历史正文");
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE notes SET source_capture_id = 'cap-legacy' WHERE id = ?1",
                params![legacy.id],
            )?;
            Ok(())
        })
        .unwrap();
        let legacy_sources = list_capture_sources(&db, &legacy.id).expect("回退读取失败");
        assert_eq!(legacy_sources.len(), 1);
        assert_eq!(legacy_sources[0].capture_id, "cap-legacy");
        assert!(!legacy_sources[0].exists, "不存在的旧来源标记为失效");
        cleanup(&dir);
    }

    #[test]
    fn append_conflict_rolls_back_body_and_sources() {
        let (dir, db) = temp_db("append-rollback");
        insert_capture(&db, "c1", "第一条收集", None, None);
        let note = new_note(&db, "目标笔记", "原正文");

        let stale = append_captures(&db, &note.id, &["c1".into()], Some(99))
            .expect_err("旧 revision 必须冲突");
        assert!(matches!(stale, AppError::Conflict(_)));

        // 冲突整体回滚：正文未变，来源关系未写入。
        let fetched = get(&db, &note.id).expect("读取失败");
        assert_eq!(fetched.content, "原正文");
        let source_count: i64 = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM note_capture_sources WHERE note_id = ?1",
                    params![note.id],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(source_count, 0);
        cleanup(&dir);
    }

    #[test]
    fn append_without_baseline_rejects_new_content_but_allows_pure_duplicate() {
        let (dir, db) = temp_db("append-baseline");
        insert_capture(&db, "c1", "第一条收集", None, None);
        let note = new_note(&db, "目标笔记", "原正文");

        // None 基线 + 新来源：必须 Validation，正文与来源关系均不写入。
        let missing = append_captures(&db, &note.id, &["c1".into()], None)
            .expect_err("无基线追加新内容必须报错");
        assert!(matches!(missing, AppError::Validation(_)));
        let fetched = get(&db, &note.id).expect("读取失败");
        assert_eq!(fetched.content, "原正文");
        let source_count: i64 = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM note_capture_sources WHERE note_id = ?1",
                    params![note.id],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(source_count, 0);

        // 先带基线正常追加一次。
        let first = append_captures(&db, &note.id, &["c1".into()], Some(note.revision))
            .expect("带基线追加失败");
        assert_eq!(first.appended, 1);

        // None 基线 + 纯重复：幂等跳过，不要求基线、不递增 revision。
        let duplicate = append_captures(&db, &note.id, &["c1".into()], None)
            .expect("纯重复应幂等成功");
        assert_eq!(duplicate.appended, 0);
        assert_eq!(duplicate.skipped, 1);
        assert_eq!(
            duplicate.note.revision, first.note.revision,
            "纯重复不递增正文 revision"
        );
        cleanup(&dir);
    }

    #[test]
    fn metadata_edits_do_not_bump_body_revision() {
        let (dir, db) = temp_db("meta-rev");
        let note = new_note(&db, "标题", "正文");
        let before = note.revision;

        set_flags(&db, &note.id, Some(true), Some(true)).expect("置顶收藏失败");
        let after_flags = get(&db, &note.id).unwrap();
        assert_eq!(after_flags.revision, before);

        let cat = create_category(&db, "工作", "work", "blue").unwrap();
        set_note_category(&db, &note.id, Some(cat.id.clone())).expect("分类失败");
        set_note_tags(&db, &note.id, &["标签A".into()]).expect("标签失败");
        let after_meta = get(&db, &note.id).unwrap();
        assert_eq!(after_meta.revision, before, "元数据修改不递增正文 revision");
        cleanup(&dir);
    }

    #[test]
    fn shelf_links_lifecycle_delete_restore_purge_and_note_delete_keeps_items() {
        let (dir, db) = temp_db("shelf-lifecycle");
        let note = new_note(&db, "引用笔记", "正文");
        let item =
            crate::shelf::add_text(&db, "被引用文本", "manual", None).expect("创建暂存条目失败");
        link_shelf(&db, &note.id, &item.id).expect("建立引用失败");

        // 删除条目 → 失效弱引用。
        db.with_conn(|conn| {
            conn.execute("DELETE FROM shelf_items WHERE id = ?1", params![item.id])?;
            Ok(())
        })
        .unwrap();
        let links = list_shelf_links(&db, &note.id).unwrap();
        assert_eq!(links[0].state, "missing");

        // 撤销恢复（同 id 行重新落库）→ 引用恢复 active。
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO shelf_items \
                 (id, kind, display_name, source_kind, storage_mode, content, note, \
                  exists_state, created_at, updated_at) \
                 VALUES (?1, 'text', '被引用文本', 'manual', 'reference', '被引用文本', '', \
                  'ok', ?2, ?2)",
                params![item.id, now_iso()],
            )?;
            Ok(())
        })
        .unwrap();
        let links = list_shelf_links(&db, &note.id).unwrap();
        assert_eq!(links[0].state, "active");

        // 永久清理 → 再次失效，弱引用仍保留。
        db.with_conn(|conn| {
            conn.execute("DELETE FROM shelf_items WHERE id = ?1", params![item.id])?;
            Ok(())
        })
        .unwrap();
        let links = list_shelf_links(&db, &note.id).unwrap();
        assert_eq!(links[0].state, "missing");

        // 删除笔记只删 note_shelf_links 关系，不删 shelf_items。
        let item2 = crate::shelf::add_text(&db, "保留条目", "manual", None).unwrap();
        link_shelf(&db, &note.id, &item2.id).unwrap();
        let items_before: i64 = db
            .with_read(|conn| {
                conn.query_row("SELECT COUNT(*) FROM shelf_items", [], |r| r.get::<_, i64>(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        delete(&db, &note.id).unwrap();
        let items_after: i64 = db
            .with_read(|conn| {
                conn.query_row("SELECT COUNT(*) FROM shelf_items", [], |r| r.get::<_, i64>(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(items_before, items_after, "删除笔记不得删除暂存条目");
        let link_count: i64 = db
            .with_read(|conn| {
                conn.query_row("SELECT COUNT(*) FROM note_shelf_links", [], |r| {
                    r.get::<_, i64>(0)
                })
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(link_count, 0);
        cleanup(&dir);
    }

    #[test]
    fn templates_are_non_empty() {
        let templates = templates();
        assert!(!templates.is_empty());
        assert!(templates
            .iter()
            .all(|t| !t.name.is_empty() && !t.content.is_empty()));
    }
}
