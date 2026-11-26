//! 小说 Phase 1「故事规划」后端：Story Brief / Outline 节点 / Plotline / Beat。
//!
//! 设计依据 `docs/novel-workspace/ADR-NOVEL-007-大纲节点模型与章节弱引用.md`：
//! - 一个小说项目只有一棵大纲树，节点用 `node_kind` 强类型；
//! - Beat / Chapter Plan 复用节点，不另建树；
//! - 章节是弱引用（删除章节后节点保留、目标置空）；
//! - Plotline 独立存储，与节点多对多；
//! - 归档项目读取允许、写入拒绝；父链循环与跨项目引用在命令事务内校验。
//!
//! 本文件不注册 Agent operation，也不写正文：大纲调整不自动改正文。

use std::collections::HashSet;
use std::sync::Arc;

use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

/// v102：Story Brief + 单树 Outline + Plotline + 节点/剧情线关联。
///
/// 纯新增表；`parent_id` 与 `project_id` 的复合外键延迟到事务提交时检查，
/// 允许备份恢复按行文件顺序写入父子节点。章节弱引用由 `ON DELETE SET NULL` 保证。
pub const MIGRATION_102: (i64, &'static str) = (
    102,
    r#"
-- v102（小说 Phase 1）：故事企划 / 大纲树 / 剧情线 / 节点关联。
CREATE TABLE novel_story_briefs (
  project_id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT '[]',
  audience TEXT NOT NULL DEFAULT '',
  premise TEXT NOT NULL DEFAULT '',
  logline TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT '',
  synopsis TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT '',
  pov_strategy TEXT NOT NULL DEFAULT '',
  tense TEXT NOT NULL DEFAULT '',
  planned_deadline TEXT,
  constraints TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','locked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE novel_outline_nodes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  parent_id TEXT,
  node_kind TEXT NOT NULL
    CHECK (node_kind IN ('act','arc','plotline_ref','beat','chapter_ref','scene_ref','note')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned','drafting','written','revised','dropped')),
  target_chapter_id TEXT REFERENCES novel_chapters(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id, project_id),
  CHECK (parent_id IS NULL OR parent_id <> id),
  FOREIGN KEY (parent_id, project_id)
    REFERENCES novel_outline_nodes(id, project_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX idx_novel_outline_parent
  ON novel_outline_nodes(project_id, parent_id, sort_order, created_at);
CREATE INDEX idx_novel_outline_kind
  ON novel_outline_nodes(project_id, node_kind, status);
CREATE INDEX idx_novel_outline_chapter
  ON novel_outline_nodes(target_chapter_id);

CREATE TABLE novel_plotlines (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'main'
    CHECK (kind IN ('main','sub','romance','mystery','character','other')),
  core_question TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned','active','resolved','abandoned')),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id, project_id)
);
CREATE INDEX idx_novel_plotline_order
  ON novel_plotlines(project_id, status, sort_order, created_at);
CREATE INDEX idx_novel_plotline_kind ON novel_plotlines(project_id, kind);

CREATE TABLE novel_outline_node_plotlines (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  plotline_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, node_id, plotline_id),
  FOREIGN KEY (node_id, project_id)
    REFERENCES novel_outline_nodes(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (plotline_id, project_id)
    REFERENCES novel_plotlines(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_node_plotline
  ON novel_outline_node_plotlines(project_id, plotline_id, node_id);
"#,
);

const OUTLINE_NODE_KINDS: &[&str] = &[
    "act",
    "arc",
    "plotline_ref",
    "beat",
    "chapter_ref",
    "scene_ref",
    "note",
];
const OUTLINE_NODE_STATUSES: &[&str] =
    &["planned", "drafting", "written", "revised", "dropped"];
const PLOTLINE_KINDS: &[&str] = &["main", "sub", "romance", "mystery", "character", "other"];
const PLOTLINE_STATUSES: &[&str] = &["planned", "active", "resolved", "abandoned"];
const BRIEF_STATUSES: &[&str] = &["draft", "active", "locked"];

const MAX_TITLE_CHARS: usize = 200;
const MAX_SHORT_TEXT_CHARS: usize = 2_000;
const MAX_LONG_TEXT_CHARS: usize = 20_000;
const MAX_SYNOPSIS_CHARS: usize = 100_000;
const MAX_GENRE: usize = 20;
const MAX_CONSTRAINTS: usize = 50;
const MAX_SORT_ORDER: i64 = 1_000_000;
const MAX_SIBLINGS: i64 = 500;
const MAX_NODE_PLOTLINES: usize = 50;

// ── 数据结构 ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryBrief {
    pub project_id: String,
    pub title: String,
    pub genre: Vec<String>,
    pub audience: String,
    pub premise: String,
    pub logline: String,
    pub theme: String,
    pub synopsis: String,
    pub tone: String,
    pub pov_strategy: String,
    pub tense: String,
    pub planned_deadline: Option<String>,
    pub constraints: Vec<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryBriefDraft {
    pub title: String,
    #[serde(default)]
    pub genre: Vec<String>,
    #[serde(default)]
    pub audience: String,
    #[serde(default)]
    pub premise: String,
    #[serde(default)]
    pub logline: String,
    #[serde(default)]
    pub theme: String,
    #[serde(default)]
    pub synopsis: String,
    #[serde(default)]
    pub tone: String,
    #[serde(default)]
    pub pov_strategy: String,
    #[serde(default)]
    pub tense: String,
    #[serde(default)]
    pub planned_deadline: Option<String>,
    #[serde(default)]
    pub constraints: Vec<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelOutlineNode {
    pub id: String,
    pub project_id: String,
    pub parent_id: Option<String>,
    pub node_kind: String,
    pub title: String,
    pub summary: String,
    pub status: String,
    pub target_chapter_id: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelOutlineNodeDraft {
    pub parent_id: Option<String>,
    pub node_kind: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    pub status: String,
    pub target_chapter_id: Option<String>,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelPlotline {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub kind: String,
    pub core_question: String,
    pub summary: String,
    pub status: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelPlotlineDraft {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub core_question: String,
    #[serde(default)]
    pub summary: String,
    pub status: String,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelNodePlotlineLink {
    pub id: String,
    pub project_id: String,
    pub node_id: String,
    pub plotline_id: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryPlanningSnapshot {
    pub brief: Option<NovelStoryBrief>,
    pub nodes: Vec<NovelOutlineNode>,
    pub plotlines: Vec<NovelPlotline>,
    pub node_plotlines: Vec<NovelNodePlotlineLink>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelOk {
    pub ok: bool,
}

// ── 门禁与校验 ──────────────────────────────────────────────────────

/// 小说专业命令统一门禁：读取允许归档项目，所有写入要求 `status=active`。
fn ensure_novel_project(conn: &Connection, project_id: &str, require_active: bool) -> AppResult<()> {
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
            "项目已归档，故事规划只读；恢复为进行中后才能修改".to_string(),
        ));
    }
    Ok(())
}

fn validate_text(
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

fn validate_enum(value: &str, field: &str, whitelist: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if !whitelist.contains(&value) {
        return Err(AppError::Validation(format!("{field}取值非法")));
    }
    Ok(value.to_string())
}

fn validate_sort_order(value: i64) -> AppResult<i64> {
    if !(0..=MAX_SORT_ORDER).contains(&value) {
        return Err(AppError::Validation(
            "排序号需为 0..1000000 的整数".to_string(),
        ));
    }
    Ok(value)
}

fn normalize_list(
    values: Vec<String>,
    field: &str,
    max_items: usize,
    max_item_chars: usize,
) -> AppResult<Vec<String>> {
    let mut seen: Vec<String> = Vec::new();
    for raw in values {
        let value = raw.trim().to_string();
        if value.is_empty() {
            continue;
        }
        if value.chars().count() > max_item_chars {
            return Err(AppError::Validation(format!(
                "{field}单项超过 {max_item_chars} 字符"
            )));
        }
        if value.chars().any(|c| c.is_control()) {
            return Err(AppError::Validation(format!("{field}含非法控制字符")));
        }
        if !seen.contains(&value) {
            seen.push(value);
        }
    }
    if seen.len() > max_items {
        return Err(AppError::Validation(format!(
            "{field}最多 {max_items} 项"
        )));
    }
    Ok(seen)
}

fn parse_list(stored: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(stored).unwrap_or_default()
}

fn validate_deadline(value: Option<String>) -> AppResult<Option<String>> {
    let Some(raw) = value else { return Ok(None) };
    let value = raw.trim().to_string();
    if value.is_empty() {
        return Ok(None);
    }
    if NaiveDate::parse_from_str(&value, "%Y-%m-%d").is_err() {
        return Err(AppError::Validation(
            "计划完成日期需为 YYYY-MM-DD".to_string(),
        ));
    }
    Ok(Some(value))
}

fn ensure_node_in_project(conn: &Connection, project_id: &str, node_id: &str) -> AppResult<()> {
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM novel_outline_nodes WHERE id = ?1",
            params![node_id],
            |row| row.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation("大纲节点不属于当前项目".to_string())),
        None => Err(AppError::NotFound("大纲节点不存在或已被删除".to_string())),
    }
}

fn ensure_plotline_in_project(
    conn: &Connection,
    project_id: &str,
    plotline_id: &str,
) -> AppResult<()> {
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM novel_plotlines WHERE id = ?1",
            params![plotline_id],
            |row| row.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation("剧情线不属于当前项目".to_string())),
        None => Err(AppError::NotFound("剧情线不存在或已被删除".to_string())),
    }
}

fn ensure_target_chapter(
    conn: &Connection,
    project_id: &str,
    chapter_id: Option<&str>,
) -> AppResult<()> {
    let Some(chapter_id) = chapter_id else {
        return Ok(());
    };
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM novel_chapters WHERE id = ?1",
            params![chapter_id],
            |row| row.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation("目标章节不属于当前项目".to_string())),
        None => Err(AppError::NotFound("目标章节不存在或已被删除".to_string())),
    }
}

/// 父节点必须同项目，且不能把节点移到自己的后代下；已有环也拒绝继续写入。
fn ensure_parent(
    conn: &Connection,
    project_id: &str,
    node_id: Option<&str>,
    parent_id: Option<&str>,
) -> AppResult<()> {
    let Some(parent_id) = parent_id else {
        return Ok(());
    };
    if node_id == Some(parent_id) {
        return Err(AppError::Validation("节点不能以自身为父级".to_string()));
    }
    ensure_node_in_project(conn, project_id, parent_id)?;

    let mut seen = HashSet::new();
    let mut cursor = Some(parent_id.to_string());
    while let Some(current) = cursor {
        if node_id == Some(current.as_str()) {
            return Err(AppError::Validation(
                "节点不能移动到自己的子节点下".to_string(),
            ));
        }
        if !seen.insert(current.clone()) {
            return Err(AppError::Validation(
                "大纲父链已存在循环，请先修复数据".to_string(),
            ));
        }
        cursor = conn
            .query_row(
                "SELECT parent_id FROM novel_outline_nodes WHERE id = ?1 AND project_id = ?2",
                params![current, project_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
    }
    Ok(())
}

// ── 行映射与读取 ────────────────────────────────────────────────────

const BRIEF_SELECT: &str = "
    SELECT project_id, title, genre, audience, premise, logline, theme, synopsis,
           tone, pov_strategy, tense, planned_deadline, constraints, status,
           created_at, updated_at
    FROM novel_story_briefs";

fn row_to_brief(row: &rusqlite::Row) -> rusqlite::Result<NovelStoryBrief> {
    let genre: String = row.get("genre")?;
    let constraints: String = row.get("constraints")?;
    Ok(NovelStoryBrief {
        project_id: row.get("project_id")?,
        title: row.get("title")?,
        genre: parse_list(&genre),
        audience: row.get("audience")?,
        premise: row.get("premise")?,
        logline: row.get("logline")?,
        theme: row.get("theme")?,
        synopsis: row.get("synopsis")?,
        tone: row.get("tone")?,
        pov_strategy: row.get("pov_strategy")?,
        tense: row.get("tense")?,
        planned_deadline: row.get("planned_deadline")?,
        constraints: parse_list(&constraints),
        status: row.get("status")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

const NODE_SELECT: &str = "
    SELECT id, project_id, parent_id, node_kind, title, summary, status,
           target_chapter_id, sort_order, created_at, updated_at
    FROM novel_outline_nodes";

fn row_to_node(row: &rusqlite::Row) -> rusqlite::Result<NovelOutlineNode> {
    Ok(NovelOutlineNode {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        parent_id: row.get("parent_id")?,
        node_kind: row.get("node_kind")?,
        title: row.get("title")?,
        summary: row.get("summary")?,
        status: row.get("status")?,
        target_chapter_id: row.get("target_chapter_id")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

const PLOTLINE_SELECT: &str = "
    SELECT id, project_id, name, kind, core_question, summary, status,
           sort_order, created_at, updated_at
    FROM novel_plotlines";

fn row_to_plotline(row: &rusqlite::Row) -> rusqlite::Result<NovelPlotline> {
    Ok(NovelPlotline {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        name: row.get("name")?,
        kind: row.get("kind")?,
        core_question: row.get("core_question")?,
        summary: row.get("summary")?,
        status: row.get("status")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn query_nodes(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelOutlineNode>> {
    let mut stmt = conn.prepare(&format!(
        "{NODE_SELECT} WHERE project_id = ?1 ORDER BY sort_order, created_at, id"
    ))?;
    let rows = stmt.query_map(params![project_id], row_to_node)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn query_plotlines(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelPlotline>> {
    let mut stmt = conn.prepare(&format!(
        "{PLOTLINE_SELECT} WHERE project_id = ?1 ORDER BY sort_order, created_at, id"
    ))?;
    let rows = stmt.query_map(params![project_id], row_to_plotline)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn query_links(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelNodePlotlineLink>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, node_id, plotline_id, created_at
         FROM novel_outline_node_plotlines
         WHERE project_id = ?1
         ORDER BY node_id, plotline_id",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(NovelNodePlotlineLink {
            id: row.get("id")?,
            project_id: row.get("project_id")?,
            node_id: row.get("node_id")?,
            plotline_id: row.get("plotline_id")?,
            created_at: row.get("created_at")?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn read_brief(conn: &Connection, project_id: &str) -> AppResult<Option<NovelStoryBrief>> {
    conn.query_row(
        &format!("{BRIEF_SELECT} WHERE project_id = ?1"),
        params![project_id],
        row_to_brief,
    )
    .optional()
    .map_err(AppError::from)
}

fn read_node(conn: &Connection, project_id: &str, node_id: &str) -> AppResult<NovelOutlineNode> {
    conn.query_row(
        &format!("{NODE_SELECT} WHERE id = ?1 AND project_id = ?2"),
        params![node_id, project_id],
        row_to_node,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("大纲节点不存在或已被删除".to_string()))
}

fn read_plotline(
    conn: &Connection,
    project_id: &str,
    plotline_id: &str,
) -> AppResult<NovelPlotline> {
    conn.query_row(
        &format!("{PLOTLINE_SELECT} WHERE id = ?1 AND project_id = ?2"),
        params![plotline_id, project_id],
        row_to_plotline,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("剧情线不存在或已被删除".to_string()))
}

// ── 排序 ────────────────────────────────────────────────────────────

fn sibling_ids(
    conn: &Connection,
    project_id: &str,
    parent_id: Option<&str>,
    exclude_id: Option<&str>,
) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM novel_outline_nodes
         WHERE project_id = ?1 AND parent_id IS ?2 AND (?3 IS NULL OR id <> ?3)
         ORDER BY sort_order, created_at, id",
    )?;
    let rows = stmt.query_map(
        params![project_id, parent_id, exclude_id],
        |row| row.get::<_, String>(0),
    )?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn sibling_count(conn: &Connection, project_id: &str, parent_id: Option<&str>) -> AppResult<i64> {
    let count = conn.query_row(
        "SELECT COUNT(*) FROM novel_outline_nodes
         WHERE project_id = ?1 AND parent_id IS ?2",
        params![project_id, parent_id],
        |row| row.get(0),
    )?;
    Ok(count)
}

/// 把已存在的节点放进父级下的指定位置，并把该组重排为连续 0..n。
fn place_node_at(
    conn: &Connection,
    project_id: &str,
    node_id: &str,
    parent_id: Option<&str>,
    sort_order: i64,
) -> AppResult<()> {
    let mut siblings = sibling_ids(conn, project_id, parent_id, Some(node_id))?;
    if siblings.len() as i64 >= MAX_SIBLINGS {
        return Err(AppError::Validation(format!(
            "同一分组最多 {MAX_SIBLINGS} 个节点"
        )));
    }
    let index = sort_order
        .clamp(0, MAX_SORT_ORDER)
        .min(siblings.len() as i64) as usize;
    siblings.insert(index, node_id.to_string());
    for (position, id) in siblings.iter().enumerate() {
        conn.execute(
            "UPDATE novel_outline_nodes SET sort_order = ?2 WHERE id = ?1 AND project_id = ?3",
            params![id, position as i64, project_id],
        )?;
    }
    Ok(())
}

fn renumber_siblings(
    conn: &Connection,
    project_id: &str,
    parent_id: Option<&str>,
) -> AppResult<()> {
    let siblings = sibling_ids(conn, project_id, parent_id, None)?;
    for (position, id) in siblings.iter().enumerate() {
        conn.execute(
            "UPDATE novel_outline_nodes SET sort_order = ?2 WHERE id = ?1 AND project_id = ?3",
            params![id, position as i64, project_id],
        )?;
    }
    Ok(())
}

fn next_plotline_order(conn: &Connection, project_id: &str) -> AppResult<i64> {
    let max: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) FROM novel_plotlines WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    Ok(max.saturating_add(1).min(MAX_SORT_ORDER))
}

// ── Story Brief ─────────────────────────────────────────────────────

pub fn story_brief_save_impl(
    db: &Db,
    project_id: &str,
    draft: NovelStoryBriefDraft,
) -> AppResult<NovelStoryBrief> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    let title = validate_text(&draft.title, "作品名", MAX_TITLE_CHARS, false)?;
    let audience = validate_text(&draft.audience, "目标读者", MAX_TITLE_CHARS, true)?;
    let premise = validate_text(&draft.premise, "一句话创意", MAX_SHORT_TEXT_CHARS, true)?;
    let logline = validate_text(&draft.logline, "Logline", MAX_SHORT_TEXT_CHARS, true)?;
    let theme = validate_text(&draft.theme, "主题", MAX_SHORT_TEXT_CHARS, true)?;
    let synopsis = validate_text(&draft.synopsis, "故事梗概", MAX_SYNOPSIS_CHARS, true)?;
    let tone = validate_text(&draft.tone, "基调", MAX_TITLE_CHARS, true)?;
    let pov = validate_text(&draft.pov_strategy, "视角策略", MAX_TITLE_CHARS, true)?;
    let tense = validate_text(&draft.tense, "叙事时态", MAX_TITLE_CHARS, true)?;
    let deadline = validate_deadline(draft.planned_deadline)?;
    let status = validate_enum(&draft.status, "企划状态", BRIEF_STATUSES)?;
    let genre = normalize_list(draft.genre, "题材", MAX_GENRE, 50)?;
    let constraints = normalize_list(draft.constraints, "创作约束", MAX_CONSTRAINTS, 200)?;
    let genre_json = serde_json::to_string(&genre)?;
    let constraints_json = serde_json::to_string(&constraints)?;

    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        let now = now_iso();
        conn.execute(
            "INSERT INTO novel_story_briefs
             (project_id, title, genre, audience, premise, logline, theme, synopsis,
              tone, pov_strategy, tense, planned_deadline, constraints, status,
              created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)
             ON CONFLICT(project_id) DO UPDATE SET
               title = excluded.title,
               genre = excluded.genre,
               audience = excluded.audience,
               premise = excluded.premise,
               logline = excluded.logline,
               theme = excluded.theme,
               synopsis = excluded.synopsis,
               tone = excluded.tone,
               pov_strategy = excluded.pov_strategy,
               tense = excluded.tense,
               planned_deadline = excluded.planned_deadline,
               constraints = excluded.constraints,
               status = excluded.status,
               updated_at = excluded.updated_at",
            params![
                project_id,
                title,
                genre_json,
                audience,
                premise,
                logline,
                theme,
                synopsis,
                tone,
                pov,
                tense,
                deadline,
                constraints_json,
                status,
                now
            ],
        )?;
        read_brief(conn, &project_id)?
            .ok_or_else(|| AppError::Agent("企划保存后读取失败".to_string()))
    })
}

pub fn story_planning_snapshot_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelStoryPlanningSnapshot> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        Ok(NovelStoryPlanningSnapshot {
            brief: read_brief(conn, project_id)?,
            nodes: query_nodes(conn, project_id)?,
            plotlines: query_plotlines(conn, project_id)?,
            node_plotlines: query_links(conn, project_id)?,
        })
    })
}

// ── Outline 节点 ────────────────────────────────────────────────────

pub fn outline_node_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelOutlineNodeDraft,
) -> AppResult<NovelOutlineNode> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    let title = validate_text(&draft.title, "节点标题", MAX_TITLE_CHARS, false)?;
    let summary = validate_text(&draft.summary, "节点摘要", MAX_LONG_TEXT_CHARS, true)?;
    let kind = validate_enum(&draft.node_kind, "节点类型", OUTLINE_NODE_KINDS)?;
    let status = validate_enum(&draft.status, "节点状态", OUTLINE_NODE_STATUSES)?;
    let sort_order = validate_sort_order(draft.sort_order)?;
    let id = id.map(|value| value.trim().to_string()).filter(|value| !value.is_empty());

    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_parent(conn, &project_id, id.as_deref(), draft.parent_id.as_deref())?;
        ensure_target_chapter(conn, &project_id, draft.target_chapter_id.as_deref())?;
        let now = now_iso();

        let saved_id = match id {
            None => {
                let parent = draft.parent_id.as_deref();
                if sibling_count(conn, &project_id, parent)? >= MAX_SIBLINGS {
                    return Err(AppError::Validation(format!(
                        "同一分组最多 {MAX_SIBLINGS} 个节点"
                    )));
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_outline_nodes
                     (id, project_id, parent_id, node_kind, title, summary, status,
                      target_chapter_id, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                    params![
                        new_id,
                        project_id,
                        draft.parent_id,
                        kind,
                        title,
                        summary,
                        status,
                        draft.target_chapter_id,
                        sort_order,
                        now
                    ],
                )?;
                place_node_at(
                    conn,
                    &project_id,
                    &new_id,
                    draft.parent_id.as_deref(),
                    sort_order,
                )?;
                new_id
            }
            Some(node_id) => {
                let current = read_node(conn, &project_id, &node_id)?;
                conn.execute(
                    "UPDATE novel_outline_nodes
                     SET node_kind = ?2, title = ?3, summary = ?4, status = ?5,
                         target_chapter_id = ?6, updated_at = ?7
                     WHERE id = ?1 AND project_id = ?8",
                    params![
                        node_id,
                        kind,
                        title,
                        summary,
                        status,
                        draft.target_chapter_id,
                        now,
                        project_id
                    ],
                )?;
                if current.parent_id != draft.parent_id || current.sort_order != sort_order {
                    let old_parent = current.parent_id.clone();
                    conn.execute(
                        "UPDATE novel_outline_nodes
                         SET parent_id = ?2, updated_at = ?3
                         WHERE id = ?1 AND project_id = ?4",
                        params![node_id, draft.parent_id, now, project_id],
                    )?;
                    if old_parent != draft.parent_id {
                        renumber_siblings(conn, &project_id, old_parent.as_deref())?;
                    }
                    place_node_at(
                        conn,
                        &project_id,
                        &node_id,
                        draft.parent_id.as_deref(),
                        sort_order,
                    )?;
                }
                node_id
            }
        };
        read_node(conn, &project_id, &saved_id)
    })
}

pub fn outline_node_move_impl(
    db: &Db,
    project_id: &str,
    node_id: &str,
    parent_id: Option<String>,
    sort_order: i64,
) -> AppResult<Vec<NovelOutlineNode>> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    let node_id = node_id.trim().to_string();
    let sort_order = validate_sort_order(sort_order)?;

    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_node_in_project(conn, &project_id, &node_id)?;
        ensure_parent(conn, &project_id, Some(&node_id), parent_id.as_deref())?;
        let old_parent: Option<String> = conn.query_row(
            "SELECT parent_id FROM novel_outline_nodes WHERE id = ?1 AND project_id = ?2",
            params![node_id, project_id],
            |row| row.get(0),
        )?;
        let now = now_iso();
        conn.execute(
            "UPDATE novel_outline_nodes SET parent_id = ?2, updated_at = ?3
             WHERE id = ?1 AND project_id = ?4",
            params![node_id, parent_id, now, project_id],
        )?;
        if old_parent != parent_id {
            renumber_siblings(conn, &project_id, old_parent.as_deref())?;
        }
        place_node_at(conn, &project_id, &node_id, parent_id.as_deref(), sort_order)?;
        query_nodes(conn, &project_id)
    })
}

pub fn outline_reorder_impl(
    db: &Db,
    project_id: &str,
    parent_id: Option<String>,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<NovelOutlineNode>> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }

    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        let current = sibling_ids(conn, &project_id, parent_id.as_deref(), None)?;
        if current.len() as i64 > MAX_SIBLINGS {
            return Err(AppError::Validation(format!(
                "同一分组最多 {MAX_SIBLINGS} 个节点"
            )));
        }
        if ordered_ids.len() != current.len() {
            return Err(AppError::Validation(
                "重排必须提交完整的分组".to_string(),
            ));
        }
        let current_set: HashSet<&String> = current.iter().collect();
        let ordered_set: HashSet<&String> = ordered_ids.iter().collect();
        if ordered_set.len() != ordered_ids.len()
            || ordered_set != current_set
        {
            return Err(AppError::Validation(
                "重排 ID 集合与当前分组不一致".to_string(),
            ));
        }
        for (position, id) in ordered_ids.iter().enumerate() {
            conn.execute(
                "UPDATE novel_outline_nodes SET sort_order = ?2 WHERE id = ?1 AND project_id = ?3",
                params![id, position as i64, project_id],
            )?;
        }
        query_nodes(conn, &project_id)
    })
}

pub fn outline_node_delete_impl(
    db: &Db,
    project_id: &str,
    node_id: &str,
    cascade_children: bool,
) -> AppResult<()> {
    let project_id = project_id.trim().to_string();
    let node_id = node_id.trim().to_string();
    if project_id.is_empty() || node_id.is_empty() {
        return Err(AppError::Validation("项目与节点 ID 不能为空".to_string()));
    }
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_node_in_project(conn, &project_id, &node_id)?;
        let children: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_outline_nodes
             WHERE project_id = ?1 AND parent_id = ?2",
            params![project_id, node_id],
            |row| row.get(0),
        )?;
        if children > 0 && !cascade_children {
            return Err(AppError::Validation(format!(
                "该节点有 {children} 个子节点，请确认级联删除后再试"
            )));
        }
        conn.execute(
            "DELETE FROM novel_outline_nodes WHERE id = ?1 AND project_id = ?2",
            params![node_id, project_id],
        )?;
        Ok(())
    })
}

