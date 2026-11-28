//! 小说工作空间 v1.1 Phase 2：故事时间线事件 + 场景规划（v103）。
//!
//! ## 边界
//! - **故事时间**（`novel_timeline_events`）记录世界内发生顺序，不存正文。
//! - **叙事呈现**（`novel_event_presentations`）独立记录读者在哪个章节/场景、
//!   按什么顺序获知事件；不得把叙事顺序写回事件时间字段。
//! - **场景规划**（`novel_scene_plans`）只是章节内的计划单位，正文仍在
//!   `novel_chapters.content`；第一阶段不保存字符 offset。
//! - 所有多态关联写独立关联行并由命令层校验归属，不把实体塞进无校验 JSON。
//!
//! ## 兼容
//! v103 只追加表/索引/延迟外键；不修改 v58/v59/v95/v102 已发布迁移。
//! 直接删除带相对锚点的事件会被拒绝，避免锚点静默丢失；项目删除仍由外键级联。

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::State;

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

pub const MIGRATION_103: (i64, &'static str) = (
    103,
    r#"
-- 复合外键前置索引：让场景/呈现引用章节时同时锁定 project_id。
CREATE UNIQUE INDEX IF NOT EXISTS uq_novel_chapters_id_project
  ON novel_chapters(id, project_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_novel_characters_id_project
  ON novel_characters(id, project_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_novel_worldview_id_project
  ON novel_worldview_entries(id, project_id);

-- 场景规划：章节内的计划单位；正文仍在 novel_chapters.content。
-- chapter_id + project_id 复合外键保证场景不能挂到其他项目的章节。
CREATE TABLE novel_scene_plans (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
  scene_goal TEXT NOT NULL DEFAULT '',
  conflict TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT '',
  pov_character_id TEXT REFERENCES novel_characters(id) ON DELETE SET NULL,
  location_id TEXT REFERENCES novel_worldview_entries(id) ON DELETE SET NULL,
  story_time_ref TEXT NOT NULL DEFAULT '',
  target_word_count INTEGER NOT NULL DEFAULT 0 CHECK (target_word_count >= 0 AND target_word_count <= 100000),
  emotional_start TEXT NOT NULL DEFAULT '',
  emotional_end TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'drafting', 'written', 'revised', 'cut')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  FOREIGN KEY (chapter_id, project_id)
    REFERENCES novel_chapters(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_scene_plans_chapter
  ON novel_scene_plans(project_id, chapter_id, sort_order, created_at);
CREATE INDEX idx_novel_scene_plans_character
  ON novel_scene_plans(project_id, pov_character_id);
CREATE INDEX idx_novel_scene_plans_location
  ON novel_scene_plans(project_id, location_id);

-- 故事时间线事件：四种 time_kind；不强制精确日期。
-- 相对锚点使用延迟外键，备份恢复时整表插入后再统一校验；命令层阻止删除仍有
-- 依赖锚点的事件，因此不会静默把相对时间变成未知。
CREATE TABLE novel_timeline_events (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  time_kind TEXT NOT NULL DEFAULT 'unknown'
    CHECK (time_kind IN ('absolute', 'relative', 'interval', 'unknown')),
  start_value TEXT NOT NULL DEFAULT '',
  end_value TEXT NOT NULL DEFAULT '',
  time_precision TEXT NOT NULL DEFAULT 'unknown'
    CHECK (time_precision IN ('instant', 'minute', 'hour', 'day', 'month', 'year', 'era', 'unknown')),
  calendar_ref TEXT NOT NULL DEFAULT '',
  relative_anchor_event_id TEXT,
  relative_offset TEXT NOT NULL DEFAULT '',
  location_id TEXT REFERENCES novel_worldview_entries(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'confirmed', 'disputed', 'cancelled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  FOREIGN KEY (relative_anchor_event_id)
    REFERENCES novel_timeline_events(id)
    ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX idx_novel_timeline_events_project
  ON novel_timeline_events(project_id, updated_at DESC);
CREATE INDEX idx_novel_timeline_events_kind
  ON novel_timeline_events(project_id, time_kind, time_precision);
CREATE INDEX idx_novel_timeline_events_anchor
  ON novel_timeline_events(relative_anchor_event_id);

-- 事件参与者/地点/势力/物品/剧情线/大纲节点关联；entity_id 多态，归属命令层校验。
CREATE TABLE novel_timeline_event_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('character', 'worldview', 'plotline', 'outline_node')),
  entity_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, event_id, entity_type, entity_id),
  FOREIGN KEY (event_id, project_id)
    REFERENCES novel_timeline_events(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_event_links_entity
  ON novel_timeline_event_links(project_id, entity_type, entity_id);

-- 事件关系：时间顺序与因果关系分离；hard_constraint 参与顺序环校验。
CREATE TABLE novel_timeline_event_relations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  from_event_id TEXT NOT NULL,
  to_event_id TEXT NOT NULL,
  relation_type TEXT NOT NULL
    CHECK (relation_type IN ('before', 'after', 'overlaps', 'starts_with', 'ends_with',
                             'causes', 'caused_by', 'depends_on', 'same_period')),
  hard_constraint INTEGER NOT NULL DEFAULT 0 CHECK (hard_constraint IN (0, 1)),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (from_event_id <> to_event_id),
  UNIQUE (project_id, from_event_id, to_event_id, relation_type),
  FOREIGN KEY (from_event_id, project_id)
    REFERENCES novel_timeline_events(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (to_event_id, project_id)
    REFERENCES novel_timeline_events(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_event_relations_from
  ON novel_timeline_event_relations(project_id, from_event_id, relation_type);
CREATE INDEX idx_novel_event_relations_to
  ON novel_timeline_event_relations(project_id, to_event_id, relation_type);

-- 叙事呈现：读者接触顺序与故事时间完全独立；scene 可空（章节级呈现）。
CREATE TABLE novel_event_presentations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  scene_id TEXT REFERENCES novel_scene_plans(id) ON DELETE SET NULL,
  presentation_order INTEGER NOT NULL DEFAULT 0
    CHECK (presentation_order >= 0 AND presentation_order <= 1000000),
  presentation_mode TEXT NOT NULL DEFAULT 'present'
    CHECK (presentation_mode IN ('present', 'flashback', 'foreshadow', 'report', 'dream', 'retelling')),
  disclosure_level TEXT NOT NULL DEFAULT 'full'
    CHECK (disclosure_level IN ('hint', 'partial', 'full')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (event_id, project_id)
    REFERENCES novel_timeline_events(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id, project_id)
    REFERENCES novel_chapters(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_event_presentations_chapter
  ON novel_event_presentations(project_id, chapter_id, presentation_order, created_at);
CREATE INDEX idx_novel_event_presentations_event
  ON novel_event_presentations(project_id, event_id, presentation_order);

-- 场景关联：参与人物 / 剧情线 / 大纲 Beat / 时间事件；地点用主表 location_id。
CREATE TABLE novel_scene_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL,
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('character', 'plotline', 'outline_node', 'timeline_event')),
  entity_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, scene_id, entity_type, entity_id),
  FOREIGN KEY (scene_id, project_id)
    REFERENCES novel_scene_plans(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_scene_links_entity
  ON novel_scene_links(project_id, entity_type, entity_id);
"#,
);

pub const TIME_KINDS: &[&str] = &["absolute", "relative", "interval", "unknown"];
pub const TIME_PRECISIONS: &[&str] = &[
    "instant", "minute", "hour", "day", "month", "year", "era", "unknown",
];
pub const EVENT_STATUSES: &[&str] = &["planned", "confirmed", "disputed", "cancelled"];
pub const RELATION_TYPES: &[&str] = &[
    "before",
    "after",
    "overlaps",
    "starts_with",
    "ends_with",
    "causes",
    "caused_by",
    "depends_on",
    "same_period",
];
pub const PRESENTATION_MODES: &[&str] = &[
    "present",
    "flashback",
    "foreshadow",
    "report",
    "dream",
    "retelling",
];
pub const DISCLOSURE_LEVELS: &[&str] = &["hint", "partial", "full"];
pub const SCENE_STATUSES: &[&str] = &["planned", "drafting", "written", "revised", "cut"];
pub const EVENT_LINK_ENTITY_TYPES: &[&str] =
    &["character", "worldview", "plotline", "outline_node"];
pub const SCENE_LINK_ENTITY_TYPES: &[&str] =
    &["character", "plotline", "outline_node", "timeline_event"];

const MAX_TITLE_CHARS: usize = 160;
const MAX_SHORT_CHARS: usize = 160;
const MAX_SUMMARY_CHARS: usize = 4000;
const MAX_LONG_TEXT_CHARS: usize = 2000;
const MAX_NOTE_CHARS: usize = 1000;
const MAX_CALENDAR_CHARS: usize = 120;
const MAX_EMOTION_CHARS: usize = 160;
const MAX_LINKS: usize = 50;
const MAX_SCENES_PER_CHAPTER: usize = 300;
const MAX_SORT_ORDER: i64 = 1_000_000;

// ── 数据结构 ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelTimelineEvent {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub summary: String,
    pub time_kind: String,
    pub start_value: String,
    pub end_value: String,
    pub time_precision: String,
    pub calendar_ref: String,
    pub relative_anchor_event_id: Option<String>,
    pub relative_offset: String,
    pub location_id: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelTimelineEventDraft {
    pub title: String,
    pub summary: String,
    pub time_kind: String,
    pub start_value: String,
    pub end_value: String,
    pub time_precision: String,
    pub calendar_ref: String,
    pub relative_anchor_event_id: Option<String>,
    pub relative_offset: String,
    pub location_id: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelTimelineRelation {
    pub id: String,
    pub project_id: String,
    pub from_event_id: String,
    pub to_event_id: String,
    pub relation_type: String,
    pub hard_constraint: bool,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelTimelineRelationDraft {
    pub from_event_id: String,
    pub to_event_id: String,
    pub relation_type: String,
    pub hard_constraint: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelEventLink {
    pub id: String,
    pub project_id: String,
    pub event_id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub role: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelEventLinkDraft {
    pub entity_type: String,
    pub entity_id: String,
    pub role: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelEventPresentation {
    pub id: String,
    pub project_id: String,
    pub event_id: String,
    pub chapter_id: String,
    pub scene_id: Option<String>,
    pub presentation_order: i64,
    pub presentation_mode: String,
    pub disclosure_level: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelEventPresentationDraft {
    pub event_id: String,
    pub chapter_id: String,
    pub scene_id: Option<String>,
    pub presentation_order: i64,
    pub presentation_mode: String,
    pub disclosure_level: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelTimelineSnapshot {
    pub events: Vec<NovelTimelineEvent>,
    pub relations: Vec<NovelTimelineRelation>,
    pub presentations: Vec<NovelEventPresentation>,
    pub event_links: Vec<NovelEventLink>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelScenePlan {
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub title: String,
    pub summary: String,
    pub sort_order: i64,
    pub scene_goal: String,
    pub conflict: String,
    pub outcome: String,
    pub pov_character_id: Option<String>,
    pub location_id: Option<String>,
    pub story_time_ref: String,
    pub target_word_count: i64,
    pub emotional_start: String,
    pub emotional_end: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelScenePlanDraft {
    pub chapter_id: String,
    pub title: String,
    pub summary: String,
    pub sort_order: i64,
    pub scene_goal: String,
    pub conflict: String,
    pub outcome: String,
    pub pov_character_id: Option<String>,
    pub location_id: Option<String>,
    pub story_time_ref: String,
    pub target_word_count: i64,
    pub emotional_start: String,
    pub emotional_end: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSceneLink {
    pub id: String,
    pub project_id: String,
    pub scene_id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub role: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSceneLinkDraft {
    pub entity_type: String,
    pub entity_id: String,
    pub role: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelScenePlanningSnapshot {
    pub scenes: Vec<NovelScenePlan>,
    pub links: Vec<NovelSceneLink>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NovelTimelineSceneOk {
    pub ok: bool,
}

// ── 通用校验 ────────────────────────────────────────────────────────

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
            "项目已归档，时间线与场景规划只读；恢复为进行中后才能修改".into(),
        ));
    }
    Ok(())
}

fn ensure_chapter(conn: &Connection, project_id: &str, chapter_id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_chapters WHERE id = ?1 AND project_id = ?2)",
        params![chapter_id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("章节不属于当前小说项目".into()))
    }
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

fn ensure_worldview(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_worldview_entries WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("世界观条目不属于当前小说项目".into()))
    }
}

/// role='worldview_history' 的语义校验：目标必须是 kind='event' 的世界观历史事件。
/// 调用前已由 `ensure_worldview` 确认条目存在且同项目；此处只区分 kind 不匹配，
/// 错误文案与「条目不存在 / 跨项目」分开。
fn ensure_worldview_history_event(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<()> {
    let kind: Option<String> = conn
        .query_row(
            "SELECT kind FROM novel_worldview_entries WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
            |r| r.get(0),
        )
        .optional()?;
    match kind {
        Some(kind) if kind == "event" => Ok(()),
        _ => Err(AppError::Validation(
            "role='worldview_history' 只能关联世界观历史事件（kind=event）".into(),
        )),
    }
}

fn ensure_location(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_worldview_entries
                       WHERE id = ?1 AND project_id = ?2 AND kind = 'location')",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation(
            "地点必须是当前项目中的 location 条目".into(),
        ))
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

fn ensure_timeline_event(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_timeline_events WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("时间线事件不属于当前小说项目".into()))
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

fn validate_event_draft(
    conn: &Connection,
    project_id: &str,
    id: Option<&str>,
    draft: &NovelTimelineEventDraft,
) -> AppResult<(
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    Option<String>,
    String,
)> {
    let title = validate_text(&draft.title, "事件标题", MAX_TITLE_CHARS, false)?;
    let summary = validate_text(&draft.summary, "事件摘要", MAX_SUMMARY_CHARS, true)?;
    let time_kind = validate_enum(&draft.time_kind, "时间类型", TIME_KINDS)?;
    let time_precision = validate_enum(&draft.time_precision, "时间精度", TIME_PRECISIONS)?;
    let start_value = validate_text(&draft.start_value, "起始时间", MAX_SHORT_CHARS, true)?;
    let end_value = validate_text(&draft.end_value, "结束时间", MAX_SHORT_CHARS, true)?;
    let calendar_ref = validate_text(&draft.calendar_ref, "历法", MAX_CALENDAR_CHARS, true)?;
    let relative_offset = validate_text(&draft.relative_offset, "相对偏移", MAX_SHORT_CHARS, true)?;
    let status = validate_enum(&draft.status, "事件状态", EVENT_STATUSES)?;
    let anchor = normalize_optional_id(draft.relative_anchor_event_id.clone());
    let location = normalize_optional_id(draft.location_id.clone());

    match time_kind.as_str() {
        "absolute" => {
            if start_value.is_empty() {
                return Err(AppError::Validation("绝对时间必须填写起始时间".into()));
            }
            if time_precision == "unknown" {
                return Err(AppError::Validation(
                    "绝对时间必须选择有效的时间精度".into(),
                ));
            }
        }
        "interval" => {
            if start_value.is_empty() || end_value.is_empty() {
                return Err(AppError::Validation(
                    "区间时间必须同时填写开始与结束".into(),
                ));
            }
        }
        "relative" => {
            if anchor.is_none() {
                return Err(AppError::Validation("相对时间必须选择锚点事件".into()));
            }
            if relative_offset.is_empty() {
                return Err(AppError::Validation("相对时间必须填写相对偏移".into()));
            }
            if time_precision == "unknown" {
                return Err(AppError::Validation(
                    "相对时间必须选择有效的时间精度".into(),
                ));
            }
        }
        "unknown" => {
            if !start_value.is_empty()
                || !end_value.is_empty()
                || anchor.is_some()
                || !relative_offset.is_empty()
            {
                return Err(AppError::Validation(
                    "未知时间不应填写时间值、锚点或偏移".into(),
                ));
            }
        }
        _ => {}
    }

    if let Some(anchor_id) = anchor.as_deref() {
        if Some(anchor_id) == id {
            return Err(AppError::Validation("事件不能以自己为相对锚点".into()));
        }
        ensure_timeline_event(conn, project_id, anchor_id)?;
        ensure_anchor_chain_acyclic(conn, project_id, id, anchor_id)?;
    }
    if let Some(location_id) = location.as_deref() {
        ensure_location(conn, project_id, location_id)?;
    }

    Ok((
        title,
        summary,
        time_kind,
        start_value,
        end_value,
        time_precision,
        calendar_ref,
        anchor,
        relative_offset,
        location,
        status,
    ))
}

fn ensure_anchor_chain_acyclic(
    conn: &Connection,
    project_id: &str,
    current_id: Option<&str>,
    first_anchor: &str,
) -> AppResult<()> {
    let Some(current_id) = current_id else {
        return Ok(());
    };
    let mut cursor = Some(first_anchor.to_string());
    let mut steps = 0usize;
    while let Some(event_id) = cursor {
        if event_id == current_id {
            return Err(AppError::Validation(
                "相对时间锚点形成循环，请调整锚点链".into(),
            ));
        }
        steps += 1;
        if steps > 500 {
            return Err(AppError::Validation("相对时间锚点链超过 500 层".into()));
        }
        cursor = conn
            .query_row(
                "SELECT relative_anchor_event_id FROM novel_timeline_events
                 WHERE id = ?1 AND project_id = ?2",
                params![event_id, project_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    }
    Ok(())
}

/// 顺序型硬关系归一为「较早 → 较晚」的有向边；因果/重叠关系不参与顺序环。
fn temporal_edge(
    from_event: &str,
    to_event: &str,
    relation_type: &str,
) -> Option<(String, String)> {
    match relation_type {
        "before" | "starts_with" | "ends_with" | "depends_on" => {
            Some((from_event.to_string(), to_event.to_string()))
        }
        "after" => Some((to_event.to_string(), from_event.to_string())),
        _ => None,
    }
}

fn has_cycle(edges: &[(String, String)]) -> bool {
    let mut graph: HashMap<&str, Vec<&str>> = HashMap::new();
    for (from, to) in edges {
        graph.entry(from.as_str()).or_default().push(to.as_str());
    }
    fn dfs<'a>(
        node: &'a str,
        graph: &HashMap<&'a str, Vec<&'a str>>,
        visiting: &mut Vec<&'a str>,
        done: &mut Vec<&'a str>,
    ) -> bool {
        if visiting.contains(&node) {
            return true;
        }
        if done.contains(&node) {
            return false;
        }
        visiting.push(node);
        if let Some(next) = graph.get(node) {
            for item in next {
                if dfs(item, graph, visiting, done) {
                    return true;
                }
            }
        }
        visiting.pop();
        done.push(node);
        false
    }
    let mut done = Vec::new();
    for node in graph.keys().copied() {
        let mut visiting = Vec::new();
        if dfs(node, &graph, &mut visiting, &mut done) {
            return true;
        }
    }
    false
}

fn ensure_relation_no_cycle(
    conn: &Connection,
    project_id: &str,
    candidate: Option<(&str, &str, &str)>,
) -> AppResult<()> {
    let mut edges: Vec<(String, String)> = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT from_event_id, to_event_id, relation_type
         FROM novel_timeline_event_relations
         WHERE project_id = ?1 AND hard_constraint = 1",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    for row in rows {
        let (from, to, kind) = row?;
        if let Some(edge) = temporal_edge(&from, &to, &kind) {
            edges.push(edge);
        }
    }
    if let Some((from, to, kind)) = candidate {
        if let Some(edge) = temporal_edge(from, to, kind) {
            edges.push(edge);
        }
    }
    if has_cycle(&edges) {
        Err(AppError::Validation(
            "硬时间关系形成循环；请改为软约束或调整关系方向".into(),
        ))
    } else {
        Ok(())
    }
}

// ── 读取 ────────────────────────────────────────────────────────────

fn map_event(r: &Row<'_>) -> rusqlite::Result<NovelTimelineEvent> {
    Ok(NovelTimelineEvent {
        id: r.get(0)?,
        project_id: r.get(1)?,
        title: r.get(2)?,
        summary: r.get(3)?,
        time_kind: r.get(4)?,
        start_value: r.get(5)?,
        end_value: r.get(6)?,
        time_precision: r.get(7)?,
        calendar_ref: r.get(8)?,
        relative_anchor_event_id: r.get(9)?,
        relative_offset: r.get(10)?,
        location_id: r.get(11)?,
        status: r.get(12)?,
        created_at: r.get(13)?,
        updated_at: r.get(14)?,
    })
}

fn read_event(conn: &Connection, project_id: &str, id: &str) -> AppResult<NovelTimelineEvent> {
    conn.query_row(
        "SELECT id, project_id, title, summary, time_kind, start_value, end_value,
                time_precision, calendar_ref, relative_anchor_event_id, relative_offset,
                location_id, status, created_at, updated_at
         FROM novel_timeline_events WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
        map_event,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("时间线事件不存在".into()))
}

fn read_events(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelTimelineEvent>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, title, summary, time_kind, start_value, end_value,
                time_precision, calendar_ref, relative_anchor_event_id, relative_offset,
                location_id, status, created_at, updated_at
         FROM novel_timeline_events WHERE project_id = ?1
         ORDER BY updated_at DESC, created_at DESC, id",
    )?;
    let rows = stmt.query_map(params![project_id], map_event)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn read_relations(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelTimelineRelation>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, from_event_id, to_event_id, relation_type,
                hard_constraint, note, created_at, updated_at
         FROM novel_timeline_event_relations WHERE project_id = ?1
         ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(NovelTimelineRelation {
            id: r.get(0)?,
            project_id: r.get(1)?,
            from_event_id: r.get(2)?,
            to_event_id: r.get(3)?,
            relation_type: r.get(4)?,
            hard_constraint: r.get::<_, i64>(5)? != 0,
            note: r.get(6)?,
            created_at: r.get(7)?,
            updated_at: r.get(8)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn read_presentations(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelEventPresentation>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, event_id, chapter_id, scene_id, presentation_order,
                presentation_mode, disclosure_level, note, created_at, updated_at
         FROM novel_event_presentations WHERE project_id = ?1
         ORDER BY chapter_id, presentation_order, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(NovelEventPresentation {
            id: r.get(0)?,
            project_id: r.get(1)?,
            event_id: r.get(2)?,
            chapter_id: r.get(3)?,
            scene_id: r.get(4)?,
            presentation_order: r.get(5)?,
            presentation_mode: r.get(6)?,
            disclosure_level: r.get(7)?,
            note: r.get(8)?,
            created_at: r.get(9)?,
            updated_at: r.get(10)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn read_event_links(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelEventLink>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, event_id, entity_type, entity_id, role, note, created_at
         FROM novel_timeline_event_links WHERE project_id = ?1
         ORDER BY event_id, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(NovelEventLink {
            id: r.get(0)?,
            project_id: r.get(1)?,
            event_id: r.get(2)?,
            entity_type: r.get(3)?,
            entity_id: r.get(4)?,
            role: r.get(5)?,
            note: r.get(6)?,
            created_at: r.get(7)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn timeline_snapshot_impl(db: &Db, project_id: &str) -> AppResult<NovelTimelineSnapshot> {
    let project_id = project_id.trim();
    db.with_conn(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        Ok(NovelTimelineSnapshot {
            events: read_events(conn, project_id)?,
            relations: read_relations(conn, project_id)?,
            presentations: read_presentations(conn, project_id)?,
            event_links: read_event_links(conn, project_id)?,
        })
    })
}

// ── 时间线事件写入 ──────────────────────────────────────────────────

pub fn timeline_event_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelTimelineEventDraft,
) -> AppResult<NovelTimelineEvent> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let id = normalize_optional_id(id);
    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        if let Some(existing) = id.as_deref() {
            ensure_timeline_event(conn, &project_id, existing)?;
        }
        let (
            title,
            summary,
            time_kind,
            start_value,
            end_value,
            time_precision,
            calendar_ref,
            anchor,
            relative_offset,
            location,
            status,
        ) = validate_event_draft(conn, &project_id, id.as_deref(), &draft)?;
        let now = now_iso();
        if let Some(existing) = id {
            let changed = conn.execute(
                "UPDATE novel_timeline_events SET title = ?1, summary = ?2, time_kind = ?3,
                    start_value = ?4, end_value = ?5, time_precision = ?6, calendar_ref = ?7,
                    relative_anchor_event_id = ?8, relative_offset = ?9, location_id = ?10,
                    status = ?11, updated_at = ?12
                 WHERE id = ?13 AND project_id = ?14",
                params![
                    title,
                    summary,
                    time_kind,
                    start_value,
                    end_value,
                    time_precision,
                    calendar_ref,
                    anchor,
                    relative_offset,
                    location,
                    status,
                    now,
                    existing,
                    project_id
                ],
            )?;
            if changed == 0 {
                return Err(AppError::NotFound("时间线事件不存在".into()));
            }
            Ok(existing)
        } else {
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO novel_timeline_events
                    (id, project_id, title, summary, time_kind, start_value, end_value,
                     time_precision, calendar_ref, relative_anchor_event_id, relative_offset,
                     location_id, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
                params![
                    new_id,
                    project_id,
                    title,
                    summary,
                    time_kind,
                    start_value,
                    end_value,
                    time_precision,
                    calendar_ref,
                    anchor,
                    relative_offset,
                    location,
                    status,
                    now
                ],
            )?;
            Ok(new_id)
        }
    })?;
    db.with_conn(|conn| read_event(conn, &project_id, &saved_id))
}

pub fn timeline_event_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    let project_id = project_id.trim();
    let id = id.trim();
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        ensure_timeline_event(conn, project_id, id)?;
        let dependents: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_timeline_events
             WHERE project_id = ?1 AND relative_anchor_event_id = ?2",
            params![project_id, id],
            |r| r.get(0),
        )?;
        if dependents > 0 {
            return Err(AppError::Validation(format!(
                "仍有 {dependents} 个相对时间事件以它为锚点；请先改锚点，不能直接删除"
            )));
        }
        conn.execute(
            "DELETE FROM novel_timeline_events WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        Ok(())
    })
}

pub fn timeline_relation_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelTimelineRelationDraft,
) -> AppResult<NovelTimelineRelation> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let id = normalize_optional_id(id);
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        let from_event_id = draft.from_event_id.trim().to_string();
        let to_event_id = draft.to_event_id.trim().to_string();
        if from_event_id.is_empty() || to_event_id.is_empty() {
            return Err(AppError::Validation("关系两端事件不能为空".into()));
        }
        if from_event_id == to_event_id {
            return Err(AppError::Validation("事件不能与自己建立关系".into()));
        }
        ensure_timeline_event(conn, &project_id, &from_event_id)?;
        ensure_timeline_event(conn, &project_id, &to_event_id)?;
        let relation_type = validate_enum(&draft.relation_type, "关系类型", RELATION_TYPES)?;
        let note = validate_text(&draft.note, "关系备注", MAX_NOTE_CHARS, true)?;
        let duplicate: bool = conn.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM novel_timeline_event_relations
                WHERE project_id = ?1 AND from_event_id = ?2 AND to_event_id = ?3
                  AND relation_type = ?4 AND id <> ?5
             )",
            params![
                project_id,
                from_event_id,
                to_event_id,
                relation_type,
                id.clone().unwrap_or_default()
            ],
            |r| r.get(0),
        )?;
        if duplicate {
            return Err(AppError::Validation("相同事件关系已存在".into()));
        }
        if draft.hard_constraint {
            ensure_relation_no_cycle(
                conn,
                &project_id,
                Some((&from_event_id, &to_event_id, &relation_type)),
            )?;
        }
        let now = now_iso();
        let saved_id = if let Some(existing) = id {
            let changed = conn.execute(
                "UPDATE novel_timeline_event_relations
                 SET from_event_id = ?1, to_event_id = ?2, relation_type = ?3,
                     hard_constraint = ?4, note = ?5, updated_at = ?6
                 WHERE id = ?7 AND project_id = ?8",
                params![
                    from_event_id,
                    to_event_id,
                    relation_type,
                    if draft.hard_constraint { 1 } else { 0 },
                    note,
                    now,
                    existing,
                    project_id
                ],
            )?;
            if changed == 0 {
                return Err(AppError::NotFound("事件关系不存在".into()));
            }
            existing
        } else {
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO novel_timeline_event_relations
                    (id, project_id, from_event_id, to_event_id, relation_type,
                     hard_constraint, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                params![
                    new_id,
                    project_id,
                    from_event_id,
                    to_event_id,
                    relation_type,
                    if draft.hard_constraint { 1 } else { 0 },
                    note,
                    now
                ],
            )?;
            new_id
        };
        conn.query_row(
            "SELECT id, project_id, from_event_id, to_event_id, relation_type,
                    hard_constraint, note, created_at, updated_at
             FROM novel_timeline_event_relations WHERE id = ?1",
            params![saved_id],
            |r| {
                Ok(NovelTimelineRelation {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    from_event_id: r.get(2)?,
                    to_event_id: r.get(3)?,
                    relation_type: r.get(4)?,
                    hard_constraint: r.get::<_, i64>(5)? != 0,
                    note: r.get(6)?,
                    created_at: r.get(7)?,
                    updated_at: r.get(8)?,
                })
            },
        )
        .map_err(AppError::from)
    })
}

pub fn timeline_relation_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    let project_id = project_id.trim();
    let id = id.trim();
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let changed = conn.execute(
            "DELETE FROM novel_timeline_event_relations WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("事件关系不存在".into()));
        }
        Ok(())
    })
}

pub fn timeline_event_links_set_impl(
    db: &Db,
    project_id: &str,
    event_id: &str,
    links: Vec<NovelEventLinkDraft>,
) -> AppResult<Vec<NovelEventLink>> {
    let project_id = project_id.trim().to_string();
    let event_id = event_id.trim().to_string();
    if links.len() > MAX_LINKS {
        return Err(AppError::Validation(format!(
            "单个事件最多关联 {MAX_LINKS} 个对象"
        )));
    }
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_timeline_event(conn, &project_id, &event_id)?;
        let mut normalized = Vec::new();
        for draft in links {
            let entity_type =
                validate_enum(&draft.entity_type, "关联对象类型", EVENT_LINK_ENTITY_TYPES)?;
            let entity_id = validate_text(&draft.entity_id, "关联对象", 120, false)?;
            match entity_type.as_str() {
                "character" => ensure_character(conn, &project_id, &entity_id)?,
                "worldview" => {
                    ensure_worldview(conn, &project_id, &entity_id)?;
                    // worldview 保持通用关联：地点/势力/物品/能力/历史事件均可挂到事件上。
                    // 仅当 role 经 trim 后精确等于 "worldview_history"（大小写敏感，不做
                    // 大小写归一，因此 "WORLDVIEW_HISTORY" 等变体不命中本规则）时，才要求
                    // 目标 kind='event'；其余 role（空串、其它字面量及历史旧值）一律按通用
                    // 规则放行，本轮不新增禁止项。
                    if draft.role.trim() == "worldview_history" {
                        ensure_worldview_history_event(conn, &project_id, &entity_id)?;
                    }
                }
                "plotline" => ensure_plotline(conn, &project_id, &entity_id)?,
                "outline_node" => ensure_outline_node(conn, &project_id, &entity_id)?,
                _ => unreachable!(),
            }
            let role = validate_text(&draft.role, "关联角色", MAX_SHORT_CHARS, true)?;
            let note = validate_text(&draft.note, "关联备注", MAX_NOTE_CHARS, true)?;
            normalized.push((entity_type, entity_id, role, note));
        }
        conn.execute(
            "DELETE FROM novel_timeline_event_links WHERE project_id = ?1 AND event_id = ?2",
            params![project_id, event_id],
        )?;
        let now = now_iso();
        for (entity_type, entity_id, role, note) in normalized {
            conn.execute(
                "INSERT OR IGNORE INTO novel_timeline_event_links
                    (id, project_id, event_id, entity_type, entity_id, role, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    event_id,
                    entity_type,
                    entity_id,
                    role,
                    note,
                    now
                ],
            )?;
        }
        let mut stmt = conn.prepare(
            "SELECT id, project_id, event_id, entity_type, entity_id, role, note, created_at
             FROM novel_timeline_event_links WHERE project_id = ?1 AND event_id = ?2
             ORDER BY created_at, id",
        )?;
        let rows = stmt.query_map(params![project_id, event_id], |r| {
            Ok(NovelEventLink {
                id: r.get(0)?,
                project_id: r.get(1)?,
                event_id: r.get(2)?,
                entity_type: r.get(3)?,
                entity_id: r.get(4)?,
                role: r.get(5)?,
                note: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

pub fn event_presentation_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelEventPresentationDraft,
) -> AppResult<NovelEventPresentation> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let id = normalize_optional_id(id);
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        let event_id = draft.event_id.trim().to_string();
        let chapter_id = draft.chapter_id.trim().to_string();
        if event_id.is_empty() || chapter_id.is_empty() {
            return Err(AppError::Validation("叙事呈现必须指定事件与章节".into()));
        }
        ensure_timeline_event(conn, &project_id, &event_id)?;
        ensure_chapter(conn, &project_id, &chapter_id)?;
        if !(0..=MAX_SORT_ORDER).contains(&draft.presentation_order) {
            return Err(AppError::Validation(format!(
                "叙事顺序必须在 0 到 {MAX_SORT_ORDER} 之间"
            )));
        }
        let mode = validate_enum(&draft.presentation_mode, "呈现方式", PRESENTATION_MODES)?;
        let disclosure = validate_enum(&draft.disclosure_level, "披露程度", DISCLOSURE_LEVELS)?;
        let note = validate_text(&draft.note, "呈现备注", MAX_NOTE_CHARS, true)?;
        let scene_id = normalize_optional_id(draft.scene_id.clone());
        if let Some(scene) = scene_id.as_deref() {
            ensure_scene(conn, &project_id, scene)?;
            let scene_chapter: String = conn.query_row(
                "SELECT chapter_id FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2",
                params![scene, project_id],
                |r| r.get(0),
            )?;
            if scene_chapter != chapter_id {
                return Err(AppError::Validation(
                    "叙事呈现的场景必须属于所选章节".into(),
                ));
            }
        }
        let duplicate: bool = conn.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM novel_event_presentations
                WHERE project_id = ?1 AND event_id = ?2 AND chapter_id = ?3
                  AND COALESCE(scene_id, '') = ?4 AND id <> ?5
             )",
            params![
                project_id,
                event_id,
                chapter_id,
                scene_id.clone().unwrap_or_default(),
                id.clone().unwrap_or_default()
            ],
            |r| r.get(0),
        )?;
        if duplicate {
            return Err(AppError::Validation(
                "该事件在此章节/场景已有呈现记录".into(),
            ));
        }
        let now = now_iso();
        let saved_id = if let Some(existing) = id {
            let changed = conn.execute(
                "UPDATE novel_event_presentations
                 SET event_id = ?1, chapter_id = ?2, scene_id = ?3, presentation_order = ?4,
                     presentation_mode = ?5, disclosure_level = ?6, note = ?7, updated_at = ?8
                 WHERE id = ?9 AND project_id = ?10",
                params![
                    event_id,
                    chapter_id,
                    scene_id,
                    draft.presentation_order,
                    mode,
                    disclosure,
                    note,
                    now,
                    existing,
                    project_id
                ],
            )?;
            if changed == 0 {
                return Err(AppError::NotFound("叙事呈现记录不存在".into()));
            }
            existing
        } else {
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO novel_event_presentations
                    (id, project_id, event_id, chapter_id, scene_id, presentation_order,
                     presentation_mode, disclosure_level, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                params![
                    new_id,
                    project_id,
                    event_id,
                    chapter_id,
                    scene_id,
                    draft.presentation_order,
                    mode,
                    disclosure,
                    note,
                    now
                ],
            )?;
            new_id
        };
        conn.query_row(
            "SELECT id, project_id, event_id, chapter_id, scene_id, presentation_order,
                    presentation_mode, disclosure_level, note, created_at, updated_at
             FROM novel_event_presentations WHERE id = ?1",
            params![saved_id],
            |r| {
                Ok(NovelEventPresentation {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    event_id: r.get(2)?,
                    chapter_id: r.get(3)?,
                    scene_id: r.get(4)?,
                    presentation_order: r.get(5)?,
                    presentation_mode: r.get(6)?,
                    disclosure_level: r.get(7)?,
                    note: r.get(8)?,
                    created_at: r.get(9)?,
                    updated_at: r.get(10)?,
                })
            },
        )
        .map_err(AppError::from)
    })
}

pub fn event_presentation_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    let project_id = project_id.trim();
    let id = id.trim();
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let changed = conn.execute(
            "DELETE FROM novel_event_presentations WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("叙事呈现记录不存在".into()));
        }
        Ok(())
    })
}

