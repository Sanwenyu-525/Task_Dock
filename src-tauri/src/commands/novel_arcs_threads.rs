//! 小说工作空间 v1.1 Phase 3：人物弧光、关系阶段历史与 Story Thread（v106）。
//!
//! ## 边界
//! - **人物档案**（`novel_characters`）仍是身份/背景/全局状态；弧光只记录变化轨迹，
//!   不复制档案，也不能替代章节出场引用。
//! - **关系主表**（`novel_character_relations`）保留方向与当前类型；关系阶段是历史快照，
//!   只追加阶段与有效区间，不把全部历史压进一段描述。
//! - **Story Thread** 区分 foreshadow / clue / mystery / unresolved；设置位置、预期回收、
//!   实际回收分角色存储，状态由作者确认，章节写完不会自动 resolved。
//! - 多态 Thread 关联不建无校验 JSON；每次写入都校验目标属于当前项目。目标被删除后
//!   快照把关联标记为 invalid 并给出提醒，不静默丢证据。
//!
//! ## 兼容
//! v106 只追加表/索引，不改 v58/v59/v95/v102/v103 已发布迁移。新增的快照/命令
//! 不替代人物、关系与章节出场 API；旧项目和正文保存路径不受影响。

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tauri::State;

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

pub const MIGRATION_106: (i64, &'static str) = (
    106,
    r#"
-- 关系阶段需要按 (id, project_id) 锁定关系主表；原表只有 id 主键。
CREATE UNIQUE INDEX IF NOT EXISTS uq_novel_character_relations_id_project
  ON novel_character_relations(id, project_id);

-- 人物弧光：每个角色可有多条成长轨迹；不复制人物档案。
CREATE TABLE novel_character_arcs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL,
  title TEXT NOT NULL,
  premise TEXT NOT NULL DEFAULT '',
  initial_belief TEXT NOT NULL DEFAULT '',
  initial_goal TEXT NOT NULL DEFAULT '',
  inner_flaw TEXT NOT NULL DEFAULT '',
  key_challenge TEXT NOT NULL DEFAULT '',
  final_state TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'in_progress', 'completed', 'reversed', 'abandoned')),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  FOREIGN KEY (character_id, project_id)
    REFERENCES novel_characters(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_character_arcs_character
  ON novel_character_arcs(project_id, character_id, sort_order, created_at);
CREATE INDEX idx_novel_character_arcs_status
  ON novel_character_arcs(project_id, status);

-- 弧光节点：转折/危机/选择等可检索节点；关联章节、场景、事件或大纲 Beat。
-- 关联目标可为空，删除目标只置空并保留节点文字。
CREATE TABLE novel_character_arc_nodes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  arc_id TEXT NOT NULL,
  title TEXT NOT NULL,
  node_kind TEXT NOT NULL DEFAULT 'turn'
    CHECK (node_kind IN ('setup', 'turn', 'crisis', 'choice', 'resolution', 'other')),
  description TEXT NOT NULL DEFAULT '',
  chapter_id TEXT,
  scene_id TEXT,
  timeline_event_id TEXT,
  outline_node_id TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  FOREIGN KEY (arc_id, project_id)
    REFERENCES novel_character_arcs(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id) REFERENCES novel_chapters(id) ON DELETE SET NULL,
  FOREIGN KEY (scene_id) REFERENCES novel_scene_plans(id) ON DELETE SET NULL,
  FOREIGN KEY (timeline_event_id) REFERENCES novel_timeline_events(id) ON DELETE SET NULL,
  FOREIGN KEY (outline_node_id) REFERENCES novel_outline_nodes(id) ON DELETE SET NULL
);
CREATE INDEX idx_novel_character_arc_nodes_arc
  ON novel_character_arc_nodes(project_id, arc_id, sort_order, created_at);
CREATE INDEX idx_novel_character_arc_nodes_chapter
  ON novel_character_arc_nodes(project_id, chapter_id);