// ── 剧情线 ──────────────────────────────────────────────────────────

pub fn plotline_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelPlotlineDraft,
) -> AppResult<NovelPlotline> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    let name = validate_text(&draft.name, "剧情线名称", MAX_TITLE_CHARS, false)?;
    let core_question =
        validate_text(&draft.core_question, "核心问题", MAX_SHORT_TEXT_CHARS, true)?;
    let summary = validate_text(&draft.summary, "剧情线摘要", MAX_LONG_TEXT_CHARS, true)?;
    let kind = validate_enum(&draft.kind, "剧情线类型", PLOTLINE_KINDS)?;
    let status = validate_enum(&draft.status, "剧情线状态", PLOTLINE_STATUSES)?;
    let sort_order = validate_sort_order(draft.sort_order)?;
    let id = id.map(|value| value.trim().to_string()).filter(|value| !value.is_empty());

    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        let now = now_iso();
        let saved_id = match id {
            None => {
                let new_id = uuid::Uuid::new_v4().to_string();
                let order = if sort_order == 0 {
                    next_plotline_order(conn, &project_id)?
                } else {
                    sort_order
                };
                conn.execute(
                    "INSERT INTO novel_plotlines
                     (id, project_id, name, kind, core_question, summary, status,
                      sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
                    params![
                        new_id,
                        project_id,
                        name,
                        kind,
                        core_question,
                        summary,
                        status,
                        order,
                        now
                    ],
                )?;
                new_id
            }
            Some(plotline_id) => {
                let current = read_plotline(conn, &project_id, &plotline_id)?;
                let order = if sort_order == 0 {
                    current.sort_order
                } else {
                    sort_order
                };
                conn.execute(
                    "UPDATE novel_plotlines
                     SET name = ?2, kind = ?3, core_question = ?4, summary = ?5,
                         status = ?6, sort_order = ?7, updated_at = ?8
                     WHERE id = ?1 AND project_id = ?9",
                    params![
                        plotline_id,
                        name,
                        kind,
                        core_question,
                        summary,
                        status,
                        order,
                        now,
                        project_id
                    ],
                )?;
                plotline_id
            }
        };
        read_plotline(conn, &project_id, &saved_id)
    })
}