// ── 场景规划 ────────────────────────────────────────────────────────

fn map_scene(r: &Row<'_>) -> rusqlite::Result<NovelScenePlan> {
    Ok(NovelScenePlan {
        id: r.get(0)?,
        project_id: r.get(1)?,
        chapter_id: r.get(2)?,
        title: r.get(3)?,
        summary: r.get(4)?,
        sort_order: r.get(5)?,
        scene_goal: r.get(6)?,
        conflict: r.get(7)?,
        outcome: r.get(8)?,
        pov_character_id: r.get(9)?,
        location_id: r.get(10)?,
        story_time_ref: r.get(11)?,
        target_word_count: r.get(12)?,
        emotional_start: r.get(13)?,
        emotional_end: r.get(14)?,
        status: r.get(15)?,
        created_at: r.get(16)?,
        updated_at: r.get(17)?,
    })
}

fn read_scene(conn: &Connection, project_id: &str, id: &str) -> AppResult<NovelScenePlan> {
    conn.query_row(
        "SELECT id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                conflict, outcome, pov_character_id, location_id, story_time_ref,
                target_word_count, emotional_start, emotional_end, status,
                created_at, updated_at
         FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
        map_scene,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("场景不存在".into()))
}

pub fn scene_planning_snapshot_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelScenePlanningSnapshot> {
    let project_id = project_id.trim();
    db.with_conn(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                    conflict, outcome, pov_character_id, location_id, story_time_ref,
                    target_word_count, emotional_start, emotional_end, status,
                    created_at, updated_at
             FROM novel_scene_plans WHERE project_id = ?1
             ORDER BY chapter_id, sort_order, created_at, id",
        )?;
        let rows = stmt.query_map(params![project_id], map_scene)?;
        let mut scenes = Vec::new();
        for row in rows {
            scenes.push(row?);
        }
        let mut links_stmt = conn.prepare(
            "SELECT id, project_id, scene_id, entity_type, entity_id, role, note, created_at
             FROM novel_scene_links WHERE project_id = ?1
             ORDER BY scene_id, created_at, id",
        )?;
        let links_rows = links_stmt.query_map(params![project_id], |r| {
            Ok(NovelSceneLink {
                id: r.get(0)?,
                project_id: r.get(1)?,
                scene_id: r.get(2)?,
                entity_type: r.get(3)?,
                entity_id: r.get(4)?,
                role: r.get(5)?,
                note: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?;
        let mut links = Vec::new();
        for row in links_rows {
            links.push(row?);
        }
        Ok(NovelScenePlanningSnapshot { scenes, links })
    })
}

pub fn scene_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelScenePlanDraft,
) -> AppResult<NovelScenePlan> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let id = normalize_optional_id(id);
    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        let chapter_id = validate_text(&draft.chapter_id, "章节", 120, false)?;
        ensure_chapter(conn, &project_id, &chapter_id)?;
        let title = validate_text(&draft.title, "场景标题", MAX_TITLE_CHARS, false)?;
        let summary = validate_text(&draft.summary, "场景摘要", MAX_SUMMARY_CHARS, true)?;
        let scene_goal = validate_text(&draft.scene_goal, "场景目的", MAX_LONG_TEXT_CHARS, true)?;
        let conflict = validate_text(&draft.conflict, "冲突", MAX_LONG_TEXT_CHARS, true)?;
        let outcome = validate_text(&draft.outcome, "结果", MAX_LONG_TEXT_CHARS, true)?;
        let story_time_ref =
            validate_text(&draft.story_time_ref, "故事时间说明", MAX_SHORT_CHARS, true)?;
        let emotional_start =
            validate_text(&draft.emotional_start, "起始情绪", MAX_EMOTION_CHARS, true)?;
        let emotional_end =
            validate_text(&draft.emotional_end, "结束情绪", MAX_EMOTION_CHARS, true)?;
        let status = validate_enum(&draft.status, "场景状态", SCENE_STATUSES)?;
        if !(0..=MAX_SORT_ORDER).contains(&draft.sort_order) {
            return Err(AppError::Validation(format!(
                "场景排序必须在 0 到 {MAX_SORT_ORDER} 之间"
            )));
        }
        if !(0..=100_000).contains(&draft.target_word_count) {
            return Err(AppError::Validation(
                "预计字数必须在 0 到 100000 之间".into(),
            ));
        }
        let pov = normalize_optional_id(draft.pov_character_id.clone());
        if let Some(character) = pov.as_deref() {
            ensure_character(conn, &project_id, character)?;
        }
        let location = normalize_optional_id(draft.location_id.clone());
        if let Some(place) = location.as_deref() {
            ensure_location(conn, &project_id, place)?;
        }
        if let Some(existing) = id.as_deref() {
            ensure_scene(conn, &project_id, existing)?;
        } else {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM novel_scene_plans WHERE project_id = ?1 AND chapter_id = ?2",
                params![project_id, chapter_id],
                |r| r.get(0),
            )?;
            if count >= MAX_SCENES_PER_CHAPTER as i64 {
                return Err(AppError::Validation(format!(
                    "单章场景规划最多 {MAX_SCENES_PER_CHAPTER} 个"
                )));
            }
        }
        let now = now_iso();
        if let Some(existing) = id {
            let changed = conn.execute(
                "UPDATE novel_scene_plans SET chapter_id = ?1, title = ?2, summary = ?3,
                    sort_order = ?4, scene_goal = ?5, conflict = ?6, outcome = ?7,
                    pov_character_id = ?8, location_id = ?9, story_time_ref = ?10,
                    target_word_count = ?11, emotional_start = ?12, emotional_end = ?13,
                    status = ?14, updated_at = ?15
                 WHERE id = ?16 AND project_id = ?17",
                params![
                    chapter_id,
                    title,
                    summary,
                    draft.sort_order,
                    scene_goal,
                    conflict,
                    outcome,
                    pov,
                    location,
                    story_time_ref,
                    draft.target_word_count,
                    emotional_start,
                    emotional_end,
                    status,
                    now,
                    existing,
                    project_id
                ],
            )?;
            if changed == 0 {
                return Err(AppError::NotFound("场景不存在".into()));
            }
            Ok(existing)
        } else {
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO novel_scene_plans
                    (id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                     conflict, outcome, pov_character_id, location_id, story_time_ref,
                     target_word_count, emotional_start, emotional_end, status,
                     created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?17)",
                params![
                    new_id,
                    project_id,
                    chapter_id,
                    title,
                    summary,
                    draft.sort_order,
                    scene_goal,
                    conflict,
                    outcome,
                    pov,
                    location,
                    story_time_ref,
                    draft.target_word_count,
                    emotional_start,
                    emotional_end,
                    status,
                    now
                ],
            )?;
            Ok(new_id)
        }
    })?;
    db.with_conn(|conn| read_scene(conn, &project_id, &saved_id))
}

