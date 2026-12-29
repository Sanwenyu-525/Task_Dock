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
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tauri::State;

use crate::agents::now_iso;
use crate::commands::project_workspace::novel_chapter_save_content_in_conn;
use crate::db::Db;
use crate::error::{AppError, AppResult};
// 原为本文件私有副本，已收敛到 `util::validation`。
use crate::util::validation::validate_enum;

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

pub const MAX_REVISIONS_PER_CHAPTER: i64 = 500;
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
    pub revision: i64,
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
    pub revision: i64,
    pub history_revision: i64,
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
    pub revision: i64,
    pub history_revision: i64,
    pub pre_restore_revision_id: String,
    pub restored_from_revision_id: String,
    pub restored_from_revision_no: i64,
    pub chapter: crate::commands::project_workspace::NovelChapterSummary,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelReviewRound {
    pub revision: i64,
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
    pub revision: i64,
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

mod manuscript_reads;
pub use manuscript_reads::*;
mod manuscript_previews;
pub use manuscript_previews::*;
mod manuscript_records;
pub use manuscript_records::*;
mod manuscript_diff;
pub use manuscript_diff::*;
mod revision_impact;
pub use revision_impact::*;
mod manuscript_writes;
pub use manuscript_writes::*;

mod review_reads;
pub use review_reads::*;
mod review_deletion_ipc;
pub use review_deletion_ipc::ReviewDeletionPreviewRequest;
mod review_versions;
pub use review_versions::*;
mod review_round_writes;
pub use review_round_writes::*;
mod review_issue_writes;
pub use review_issue_writes::*;
mod review_references;
pub use review_references::*;
mod review_workflow;
pub use review_workflow::*;
pub mod review_workflow_ipc;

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
    preview_action: Option<ManuscriptAction>,
) -> AppResult<serde_json::Value> {
    revision_read_impl(&db, &project_id, &revision_id, preview_action)
}

