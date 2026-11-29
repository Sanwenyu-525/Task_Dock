//! 小说工作空间 v1.1 Phase 5：故事连续性与逻辑检查（v112）。
//!
//! ## 边界
//! - 确定性/启发式规则只产生带证据的 Finding，不修改正文、时间线、人物、世界观或
//!   Review Issue；作者确认/驳回只改变 Finding 自身状态。
//! - 运行记录保存范围、规则、耗时与计数；Finding 按 fingerprint 去重。
//! - AI 只通过显式导入适配器产生 `ai_suggestion` Finding，不在本模块调用模型或
//!   自动修改正式事实。
//! - 章节/场景范围只处理能定位到该范围的规则；全书范围处理全部确定性/启发式规则。
//!
//! ## 兼容
//! v112 只追加四表与索引，不修改 v58/v59/v95/v102/v103/v106/v107 已发布迁移。

use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tauri::State;

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

pub const MIGRATION_112: (i64, &'static str) = (
    112,
    r#"
-- 连续性检查运行记录：范围、规则、耗时、计数；不保存正文。
CREATE TABLE novel_continuity_runs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('book', 'chapter', 'scene')),
  scope_id TEXT,
  scope_name TEXT NOT NULL DEFAULT '',
  rule_ids_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'deterministic'
    CHECK (source IN ('deterministic', 'heuristic', 'mixed', 'ai_suggestion')),
  status TEXT NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed', 'cancelled', 'failed')),
  findings_total INTEGER NOT NULL DEFAULT 0 CHECK (findings_total >= 0),
  new_count INTEGER NOT NULL DEFAULT 0 CHECK (new_count >= 0),
  stale_count INTEGER NOT NULL DEFAULT 0 CHECK (stale_count >= 0),
  error TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((scope_kind = 'book' AND scope_id IS NULL)
         OR (scope_kind IN ('chapter', 'scene') AND scope_id IS NOT NULL))
);
CREATE INDEX idx_novel_continuity_runs_project
  ON novel_continuity_runs(project_id, started_at DESC);

-- 连续性 Finding：规则/版本/来源/严重度/置信度/目标与状态。
CREATE TABLE novel_continuity_findings (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  rule_version INTEGER NOT NULL DEFAULT 1 CHECK (rule_version >= 1 AND rule_version <= 9),
  rule_title TEXT NOT NULL,
  source TEXT NOT NULL
    CHECK (source IN ('deterministic', 'heuristic', 'ai_suggestion')),
  severity TEXT NOT NULL CHECK (severity IN ('high', 'medium', 'low')),
  confidence REAL NOT NULL DEFAULT 0.5 CHECK (confidence >= 0.0 AND confidence <= 1.0),
  title TEXT NOT NULL,
  explanation TEXT NOT NULL,
  target_type TEXT NOT NULL
    CHECK (target_type IN ('thread', 'timeline_event', 'scene', 'presentation', 'chapter')),
  target_id TEXT NOT NULL,
  target_label TEXT NOT NULL DEFAULT '',
  scope_chapter_id TEXT REFERENCES novel_chapters(id) ON DELETE SET NULL,
  scope_scene_id TEXT REFERENCES novel_scene_plans(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'accepted', 'dismissed', 'fixed', 'stale')),
  fingerprint TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  status_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, fingerprint),
  UNIQUE (id, project_id)
);
CREATE INDEX idx_novel_continuity_findings_project
  ON novel_continuity_findings(project_id, status, updated_at DESC);
CREATE INDEX idx_novel_continuity_findings_rule
  ON novel_continuity_findings(project_id, rule_id, last_seen_at DESC);