pub fn plotline_delete_impl(db: &Db, project_id: &str, plotline_id: &str) -> AppResult<()> {
    let project_id = project_id.trim().to_string();
    let plotline_id = plotline_id.trim().to_string();
    if project_id.is_empty() || plotline_id.is_empty() {
        return Err(AppError::Validation("项目与剧情线 ID 不能为空".to_string()));
    }
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_plotline_in_project(conn, &project_id, &plotline_id)?;
        conn.execute(
            "DELETE FROM novel_plotlines WHERE id = ?1 AND project_id = ?2",
            params![plotline_id, project_id],
        )?;
        Ok(())
    })
}

pub fn plotline_reorder_impl(
    db: &Db,
    project_id: &str,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<NovelPlotline>> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        let current: Vec<String> = query_plotlines(conn, &project_id)?
            .into_iter()
            .map(|plotline| plotline.id)
            .collect();
        if ordered_ids.len() != current.len() {
            return Err(AppError::Validation(
                "重排必须提交完整的剧情线列表".to_string(),
            ));
        }
        let current_set: HashSet<&String> = current.iter().collect();
        let ordered_set: HashSet<&String> = ordered_ids.iter().collect();
        if ordered_set.len() != ordered_ids.len() || ordered_set != current_set {
            return Err(AppError::Validation(
                "重排 ID 集合与当前剧情线不一致".to_string(),
            ));
        }
        for (position, id) in ordered_ids.iter().enumerate() {
            conn.execute(
                "UPDATE novel_plotlines SET sort_order = ?2 WHERE id = ?1 AND project_id = ?3",
                params![id, position as i64, project_id],
            )?;
        }
        query_plotlines(conn, &project_id)
    })
}