-- 关系阶段：方向由关系主表 from/to 决定；阶段记录类型、变化原因、有效文本区间
-- 与关联章节/场景/事件。每个关系最多一个 is_current=1（部分唯一索引）。
CREATE TABLE novel_relation_stages (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  relation_id TEXT NOT NULL,
  label TEXT NOT NULL,
  relation_type TEXT NOT NULL
    CHECK (relation_type IN ('family', 'friend', 'enemy', 'mentor', 'lover', 'colleague', 'other')),
  change_reason TEXT NOT NULL DEFAULT '',
  chapter_id TEXT,
  scene_id TEXT,
  start_event_id TEXT,
  end_event_id TEXT,
  effective_from TEXT NOT NULL DEFAULT '',
  effective_to TEXT NOT NULL DEFAULT '',
  is_current INTEGER NOT NULL DEFAULT 0 CHECK (is_current IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  FOREIGN KEY (relation_id, project_id)
    REFERENCES novel_character_relations(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id) REFERENCES novel_chapters(id) ON DELETE SET NULL,
  FOREIGN KEY (scene_id) REFERENCES novel_scene_plans(id) ON DELETE SET NULL,
  FOREIGN KEY (start_event_id) REFERENCES novel_timeline_events(id) ON DELETE SET NULL,
  FOREIGN KEY (end_event_id) REFERENCES novel_timeline_events(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX uq_novel_relation_stage_current
  ON novel_relation_stages(project_id, relation_id) WHERE is_current = 1;
CREATE INDEX idx_novel_relation_stages_relation
  ON novel_relation_stages(project_id, relation_id, sort_order, created_at);

-- Story Thread：四类对象分开存储，状态由作者确认。
CREATE TABLE novel_story_threads (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  thread_kind TEXT NOT NULL
    CHECK (thread_kind IN ('foreshadow', 'clue', 'mystery', 'unresolved')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'planted', 'active', 'partially_resolved', 'resolved', 'abandoned')),
  importance INTEGER NOT NULL DEFAULT 3 CHECK (importance >= 1 AND importance <= 5),
  expected_payoff TEXT NOT NULL DEFAULT '',
  actual_payoff TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_novel_story_threads_filter
  ON novel_story_threads(project_id, thread_kind, status, updated_at DESC);

-- Thread 关联：设置位置 / 预期回收 / 实际回收 / 相关对象 / 证据 分角色。
-- target_id 是多态弱引用：目标删除后保留行，由快照标记 invalid，不静默丢证据。
CREATE TABLE novel_story_thread_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL
    CHECK (role IN ('setup', 'expected_payoff', 'actual_payoff', 'related', 'evidence')),
  target_type TEXT NOT NULL
    CHECK (target_type IN ('chapter', 'scene', 'character', 'plotline', 'timeline_event')),
  target_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, thread_id, role, target_type, target_id),
  FOREIGN KEY (thread_id, project_id)
    REFERENCES novel_story_threads(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_story_thread_links_thread
  ON novel_story_thread_links(project_id, thread_id, role);
CREATE INDEX idx_novel_story_thread_links_target
  ON novel_story_thread_links(project_id, target_type, target_id);

-- 状态历史：只在保存时状态发生变化才追加；记录原因与当时关联位置。
CREATE TABLE novel_story_thread_status_history (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  chapter_id TEXT,
  scene_id TEXT,
  timeline_event_id TEXT,
  changed_at TEXT NOT NULL,
  FOREIGN KEY (thread_id, project_id)
    REFERENCES novel_story_threads(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id) REFERENCES novel_chapters(id) ON DELETE SET NULL,
  FOREIGN KEY (scene_id) REFERENCES novel_scene_plans(id) ON DELETE SET NULL,
  FOREIGN KEY (timeline_event_id) REFERENCES novel_timeline_events(id) ON DELETE SET NULL
);
CREATE INDEX idx_novel_story_thread_history
  ON novel_story_thread_status_history(project_id, thread_id, changed_at, id);
"#,
);

pub const ARC_STATUSES: &[&str] = &[
    "planned",
    "in_progress",
    "completed",
    "reversed",
    "abandoned",
];
pub const ARC_NODE_KINDS: &[&str] = &["setup", "turn", "crisis", "choice", "resolution", "other"];
pub const RELATION_TYPES: &[&str] = &[
    "family",
    "friend",
    "enemy",
    "mentor",
    "lover",
    "colleague",
    "other",
];
pub const THREAD_KINDS: &[&str] = &["foreshadow", "clue", "mystery", "unresolved"];
pub const THREAD_STATUSES: &[&str] = &[
    "planned",
    "planted",
    "active",
    "partially_resolved",
    "resolved",
    "abandoned",
];
pub const THREAD_LINK_ROLES: &[&str] = &[
    "setup",
    "expected_payoff",
    "actual_payoff",
    "related",
    "evidence",
];
pub const THREAD_TARGET_TYPES: &[&str] = &[
    "chapter",
    "scene",
    "character",
    "plotline",
    "timeline_event",
];

const MAX_TEXT: usize = 4000;
const MAX_TITLE: usize = 160;
const MAX_SHORT: usize = 1000;
const MAX_REASON: usize = 500;
const MAX_ARCS_PER_CHARACTER: i64 = 50;
const MAX_NODES_PER_ARC: i64 = 200;
const MAX_STAGES_PER_RELATION: i64 = 100;
const MAX_THREADS_PER_PROJECT: i64 = 1000;
const MAX_LINKS_PER_THREAD: i64 = 100;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharacterArc {
    pub id: String,
    pub project_id: String,
    pub character_id: String,
    pub character_name: String,
    pub title: String,
    pub premise: String,
    pub initial_belief: String,
    pub initial_goal: String,
    pub inner_flaw: String,
    pub key_challenge: String,
    pub final_state: String,
    pub status: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharacterArcDraft {
    pub character_id: String,
    pub title: String,
    #[serde(default)]
    pub premise: String,
    #[serde(default)]
    pub initial_belief: String,
    #[serde(default)]
    pub initial_goal: String,
    #[serde(default)]
    pub inner_flaw: String,
    #[serde(default)]
    pub key_challenge: String,
    #[serde(default)]
    pub final_state: String,
    #[serde(default = "default_arc_status")]
    pub status: String,
    #[serde(default)]
    pub sort_order: i64,
}

fn default_arc_status() -> String {
    "planned".into()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharacterArcNode {
    pub id: String,
    pub project_id: String,
    pub arc_id: String,
    pub title: String,
    pub node_kind: String,
    pub description: String,
    pub chapter_id: Option<String>,
    pub scene_id: Option<String>,
    pub timeline_event_id: Option<String>,
    pub outline_node_id: Option<String>,
    pub chapter_title: String,
    pub scene_title: String,
    pub timeline_event_title: String,
    pub outline_node_title: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharacterArcNodeDraft {
    pub title: String,
    #[serde(default = "default_node_kind")]
    pub node_kind: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub chapter_id: Option<String>,
    #[serde(default)]
    pub scene_id: Option<String>,
    #[serde(default)]
    pub timeline_event_id: Option<String>,
    #[serde(default)]
    pub outline_node_id: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
}

fn default_node_kind() -> String {
    "turn".into()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRelationStage {
    pub id: String,
    pub project_id: String,
    pub relation_id: String,
    pub from_name: String,
    pub to_name: String,
    pub label: String,
    pub relation_type: String,
    pub change_reason: String,
    pub chapter_id: Option<String>,
    pub scene_id: Option<String>,
    pub start_event_id: Option<String>,
    pub end_event_id: Option<String>,
    pub chapter_title: String,
    pub scene_title: String,
    pub start_event_title: String,
    pub end_event_title: String,
    pub effective_from: String,
    pub effective_to: String,
    pub is_current: bool,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRelationStageDraft {
    pub label: String,
    pub relation_type: String,
    #[serde(default)]
    pub change_reason: String,
    #[serde(default)]
    pub chapter_id: Option<String>,
    #[serde(default)]
    pub scene_id: Option<String>,
    #[serde(default)]
    pub start_event_id: Option<String>,
    #[serde(default)]
    pub end_event_id: Option<String>,
    #[serde(default)]
    pub effective_from: String,
    #[serde(default)]
    pub effective_to: String,
    #[serde(default)]
    pub is_current: bool,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelCharacterArcSnapshot {
    pub arcs: Vec<NovelCharacterArc>,
    pub nodes: Vec<NovelCharacterArcNode>,
    pub relation_stages: Vec<NovelRelationStage>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThread {
    pub id: String,
    pub project_id: String,
    pub thread_kind: String,
    pub title: String,
    pub description: String,
    pub status: String,
    pub importance: i64,
    pub expected_payoff: String,
    pub actual_payoff: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThreadDraft {
    pub thread_kind: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_thread_status")]
    pub status: String,
    #[serde(default = "default_importance")]
    pub importance: i64,
    #[serde(default)]
    pub expected_payoff: String,
    #[serde(default)]
    pub actual_payoff: String,
    #[serde(default)]
    pub status_reason: String,
}

fn default_thread_status() -> String {
    "planned".into()
}
fn default_importance() -> i64 {
    3
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThreadLink {
    pub id: String,
    pub project_id: String,
    pub thread_id: String,
    pub role: String,
    pub target_type: String,
    pub target_id: String,
    pub target_name: String,
    pub invalid: bool,
    pub note: String,
    pub created_at: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThreadLinkDraft {
    pub role: String,
    pub target_type: String,
    pub target_id: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThreadStatusEntry {
    pub id: String,
    pub project_id: String,
    pub thread_id: String,
    pub from_status: String,
    pub to_status: String,
    pub reason: String,
    pub chapter_id: Option<String>,
    pub scene_id: Option<String>,
    pub timeline_event_id: Option<String>,
    pub chapter_title: String,
    pub scene_title: String,
    pub timeline_event_title: String,
    pub changed_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThreadWarning {
    pub thread_id: String,
    pub kind: String,
    pub message: String,
    pub link_id: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelStoryThreadSnapshot {
    pub threads: Vec<NovelStoryThread>,
    pub links: Vec<NovelStoryThreadLink>,
    pub status_history: Vec<NovelStoryThreadStatusEntry>,
    pub warnings: Vec<NovelStoryThreadWarning>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelArcOk {
    pub ok: bool,
}

fn validate_text(value: &str, label: &str, max: usize, allow_empty: bool) -> AppResult<String> {
    let trimmed = value.trim();
    if !allow_empty && trimmed.is_empty() {
        return Err(AppError::Validation(format!("{label}不能为空")));
    }
    if trimmed.chars().count() > max {
        return Err(AppError::Validation(format!(
            "{label}不能超过 {max} 个字符"
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_enum(value: &str, label: &str, allowed: &[&str]) -> AppResult<String> {
    let trimmed = value.trim();
    if allowed.contains(&trimmed) {
        Ok(trimmed.to_string())
    } else {
        Err(AppError::Validation(format!(
            "{label}必须是 {} 之一",
            allowed.join(" / ")
        )))
    }
}

fn normalize_optional_id(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn validate_sort_order(value: i64, label: &str) -> AppResult<i64> {
    if (0..=1_000_000).contains(&value) {
        Ok(value)
    } else {
        Err(AppError::Validation(format!(
            "{label}必须在 0 到 1000000 之间"
        )))
    }
}

fn ensure_novel_project(conn: &Connection, project_id: &str, write: bool) -> AppResult<()> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT kind, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((kind, status)) = row else {
        return Err(AppError::NotFound("小说项目不存在".into()));
    };
    if kind != "novel" {
        return Err(AppError::Validation("该操作只适用于小说项目".into()));
    }
    if write && status != "active" {
        return Err(AppError::Validation(
            "项目已归档，人物弧光与伏笔线索只读；恢复为进行中后才能修改".into(),
        ));
    }
    Ok(())
}

fn ensure_character(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_characters WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("人物不属于当前小说项目".into()))
    }
}

fn ensure_chapter(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_chapters WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("章节不属于当前小说项目".into()))
    }
}

fn ensure_scene(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("场景不属于当前小说项目".into()))
    }
}

fn ensure_timeline_event(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_timeline_events WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("时间事件不属于当前小说项目".into()))
    }
}

fn ensure_outline_node(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_outline_nodes WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("大纲节点不属于当前小说项目".into()))
    }
}

fn ensure_plotline(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_plotlines WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("剧情线不属于当前小说项目".into()))
    }
}

fn ensure_relation(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_character_relations WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("人物关系不属于当前小说项目".into()))
    }
}

fn thread_target_allowed(role: &str, target_type: &str) -> bool {
    match role {
        "setup" | "expected_payoff" | "actual_payoff" => {
            matches!(target_type, "chapter" | "scene")
        }
        "related" => matches!(target_type, "character" | "plotline" | "timeline_event"),
        "evidence" => matches!(target_type, "chapter" | "scene" | "timeline_event"),
        _ => false,
    }
}

// ── 人物弧光 ─────────────────────────────────────────────────────────

fn map_arc(row: &Row<'_>) -> rusqlite::Result<NovelCharacterArc> {
    Ok(NovelCharacterArc {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        character_id: row.get("character_id")?,
        character_name: row.get("character_name")?,
        title: row.get("title")?,
        premise: row.get("premise")?,
        initial_belief: row.get("initial_belief")?,
        initial_goal: row.get("initial_goal")?,
        inner_flaw: row.get("inner_flaw")?,
        key_challenge: row.get("key_challenge")?,
        final_state: row.get("final_state")?,
        status: row.get("status")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn read_arcs(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelCharacterArc>> {
    let mut stmt = conn.prepare(
        "SELECT a.id, a.project_id, a.character_id, COALESCE(c.name, '') AS character_name,
                a.title, a.premise, a.initial_belief, a.initial_goal, a.inner_flaw,
                a.key_challenge, a.final_state, a.status, a.sort_order,
                a.created_at, a.updated_at
         FROM novel_character_arcs a
         LEFT JOIN novel_characters c
           ON c.id = a.character_id AND c.project_id = a.project_id
         WHERE a.project_id = ?1
         ORDER BY a.character_id, a.sort_order, a.created_at, a.id",
    )?;
    let rows = stmt.query_map(params![project_id], map_arc)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

fn map_arc_node(row: &Row<'_>) -> rusqlite::Result<NovelCharacterArcNode> {
    Ok(NovelCharacterArcNode {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        arc_id: row.get("arc_id")?,
        title: row.get("title")?,
        node_kind: row.get("node_kind")?,
        description: row.get("description")?,
        chapter_id: row.get("chapter_id")?,
        scene_id: row.get("scene_id")?,
        timeline_event_id: row.get("timeline_event_id")?,
        outline_node_id: row.get("outline_node_id")?,
        chapter_title: row.get("chapter_title")?,
        scene_title: row.get("scene_title")?,
        timeline_event_title: row.get("timeline_event_title")?,
        outline_node_title: row.get("outline_node_title")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn read_arc_nodes(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelCharacterArcNode>> {
    let mut stmt = conn.prepare(
        "SELECT n.id, n.project_id, n.arc_id, n.title, n.node_kind, n.description,
                n.chapter_id, n.scene_id, n.timeline_event_id, n.outline_node_id,
                COALESCE(ch.title, '') AS chapter_title,
                COALESCE(sc.title, '') AS scene_title,
                COALESCE(ev.title, '') AS timeline_event_title,
                COALESCE(outline_node.title, '') AS outline_node_title,
                n.sort_order, n.created_at, n.updated_at
         FROM novel_character_arc_nodes n
         LEFT JOIN novel_chapters ch
           ON ch.id = n.chapter_id AND ch.project_id = n.project_id
         LEFT JOIN novel_scene_plans sc
           ON sc.id = n.scene_id AND sc.project_id = n.project_id
         LEFT JOIN novel_timeline_events ev
           ON ev.id = n.timeline_event_id AND ev.project_id = n.project_id
         LEFT JOIN novel_outline_nodes outline_node
           ON outline_node.id = n.outline_node_id AND outline_node.project_id = n.project_id
         WHERE n.project_id = ?1
         ORDER BY n.arc_id, n.sort_order, n.created_at, n.id",
    )?;
    let rows = stmt.query_map(params![project_id], map_arc_node)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

fn map_relation_stage(row: &Row<'_>) -> rusqlite::Result<NovelRelationStage> {
    Ok(NovelRelationStage {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        relation_id: row.get("relation_id")?,
        from_name: row.get("from_name")?,
        to_name: row.get("to_name")?,
        label: row.get("label")?,
        relation_type: row.get("relation_type")?,
        change_reason: row.get("change_reason")?,
        chapter_id: row.get("chapter_id")?,
        scene_id: row.get("scene_id")?,
        start_event_id: row.get("start_event_id")?,
        end_event_id: row.get("end_event_id")?,
        chapter_title: row.get("chapter_title")?,
        scene_title: row.get("scene_title")?,
        start_event_title: row.get("start_event_title")?,
        end_event_title: row.get("end_event_title")?,
        effective_from: row.get("effective_from")?,
        effective_to: row.get("effective_to")?,
        is_current: row.get::<_, i64>("is_current")? == 1,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn read_relation_stages(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelRelationStage>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.project_id, s.relation_id,
                COALESCE(fc.name, '') AS from_name, COALESCE(tc.name, '') AS to_name,
                s.label, s.relation_type, s.change_reason,
                s.chapter_id, s.scene_id, s.start_event_id, s.end_event_id,
                COALESCE(ch.title, '') AS chapter_title,
                COALESCE(sc.title, '') AS scene_title,
                COALESCE(sev.title, '') AS start_event_title,
                COALESCE(eev.title, '') AS end_event_title,
                s.effective_from, s.effective_to, s.is_current, s.sort_order,
                s.created_at, s.updated_at
         FROM novel_relation_stages s
         LEFT JOIN novel_character_relations r
           ON r.id = s.relation_id AND r.project_id = s.project_id
         LEFT JOIN novel_characters fc
           ON fc.id = r.from_character_id AND fc.project_id = r.project_id
         LEFT JOIN novel_characters tc
           ON tc.id = r.to_character_id AND tc.project_id = r.project_id
         LEFT JOIN novel_chapters ch
           ON ch.id = s.chapter_id AND ch.project_id = s.project_id
         LEFT JOIN novel_scene_plans sc
           ON sc.id = s.scene_id AND sc.project_id = s.project_id
         LEFT JOIN novel_timeline_events sev
           ON sev.id = s.start_event_id AND sev.project_id = s.project_id
         LEFT JOIN novel_timeline_events eev
           ON eev.id = s.end_event_id AND eev.project_id = s.project_id
         WHERE s.project_id = ?1
         ORDER BY s.relation_id, s.sort_order, s.created_at, s.id",
    )?;
    let rows = stmt.query_map(params![project_id], map_relation_stage)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

fn read_arc(conn: &Connection, project_id: &str, id: &str) -> AppResult<NovelCharacterArc> {
    read_arcs(conn, project_id)?
        .into_iter()
        .find(|arc| arc.id == id)
        .ok_or_else(|| AppError::NotFound("人物弧光不存在或已被删除".into()))
}

fn read_arc_node(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelCharacterArcNode> {
    read_arc_nodes(conn, project_id)?
        .into_iter()
        .find(|node| node.id == id)
        .ok_or_else(|| AppError::NotFound("弧光节点不存在或已被删除".into()))
}

fn read_relation_stage(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelRelationStage> {
    read_relation_stages(conn, project_id)?
        .into_iter()
        .find(|stage| stage.id == id)
        .ok_or_else(|| AppError::NotFound("关系阶段不存在或已被删除".into()))
}

pub fn character_arc_snapshot_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelCharacterArcSnapshot> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        Ok(NovelCharacterArcSnapshot {
            arcs: read_arcs(conn, project_id)?,
            nodes: read_arc_nodes(conn, project_id)?,
            relation_stages: read_relation_stages(conn, project_id)?,
        })
    })
}

pub fn character_arc_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelCharacterArcDraft,
) -> AppResult<NovelCharacterArc> {
    let character_id = validate_text(&draft.character_id, "人物", MAX_TITLE, false)?;
    let title = validate_text(&draft.title, "弧光名称", MAX_TITLE, false)?;
    let premise = validate_text(&draft.premise, "弧光概述", MAX_TEXT, true)?;
    let initial_belief = validate_text(&draft.initial_belief, "初始信念", MAX_SHORT, true)?;
    let initial_goal = validate_text(&draft.initial_goal, "初始目标", MAX_SHORT, true)?;
    let inner_flaw = validate_text(&draft.inner_flaw, "内在缺陷", MAX_SHORT, true)?;
    let key_challenge = validate_text(&draft.key_challenge, "关键挑战", MAX_SHORT, true)?;
    let final_state = validate_text(&draft.final_state, "终局状态", MAX_SHORT, true)?;
    let status = validate_enum(&draft.status, "弧光状态", ARC_STATUSES)?;
    let sort_order = validate_sort_order(draft.sort_order, "弧光顺序")?;
    let id = normalize_optional_id(id);

    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        ensure_character(conn, project_id, &character_id)?;
        let now = now_iso();
        match id {
            None => {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_character_arcs
                     WHERE project_id = ?1 AND character_id = ?2",
                    params![project_id, character_id],
                    |r| r.get(0),
                )?;
                if count >= MAX_ARCS_PER_CHARACTER {
                    return Err(AppError::Conflict(format!(
                        "每个人物最多登记 {MAX_ARCS_PER_CHARACTER} 条弧光"
                    )));
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_character_arcs
                     (id, project_id, character_id, title, premise, initial_belief,
                      initial_goal, inner_flaw, key_challenge, final_state, status,
                      sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
                    params![
                        new_id,
                        project_id,
                        character_id,
                        title,
                        premise,
                        initial_belief,
                        initial_goal,
                        inner_flaw,
                        key_challenge,
                        final_state,
                        status,
                        sort_order,
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let owner: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM novel_character_arcs WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(owner) = owner else {
                    return Err(AppError::NotFound("人物弧光不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("人物弧光不属于当前项目".into()));
                }
                let changed = conn.execute(
                    "UPDATE novel_character_arcs
                     SET character_id = ?2, title = ?3, premise = ?4, initial_belief = ?5,
                         initial_goal = ?6, inner_flaw = ?7, key_challenge = ?8,
                         final_state = ?9, status = ?10, sort_order = ?11, updated_at = ?12
                     WHERE id = ?1 AND project_id = ?13",
                    params![
                        id,
                        character_id,
                        title,
                        premise,
                        initial_belief,
                        initial_goal,
                        inner_flaw,
                        key_challenge,
                        final_state,
                        status,
                        sort_order,
                        now,
                        project_id
                    ],
                )?;
                if changed == 0 {
                    return Err(AppError::NotFound("人物弧光不存在或已被删除".into()));
                }
                Ok::<String, AppError>(id)
            }
        }
    })?;

    db.with_read(|conn| read_arc(conn, project_id, &saved_id))
}

pub fn character_arc_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_character_arcs WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(owner) = owner else {
            return Err(AppError::NotFound("人物弧光不存在或已被删除".into()));
        };
        if owner != project_id {
            return Err(AppError::Validation("人物弧光不属于当前项目".into()));
        }
        conn.execute(
            "DELETE FROM novel_character_arcs WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        Ok(())
    })
}

pub fn character_arc_node_save_impl(
    db: &Db,
    project_id: &str,
    arc_id: &str,
    id: Option<String>,
    draft: NovelCharacterArcNodeDraft,
) -> AppResult<NovelCharacterArcNode> {
    let title = validate_text(&draft.title, "节点标题", MAX_TITLE, false)?;
    let node_kind = validate_enum(&draft.node_kind, "节点类型", ARC_NODE_KINDS)?;
    let description = validate_text(&draft.description, "节点说明", MAX_TEXT, true)?;
    let chapter_id = normalize_optional_id(draft.chapter_id);
    let scene_id = normalize_optional_id(draft.scene_id);
    let timeline_event_id = normalize_optional_id(draft.timeline_event_id);
    let outline_node_id = normalize_optional_id(draft.outline_node_id);
    let sort_order = validate_sort_order(draft.sort_order, "节点顺序")?;
    let id = normalize_optional_id(id);

    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let arc_owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_character_arcs WHERE id = ?1",
                params![arc_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(arc_owner) = arc_owner else {
            return Err(AppError::NotFound("人物弧光不存在或已被删除".into()));
        };
        if arc_owner != project_id {
            return Err(AppError::Validation("人物弧光不属于当前项目".into()));
        }
        if let Some(chapter_id) = chapter_id.as_deref() {
            ensure_chapter(conn, project_id, chapter_id)?;
        }
        if let Some(scene_id) = scene_id.as_deref() {
            ensure_scene(conn, project_id, scene_id)?;
        }
        if let Some(event_id) = timeline_event_id.as_deref() {
            ensure_timeline_event(conn, project_id, event_id)?;
        }
        if let Some(outline_id) = outline_node_id.as_deref() {
            ensure_outline_node(conn, project_id, outline_id)?;
        }
        let now = now_iso();
        match id {
            None => {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_character_arc_nodes
                     WHERE project_id = ?1 AND arc_id = ?2",
                    params![project_id, arc_id],
                    |r| r.get(0),
                )?;
                if count >= MAX_NODES_PER_ARC {
                    return Err(AppError::Conflict(format!(
                        "每条弧光最多登记 {MAX_NODES_PER_ARC} 个节点"
                    )));
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_character_arc_nodes
                     (id, project_id, arc_id, title, node_kind, description, chapter_id,
                      scene_id, timeline_event_id, outline_node_id, sort_order,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                    params![
                        new_id,
                        project_id,
                        arc_id,
                        title,
                        node_kind,
                        description,
                        chapter_id,
                        scene_id,
                        timeline_event_id,
                        outline_node_id,
                        sort_order,
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let owner: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM novel_character_arc_nodes WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(owner) = owner else {
                    return Err(AppError::NotFound("弧光节点不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("弧光节点不属于当前项目".into()));
                }
                let changed = conn.execute(
                    "UPDATE novel_character_arc_nodes
                     SET arc_id = ?2, title = ?3, node_kind = ?4, description = ?5,
                         chapter_id = ?6, scene_id = ?7, timeline_event_id = ?8,
                         outline_node_id = ?9, sort_order = ?10, updated_at = ?11
                     WHERE id = ?1 AND project_id = ?12",
                    params![
                        id,
                        arc_id,
                        title,
                        node_kind,
                        description,
                        chapter_id,
                        scene_id,
                        timeline_event_id,
                        outline_node_id,
                        sort_order,
                        now,
                        project_id
                    ],
                )?;
                if changed == 0 {
                    return Err(AppError::NotFound("弧光节点不存在或已被删除".into()));
                }
                Ok::<String, AppError>(id)
            }
        }
    })?;

    db.with_read(|conn| read_arc_node(conn, project_id, &saved_id))
}

pub fn character_arc_node_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_character_arc_nodes WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(owner) = owner else {
            return Err(AppError::NotFound("弧光节点不存在或已被删除".into()));
        };
        if owner != project_id {
            return Err(AppError::Validation("弧光节点不属于当前项目".into()));
        }
        conn.execute(
            "DELETE FROM novel_character_arc_nodes WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        Ok(())
    })
}

pub fn relation_stage_save_impl(
    db: &Db,
    project_id: &str,
    relation_id: &str,
    id: Option<String>,
    draft: NovelRelationStageDraft,
) -> AppResult<NovelRelationStage> {
    let label = validate_text(&draft.label, "阶段名称", MAX_TITLE, false)?;
    let relation_type = validate_enum(&draft.relation_type, "阶段关系类型", RELATION_TYPES)?;
    let change_reason = validate_text(&draft.change_reason, "变化原因", MAX_REASON, true)?;
    let chapter_id = normalize_optional_id(draft.chapter_id);
    let scene_id = normalize_optional_id(draft.scene_id);
    let start_event_id = normalize_optional_id(draft.start_event_id);
    let end_event_id = normalize_optional_id(draft.end_event_id);
    let effective_from = validate_text(&draft.effective_from, "有效起点", MAX_SHORT, true)?;
    let effective_to = validate_text(&draft.effective_to, "有效终点", MAX_SHORT, true)?;
    let sort_order = validate_sort_order(draft.sort_order, "阶段顺序")?;
    let id = normalize_optional_id(id);

    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        ensure_relation(conn, project_id, relation_id)?;
        if let Some(chapter_id) = chapter_id.as_deref() {
            ensure_chapter(conn, project_id, chapter_id)?;
        }
        if let Some(scene_id) = scene_id.as_deref() {
            ensure_scene(conn, project_id, scene_id)?;
        }
        if let Some(event_id) = start_event_id.as_deref() {
            ensure_timeline_event(conn, project_id, event_id)?;
        }
        if let Some(event_id) = end_event_id.as_deref() {
            ensure_timeline_event(conn, project_id, event_id)?;
        }
        let now = now_iso();
        match id {
            None => {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_relation_stages
                     WHERE project_id = ?1 AND relation_id = ?2",
                    params![project_id, relation_id],
                    |r| r.get(0),
                )?;
                if count >= MAX_STAGES_PER_RELATION {
                    return Err(AppError::Conflict(format!(
                        "每条人物关系最多登记 {MAX_STAGES_PER_RELATION} 个阶段"
                    )));
                }
                if draft.is_current {
                    conn.execute(
                        "UPDATE novel_relation_stages SET is_current = 0
                         WHERE project_id = ?1 AND relation_id = ?2 AND is_current = 1",
                        params![project_id, relation_id],
                    )?;
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_relation_stages
                     (id, project_id, relation_id, label, relation_type, change_reason,
                      chapter_id, scene_id, start_event_id, end_event_id,
                      effective_from, effective_to, is_current, sort_order,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
                    params![
                        new_id,
                        project_id,
                        relation_id,
                        label,
                        relation_type,
                        change_reason,
                        chapter_id,
                        scene_id,
                        start_event_id,
                        end_event_id,
                        effective_from,
                        effective_to,
                        if draft.is_current { 1 } else { 0 },
                        sort_order,
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let row: Option<(String, String)> = conn
                    .query_row(
                        "SELECT project_id, relation_id FROM novel_relation_stages WHERE id = ?1",
                        params![id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((owner, existing_relation)) = row else {
                    return Err(AppError::NotFound("关系阶段不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("关系阶段不属于当前项目".into()));
                }
                if existing_relation != relation_id {
                    return Err(AppError::Validation("关系阶段不能改挂到其他关系".into()));
                }
                if draft.is_current {
                    conn.execute(
                        "UPDATE novel_relation_stages SET is_current = 0
                         WHERE project_id = ?1 AND relation_id = ?2
                           AND is_current = 1 AND id <> ?3",
                        params![project_id, relation_id, id],
                    )?;
                }
                let changed = conn.execute(
                    "UPDATE novel_relation_stages
                     SET label = ?2, relation_type = ?3, change_reason = ?4,
                         chapter_id = ?5, scene_id = ?6, start_event_id = ?7,
                         end_event_id = ?8, effective_from = ?9, effective_to = ?10,
                         is_current = ?11, sort_order = ?12, updated_at = ?13
                     WHERE id = ?1 AND project_id = ?14",
                    params![
                        id,
                        label,
                        relation_type,
                        change_reason,
                        chapter_id,
                        scene_id,
                        start_event_id,
                        end_event_id,
                        effective_from,
                        effective_to,
                        if draft.is_current { 1 } else { 0 },
                        sort_order,
                        now,
                        project_id
                    ],
                )?;
                if changed == 0 {
                    return Err(AppError::NotFound("关系阶段不存在或已被删除".into()));
                }
                Ok::<String, AppError>(id)
            }
        }
    })?;

    db.with_read(|conn| read_relation_stage(conn, project_id, &saved_id))
}

pub fn relation_stage_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_relation_stages WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(owner) = owner else {
            return Err(AppError::NotFound("关系阶段不存在或已被删除".into()));
        };
        if owner != project_id {
            return Err(AppError::Validation("关系阶段不属于当前项目".into()));
        }
        conn.execute(
            "DELETE FROM novel_relation_stages WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        Ok(())
    })
}

// ── Story Thread ────────────────────────────────────────────────────

fn map_thread(row: &Row<'_>) -> rusqlite::Result<NovelStoryThread> {
    Ok(NovelStoryThread {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        thread_kind: row.get("thread_kind")?,
        title: row.get("title")?,
        description: row.get("description")?,
        status: row.get("status")?,
        importance: row.get("importance")?,
        expected_payoff: row.get("expected_payoff")?,
        actual_payoff: row.get("actual_payoff")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn read_threads(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelStoryThread>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, thread_kind, title, description, status, importance,
                expected_payoff, actual_payoff, created_at, updated_at
         FROM novel_story_threads WHERE project_id = ?1
         ORDER BY status, importance DESC, updated_at DESC, id",
    )?;
    let rows = stmt.query_map(params![project_id], map_thread)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

fn read_thread(conn: &Connection, project_id: &str, id: &str) -> AppResult<NovelStoryThread> {
    read_threads(conn, project_id)?
        .into_iter()
        .find(|thread| thread.id == id)
        .ok_or_else(|| AppError::NotFound("伏笔/线索条目不存在或已被删除".into()))
}

struct ThreadTargetMaps {
    chapters: HashMap<String, (String, i64)>,
    scenes: HashMap<String, (String, String)>,
    characters: HashMap<String, String>,
    plotlines: HashMap<String, String>,
    events: HashMap<String, String>,
}

fn load_target_maps(conn: &Connection, project_id: &str) -> AppResult<ThreadTargetMaps> {
    let mut chapters = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title, word_count FROM novel_chapters WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?)))
    })? {
        let (id, value) = row.map_err(AppError::from)?;
        chapters.insert(id, value);
    }
    let mut scenes = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title, status FROM novel_scene_plans WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?)))
    })? {
        let (id, value) = row.map_err(AppError::from)?;
        scenes.insert(id, value);
    }
    let mut characters = HashMap::new();
    let mut stmt = conn.prepare("SELECT id, name FROM novel_characters WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, name) = row.map_err(AppError::from)?;
        characters.insert(id, name);
    }
    let mut plotlines = HashMap::new();
    let mut stmt = conn.prepare("SELECT id, name FROM novel_plotlines WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, name) = row.map_err(AppError::from)?;
        plotlines.insert(id, name);
    }
    let mut events = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title FROM novel_timeline_events WHERE project_id = ?1")?;
    for row in stmt.query_map(params![project_id], |r| {
        Ok::<_, rusqlite::Error>((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, title) = row.map_err(AppError::from)?;
        events.insert(id, title);
    }
    Ok(ThreadTargetMaps {
        chapters,
        scenes,
        characters,
        plotlines,
        events,
    })
}

fn resolve_thread_link_target(
    maps: &ThreadTargetMaps,
    target_type: &str,
    target_id: &str,
) -> (bool, String) {
    match target_type {
        "chapter" => maps
            .chapters
            .get(target_id)
            .map(|(title, _)| (true, title.clone()))
            .unwrap_or((false, String::new())),
        "scene" => maps
            .scenes
            .get(target_id)
            .map(|(title, _)| (true, title.clone()))
            .unwrap_or((false, String::new())),
        "character" => maps
            .characters
            .get(target_id)
            .map(|name| (true, name.clone()))
            .unwrap_or((false, String::new())),
        "plotline" => maps
            .plotlines
            .get(target_id)
            .map(|name| (true, name.clone()))
            .unwrap_or((false, String::new())),
        "timeline_event" => maps
            .events
            .get(target_id)
            .map(|title| (true, title.clone()))
            .unwrap_or((false, String::new())),
        _ => (false, String::new()),
    }
}

fn read_thread_links(
    conn: &Connection,
    project_id: &str,
    maps: &ThreadTargetMaps,
    thread_filter: Option<&str>,
) -> AppResult<Vec<NovelStoryThreadLink>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, thread_id, role, target_type, target_id, note, created_at
         FROM novel_story_thread_links WHERE project_id = ?1
         ORDER BY thread_id, role, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(NovelStoryThreadLink {
            id: row.get("id")?,
            project_id: row.get("project_id")?,
            thread_id: row.get("thread_id")?,
            role: row.get("role")?,
            target_type: row.get("target_type")?,
            target_id: row.get("target_id")?,
            target_name: String::new(),
            invalid: false,
            note: row.get("note")?,
            created_at: row.get("created_at")?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let mut link = row.map_err(AppError::from)?;
        if thread_filter.is_some_and(|id| link.thread_id != id) {
            continue;
        }
        let (valid, name) = resolve_thread_link_target(maps, &link.target_type, &link.target_id);
        link.invalid = !valid;
        link.target_name = name;
        out.push(link);
    }
    Ok(out)
}

fn map_status_history(row: &Row<'_>) -> rusqlite::Result<NovelStoryThreadStatusEntry> {
    Ok(NovelStoryThreadStatusEntry {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        thread_id: row.get("thread_id")?,
        from_status: row.get("from_status")?,
        to_status: row.get("to_status")?,
        reason: row.get("reason")?,
        chapter_id: row.get("chapter_id")?,
        scene_id: row.get("scene_id")?,
        timeline_event_id: row.get("timeline_event_id")?,
        chapter_title: row.get("chapter_title")?,
        scene_title: row.get("scene_title")?,
        timeline_event_title: row.get("timeline_event_title")?,
        changed_at: row.get("changed_at")?,
    })
}

fn read_status_history(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelStoryThreadStatusEntry>> {
    let mut stmt = conn.prepare(
        "SELECT h.id, h.project_id, h.thread_id, h.from_status, h.to_status, h.reason,
                h.chapter_id, h.scene_id, h.timeline_event_id,
                COALESCE(ch.title, '') AS chapter_title,
                COALESCE(sc.title, '') AS scene_title,
                COALESCE(ev.title, '') AS timeline_event_title,
                h.changed_at
         FROM novel_story_thread_status_history h
         LEFT JOIN novel_chapters ch
           ON ch.id = h.chapter_id AND ch.project_id = h.project_id
         LEFT JOIN novel_scene_plans sc
           ON sc.id = h.scene_id AND sc.project_id = h.project_id
         LEFT JOIN novel_timeline_events ev
           ON ev.id = h.timeline_event_id AND ev.project_id = h.project_id
         WHERE h.project_id = ?1
         ORDER BY h.thread_id, h.changed_at, h.id",
    )?;
    let rows = stmt.query_map(params![project_id], map_status_history)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

fn build_thread_warnings(
    threads: &[NovelStoryThread],
    links: &[NovelStoryThreadLink],
    maps: &ThreadTargetMaps,
) -> Vec<NovelStoryThreadWarning> {
    let mut warnings = Vec::new();
    for link in links.iter().filter(|link| link.invalid) {
        warnings.push(NovelStoryThreadWarning {
            thread_id: link.thread_id.clone(),
            kind: "invalid_link".into(),
            message: format!(
                "关联目标已不存在：{}（{}）；证据保留，请重新定位或解除关联",
                link.target_id,
                match link.role.as_str() {
                    "setup" => "设置位置",
                    "expected_payoff" => "预期回收",
                    "actual_payoff" => "实际回收",
                    "related" => "相关对象",
                    _ => "证据",
                }
            ),
            link_id: Some(link.id.clone()),
        });
    }

    for thread in threads {
        let has_valid_actual = links.iter().any(|link| {
            link.thread_id == thread.id && link.role == "actual_payoff" && !link.invalid
        });
        if thread.status == "resolved" && !has_valid_actual {
            warnings.push(NovelStoryThreadWarning {
                thread_id: thread.id.clone(),
                kind: "resolved_without_actual".into(),
                message: "已标记为已回收，但没有实际回收位置；请补证据或确认无需定位".into(),
                link_id: None,
            });
        }

        if matches!(thread.status.as_str(), "resolved" | "abandoned") {
            continue;
        }
        let mut seen_targets = HashSet::new();
        for link in links.iter().filter(|link| {
            link.thread_id == thread.id && link.role == "expected_payoff" && !link.invalid
        }) {
            let reached = match link.target_type.as_str() {
                "chapter" => maps
                    .chapters
                    .get(&link.target_id)
                    .is_some_and(|(_, words)| *words > 0),
                "scene" => maps
                    .scenes
                    .get(&link.target_id)
                    .is_some_and(|(_, status)| matches!(status.as_str(), "written" | "revised")),
                _ => false,
            };
            if !reached {
                continue;
            }
            let key = format!("{}:{}", link.target_type, link.target_id);
            if !seen_targets.insert(key) {
                continue;
            }
            warnings.push(NovelStoryThreadWarning {
                thread_id: thread.id.clone(),
                kind: "expected_position_reached".into(),
                message: format!(
                    "预期回收位置「{}」已有正文/已写出，但条目仍为 {}；请检查是否需要更新状态",
                    if link.target_name.is_empty() {
                        &link.target_id
                    } else {
                        &link.target_name
                    },
                    thread.status
                ),
                link_id: Some(link.id.clone()),
            });
        }
    }
    warnings
}

pub fn story_thread_snapshot_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelStoryThreadSnapshot> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let maps = load_target_maps(conn, project_id)?;
        let threads = read_threads(conn, project_id)?;
        let links = read_thread_links(conn, project_id, &maps, None)?;
        let warnings = build_thread_warnings(&threads, &links, &maps);
        Ok(NovelStoryThreadSnapshot {
            threads,
            links,
            status_history: read_status_history(conn, project_id)?,
            warnings,
        })
    })
}

pub fn story_thread_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelStoryThreadDraft,
) -> AppResult<NovelStoryThread> {
    let thread_kind = validate_enum(&draft.thread_kind, "条目类型", THREAD_KINDS)?;
    let title = validate_text(&draft.title, "条目标题", MAX_TITLE, false)?;
    let description = validate_text(&draft.description, "条目说明", MAX_TEXT, true)?;
    let status = validate_enum(&draft.status, "条目状态", THREAD_STATUSES)?;
    if !(1..=5).contains(&draft.importance) {
        return Err(AppError::Validation("重要度必须在 1 到 5 之间".into()));
    }
    let importance = draft.importance;
    let expected_payoff = validate_text(&draft.expected_payoff, "预期回收说明", MAX_SHORT, true)?;
    let actual_payoff = validate_text(&draft.actual_payoff, "实际回收说明", MAX_SHORT, true)?;
    let status_reason = validate_text(&draft.status_reason, "状态说明", MAX_REASON, true)?;
    let id = normalize_optional_id(id);

    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let now = now_iso();
        match id {
            None => {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_story_threads WHERE project_id = ?1",
                    params![project_id],
                    |r| r.get(0),
                )?;
                if count >= MAX_THREADS_PER_PROJECT {
                    return Err(AppError::Conflict(format!(
                        "每个项目最多登记 {MAX_THREADS_PER_PROJECT} 条伏笔/线索"
                    )));
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_story_threads
                     (id, project_id, thread_kind, title, description, status, importance,
                      expected_payoff, actual_payoff, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                    params![
                        new_id,
                        project_id,
                        thread_kind,
                        title,
                        description,
                        status,
                        importance,
                        expected_payoff,
                        actual_payoff,
                        now
                    ],
                )?;
                conn.execute(
                    "INSERT INTO novel_story_thread_status_history
                     (id, project_id, thread_id, from_status, to_status, reason, changed_at)
                     VALUES (?1, ?2, ?3, '', ?4, ?5, ?6)",
                    params![
                        uuid::Uuid::new_v4().to_string(),
                        project_id,
                        new_id,
                        status,
                        if status_reason.is_empty() {
                            "创建条目"
                        } else {
                            status_reason.as_str()
                        },
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let row: Option<(String, String)> = conn
                    .query_row(
                        "SELECT project_id, status FROM novel_story_threads WHERE id = ?1",
                        params![id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((owner, old_status)) = row else {
                    return Err(AppError::NotFound("伏笔/线索条目不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("伏笔/线索条目不属于当前项目".into()));
                }
                let changed = conn.execute(
                    "UPDATE novel_story_threads
                     SET thread_kind = ?2, title = ?3, description = ?4, status = ?5,
                         importance = ?6, expected_payoff = ?7, actual_payoff = ?8,
                         updated_at = ?9
                     WHERE id = ?1 AND project_id = ?10",
                    params![
                        id,
                        thread_kind,
                        title,
                        description,
                        status,
                        importance,
                        expected_payoff,
                        actual_payoff,
                        now,
                        project_id
                    ],
                )?;
                if changed == 0 {
                    return Err(AppError::NotFound("伏笔/线索条目不存在或已被删除".into()));
                }
                if old_status != status {
                    conn.execute(
                        "INSERT INTO novel_story_thread_status_history
                         (id, project_id, thread_id, from_status, to_status, reason, changed_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![
                            uuid::Uuid::new_v4().to_string(),
                            project_id,
                            id,
                            old_status,
                            status,
                            if status_reason.is_empty() {
                                "作者更新状态"
                            } else {
                                status_reason.as_str()
                            },
                            now
                        ],
                    )?;
                }
                Ok::<String, AppError>(id)
            }
        }
    })?;

    db.with_read(|conn| read_thread(conn, project_id, &saved_id))
}

pub fn story_thread_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_story_threads WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(owner) = owner else {
            return Err(AppError::NotFound("伏笔/线索条目不存在或已被删除".into()));
        };
        if owner != project_id {
            return Err(AppError::Validation("伏笔/线索条目不属于当前项目".into()));
        }
        conn.execute(
            "DELETE FROM novel_story_threads WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        Ok(())
    })
}

pub fn story_thread_links_set_impl(
    db: &Db,
    project_id: &str,
    thread_id: &str,
    links: Vec<NovelStoryThreadLinkDraft>,
) -> AppResult<Vec<NovelStoryThreadLink>> {
    if links.len() > MAX_LINKS_PER_THREAD as usize {
        return Err(AppError::Validation(format!(
            "每条伏笔/线索最多关联 {MAX_LINKS_PER_THREAD} 个对象"
        )));
    }
    let mut normalized: Vec<(String, String, String, String)> = Vec::new();
    let mut seen = HashSet::new();
    for link in links {
        let role = validate_enum(&link.role, "关联角色", THREAD_LINK_ROLES)?;
        let target_type = validate_enum(&link.target_type, "关联对象类型", THREAD_TARGET_TYPES)?;
        let target_id = validate_text(&link.target_id, "关联对象", MAX_TITLE, false)?;
        let note = validate_text(&link.note, "关联备注", MAX_REASON, true)?;
        if !thread_target_allowed(&role, &target_type) {
            return Err(AppError::Validation(format!(
                "关联角色 {role} 不能关联 {target_type}"
            )));
        }
        if !seen.insert((role.clone(), target_type.clone(), target_id.clone())) {
            continue;
        }
        normalized.push((role, target_type, target_id, note));
    }

    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_story_threads WHERE id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(owner) = owner else {
            return Err(AppError::NotFound("伏笔/线索条目不存在或已被删除".into()));
        };
        if owner != project_id {
            return Err(AppError::Validation("伏笔/线索条目不属于当前项目".into()));
        }
        for (_, target_type, target_id, _) in &normalized {
            match target_type.as_str() {
                "chapter" => ensure_chapter(conn, project_id, target_id)?,
                "scene" => ensure_scene(conn, project_id, target_id)?,
                "character" => ensure_character(conn, project_id, target_id)?,
                "plotline" => ensure_plotline(conn, project_id, target_id)?,
                "timeline_event" => ensure_timeline_event(conn, project_id, target_id)?,
                _ => {
                    return Err(AppError::Validation("未知的关联对象类型".into()));
                }
            }
        }
        conn.execute(
            "DELETE FROM novel_story_thread_links WHERE project_id = ?1 AND thread_id = ?2",
            params![project_id, thread_id],
        )?;
        let now = now_iso();
        for (role, target_type, target_id, note) in &normalized {
            conn.execute(
                "INSERT INTO novel_story_thread_links
                 (id, project_id, thread_id, role, target_type, target_id, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    thread_id,
                    role,
                    target_type,
                    target_id,
                    note,
                    now
                ],
            )?;
        }
        Ok(())
    })?;

    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let maps = load_target_maps(conn, project_id)?;
        read_thread_links(conn, project_id, &maps, Some(thread_id))
    })
}

// ── Tauri命令 ───────────────────────────────────────────────────────

#[tauri::command]
pub fn novel_character_arc_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelCharacterArcSnapshot> {
    character_arc_snapshot_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_character_arc_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelCharacterArcDraft,
) -> AppResult<NovelCharacterArc> {
    character_arc_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_character_arc_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelArcOk> {
    character_arc_delete_impl(&db, &project_id, &id)?;
    Ok(NovelArcOk { ok: true })
}

#[tauri::command]
pub fn novel_character_arc_node_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    arc_id: String,
    id: Option<String>,
    draft: NovelCharacterArcNodeDraft,
) -> AppResult<NovelCharacterArcNode> {
    character_arc_node_save_impl(&db, &project_id, &arc_id, id, draft)
}

#[tauri::command]
pub fn novel_character_arc_node_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelArcOk> {
    character_arc_node_delete_impl(&db, &project_id, &id)?;
    Ok(NovelArcOk { ok: true })
}

#[tauri::command]
pub fn novel_relation_stage_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    relation_id: String,
    id: Option<String>,
    draft: NovelRelationStageDraft,
) -> AppResult<NovelRelationStage> {
    relation_stage_save_impl(&db, &project_id, &relation_id, id, draft)
}

#[tauri::command]
pub fn novel_relation_stage_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelArcOk> {
    relation_stage_delete_impl(&db, &project_id, &id)?;
    Ok(NovelArcOk { ok: true })
}

#[tauri::command]
pub fn novel_story_thread_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelStoryThreadSnapshot> {
    story_thread_snapshot_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_story_thread_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelStoryThreadDraft,
) -> AppResult<NovelStoryThread> {
    story_thread_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_story_thread_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelArcOk> {
    story_thread_delete_impl(&db, &project_id, &id)?;
    Ok(NovelArcOk { ok: true })
}

#[tauri::command]
pub fn novel_story_thread_links_set(
    db: State<'_, Arc<Db>>,
    project_id: String,
    thread_id: String,
    links: Vec<NovelStoryThreadLinkDraft>,
) -> AppResult<Vec<NovelStoryThreadLink>> {
    story_thread_links_set_impl(&db, &project_id, &thread_id, links)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::novel_story_planning::{
        outline_node_save_impl, plotline_save_impl, NovelOutlineNodeDraft, NovelPlotlineDraft,
    };
    use crate::commands::novel_timeline_scene::{
        scene_save_impl, timeline_event_save_impl, NovelScenePlanDraft, NovelTimelineEventDraft,
    };
    use crate::commands::novel_workspace::novel_character_relation_save_impl;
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

    fn insert_character(db: &Db, project_id: &str, id: &str, name: &str) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_characters
                    (id, project_id, name, aliases, intro, appearance, background, motivation,
                     faction, status, notes, tags, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '', '', '', '', '', '', 'active', '', '[]', 0, ?4, ?4)",
                params![id, project_id, name, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    fn event(db: &Db, project_id: &str, title: &str) -> String {
        timeline_event_save_impl(
            db,
            project_id,
            None,
            NovelTimelineEventDraft {
                title: title.into(),
                summary: String::new(),
                time_kind: "unknown".into(),
                start_value: String::new(),
                end_value: String::new(),
                time_precision: "unknown".into(),
                calendar_ref: String::new(),
                relative_anchor_event_id: None,
                relative_offset: String::new(),
                location_id: None,
                status: "planned".into(),
            },
        )
        .unwrap()
        .id
    }

    fn scene(db: &Db, project_id: &str, chapter_id: &str, title: &str) -> String {
        scene_save_impl(
            db,
            project_id,
            None,
            NovelScenePlanDraft {
                chapter_id: chapter_id.into(),
                title: title.into(),
                summary: "场景计划".into(),
                sort_order: 0,
                scene_goal: String::new(),
                conflict: String::new(),
                outcome: String::new(),
                pov_character_id: None,
                location_id: None,
                story_time_ref: String::new(),
                target_word_count: 0,
                emotional_start: String::new(),
                emotional_end: String::new(),
                status: "planned".into(),
            },
        )
        .unwrap()
        .id
    }

    fn outline(db: &Db, project_id: &str, title: &str) -> String {
        outline_node_save_impl(
            db,
            project_id,
            None,
            NovelOutlineNodeDraft {
                parent_id: None,
                node_kind: "beat".into(),
                title: title.into(),
                summary: String::new(),
                status: "planned".into(),
                target_chapter_id: None,
                sort_order: 0,
            },
        )
        .unwrap()
        .id
    }

    fn arc_draft(character_id: &str, title: &str) -> NovelCharacterArcDraft {
        NovelCharacterArcDraft {
            character_id: character_id.into(),
            title: title.into(),
            premise: "从逃避到承担".into(),
            initial_belief: "只要不出头就能活".into(),
            initial_goal: "守住渡口".into(),
            inner_flaw: "把沉默当成安全".into(),
            key_challenge: "必须公开选择".into(),
            final_state: "主动承担守城".into(),
            status: "planned".into(),
            sort_order: 0,
        }
    }

    fn node_draft(title: &str) -> NovelCharacterArcNodeDraft {
        NovelCharacterArcNodeDraft {
            title: title.into(),
            node_kind: "turn".into(),
            description: "转折节点".into(),
            chapter_id: None,
            scene_id: None,
            timeline_event_id: None,
            outline_node_id: None,
            sort_order: 0,
        }
    }

    fn stage_draft(label: &str, current: bool) -> NovelRelationStageDraft {
        NovelRelationStageDraft {
            label: label.into(),
            relation_type: "friend".into(),
            change_reason: "共同守城".into(),
            chapter_id: None,
            scene_id: None,
            start_event_id: None,
            end_event_id: None,
            effective_from: "第一年冬".into(),
            effective_to: String::new(),
            is_current: current,
            sort_order: 0,
        }
    }

    fn thread_draft(title: &str, status: &str) -> NovelStoryThreadDraft {
        NovelStoryThreadDraft {
            thread_kind: "foreshadow".into(),
            title: title.into(),
            description: "第 1 章埋下的断箭".into(),
            status: status.into(),
            importance: 4,
            expected_payoff: "终章在城门回收".into(),
            actual_payoff: String::new(),
            status_reason: String::new(),
        }
    }

    fn link(role: &str, target_type: &str, target_id: &str) -> NovelStoryThreadLinkDraft {
        NovelStoryThreadLinkDraft {
            role: role.into(),
            target_type: target_type.into(),
            target_id: target_id.into(),
            note: String::new(),
        }
    }

    #[test]
    fn migration_creates_phase3_tables_and_empty_snapshots() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let arcs = character_arc_snapshot_impl(&db, &project.id).unwrap();
        assert!(arcs.arcs.is_empty());
        assert!(arcs.nodes.is_empty());
        assert!(arcs.relation_stages.is_empty());
        let threads = story_thread_snapshot_impl(&db, &project.id).unwrap();
        assert!(threads.threads.is_empty());
        assert!(threads.links.is_empty());
        assert!(threads.status_history.is_empty());
        assert!(threads.warnings.is_empty());

        db.with_conn(|conn| {
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert!(version >= 106);
            for table in [
                "novel_character_arcs",
                "novel_character_arc_nodes",
                "novel_relation_stages",
                "novel_story_threads",
                "novel_story_thread_links",
                "novel_story_thread_status_history",
            ] {
                let exists: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                    params![table],
                    |r| r.get(0),
                )?;
                assert!(exists, "缺表 {table}");
            }
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    #[test]
    fn character_may_have_multiple_arcs_and_nodes_keep_text_when_target_deleted() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        insert_character(&db, &project.id, "char-a", "沈砚");
        let arc1 =
            character_arc_save_impl(&db, &project.id, None, arc_draft("char-a", "守城者")).unwrap();
        let arc2 =
            character_arc_save_impl(&db, &project.id, None, arc_draft("char-a", "失名者")).unwrap();
        assert_eq!(arc1.character_name, "沈砚");
        assert_eq!(arc1.status, "planned");
        let chapter = make_chapter(&db, &project.id, "第一章");
        let scene_id = scene(&db, &project.id, &chapter, "北门");
        let event_id = event(&db, &project.id, "城门开战");
        let outline_id = outline(&db, &project.id, "第一幕转折");

        let mut draft = node_draft("拒绝出城");
        draft.chapter_id = Some(chapter.clone());
        draft.scene_id = Some(scene_id.clone());
        draft.timeline_event_id = Some(event_id.clone());
        draft.outline_node_id = Some(outline_id.clone());
        let node = character_arc_node_save_impl(&db, &project.id, &arc1.id, None, draft).unwrap();
        assert_eq!(node.chapter_title, "第一章");
        assert_eq!(node.timeline_event_title, "城门开战");
        assert_eq!(node.outline_node_title, "第一幕转折");

        let snapshot = character_arc_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.arcs.len(), 2);
        assert!(snapshot.arcs.iter().any(|arc| arc.id == arc2.id));
        assert_eq!(snapshot.nodes.len(), 1);

        // 删除章节会级联删除该章场景；弧光节点保留文字，但所有已删目标置空。
        novel_chapter_delete_impl(&db, &chapter).unwrap();
        let after = character_arc_snapshot_impl(&db, &project.id).unwrap();
        let kept = after.nodes.iter().find(|n| n.id == node.id).unwrap();
        assert_eq!(kept.title, "拒绝出城");
        assert!(kept.chapter_id.is_none());
        assert!(kept.scene_id.is_none());
        assert_eq!(kept.timeline_event_id.as_deref(), Some(event_id.as_str()));
        assert_eq!(kept.outline_node_id.as_deref(), Some(outline_id.as_str()));
    }

    #[test]
    fn arc_node_save_rejects_cross_project_target() {
        let db = memdb();
        let project_a = novel_project(&db, "小说 A");
        let project_b = novel_project(&db, "小说 B");
        insert_character(&db, &project_a.id, "char-a", "沈砚");
        let arc = character_arc_save_impl(&db, &project_a.id, None, arc_draft("char-a", "守城者"))
            .unwrap();
        let chapter_b = make_chapter(&db, &project_b.id, "B 第一章");
        let mut draft = node_draft("跨项目引用");
        draft.chapter_id = Some(chapter_b);
        let err =
            character_arc_node_save_impl(&db, &project_a.id, &arc.id, None, draft).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn relation_stages_keep_history_and_only_one_current() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        insert_character(&db, &project.id, "char-a", "沈砚");
        insert_character(&db, &project.id, "char-b", "陆青");
        let relation = novel_character_relation_save_impl(
            &db,
            None,
            project.id.clone(),
            "char-a".into(),
            "char-b".into(),
            "friend".into(),
            "同乡".into(),
        )
        .unwrap();
        let first = relation_stage_save_impl(
            &db,
            &project.id,
            &relation.id,
            None,
            stage_draft("同乡", true),
        )
        .unwrap();
        assert!(first.is_current);
        let mut second = stage_draft("并肩守城", true);
        second.sort_order = 1;
        let second =
            relation_stage_save_impl(&db, &project.id, &relation.id, None, second).unwrap();
        let snapshot = character_arc_snapshot_impl(&db, &project.id).unwrap();
        let stages: Vec<_> = snapshot
            .relation_stages
            .iter()
            .filter(|s| s.relation_id == relation.id)
            .collect();
        assert_eq!(stages.len(), 2);
        let first_now = stages.iter().find(|s| s.id == first.id).unwrap();
        assert!(!first_now.is_current);
        assert!(
            stages
                .iter()
                .find(|s| s.id == second.id)
                .unwrap()
                .is_current
        );
        assert_eq!(first_now.from_name, "沈砚");
        assert_eq!(first_now.to_name, "陆青");

        // 事件删除只置空阶段位置，不删除阶段。
        let event_id = event(&db, &project.id, "守城战");
        let mut third = stage_draft("战后分别", false);
        third.start_event_id = Some(event_id.clone());
        let third = relation_stage_save_impl(&db, &project.id, &relation.id, None, third).unwrap();
        let event_gone = crate::commands::novel_timeline_scene::timeline_event_delete_impl(
            &db,
            &project.id,
            &event_id,
        )
        .unwrap();
        let _ = event_gone;
        let after = character_arc_snapshot_impl(&db, &project.id).unwrap();
        let kept = after
            .relation_stages
            .iter()
            .find(|s| s.id == third.id)
            .unwrap();
        assert!(kept.start_event_id.is_none());
    }

    #[test]
    fn thread_status_history_is_appended_only_on_change() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let created =
            story_thread_save_impl(&db, &project.id, None, thread_draft("断箭", "planted"))
                .unwrap();
        let snapshot = story_thread_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.status_history.len(), 1);
        assert_eq!(snapshot.status_history[0].from_status, "");
        assert_eq!(snapshot.status_history[0].to_status, "planted");

        let mut same = thread_draft("断箭（补注）", "planted");
        same.description = "补充描述但不改状态".into();
        story_thread_save_impl(&db, &project.id, Some(created.id.clone()), same).unwrap();
        let snapshot = story_thread_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.status_history.len(), 1);

        let mut changed = thread_draft("断箭（补注）", "active");
        changed.status_reason = "第 3 章再次出现".into();
        story_thread_save_impl(&db, &project.id, Some(created.id.clone()), changed).unwrap();
        let snapshot = story_thread_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.status_history.len(), 2);
        let last = snapshot
            .status_history
            .iter()
            .max_by_key(|s| s.changed_at.clone())
            .unwrap();
        assert_eq!(last.from_status, "planted");
        assert_eq!(last.to_status, "active");
        assert_eq!(last.reason, "第 3 章再次出现");
    }

    #[test]
    fn thread_links_validate_roles_targets_and_warn_on_reached_expected_position() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        insert_character(&db, &project.id, "char-a", "沈砚");
        insert_character(&db, &project.id, "char-b", "陆青");
        let chapter = make_chapter(&db, &project.id, "第一章");
        let scene_id = scene(&db, &project.id, &chapter, "北门");
        let event_id = event(&db, &project.id, "城门开战");
        let plotline = plotline_save_impl(
            &db,
            &project.id,
            None,
            NovelPlotlineDraft {
                name: "寻名主线".into(),
                kind: "main".into(),
                core_question: "他是谁".into(),
                summary: String::new(),
                status: "active".into(),
                sort_order: 0,
            },
        )
        .unwrap();
        let thread =
            story_thread_save_impl(&db, &project.id, None, thread_draft("断箭", "planted"))
                .unwrap();
        let links = story_thread_links_set_impl(
            &db,
            &project.id,
            &thread.id,
            vec![
                link("setup", "chapter", &chapter),
                link("expected_payoff", "chapter", &chapter),
                link("actual_payoff", "scene", &scene_id),
                link("related", "character", "char-b"),
                link("related", "plotline", &plotline.id),
                link("evidence", "timeline_event", &event_id),
            ],
        )
        .unwrap();
        assert_eq!(links.len(), 6);
        assert!(links.iter().all(|l| !l.invalid));
        let snapshot = story_thread_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.links.len(), 6);
        assert!(snapshot.warnings.is_empty(), "{:?}", snapshot.warnings);

        // 章节已有正文 → 只提示检查，不自动回收。
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET content = '正文', word_count = 2 WHERE id = ?1",
                params![chapter],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let snapshot = story_thread_snapshot_impl(&db, &project.id).unwrap();
        assert!(snapshot
            .warnings
            .iter()
            .any(|w| w.thread_id == thread.id && w.kind == "expected_position_reached"));
        assert_eq!(
            snapshot
                .threads
                .iter()
                .find(|t| t.id == thread.id)
                .unwrap()
                .status,
            "planted"
        );

        // 角色/剧情线/事件不能作为设置位置或回收位置。
        let err = story_thread_links_set_impl(
            &db,
            &project.id,
            &thread.id,
            vec![link("setup", "character", "char-b")],
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn deleted_or_cross_project_thread_targets_mark_link_invalid_without_dropping_evidence() {
        let db = memdb();
        let project_a = novel_project(&db, "小说 A");
        let project_b = novel_project(&db, "小说 B");
        insert_character(&db, &project_a.id, "char-a", "沈砚");
        let chapter = make_chapter(&db, &project_a.id, "第一章");
        let thread =
            story_thread_save_impl(&db, &project_a.id, None, thread_draft("断箭", "planted"))
                .unwrap();
        story_thread_links_set_impl(
            &db,
            &project_a.id,
            &thread.id,
            vec![
                link("setup", "chapter", &chapter),
                link("expected_payoff", "chapter", &chapter),
            ],
        )
        .unwrap();
        novel_chapter_delete_impl(&db, &chapter).unwrap();
        let snapshot = story_thread_snapshot_impl(&db, &project_a.id).unwrap();
        assert_eq!(snapshot.links.len(), 2);
        assert!(snapshot.links.iter().all(|l| l.invalid));
        assert!(snapshot.warnings.iter().any(|w| w.kind == "invalid_link"));

        // 关联写入必须校验目标属于当前项目。
        let chapter_b = make_chapter(&db, &project_b.id, "B 第一章");
        let err = story_thread_links_set_impl(
            &db,
            &project_a.id,
            &thread.id,
            vec![link("setup", "chapter", &chapter_b)],
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn resolved_status_without_actual_payoff_is_warning_not_silent() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        insert_character(&db, &project.id, "char-a", "沈砚");
        let thread =
            story_thread_save_impl(&db, &project.id, None, thread_draft("断箭", "resolved"))
                .unwrap();
        let snapshot = story_thread_snapshot_impl(&db, &project.id).unwrap();
        assert!(snapshot
            .warnings
            .iter()
            .any(|w| w.thread_id == thread.id && w.kind == "resolved_without_actual"));
    }

    #[test]
    fn archived_project_rejects_arc_and_thread_writes_but_snapshot_still_reads() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        insert_character(&db, &project.id, "char-a", "沈砚");
        let arc =
            character_arc_save_impl(&db, &project.id, None, arc_draft("char-a", "守城者")).unwrap();
        let thread =
            story_thread_save_impl(&db, &project.id, None, thread_draft("断箭", "planned"))
                .unwrap();
        workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
        assert_eq!(
            character_arc_snapshot_impl(&db, &project.id)
                .unwrap()
                .arcs
                .len(),
            1
        );
        assert_eq!(
            story_thread_snapshot_impl(&db, &project.id)
                .unwrap()
                .threads
                .len(),
            1
        );
        let err = character_arc_save_impl(&db, &project.id, None, arc_draft("char-a", "续写"))
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        let err = story_thread_save_impl(
            &db,
            &project.id,
            Some(thread.id.clone()),
            thread_draft("断箭", "active"),
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        let _ = arc;
    }

    #[test]
    fn deleting_arc_cascades_nodes_and_deleting_thread_clears_history_and_links() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        insert_character(&db, &project.id, "char-a", "沈砚");
        let arc =
            character_arc_save_impl(&db, &project.id, None, arc_draft("char-a", "守城者")).unwrap();
        character_arc_node_save_impl(&db, &project.id, &arc.id, None, node_draft("节点一"))
            .unwrap();
        character_arc_delete_impl(&db, &project.id, &arc.id).unwrap();
        let snapshot = character_arc_snapshot_impl(&db, &project.id).unwrap();
        assert!(snapshot.arcs.is_empty());
        assert!(snapshot.nodes.is_empty());

        let chapter = make_chapter(&db, &project.id, "第一章");
        let thread =
            story_thread_save_impl(&db, &project.id, None, thread_draft("断箭", "planted"))
                .unwrap();
        story_thread_links_set_impl(
            &db,
            &project.id,
            &thread.id,
            vec![link("setup", "chapter", &chapter)],
        )
        .unwrap();
        story_thread_delete_impl(&db, &project.id, &thread.id).unwrap();
        let snapshot = story_thread_snapshot_impl(&db, &project.id).unwrap();
        assert!(snapshot.threads.is_empty());
        assert!(snapshot.links.is_empty());
        assert!(snapshot.status_history.is_empty());
    }
}