-- 证据引用：不复制正文，只保存稳定 ID、角色与短摘录。
CREATE TABLE novel_continuity_finding_evidence (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  ref_type TEXT NOT NULL
    CHECK (ref_type IN ('thread', 'thread_link', 'chapter', 'scene', 'timeline_event',
                        'timeline_relation', 'presentation', 'worldview')),
  ref_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, finding_id, ref_type, ref_id, role),
  FOREIGN KEY (finding_id, project_id)
    REFERENCES novel_continuity_findings(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_continuity_evidence_finding
  ON novel_continuity_finding_evidence(project_id, finding_id);

-- Finding 状态历史：只记录真实状态变化，原因必填。
CREATE TABLE novel_continuity_finding_history (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  FOREIGN KEY (finding_id, project_id)
    REFERENCES novel_continuity_findings(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_continuity_history_finding
  ON novel_continuity_finding_history(project_id, finding_id, changed_at);
"#,
);

pub const CONTINUITY_STATUSES: &[&str] = &["new", "accepted", "dismissed", "fixed", "stale"];
pub const CONTINUITY_SOURCES: &[&str] = &["deterministic", "heuristic", "ai_suggestion"];
pub const CONTINUITY_SEVERITIES: &[&str] = &["high", "medium", "low"];
pub const CONTINUITY_SCOPES: &[&str] = &["book", "chapter", "scene"];
pub const CONTINUITY_TARGET_TYPES: &[&str] = &[
    "thread",
    "timeline_event",
    "scene",
    "presentation",
    "chapter",
];
pub const CONTINUITY_EVIDENCE_TYPES: &[&str] = &[
    "thread",
    "thread_link",
    "chapter",
    "scene",
    "timeline_event",
    "timeline_relation",
    "presentation",
    "worldview",
];
const AI_RULE_ID: &str = "ai.continuity_suggestion";
const AI_RULE_VERSION: i64 = 1;
const MAX_FINDINGS: i64 = 500;
const MAX_EVIDENCE: usize = 10;
const MAX_RUNS: i64 = 200;
const MAX_TEXT: usize = 2000;
const MAX_TITLE: usize = 200;
const MAX_REASON: usize = 500;
const MAX_EXCERPT: usize = 500;

struct RuleDef {
    id: &'static str,
    version: i64,
    title: &'static str,
    source: &'static str,
    severity: &'static str,
    confidence: f64,
    description: &'static str,
}

const RULE_DEFS: &[RuleDef] = &[
    RuleDef {
        id: "thread.resolved_without_actual",
        version: 1,
        title: "已回收线索缺少实际位置",
        source: "deterministic",
        severity: "high",
        confidence: 0.95,
        description: "Story Thread 状态为 resolved，但没有有效的实际回收位置。",
    },
    RuleDef {
        id: "thread.expected_position_reached",
        version: 1,
        title: "预期回收位置已有正文",
        source: "heuristic",
        severity: "medium",
        confidence: 0.55,
        description: "线索仍为未回收状态，但预期章节已有正文或预期场景已写出。",
    },
    RuleDef {
        id: "thread.no_setup_position",
        version: 1,
        title: "线索没有设置位置",
        source: "heuristic",
        severity: "low",
        confidence: 0.4,
        description: "未回收线索没有任何有效 setup 关联，来源位置不可定位。",
    },
    RuleDef {
        id: "timeline.interval_end_before_start",
        version: 1,
        title: "时间区间结束早于开始",
        source: "deterministic",
        severity: "high",
        confidence: 0.95,
        description: "可解析的区间时间 end_value 早于 start_value。",
    },
    RuleDef {
        id: "timeline.hard_order_violation",
        version: 1,
        title: "硬约束顺序与绝对时间冲突",
        source: "deterministic",
        severity: "high",
        confidence: 0.95,
        description: "hard_constraint 的 before/after 关系与两端可解析的绝对时间方向相反或相等。",
    },
    RuleDef {
        id: "scene.event_location_conflict",
        version: 1,
        title: "场景地点与事件地点不一致",
        source: "heuristic",
        severity: "medium",
        confidence: 0.55,
        description: "场景和其关联事件都填写了地点，但地点不同；需要作者确认是否为有意跨地点。",
    },
    RuleDef {
        id: "presentation.scene_event_not_linked",
        version: 1,
        title: "叙事呈现场景未关联该事件",
        source: "heuristic",
        severity: "low",
        confidence: 0.45,
        description: "事件呈现挂在某场景，但该场景的关联列表没有这个事件。",
    },
    RuleDef {
        id: "event.relative_anchor_missing",
        version: 1,
        title: "相对时间缺少锚点事件",
        source: "deterministic",
        severity: "medium",
        confidence: 0.85,
        description: "time_kind=relative，但锚点被删除或从未写入。",
    },
];

fn rule_def(id: &str) -> Option<&'static RuleDef> {
    RULE_DEFS.iter().find(|rule| rule.id == id)
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityRuleInfo {
    pub id: String,
    pub version: i64,
    pub title: String,
    pub source: String,
    pub severity: String,
    pub confidence: f64,
    pub description: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityEvidence {
    pub id: String,
    pub project_id: String,
    pub finding_id: String,
    pub ref_type: String,
    pub ref_id: String,
    pub role: String,
    pub label: String,
    pub excerpt: String,
    pub created_at: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityEvidenceDraft {
    pub ref_type: String,
    pub ref_id: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub excerpt: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityHistoryEntry {
    pub id: String,
    pub project_id: String,
    pub finding_id: String,
    pub from_status: String,
    pub to_status: String,
    pub reason: String,
    pub changed_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityFinding {
    pub id: String,
    pub project_id: String,
    pub rule_id: String,
    pub rule_version: i64,
    pub rule_title: String,
    pub source: String,
    pub severity: String,
    pub confidence: f64,
    pub title: String,
    pub explanation: String,
    pub target_type: String,
    pub target_id: String,
    pub target_label: String,
    pub scope_chapter_id: Option<String>,
    pub scope_scene_id: Option<String>,
    pub scope_chapter_title: String,
    pub scope_scene_title: String,
    pub status: String,
    pub fingerprint: String,
    pub first_seen_at: String,
    pub last_seen_at: String,
    pub status_reason: String,
    pub created_at: String,
    pub updated_at: String,
    pub evidence: Vec<NovelContinuityEvidence>,
    pub history: Vec<NovelContinuityHistoryEntry>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityRun {
    pub id: String,
    pub project_id: String,
    pub scope_kind: String,
    pub scope_id: Option<String>,
    pub scope_name: String,
    pub rule_ids: Vec<String>,
    pub source: String,
    pub status: String,
    pub findings_total: i64,
    pub new_count: i64,
    pub stale_count: i64,
    pub error: String,
    pub started_at: String,
    pub ended_at: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuitySummary {
    pub total: i64,
    pub new_count: i64,
    pub accepted: i64,
    pub dismissed: i64,
    pub fixed: i64,
    pub stale: i64,
    pub high: i64,
    pub medium: i64,
    pub low: i64,
    pub last_run_at: String,
    pub last_run_scope: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuitySnapshot {
    pub findings: Vec<NovelContinuityFinding>,
    pub runs: Vec<NovelContinuityRun>,
    pub summary: NovelContinuitySummary,
    pub rules: Vec<NovelContinuityRuleInfo>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityRunResult {
    pub run: NovelContinuityRun,
    pub created_count: i64,
    pub refreshed_count: i64,
    pub stale_count: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityOk {
    pub ok: bool,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityAiCandidate {
    pub title: String,
    pub explanation: String,
    pub severity: String,
    pub confidence: f64,
    pub target_type: String,
    pub target_id: String,
    #[serde(default)]
    pub scope_chapter_id: Option<String>,
    #[serde(default)]
    pub scope_scene_id: Option<String>,
    #[serde(default)]
    pub evidence: Vec<NovelContinuityEvidenceDraft>,
}

#[derive(Clone, Debug)]
struct ChapterInfo {
    title: String,
    words: i64,
}

#[derive(Clone, Debug)]
struct SceneInfo {
    title: String,
    chapter_id: String,
    location_id: Option<String>,
    status: String,
}

#[derive(Clone, Debug)]
struct EventInfo {
    title: String,
    time_kind: String,
    start_value: String,
    end_value: String,
    relative_anchor_event_id: Option<String>,
    location_id: Option<String>,
}

#[derive(Clone, Debug)]
struct ThreadInfo {
    title: String,
    status: String,
}

#[derive(Clone, Debug)]
struct LinkInfo {
    id: String,
    thread_id: String,
    role: String,
    target_type: String,
    target_id: String,
}

#[derive(Clone, Debug)]
struct RelationInfo {
    id: String,
    from_event_id: String,
    to_event_id: String,
    relation_type: String,
    hard_constraint: bool,
}

#[derive(Clone, Debug)]
struct PresentationInfo {
    id: String,
    event_id: String,
    chapter_id: String,
    scene_id: Option<String>,
}

struct ContinuityData {
    chapters: HashMap<String, ChapterInfo>,
    scenes: HashMap<String, SceneInfo>,
    events: HashMap<String, EventInfo>,
    threads: HashMap<String, ThreadInfo>,
    links: Vec<LinkInfo>,
    relations: Vec<RelationInfo>,
    presentations: Vec<PresentationInfo>,
    scene_event_links: HashSet<(String, String)>,
    locations: HashMap<String, String>,
    characters: HashSet<String>,
    plotlines: HashSet<String>,
}

impl ContinuityData {
    fn target_label(&self, target_type: &str, target_id: &str) -> String {
        match target_type {
            "thread" => self
                .threads
                .get(target_id)
                .map(|value| value.title.clone())
                .unwrap_or_else(|| target_id.to_string()),
            "timeline_event" => self
                .events
                .get(target_id)
                .map(|value| value.title.clone())
                .unwrap_or_else(|| target_id.to_string()),
            "scene" => self
                .scenes
                .get(target_id)
                .map(|value| value.title.clone())
                .unwrap_or_else(|| target_id.to_string()),
            "chapter" => self
                .chapters
                .get(target_id)
                .map(|value| value.title.clone())
                .unwrap_or_else(|| target_id.to_string()),
            "presentation" => self
                .presentations
                .iter()
                .find(|value| value.id == target_id)
                .map(|value| {
                    format!(
                        "事件《{}》在章节的呈现",
                        self.events
                            .get(&value.event_id)
                            .map(|event| event.title.as_str())
                            .unwrap_or("未知事件")
                    )
                })
                .unwrap_or_else(|| target_id.to_string()),
            _ => target_id.to_string(),
        }
    }

    fn chapter_scope_for_event(&self, event_id: &str) -> Option<String> {
        self.presentations
            .iter()
            .find(|presentation| presentation.event_id == event_id)
            .map(|presentation| presentation.chapter_id.clone())
    }

    fn thread_link_valid(&self, link: &LinkInfo) -> bool {
        match link.target_type.as_str() {
            "chapter" => self.chapters.contains_key(&link.target_id),
            "scene" => self.scenes.contains_key(&link.target_id),
            "timeline_event" => self.events.contains_key(&link.target_id),
            "character" => self.characters.contains(&link.target_id),
            "plotline" => self.plotlines.contains(&link.target_id),
            _ => false,
        }
    }

    fn target_exists(&self, target_type: &str, target_id: &str) -> bool {
        match target_type {
            "thread" => self.threads.contains_key(target_id),
            "timeline_event" => self.events.contains_key(target_id),
            "scene" => self.scenes.contains_key(target_id),
            "chapter" => self.chapters.contains_key(target_id),
            "presentation" => self.presentations.iter().any(|item| item.id == target_id),
            _ => false,
        }
    }

    fn evidence_ref_exists(&self, ref_type: &str, ref_id: &str) -> bool {
        match ref_type {
            "thread" => self.threads.contains_key(ref_id),
            "thread_link" => self.links.iter().any(|link| link.id == ref_id),
            "chapter" => self.chapters.contains_key(ref_id),
            "scene" => self.scenes.contains_key(ref_id),
            "timeline_event" => self.events.contains_key(ref_id),
            "timeline_relation" => self.relations.iter().any(|relation| relation.id == ref_id),
            "presentation" => self.presentations.iter().any(|item| item.id == ref_id),
            "worldview" => self.locations.contains_key(ref_id),
            _ => false,
        }
    }
}

fn ensure_project(conn: &Connection, project_id: &str, write: bool) -> AppResult<()> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT kind, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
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
            "项目已归档，连续性检查写入被拒绝；恢复为进行中后才能修改".into(),
        ));
    }
    Ok(())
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
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn short_excerpt(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= 160 {
        trimmed.to_string()
    } else {
        let mut out: String = trimmed.chars().take(157).collect();
        out.push('…');
        out
    }
}

fn parse_time_key(value: &str) -> Option<NaiveDate> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let date_part = trimmed
        .split('T')
        .next()
        .unwrap_or(trimmed)
        .split(' ')
        .next()
        .unwrap_or(trimmed)
        .replace('/', "-");
    for format in ["%Y-%m-%d", "%Y-%m", "%Y"] {
        if let Ok(date) = NaiveDate::parse_from_str(&date_part, format) {
            return Some(date);
        }
    }
    None
}

fn fingerprint(rule_id: &str, target_type: &str, target_id: &str, key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(rule_id.as_bytes());
    hasher.update(b"|");
    hasher.update(target_type.as_bytes());
    hasher.update(b"|");
    hasher.update(target_id.as_bytes());
    hasher.update(b"|");
    hasher.update(key.trim().as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn rule_source_label(selected: &[&RuleDef]) -> &'static str {
    if selected.iter().all(|rule| rule.source == "deterministic") {
        "deterministic"
    } else if selected.iter().all(|rule| rule.source == "heuristic") {
        "heuristic"
    } else {
        "mixed"
    }
}

fn scope_name(
    data: &ContinuityData,
    scope_kind: &str,
    scope_id: Option<&str>,
) -> AppResult<String> {
    match scope_kind {
        "book" => Ok("全书".into()),
        "chapter" => {
            let id = scope_id.ok_or_else(|| AppError::Validation("章节范围必须选择章节".into()))?;
            data.chapters
                .get(id)
                .map(|chapter| chapter.title.clone())
                .ok_or_else(|| AppError::Validation("章节不属于当前项目".into()))
        }
        "scene" => {
            let id = scope_id.ok_or_else(|| AppError::Validation("场景范围必须选择场景".into()))?;
            data.scenes
                .get(id)
                .map(|scene| scene.title.clone())
                .ok_or_else(|| AppError::Validation("场景不属于当前项目".into()))
        }
        _ => Err(AppError::Validation(
            "检查范围必须是 book/chapter/scene 之一".into(),
        )),
    }
}

fn scope_matches(
    scope_kind: &str,
    scope_id: Option<&str>,
    chapter_id: Option<&str>,
    scene_id: Option<&str>,
) -> bool {
    match scope_kind {
        "book" => true,
        "chapter" => scope_id.is_some() && chapter_id == scope_id,
        "scene" => scope_id.is_some() && scene_id == scope_id,
        _ => false,
    }
}

fn load_data(conn: &Connection, project_id: &str) -> AppResult<ContinuityData> {
    let mut chapters = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title, word_count FROM novel_chapters WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            ChapterInfo {
                title: row.get(1)?,
                words: row.get(2)?,
            },
        ))
    })?;
    for row in rows {
        let (id, chapter) = row?;
        chapters.insert(id, chapter);
    }

    let mut scenes = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT id, title, chapter_id, location_id, status
         FROM novel_scene_plans WHERE project_id = ?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            SceneInfo {
                title: row.get(1)?,
                chapter_id: row.get(2)?,
                location_id: row.get(3)?,
                status: row.get(4)?,
            },
        ))
    })?;
    for row in rows {
        let (id, scene) = row?;
        scenes.insert(id, scene);
    }

    let mut events = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT id, title, time_kind, start_value, end_value, relative_anchor_event_id,
                location_id
         FROM novel_timeline_events WHERE project_id = ?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            EventInfo {
                title: row.get(1)?,
                time_kind: row.get(2)?,
                start_value: row.get(3)?,
                end_value: row.get(4)?,
                relative_anchor_event_id: row.get(5)?,
                location_id: row.get(6)?,
            },
        ))
    })?;
    for row in rows {
        let (id, event) = row?;
        events.insert(id, event);
    }

    let mut threads = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, title, status FROM novel_story_threads WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            ThreadInfo {
                title: row.get(1)?,
                status: row.get(2)?,
            },
        ))
    })?;
    for row in rows {
        let (id, thread) = row?;
        threads.insert(id, thread);
    }

    let mut links = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT id, thread_id, role, target_type, target_id
         FROM novel_story_thread_links WHERE project_id = ?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(LinkInfo {
            id: row.get(0)?,
            thread_id: row.get(1)?,
            role: row.get(2)?,
            target_type: row.get(3)?,
            target_id: row.get(4)?,
        })
    })?;
    for row in rows {
        links.push(row?);
    }

    let mut relations = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT id, from_event_id, to_event_id, relation_type, hard_constraint
         FROM novel_timeline_event_relations WHERE project_id = ?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(RelationInfo {
            id: row.get(0)?,
            from_event_id: row.get(1)?,
            to_event_id: row.get(2)?,
            relation_type: row.get(3)?,
            hard_constraint: row.get::<_, i64>(4)? == 1,
        })
    })?;
    for row in rows {
        relations.push(row?);
    }

    let mut presentations = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT id, event_id, chapter_id, scene_id
         FROM novel_event_presentations WHERE project_id = ?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(PresentationInfo {
            id: row.get(0)?,
            event_id: row.get(1)?,
            chapter_id: row.get(2)?,
            scene_id: row.get(3)?,
        })
    })?;
    for row in rows {
        presentations.push(row?);
    }

    let mut scene_event_links = HashSet::new();
    let mut stmt = conn.prepare(
        "SELECT scene_id, entity_id FROM novel_scene_links
         WHERE project_id = ?1 AND entity_type = 'timeline_event'",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for row in rows {
        scene_event_links.insert(row?);
    }

    let mut locations = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, name FROM novel_worldview_entries WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (id, name) = row?;
        locations.insert(id, name);
    }

    let mut characters = HashSet::new();
    let mut stmt = conn.prepare("SELECT id FROM novel_characters WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| row.get::<_, String>(0))?;
    for row in rows {
        characters.insert(row?);
    }

    let mut plotlines = HashSet::new();
    let mut stmt = conn.prepare("SELECT id FROM novel_plotlines WHERE project_id = ?1")?;
    let rows = stmt.query_map(params![project_id], |row| row.get::<_, String>(0))?;
    for row in rows {
        plotlines.insert(row?);
    }

    Ok(ContinuityData {
        chapters,
        scenes,
        events,
        threads,
        links,
        relations,
        presentations,
        scene_event_links,
        locations,
        characters,
        plotlines,
    })
}

