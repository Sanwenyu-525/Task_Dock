//! 小说工作空间 v1.1 Phase 4：正文版本快照与修订审校（v107）。
//!
//! ## 边界
//! - **正文唯一事实来源**仍是 `novel_chapters.content`；快照是不可变历史副本，不参与编辑。
//! - 快照只在用户手动/里程碑创建，或恢复前自动创建，不跟随每次自动保存，避免数据库膨胀。
//! - 恢复是一次新写操作：先为当前正文创建 `pre_restore` 快照，再把历史内容写回章节；
//!   所有旧快照保留，不覆盖、不原地修改。
//! - Review Round / Issue 只记录审校过程；问题关闭不自动修改正文，正文变化也不自动关闭问题。
//! - 问题绑定正文版本后，快照按当前正文哈希计算「定位已失效」，不改写历史定位。
//!
//! ## 兼容
//! v107 只追加四表与索引/触发器，不改 v58/v59/v95/v102/v103/v106 已发布迁移；
//! 不改变章节自动保存命令与保存状态机。

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tauri::State;

use crate::agents::now_iso;
use crate::commands::project_workspace::{
    novel_chapter_get_impl, novel_chapter_save_content_in_conn,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};

pub const MIGRATION_107: (i64, &'static str) = (
    107,
    r#"
-- 正文快照：只追加、只读历史；恢复前也必须先留当前正文，避免覆盖无可回溯。
CREATE TABLE novel_manuscript_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL,
  revision_no INTEGER NOT NULL CHECK (revision_no >= 1),
  content TEXT NOT NULL,
  word_count INTEGER NOT NULL CHECK (word_count >= 0),
  char_count INTEGER NOT NULL CHECK (char_count >= 0),
  content_sha256 TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'milestone', 'pre_restore', 'export')),
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'author',
  created_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  UNIQUE (chapter_id, revision_no),
  FOREIGN KEY (chapter_id, project_id)
    REFERENCES novel_chapters(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_manuscript_revisions_chapter
  ON novel_manuscript_revisions(project_id, chapter_id, revision_no DESC);
CREATE INDEX idx_novel_manuscript_revisions_created
  ON novel_manuscript_revisions(project_id, created_at DESC);

-- 快照内容不可原地修改；删除只随章节/项目级联，不提供直接删除命令。
CREATE TRIGGER novel_manuscript_revisions_immutable
BEFORE UPDATE ON novel_manuscript_revisions
BEGIN
  SELECT RAISE(ABORT, '正文快照不可修改');
END;

-- Review Round：范围支持全书/卷/章/场景；范围对象删除只置空，轮次保留为失效。
CREATE TABLE novel_review_rounds (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  round_no INTEGER NOT NULL CHECK (round_no >= 1),
  name TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  scope_kind TEXT NOT NULL DEFAULT 'book'
    CHECK (scope_kind IN ('book', 'volume', 'chapter', 'scene')),
  scope_volume_id TEXT REFERENCES novel_volumes(id) ON DELETE SET NULL,
  scope_chapter_id TEXT REFERENCES novel_chapters(id) ON DELETE SET NULL,
  scope_scene_id TEXT REFERENCES novel_scene_plans(id) ON DELETE SET NULL,
  dimensions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'active', 'completed', 'cancelled')),
  started_at TEXT NOT NULL DEFAULT '',
  ended_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  UNIQUE (project_id, round_no)
);
CREATE INDEX idx_novel_review_rounds_status
  ON novel_review_rounds(project_id, status, round_no DESC);