pub fn node_plotlines_set_impl(
    db: &Db,
    project_id: &str,
    node_id: &str,
    plotline_ids: Vec<String>,
) -> AppResult<Vec<NovelNodePlotlineLink>> {
    let project_id = project_id.trim().to_string();
    let node_id = node_id.trim().to_string();
    if project_id.is_empty() || node_id.is_empty() {
        return Err(AppError::Validation("项目与节点 ID 不能为空".to_string()));
    }
    if plotline_ids.len() > MAX_NODE_PLOTLINES {
        return Err(AppError::Validation(format!(
            "一个节点最多关联 {MAX_NODE_PLOTLINES} 条剧情线"
        )));
    }
    let unique: Vec<String> = plotline_ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_node_in_project(conn, &project_id, &node_id)?;
        for plotline_id in &unique {
            ensure_plotline_in_project(conn, &project_id, plotline_id)?;
        }
        conn.execute(
            "DELETE FROM novel_outline_node_plotlines
             WHERE project_id = ?1 AND node_id = ?2",
            params![project_id, node_id],
        )?;
        let now = now_iso();
        for plotline_id in &unique {
            conn.execute(
                "INSERT INTO novel_outline_node_plotlines
                 (id, project_id, node_id, plotline_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    node_id,
                    plotline_id,
                    now
                ],
            )?;
        }
        query_links(conn, &project_id)
    })
}