struct Candidate {
    rule_id: String,
    rule_version: i64,
    rule_title: String,
    source: String,
    severity: String,
    confidence: f64,
    title: String,
    explanation: String,
    target_type: String,
    target_id: String,
    target_label: String,
    scope_chapter_id: Option<String>,
    scope_scene_id: Option<String>,
    fingerprint: String,
    evidence: Vec<NovelContinuityEvidenceDraft>,
}

fn evidence(
    ref_type: &str,
    ref_id: &str,
    role: &str,
    label: &str,
    excerpt: &str,
) -> NovelContinuityEvidenceDraft {
    NovelContinuityEvidenceDraft {
        ref_type: ref_type.into(),
        ref_id: ref_id.into(),
        role: role.into(),
        label: label.into(),
        excerpt: short_excerpt(excerpt),
    }
}

fn candidate(
    rule: &RuleDef,
    title: String,
    explanation: String,
    target_type: &str,
    target_id: &str,
    target_label: String,
    scope_chapter_id: Option<String>,
    scope_scene_id: Option<String>,
    dedupe_key: &str,
    evidence: Vec<NovelContinuityEvidenceDraft>,
) -> Candidate {
    Candidate {
        rule_id: rule.id.into(),
        rule_version: rule.version,
        rule_title: rule.title.into(),
        source: rule.source.into(),
        severity: rule.severity.into(),
        confidence: rule.confidence,
        title,
        explanation,
        target_type: target_type.into(),
        target_id: target_id.into(),
        target_label,
        scope_chapter_id,
        scope_scene_id,
        fingerprint: fingerprint(rule.id, target_type, target_id, dedupe_key),
        evidence,
    }
}

fn build_candidates(data: &ContinuityData, selected: &[&RuleDef]) -> Vec<Candidate> {
    let selected_ids: HashSet<&str> = selected.iter().map(|rule| rule.id).collect();
    let mut out = Vec::new();

    if selected_ids.contains("thread.resolved_without_actual") {
        let rule = rule_def("thread.resolved_without_actual").unwrap();
        for (thread_id, thread) in &data.threads {
            if thread.status != "resolved" {
                continue;
            }
            let has_actual = data.links.iter().any(|link| {
                link.thread_id == *thread_id
                    && link.role == "actual_payoff"
                    && data.thread_link_valid(link)
            });
            if has_actual {
                continue;
            }
            let mut refs = vec![evidence("thread", thread_id, "thread", &thread.title, "")];
            if let Some(link) = data
                .links
                .iter()
                .find(|link| link.thread_id == *thread_id && link.role == "actual_payoff")
            {
                refs.push(evidence(
                    "thread_link",
                    &link.id,
                    "actual_payoff",
                    "实际回收关联（目标已失效）",
                    "",
                ));
            }
            out.push(candidate(
                rule,
                format!("线索「{}」已标记回收但没有实际位置", thread.title),
                "Story Thread 状态为 resolved，但没有指向现存章节/场景/有效的实际回收关联。该状态与可定位证据不一致，需要作者补充位置或调整状态。".into(),
                "thread",
                thread_id,
                thread.title.clone(),
                None,
                None,
                "",
                refs,
            ));
        }
    }

    if selected_ids.contains("thread.expected_position_reached") {
        let rule = rule_def("thread.expected_position_reached").unwrap();
        for (thread_id, thread) in &data.threads {
            if matches!(thread.status.as_str(), "resolved" | "abandoned") {
                continue;
            }
            for link in data.links.iter().filter(|link| {
                link.thread_id == *thread_id
                    && link.role == "expected_payoff"
                    && data.thread_link_valid(link)
            }) {
                let (label, chapter_scope, scene_scope, reached) = match link.target_type.as_str() {
                    "chapter" => {
                        let chapter = data.chapters.get(&link.target_id);
                        (
                            chapter.map(|value| value.title.clone()).unwrap_or_default(),
                            Some(link.target_id.clone()),
                            None,
                            chapter.is_some_and(|value| value.words > 0),
                        )
                    }
                    "scene" => {
                        let scene = data.scenes.get(&link.target_id);
                        (
                            scene.map(|value| value.title.clone()).unwrap_or_default(),
                            scene.map(|value| value.chapter_id.clone()),
                            Some(link.target_id.clone()),
                            scene.is_some_and(|value| {
                                matches!(value.status.as_str(), "written" | "revised")
                            }),
                        )
                    }
                    _ => continue,
                };
                if !reached {
                    continue;
                }
                let mut refs = vec![evidence("thread", thread_id, "thread", &thread.title, "")];
                refs.push(evidence(
                    link.target_type.as_str(),
                    &link.target_id,
                    "expected_payoff",
                    &label,
                    "",
                ));
                out.push(candidate(
                    rule,
                    format!(
                        "预期回收位置「{}」已有正文，但线索仍为 {}",
                        if label.is_empty() {
                            &link.target_id
                        } else {
                            &label
                        },
                        thread.status
                    ),
                    "预期回收位置已经出现正文或场景已写出，Story Thread 仍处于未回收状态。可能是有意留待后文，也可能是状态未更新；请检查是否需要更新状态。".into(),
                    "thread",
                    thread_id,
                    thread.title.clone(),
                    chapter_scope,
                    scene_scope,
                    &format!("{}:{}", link.target_type, link.target_id),
                    refs,
                ));
            }
        }
    }

    if selected_ids.contains("thread.no_setup_position") {
        let rule = rule_def("thread.no_setup_position").unwrap();
        for (thread_id, thread) in &data.threads {
            if matches!(thread.status.as_str(), "resolved" | "abandoned") {
                continue;
            }
            let has_setup = data.links.iter().any(|link| {
                link.thread_id == *thread_id && link.role == "setup" && data.thread_link_valid(link)
            });
            if has_setup {
                continue;
            }
            out.push(candidate(
                rule,
                format!("线索「{}」没有设置位置", thread.title),
                "该条目仍处于未回收状态，但没有任何现存且可定位的 setup 关联。建议补充设置章节、场景或可追踪对象，或确认它是待规划条目。".into(),
                "thread",
                thread_id,
                thread.title.clone(),
                None,
                None,
                "",
                vec![evidence("thread", thread_id, "thread", &thread.title, "")],
            ));
        }
    }

    if selected_ids.contains("timeline.interval_end_before_start") {
        let rule = rule_def("timeline.interval_end_before_start").unwrap();
        for (event_id, event) in &data.events {
            if event.time_kind != "interval" {
                continue;
            }
            let Some(start) = parse_time_key(&event.start_value) else {
                continue;
            };
            let Some(end) = parse_time_key(&event.end_value) else {
                continue;
            };
            if end >= start {
                continue;
            }
            out.push(candidate(
                rule,
                format!("事件「{}」的时间区间倒置", event.title),
                format!(
                    "事件为区间时间，开始「{}」晚于结束「{}」。故事时间区间不成立；请确认是录入方向错误还是有意表达异常时间。",
                    event.start_value, event.end_value
                ),
                "timeline_event",
                event_id,
                event.title.clone(),
                data.chapter_scope_for_event(event_id),
                None,
                "",
                vec![evidence(
                    "timeline_event",
                    event_id,
                    "target",
                    &event.title,
                    &format!("{} → {}", event.start_value, event.end_value),
                )],
            ));
        }
    }

    if selected_ids.contains("timeline.hard_order_violation") {
        let rule = rule_def("timeline.hard_order_violation").unwrap();
        for relation in &data.relations {
            if !relation.hard_constraint
                || !matches!(relation.relation_type.as_str(), "before" | "after")
            {
                continue;
            }
            let Some(from) = data.events.get(&relation.from_event_id) else {
                continue;
            };
            let Some(to) = data.events.get(&relation.to_event_id) else {
                continue;
            };
            if !matches!(from.time_kind.as_str(), "absolute" | "interval")
                || !matches!(to.time_kind.as_str(), "absolute" | "interval")
            {
                continue;
            }
            let Some(from_start) = parse_time_key(&from.start_value) else {
                continue;
            };
            let Some(to_start) = parse_time_key(&to.start_value) else {
                continue;
            };
            let violated = if relation.relation_type == "before" {
                from_start >= to_start
            } else {
                from_start <= to_start
            };
            if !violated {
                continue;
            }
            out.push(candidate(
                rule,
                format!(
                    "硬约束「{}」与事件绝对时间冲突",
                    match relation.relation_type.as_str() {
                        "before" => "发生于之前",
                        "after" => "发生于之后",
                        _ => "顺序",
                    }
                ),
                format!(
                    "关系要求「{}」{}「{}」，但起始时间分别为「{}」和「{}」，与硬约束方向不一致。",
                    from.title,
                    if relation.relation_type == "before" {
                        "早于"
                    } else {
                        "晚于"
                    },
                    to.title,
                    from.start_value,
                    to.start_value
                ),
                "timeline_event",
                &relation.to_event_id,
                to.title.clone(),
                data.chapter_scope_for_event(&relation.to_event_id)
                    .or_else(|| data.chapter_scope_for_event(&relation.from_event_id)),
                None,
                &relation.id,
                vec![
                    evidence(
                        "timeline_relation",
                        &relation.id,
                        "relation",
                        "硬约束关系",
                        &relation.relation_type,
                    ),
                    evidence(
                        "timeline_event",
                        &relation.from_event_id,
                        "from_event",
                        &from.title,
                        &from.start_value,
                    ),
                    evidence(
                        "timeline_event",
                        &relation.to_event_id,
                        "to_event",
                        &to.title,
                        &to.start_value,
                    ),
                ],
            ));
        }
    }

    if selected_ids.contains("scene.event_location_conflict") {
        let rule = rule_def("scene.event_location_conflict").unwrap();
        for (scene_id, event_id) in &data.scene_event_links {
            let Some(scene) = data.scenes.get(scene_id) else {
                continue;
            };
            let Some(event) = data.events.get(event_id) else {
                continue;
            };
            let (Some(scene_location), Some(event_location)) =
                (scene.location_id.as_deref(), event.location_id.as_deref())
            else {
                continue;
            };
            if scene_location == event_location {
                continue;
            }
            let scene_location_name = data
                .locations
                .get(scene_location)
                .cloned()
                .unwrap_or_else(|| scene_location.to_string());
            let event_location_name = data
                .locations
                .get(event_location)
                .cloned()
                .unwrap_or_else(|| event_location.to_string());
            out.push(candidate(
                rule,
                format!(
                    "场景「{}」与事件「{}」的地点不一致",
                    scene.title, event.title
                ),
                format!(
                    "场景地点为「{}」，关联事件地点为「{}」。同一场景是否真的跨越两个地点需要作者确认；这是可能冲突，不是自动裁决。",
                    scene_location_name, event_location_name
                ),
                "scene",
                scene_id,
                scene.title.clone(),
                Some(scene.chapter_id.clone()),
                Some(scene_id.clone()),
                &format!("{scene_id}:{event_id}"),
                vec![
                    evidence(
                        "scene",
                        scene_id,
                        "scene",
                        &scene.title,
                        &scene_location_name,
                    ),
                    evidence(
                        "timeline_event",
                        event_id,
                        "event",
                        &event.title,
                        &event_location_name,
                    ),
                    evidence(
                        "worldview",
                        scene_location,
                        "scene_location",
                        &scene_location_name,
                        "",
                    ),
                    evidence(
                        "worldview",
                        event_location,
                        "event_location",
                        &event_location_name,
                        "",
                    ),
                ],
            ));
        }
    }

    if selected_ids.contains("presentation.scene_event_not_linked") {
        let rule = rule_def("presentation.scene_event_not_linked").unwrap();
        for presentation in &data.presentations {
            let Some(scene_id) = presentation.scene_id.as_deref() else {
                continue;
            };
            let Some(scene) = data.scenes.get(scene_id) else {
                continue;
            };
            let Some(event) = data.events.get(&presentation.event_id) else {
                continue;
            };
            if data
                .scene_event_links
                .contains(&(scene_id.to_string(), presentation.event_id.clone()))
            {
                continue;
            }
            out.push(candidate(
                rule,
                format!(
                    "呈现场景「{}」未关联事件「{}」",
                    scene.title, event.title
                ),
                "叙事呈现记录指向该场景，但场景关联列表没有这个事件。两条记录对同一场景的描述不一致，建议补齐关联或调整呈现场景。".into(),
                "presentation",
                &presentation.id,
                format!("事件《{}》在场景《{}》的呈现", event.title, scene.title),
                Some(presentation.chapter_id.clone()),
                Some(scene_id.to_string()),
                &presentation.id,
                vec![
                    evidence(
                        "presentation",
                        &presentation.id,
                        "presentation",
                        "叙事呈现",
                        "",
                    ),
                    evidence("scene", scene_id, "scene", &scene.title, ""),
                    evidence(
                        "timeline_event",
                        &presentation.event_id,
                        "event",
                        &event.title,
                        "",
                    ),
                ],
            ));
        }
    }

    if selected_ids.contains("event.relative_anchor_missing") {
        let rule = rule_def("event.relative_anchor_missing").unwrap();
        for (event_id, event) in &data.events {
            if event.time_kind == "relative" && event.relative_anchor_event_id.is_none() {
                out.push(candidate(
                    rule,
                    format!("事件「{}」的相对时间没有锚点", event.title),
                    "事件声明为相对时间，但锚点事件为空。相对偏移无法定位；请补充锚点或改为未知/绝对时间。".into(),
                    "timeline_event",
                    event_id,
                    event.title.clone(),
                    data.chapter_scope_for_event(event_id),
                    None,
                    "",
                    vec![evidence(
                        "timeline_event",
                        event_id,
                        "target",
                        &event.title,
                        "",
                    )],
                ));
            }
        }
    }

    out
}