pub fn scene_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    let project_id = project_id.trim();
    let id = id.trim();
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let changed = conn.execute(
            "DELETE FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("场景不存在".into()));
        }
        Ok(())
    })
}

pub fn scene_reorder_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<NovelScenePlan>> {
    let project_id = project_id.trim().to_string();
    let chapter_id = chapter_id.trim().to_string();
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_chapter(conn, &project_id, &chapter_id)?;
        let mut current: Vec<String> = Vec::new();
        let mut stmt = conn.prepare(
            "SELECT id FROM novel_scene_plans WHERE project_id = ?1 AND chapter_id = ?2
             ORDER BY sort_order, created_at, id",
        )?;
        let rows = stmt.query_map(params![project_id, chapter_id], |r| r.get(0))?;
        for row in rows {
            current.push(row?);
        }
        if ordered_ids.len() != current.len() || ordered_ids.iter().any(|id| !current.contains(id))
        {
            return Err(AppError::Validation(
                "场景排序必须覆盖本章全部场景且不能跨章节".into(),
            ));
        }
        for (index, id) in ordered_ids.iter().enumerate() {
            conn.execute(
                "UPDATE novel_scene_plans SET sort_order = ?1, updated_at = ?2
                 WHERE id = ?3 AND project_id = ?4 AND chapter_id = ?5",
                params![index as i64, now_iso(), id, project_id, chapter_id],
            )?;
        }
        let mut stmt = conn.prepare(
            "SELECT id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                    conflict, outcome, pov_character_id, location_id, story_time_ref,
                    target_word_count, emotional_start, emotional_end, status,
                    created_at, updated_at
             FROM novel_scene_plans WHERE project_id = ?1 AND chapter_id = ?2
             ORDER BY sort_order, created_at, id",
        )?;
        let rows = stmt.query_map(params![project_id, chapter_id], map_scene)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

pub fn scene_links_set_impl(
    db: &Db,
    project_id: &str,
    scene_id: &str,
    links: Vec<NovelSceneLinkDraft>,
) -> AppResult<Vec<NovelSceneLink>> {
    let project_id = project_id.trim().to_string();
    let scene_id = scene_id.trim().to_string();
    if links.len() > MAX_LINKS {
        return Err(AppError::Validation(format!(
            "单个场景最多关联 {MAX_LINKS} 个对象"
        )));
    }
    db.with_transaction(|conn| {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_scene(conn, &project_id, &scene_id)?;
        let mut normalized = Vec::new();
        for draft in links {
            let entity_type =
                validate_enum(&draft.entity_type, "关联对象类型", SCENE_LINK_ENTITY_TYPES)?;
            let entity_id = validate_text(&draft.entity_id, "关联对象", 120, false)?;
            match entity_type.as_str() {
                "character" => ensure_character(conn, &project_id, &entity_id)?,
                "plotline" => ensure_plotline(conn, &project_id, &entity_id)?,
                "outline_node" => ensure_outline_node(conn, &project_id, &entity_id)?,
                "timeline_event" => ensure_timeline_event(conn, &project_id, &entity_id)?,
                _ => unreachable!(),
            }
            let role = validate_text(&draft.role, "关联角色", MAX_SHORT_CHARS, true)?;
            let note = validate_text(&draft.note, "关联备注", MAX_NOTE_CHARS, true)?;
            normalized.push((entity_type, entity_id, role, note));
        }
        conn.execute(
            "DELETE FROM novel_scene_links WHERE project_id = ?1 AND scene_id = ?2",
            params![project_id, scene_id],
        )?;
        let now = now_iso();
        for (entity_type, entity_id, role, note) in normalized {
            conn.execute(
                "INSERT OR IGNORE INTO novel_scene_links
                    (id, project_id, scene_id, entity_type, entity_id, role, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    scene_id,
                    entity_type,
                    entity_id,
                    role,
                    note,
                    now
                ],
            )?;
        }
        let mut stmt = conn.prepare(
            "SELECT id, project_id, scene_id, entity_type, entity_id, role, note, created_at
             FROM novel_scene_links WHERE project_id = ?1 AND scene_id = ?2
             ORDER BY created_at, id",
        )?;
        let rows = stmt.query_map(params![project_id, scene_id], |r| {
            Ok(NovelSceneLink {
                id: r.get(0)?,
                project_id: r.get(1)?,
                scene_id: r.get(2)?,
                entity_type: r.get(3)?,
                entity_id: r.get(4)?,
                role: r.get(5)?,
                note: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 章节删除前的场景影响统计：供正文删除确认展示级联范围。
pub fn scene_chapter_impact_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<(i64, i64)> {
    let project_id = project_id.trim();
    let chapter_id = chapter_id.trim();
    db.with_conn(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let scenes: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_scene_plans
             WHERE project_id = ?1 AND chapter_id = ?2",
            params![project_id, chapter_id],
            |r| r.get(0),
        )?;
        let presentations: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_event_presentations
             WHERE project_id = ?1 AND chapter_id = ?2",
            params![project_id, chapter_id],
            |r| r.get(0),
        )?;
        Ok((scenes, presentations))
    })
}

// ── Tauri 薄包装 ────────────────────────────────────────────────────

#[tauri::command]
pub fn novel_timeline_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelTimelineSnapshot> {
    timeline_snapshot_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_timeline_event_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelTimelineEventDraft,
) -> AppResult<NovelTimelineEvent> {
    timeline_event_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_timeline_event_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelTimelineSceneOk> {
    timeline_event_delete_impl(&db, &project_id, &id)?;
    Ok(NovelTimelineSceneOk { ok: true })
}

#[tauri::command]
pub fn novel_timeline_relation_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelTimelineRelationDraft,
) -> AppResult<NovelTimelineRelation> {
    timeline_relation_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_timeline_relation_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelTimelineSceneOk> {
    timeline_relation_delete_impl(&db, &project_id, &id)?;
    Ok(NovelTimelineSceneOk { ok: true })
}

#[tauri::command]
pub fn novel_timeline_event_links_set(
    db: State<'_, Arc<Db>>,
    project_id: String,
    event_id: String,
    links: Vec<NovelEventLinkDraft>,
) -> AppResult<Vec<NovelEventLink>> {
    timeline_event_links_set_impl(&db, &project_id, &event_id, links)
}

#[tauri::command]
pub fn novel_event_presentation_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelEventPresentationDraft,
) -> AppResult<NovelEventPresentation> {
    event_presentation_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_event_presentation_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelTimelineSceneOk> {
    event_presentation_delete_impl(&db, &project_id, &id)?;
    Ok(NovelTimelineSceneOk { ok: true })
}

#[tauri::command]
pub fn novel_scene_planning_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelScenePlanningSnapshot> {
    scene_planning_snapshot_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_scene_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelScenePlanDraft,
) -> AppResult<NovelScenePlan> {
    scene_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_scene_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelTimelineSceneOk> {
    scene_delete_impl(&db, &project_id, &id)?;
    Ok(NovelTimelineSceneOk { ok: true })
}

#[tauri::command]
pub fn novel_scene_reorder(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<NovelScenePlan>> {
    scene_reorder_impl(&db, &project_id, &chapter_id, ordered_ids)
}

#[tauri::command]
pub fn novel_scene_links_set(
    db: State<'_, Arc<Db>>,
    project_id: String,
    scene_id: String,
    links: Vec<NovelSceneLinkDraft>,
) -> AppResult<Vec<NovelSceneLink>> {
    scene_links_set_impl(&db, &project_id, &scene_id, links)
}

#[tauri::command]
pub fn novel_scene_chapter_impact(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
) -> AppResult<(i64, i64)> {
    scene_chapter_impact_impl(&db, &project_id, &chapter_id)
}

// ── 自测 ────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::novel_story_planning::{
        outline_node_save_impl, plotline_save_impl, NovelOutlineNodeDraft, NovelPlotlineDraft,
    };
    use crate::commands::project_workspace::{
        novel_chapter_save_impl, novel_volume_save_impl, workspace_project_save_impl,
        workspace_project_set_status_impl, WorkspaceProject,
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

    fn insert_location(db: &Db, project_id: &str, id: &str, name: &str) {
        insert_worldview(db, project_id, id, "location", name);
    }

    fn insert_worldview(db: &Db, project_id: &str, id: &str, kind: &str, name: &str) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_worldview_entries
                    (id, project_id, kind, name, description, tags, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, '', '[]', 0, ?5, ?5)",
                params![id, project_id, kind, name, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    fn event_draft(title: &str, kind: &str) -> NovelTimelineEventDraft {
        match kind {
            "absolute" => NovelTimelineEventDraft {
                title: title.to_string(),
                summary: String::new(),
                time_kind: "absolute".into(),
                start_value: "第三纪元 302 年".into(),
                end_value: String::new(),
                time_precision: "year".into(),
                calendar_ref: "王国历".into(),
                relative_anchor_event_id: None,
                relative_offset: String::new(),
                location_id: None,
                status: "planned".into(),
            },
            "interval" => NovelTimelineEventDraft {
                title: title.to_string(),
                summary: String::new(),
                time_kind: "interval".into(),
                start_value: "302 年春".into(),
                end_value: "302 年秋".into(),
                time_precision: "month".into(),
                calendar_ref: "王国历".into(),
                relative_anchor_event_id: None,
                relative_offset: String::new(),
                location_id: None,
                status: "confirmed".into(),
            },
            _ => NovelTimelineEventDraft {
                title: title.to_string(),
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
        }
    }

    fn scene_draft(chapter_id: &str, title: &str, sort: i64) -> NovelScenePlanDraft {
        NovelScenePlanDraft {
            chapter_id: chapter_id.to_string(),
            title: title.to_string(),
            summary: "计划摘要，不是正文".into(),
            sort_order: sort,
            scene_goal: "让主角拿到线索".into(),
            conflict: "守卫盘问".into(),
            outcome: "线索被烧掉一半".into(),
            pov_character_id: None,
            location_id: None,
            story_time_ref: "第三纪元 302 年".into(),
            target_word_count: 1200,
            emotional_start: "警惕".into(),
            emotional_end: "愤怒".into(),
            status: "planned".into(),
        }
    }

    #[test]
    fn migration_creates_tables_and_empty_snapshots() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let timeline = timeline_snapshot_impl(&db, &project.id).unwrap();
        assert!(timeline.events.is_empty());
        assert!(timeline.relations.is_empty());
        assert!(timeline.presentations.is_empty());
        assert!(timeline.event_links.is_empty());
        let scenes = scene_planning_snapshot_impl(&db, &project.id).unwrap();
        assert!(scenes.scenes.is_empty());
        assert!(scenes.links.is_empty());
    }

    #[test]
    fn event_time_kinds_persist_and_unknown_is_allowed() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let absolute =
            timeline_event_save_impl(&db, &project.id, None, event_draft("王国崩塌", "absolute"))
                .unwrap();
        assert_eq!(absolute.time_kind, "absolute");
        assert_eq!(absolute.time_precision, "year");
        let interval =
            timeline_event_save_impl(&db, &project.id, None, event_draft("战争", "interval"))
                .unwrap();
        assert_eq!(interval.start_value, "302 年春");
        let unknown =
            timeline_event_save_impl(&db, &project.id, None, event_draft("无名事件", "unknown"))
                .unwrap();
        assert_eq!(unknown.time_kind, "unknown");

        let mut relative = event_draft("封锁城门", "unknown");
        relative.time_kind = "relative".into();
        relative.relative_anchor_event_id = Some(absolute.id.clone());
        relative.relative_offset = "三天后".into();
        relative.time_precision = "day".into();
        let relative = timeline_event_save_impl(&db, &project.id, None, relative).unwrap();
        assert_eq!(
            relative.relative_anchor_event_id.as_deref(),
            Some(absolute.id.as_str())
        );
        assert_eq!(relative.relative_offset, "三天后");
    }

    #[test]
    fn event_validation_rejects_missing_anchor_and_values_on_unknown() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let mut relative = event_draft("相对时间", "unknown");
        relative.time_kind = "relative".into();
        relative.time_precision = "day".into();
        relative.relative_offset = "一天后".into();
        assert!(timeline_event_save_impl(&db, &project.id, None, relative).is_err());

        let mut unknown = event_draft("未知", "unknown");
        unknown.start_value = "不该有".into();
        assert!(timeline_event_save_impl(&db, &project.id, None, unknown).is_err());
    }

    #[test]
    fn relative_anchor_cycle_is_rejected_and_delete_is_blocked() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let anchor =
            timeline_event_save_impl(&db, &project.id, None, event_draft("锚点", "absolute"))
                .unwrap();
        let mut draft = event_draft("跟随", "unknown");
        draft.time_kind = "relative".into();
        draft.time_precision = "day".into();
        draft.relative_offset = "两天后".into();
        draft.relative_anchor_event_id = Some(anchor.id.clone());
        let follower = timeline_event_save_impl(&db, &project.id, None, draft.clone()).unwrap();

        let err = timeline_event_delete_impl(&db, &project.id, &anchor.id).unwrap_err();
        assert!(err.to_string().contains("锚点") || err.user_message().contains("锚点"));

        let mut cycle = event_draft("锚点", "unknown");
        cycle.time_kind = "relative".into();
        cycle.time_precision = "day".into();
        cycle.relative_offset = "一天前".into();
        cycle.relative_anchor_event_id = Some(follower.id.clone());
        assert!(timeline_event_save_impl(&db, &project.id, Some(anchor.id), cycle).is_err());
    }

    #[test]
    fn hard_relation_cycle_is_rejected_soft_cycle_allowed() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let a =
            timeline_event_save_impl(&db, &project.id, None, event_draft("A", "unknown")).unwrap();
        let b =
            timeline_event_save_impl(&db, &project.id, None, event_draft("B", "unknown")).unwrap();
        let c =
            timeline_event_save_impl(&db, &project.id, None, event_draft("C", "unknown")).unwrap();

        timeline_relation_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineRelationDraft {
                from_event_id: a.id.clone(),
                to_event_id: b.id.clone(),
                relation_type: "before".into(),
                hard_constraint: true,
                note: String::new(),
            },
        )
        .unwrap();
        timeline_relation_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineRelationDraft {
                from_event_id: b.id.clone(),
                to_event_id: c.id.clone(),
                relation_type: "before".into(),
                hard_constraint: true,
                note: String::new(),
            },
        )
        .unwrap();
        let err = timeline_relation_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineRelationDraft {
                from_event_id: c.id.clone(),
                to_event_id: a.id.clone(),
                relation_type: "before".into(),
                hard_constraint: true,
                note: String::new(),
            },
        )
        .unwrap_err();
        assert!(err.user_message().contains("循环"));

        timeline_relation_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineRelationDraft {
                from_event_id: c.id.clone(),
                to_event_id: a.id.clone(),
                relation_type: "before".into(),
                hard_constraint: false,
                note: "尚不确定".into(),
            },
        )
        .unwrap();
        assert_eq!(
            timeline_snapshot_impl(&db, &project.id)
                .unwrap()
                .relations
                .len(),
            3
        );
    }

    #[test]
    fn event_links_validate_entity_project_and_replace() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let other = novel_project(&db, "小说 B");
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute"))
                .unwrap();
        insert_character(&db, &project.id, "char-a", "阿甲");
        insert_character(&db, &other.id, "char-b", "阿乙");
        let plotline = plotline_save_impl(
            &db,
            &project.id,
            None,
            NovelPlotlineDraft {
                name: "主线".into(),
                kind: "main".into(),
                core_question: "能否归来".into(),
                summary: String::new(),
                status: "active".into(),
                sort_order: 0,
            },
        )
        .unwrap();

        let links = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![
                NovelEventLinkDraft {
                    entity_type: "character".into(),
                    entity_id: "char-a".into(),
                    role: "主角".into(),
                    note: String::new(),
                },
                NovelEventLinkDraft {
                    entity_type: "plotline".into(),
                    entity_id: plotline.id.clone(),
                    role: String::new(),
                    note: "推进".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(links.len(), 2);

        let err = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![NovelEventLinkDraft {
                entity_type: "character".into(),
                entity_id: "char-b".into(),
                role: String::new(),
                note: String::new(),
            }],
        )
        .unwrap_err();
        assert!(err.user_message().contains("人物"));

        // 失败请求不得破坏已有关系：事务内先校验、后删除。
        assert_eq!(
            timeline_snapshot_impl(&db, &project.id)
                .unwrap()
                .event_links
                .len(),
            2
        );
    }

    fn worldview_link(entity_id: &str, role: &str) -> NovelEventLinkDraft {
        NovelEventLinkDraft {
            entity_type: "worldview".into(),
            entity_id: entity_id.into(),
            role: role.into(),
            note: String::new(),
        }
    }

    #[test]
    fn event_links_worldview_generic_relation_accepts_all_kinds() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute"))
                .unwrap();
        insert_worldview(&db, &project.id, "loc-1", "location", "旧城");
        insert_worldview(&db, &project.id, "fac-1", "faction", "联盟");
        insert_worldview(&db, &project.id, "item-1", "item", "密信");
        insert_worldview(&db, &project.id, "abil-1", "ability", "控水");

        let links = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![
                worldview_link("loc-1", ""),
                worldview_link("fac-1", ""),
                worldview_link("item-1", ""),
                worldview_link("abil-1", ""),
            ],
        )
        .unwrap();
        assert_eq!(links.len(), 4);
        // 通用关联的 role 原样落库（空串），kind 不参与放行判断。
        assert!(links.iter().all(|l| l.role.is_empty()));
    }

    #[test]
    fn event_links_worldview_history_role_requires_event_kind() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute"))
                .unwrap();
        insert_worldview(&db, &project.id, "loc-1", "location", "旧城");
        insert_worldview(&db, &project.id, "ev-1", "event", "开国之战");

        // history → location：拒绝，错误类型为 Validation，文案含 worldview_history。
        let err = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![worldview_link("loc-1", "worldview_history")],
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(err.user_message().contains("worldview_history"));

        // history → event：通过。
        let links = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![worldview_link("ev-1", "worldview_history")],
        )
        .unwrap();
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].role, "worldview_history");

        // 前后空白经 trim 后按 history 生效：带空白 → event 通过；→ location 拒绝。
        let trimmed = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![worldview_link("ev-1", " worldview_history ")],
        )
        .unwrap();
        assert_eq!(trimmed[0].role, "worldview_history");

        let err = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![worldview_link("loc-1", " worldview_history ")],
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(err.user_message().contains("worldview_history"));

        // 大小写敏感：大写变体不命中 history 规则，走通用规则，可挂 location。
        let upper = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![worldview_link("loc-1", "WORLDVIEW_HISTORY")],
        )
        .unwrap();
        assert_eq!(upper.len(), 1);
        assert_eq!(upper[0].role, "WORLDVIEW_HISTORY");
    }

    #[test]
    fn event_links_legacy_empty_role_row_is_readable_and_unlinkable() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute"))
                .unwrap();
        insert_worldview(&db, &project.id, "loc-1", "location", "旧城");

        // 模拟旧数据：不经 set 校验路径，直接落一行 role='' 的 link。
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_timeline_event_links
                    (id, project_id, event_id, entity_type, entity_id, role, note, created_at)
                 VALUES (?1, ?2, ?3, 'worldview', 'loc-1', '', '', ?4)",
                params![uuid::Uuid::new_v4().to_string(), project.id, event.id, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        // 读取路径不变：旧空 role 行照常返回。
        let snapshot = timeline_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.event_links.len(), 1);
        assert_eq!(snapshot.event_links[0].role, "");

        // set 先清后插：空列表解绑成功，旧行被清除。
        let cleared =
            timeline_event_links_set_impl(&db, &project.id, &event.id, vec![]).unwrap();
        assert!(cleared.is_empty());
        assert!(timeline_snapshot_impl(&db, &project.id)
            .unwrap()
            .event_links
            .is_empty());

        // 替换为新关联仍成功。
        let replaced = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![worldview_link("loc-1", "")],
        )
        .unwrap();
        assert_eq!(replaced.len(), 1);
    }

    #[test]
    fn event_links_worldview_rejects_entry_from_other_project() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let other = novel_project(&db, "小说 B");
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute"))
                .unwrap();
        insert_worldview(&db, &other.id, "loc-1", "location", "同名旧城");

        // 先过 ensure_worldview（存在/同项目）：跨项目条目在此拒绝，不进入 kind 校验。
        let err = timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![worldview_link("loc-1", "worldview_history")],
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(err.user_message().contains("世界观条目"));
    }

    #[test]
    fn presentation_separates_narrative_order_from_story_time() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let chapter = make_chapter(&db, &project.id, "第一章");
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("王国崩塌", "absolute"))
                .unwrap();
        let scene =
            scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "城门", 0)).unwrap();
        let presentation = event_presentation_save_impl(
            &db,
            &project.id,
            None,
            NovelEventPresentationDraft {
                event_id: event.id.clone(),
                chapter_id: chapter.clone(),
                scene_id: Some(scene.id.clone()),
                presentation_order: 0,
                presentation_mode: "flashback".into(),
                disclosure_level: "partial".into(),
                note: "回忆插入".into(),
            },
        )
        .unwrap();
        assert_eq!(presentation.presentation_mode, "flashback");
        assert_eq!(presentation.presentation_order, 0);
        let event_after = timeline_snapshot_impl(&db, &project.id)
            .unwrap()
            .events
            .into_iter()
            .find(|item| item.id == event.id)
            .unwrap();
        assert_eq!(
            event_after.time_kind, "absolute",
            "叙事顺序不得改写故事时间"
        );
    }

    #[test]
    fn presentation_rejects_scene_from_other_chapter() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let chapter_one = make_chapter(&db, &project.id, "第一章");
        let chapter_two = make_chapter(&db, &project.id, "第二章");
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("事件", "unknown"))
                .unwrap();
        let scene_two = scene_save_impl(
            &db,
            &project.id,
            None,
            scene_draft(&chapter_two, "二章场景", 0),
        )
        .unwrap();
        let err = event_presentation_save_impl(
            &db,
            &project.id,
            None,
            NovelEventPresentationDraft {
                event_id: event.id,
                chapter_id: chapter_one,
                scene_id: Some(scene_two.id),
                presentation_order: 0,
                presentation_mode: "present".into(),
                disclosure_level: "full".into(),
                note: String::new(),
            },
        )
        .unwrap_err();
        assert!(err.user_message().contains("场景"));
    }

    #[test]
    fn scene_fields_links_reorder_and_delete() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let chapter = make_chapter(&db, &project.id, "第一章");
        insert_character(&db, &project.id, "char-a", "阿甲");
        insert_location(&db, &project.id, "loc-a", "旧城");
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "unknown"))
                .unwrap();
        let mut draft = scene_draft(&chapter, "场景 A", 0);
        draft.pov_character_id = Some("char-a".into());
        draft.location_id = Some("loc-a".into());
        let a = scene_save_impl(&db, &project.id, None, draft).unwrap();
        assert_eq!(a.pov_character_id.as_deref(), Some("char-a"));
        assert_eq!(a.location_id.as_deref(), Some("loc-a"));

        let b =
            scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "场景 B", 1)).unwrap();
        let links = scene_links_set_impl(
            &db,
            &project.id,
            &a.id,
            vec![
                NovelSceneLinkDraft {
                    entity_type: "character".into(),
                    entity_id: "char-a".into(),
                    role: String::new(),
                    note: String::new(),
                },
                NovelSceneLinkDraft {
                    entity_type: "timeline_event".into(),
                    entity_id: event.id.clone(),
                    role: String::new(),
                    note: "现场".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(links.len(), 2);

        let reordered =
            scene_reorder_impl(&db, &project.id, &chapter, vec![b.id.clone(), a.id.clone()])
                .unwrap();
        assert_eq!(reordered[0].title, "场景 B");
        assert_eq!(reordered[1].title, "场景 A");

        scene_delete_impl(&db, &project.id, &a.id).unwrap();
        let snapshot = scene_planning_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.scenes.len(), 1);
        assert!(snapshot.links.is_empty());
    }

    #[test]
    fn chapter_delete_cascades_scenes_and_clears_presentations() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let chapter = make_chapter(&db, &project.id, "第一章");
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("事件", "unknown"))
                .unwrap();
        let scene =
            scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "场景", 0)).unwrap();
        event_presentation_save_impl(
            &db,
            &project.id,
            None,
            NovelEventPresentationDraft {
                event_id: event.id.clone(),
                chapter_id: chapter.clone(),
                scene_id: Some(scene.id.clone()),
                presentation_order: 0,
                presentation_mode: "present".into(),
                disclosure_level: "full".into(),
                note: String::new(),
            },
        )
        .unwrap();
        assert_eq!(
            scene_chapter_impact_impl(&db, &project.id, &chapter).unwrap(),
            (1, 1)
        );
        crate::commands::project_workspace::novel_chapter_delete_impl(&db, &chapter).unwrap();
        let snapshot = scene_planning_snapshot_impl(&db, &project.id).unwrap();
        assert!(snapshot.scenes.is_empty());
        assert!(timeline_snapshot_impl(&db, &project.id)
            .unwrap()
            .presentations
            .is_empty());
        assert_eq!(
            timeline_snapshot_impl(&db, &project.id)
                .unwrap()
                .events
                .len(),
            1,
            "章节删除不得删除事件本身"
        );
    }

    #[test]
    fn archived_project_and_non_novel_project_are_rejected() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
        assert!(timeline_event_save_impl(
            &db,
            &project.id,
            None,
            event_draft("归档后写入", "unknown")
        )
        .is_err());
        assert!(timeline_snapshot_impl(&db, &project.id).is_ok());

        let game =
            workspace_project_save_impl(&db, None, "游戏".into(), "game".into(), None, None, None)
                .unwrap();
        assert!(scene_planning_snapshot_impl(&db, &game.id).is_err());
    }

    #[test]
    fn scene_must_belong_to_project_chapter_and_location_kind() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let other = novel_project(&db, "小说 B");
        let chapter = make_chapter(&db, &project.id, "第一章");
        let other_chapter = make_chapter(&db, &other.id, "别章");
        assert!(scene_save_impl(
            &db,
            &project.id,
            None,
            scene_draft(&other_chapter, "跨项目场景", 0)
        )
        .is_err());

        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_worldview_entries
                    (id, project_id, kind, name, description, tags, sort_order, created_at, updated_at)
                 VALUES ('fac-a', ?1, 'faction', '势力', '', '[]', 0, ?2, ?2)",
                params![project.id, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let mut draft = scene_draft(&chapter, "场景", 0);
        draft.location_id = Some("fac-a".into());
        assert!(scene_save_impl(&db, &project.id, None, draft).is_err());
    }

    #[test]
    fn relation_cross_project_and_self_are_rejected() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let other = novel_project(&db, "小说 B");
        let a =
            timeline_event_save_impl(&db, &project.id, None, event_draft("A", "unknown")).unwrap();
        let b =
            timeline_event_save_impl(&db, &other.id, None, event_draft("B", "unknown")).unwrap();
        assert!(timeline_relation_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineRelationDraft {
                from_event_id: a.id.clone(),
                to_event_id: b.id.clone(),
                relation_type: "before".into(),
                hard_constraint: false,
                note: String::new(),
            }
        )
        .is_err());
        assert!(timeline_relation_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineRelationDraft {
                from_event_id: a.id.clone(),
                to_event_id: a.id.clone(),
                relation_type: "before".into(),
                hard_constraint: false,
                note: String::new(),
            }
        )
        .is_err());
    }

    #[test]
    fn outline_node_can_be_linked_to_event_and_scene() {
        let db = memdb();
        let project = novel_project(&db, "小说 A");
        let chapter = make_chapter(&db, &project.id, "第一章");
        let node = outline_node_save_impl(
            &db,
            &project.id,
            None,
            NovelOutlineNodeDraft {
                parent_id: None,
                node_kind: "beat".into(),
                title: "转折".into(),
                summary: String::new(),
                status: "planned".into(),
                target_chapter_id: None,
                sort_order: 0,
            },
        )
        .unwrap();
        let event =
            timeline_event_save_impl(&db, &project.id, None, event_draft("事件", "unknown"))
                .unwrap();
        timeline_event_links_set_impl(
            &db,
            &project.id,
            &event.id,
            vec![NovelEventLinkDraft {
                entity_type: "outline_node".into(),
                entity_id: node.id.clone(),
                role: String::new(),
                note: String::new(),
            }],
        )
        .unwrap();
        let scene =
            scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "场景", 0)).unwrap();
        let links = scene_links_set_impl(
            &db,
            &project.id,
            &scene.id,
            vec![NovelSceneLinkDraft {
                entity_type: "outline_node".into(),
                entity_id: node.id,
                role: String::new(),
                note: String::new(),
            }],
        )
        .unwrap();
        assert_eq!(links.len(), 1);
    }
}