-- Review Issue：轮次级问题；章节/场景/正文版本均为可空弱引用，目标删除只置空。
CREATE TABLE novel_review_issues (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  round_id TEXT NOT NULL,
  issue_type TEXT NOT NULL DEFAULT 'other'
    CHECK (issue_type IN ('structure', 'character', 'timeline', 'setting',
                          'language', 'proofread', 'continuity', 'other')),
  severity TEXT NOT NULL DEFAULT 'medium'
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'accepted', 'in_progress', 'fixed', 'wont_fix', 'false_positive')),
  chapter_id TEXT REFERENCES novel_chapters(id) ON DELETE SET NULL,
  scene_id TEXT REFERENCES novel_scene_plans(id) ON DELETE SET NULL,
  revision_id TEXT REFERENCES novel_manuscript_revisions(id) ON DELETE SET NULL,
  evidence TEXT NOT NULL DEFAULT '',
  suggested_action TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'human'
    CHECK (source IN ('human', 'ai_suggestion', 'rule')),
  source_detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  FOREIGN KEY (round_id, project_id)
    REFERENCES novel_review_rounds(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_review_issues_round
  ON novel_review_issues(project_id, round_id, status, updated_at DESC);
CREATE INDEX idx_novel_review_issues_status
  ON novel_review_issues(project_id, status, severity, updated_at DESC);
CREATE INDEX idx_novel_review_issues_chapter
  ON novel_review_issues(project_id, chapter_id);

-- 问题状态历史：只在状态实际变化时追加，关闭/重开都留痕。
CREATE TABLE novel_review_issue_history (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  issue_id TEXT NOT NULL,
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  changed_at TEXT NOT NULL,
  FOREIGN KEY (issue_id, project_id)
    REFERENCES novel_review_issues(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_review_issue_history
  ON novel_review_issue_history(project_id, issue_id, changed_at, id);
"#,
);

const REVISION_SOURCES: &[&str] = &["manual", "milestone", "pre_restore", "export"];
const REVIEW_ROUND_SCOPES: &[&str] = &["book", "volume", "chapter", "scene"];
const REVIEW_ROUND_STATUSES: &[&str] = &["planned", "active", "completed", "cancelled"];
const REVIEW_ISSUE_TYPES: &[&str] = &[
    "structure",
    "character",
    "timeline",
    "setting",
    "language",
    "proofread",
    "continuity",
    "other",
];
const REVIEW_ISSUE_SEVERITIES: &[&str] = &["low", "medium", "high", "critical"];
const REVIEW_ISSUE_STATUSES: &[&str] = &[
    "open",
    "accepted",
    "in_progress",
    "fixed",
    "wont_fix",
    "false_positive",
];
const REVIEW_ISSUE_SOURCES: &[&str] = &["human", "ai_suggestion", "rule"];

const MAX_REVISIONS_PER_CHAPTER: i64 = 500;
const MAX_REVIEW_ROUNDS: i64 = 200;
const MAX_REVIEW_ISSUES: i64 = 5000;
const MAX_REVIEW_ISSUES_PER_ROUND: i64 = 1000;
const MAX_TITLE: usize = 200;
const MAX_ROUND_NAME: usize = 160;
const MAX_GOAL: usize = 2000;
const MAX_NOTE: usize = 1000;
const MAX_BODY_FIELD: usize = 4000;
const MAX_REASON: usize = 500;
const MAX_DIMENSION: usize = 24;
const MAX_DIMENSIONS: usize = 8;
const MAX_SNAPSHOT_BYTES: usize = 8 * 1024 * 1024;
const MAX_DIFF_LINES: usize = 2000;
const MAX_DIFF_BYTES: usize = 1_000_000;

// ── 类型 ─────────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelManuscriptRevision {
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub revision_no: i64,
    pub word_count: i64,
    pub char_count: i64,
    pub content_sha256: String,
    pub source: String,
    pub note: String,
    pub created_by: String,
    pub created_at: String,
    pub matches_current: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRevisionChapterInfo {
    pub id: String,
    pub title: String,
    pub word_count: i64,
    pub char_count: i64,
    pub content_sha256: String,
    pub updated_at: String,
    pub revision_count: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelManuscriptRevisionList {
    pub chapter: NovelRevisionChapterInfo,
    pub revisions: Vec<NovelManuscriptRevision>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelManuscriptRevisionDetail {
    #[serde(flatten)]
    pub revision: NovelManuscriptRevision,
    pub content: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelManuscriptRevisionDraft {
    #[serde(default = "default_revision_source")]
    pub source: String,
    #[serde(default)]
    pub note: String,
}

fn default_revision_source() -> String {
    "manual".into()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRevisionDiffEndpoint {
    pub revision_id: Option<String>,
    pub revision_no: Option<i64>,
    pub label: String,
    pub word_count: i64,
    pub char_count: i64,
    pub content_sha256: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NovelRevisionDiffStats {
    pub equal: i64,
    pub added: i64,
    pub removed: i64,
    pub changed: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRevisionDiffLine {
    pub kind: String,
    pub old_line: Option<i64>,
    pub new_line: Option<i64>,
    pub old_text: String,
    pub new_text: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRevisionDiff {
    pub from: NovelRevisionDiffEndpoint,
    pub to: NovelRevisionDiffEndpoint,
    pub stats: NovelRevisionDiffStats,
    pub lines: Vec<NovelRevisionDiffLine>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRevisionRestoreResult {
    pub pre_restore_revision_id: String,
    pub restored_from_revision_id: String,
    pub restored_from_revision_no: i64,
    pub chapter: crate::commands::project_workspace::NovelChapterSummary,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelReviewRound {
    pub id: String,
    pub project_id: String,
    pub round_no: i64,
    pub name: String,
    pub goal: String,
    pub scope_kind: String,
    pub scope_volume_id: Option<String>,
    pub scope_chapter_id: Option<String>,
    pub scope_scene_id: Option<String>,
    pub scope_volume_title: String,
    pub scope_chapter_title: String,
    pub scope_scene_title: String,
    pub scope_valid: bool,
    pub dimensions: Vec<String>,
    pub status: String,
    pub started_at: String,
    pub ended_at: String,
    pub issue_count: i64,
    pub unresolved_count: i64,
    pub fixed_count: i64,
    pub high_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelReviewRoundDraft {
    pub name: String,
    #[serde(default)]
    pub goal: String,
    #[serde(default = "default_round_scope")]
    pub scope_kind: String,
    #[serde(default)]
    pub scope_volume_id: Option<String>,
    #[serde(default)]
    pub scope_chapter_id: Option<String>,
    #[serde(default)]
    pub scope_scene_id: Option<String>,
    #[serde(default = "default_dimensions")]
    pub dimensions: Vec<String>,
    #[serde(default = "default_round_status")]
    pub status: String,
}

fn default_round_scope() -> String {
    "book".into()
}

fn default_dimensions() -> Vec<String> {
    vec!["结构".into()]
}

fn default_round_status() -> String {
    "planned".into()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelReviewIssue {
    pub id: String,
    pub project_id: String,
    pub round_id: String,
    pub round_name: String,
    pub issue_type: String,
    pub severity: String,
    pub title: String,
    pub description: String,
    pub status: String,
    pub chapter_id: Option<String>,
    pub chapter_title: String,
    pub scene_id: Option<String>,
    pub scene_title: String,
    pub revision_id: Option<String>,
    pub revision_no: Option<i64>,
    pub location_state: String,
    pub evidence: String,
    pub suggested_action: String,
    pub source: String,
    pub source_detail: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelReviewIssueDraft {
    pub round_id: String,
    #[serde(default = "default_issue_type")]
    pub issue_type: String,
    #[serde(default = "default_severity")]
    pub severity: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_issue_status")]
    pub status: String,
    #[serde(default)]
    pub chapter_id: Option<String>,
    #[serde(default)]
    pub scene_id: Option<String>,
    #[serde(default)]
    pub revision_id: Option<String>,
    #[serde(default)]
    pub evidence: String,
    #[serde(default)]
    pub suggested_action: String,
    #[serde(default = "default_issue_source")]
    pub source: String,
    #[serde(default)]
    pub source_detail: String,
    #[serde(default)]
    pub status_reason: String,
}

fn default_issue_type() -> String {
    "other".into()
}

fn default_severity() -> String {
    "medium".into()
}

fn default_issue_status() -> String {
    "open".into()
}

fn default_issue_source() -> String {
    "human".into()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelReviewHistoryEntry {
    pub id: String,
    pub project_id: String,
    pub issue_id: String,
    pub from_status: String,
    pub to_status: String,
    pub reason: String,
    pub changed_at: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NovelReviewSummary {
    pub rounds: i64,
    pub active_rounds: i64,
    pub issues: i64,
    pub unresolved: i64,
    pub fixed: i64,
    pub high: i64,
    pub stale: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelReviewSnapshot {
    pub rounds: Vec<NovelReviewRound>,
    pub issues: Vec<NovelReviewIssue>,
    pub history: Vec<NovelReviewHistoryEntry>,
    pub summary: NovelReviewSummary,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRevisionReviewOk {
    pub ok: bool,
}

#[derive(Clone, Debug)]
struct RoundScope {
    kind: String,
    volume_id: Option<String>,
    chapter_id: Option<String>,
    scene_id: Option<String>,
    status: String,
}

// ── 校验 ─────────────────────────────────────────────────────────────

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
            "项目已归档，正文版本与审校只读；恢复为进行中后才能修改".into(),
        ));
    }
    Ok(())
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

fn ensure_volume(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_volumes WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("卷不属于当前小说项目".into()))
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

fn content_hash(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn count_words(content: &str) -> i64 {
    content.chars().filter(|c| !c.is_whitespace()).count() as i64
}

fn count_chars(content: &str) -> i64 {
    content.chars().count() as i64
}

fn validate_snapshot_content(content: &str) -> AppResult<()> {
    if content.is_empty() {
        return Err(AppError::Validation("空正文不能创建版本快照".into()));
    }
    if content.len() > MAX_SNAPSHOT_BYTES {
        return Err(AppError::Validation(
            "正文超过 8 MiB，无法创建版本快照".into(),
        ));
    }
    if content.contains('\0') {
        return Err(AppError::Validation("正文含非法控制字符".into()));
    }
    Ok(())
}

fn normalize_dimensions(values: Vec<String>) -> AppResult<Vec<String>> {
    if values.is_empty() {
        return Err(AppError::Validation("至少保留一个检查维度".into()));
    }
    if values.len() > MAX_DIMENSIONS {
        return Err(AppError::Validation(format!(
            "检查维度最多 {MAX_DIMENSIONS} 个"
        )));
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for value in values {
        let value = validate_text(&value, "检查维度", MAX_DIMENSION, false)?;
        if !seen.insert(value.clone()) {
            continue;
        }
        out.push(value);
    }
    Ok(out)
}

fn round_status_allowed(from: &str, to: &str) -> bool {
    if from == to {
        return true;
    }
    match from {
        "planned" => matches!(to, "active" | "cancelled"),
        "active" => matches!(to, "completed" | "cancelled"),
        _ => false,
    }
}

fn issue_status_allowed(from: &str, to: &str) -> bool {
    if from == to {
        return true;
    }
    match from {
        "open" => matches!(to, "accepted" | "wont_fix" | "false_positive"),
        "accepted" => matches!(to, "in_progress" | "fixed" | "wont_fix" | "false_positive"),
        "in_progress" => matches!(to, "fixed" | "open" | "wont_fix" | "false_positive"),
        "fixed" | "wont_fix" | "false_positive" => to == "open",
        _ => false,
    }
}

// ── 正文快照 ─────────────────────────────────────────────────────────

fn read_chapter_state(
    conn: &Connection,
    chapter_id: &str,
) -> AppResult<(String, String, String, i64, String)> {
    conn.query_row(
        "SELECT project_id, title, content, word_count, updated_at
         FROM novel_chapters WHERE id = ?1",
        params![chapter_id],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("章节不存在或已被删除".into()))
}

fn revision_meta_from_row(
    row: &Row<'_>,
    current_hash: &str,
) -> rusqlite::Result<NovelManuscriptRevision> {
    let hash: String = row.get("content_sha256")?;
    Ok(NovelManuscriptRevision {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        chapter_id: row.get("chapter_id")?,
        revision_no: row.get("revision_no")?,
        word_count: row.get("word_count")?,
        char_count: row.get("char_count")?,
        content_sha256: hash.clone(),
        source: row.get("source")?,
        note: row.get("note")?,
        created_by: row.get("created_by")?,
        created_at: row.get("created_at")?,
        matches_current: hash == current_hash,
    })
}

fn read_revision_meta(
    conn: &Connection,
    project_id: &str,
    revision_id: &str,
    current_hash: &str,
) -> AppResult<NovelManuscriptRevision> {
    conn.query_row(
        "SELECT id, project_id, chapter_id, revision_no, word_count, char_count,
                content_sha256, source, note, created_by, created_at
         FROM novel_manuscript_revisions
         WHERE id = ?1 AND project_id = ?2",
        params![revision_id, project_id],
        |row| revision_meta_from_row(row, current_hash),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("正文快照不存在或已被删除".into()))
}

fn insert_revision_record(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    content: &str,
    source: &str,
    note: &str,
    allow_empty: bool,
) -> AppResult<NovelManuscriptRevision> {
    let source = validate_enum(source, "快照来源", REVISION_SOURCES)?;
    let note = validate_text(note, "快照备注", MAX_NOTE, true)?;
    if !allow_empty {
        validate_snapshot_content(content)?;
    } else if content.len() > MAX_SNAPSHOT_BYTES || content.contains('\0') {
        return Err(AppError::Validation("当前正文无法创建快照".into()));
    }
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_manuscript_revisions WHERE project_id = ?1 AND chapter_id = ?2",
        params![project_id, chapter_id],
        |row| row.get(0),
    )?;
    if count >= MAX_REVISIONS_PER_CHAPTER {
        return Err(AppError::Validation(format!(
            "每章最多保留 {MAX_REVISIONS_PER_CHAPTER} 个快照，请先整理历史版本"
        )));
    }
    let next_no: i64 = conn.query_row(
        "SELECT COALESCE(MAX(revision_no), 0) + 1
         FROM novel_manuscript_revisions WHERE project_id = ?1 AND chapter_id = ?2",
        params![project_id, chapter_id],
        |row| row.get(0),
    )?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let hash = content_hash(content);
    let word_count = count_words(content);
    let char_count = count_chars(content);
    conn.execute(
        "INSERT INTO novel_manuscript_revisions
         (id, project_id, chapter_id, revision_no, content, word_count, char_count,
          content_sha256, source, note, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'author', ?11)",
        params![
            id, project_id, chapter_id, next_no, content, word_count, char_count, hash, source,
            note, now
        ],
    )?;
    // 快照创建时与当前正文一致是常态（手动/里程碑快照）；恢复前的 pre_restore
    // 在被恢复内容写回前也与当前正文一致。必须如实返回，不能固定为 false。
    let matches_current = conn
        .query_row(
            "SELECT content FROM novel_chapters WHERE id = ?1 AND project_id = ?2",
            params![chapter_id, project_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .is_some_and(|current| content_hash(&current) == hash);
    Ok(NovelManuscriptRevision {
        id,
        project_id: project_id.to_string(),
        chapter_id: chapter_id.to_string(),
        revision_no: next_no,
        word_count,
        char_count,
        content_sha256: hash,
        source,
        note,
        created_by: "author".into(),
        created_at: now,
        matches_current,
    })
}

pub fn revision_list_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<NovelManuscriptRevisionList> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        ensure_chapter(conn, project_id, chapter_id)?;
        let (owner, title, content, word_count, updated_at) = read_chapter_state(conn, chapter_id)?;
        if owner != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        let current_hash = content_hash(&content);
        let char_count = count_chars(&content);
        let revisions = {
            let mut stmt = conn.prepare(
                "SELECT id, project_id, chapter_id, revision_no, word_count, char_count,
                        content_sha256, source, note, created_by, created_at
                 FROM novel_manuscript_revisions
                 WHERE project_id = ?1 AND chapter_id = ?2
                 ORDER BY revision_no DESC, created_at DESC",
            )?;
            let rows = stmt.query_map(params![project_id, chapter_id], |row| {
                revision_meta_from_row(row, &current_hash)
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };
        Ok(NovelManuscriptRevisionList {
            chapter: NovelRevisionChapterInfo {
                id: chapter_id.to_string(),
                title,
                word_count,
                char_count,
                content_sha256: current_hash,
                updated_at,
                revision_count: revisions.len() as i64,
            },
            revisions,
        })
    })
}

pub fn revision_get_impl(
    db: &Db,
    project_id: &str,
    revision_id: &str,
) -> AppResult<NovelManuscriptRevisionDetail> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let (chapter_id, content, hash) = conn
            .query_row(
                "SELECT chapter_id, content, content_sha256
                 FROM novel_manuscript_revisions WHERE id = ?1 AND project_id = ?2",
                params![revision_id, project_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("正文快照不存在或已被删除".into()))?;
        if content_hash(&content) != hash {
            return Err(AppError::Validation(
                "正文快照校验失败，内容可能已损坏，请从备份恢复".into(),
            ));
        }
        let current: String = conn.query_row(
            "SELECT content FROM novel_chapters WHERE id = ?1",
            params![chapter_id],
            |row| row.get(0),
        )?;
        let current_hash = content_hash(&current);
        let meta = read_revision_meta(conn, project_id, revision_id, &current_hash)?;
        Ok(NovelManuscriptRevisionDetail {
            revision: meta,
            content,
        })
    })
}

pub fn revision_create_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    draft: NovelManuscriptRevisionDraft,
) -> AppResult<NovelManuscriptRevision> {
    let source = validate_enum(&draft.source, "快照来源", &["manual", "milestone"])?;
    let note = validate_text(&draft.note, "快照备注", MAX_NOTE, true)?;
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        ensure_chapter(conn, project_id, chapter_id)?;
        let (owner, _title, content, _word_count, _updated) = read_chapter_state(conn, chapter_id)?;
        if owner != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        validate_snapshot_content(&content)?;
        let latest: Option<String> = conn
            .query_row(
                "SELECT content_sha256 FROM novel_manuscript_revisions
                 WHERE project_id = ?1 AND chapter_id = ?2
                 ORDER BY revision_no DESC LIMIT 1",
                params![project_id, chapter_id],
                |row| row.get(0),
            )
            .optional()?;
        let current_hash = content_hash(&content);
        if latest.as_deref() == Some(current_hash.as_str()) {
            return Err(AppError::Validation(
                "当前正文与最近快照内容一致，无需重复创建".into(),
            ));
        }
        insert_revision_record(
            conn, project_id, chapter_id, &content, &source, &note, false,
        )
    })
}

fn load_revision_endpoint(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    revision_id: Option<&str>,
    current_chapter: &(String, String, String, i64, String),
) -> AppResult<(NovelRevisionDiffEndpoint, String)> {
    match revision_id {
        Some(id) => {
            let (rev_chapter, content, hash, source, revision_no) = conn
                .query_row(
                    "SELECT chapter_id, content, content_sha256, source, revision_no
                     FROM novel_manuscript_revisions WHERE id = ?1 AND project_id = ?2",
                    params![id, project_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, i64>(4)?,
                        ))
                    },
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound("正文快照不存在或已被删除".into()))?;
            if rev_chapter != chapter_id {
                return Err(AppError::Validation("两个版本不属于同一章节".into()));
            }
            if content_hash(&content) != hash {
                return Err(AppError::Validation(
                    "正文快照校验失败，内容可能已损坏，请从备份恢复".into(),
                ));
            }
            Ok((
                NovelRevisionDiffEndpoint {
                    revision_id: Some(id.to_string()),
                    revision_no: Some(revision_no),
                    label: format!("第 {revision_no} 版（{source}）"),
                    word_count: count_words(&content),
                    char_count: count_chars(&content),
                    content_sha256: hash,
                },
                content,
            ))
        }
        None => {
            let content = current_chapter.2.clone();
            Ok((
                NovelRevisionDiffEndpoint {
                    revision_id: None,
                    revision_no: None,
                    label: "当前正文".into(),
                    word_count: count_words(&content),
                    char_count: count_chars(&content),
                    content_sha256: content_hash(&content),
                },
                content,
            ))
        }
    }
}

fn push_diff_row(
    rows: &mut Vec<NovelRevisionDiffLine>,
    kind: &str,
    old_line: Option<i64>,
    new_line: Option<i64>,
    old_text: &str,
    new_text: &str,
) {
    rows.push(NovelRevisionDiffLine {
        kind: kind.into(),
        old_line,
        new_line,
        old_text: old_text.into(),
        new_text: new_text.into(),
    });
}

fn line_diff(old: &str, new: &str) -> AppResult<Vec<NovelRevisionDiffLine>> {
    if old.len() > MAX_DIFF_BYTES || new.len() > MAX_DIFF_BYTES {
        return Err(AppError::Validation(
            "正文超过 1 MB，暂不支持逐行对比".into(),
        ));
    }
    let old_lines: Vec<&str> = old.split('\n').collect();
    let new_lines: Vec<&str> = new.split('\n').collect();
    if old_lines.len() > MAX_DIFF_LINES || new_lines.len() > MAX_DIFF_LINES {
        return Err(AppError::Validation(format!(
            "正文超过 {MAX_DIFF_LINES} 行，暂不支持逐行对比"
        )));
    }
    let n = old_lines.len();
    let m = new_lines.len();
    let width = m + 1;
    let mut dp = vec![0u16; (n + 1) * width];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            let idx = i * width + j;
            dp[idx] = if old_lines[i] == new_lines[j] {
                dp[(i + 1) * width + j + 1] + 1
            } else {
                dp[(i + 1) * width + j].max(dp[i * width + j + 1])
            };
        }
    }
    #[derive(Clone)]
    enum DiffOp {
        Equal(usize, usize),
        Removed(usize),
        Added(usize),
    }
    let mut ops = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if old_lines[i] == new_lines[j] {
            ops.push(DiffOp::Equal(i, j));
            i += 1;
            j += 1;
        } else if dp[(i + 1) * width + j] >= dp[i * width + j + 1] {
            ops.push(DiffOp::Removed(i));
            i += 1;
        } else {
            ops.push(DiffOp::Added(j));
            j += 1;
        }
    }
    while i < n {
        ops.push(DiffOp::Removed(i));
        i += 1;
    }
    while j < m {
        ops.push(DiffOp::Added(j));
        j += 1;
    }

    let mut rows = Vec::new();
    let mut cursor = 0usize;
    while cursor < ops.len() {
        match ops[cursor] {
            DiffOp::Equal(i, j) => {
                push_diff_row(
                    &mut rows,
                    "equal",
                    Some(i as i64 + 1),
                    Some(j as i64 + 1),
                    old_lines[i],
                    new_lines[j],
                );
                cursor += 1;
            }
            _ => {
                let mut removed = Vec::new();
                let mut added = Vec::new();
                while cursor < ops.len() && !matches!(ops[cursor], DiffOp::Equal(_, _)) {
                    match ops[cursor] {
                        DiffOp::Removed(i) => removed.push(i),
                        DiffOp::Added(j) => added.push(j),
                        DiffOp::Equal(_, _) => unreachable!(),
                    }
                    cursor += 1;
                }
                let paired = removed.len().min(added.len());
                for k in 0..paired {
                    let old_i = removed[k];
                    let new_j = added[k];
                    push_diff_row(
                        &mut rows,
                        "changed",
                        Some(old_i as i64 + 1),
                        Some(new_j as i64 + 1),
                        old_lines[old_i],
                        new_lines[new_j],
                    );
                }
                for old_i in removed.iter().skip(paired) {
                    push_diff_row(
                        &mut rows,
                        "removed",
                        Some(*old_i as i64 + 1),
                        None,
                        old_lines[*old_i],
                        "",
                    );
                }
                for new_j in added.iter().skip(paired) {
                    push_diff_row(
                        &mut rows,
                        "added",
                        None,
                        Some(*new_j as i64 + 1),
                        "",
                        new_lines[*new_j],
                    );
                }
            }
        }
    }
    Ok(rows)
}

pub fn revision_diff_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    from_revision_id: &str,
    to_revision_id: Option<&str>,
) -> AppResult<NovelRevisionDiff> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        ensure_chapter(conn, project_id, chapter_id)?;
        let current_state = read_chapter_state(conn, chapter_id)?;
        if current_state.0 != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        let (from, from_content) = load_revision_endpoint(
            conn,
            project_id,
            chapter_id,
            Some(from_revision_id),
            &current_state,
        )?;
        let (to, to_content) =
            load_revision_endpoint(conn, project_id, chapter_id, to_revision_id, &current_state)?;
        let lines = line_diff(&from_content, &to_content)?;
        let mut stats = NovelRevisionDiffStats::default();
        for line in &lines {
            match line.kind.as_str() {
                "equal" => stats.equal += 1,
                "added" => stats.added += 1,
                "removed" => stats.removed += 1,
                "changed" => stats.changed += 1,
                _ => {}
            }
        }
        Ok(NovelRevisionDiff {
            from,
            to,
            stats,
            lines,
        })
    })
}

pub fn revision_restore_impl(
    db: &Db,
    project_id: &str,
    revision_id: &str,
    expected_content_sha256: &str,
) -> AppResult<NovelRevisionRestoreResult> {
    let expected = expected_content_sha256.trim().to_lowercase();
    if expected.is_empty() {
        return Err(AppError::Validation(
            "缺少当前正文校验值，请刷新版本列表后重试".into(),
        ));
    }
    let (chapter_id, restored_no, pre_restore_id) = db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let (chapter_id, content, hash, revision_no) = conn
            .query_row(
                "SELECT chapter_id, content, content_sha256, revision_no
                 FROM novel_manuscript_revisions WHERE id = ?1 AND project_id = ?2",
                params![revision_id, project_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("正文快照不存在或已被删除".into()))?;
        if content_hash(&content) != hash {
            return Err(AppError::Validation(
                "正文快照校验失败，内容可能已损坏，请从备份恢复".into(),
            ));
        }
        let (owner, _title, current, _current_words, _updated) =
            read_chapter_state(conn, &chapter_id)?;
        if owner != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        if content_hash(&current) != expected {
            return Err(AppError::Conflict(
                "正文已被其他保存更新，请刷新版本列表后再恢复".into(),
            ));
        }
        if content == current {
            return Err(AppError::Validation(
                "当前正文已与该快照一致，无需恢复".into(),
            ));
        }
        let note = format!("恢复前自动快照（恢复自第 {revision_no} 版）");
        let pre = insert_revision_record(
            conn,
            project_id,
            &chapter_id,
            &current,
            "pre_restore",
            &note,
            true,
        )?;
        novel_chapter_save_content_in_conn(conn, &chapter_id, content.clone())?;
        Ok::<_, AppError>((chapter_id, revision_no, pre.id))
    })?;
    let chapter = novel_chapter_get_impl(db, &chapter_id)?;
    Ok(NovelRevisionRestoreResult {
        pre_restore_revision_id: pre_restore_id,
        restored_from_revision_id: revision_id.to_string(),
        restored_from_revision_no: restored_no,
        chapter: chapter.summary,
    })
}

/// 删除手工整理历史版本：只为释放「每章最多 500 个快照」的空间。
///
/// - 只能删除非当前最新的快照（最高 `revision_no` 必须保留，作为「最近正文」基线）；
/// - 归属与项目双重校验；删除后引用该快照的审校问题 `revision_id` 由外键置空，
///   问题本身与证据保留；
/// - 快照表本身仍禁止 UPDATE（触发器不变），删除是唯一清理方式。
pub fn revision_delete_impl(db: &Db, project_id: &str, revision_id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let row: Option<(String, i64)> = conn
            .query_row(
                "SELECT chapter_id, revision_no FROM novel_manuscript_revisions
                 WHERE id = ?1 AND project_id = ?2",
                params![revision_id, project_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((chapter_id, revision_no)) = row else {
            return Err(AppError::NotFound("正文快照不存在或已被删除".into()));
        };
        let latest: i64 = conn.query_row(
            "SELECT COALESCE(MAX(revision_no), 0)
             FROM novel_manuscript_revisions WHERE project_id = ?1 AND chapter_id = ?2",
            params![project_id, chapter_id],
            |row| row.get(0),
        )?;
        if revision_no >= latest {
            return Err(AppError::Validation(
                "不能删除当前最新的正文快照：它是对照当前正文的基线，请保留".into(),
            ));
        }
        conn.execute(
            "DELETE FROM novel_manuscript_revisions WHERE id = ?1 AND project_id = ?2",
            params![revision_id, project_id],
        )?;
        Ok(())
    })
}

// ── 审校轮次与问题 ───────────────────────────────────────────────────

fn parse_dimensions(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn read_round_scope(conn: &Connection, project_id: &str, round_id: &str) -> AppResult<RoundScope> {
    conn.query_row(
        "SELECT scope_kind, scope_volume_id, scope_chapter_id, scope_scene_id, status
         FROM novel_review_rounds WHERE id = ?1 AND project_id = ?2",
        params![round_id, project_id],
        |row| {
            Ok(RoundScope {
                kind: row.get(0)?,
                volume_id: row.get(1)?,
                chapter_id: row.get(2)?,
                scene_id: row.get(3)?,
                status: row.get(4)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("审校轮次不存在或已被删除".into()))
}

fn scope_is_valid(
    scope: &RoundScope,
    chapters: &HashMap<String, String>,
    scenes: &HashMap<String, (String, String)>,
    volumes: &HashMap<String, String>,
) -> bool {
    match scope.kind.as_str() {
        "book" => true,
        "volume" => scope
            .volume_id
            .as_deref()
            .is_some_and(|id| volumes.contains_key(id)),
        "chapter" => scope
            .chapter_id
            .as_deref()
            .is_some_and(|id| chapters.contains_key(id)),
        "scene" => {
            let Some(scene_id) = scope.scene_id.as_deref() else {
                return false;
            };
            let Some((scene_chapter, _)) = scenes.get(scene_id) else {
                return false;
            };
            scope
                .chapter_id
                .as_deref()
                .is_some_and(|chapter| chapter == scene_chapter && chapters.contains_key(chapter))
        }
        _ => false,
    }
}

fn read_rounds(
    conn: &Connection,
    project_id: &str,
    chapters: &HashMap<String, String>,
    scenes: &HashMap<String, (String, String)>,
    volumes: &HashMap<String, String>,
) -> AppResult<Vec<NovelReviewRound>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, round_no, name, goal, scope_kind, scope_volume_id,
                scope_chapter_id, scope_scene_id, dimensions, status, started_at, ended_at,
                created_at, updated_at
         FROM novel_review_rounds WHERE project_id = ?1
         ORDER BY round_no DESC, created_at DESC",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        let raw_dimensions: String = row.get(9)?;
        Ok(NovelReviewRound {
            id: row.get(0)?,
            project_id: row.get(1)?,
            round_no: row.get(2)?,
            name: row.get(3)?,
            goal: row.get(4)?,
            scope_kind: row.get(5)?,
            scope_volume_id: row.get(6)?,
            scope_chapter_id: row.get(7)?,
            scope_scene_id: row.get(8)?,
            scope_volume_title: String::new(),
            scope_chapter_title: String::new(),
            scope_scene_title: String::new(),
            scope_valid: true,
            dimensions: parse_dimensions(&raw_dimensions),
            status: row.get(10)?,
            started_at: row.get(11)?,
            ended_at: row.get(12)?,
            issue_count: 0,
            unresolved_count: 0,
            fixed_count: 0,
            high_count: 0,
            created_at: row.get(13)?,
            updated_at: row.get(14)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let mut round = row?;
        let scope = RoundScope {
            kind: round.scope_kind.clone(),
            volume_id: round.scope_volume_id.clone(),
            chapter_id: round.scope_chapter_id.clone(),
            scene_id: round.scope_scene_id.clone(),
            status: round.status.clone(),
        };
        round.scope_valid = scope_is_valid(&scope, chapters, scenes, volumes);
        round.scope_volume_title = round
            .scope_volume_id
            .as_deref()
            .and_then(|id| volumes.get(id).cloned())
            .unwrap_or_default();
        round.scope_chapter_title = round
            .scope_chapter_id
            .as_deref()
            .and_then(|id| chapters.get(id).cloned())
            .unwrap_or_default();
        round.scope_scene_title = round
            .scope_scene_id
            .as_deref()
            .and_then(|id| scenes.get(id).map(|(_, title)| title.clone()))
            .unwrap_or_default();
        out.push(round);
    }
    Ok(out)
}

fn read_issues(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelReviewIssue>> {
    let mut stmt = conn.prepare(
        "SELECT i.id, i.project_id, i.round_id, r.name, i.issue_type, i.severity,
                i.title, i.description, i.status, i.chapter_id, i.scene_id, i.revision_id,
                i.evidence, i.suggested_action, i.source, i.source_detail, i.created_at, i.updated_at
         FROM novel_review_issues i
         JOIN novel_review_rounds r ON r.id = i.round_id AND r.project_id = i.project_id
         WHERE i.project_id = ?1
         ORDER BY i.created_at DESC, i.updated_at DESC, i.id",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(NovelReviewIssue {
            id: row.get(0)?,
            project_id: row.get(1)?,
            round_id: row.get(2)?,
            round_name: row.get(3)?,
            issue_type: row.get(4)?,
            severity: row.get(5)?,
            title: row.get(6)?,
            description: row.get(7)?,
            status: row.get(8)?,
            chapter_id: row.get(9)?,
            chapter_title: String::new(),
            scene_id: row.get(10)?,
            scene_title: String::new(),
            revision_id: row.get(11)?,
            revision_no: None,
            location_state: "none".into(),
            evidence: row.get(12)?,
            suggested_action: row.get(13)?,
            source: row.get(14)?,
            source_detail: row.get(15)?,
            created_at: row.get(16)?,
            updated_at: row.get(17)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn issue_location_state(
    issue: &NovelReviewIssue,
    current_hash_by_chapter: &HashMap<String, String>,
    revision_map: &HashMap<String, (String, i64, String)>,
) -> String {
    let Some(chapter_id) = issue.chapter_id.as_deref() else {
        return "none".into();
    };
    let Some(revision_id) = issue.revision_id.as_deref() else {
        return "chapter".into();
    };
    let Some((revision_chapter, _, revision_hash)) = revision_map.get(revision_id) else {
        return "stale".into();
    };
    if revision_chapter != chapter_id {
        return "stale".into();
    }
    let current = current_hash_by_chapter.get(chapter_id);
    if current.is_some_and(|hash| hash == revision_hash) {
        "current".into()
    } else {
        "stale".into()
    }
}

fn read_issue_history(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelReviewHistoryEntry>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, issue_id, from_status, to_status, reason, changed_at
         FROM novel_review_issue_history WHERE project_id = ?1
         ORDER BY changed_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(NovelReviewHistoryEntry {
            id: row.get(0)?,
            project_id: row.get(1)?,
            issue_id: row.get(2)?,
            from_status: row.get(3)?,
            to_status: row.get(4)?,
            reason: row.get(5)?,
            changed_at: row.get(6)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn review_snapshot_impl(db: &Db, project_id: &str) -> AppResult<NovelReviewSnapshot> {
    db.with_read(|conn| {
        ensure_novel_project(conn, project_id, false)?;
        let chapters = {
            let mut stmt =
                conn.prepare("SELECT id, title FROM novel_chapters WHERE project_id = ?1")?;
            let rows = stmt.query_map(params![project_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut map = HashMap::new();
            for row in rows {
                let (id, title) = row?;
                map.insert(id, title);
            }
            map
        };
        let scenes = {
            let mut stmt = conn.prepare(
                "SELECT s.id, s.chapter_id, s.title FROM novel_scene_plans s
                 WHERE s.project_id = ?1",
            )?;
            let rows = stmt.query_map(params![project_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?;
            let mut map: HashMap<String, (String, String)> = HashMap::new();
            for row in rows {
                let (id, chapter, title) = row?;
                map.insert(id, (chapter, title));
            }
            map
        };
        let volumes = {
            let mut stmt =
                conn.prepare("SELECT id, title FROM novel_volumes WHERE project_id = ?1")?;
            let rows = stmt.query_map(params![project_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut map = HashMap::new();
            for row in rows {
                let (id, title) = row?;
                map.insert(id, title);
            }
            map
        };
        let revision_map = {
            let mut stmt = conn.prepare(
                "SELECT id, chapter_id, revision_no, content_sha256
                 FROM novel_manuscript_revisions WHERE project_id = ?1",
            )?;
            let rows = stmt.query_map(params![project_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                    ),
                ))
            })?;
            let mut map = HashMap::new();
            for row in rows {
                let (id, value) = row?;
                map.insert(id, value);
            }
            map
        };
        let mut rounds = read_rounds(conn, project_id, &chapters, &scenes, &volumes)?;
        let mut issues = read_issues(conn, project_id)?;

        let issue_chapters: HashSet<String> = issues
            .iter()
            .filter(|issue| issue.revision_id.is_some())
            .filter_map(|issue| issue.chapter_id.clone())
            .collect();
        let mut current_hash_by_chapter = HashMap::new();
        for chapter_id in issue_chapters {
            let content: String = conn.query_row(
                "SELECT content FROM novel_chapters WHERE id = ?1",
                params![chapter_id],
                |row| row.get(0),
            )?;
            current_hash_by_chapter.insert(chapter_id, content_hash(&content));
        }

        let snapshot_scene_titles: HashMap<String, String> = scenes
            .iter()
            .map(|(id, (_, title))| (id.clone(), title.clone()))
            .collect();
        for issue in &mut issues {
            issue.chapter_title = issue
                .chapter_id
                .as_deref()
                .and_then(|id| chapters.get(id).cloned())
                .unwrap_or_default();
            issue.scene_title = issue
                .scene_id
                .as_deref()
                .and_then(|id| snapshot_scene_titles.get(id).cloned())
                .unwrap_or_default();
            issue.revision_no = issue
                .revision_id
                .as_deref()
                .and_then(|id| revision_map.get(id).map(|(_, no, _)| *no));
            issue.location_state =
                issue_location_state(issue, &current_hash_by_chapter, &revision_map);
        }

        let history = read_issue_history(conn, project_id)?;
        let mut summary = NovelReviewSummary {
            rounds: rounds.len() as i64,
            active_rounds: rounds.iter().filter(|r| r.status == "active").count() as i64,
            issues: issues.len() as i64,
            ..Default::default()
        };
        for issue in &issues {
            match issue.status.as_str() {
                "fixed" => summary.fixed += 1,
                "wont_fix" | "false_positive" => {}
                _ => summary.unresolved += 1,
            }
            if matches!(issue.severity.as_str(), "high" | "critical") {
                summary.high += 1;
            }
            if issue.location_state == "stale" {
                summary.stale += 1;
            }
        }
        for round in &mut rounds {
            let round_issues: Vec<&NovelReviewIssue> = issues
                .iter()
                .filter(|issue| issue.round_id == round.id)
                .collect();
            round.issue_count = round_issues.len() as i64;
            round.unresolved_count = round_issues
                .iter()
                .filter(|issue| {
                    !matches!(
                        issue.status.as_str(),
                        "fixed" | "wont_fix" | "false_positive"
                    )
                })
                .count() as i64;
            round.fixed_count = round_issues
                .iter()
                .filter(|issue| issue.status == "fixed")
                .count() as i64;
            round.high_count = round_issues
                .iter()
                .filter(|issue| matches!(issue.severity.as_str(), "high" | "critical"))
                .count() as i64;
        }
        Ok(NovelReviewSnapshot {
            rounds,
            issues,
            history,
            summary,
        })
    })
}

pub fn review_round_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelReviewRoundDraft,
) -> AppResult<NovelReviewRound> {
    let name = validate_text(&draft.name, "轮次名称", MAX_ROUND_NAME, false)?;
    let goal = validate_text(&draft.goal, "轮次目标", MAX_GOAL, true)?;
    let scope_kind = validate_enum(&draft.scope_kind, "审校范围", REVIEW_ROUND_SCOPES)?;
    let status = validate_enum(&draft.status, "轮次状态", REVIEW_ROUND_STATUSES)?;
    let dimensions = normalize_dimensions(draft.dimensions)?;
    let id = normalize_optional_id(id);
    let volume_id = normalize_optional_id(draft.scope_volume_id);
    let chapter_id = normalize_optional_id(draft.scope_chapter_id);
    let scene_id = normalize_optional_id(draft.scope_scene_id.clone());

    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        match scope_kind.as_str() {
            "book" => {}
            "volume" => {
                let Some(volume) = volume_id.as_deref() else {
                    return Err(AppError::Validation("卷范围必须选择卷".into()));
                };
                ensure_volume(conn, project_id, volume)?;
            }
            "chapter" => {
                let Some(chapter) = chapter_id.as_deref() else {
                    return Err(AppError::Validation("章节范围必须选择章节".into()));
                };
                ensure_chapter(conn, project_id, chapter)?;
            }
            "scene" => {
                let (Some(chapter), Some(scene)) = (chapter_id.as_deref(), scene_id.as_deref()) else {
                    return Err(AppError::Validation("场景范围必须选择章节和场景".into()));
                };
                ensure_chapter(conn, project_id, chapter)?;
                ensure_scene(conn, project_id, scene)?;
                let scene_chapter: String = conn.query_row(
                    "SELECT chapter_id FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2",
                    params![scene, project_id],
                    |row| row.get(0),
                )?;
                if scene_chapter != chapter {
                    return Err(AppError::Validation("场景不属于所选章节".into()));
                }
            }
            _ => unreachable!(),
        }
        let now = now_iso();
        match id {
            None => {
                if !matches!(status.as_str(), "planned" | "active") {
                    return Err(AppError::Validation(
                        "新轮次只能以待开始或进行中创建".into(),
                    ));
                }
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_review_rounds WHERE project_id = ?1",
                    params![project_id],
                    |row| row.get(0),
                )?;
                if count >= MAX_REVIEW_ROUNDS {
                    return Err(AppError::Validation(format!(
                        "每个项目最多 {MAX_REVIEW_ROUNDS} 个审校轮次"
                    )));
                }
                let next_no: i64 = conn.query_row(
                    "SELECT COALESCE(MAX(round_no), 0) + 1 FROM novel_review_rounds WHERE project_id = ?1",
                    params![project_id],
                    |row| row.get(0),
                )?;
                let new_id = uuid::Uuid::new_v4().to_string();
                let started_at = if status == "active" { now.clone() } else { String::new() };
                conn.execute(
                    "INSERT INTO novel_review_rounds
                     (id, project_id, round_no, name, goal, scope_kind, scope_volume_id,
                      scope_chapter_id, scope_scene_id, dimensions, status, started_at, ended_at,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, '', ?13, ?13)",
                    params![
                        new_id,
                        project_id,
                        next_no,
                        name,
                        goal,
                        scope_kind,
                        volume_id,
                        chapter_id,
                        scene_id,
                        serde_json::to_string(&dimensions)?,
                        status,
                        started_at,
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let current = read_round_scope(conn, project_id, &id)?;
                if !round_status_allowed(&current.status, &status) {
                    return Err(AppError::Validation(format!(
                        "审校轮次不能从 {} 直接变为 {}",
                        current.status, status
                    )));
                }
                let started_at: String = conn.query_row(
                    "SELECT started_at FROM novel_review_rounds WHERE id = ?1 AND project_id = ?2",
                    params![id, project_id],
                    |row| row.get(0),
                )?;
                let ended_at: String = conn.query_row(
                    "SELECT ended_at FROM novel_review_rounds WHERE id = ?1 AND project_id = ?2",
                    params![id, project_id],
                    |row| row.get(0),
                )?;
                let started_at = if started_at.is_empty() && status == "active" {
                    now.clone()
                } else {
                    started_at
                };
                let ended_at = if ended_at.is_empty() && matches!(status.as_str(), "completed" | "cancelled") {
                    now.clone()
                } else {
                    ended_at
                };
                conn.execute(
                    "UPDATE novel_review_rounds
                     SET name = ?2, goal = ?3, scope_kind = ?4, scope_volume_id = ?5,
                         scope_chapter_id = ?6, scope_scene_id = ?7, dimensions = ?8,
                         status = ?9, started_at = ?10, ended_at = ?11, updated_at = ?12
                     WHERE id = ?1 AND project_id = ?13",
                    params![
                        id,
                        name,
                        goal,
                        scope_kind,
                        volume_id,
                        chapter_id,
                        scene_id,
                        serde_json::to_string(&dimensions)?,
                        status,
                        started_at,
                        ended_at,
                        now,
                        project_id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })?;
    let snapshot = review_snapshot_impl(db, project_id)?;
    snapshot
        .rounds
        .into_iter()
        .find(|round| round.id == saved_id)
        .ok_or_else(|| AppError::Validation("审校轮次保存后未能回读".into()))
}

pub fn review_round_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_review_rounds WHERE id = ?1 AND project_id = ?2)",
            params![id, project_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound("审校轮次不存在或已被删除".into()));
        }
        conn.execute(
            "DELETE FROM novel_review_rounds WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        Ok(())
    })
}

fn ensure_issue_in_round_scope(
    conn: &Connection,
    project_id: &str,
    round_id: &str,
    chapter_id: Option<&str>,
    scene_id: Option<&str>,
) -> AppResult<()> {
    let scope = read_round_scope(conn, project_id, round_id)?;
    match scope.kind.as_str() {
        "book" => Ok(()),
        "volume" => {
            if let Some(chapter) = chapter_id {
                let chapter_volume: Option<String> = conn.query_row(
                    "SELECT volume_id FROM novel_chapters WHERE id = ?1 AND project_id = ?2",
                    params![chapter, project_id],
                    |row| row.get(0),
                )?;
                if chapter_volume.as_deref() != scope.volume_id.as_deref() {
                    return Err(AppError::Validation("问题章节不在本轮所选卷范围内".into()));
                }
            }
            Ok(())
        }
        "chapter" => {
            if let Some(chapter) = chapter_id {
                if Some(chapter) != scope.chapter_id.as_deref() {
                    return Err(AppError::Validation(
                        "问题章节不在本轮所选章节范围内".into(),
                    ));
                }
            }
            Ok(())
        }
        "scene" => {
            if let Some(scene) = scene_id {
                if Some(scene) != scope.scene_id.as_deref() {
                    return Err(AppError::Validation(
                        "问题场景不在本轮所选场景范围内".into(),
                    ));
                }
            }
            if let (Some(chapter), Some(scope_chapter)) = (chapter_id, scope.chapter_id.as_deref())
            {
                if chapter != scope_chapter {
                    return Err(AppError::Validation(
                        "问题章节不在本轮所选场景范围内".into(),
                    ));
                }
            }
            Ok(())
        }
        _ => Err(AppError::Validation("审校范围无效".into())),
    }
}

pub fn review_issue_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelReviewIssueDraft,
) -> AppResult<NovelReviewIssue> {
    let round_id = validate_text(&draft.round_id, "审校轮次", MAX_TITLE, false)?;
    let issue_type = validate_enum(&draft.issue_type, "问题类型", REVIEW_ISSUE_TYPES)?;
    let severity = validate_enum(&draft.severity, "问题严重度", REVIEW_ISSUE_SEVERITIES)?;
    let title = validate_text(&draft.title, "问题标题", MAX_TITLE, false)?;
    let description = validate_text(&draft.description, "问题描述", MAX_BODY_FIELD, true)?;
    let status = validate_enum(&draft.status, "问题状态", REVIEW_ISSUE_STATUSES)?;
    let chapter_id = normalize_optional_id(draft.chapter_id);
    let scene_id = normalize_optional_id(draft.scene_id);
    let revision_id = normalize_optional_id(draft.revision_id);
    let evidence = validate_text(&draft.evidence, "证据", MAX_BODY_FIELD, true)?;
    let suggested_action =
        validate_text(&draft.suggested_action, "建议处理", MAX_BODY_FIELD, true)?;
    let source = validate_enum(&draft.source, "问题来源", REVIEW_ISSUE_SOURCES)?;
    let source_detail = validate_text(&draft.source_detail, "来源说明", MAX_REASON, true)?;
    if source != "human" && source_detail.is_empty() {
        return Err(AppError::Validation("非人工问题必须填写来源说明".into()));
    }
    let status_reason = validate_text(&draft.status_reason, "状态变更原因", MAX_REASON, true)?;
    let id = normalize_optional_id(id);

    let saved_id = db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let scope = read_round_scope(conn, project_id, &round_id)?;
        if scene_id.is_some() && chapter_id.is_none() {
            return Err(AppError::Validation("选择场景前必须先选择章节".into()));
        }
        if revision_id.is_some() && chapter_id.is_none() {
            return Err(AppError::Validation("绑定正文版本前必须先选择章节".into()));
        }
        if let Some(chapter) = chapter_id.as_deref() {
            ensure_chapter(conn, project_id, chapter)?;
        }
        if let Some(scene) = scene_id.as_deref() {
            ensure_scene(conn, project_id, scene)?;
            let scene_chapter: String = conn.query_row(
                "SELECT chapter_id FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2",
                params![scene, project_id],
                |row| row.get(0),
            )?;
            if Some(scene_chapter.as_str()) != chapter_id.as_deref() {
                return Err(AppError::Validation("场景不属于所选章节".into()));
            }
        }
        if let Some(revision) = revision_id.as_deref() {
            let revision_chapter: String = conn.query_row(
                "SELECT chapter_id FROM novel_manuscript_revisions
                 WHERE id = ?1 AND project_id = ?2",
                params![revision, project_id],
                |row| row.get(0),
            )?;
            if Some(revision_chapter.as_str()) != chapter_id.as_deref() {
                return Err(AppError::Validation("正文版本不属于所选章节".into()));
            }
        }
        ensure_issue_in_round_scope(
            conn,
            project_id,
            &round_id,
            chapter_id.as_deref(),
            scene_id.as_deref(),
        )?;
        let now = now_iso();
        match id {
            None => {
                if scope.status == "completed" || scope.status == "cancelled" {
                    return Err(AppError::Validation(
                        "审校轮次已结束，不能新建问题".into(),
                    ));
                }
                if status != "open" {
                    return Err(AppError::Validation("新问题必须以待确认状态创建".into()));
                }
                let total: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_review_issues WHERE project_id = ?1",
                    params![project_id],
                    |row| row.get(0),
                )?;
                if total >= MAX_REVIEW_ISSUES {
                    return Err(AppError::Validation(format!(
                        "每个项目最多 {MAX_REVIEW_ISSUES} 条审校问题"
                    )));
                }
                let round_total: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_review_issues
                     WHERE project_id = ?1 AND round_id = ?2",
                    params![project_id, round_id],
                    |row| row.get(0),
                )?;
                if round_total >= MAX_REVIEW_ISSUES_PER_ROUND {
                    return Err(AppError::Validation(format!(
                        "每轮最多 {MAX_REVIEW_ISSUES_PER_ROUND} 条审校问题"
                    )));
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_review_issues
                     (id, project_id, round_id, issue_type, severity, title, description, status,
                      chapter_id, scene_id, revision_id, evidence, suggested_action, source,
                      source_detail, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
                    params![
                        new_id,
                        project_id,
                        round_id,
                        issue_type,
                        severity,
                        title,
                        description,
                        chapter_id,
                        scene_id,
                        revision_id,
                        evidence,
                        suggested_action,
                        source,
                        source_detail,
                        now
                    ],
                )?;
                conn.execute(
                    "INSERT INTO novel_review_issue_history
                     (id, project_id, issue_id, from_status, to_status, reason, changed_at)
                     VALUES (?1, ?2, ?3, '', 'open', ?4, ?5)",
                    params![
                        uuid::Uuid::new_v4().to_string(),
                        project_id,
                        new_id,
                        if status_reason.is_empty() {
                            "创建问题"
                        } else {
                            status_reason.as_str()
                        },
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let current: (String, String) = conn
                    .query_row(
                        "SELECT round_id, status FROM novel_review_issues
                         WHERE id = ?1 AND project_id = ?2",
                        params![id, project_id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?
                    .ok_or_else(|| AppError::NotFound("审校问题不存在或已被删除".into()))?;
                if current.0 != round_id {
                    return Err(AppError::Validation("不能把问题移动到另一个审校轮次".into()));
                }
                if !issue_status_allowed(&current.1, &status) {
                    return Err(AppError::Validation(format!(
                        "问题状态不能从 {} 直接变为 {}",
                        current.1, status
                    )));
                }
                if current.1 != status && status_reason.is_empty() {
                    return Err(AppError::Validation("问题状态变化必须填写原因".into()));
                }
                conn.execute(
                    "UPDATE novel_review_issues
                     SET issue_type = ?2, severity = ?3, title = ?4, description = ?5, status = ?6,
                         chapter_id = ?7, scene_id = ?8, revision_id = ?9, evidence = ?10,
                         suggested_action = ?11, source = ?12, source_detail = ?13, updated_at = ?14
                     WHERE id = ?1 AND project_id = ?15",
                    params![
                        id,
                        issue_type,
                        severity,
                        title,
                        description,
                        status,
                        chapter_id,
                        scene_id,
                        revision_id,
                        evidence,
                        suggested_action,
                        source,
                        source_detail,
                        now,
                        project_id
                    ],
                )?;
                if current.1 != status {
                    conn.execute(
                        "INSERT INTO novel_review_issue_history
                         (id, project_id, issue_id, from_status, to_status, reason, changed_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![
                            uuid::Uuid::new_v4().to_string(),
                            project_id,
                            id,
                            current.1,
                            status,
                            status_reason,
                            now
                        ],
                    )?;
                }
                Ok::<String, AppError>(id)
            }
        }
    })?;

    let snapshot = review_snapshot_impl(db, project_id)?;
    snapshot
        .issues
        .into_iter()
        .find(|issue| issue.id == saved_id)
        .ok_or_else(|| AppError::Validation("审校问题保存后未能回读".into()))
}

pub fn review_issue_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project_id, true)?;
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_review_issues WHERE id = ?1 AND project_id = ?2)",
            params![id, project_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound("审校问题不存在或已被删除".into()));
        }
        conn.execute(
            "DELETE FROM novel_review_issues WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        Ok(())
    })
}

// ── Tauri 命令 ───────────────────────────────────────────────────────

#[tauri::command]
pub fn novel_manuscript_revision_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
) -> AppResult<NovelManuscriptRevisionList> {
    revision_list_impl(&db, &project_id, &chapter_id)
}

#[tauri::command]
pub fn novel_manuscript_revision_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
    revision_id: String,
) -> AppResult<NovelManuscriptRevisionDetail> {
    revision_get_impl(&db, &project_id, &revision_id)
}

#[tauri::command]
pub fn novel_manuscript_revision_create(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    draft: NovelManuscriptRevisionDraft,
) -> AppResult<NovelManuscriptRevision> {
    revision_create_impl(&db, &project_id, &chapter_id, draft)
}

#[tauri::command]
pub fn novel_manuscript_revision_diff(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    from_revision_id: String,
    to_revision_id: Option<String>,
) -> AppResult<NovelRevisionDiff> {
    revision_diff_impl(
        &db,
        &project_id,
        &chapter_id,
        &from_revision_id,
        to_revision_id.as_deref(),
    )
}

#[tauri::command]
pub fn novel_manuscript_revision_restore(
    db: State<'_, Arc<Db>>,
    project_id: String,
    revision_id: String,
    expected_content_sha256: String,
) -> AppResult<NovelRevisionRestoreResult> {
    revision_restore_impl(&db, &project_id, &revision_id, &expected_content_sha256)
}

#[tauri::command]
pub fn novel_manuscript_revision_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    revision_id: String,
) -> AppResult<NovelRevisionReviewOk> {
    revision_delete_impl(&db, &project_id, &revision_id)?;
    Ok(NovelRevisionReviewOk { ok: true })
}

#[tauri::command]
pub fn novel_review_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelReviewSnapshot> {
    review_snapshot_impl(&db, &project_id)
}

#[tauri::command]
pub fn novel_review_round_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelReviewRoundDraft,
) -> AppResult<NovelReviewRound> {
    review_round_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_review_round_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelRevisionReviewOk> {
    review_round_delete_impl(&db, &project_id, &id)?;
    Ok(NovelRevisionReviewOk { ok: true })
}

#[tauri::command]
pub fn novel_review_issue_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelReviewIssueDraft,
) -> AppResult<NovelReviewIssue> {
    review_issue_save_impl(&db, &project_id, id, draft)
}

#[tauri::command]
pub fn novel_review_issue_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<NovelRevisionReviewOk> {
    review_issue_delete_impl(&db, &project_id, &id)?;
    Ok(NovelRevisionReviewOk { ok: true })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::project_workspace::{
        novel_chapter_save_content_impl, novel_chapter_save_impl, novel_volume_save_impl,
        workspace_project_save_impl, WorkspaceProject,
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

    fn make_chapter(db: &Db, project_id: &str, title: &str, content: &str) -> String {
        let volume = novel_volume_save_impl(
            db,
            None,
            project_id.to_string(),
            "第一卷".to_string(),
            Some(0),
        )
        .unwrap();
        let chapter = novel_chapter_save_impl(
            db,
            None,
            project_id.to_string(),
            Some(volume.id),
            title.to_string(),
            Some(0),
        )
        .unwrap();
        if !content.is_empty() {
            novel_chapter_save_content_impl(db, &chapter.id, content.to_string()).unwrap();
        }
        chapter.id
    }

    fn save_content(db: &Db, chapter_id: &str, content: &str) {
        novel_chapter_save_content_impl(db, chapter_id, content.to_string()).unwrap();
    }

    fn manual_snapshot(
        db: &Db,
        project_id: &str,
        chapter_id: &str,
        note: &str,
    ) -> NovelManuscriptRevision {
        revision_create_impl(
            db,
            project_id,
            chapter_id,
            NovelManuscriptRevisionDraft {
                source: "manual".into(),
                note: note.into(),
            },
        )
        .unwrap()
    }

    fn round_draft(
        name: &str,
        scope_kind: &str,
        chapter_id: Option<&str>,
    ) -> NovelReviewRoundDraft {
        NovelReviewRoundDraft {
            name: name.into(),
            goal: "找出一致性问题".into(),
            scope_kind: scope_kind.into(),
            scope_volume_id: None,
            scope_chapter_id: chapter_id.map(str::to_string),
            scope_scene_id: None,
            dimensions: vec!["结构".into(), "语言".into()],
            status: "planned".into(),
        }
    }

    fn issue_draft(
        round_id: &str,
        title: &str,
        chapter_id: Option<String>,
        revision_id: Option<String>,
    ) -> NovelReviewIssueDraft {
        NovelReviewIssueDraft {
            round_id: round_id.into(),
            issue_type: "continuity".into(),
            severity: "high".into(),
            title: title.into(),
            description: "前后描写不一致".into(),
            status: "open".into(),
            chapter_id,
            scene_id: None,
            revision_id,
            evidence: "第 2 段".into(),
            suggested_action: "统一灯的颜色".into(),
            source: "human".into(),
            source_detail: String::new(),
            status_reason: String::new(),
        }
    }

    #[test]
    fn migration_creates_phase4_tables_and_revision_is_immutable() {
        let db = memdb();
        let project = novel_project(&db, "版本小说");
        let chapter = make_chapter(&db, &project.id, "第一章", "城门\n旧灯");
        let revision = manual_snapshot(&db, &project.id, &chapter, "初稿");
        db.with_conn(|conn| {
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert!(version >= 107);
            for table in [
                "novel_manuscript_revisions",
                "novel_review_rounds",
                "novel_review_issues",
                "novel_review_issue_history",
            ] {
                let exists: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                    params![table],
                    |r| r.get(0),
                )?;
                assert!(exists, "缺表 {table}");
            }
            let update = conn.execute(
                "UPDATE novel_manuscript_revisions SET note = '改写' WHERE id = ?1",
                params![revision.id],
            );
            assert!(update.is_err(), "快照必须拒绝原地 UPDATE");
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    #[test]
    fn revision_list_marks_current_and_rejects_duplicate_content() {
        let db = memdb();
        let project = novel_project(&db, "版本小说");
        let chapter = make_chapter(&db, &project.id, "第一章", "城门\n旧灯");
        let first = manual_snapshot(&db, &project.id, &chapter, "初稿");
        assert_eq!(first.revision_no, 1);
        assert_eq!(first.word_count, 4);
        assert!(first.matches_current, "创建时与当前正文一致必须返回 true");
        let list = revision_list_impl(&db, &project.id, &chapter).unwrap();
        assert_eq!(list.revisions.len(), 1);
        assert!(list.revisions[0].matches_current);
        assert_eq!(list.chapter.content_sha256, first.content_sha256);
        assert_eq!(list.chapter.word_count, 4);

        let dup = revision_create_impl(
            &db,
            &project.id,
            &chapter,
            NovelManuscriptRevisionDraft {
                source: "milestone".into(),
                note: "重复".into(),
            },
        );
        assert!(dup.is_err(), "同内容不得重复建快照");

        save_content(&db, &chapter, "城门\n新灯");
        let second = manual_snapshot(&db, &project.id, &chapter, "二稿");
        assert_eq!(second.revision_no, 2);
        assert!(second.matches_current);
        let list = revision_list_impl(&db, &project.id, &chapter).unwrap();
        assert_eq!(list.revisions.len(), 2);
        assert_eq!(list.revisions[0].revision_no, 2);
        assert!(list.revisions[0].matches_current);
        assert!(!list.revisions[1].matches_current);
    }

    #[test]
    fn empty_chapter_and_invalid_source_cannot_snapshot() {
        let db = memdb();
        let project = novel_project(&db, "版本小说");
        let chapter = make_chapter(&db, &project.id, "第一章", "");
        let err = revision_create_impl(
            &db,
            &project.id,
            &chapter,
            NovelManuscriptRevisionDraft {
                source: "manual".into(),
                note: String::new(),
            },
        );
        assert!(err.is_err());

        save_content(&db, &chapter, "有内容");
        let err = revision_create_impl(
            &db,
            &project.id,
            &chapter,
            NovelManuscriptRevisionDraft {
                source: "pre_restore".into(),
                note: String::new(),
            },
        );
        assert!(err.is_err(), "手工创建不得伪造成恢复前快照");
    }

    #[test]
    fn line_diff_reports_equal_changed_and_added_lines() {
        let db = memdb();
        let project = novel_project(&db, "对比小说");
        let chapter = make_chapter(&db, &project.id, "第一章", "城门\n旧灯\n少年");
        let revision = manual_snapshot(&db, &project.id, &chapter, "初稿");
        save_content(&db, &chapter, "城门\n新灯\n少年\n号角");
        let diff = revision_diff_impl(&db, &project.id, &chapter, &revision.id, None).unwrap();
        assert_eq!(diff.from.revision_no, Some(1));
        assert_eq!(diff.to.revision_no, None);
        assert_eq!(diff.stats.equal, 2);
        assert_eq!(diff.stats.changed, 1);
        assert_eq!(diff.stats.added, 1);
        assert_eq!(diff.stats.removed, 0);
        let changed = diff
            .lines
            .iter()
            .find(|line| line.kind == "changed")
            .unwrap();
        assert_eq!(changed.old_text, "旧灯");
        assert_eq!(changed.new_text, "新灯");
        let added = diff.lines.iter().find(|line| line.kind == "added").unwrap();
        assert_eq!(added.new_line, Some(4));
        assert_eq!(diff.lines.len(), 4);
    }

    #[test]
    fn restore_is_guarded_and_creates_pre_restore_snapshot() {
        let db = memdb();
        let project = novel_project(&db, "恢复小说");
        let chapter = make_chapter(&db, &project.id, "第一章", "旧稿正文");
        let revision = manual_snapshot(&db, &project.id, &chapter, "保留版本");
        save_content(&db, &chapter, "新稿正文");

        let wrong = revision_restore_impl(&db, &project.id, &revision.id, "deadbeef");
        assert!(wrong.is_err(), "正文哈希不符必须拒绝覆盖");

        let list = revision_list_impl(&db, &project.id, &chapter).unwrap();
        let restored =
            revision_restore_impl(&db, &project.id, &revision.id, &list.chapter.content_sha256)
                .unwrap();
        assert_eq!(restored.restored_from_revision_no, 1);
        assert_eq!(restored.chapter.id, chapter);
        let chapter_now = novel_chapter_get_impl(&db, &chapter).unwrap();
        assert_eq!(chapter_now.content, "旧稿正文");
        assert_eq!(chapter_now.summary.word_count, 4);

        let list = revision_list_impl(&db, &project.id, &chapter).unwrap();
        assert_eq!(list.revisions.len(), 2, "恢复前正文必须留下快照");
        let pre = list
            .revisions
            .iter()
            .find(|item| item.id == restored.pre_restore_revision_id)
            .unwrap();
        assert_eq!(pre.source, "pre_restore");
        assert_eq!(pre.content_sha256, content_hash("新稿正文"));
        let restored_meta = list
            .revisions
            .iter()
            .find(|item| item.id == revision.id)
            .unwrap();
        assert!(restored_meta.matches_current);
    }

    #[test]
    fn revision_delete_keeps_latest_and_checks_ownership() {
        let db = memdb();
        let project = novel_project(&db, "快照清理");
        let chapter = make_chapter(&db, &project.id, "第一章", "初稿");
        let first = manual_snapshot(&db, &project.id, &chapter, "初稿快照");
        save_content(&db, &chapter, "二稿");
        let second = manual_snapshot(&db, &project.id, &chapter, "二稿快照");
        assert_eq!(second.revision_no, 2);

        // 最新快照是对照基线，不允许删除。
        let err = revision_delete_impl(&db, &project.id, &second.id).unwrap_err();
        assert!(err.to_string().contains("不能删除当前最新的正文快照"));
        assert_eq!(
            revision_list_impl(&db, &project.id, &chapter)
                .unwrap()
                .revisions
                .len(),
            2
        );

        // 非最新快照可删除。
        revision_delete_impl(&db, &project.id, &first.id).unwrap();
        let list = revision_list_impl(&db, &project.id, &chapter).unwrap();
        assert_eq!(list.revisions.len(), 1);
        assert_eq!(list.revisions[0].id, second.id);

        // 跨项目、归档项目都不得删除。
        let other = novel_project(&db, "另一本");
        assert!(matches!(
            revision_delete_impl(&db, &other.id, &second.id).unwrap_err(),
            AppError::NotFound(_)
        ));
        save_content(&db, &chapter, "三稿");
        let third = manual_snapshot(&db, &project.id, &chapter, "三稿快照");
        crate::commands::project_workspace::workspace_project_set_status_impl(
            &db,
            &project.id,
            "archived".into(),
        )
        .unwrap();
        assert!(revision_delete_impl(&db, &project.id, &second.id).is_err());
        // 恢复 active 后可删；最新（third）仍保留。
        crate::commands::project_workspace::workspace_project_set_status_impl(
            &db,
            &project.id,
            "active".into(),
        )
        .unwrap();
        revision_delete_impl(&db, &project.id, &second.id).unwrap();
        assert_eq!(
            revision_list_impl(&db, &project.id, &chapter)
                .unwrap()
                .revisions
                .first()
                .unwrap()
                .id,
            third.id
        );
    }

    #[test]
    fn review_round_and_issue_keep_status_history_and_stale_location() {
        let db = memdb();
        let project = novel_project(&db, "审校小说");
        let chapter = make_chapter(&db, &project.id, "第一章", "城门\n旧灯");
        let revision = manual_snapshot(&db, &project.id, &chapter, "待审版本");

        let round = review_round_save_impl(
            &db,
            &project.id,
            None,
            round_draft("第一轮", "chapter", Some(&chapter)),
        )
        .unwrap();
        assert_eq!(round.round_no, 1);
        assert_eq!(round.status, "planned");
        assert!(round.scope_valid);
        assert_eq!(round.scope_chapter_title, "第一章");

        let mut active = round_draft("第一轮", "chapter", Some(&chapter));
        active.status = "active".into();
        let round = review_round_save_impl(&db, &project.id, Some(round.id), active).unwrap();
        assert_eq!(round.status, "active");
        assert!(!round.started_at.is_empty());

        let issue = review_issue_save_impl(
            &db,
            &project.id,
            None,
            issue_draft(
                &round.id,
                "灯的颜色前后不一致",
                Some(chapter.clone()),
                Some(revision.id.clone()),
            ),
        )
        .unwrap();
        assert_eq!(issue.status, "open");
        assert_eq!(issue.location_state, "current");

        let mut accepted = issue_draft(
            &round.id,
            "灯的颜色前后不一致",
            Some(chapter.clone()),
            Some(revision.id.clone()),
        );
        accepted.status = "accepted".into();
        accepted.status_reason = "确认是问题，排入当前轮次".into();
        review_issue_save_impl(&db, &project.id, Some(issue.id.clone()), accepted).unwrap();

        let mut fixed = issue_draft(
            &round.id,
            "灯的颜色前后不一致",
            Some(chapter.clone()),
            Some(revision.id.clone()),
        );
        fixed.status = "fixed".into();
        fixed.status_reason = "已统一为暖黄".into();
        let saved =
            review_issue_save_impl(&db, &project.id, Some(issue.id.clone()), fixed).unwrap();
        assert_eq!(saved.status, "fixed");

        let snapshot = review_snapshot_impl(&db, &project.id).unwrap();
        assert_eq!(
            snapshot.history.len(),
            3,
            "创建 + accepted + fixed 三次状态历史"
        );
        assert_eq!(snapshot.summary.fixed, 1);
        assert_eq!(snapshot.summary.unresolved, 0);

        save_content(&db, &chapter, "城门\n旧灯已改");
        let snapshot = review_snapshot_impl(&db, &project.id).unwrap();
        let issue = snapshot.issues.iter().find(|i| i.id == saved.id).unwrap();
        assert_eq!(issue.location_state, "stale", "正文变化后定位失效");
        assert_eq!(snapshot.summary.stale, 1);
    }

    #[test]
    fn issue_must_match_round_scope() {
        let db = memdb();
        let project = novel_project(&db, "审校小说");
        let a = make_chapter(&db, &project.id, "第一章", "甲");
        let b = make_chapter(&db, &project.id, "第二章", "乙");
        let round = review_round_save_impl(
            &db,
            &project.id,
            None,
            round_draft("只看第一章", "chapter", Some(&a)),
        )
        .unwrap();
        let err = review_issue_save_impl(
            &db,
            &project.id,
            None,
            issue_draft(&round.id, "越界问题", Some(b), None),
        );
        assert!(err.is_err(), "问题章节必须落在轮次范围");
    }

    #[test]
    fn deleting_round_cascades_issues_and_history() {
        let db = memdb();
        let project = novel_project(&db, "审校小说");
        let chapter = make_chapter(&db, &project.id, "第一章", "正文");
        let round = review_round_save_impl(
            &db,
            &project.id,
            None,
            round_draft("第一轮", "chapter", Some(&chapter)),
        )
        .unwrap();
        review_issue_save_impl(
            &db,
            &project.id,
            None,
            issue_draft(&round.id, "问题", Some(chapter), None),
        )
        .unwrap();
        review_round_delete_impl(&db, &project.id, &round.id).unwrap();
        let snapshot = review_snapshot_impl(&db, &project.id).unwrap();
        assert!(snapshot.rounds.is_empty());
        assert!(snapshot.issues.is_empty());
        assert!(snapshot.history.is_empty());
    }
}