#[tauri::command]
pub fn novel_manuscript_revision_create(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    draft: NovelManuscriptRevisionDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelManuscriptRevision> {
    revision_create_checked_impl(&db, &project_id, &chapter_id, draft, expected_revision)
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
pub fn novel_manuscript_revision_impact_preview(
    db: State<'_, Arc<Db>>, project_id: String, chapter_id: String,
    from_revision_id: String, to_revision_id: Option<String>,
    expected_from_sha256: String, expected_to_sha256: String,
) -> AppResult<NovelRevisionImpactPreview> {
    revision_impact_preview_impl(&db, &project_id, &chapter_id, &from_revision_id,
        to_revision_id.as_deref(), &expected_from_sha256, &expected_to_sha256)
}
#[tauri::command]
pub fn novel_manuscript_revision_restore(
    db: State<'_, Arc<Db>>,
    project_id: String,
    revision_id: String,
    expected_content_sha256: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelRevisionRestoreResult> {
    revision_restore_checked_impl(
        &db,
        &project_id,
        &revision_id,
        &expected_content_sha256,
        expected_revision,
        preview_hash.as_deref(),
    )
}

#[tauri::command]
pub fn novel_manuscript_revision_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    revision_id: String,
    expected_revision: Option<i64>,
    expected_history_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelRevisionReviewOk> {
    revision_delete_checked_impl(
        &db,
        &project_id,
        &revision_id,
        expected_revision,
        expected_history_revision,
        preview_hash.as_deref(),
    )?;
    Ok(NovelRevisionReviewOk { ok: true })
}

#[tauri::command]
pub fn novel_review_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
    delete_preview: Option<ReviewDeletionPreviewRequest>,
) -> AppResult<serde_json::Value> {
    review_deletion_ipc::review_read_impl(&db, &project_id, delete_preview)
}

#[tauri::command]
pub fn novel_review_round_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelReviewRoundDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelReviewRound> {
    review_round_save_checked_impl(&db, &project_id, id, draft, expected_revision)
}

#[tauri::command]
pub fn novel_review_round_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelRevisionReviewOk> {
    review_deletion_ipc::review_delete_with_preview(
        &db, &project_id, id, crate::agent_access::domains::novel::ReviewKind::Round, expected_revision, preview_hash,
    )?;
    Ok(NovelRevisionReviewOk { ok: true })
}

#[tauri::command]
pub fn novel_review_issue_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelReviewIssueDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelReviewIssue> {
    review_issue_save_checked_impl(&db, &project_id, id, draft, expected_revision)
}

#[tauri::command]
pub fn novel_review_issue_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelRevisionReviewOk> {
    review_deletion_ipc::review_delete_with_preview(
        &db, &project_id, id, crate::agent_access::domains::novel::ReviewKind::Issue, expected_revision, preview_hash,
    )?;
    Ok(NovelRevisionReviewOk { ok: true })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::project_workspace::novel_chapter_get_impl;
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
    fn revision_impact_uses_real_refs_and_exact_hashes_without_writing() {
        let db = memdb();
        let p = novel_project(&db, "impact");
        let a = make_chapter(&db, &p.id, "before", "旧灯");
        let b = make_chapter(&db, &p.id, "after", "后文");
        let other = novel_project(&db, "other");
        let c = make_chapter(&db, &other.id, "outside", "外部");
        let rev = manual_snapshot(&db, &p.id, &a, "old");
        save_content(&db, &a, "新灯");
        db.with_conn(|conn| {
            conn.execute("UPDATE novel_chapters SET volume_id=NULL,sort_order=0 WHERE id=?1", params![a])?;
            conn.execute("UPDATE novel_chapters SET volume_id=NULL,sort_order=1 WHERE id=?1", params![b])?;
            conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES('impact-character',?1,'灯', 't','t')", params![p.id])?;
            for (ref_id, ch) in [("impact-source", &a), ("impact-later", &b), ("impact-cross", &c)] {
                conn.execute("INSERT INTO novel_entity_refs(id,project_id,entity_type,entity_id,chapter_id,created_at) VALUES(?1,?2,'character','impact-character',?3,'t')", params![ref_id,p.id,ch])?;
            }
            Ok::<_, AppError>(())
        }).unwrap();
        let old_hash = rev.content_sha256.clone();
        let new_hash = content_hash("新灯");
        let result = revision_impact_preview_impl(&db,&p.id,&a,&rev.id,None,&old_hash,&new_hash).unwrap();
        assert_eq!(result.coverage,"chapter_links_only");
        assert_eq!(result.changed_lines.len(),1);
        assert_eq!(result.changed_lines[0].old_text,"旧灯");
        assert_eq!(result.changed_lines[0].new_text,"新灯");
        assert_eq!(result.candidates.len(),1);
        let candidate=&result.candidates[0];
        assert_eq!(candidate.entity_id,"impact-character");
        assert_eq!(candidate.reference_id,"impact-source");
        assert_eq!(candidate.later_chapter_id.as_deref(),Some(b.as_str()));
        assert_eq!(candidate.later_reference_id.as_deref(),Some("impact-later"));
        assert!(revision_impact_preview_impl(&db,&p.id,&a,&rev.id,None,&old_hash,"stale").is_err());
        assert!(revision_impact_preview_impl(&db,&other.id,&a,&rev.id,None,&old_hash,&new_hash).is_err());
        let nochange=revision_impact_preview_impl(&db,&p.id,&a,&rev.id,Some(&rev.id),&old_hash,&old_hash).unwrap();
        assert_eq!(nochange.coverage,"unchanged");
        assert!(nochange.candidates.is_empty());
        assert_eq!(novel_chapter_get_impl(&db,&a).unwrap().content,"新灯");
        assert_eq!(revision_list_impl(&db,&p.id,&a).unwrap().revisions.len(),1);
    }
    #[test]
    fn revision_impact_includes_explicit_outline_and_location_relationships() {
        let db = memdb();
        let p = novel_project(&db, "真实关系");
        let a = make_chapter(&db, &p.id, "前章", "旧城");
        let b = make_chapter(&db, &p.id, "后章", "后文");
        let q = novel_project(&db, "无关作品");
        let rev = manual_snapshot(&db, &p.id, &a, "初稿");
        save_content(&db, &a, "新城");
        db.with_conn(|conn| {
            conn.execute("UPDATE novel_chapters SET volume_id=NULL,sort_order=0 WHERE id=?1", params![a])?;
            conn.execute("UPDATE novel_chapters SET volume_id=NULL,sort_order=1 WHERE id=?1", params![b])?;
            conn.execute("INSERT INTO novel_outline_nodes(id,project_id,node_kind,title,target_chapter_id,created_at,updated_at) VALUES('node-a',?1,'beat','大纲前章',?2,'t','t'),('node-b',?1,'beat','大纲后章',?3,'t','t')", params![p.id,a,b])?;
            conn.execute("INSERT INTO novel_plotlines(id,project_id,name,created_at,updated_at) VALUES('plot',?1,'主线','t','t')", params![p.id])?;
            conn.execute("INSERT INTO novel_outline_node_plotlines(id,project_id,node_id,plotline_id,created_at) VALUES('plot-a',?1,'node-a','plot','t'),('plot-b',?1,'node-b','plot','t')", params![p.id])?;
            conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES('pov',?1,'叙述者','t','t'),('other-pov',?2,'叙述者','t','t')", params![p.id,q.id])?;
            conn.execute("INSERT INTO novel_worldview_entries(id,project_id,kind,name,created_at,updated_at) VALUES('loc',?1,'location','城镇','t','t'),('event-loc',?1,'location','河口','t','t'),('other-loc',?2,'location','城镇','t','t')", params![p.id,q.id])?;
            conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,pov_character_id,location_id,created_at,updated_at) VALUES('scene-a',?1,?2,'场景前章','pov','loc','t','t'),('scene-b',?1,?3,'场景后章','pov','loc','t','t'),('scene-cross',?1,?2,'错误归属','other-pov','other-loc','t','t')",params![p.id,a,b])?;
            conn.execute("INSERT INTO novel_scene_links(id,project_id,scene_id,entity_type,entity_id,created_at) VALUES('outline-link',?1,'scene-a','outline_node','node-b','t')",params![p.id])?;
            conn.execute("INSERT INTO novel_timeline_events(id,project_id,title,location_id,created_at,updated_at) VALUES('event-a',?1,'事件甲','event-loc','t','t'),('event-b',?1,'事件乙','event-loc','t','t')",params![p.id])?;
            conn.execute("INSERT INTO novel_event_presentations(id,project_id,event_id,chapter_id,created_at,updated_at) VALUES('present-a',?1,'event-a',?2,'t','t'),('present-b',?1,'event-b',?3,'t','t')",params![p.id,a,b])?;
            Ok::<_,AppError>(())
        }).unwrap();
        let got=revision_impact_preview_impl(&db,&p.id,&a,&rev.id,None,&rev.content_sha256,&content_hash("新城")).unwrap();
        let linked=|kind:&str,ref_id:&str,later_ref:&str| got.candidates.iter().any(|c|
            c.reference_kind==kind && c.reference_id==ref_id && c.later_reference_id.as_deref()==Some(later_ref));
        assert!(linked("outline_plotline","plot-a","plot-b"));
        assert!(linked("scene_link","outline-link","node-b"));
        assert!(linked("scene_pov","scene-a","scene-b"));
        assert!(linked("scene_location","scene-a","scene-b"));
        assert!(linked("event_presentation_location","present-a","present-b"));
        assert!(!got.candidates.iter().any(|c|c.entity_id=="other-pov" || c.entity_id=="other-loc"));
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

mod snapshots;
pub use snapshots::{
    review_snapshot_filtered_in_conn, review_snapshot_impl, review_snapshot_in_conn,
};