// ── Tauri 薄包装 ────────────────────────────────────────────────────

#[tauri::command]
pub fn novel_story_planning_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelStoryPlanningSnapshot> {
    story_planning_snapshot_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_story_brief_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    draft: NovelStoryBriefDraft,
) -> AppResult<NovelStoryBrief> {
    story_brief_save_impl(&db, &project_id, draft)
}

#[tauri::command]
pub fn novel_outline_node_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelOutlineNodeDraft,
) -> AppResult<NovelOutlineNode> {
    outline_node_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_outline_node_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    cascade_children: bool,
) -> AppResult<NovelOk> {
    outline_node_delete_impl(&db, &project_id, &id, cascade_children)?;
    Ok(NovelOk { ok: true })
}

#[tauri::command]
pub fn novel_outline_node_move(
    db: State<'_, Arc<Db>>,
    project_id: String,
    node_id: String,
    parent_id: Option<String>,
    sort_order: i64,
) -> AppResult<Vec<NovelOutlineNode>> {
    outline_node_move_impl(&db, &project_id, &node_id, parent_id, sort_order)
}

#[tauri::command]
pub fn novel_outline_reorder(
    db: State<'_, Arc<Db>>,
    project_id: String,
    parent_id: Option<String>,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<NovelOutlineNode>> {
    outline_reorder_impl(&db, &project_id, parent_id, ordered_ids)
}

#[tauri::command]
pub fn novel_plotline_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelPlotlineDraft,
) -> AppResult<NovelPlotline> {
    plotline_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_plotline_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelOk> {
    plotline_delete_impl(&db, &project_id, &id)?;
    Ok(NovelOk { ok: true })
}

#[tauri::command]
pub fn novel_plotline_reorder(
    db: State<'_, Arc<Db>>,
    project_id: String,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<NovelPlotline>> {
    plotline_reorder_impl(&db, &project_id, ordered_ids)
}

#[tauri::command]
pub fn novel_outline_node_plotlines_set(
    db: State<'_, Arc<Db>>,
    project_id: String,
    node_id: String,
    plotline_ids: Vec<String>,
) -> AppResult<Vec<NovelNodePlotlineLink>> {
    node_plotlines_set_impl(&db, &project_id, &node_id, plotline_ids)
}

// ── 自测 ────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::project_workspace::{
        novel_chapter_delete_impl, novel_chapter_save_impl, novel_volume_save_impl,
        workspace_project_save_impl, workspace_project_set_status_impl, WorkspaceProject,
    };

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn novel_project(db: &Db, name: &str) -> WorkspaceProject {
        workspace_project_save_impl(
            db,
            None,
            name.to_string(),
            "novel".to_string(),
            None,
            None,
            None,
        )
        .expect("创建小说项目")
    }

    fn other_project(db: &Db, name: &str, kind: &str) -> WorkspaceProject {
        workspace_project_save_impl(
            db,
            None,
            name.to_string(),
            kind.to_string(),
            None,
            None,
            None,
        )
        .expect("创建其他项目")
    }

    fn make_chapter(db: &Db, project_id: &str, title: &str) -> String {
        let volume = novel_volume_save_impl(
            db,
            None,
            project_id.to_string(),
            "第一卷".to_string(),
            Some(0),
        )
        .unwrap();
        novel_chapter_save_impl(
            db,
            None,
            project_id.to_string(),
            Some(volume.id),
            title.to_string(),
            Some(0),
        )
        .unwrap()
        .id
    }

    fn brief_draft() -> NovelStoryBriefDraft {
        NovelStoryBriefDraft {
            title: "长夜之后".to_string(),
            genre: vec!["奇幻".to_string(), "成长".to_string()],
            audience: "青少年".to_string(),
            premise: "一个失忆少年寻找自己的名字".to_string(),
            logline: "少年必须在王国崩塌前找回记忆".to_string(),
            theme: "记忆与身份".to_string(),
            synopsis: "梗概".to_string(),
            tone: "克制".to_string(),
            pov_strategy: "第三人称限知".to_string(),
            tense: "过去时".to_string(),
            planned_deadline: Some("2027-06-30".to_string()),
            constraints: vec!["不写穿越".to_string()],
            status: "draft".to_string(),
        }
    }

    fn node_draft(
        title: &str,
        parent_id: Option<String>,
        sort_order: i64,
    ) -> NovelOutlineNodeDraft {
        NovelOutlineNodeDraft {
            parent_id,
            node_kind: "beat".to_string(),
            title: title.to_string(),
            summary: String::new(),
            status: "planned".to_string(),
            target_chapter_id: None,
            sort_order,
        }
    }

    fn plotline_draft(name: &str, sort_order: i64) -> NovelPlotlineDraft {
        NovelPlotlineDraft {
            name: name.to_string(),
            kind: "main".to_string(),
            core_question: "他能找回名字吗？".to_string(),
            summary: String::new(),
            status: "planned".to_string(),
            sort_order,
        }
    }

    #[test]
    fn migration_v102_creates_tables_and_snapshot_is_empty() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let snapshot = story_planning_snapshot_impl(&db, &project.id).unwrap();
        assert!(snapshot.brief.is_none());
        assert!(snapshot.nodes.is_empty());
        assert!(snapshot.plotlines.is_empty());
        assert!(snapshot.node_plotlines.is_empty());

        let tables: Vec<String> = db
            .with_read(|conn| {
                let mut stmt = conn
                    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")?;
                let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .unwrap();
        for table in [
            "novel_story_briefs",
            "novel_outline_nodes",
            "novel_plotlines",
            "novel_outline_node_plotlines",
        ] {
            assert!(tables.iter().any(|name| name == table), "缺少表 {table}");
        }
    }

    #[test]
    fn brief_saves_partial_and_stays_in_project() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");
        let saved = story_brief_save_impl(&db, &a.id, brief_draft()).unwrap();
        assert_eq!(saved.title, "长夜之后");
        assert_eq!(saved.genre, vec!["奇幻", "成长"]);
        assert_eq!(saved.status, "draft");

        let mut partial = brief_draft();
        partial.title = "只有标题".to_string();
        partial.genre.clear();
        partial.synopsis.clear();
        partial.planned_deadline = None;
        story_brief_save_impl(&db, &a.id, partial).unwrap();
        let snapshot = story_planning_snapshot_impl(&db, &a.id).unwrap();
        let brief = snapshot.brief.expect("小说 A 的企划");
        assert_eq!(brief.title, "只有标题");
        assert!(brief.genre.is_empty());
        assert!(brief.planned_deadline.is_none());

        let other = story_planning_snapshot_impl(&db, &b.id).unwrap();
        assert!(other.brief.is_none());
    }

    #[test]
    fn brief_rejects_bad_date_and_archived_writes() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let mut draft = brief_draft();
        draft.planned_deadline = Some("2027-02-30".to_string());
        assert!(story_brief_save_impl(&db, &project.id, draft).is_err());

        story_brief_save_impl(&db, &project.id, brief_draft()).unwrap();
        workspace_project_set_status_impl(&db, &project.id, "archived".to_string()).unwrap();
        assert!(story_brief_save_impl(&db, &project.id, brief_draft()).is_err());
        let snapshot = story_planning_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.brief.unwrap().title, "长夜之后");
    }

    #[test]
    fn outline_builds_tree_and_rejects_cycle() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let root = outline_node_save_impl(
            &db,
            &project.id,
            None,
            node_draft("第一幕", None, 0),
        )
        .unwrap();
        let child = outline_node_save_impl(
            &db,
            &project.id,
            None,
            node_draft("开端", Some(root.id.clone()), 0),
        )
        .unwrap();
        let grandchild = outline_node_save_impl(
            &db,
            &project.id,
            None,
            node_draft("第一个转折", Some(child.id.clone()), 0),
        )
        .unwrap();
        assert_eq!(child.parent_id.as_deref(), Some(root.id.as_str()));
        assert_eq!(grandchild.parent_id.as_deref(), Some(child.id.as_str()));

        let err = outline_node_move_impl(
            &db,
            &project.id,
            &root.id,
            Some(grandchild.id.clone()),
            0,
        )
        .unwrap_err();
        assert!(err.to_string().contains("子节点"));
        let err = outline_node_move_impl(
            &db,
            &project.id,
            &child.id,
            Some(child.id.clone()),
            0,
        )
        .unwrap_err();
        assert!(err.to_string().contains("自身"));
    }

    #[test]
    fn outline_rejects_cross_project_parent_and_chapter() {
        let db = memdb();
        let a = novel_project(&db, "小说 A");
        let b = novel_project(&db, "小说 B");
        let chapter_b = make_chapter(&db, &b.id, "B 第一章");
        let root_b = outline_node_save_impl(
            &db,
            &b.id,
            None,
            node_draft("B 根节点", None, 0),
        )
        .unwrap();

        let mut draft = node_draft("A 节点", Some(root_b.id.clone()), 0);
        draft.target_chapter_id = Some(chapter_b.clone());
        let err = outline_node_save_impl(&db, &a.id, None, draft).unwrap_err();
        assert!(err.to_string().contains("不属于当前项目") || err.to_string().contains("父"));
        assert!(story_planning_snapshot_impl(&db, &a.id).unwrap().nodes.is_empty());

        let mut draft = node_draft("A 节点", None, 0);
        draft.target_chapter_id = Some(chapter_b);
        assert!(outline_node_save_impl(&db, &a.id, None, draft).is_err());
    }

    #[test]
    fn outline_delete_requires_confirm_and_cascades() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let root = outline_node_save_impl(
            &db,
            &project.id,
            None,
            node_draft("第一幕", None, 0),
        )
        .unwrap();
        outline_node_save_impl(
            &db,
            &project.id,
            None,
            node_draft("开端", Some(root.id.clone()), 0),
        )
        .unwrap();

        assert!(outline_node_delete_impl(&db, &project.id, &root.id, false).is_err());
        outline_node_delete_impl(&db, &project.id, &root.id, true).unwrap();
        assert!(story_planning_snapshot_impl(&db, &project.id)
            .unwrap()
            .nodes
            .is_empty());
    }

    #[test]
    fn outline_reorder_requires_exact_siblings() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let a = outline_node_save_impl(&db, &project.id, None, node_draft("A", None, 0)).unwrap();
        let b = outline_node_save_impl(&db, &project.id, None, node_draft("B", None, 1)).unwrap();
        let c = outline_node_save_impl(&db, &project.id, None, node_draft("C", None, 2)).unwrap();

        let nodes =
            outline_reorder_impl(&db, &project.id, None, vec![c.id.clone(), a.id.clone(), b.id.clone()])
                .unwrap();
        let order: Vec<&str> = nodes.iter().map(|node| node.title.as_str()).collect();
        assert_eq!(order, vec!["C", "A", "B"]);

        assert!(outline_reorder_impl(
            &db,
            &project.id,
            None,
            vec![a.id.clone(), b.id.clone()]
        )
        .is_err());
    }

    #[test]
    fn plotlines_link_nodes_and_delete_only_links() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let node = outline_node_save_impl(&db, &project.id, None, node_draft("节点", None, 0)).unwrap();
        let main = plotline_save_impl(&db, &project.id, None, plotline_draft("主线", 0)).unwrap();
        let sub = plotline_save_impl(&db, &project.id, None, plotline_draft("支线", 1)).unwrap();

        let links = node_plotlines_set_impl(
            &db,
            &project.id,
            &node.id,
            vec![main.id.clone(), sub.id.clone()],
        )
        .unwrap();
        assert_eq!(links.len(), 2);

        plotline_delete_impl(&db, &project.id, &main.id).unwrap();
        let snapshot = story_planning_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.plotlines.len(), 1);
        assert_eq!(snapshot.node_plotlines.len(), 1);
        assert_eq!(snapshot.nodes.len(), 1);
    }

    #[test]
    fn deleting_chapter_keeps_node_and_clears_target() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let chapter = make_chapter(&db, &project.id, "第一章");
        let mut draft = node_draft("章节计划", None, 0);
        draft.target_chapter_id = Some(chapter.clone());
        draft.node_kind = "chapter_ref".to_string();
        let node = outline_node_save_impl(&db, &project.id, None, draft).unwrap();
        assert_eq!(node.target_chapter_id.as_deref(), Some(chapter.as_str()));

        novel_chapter_delete_impl(&db, &chapter).unwrap();
        let snapshot = story_planning_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.nodes.len(), 1);
        assert!(snapshot.nodes[0].target_chapter_id.is_none());
    }

    #[test]
    fn write_commands_reject_other_project_kind() {
        let db = memdb();
        let game = other_project(&db, "游戏", "game");
        assert!(story_brief_save_impl(&db, &game.id, brief_draft()).is_err());
        assert!(outline_node_save_impl(
            &db,
            &game.id,
            None,
            node_draft("节点", None, 0)
        )
        .is_err());
        assert!(plotline_save_impl(
            &db,
            &game.id,
            None,
            plotline_draft("主线", 0)
        )
        .is_err());
    }
}
