//! 小说工作空间 v1.1 Phase 3：人物弧光、关系阶段历史与 Story Thread（v106）。
//!
//! ## 边界
//! - **人物档案**（`novel_characters`）仍是身份/背景/全局状态；弧光只记录变化轨迹，
//!   不复制档案，也不能替代章节出场引用。
//! - **关系主表**（`novel_character_relations`）保留方向与当前类型；关系阶段是历史快照，
//!   只追加阶段与有效区间，不把全部历史压进一段描述。
//! - **Story Thread** 区分 foreshadow / clue / mystery / unresolved；设置位置、预期回收、
//!   实际回收分角色存储，状态由作者确认，章节写完不会自动 resolved。
//! - 多态 Thread 关联不建无校验 JSON；新增或修改的关联必须校验现行目标属于当前项目。目标被删除后
//!   快照把关联标记为 invalid 并给出提醒；原样保留同一条弱关联不视为新绑定，不静默丢证据。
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
// 原为本文件私有副本，已收敛到 `util::validation`。
use crate::util::validation::validate_enum;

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
    pub revision: i64,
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
    pub revision: i64,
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
    pub revision: i64,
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
    pub revision: i64,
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
        crate::commands::project_workspace::chapter_merge::ensure_active_chapter_in_conn(conn, project_id, id)
    } else {
        Err(AppError::Validation("章节不属于当前小说项目".into()))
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

mod arc_deletion_ipc;
pub use arc_deletion_ipc::*;
mod arc_reads;
pub use arc_reads::*;
mod arc_write_support;
use arc_write_support::*;
mod arc_writes;
pub use arc_writes::*;
mod node_writes;
pub use node_writes::*;
mod stage_writes;
pub use stage_writes::*;

// ── Story Thread ────────────────────────────────────────────────────

mod thread_reads;
pub use thread_reads::*;
mod thread_writes;
pub use thread_writes::*;
mod thread_links;
pub use thread_links::*;

// ── Tauri命令 ───────────────────────────────────────────────────────

#[tauri::command]
pub fn novel_character_arc_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelCharacterArcDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelCharacterArc> {
    character_arc_save_checked_impl(&db, &project_id, id, draft, expected_revision)
}

#[tauri::command]
pub fn novel_character_arc_node_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    arc_id: String,
    id: Option<String>,
    draft: NovelCharacterArcNodeDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelCharacterArcNode> {
    character_arc_node_save_checked_impl(&db, &project_id, &arc_id, id, draft, expected_revision)
}

#[tauri::command]
pub fn novel_relation_stage_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    relation_id: String,
    id: Option<String>,
    draft: NovelRelationStageDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelRelationStage> {
    relation_stage_save_checked_impl(&db, &project_id, &relation_id, id, draft, expected_revision)
}

#[tauri::command]
pub fn novel_story_thread_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelStoryThreadDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelStoryThread> {
    story_thread_save_checked_impl(&db, &project_id, id, draft, expected_revision)
}

#[tauri::command]
pub fn novel_story_thread_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelArcOk> {
    story_thread_delete_checked_impl(&db, &project_id, &id, expected_revision, preview_hash.as_deref())?;
    Ok(NovelArcOk { ok: true })
}

#[tauri::command]
pub fn novel_story_thread_links_set(
    db: State<'_, Arc<Db>>,
    project_id: String,
    thread_id: String,
    links: Vec<NovelStoryThreadLinkDraft>,
    expected_revision: Option<i64>,
) -> AppResult<Vec<NovelStoryThreadLink>> {
    story_thread_links_set_checked_impl(&db, &project_id, &thread_id, links, expected_revision)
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
                status: "planned".into(),
                ..Default::default()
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
    fn arc_stage_and_thread_cannot_create_contradictory_or_retired_current_positions() {
        use crate::commands::project_workspace::{
            novel_chapter_save_content_impl,
            chapter_merge::{novel_chapter_merge_preview_impl, novel_chapter_merge_apply_impl, NovelChapterMergeInput},
        };
        let db = memdb();
        let project = novel_project(&db, "Planning placement");
        let keep = make_chapter(&db, &project.id, "First");
        let source = make_chapter(&db, &project.id, "Second");
        let source_scene = scene(&db, &project.id, &source, "Second scene");
        insert_character(&db, &project.id, "placement-a", "A");
        insert_character(&db, &project.id, "placement-b", "B");
        let arc = character_arc_save_impl(&db, &project.id, None, arc_draft("placement-a", "Arc")).unwrap();
        let relation = novel_character_relation_save_impl(&db, None, project.id.clone(), "placement-a".into(), "placement-b".into(), "friend".into(), String::new()).unwrap();
        let thread = story_thread_save_impl(&db, &project.id, None, thread_draft("Thread", "planned")).unwrap();
        let state = || serde_json::to_value(character_arc_snapshot_impl(&db, &project.id).unwrap()).unwrap();
        let before = state();
        let mut node = node_draft("Node");
        node.chapter_id = Some(keep.clone());
        node.scene_id = Some(source_scene.clone());
        assert!(matches!(character_arc_node_save_impl(&db, &project.id, &arc.id, None, node.clone()), Err(AppError::Validation(_))));
        let mut stage = stage_draft("Stage", true);
        stage.chapter_id = Some(keep.clone());
        stage.scene_id = Some(source_scene.clone());
        assert!(matches!(relation_stage_save_impl(&db, &project.id, &relation.id, None, stage.clone()), Err(AppError::Validation(_))));
        assert_eq!(state(), before);
        node.chapter_id = Some(source.clone());
        stage.chapter_id = Some(source.clone());
        let saved_node = character_arc_node_save_impl(&db, &project.id, &arc.id, None, node).unwrap();
        let saved_stage = relation_stage_save_impl(&db, &project.id, &relation.id, None, stage).unwrap();
        let mut scene_only = node_draft("Scene only");
        scene_only.scene_id = Some(source_scene.clone());
        assert!(character_arc_node_save_impl(&db, &project.id, &arc.id, None, scene_only).is_ok());
        novel_chapter_save_content_impl(&db, &keep, "first manuscript".into()).unwrap();
        novel_chapter_save_content_impl(&db, &source, "second manuscript".into()).unwrap();
        let merge = NovelChapterMergeInput { target_chapter_id: keep.clone(), source_chapter_id: source.clone() };
        let preview = novel_chapter_merge_preview_impl(&db, &project.id, merge.clone()).unwrap();
        novel_chapter_merge_apply_impl(&db, &project.id, merge, &preview.preview_hash).unwrap();
        let moved = character_arc_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(moved.nodes.iter().find(|item| item.id == saved_node.id).unwrap().chapter_id.as_deref(), Some(keep.as_str()));
        assert_eq!(moved.relation_stages.iter().find(|item| item.id == saved_stage.id).unwrap().chapter_id.as_deref(), Some(keep.as_str()));
        let before = state();
        let mut retired = node_draft("No retired position");
        retired.chapter_id = Some(source.clone());
        assert!(character_arc_node_save_impl(&db, &project.id, &arc.id, None, retired).is_err());
        let mut retired_stage = stage_draft("No retired position", true);
        retired_stage.chapter_id = Some(source.clone());
        assert!(relation_stage_save_impl(&db, &project.id, &relation.id, None, retired_stage).is_err());
        assert_eq!(state(), before);
        assert!(story_thread_links_set_impl(&db, &project.id, &thread.id, vec![link("setup", "chapter", &source)]).is_err());
        assert_eq!(story_thread_links_set_impl(&db, &project.id, &thread.id, vec![link("setup", "chapter", &keep)]).unwrap().len(), 1);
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

mod snapshots;
pub use snapshots::*;

mod arc_outline_references;
use arc_outline_references::ensure_outline_node;
pub use arc_outline_references::{capture_arc_outline_references, finish_arc_outline_references};

mod event_reference_versions;
use event_reference_versions::ensure_timeline_event;
pub use event_reference_versions::{
    capture_event_reference_versions, finish_event_reference_versions,
};

pub(crate) mod scene_reference_versions;
use scene_reference_versions::ensure_scene;
pub use scene_reference_versions::{
    capture_scene_reference_versions, finish_scene_reference_versions,
};