fn replace_evidence(
    conn: &Connection,
    project_id: &str,
    finding_id: &str,
    drafts: &[NovelContinuityEvidenceDraft],
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "DELETE FROM novel_continuity_finding_evidence
         WHERE finding_id = ?1 AND project_id = ?2",
        params![finding_id, project_id],
    )?;
    let mut seen = HashSet::new();
    let mut count = 0;
    for draft in drafts {
        let ref_type = validate_enum(&draft.ref_type, "证据类型", CONTINUITY_EVIDENCE_TYPES)?;
        let ref_id = validate_text(&draft.ref_id, "证据对象", MAX_TITLE, false)?;
        let role = validate_text(&draft.role, "证据角色", 80, true)?;
        if !seen.insert((ref_type.clone(), ref_id.clone(), role.clone())) {
            continue;
        }
        let label = validate_text(&draft.label, "证据标签", MAX_TITLE, true)?;
        let excerpt = validate_text(&draft.excerpt, "证据摘录", MAX_EXCERPT, true)?;
        conn.execute(
            "INSERT INTO novel_continuity_finding_evidence
                (id, project_id, finding_id, ref_type, ref_id, role, label, excerpt, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                finding_id,
                ref_type,
                ref_id,
                role,
                label,
                excerpt,
                now
            ],
        )?;
        count += 1;
    }
    if count == 0 {
        return Err(AppError::Validation(
            "连续性 Finding 必须至少包含一条证据".into(),
        ));
    }
    if count > MAX_EVIDENCE {
        return Err(AppError::Validation(format!(
            "每个连续性 Finding 最多 {MAX_EVIDENCE} 条证据"
        )));
    }
    Ok(())
}

fn append_history(
    conn: &Connection,
    project_id: &str,
    finding_id: &str,
    from_status: &str,
    to_status: &str,
    reason: &str,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO novel_continuity_finding_history
            (id, project_id, finding_id, from_status, to_status, reason, changed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            uuid::Uuid::new_v4().to_string(),
            project_id,
            finding_id,
            from_status,
            to_status,
            validate_text(reason, "状态原因", MAX_REASON, false)?,
            now
        ],
    )?;
    Ok(())
}

enum UpsertOutcome {
    Created,
    Refreshed,
}

fn upsert_candidate(
    conn: &Connection,
    project_id: &str,
    candidate: &Candidate,
    now: &str,
) -> AppResult<UpsertOutcome> {
    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT id, status FROM novel_continuity_findings
             WHERE project_id = ?1 AND fingerprint = ?2",
            params![project_id, candidate.fingerprint],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((finding_id, status)) = existing {
        let next_status = if status == "stale" {
            "new"
        } else {
            status.as_str()
        };
        conn.execute(
            "UPDATE novel_continuity_findings
             SET rule_id = ?1, rule_version = ?2, rule_title = ?3, source = ?4,
                 severity = ?5, confidence = ?6, title = ?7, explanation = ?8,
                 target_type = ?9, target_id = ?10, target_label = ?11,
                 scope_chapter_id = ?12, scope_scene_id = ?13, status = ?14,
                 last_seen_at = ?15, updated_at = ?15,
                 status_reason = CASE WHEN ?14 = 'new' AND ?16 = 'stale' THEN ?17 ELSE status_reason END
             WHERE id = ?18 AND project_id = ?19",
            params![
                candidate.rule_id,
                candidate.rule_version,
                candidate.rule_title,
                candidate.source,
                candidate.severity,
                candidate.confidence,
                candidate.title,
                candidate.explanation,
                candidate.target_type,
                candidate.target_id,
                candidate.target_label,
                candidate.scope_chapter_id,
                candidate.scope_scene_id,
                next_status,
                now,
                status,
                "重新检出",
                finding_id,
                project_id
            ],
        )?;
        replace_evidence(conn, project_id, &finding_id, &candidate.evidence, now)?;
        if status == "stale" {
            append_history(
                conn,
                project_id,
                &finding_id,
                "stale",
                "new",
                "重新检出",
                now,
            )?;
        }
        return Ok(UpsertOutcome::Refreshed);
    }

    let finding_id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO novel_continuity_findings
            (id, project_id, rule_id, rule_version, rule_title, source, severity, confidence,
             title, explanation, target_type, target_id, target_label, scope_chapter_id,
             scope_scene_id, status, fingerprint, first_seen_at, last_seen_at,
             status_reason, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                 ?15, 'new', ?16, ?17, ?17, ?18, ?17, ?17)",
        params![
            finding_id,
            project_id,
            candidate.rule_id,
            candidate.rule_version,
            candidate.rule_title,
            candidate.source,
            candidate.severity,
            candidate.confidence,
            candidate.title,
            candidate.explanation,
            candidate.target_type,
            candidate.target_id,
            candidate.target_label,
            candidate.scope_chapter_id,
            candidate.scope_scene_id,
            candidate.fingerprint,
            now,
            "规则检出",
        ],
    )?;
    replace_evidence(conn, project_id, &finding_id, &candidate.evidence, now)?;
    append_history(conn, project_id, &finding_id, "", "new", "规则检出", now)?;
    Ok(UpsertOutcome::Created)
}

fn prune_runs(conn: &Connection, project_id: &str) -> AppResult<()> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_continuity_runs WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    if count >= MAX_RUNS {
        let oldest: Option<String> = conn
            .query_row(
                "SELECT id FROM novel_continuity_runs WHERE project_id = ?1
                 ORDER BY started_at, id LIMIT 1",
                params![project_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = oldest {
            conn.execute(
                "DELETE FROM novel_continuity_runs WHERE id = ?1 AND project_id = ?2",
                params![id, project_id],
            )?;
        }
    }
    Ok(())
}

fn read_rules() -> Vec<NovelContinuityRuleInfo> {
    RULE_DEFS
        .iter()
        .map(|rule| NovelContinuityRuleInfo {
            id: rule.id.into(),
            version: rule.version,
            title: rule.title.into(),
            source: rule.source.into(),
            severity: rule.severity.into(),
            confidence: rule.confidence,
            description: rule.description.into(),
        })
        .collect()
}

fn read_runs(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelContinuityRun>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, scope_kind, scope_id, scope_name, rule_ids_json, source,
                status, findings_total, new_count, stale_count, error, started_at, ended_at,
                created_at
         FROM novel_continuity_runs WHERE project_id = ?1
         ORDER BY started_at DESC LIMIT 20",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, String>(7)?,
            row.get::<_, i64>(8)?,
            row.get::<_, i64>(9)?,
            row.get::<_, i64>(10)?,
            row.get::<_, String>(11)?,
            row.get::<_, String>(12)?,
            row.get::<_, String>(13)?,
            row.get::<_, String>(14)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (
            id,
            project_id,
            scope_kind,
            scope_id,
            scope_name,
            rule_ids_json,
            source,
            status,
            findings_total,
            new_count,
            stale_count,
            error,
            started_at,
            ended_at,
            created_at,
        ) = row?;
        out.push(NovelContinuityRun {
            id,
            project_id,
            scope_kind,
            scope_id,
            scope_name,
            rule_ids: serde_json::from_str(&rule_ids_json).unwrap_or_default(),
            source,
            status,
            findings_total,
            new_count,
            stale_count,
            error,
            started_at,
            ended_at,
            created_at,
        });
    }
    Ok(out)
}

fn read_findings(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelContinuityFinding>> {
    let mut evidence_by_finding: HashMap<String, Vec<NovelContinuityEvidence>> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT id, project_id, finding_id, ref_type, ref_id, role, label, excerpt, created_at
         FROM novel_continuity_finding_evidence WHERE project_id = ?1
         ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(NovelContinuityEvidence {
            id: row.get(0)?,
            project_id: row.get(1)?,
            finding_id: row.get(2)?,
            ref_type: row.get(3)?,
            ref_id: row.get(4)?,
            role: row.get(5)?,
            label: row.get(6)?,
            excerpt: row.get(7)?,
            created_at: row.get(8)?,
        })
    })?;
    for row in rows {
        let item = row?;
        evidence_by_finding
            .entry(item.finding_id.clone())
            .or_default()
            .push(item);
    }

    let mut history_by_finding: HashMap<String, Vec<NovelContinuityHistoryEntry>> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT id, project_id, finding_id, from_status, to_status, reason, changed_at
         FROM novel_continuity_finding_history WHERE project_id = ?1
         ORDER BY changed_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(NovelContinuityHistoryEntry {
            id: row.get(0)?,
            project_id: row.get(1)?,
            finding_id: row.get(2)?,
            from_status: row.get(3)?,
            to_status: row.get(4)?,
            reason: row.get(5)?,
            changed_at: row.get(6)?,
        })
    })?;
    for row in rows {
        let item = row?;
        history_by_finding
            .entry(item.finding_id.clone())
            .or_default()
            .push(item);
    }

    let mut stmt = conn.prepare(
        "SELECT f.id, f.project_id, f.rule_id, f.rule_version, f.rule_title, f.source,
                f.severity, f.confidence, f.title, f.explanation, f.target_type,
                f.target_id, f.target_label, f.scope_chapter_id, f.scope_scene_id,
                COALESCE(c.title, '') AS scope_chapter_title,
                COALESCE(s.title, '') AS scope_scene_title,
                f.status, f.fingerprint, f.first_seen_at, f.last_seen_at,
                f.status_reason, f.created_at, f.updated_at
         FROM novel_continuity_findings f
         LEFT JOIN novel_chapters c ON c.id = f.scope_chapter_id
         LEFT JOIN novel_scene_plans s ON s.id = f.scope_scene_id
         WHERE f.project_id = ?1
         ORDER BY CASE f.status
             WHEN 'new' THEN 0 WHEN 'accepted' THEN 1 WHEN 'stale' THEN 2
             WHEN 'fixed' THEN 3 ELSE 4 END,
             CASE f.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
             f.updated_at DESC",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        let id: String = row.get(0)?;
        Ok(NovelContinuityFinding {
            id: id.clone(),
            project_id: row.get(1)?,
            rule_id: row.get(2)?,
            rule_version: row.get(3)?,
            rule_title: row.get(4)?,
            source: row.get(5)?,
            severity: row.get(6)?,
            confidence: row.get(7)?,
            title: row.get(8)?,
            explanation: row.get(9)?,
            target_type: row.get(10)?,
            target_id: row.get(11)?,
            target_label: row.get(12)?,
            scope_chapter_id: row.get(13)?,
            scope_scene_id: row.get(14)?,
            scope_chapter_title: row.get(15)?,
            scope_scene_title: row.get(16)?,
            status: row.get(17)?,
            fingerprint: row.get(18)?,
            first_seen_at: row.get(19)?,
            last_seen_at: row.get(20)?,
            status_reason: row.get(21)?,
            created_at: row.get(22)?,
            updated_at: row.get(23)?,
            evidence: evidence_by_finding.remove(&id).unwrap_or_default(),
            history: history_by_finding.remove(&id).unwrap_or_default(),
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn summary(
    findings: &[NovelContinuityFinding],
    runs: &[NovelContinuityRun],
) -> NovelContinuitySummary {
    let mut summary = NovelContinuitySummary {
        total: findings.len() as i64,
        new_count: 0,
        accepted: 0,
        dismissed: 0,
        fixed: 0,
        stale: 0,
        high: 0,
        medium: 0,
        low: 0,
        last_run_at: String::new(),
        last_run_scope: String::new(),
    };
    for finding in findings {
        match finding.status.as_str() {
            "new" => summary.new_count += 1,
            "accepted" => summary.accepted += 1,
            "dismissed" => summary.dismissed += 1,
            "fixed" => summary.fixed += 1,
            "stale" => summary.stale += 1,
            _ => {}
        }
        match finding.severity.as_str() {
            "high" => summary.high += 1,
            "medium" => summary.medium += 1,
            "low" => summary.low += 1,
            _ => {}
        }
    }
    if let Some(run) = runs.first() {
        summary.last_run_at = run.started_at.clone();
        summary.last_run_scope = run.scope_name.clone();
    }
    summary
}

pub fn continuity_snapshot_impl(db: &Db, project_id: &str) -> AppResult<NovelContinuitySnapshot> {
    db.with_read(|conn| {
        ensure_project(conn, project_id, false)?;
        let findings = read_findings(conn, project_id)?;
        let runs = read_runs(conn, project_id)?;
        Ok(NovelContinuitySnapshot {
            summary: summary(&findings, &runs),
            findings,
            runs,
            rules: read_rules(),
        })
    })
}

fn selected_rules(rule_ids: &[String]) -> AppResult<Vec<&'static RuleDef>> {
    if rule_ids.is_empty() {
        return Ok(RULE_DEFS.iter().collect());
    }
    if rule_ids.len() > RULE_DEFS.len() {
        return Err(AppError::Validation("规则数量超过上限".into()));
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for id in rule_ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        if id == AI_RULE_ID {
            return Err(AppError::Validation(
                "AI 建议必须通过 AI 导入接口，不能参与确定性运行".into(),
            ));
        }
        let rule =
            rule_def(id).ok_or_else(|| AppError::Validation(format!("未知连续性规则：{id}")))?;
        out.push(rule);
    }
    if out.is_empty() {
        return Err(AppError::Validation("至少选择一条连续性规则".into()));
    }
    Ok(out)
}

pub fn continuity_run_impl(
    db: &Db,
    project_id: &str,
    scope_kind: &str,
    scope_id: Option<&str>,
    rule_ids: Vec<String>,
) -> AppResult<NovelContinuityRunResult> {
    let scope_kind = validate_enum(scope_kind, "检查范围", CONTINUITY_SCOPES)?;
    let scope_id = normalize_optional_id(scope_id.map(|value| value.to_string()));
    let selected = selected_rules(&rule_ids)?;
    let started_at = now_iso();
    db.with_transaction(|conn| {
        ensure_project(conn, project_id, true)?;
        let data = load_data(conn, project_id)?;
        let scope_name = scope_name(&data, &scope_kind, scope_id.as_deref())?;
        let candidates = build_candidates(&data, &selected);
        let mut scoped: Vec<Candidate> = candidates
            .into_iter()
            .filter(|candidate| {
                scope_matches(
                    &scope_kind,
                    scope_id.as_deref(),
                    candidate.scope_chapter_id.as_deref(),
                    candidate.scope_scene_id.as_deref(),
                )
            })
            .collect();
        scoped.sort_by(|left, right| left.fingerprint.cmp(&right.fingerprint));
        scoped.dedup_by(|left, right| left.fingerprint == right.fingerprint);

        let existing_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_continuity_findings WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        let existing_match_count = conn
            .prepare("SELECT fingerprint FROM novel_continuity_findings WHERE project_id = ?1")?
            .query_map(params![project_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let existing_set: HashSet<String> = existing_match_count.into_iter().collect();
        let new_candidates = scoped
            .iter()
            .filter(|candidate| !existing_set.contains(&candidate.fingerprint))
            .count() as i64;
        if existing_count + new_candidates > MAX_FINDINGS {
            return Err(AppError::Validation(format!(
                "每个项目最多保留 {MAX_FINDINGS} 条连续性 Finding，请先清理低价值结果"
            )));
        }

        let run_id = uuid::Uuid::new_v4().to_string();
        let mut created_count = 0i64;
        let mut refreshed_count = 0i64;
        let mut matched = HashSet::new();
        for candidate in &scoped {
            match upsert_candidate(conn, project_id, candidate, &started_at)? {
                UpsertOutcome::Created => created_count += 1,
                UpsertOutcome::Refreshed => refreshed_count += 1,
            }
            matched.insert(candidate.fingerprint.clone());
        }

        let mut stale_count = 0i64;
        let mut stmt = conn.prepare(
            "SELECT id, status, fingerprint, rule_id, scope_chapter_id, scope_scene_id
             FROM novel_continuity_findings WHERE project_id = ?1",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })?;
        let selected_rule_ids: HashSet<&str> = selected.iter().map(|rule| rule.id).collect();
        let mut stale_targets = Vec::new();
        for row in rows {
            let (id, status, fp, rule_id, chapter_id, scene_id) = row?;
            if matched.contains(&fp)
                || !selected_rule_ids.contains(rule_id.as_str())
                || !matches!(status.as_str(), "new" | "accepted")
                || !scope_matches(
                    &scope_kind,
                    scope_id.as_deref(),
                    chapter_id.as_deref(),
                    scene_id.as_deref(),
                )
            {
                continue;
            }
            stale_targets.push((id, status));
        }
        for (finding_id, old_status) in stale_targets {
            conn.execute(
                "UPDATE novel_continuity_findings
                 SET status = 'stale', status_reason = ?1, updated_at = ?2
                 WHERE id = ?3 AND project_id = ?4",
                params![
                    "本轮检查未再检出，需重新核实",
                    started_at,
                    finding_id,
                    project_id
                ],
            )?;
            append_history(
                conn,
                project_id,
                &finding_id,
                &old_status,
                "stale",
                "本轮检查未再检出，需重新核实",
                &started_at,
            )?;
            stale_count += 1;
        }

        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_continuity_findings WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        let ended_at = now_iso();
        let selected_ids: Vec<String> = selected.iter().map(|rule| rule.id.to_string()).collect();
        let source = rule_source_label(&selected);
        prune_runs(conn, project_id)?;
        conn.execute(
            "INSERT INTO novel_continuity_runs
                (id, project_id, scope_kind, scope_id, scope_name, rule_ids_json, source,
                 status, findings_total, new_count, stale_count, error, started_at, ended_at,
                 created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'completed', ?8, ?9, ?10, '', ?11, ?12, ?11)",
            params![
                run_id,
                project_id,
                scope_kind,
                scope_id,
                scope_name,
                serde_json::to_string(&selected_ids).unwrap_or_else(|_| "[]".into()),
                source,
                total,
                created_count,
                stale_count,
                started_at,
                ended_at,
            ],
        )?;
        let run = NovelContinuityRun {
            id: run_id,
            project_id: project_id.to_string(),
            scope_kind,
            scope_id,
            scope_name,
            rule_ids: selected_ids,
            source: source.into(),
            status: "completed".into(),
            findings_total: total,
            new_count: created_count,
            stale_count,
            error: String::new(),
            started_at: started_at.clone(),
            ended_at,
            created_at: started_at,
        };
        Ok(NovelContinuityRunResult {
            run,
            created_count,
            refreshed_count,
            stale_count,
        })
    })
}

fn validate_status_transition(from: &str, to: &str) -> AppResult<()> {
    let allowed = match from {
        "new" => matches!(to, "accepted" | "dismissed"),
        "accepted" => matches!(to, "fixed" | "dismissed"),
        "stale" => matches!(to, "new" | "accepted" | "dismissed"),
        "dismissed" => to == "new",
        "fixed" => false,
        _ => false,
    };
    if allowed {
        Ok(())
    } else {
        Err(AppError::Validation(format!(
            "连续性 Finding 不能从 {from} 流转到 {to}"
        )))
    }
}

pub fn finding_update_impl(
    db: &Db,
    project_id: &str,
    finding_id: &str,
    status: &str,
    reason: &str,
) -> AppResult<()> {
    let status = validate_enum(status, "Finding 状态", CONTINUITY_STATUSES)?;
    let reason = validate_text(reason, "状态原因", MAX_REASON, false)?;
    let now = now_iso();
    db.with_transaction(|conn| {
        ensure_project(conn, project_id, true)?;
        let current: Option<String> = conn
            .query_row(
                "SELECT status FROM novel_continuity_findings
                 WHERE id = ?1 AND project_id = ?2",
                params![finding_id, project_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(current) = current else {
            return Err(AppError::NotFound("连续性 Finding 不存在".into()));
        };
        validate_status_transition(&current, &status)?;
        conn.execute(
            "UPDATE novel_continuity_findings
             SET status = ?1, status_reason = ?2, updated_at = ?3
             WHERE id = ?4 AND project_id = ?5",
            params![status, reason, now, finding_id, project_id],
        )?;
        append_history(
            conn, project_id, finding_id, &current, &status, &reason, &now,
        )?;
        Ok(())
    })
}

/// 删除已归档的 Finding，释放「最多 500 条」上限。
///
/// 只允许 dismissed / fixed / stale 三种终态：new / accepted 仍在处理中，
/// 删除会丢失待办与证据，必须由作者先改状态。证据与状态历史由外键级联删除。
pub fn finding_delete_impl(db: &Db, project_id: &str, finding_id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        ensure_project(conn, project_id, true)?;
        let status: Option<String> = conn
            .query_row(
                "SELECT status FROM novel_continuity_findings
                 WHERE id = ?1 AND project_id = ?2",
                params![finding_id, project_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(status) = status else {
            return Err(AppError::NotFound("连续性 Finding 不存在".into()));
        };
        if !matches!(status.as_str(), "dismissed" | "fixed" | "stale") {
            return Err(AppError::Validation(format!(
                "只能删除已驳回、已修复或已失效的连续性 Finding（当前 {status}）；请先处理该 Finding"
            )));
        }
        conn.execute(
            "DELETE FROM novel_continuity_findings WHERE id = ?1 AND project_id = ?2",
            params![finding_id, project_id],
        )?;
        Ok(())
    })
}

fn ai_candidate_to_candidate(
    data: &ContinuityData,
    candidate: &NovelContinuityAiCandidate,
) -> AppResult<Candidate> {
    let title = validate_text(&candidate.title, "AI 建议标题", MAX_TITLE, false)?;
    let explanation = validate_text(&candidate.explanation, "AI 建议说明", MAX_TEXT, false)?;
    let severity = validate_enum(&candidate.severity, "AI 建议严重度", CONTINUITY_SEVERITIES)?;
    if !(0.05..=0.95).contains(&candidate.confidence) {
        return Err(AppError::Validation(
            "AI 建议置信度必须在 0.05 到 0.95 之间".into(),
        ));
    }
    let target_type = validate_enum(
        &candidate.target_type,
        "AI 建议目标类型",
        CONTINUITY_TARGET_TYPES,
    )?;
    let target_id = validate_text(&candidate.target_id, "AI 建议目标", MAX_TITLE, false)?;
    if !data.target_exists(&target_type, &target_id) {
        return Err(AppError::Validation(
            "AI 建议目标不存在或不属于当前项目".into(),
        ));
    }
    let scope_chapter_id = normalize_optional_id(candidate.scope_chapter_id.clone());
    let scope_scene_id = normalize_optional_id(candidate.scope_scene_id.clone());
    if let Some(chapter_id) = scope_chapter_id.as_deref() {
        if !data.chapters.contains_key(chapter_id) {
            return Err(AppError::Validation("AI 建议章节不属于当前项目".into()));
        }
    }
    if let Some(scene_id) = scope_scene_id.as_deref() {
        let scene = data
            .scenes
            .get(scene_id)
            .ok_or_else(|| AppError::Validation("AI 建议场景不属于当前项目".into()))?;
        if let Some(chapter_id) = scope_chapter_id.as_deref() {
            if scene.chapter_id != chapter_id {
                return Err(AppError::Validation("AI 建议场景与章节范围不一致".into()));
            }
        }
    }
    if candidate.evidence.len() > MAX_EVIDENCE.saturating_sub(1) {
        return Err(AppError::Validation(format!(
            "AI 建议最多 {} 条证据（另加目标证据）",
            MAX_EVIDENCE - 1
        )));
    }
    let mut evidence_drafts = Vec::new();
    for draft in &candidate.evidence {
        let ref_type = validate_enum(&draft.ref_type, "AI 证据类型", CONTINUITY_EVIDENCE_TYPES)?;
        let ref_id = validate_text(&draft.ref_id, "AI 证据对象", MAX_TITLE, false)?;
        if !data.evidence_ref_exists(&ref_type, &ref_id) {
            return Err(AppError::Validation(
                "AI 证据对象不存在或不属于当前项目".into(),
            ));
        }
        let label = if draft.label.trim().is_empty() {
            data.target_label(&ref_type, &ref_id)
        } else {
            draft.label.clone()
        };
        evidence_drafts.push(evidence(
            &ref_type,
            &ref_id,
            &draft.role,
            &label,
            &draft.excerpt,
        ));
    }
    evidence_drafts.push(evidence(
        &target_type,
        &target_id,
        "target",
        &data.target_label(&target_type, &target_id),
        "",
    ));
    let target_label = data.target_label(&target_type, &target_id);
    Ok(Candidate {
        rule_id: AI_RULE_ID.into(),
        rule_version: AI_RULE_VERSION,
        rule_title: "AI 连续性建议".into(),
        source: "ai_suggestion".into(),
        severity,
        confidence: candidate.confidence,
        title: title.clone(),
        explanation,
        target_type,
        target_id,
        target_label,
        scope_chapter_id,
        scope_scene_id,
        fingerprint: fingerprint(
            AI_RULE_ID,
            &candidate.target_type,
            &candidate.target_id,
            &title,
        ),
        evidence: evidence_drafts,
    })
}

pub fn ai_import_impl(
    db: &Db,
    project_id: &str,
    candidates: Vec<NovelContinuityAiCandidate>,
) -> AppResult<NovelContinuityRunResult> {
    if candidates.is_empty() {
        return Err(AppError::Validation("至少提供一条 AI 建议".into()));
    }
    if candidates.len() > 20 {
        return Err(AppError::Validation("单次最多导入 20 条 AI 建议".into()));
    }
    let started_at = now_iso();
    db.with_transaction(|conn| {
        ensure_project(conn, project_id, true)?;
        let data = load_data(conn, project_id)?;
        let normalized: Vec<Candidate> = candidates
            .iter()
            .map(|candidate| ai_candidate_to_candidate(&data, candidate))
            .collect::<AppResult<Vec<_>>>()?;
        let existing_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_continuity_findings WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        let existing_set: HashSet<String> = conn
            .prepare("SELECT fingerprint FROM novel_continuity_findings WHERE project_id = ?1")?
            .query_map(params![project_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .collect();
        let new_count = normalized
            .iter()
            .filter(|candidate| !existing_set.contains(&candidate.fingerprint))
            .count() as i64;
        if existing_count + new_count > MAX_FINDINGS {
            return Err(AppError::Validation(format!(
                "每个项目最多保留 {MAX_FINDINGS} 条连续性 Finding"
            )));
        }
        let run_id = uuid::Uuid::new_v4().to_string();
        let mut created_count = 0i64;
        let mut refreshed_count = 0i64;
        for candidate in &normalized {
            match upsert_candidate(conn, project_id, candidate, &started_at)? {
                UpsertOutcome::Created => created_count += 1,
                UpsertOutcome::Refreshed => refreshed_count += 1,
            }
        }
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_continuity_findings WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        let ended_at = now_iso();
        prune_runs(conn, project_id)?;
        conn.execute(
            "INSERT INTO novel_continuity_runs
                (id, project_id, scope_kind, scope_id, scope_name, rule_ids_json, source,
                 status, findings_total, new_count, stale_count, error, started_at, ended_at,
                 created_at)
             VALUES (?1, ?2, 'book', NULL, '全书', ?3, 'ai_suggestion', 'completed',
                     ?4, ?5, 0, '', ?6, ?7, ?6)",
            params![
                run_id,
                project_id,
                serde_json::to_string(&[AI_RULE_ID]).unwrap_or_else(|_| "[]".into()),
                total,
                created_count,
                started_at,
                ended_at,
            ],
        )?;
        let run = NovelContinuityRun {
            id: run_id,
            project_id: project_id.to_string(),
            scope_kind: "book".into(),
            scope_id: None,
            scope_name: "全书".into(),
            rule_ids: vec![AI_RULE_ID.into()],
            source: "ai_suggestion".into(),
            status: "completed".into(),
            findings_total: total,
            new_count: created_count,
            stale_count: 0,
            error: String::new(),
            started_at: started_at.clone(),
            ended_at,
            created_at: started_at,
        };
        Ok(NovelContinuityRunResult {
            run,
            created_count,
            refreshed_count,
            stale_count: 0,
        })
    })
}

// ── Tauri 命令 ───────────────────────────────────────────────────────

#[tauri::command]
pub fn novel_continuity_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelContinuitySnapshot> {
    continuity_snapshot_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_continuity_run(
    db: State<'_, Arc<Db>>,
    project_id: String,
    scope_kind: String,
    scope_id: Option<String>,
    rule_ids: Vec<String>,
) -> AppResult<NovelContinuityRunResult> {
    continuity_run_impl(&db, &project_id, &scope_kind, scope_id.as_deref(), rule_ids)
}

#[tauri::command]
pub fn novel_continuity_finding_update(
    db: State<'_, Arc<Db>>,
    project_id: String,
    finding_id: String,
    status: String,
    reason: String,
) -> AppResult<NovelContinuityOk> {
    finding_update_impl(&db, &project_id, &finding_id, &status, &reason)?;
    Ok(NovelContinuityOk { ok: true })
}

#[tauri::command]
pub fn novel_continuity_finding_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    finding_id: String,
) -> AppResult<NovelContinuityOk> {
    finding_delete_impl(&db, &project_id, &finding_id)?;
    Ok(NovelContinuityOk { ok: true })
}

#[tauri::command]
pub fn novel_continuity_ai_import(
    db: State<'_, Arc<Db>>,
    project_id: String,
    candidates: Vec<NovelContinuityAiCandidate>,
) -> AppResult<NovelContinuityRunResult> {
    ai_import_impl(&db, &project_id, candidates)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::project_workspace::{workspace_project_save_impl, WorkspaceProject};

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

    fn insert_chapter(db: &Db, project_id: &str, title: &str, content: &str) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let words = content.chars().filter(|ch| !ch.is_whitespace()).count() as i64;
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_chapters
                    (id, project_id, volume_id, title, content, word_count, sort_order,
                     created_at, updated_at)
                 VALUES (?1, ?2, NULL, ?3, ?4, ?5, 0, ?6, ?6)",
                params![id, project_id, title, content, words, now],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn insert_worldview(db: &Db, project_id: &str, name: &str) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_worldview_entries
                    (id, project_id, kind, name, description, tags, sort_order, created_at,
                     updated_at)
                 VALUES (?1, ?2, 'location', ?3, '', '[]', 0, ?4, ?4)",
                params![id, project_id, name, now],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn insert_scene(
        db: &Db,
        project_id: &str,
        chapter_id: &str,
        title: &str,
        location_id: Option<&str>,
        status: &str,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_scene_plans
                    (id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                     conflict, outcome, pov_character_id, location_id, story_time_ref,
                     target_word_count, emotional_start, emotional_end, status, created_at,
                     updated_at)
                 VALUES (?1, ?2, ?3, ?4, '', 0, '', '', '', NULL, ?5, '', 0, '', '', ?6,
                         ?7, ?7)",
                params![id, project_id, chapter_id, title, location_id, status, now],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn insert_event(
        db: &Db,
        project_id: &str,
        title: &str,
        time_kind: &str,
        start_value: &str,
        end_value: &str,
        anchor: Option<&str>,
        location_id: Option<&str>,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_timeline_events
                    (id, project_id, title, summary, time_kind, start_value, end_value,
                     time_precision, calendar_ref, relative_anchor_event_id, relative_offset,
                     location_id, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '', ?4, ?5, ?6, 'unknown', '', ?7, '', ?8, 'planned',
                         ?9, ?9)",
                params![
                    id,
                    project_id,
                    title,
                    time_kind,
                    start_value,
                    end_value,
                    anchor,
                    location_id,
                    now
                ],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn insert_thread(db: &Db, project_id: &str, title: &str, status: &str) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_story_threads
                    (id, project_id, thread_kind, title, description, status, importance,
                     expected_payoff, actual_payoff, created_at, updated_at)
                 VALUES (?1, ?2, 'clue', ?3, '', ?4, 3, '', '', ?5, ?5)",
                params![id, project_id, title, status, now],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn insert_link(
        db: &Db,
        project_id: &str,
        thread_id: &str,
        role: &str,
        target_type: &str,
        target_id: &str,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_story_thread_links
                    (id, project_id, thread_id, role, target_type, target_id, note,
                     created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7)",
                params![id, project_id, thread_id, role, target_type, target_id, now],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn insert_relation(
        db: &Db,
        project_id: &str,
        from: &str,
        to: &str,
        relation_type: &str,
        hard: bool,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_timeline_event_relations
                    (id, project_id, from_event_id, to_event_id, relation_type,
                     hard_constraint, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, ?7)",
                params![
                    id,
                    project_id,
                    from,
                    to,
                    relation_type,
                    if hard { 1 } else { 0 },
                    now
                ],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn insert_presentation(
        db: &Db,
        project_id: &str,
        event_id: &str,
        chapter_id: &str,
        scene_id: Option<&str>,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_event_presentations
                    (id, project_id, event_id, chapter_id, scene_id, presentation_order,
                     presentation_mode, disclosure_level, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, 'present', 'full', '', ?6, ?6)",
                params![id, project_id, event_id, chapter_id, scene_id, now],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn insert_scene_link(
        db: &Db,
        project_id: &str,
        scene_id: &str,
        entity_type: &str,
        entity_id: &str,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_scene_links
                    (id, project_id, scene_id, entity_type, entity_id, role, note,
                     created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'participant', '', ?6)",
                params![id, project_id, scene_id, entity_type, entity_id, now],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn find_by_rule<'a>(
        snapshot: &'a NovelContinuitySnapshot,
        rule_id: &str,
    ) -> &'a NovelContinuityFinding {
        snapshot
            .findings
            .iter()
            .find(|finding| finding.rule_id == rule_id)
            .unwrap_or_else(|| panic!("缺少规则 {rule_id} 的 Finding"))
    }

    #[test]
    fn migration_creates_continuity_tables_and_rule_metadata() {
        let db = memdb();
        let project = novel_project(&db, "连续性迁移");
        db.with_conn(|conn| {
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert!(version >= 112);
            for table in [
                "novel_continuity_runs",
                "novel_continuity_findings",
                "novel_continuity_finding_evidence",
                "novel_continuity_finding_history",
            ] {
                let exists: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    params![table],
                    |row| row.get(0),
                )?;
                assert_eq!(exists, 1, "缺少表 {table}");
            }
            Ok(())
        })
        .unwrap();
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        assert!(snapshot.findings.is_empty());
        assert!(snapshot.runs.is_empty());
        assert_eq!(snapshot.rules.len(), RULE_DEFS.len());
        assert!(snapshot
            .rules
            .iter()
            .any(|rule| rule.id == "thread.resolved_without_actual"));
    }

    #[test]
    fn run_deduplicates_and_marks_stale_then_reactivates() {
        let db = memdb();
        let project = novel_project(&db, "连续性去重");
        let chapter = insert_chapter(&db, &project.id, "第一章", "城门开了。");
        let thread = insert_thread(&db, &project.id, "铜钥匙", "resolved");
        let rules = vec!["thread.resolved_without_actual".to_string()];

        let first = continuity_run_impl(&db, &project.id, "book", None, rules.clone()).unwrap();
        assert_eq!(first.created_count, 1);
        assert_eq!(first.refreshed_count, 0);
        assert_eq!(first.run.source, "deterministic");
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(snapshot.summary.total, 1);
        assert_eq!(snapshot.summary.new_count, 1);
        assert_eq!(
            find_by_rule(&snapshot, "thread.resolved_without_actual").status,
            "new"
        );

        let second = continuity_run_impl(&db, &project.id, "book", None, rules.clone()).unwrap();
        assert_eq!(second.created_count, 0);
        assert_eq!(second.refreshed_count, 1);
        assert_eq!(second.stale_count, 0);

        db.with_conn(|conn| {
            conn.execute(
                "UPDATE novel_story_threads SET status = 'planned', updated_at = ?1
                 WHERE id = ?2",
                params![now_iso(), thread],
            )?;
            Ok(())
        })
        .unwrap();
        let both_rules = vec![
            "thread.resolved_without_actual".to_string(),
            "thread.no_setup_position".to_string(),
        ];
        let third = continuity_run_impl(&db, &project.id, "book", None, both_rules).unwrap();
        assert_eq!(third.created_count, 1);
        assert_eq!(third.refreshed_count, 0);
        assert_eq!(third.stale_count, 1);
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        let resolved = find_by_rule(&snapshot, "thread.resolved_without_actual");
        assert_eq!(resolved.status, "stale");
        assert_eq!(resolved.history.last().unwrap().to_status, "stale");
        assert_eq!(
            resolved.history.last().unwrap().reason,
            "本轮检查未再检出，需重新核实"
        );
        assert_eq!(
            find_by_rule(&snapshot, "thread.no_setup_position").status,
            "new"
        );

        db.with_conn(|conn| {
            conn.execute(
                "UPDATE novel_story_threads SET status = 'resolved', updated_at = ?1
                 WHERE id = ?2",
                params![now_iso(), thread],
            )?;
            Ok(())
        })
        .unwrap();
        let fourth = continuity_run_impl(
            &db,
            &project.id,
            "book",
            None,
            vec!["thread.resolved_without_actual".to_string()],
        )
        .unwrap();
        assert_eq!(fourth.created_count, 0);
        assert_eq!(fourth.stale_count, 0);
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        let resolved = find_by_rule(&snapshot, "thread.resolved_without_actual");
        assert_eq!(resolved.status, "new");
        assert_eq!(resolved.history.last().unwrap().from_status, "stale");
        assert_eq!(resolved.history.last().unwrap().to_status, "new");

        // 章节范围不应命中无章节定位的 Thread Finding，也不能把它标成 stale。
        let chapter_run = continuity_run_impl(
            &db,
            &project.id,
            "chapter",
            Some(&chapter),
            vec!["thread.resolved_without_actual".to_string()],
        )
        .unwrap();
        assert_eq!(chapter_run.created_count, 0);
        assert_eq!(chapter_run.stale_count, 0);
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(
            find_by_rule(&snapshot, "thread.resolved_without_actual").status,
            "new"
        );
    }

    #[test]
    fn timeline_rules_report_interval_and_hard_order_conflicts() {
        let db = memdb();
        let project = novel_project(&db, "连续性时间");
        let chapter = insert_chapter(&db, &project.id, "第一章", "开战。");
        let later = insert_event(
            &db,
            &project.id,
            "城门开战",
            "absolute",
            "2026-01-05",
            "",
            None,
            None,
        );
        let earlier = insert_event(
            &db,
            &project.id,
            "撤离渡口",
            "absolute",
            "2026-01-01",
            "",
            None,
            None,
        );
        let interval = insert_event(
            &db,
            &project.id,
            "围城",
            "interval",
            "2026-02-10",
            "2026-02-01",
            None,
            None,
        );
        insert_relation(&db, &project.id, &later, &earlier, "before", true);
        insert_presentation(&db, &project.id, &earlier, &chapter, None);
        let rules = vec![
            "timeline.interval_end_before_start".to_string(),
            "timeline.hard_order_violation".to_string(),
        ];
        let result = continuity_run_impl(&db, &project.id, "book", None, rules.clone()).unwrap();
        assert_eq!(result.created_count, 2);
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        let interval_finding = find_by_rule(&snapshot, "timeline.interval_end_before_start");
        assert_eq!(interval_finding.status, "new");
        assert_eq!(interval_finding.severity, "high");
        assert!(interval_finding.explanation.contains("2026-02-10"));
        assert_eq!(interval_finding.evidence.len(), 1);
        let order = find_by_rule(&snapshot, "timeline.hard_order_violation");
        assert_eq!(order.status, "new");
        assert!(order.explanation.contains("城门开战"));
        assert!(order
            .evidence
            .iter()
            .any(|e| e.ref_type == "timeline_relation"));
        assert_eq!(interval_finding.target_id, interval);
    }

    #[test]
    fn scene_rules_show_conflict_and_missing_scene_link_with_evidence() {
        let db = memdb();
        let project = novel_project(&db, "连续性场景");
        let chapter = insert_chapter(&db, &project.id, "第一章", "北门夜战。");
        let north_gate = insert_worldview(&db, &project.id, "北门");
        let ferry = insert_worldview(&db, &project.id, "渡口");
        let scene = insert_scene(
            &db,
            &project.id,
            &chapter,
            "北门夜战",
            Some(&north_gate),
            "planned",
        );
        let gate_event = insert_event(
            &db,
            &project.id,
            "城门开战",
            "absolute",
            "2026-01-01",
            "",
            None,
            Some(&ferry),
        );
        let ferry_event = insert_event(
            &db,
            &project.id,
            "渡口撤离",
            "absolute",
            "2026-01-02",
            "",
            None,
            Some(&ferry),
        );
        insert_scene_link(&db, &project.id, &scene, "timeline_event", &gate_event);
        insert_presentation(&db, &project.id, &ferry_event, &chapter, Some(&scene));
        let rules = vec![
            "scene.event_location_conflict".to_string(),
            "presentation.scene_event_not_linked".to_string(),
        ];
        let result =
            continuity_run_impl(&db, &project.id, "chapter", Some(&chapter), rules).unwrap();
        assert_eq!(result.created_count, 2);
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        let conflict = find_by_rule(&snapshot, "scene.event_location_conflict");
        assert_eq!(conflict.target_id, scene);
        assert_eq!(conflict.severity, "medium");
        assert!(conflict.explanation.contains("北门"));
        assert!(conflict.explanation.contains("渡口"));
        assert_eq!(conflict.evidence.len(), 4);
        let missing = find_by_rule(&snapshot, "presentation.scene_event_not_linked");
        assert_eq!(missing.severity, "low");
        assert!(missing
            .evidence
            .iter()
            .any(|e| e.ref_type == "presentation"));
        assert_eq!(missing.evidence.len(), 3);
        assert_eq!(missing.scope_scene_id.as_deref(), Some(scene.as_str()));
    }

    #[test]
    fn ai_import_is_a_suggestion_and_does_not_touch_facts() {
        let db = memdb();
        let project = novel_project(&db, "连续性 AI");
        let chapter = insert_chapter(&db, &project.id, "第一章", "原正文不动。");
        let thread = insert_thread(&db, &project.id, "药瓶标签", "planned");
        let before = db
            .with_read(|conn| {
                let content: String = conn.query_row(
                    "SELECT content FROM novel_chapters WHERE id = ?1",
                    params![chapter],
                    |row| row.get(0),
                )?;
                Ok(content)
            })
            .unwrap();
        let candidate = NovelContinuityAiCandidate {
            title: "药瓶标签可能缺少来源".into(),
            explanation: "AI 只是指出可能缺少来源，不自动修改线索。".into(),
            severity: "medium".into(),
            confidence: 0.6,
            target_type: "thread".into(),
            target_id: thread.clone(),
            scope_chapter_id: Some(chapter.clone()),
            scope_scene_id: None,
            evidence: vec![NovelContinuityEvidenceDraft {
                ref_type: "chapter".into(),
                ref_id: chapter.clone(),
                role: "mention".into(),
                label: "第一章".into(),
                excerpt: "药瓶".into(),
            }],
        };
        let result = ai_import_impl(&db, &project.id, vec![candidate.clone()]).unwrap();
        assert_eq!(result.created_count, 1);
        assert_eq!(result.run.source, "ai_suggestion");
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        let finding = snapshot.findings.first().unwrap();
        assert_eq!(finding.source, "ai_suggestion");
        assert_eq!(finding.rule_id, AI_RULE_ID);
        assert_eq!(finding.status, "new");
        assert_eq!(finding.target_type, "thread");
        assert!(finding
            .evidence
            .iter()
            .any(|e| e.ref_type == "thread" && e.role == "target"));
        let after = db
            .with_read(|conn| {
                let content: String = conn.query_row(
                    "SELECT content FROM novel_chapters WHERE id = ?1",
                    params![chapter],
                    |row| row.get(0),
                )?;
                let status: String = conn.query_row(
                    "SELECT status FROM novel_story_threads WHERE id = ?1",
                    params![thread],
                    |row| row.get(0),
                )?;
                Ok((content, status))
            })
            .unwrap();
        assert_eq!(after.0, before);
        assert_eq!(after.1, "planned");

        let second = ai_import_impl(&db, &project.id, vec![candidate]).unwrap();
        assert_eq!(second.created_count, 0);
        assert_eq!(second.refreshed_count, 1);
        assert_eq!(
            continuity_snapshot_impl(&db, &project.id)
                .unwrap()
                .findings
                .len(),
            1
        );
    }

    #[test]
    fn status_transitions_require_reason_and_archive_blocks_writes() {
        let db = memdb();
        let project = novel_project(&db, "连续性状态");
        let _chapter = insert_chapter(&db, &project.id, "第一章", "灯灭了。");
        insert_thread(&db, &project.id, "油灯", "planned");
        let result = continuity_run_impl(
            &db,
            &project.id,
            "book",
            None,
            vec!["thread.no_setup_position".to_string()],
        )
        .unwrap();
        assert_eq!(result.created_count, 1);
        let finding_id = continuity_snapshot_impl(&db, &project.id)
            .unwrap()
            .findings
            .first()
            .unwrap()
            .id
            .clone();

        let err =
            finding_update_impl(&db, &project.id, &finding_id, "fixed", "直接关闭").unwrap_err();
        assert!(err.to_string().contains("不能从 new 流转到 fixed"));
        let err = finding_update_impl(&db, &project.id, &finding_id, "accepted", " ").unwrap_err();
        assert!(err.to_string().contains("状态原因不能为空"));
        finding_update_impl(
            &db,
            &project.id,
            &finding_id,
            "accepted",
            "作者确认需要补充",
        )
        .unwrap();
        finding_update_impl(&db, &project.id, &finding_id, "fixed", "已补充设置位置").unwrap();
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        let finding = find_by_rule(&snapshot, "thread.no_setup_position");
        assert_eq!(finding.status, "fixed");
        assert_eq!(finding.history.len(), 3);
        assert_eq!(finding.history.last().unwrap().from_status, "accepted");

        // fixed 是终态：规则不再检出时不能自动改成 stale。
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE novel_story_threads SET status = 'abandoned', updated_at = ?1",
                params![now_iso()],
            )?;
            Ok(())
        })
        .unwrap();
        let rerun = continuity_run_impl(
            &db,
            &project.id,
            "book",
            None,
            vec!["thread.no_setup_position".to_string()],
        )
        .unwrap();
        assert_eq!(rerun.stale_count, 0);
        assert_eq!(
            find_by_rule(
                &continuity_snapshot_impl(&db, &project.id).unwrap(),
                "thread.no_setup_position",
            )
            .status,
            "fixed"
        );

        db.with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET status = 'archived', updated_at = ?1
                 WHERE id = ?2",
                params![now_iso(), project.id],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(continuity_snapshot_impl(&db, &project.id).is_ok());
        let err = continuity_run_impl(&db, &project.id, "book", None, vec![]).unwrap_err();
        assert!(err.to_string().contains("项目已归档"));
        let err =
            finding_update_impl(&db, &project.id, &finding_id, "new", "归档后重开").unwrap_err();
        assert!(err.to_string().contains("项目已归档"));
    }

    /// v112 清理：Finding 只能删终态（dismissed/fixed/stale），证据与历史级联。
    #[test]
    fn finding_delete_only_allows_terminal_statuses_and_cascades() {
        let db = memdb();
        let project = novel_project(&db, "连续性清理");
        insert_thread(&db, &project.id, "油灯", "planned");
        continuity_run_impl(
            &db,
            &project.id,
            "book",
            None,
            vec!["thread.no_setup_position".to_string()],
        )
        .unwrap();
        let finding_id = continuity_snapshot_impl(&db, &project.id)
            .unwrap()
            .findings
            .first()
            .unwrap()
            .id
            .clone();

        // 进行中（new）不能删，避免丢失待办与证据。
        let err = finding_delete_impl(&db, &project.id, &finding_id).unwrap_err();
        assert!(err.to_string().contains("只能删除"), "{err}");
        // 跨项目 / 不存在统一 NotFound，且不删除原行。
        let other = novel_project(&db, "另一本");
        assert!(matches!(
            finding_delete_impl(&db, &other.id, &finding_id).unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(matches!(
            finding_delete_impl(&db, &project.id, "missing-finding").unwrap_err(),
            AppError::NotFound(_)
        ));

        // 驳回后允许删除；手工补一条证据，验证外键级联。
        finding_update_impl(&db, &project.id, &finding_id, "dismissed", "误报").unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_continuity_finding_evidence
                 (id, project_id, finding_id, ref_type, ref_id, role, label, excerpt, created_at)
                 VALUES ('ev-1', ?1, ?2, 'chapter', 'ref-x', '', '', '', 'now')",
                params![project.id, finding_id],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        finding_delete_impl(&db, &project.id, &finding_id).unwrap();
        for table in [
            "novel_continuity_findings",
            "novel_continuity_finding_evidence",
            "novel_continuity_finding_history",
        ] {
            let count: i64 = db
                .with_read(|conn| {
                    Ok(conn.query_row(
                        &format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1"),
                        params![project.id],
                        |row| row.get(0),
                    )?)
                })
                .unwrap();
            assert_eq!(count, 0, "{table} 未级联清理");
        }

        // fixed 同样是终态：重新检出 → 确认 → 修复 → 允许删除。
        continuity_run_impl(
            &db,
            &project.id,
            "book",
            None,
            vec!["thread.no_setup_position".to_string()],
        )
        .unwrap();
        let fixed_id = continuity_snapshot_impl(&db, &project.id)
            .unwrap()
            .findings
            .first()
            .unwrap()
            .id
            .clone();
        finding_update_impl(&db, &project.id, &fixed_id, "accepted", "确认问题").unwrap();
        finding_update_impl(&db, &project.id, &fixed_id, "fixed", "已修复").unwrap();
        finding_delete_impl(&db, &project.id, &fixed_id).unwrap();
        assert!(continuity_snapshot_impl(&db, &project.id)
            .unwrap()
            .findings
            .is_empty());

        // 归档项目禁止删除（写入类命令统一要求 active）。
        continuity_run_impl(
            &db,
            &project.id,
            "book",
            None,
            vec!["thread.no_setup_position".to_string()],
        )
        .unwrap();
        let archived_id = continuity_snapshot_impl(&db, &project.id)
            .unwrap()
            .findings
            .first()
            .unwrap()
            .id
            .clone();
        finding_update_impl(&db, &project.id, &archived_id, "dismissed", "误报").unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET status = 'archived', updated_at = ?1 WHERE id = ?2",
                params![now_iso(), project.id],
            )?;
            Ok(())
        })
        .unwrap();
        let err = finding_delete_impl(&db, &project.id, &archived_id).unwrap_err();
        assert!(err.to_string().contains("项目已归档"));
    }

    #[test]
    fn project_isolation_keeps_findings_local() {
        let db = memdb();
        let project_a = novel_project(&db, "连续性隔离 A");
        let project_b = novel_project(&db, "连续性隔离 B");
        insert_thread(&db, &project_a.id, "A 钥匙", "resolved");
        insert_thread(&db, &project_b.id, "B 药瓶", "planned");
        continuity_run_impl(
            &db,
            &project_a.id,
            "book",
            None,
            vec!["thread.resolved_without_actual".to_string()],
        )
        .unwrap();
        assert_eq!(
            continuity_snapshot_impl(&db, &project_a.id)
                .unwrap()
                .findings
                .len(),
            1
        );
        assert!(continuity_snapshot_impl(&db, &project_b.id)
            .unwrap()
            .findings
            .is_empty());
    }
}
