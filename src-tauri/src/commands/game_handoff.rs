//! W6：游戏对象的 Agent 交接包、成果回执与独立核验。
//!
//! 边界（docs/game-workspace/26、18 §11、05 §8）：
//! - 游戏领域只承载对象上下文、交接约束与成果语义，不新建 Agent 运行平台；
//! - 交接包固化对象 revision、已批准设计版本、任务、授权工程引用与上下文快照；
//! - Agent 自述永远是 `reported`，人工/后续可信执行器的独立核验才形成 verified；
//! - 回执只追加；核验只追加且同一回执只能核验一次；拒绝后必须由新回执返工；
//! - 对象或设计版本变化后，旧交接不得继续回执/核验，必须重新装配。
//!
//! 本模块不执行任意命令、不打开文件、不调用引擎；`game_assets` 仍只保存登记引用。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

pub const MIGRATION_115: (i64, &'static str) = (
    115,
    r#"
CREATE TABLE game_handoffs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  object_revision INTEGER NOT NULL CHECK (object_revision >= 1),
  design_version_id TEXT,
  task_item_id TEXT,
  target_agent_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ready'
    CHECK (status IN ('ready','delivered','verified','rejected','cancelled')),
  summary TEXT NOT NULL,
  goals_json TEXT NOT NULL,
  non_goals_json TEXT NOT NULL,
  allowed_scope_json TEXT NOT NULL,
  authorized_ref_ids_json TEXT NOT NULL,
  acceptance_criteria_json TEXT NOT NULL,
  forbidden_actions_json TEXT NOT NULL,
  context_budget INTEGER NOT NULL DEFAULT 8000
    CHECK (context_budget BETWEEN 1000 AND 30000),
  context_snapshot_json TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'local',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  cancelled_at TEXT,
  cancel_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id),
  UNIQUE (project_id, request_id)
);
CREATE INDEX idx_gc_handoffs_object
  ON game_handoffs(project_id, object_id, created_at DESC, id DESC);

CREATE TABLE game_delivery_reports (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  handoff_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  base_object_revision INTEGER NOT NULL CHECK (base_object_revision >= 1),
  design_version_id TEXT,
  result TEXT NOT NULL
    CHECK (result IN ('completed','partial','blocked','failed')),
  summary TEXT NOT NULL,
  completed_items_json TEXT NOT NULL,
  changed_files_json TEXT NOT NULL,
  commit_refs_json TEXT NOT NULL,
  test_commands_json TEXT NOT NULL,
  test_results_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  unverified_scope TEXT NOT NULL DEFAULT '',
  deviations TEXT NOT NULL DEFAULT '',
  risks TEXT NOT NULL DEFAULT '',
  rollback_plan TEXT NOT NULL DEFAULT '',
  submitted_by TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'reported'
    CHECK (source IN ('reported','observed')),
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (handoff_id, project_id)
    REFERENCES game_handoffs(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id),
  UNIQUE (handoff_id, request_id)
);
CREATE INDEX idx_gc_delivery_reports_handoff
  ON game_delivery_reports(project_id, handoff_id, created_at DESC, id DESC);

CREATE TABLE game_delivery_verifications (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  report_id TEXT NOT NULL,
  handoff_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('verified','rejected')),
  note TEXT NOT NULL,
  verified_by TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (report_id, project_id)
    REFERENCES game_delivery_reports(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (handoff_id, project_id)
    REFERENCES game_handoffs(id, project_id) ON DELETE CASCADE,
  UNIQUE (report_id, project_id),
  UNIQUE (project_id, request_id)
);
CREATE INDEX idx_gc_delivery_verifications_handoff
  ON game_delivery_verifications(project_id, handoff_id, created_at DESC, id DESC);
"#,
);

const MAX_TEXT: usize = 4000;
const MAX_SUMMARY: usize = 2000;
const MAX_LIST_ITEMS: usize = 30;
const MAX_LIST_ITEM_CHARS: usize = 500;
const MAX_REF_IDS: usize = 30;
const MAX_REPORTS: i64 = 200;

fn now_iso() -> String {
    crate::agents::now_iso()
}

fn validation(message: impl Into<String>) -> AppError {
    AppError::Validation(message.into())
}

fn clean_required(value: &str, label: &str, max: usize) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(validation(format!("{label}不能为空")));
    }
    if value.chars().count() > max {
        return Err(validation(format!("{label}超过 {max} 字符")));
    }
    Ok(value.to_string())
}

fn clean_optional(value: Option<&str>, label: &str, max: usize) -> AppResult<String> {
    let value = value.unwrap_or("").trim();
    if value.chars().count() > max {
        return Err(validation(format!("{label}超过 {max} 字符")));
    }
    Ok(value.to_string())
}

fn clean_list(items: &[String], label: &str, max_items: usize) -> AppResult<Vec<String>> {
    if items.len() > max_items {
        return Err(validation(format!("{label}最多 {max_items} 条")));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let value = item.trim();
        if value.chars().count() > MAX_LIST_ITEM_CHARS {
            return Err(validation(format!(
                "{label}单条超过 {MAX_LIST_ITEM_CHARS} 字符"
            )));
        }
        if !value.is_empty() {
            out.push(value.to_string());
        }
    }
    Ok(out)
}

fn parse_list(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn parse_ref_ids(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn request_hash<T: Serialize>(operation: &str, payload: &T) -> AppResult<String> {
    use sha2::{Digest, Sha256};
    let raw = serde_json::to_string(&json!({
        "operation": operation,
        "payload": payload,
    }))?;
    let digest = Sha256::digest(raw.as_bytes());
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoffCreateInput {
    pub project_id: String,
    pub object_id: String,
    /// UI 当前看到的对象 revision；服务端在事务内复核，过期返回 Conflict。
    pub object_revision: i64,
    pub task_item_id: String,
    pub design_version_id: Option<String>,
    pub target_agent_id: Option<String>,
    pub summary: String,
    #[serde(default)]
    pub goals: Vec<String>,
    #[serde(default)]
    pub non_goals: Vec<String>,
    #[serde(default)]
    pub allowed_scope: Vec<String>,
    #[serde(default)]
    pub authorized_ref_ids: Vec<String>,
    #[serde(default)]
    pub acceptance_criteria: Vec<String>,
    #[serde(default)]
    pub forbidden_actions: Vec<String>,
    pub context_budget: Option<i64>,
    pub request_id: String,
    #[serde(default)]
    pub created_by: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoffCancelInput {
    pub project_id: String,
    pub handoff_id: String,
    pub expected_revision: i64,
    pub reason: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDeliveryCreateInput {
    pub project_id: String,
    pub handoff_id: String,
    pub expected_handoff_revision: i64,
    pub result: String,
    pub summary: String,
    #[serde(default)]
    pub completed_items: Vec<String>,
    #[serde(default)]
    pub changed_files: Vec<String>,
    #[serde(default)]
    pub commit_refs: Vec<String>,
    #[serde(default)]
    pub test_commands: Vec<String>,
    #[serde(default)]
    pub test_results: Vec<String>,
    #[serde(default)]
    pub evidence: Vec<String>,
    #[serde(default)]
    pub unverified_scope: String,
    #[serde(default)]
    pub deviations: String,
    #[serde(default)]
    pub risks: String,
    #[serde(default)]
    pub rollback_plan: String,
    pub submitted_by: String,
    pub request_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDeliveryVerifyInput {
    pub project_id: String,
    pub report_id: String,
    pub expected_handoff_revision: i64,
    pub outcome: String,
    pub note: String,
    pub verified_by: String,
    pub request_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoffAuthorizedRef {
    pub link_id: String,
    pub asset_id: String,
    pub kind: String,
    pub name: String,
    pub role: String,
    pub relative_path: String,
    pub note: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoff {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub object_name: String,
    pub object_type: String,
    pub object_revision: i64,
    pub object_current_revision: i64,
    pub object_archived: bool,
    pub object_revision_stale: bool,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub task_item_id: Option<String>,
    pub task_title: Option<String>,
    pub task_item_exists: bool,
    pub target_agent_id: String,
    pub status: String,
    pub summary: String,
    pub goals: Vec<String>,
    pub non_goals: Vec<String>,
    pub allowed_scope: Vec<String>,
    pub authorized_refs: Vec<GameHandoffAuthorizedRef>,
    pub acceptance_criteria: Vec<String>,
    pub forbidden_actions: Vec<String>,
    pub context_budget: i64,
    pub context_snapshot: Value,
    pub request_id: String,
    pub created_by: String,
    pub revision: i64,
    pub cancelled_at: Option<String>,
    pub cancel_reason: String,
    pub created_at: String,
    pub updated_at: String,
    pub report_count: i64,
    pub latest_report_id: Option<String>,
    pub latest_report_result: Option<String>,
    pub latest_verification_outcome: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDeliveryReport {
    pub id: String,
    pub project_id: String,
    pub handoff_id: String,
    pub object_id: String,
    pub base_object_revision: i64,
    pub design_version_id: Option<String>,
    pub result: String,
    pub summary: String,
    pub completed_items: Vec<String>,
    pub changed_files: Vec<String>,
    pub commit_refs: Vec<String>,
    pub test_commands: Vec<String>,
    pub test_results: Vec<String>,
    pub evidence: Vec<String>,
    pub unverified_scope: String,
    pub deviations: String,
    pub risks: String,
    pub rollback_plan: String,
    pub submitted_by: String,
    pub source: String,
    pub request_id: String,
    pub created_at: String,
    pub verification_id: Option<String>,
    pub verification_outcome: Option<String>,
    pub verification_note: Option<String>,
    pub verified_by: Option<String>,
    pub verified_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDeliveryVerification {
    pub id: String,
    pub project_id: String,
    pub report_id: String,
    pub handoff_id: String,
    pub outcome: String,
    pub note: String,
    pub verified_by: String,
    pub request_id: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoffOverview {
    pub handoffs: Vec<GameHandoff>,
    pub reports: Vec<GameDeliveryReport>,
    pub verifications: Vec<GameDeliveryVerification>,
    pub total: i64,
    pub offset: i64,
    pub limit: i64,
}

struct ObjectMeta {
    name: String,
    object_type: String,
    summary: String,
    lifecycle: String,
    revision: i64,
    parent_object_id: Option<String>,
}

struct TaskMeta {
    title: String,
    status: String,
    stage: String,
}

struct DesignMeta {
    version_no: i64,
    status: String,
    summary: String,
    content_hash: String,
}

fn load_object_meta(conn: &Connection, project_id: &str, object_id: &str) -> AppResult<ObjectMeta> {
    conn.query_row(
        "SELECT name, object_type, summary, lifecycle_status, revision, parent_object_id
         FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
        params![object_id, project_id],
        |r| {
            Ok(ObjectMeta {
                name: r.get(0)?,
                object_type: r.get(1)?,
                summary: r.get(2)?,
                lifecycle: r.get(3)?,
                revision: r.get(4)?,
                parent_object_id: r.get(5)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("内容对象不存在或不属于当前项目: {object_id}")))
}

fn require_writable_object(meta: &ObjectMeta) -> AppResult<()> {
    if meta.lifecycle == "archived" {
        return Err(validation("对象已归档，只读；恢复为草稿后才能重新装配交接"));
    }
    Ok(())
}

fn load_task_meta(conn: &Connection, project_id: &str, task_id: &str) -> AppResult<TaskMeta> {
    conn.query_row(
        "SELECT title, status, stage FROM workspace_items
         WHERE id = ?1 AND project_id = ?2",
        params![task_id, project_id],
        |r| {
            Ok(TaskMeta {
                title: r.get(0)?,
                status: r.get(1)?,
                stage: r.get(2)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("交接任务不存在或不属于当前项目: {task_id}")))
}

fn load_design_meta(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    design_version_id: &str,
) -> AppResult<DesignMeta> {
    conn.query_row(
        "SELECT version_no, status, summary, content_hash FROM game_design_versions
         WHERE id = ?1 AND project_id = ?2 AND object_id = ?3",
        params![design_version_id, project_id, object_id],
        |r| {
            Ok(DesignMeta {
                version_no: r.get(0)?,
                status: r.get(1)?,
                summary: r.get(2)?,
                content_hash: r.get(3)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("设计版本不存在或不属于当前对象".into()))
}

/// 只允许现存的实现/资产关联 ID；返回结构化引用，不复制绝对路径。
fn load_authorized_refs(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    ref_ids: &[String],
) -> AppResult<Vec<GameHandoffAuthorizedRef>> {
    if ref_ids.len() > MAX_REF_IDS {
        return Err(validation(format!("授权工程引用最多 {MAX_REF_IDS} 条")));
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for raw in ref_ids {
        let id = raw.trim();
        if id.is_empty() {
            return Err(validation("授权工程引用 ID 不能为空"));
        }
        if !seen.insert(id.to_string()) {
            return Err(validation("授权工程引用 ID 不能重复"));
        }
        let row = conn
            .query_row(
                "SELECT l.id, l.asset_id, a.kind, a.name, a.relative_path, l.role, l.note
                 FROM game_content_asset_links l
                 JOIN game_assets a ON a.id = l.asset_id AND a.project_id = l.project_id
                 WHERE l.id = ?1 AND l.project_id = ?2 AND l.object_id = ?3",
                params![id, project_id, object_id],
                |r| {
                    Ok(GameHandoffAuthorizedRef {
                        link_id: r.get(0)?,
                        asset_id: r.get(1)?,
                        kind: r.get(2)?,
                        name: r.get(3)?,
                        role: r.get(4)?,
                        relative_path: r.get(5)?,
                        note: r.get(6)?,
                    })
                },
            )
            .optional()?;
        let Some(row) = row else {
            return Err(AppError::NotFound(format!(
                "授权工程引用不存在或不属于当前对象: {id}"
            )));
        };
        out.push(row);
    }
    Ok(out)
}

fn load_handoff(conn: &Connection, project_id: &str, handoff_id: &str) -> AppResult<GameHandoff> {
    let row = conn
        .query_row(
            "SELECT h.id, h.project_id, h.object_id, h.object_revision,
                    h.design_version_id, h.task_item_id, h.target_agent_id, h.status,
                    h.summary, h.goals_json, h.non_goals_json, h.allowed_scope_json,
                    h.authorized_ref_ids_json, h.acceptance_criteria_json,
                    h.forbidden_actions_json, h.context_budget, h.context_snapshot_json,
                    h.request_id, h.created_by, h.revision, h.cancelled_at, h.cancel_reason,
                    h.created_at, h.updated_at,
                    o.name, o.object_type, o.revision, o.lifecycle_status
             FROM game_handoffs h
             JOIN game_content_objects o
               ON o.id = h.object_id AND o.project_id = h.project_id
             WHERE h.id = ?1 AND h.project_id = ?2",
            params![handoff_id, project_id],
            |r| {
                let design_version_id: Option<String> = r.get(4)?;
                let task_item_id: Option<String> = r.get(5)?;
                Ok((
                    GameHandoff {
                        id: r.get(0)?,
                        project_id: r.get(1)?,
                        object_id: r.get(2)?,
                        object_revision: r.get(3)?,
                        design_version_id,
                        task_item_id,
                        target_agent_id: r.get(6)?,
                        status: r.get(7)?,
                        summary: r.get(8)?,
                        goals: parse_list(&r.get::<_, String>(9)?),
                        non_goals: parse_list(&r.get::<_, String>(10)?),
                        allowed_scope: parse_list(&r.get::<_, String>(11)?),
                        authorized_refs: Vec::new(),
                        acceptance_criteria: parse_list(&r.get::<_, String>(13)?),
                        forbidden_actions: parse_list(&r.get::<_, String>(14)?),
                        context_budget: r.get(15)?,
                        context_snapshot: serde_json::from_str(&r.get::<_, String>(16)?)
                            .unwrap_or_else(|_| json!({})),
                        request_id: r.get(17)?,
                        created_by: r.get(18)?,
                        revision: r.get(19)?,
                        cancelled_at: r.get(20)?,
                        cancel_reason: r.get(21)?,
                        created_at: r.get(22)?,
                        updated_at: r.get(23)?,
                        object_name: r.get(24)?,
                        object_type: r.get(25)?,
                        object_current_revision: r.get(26)?,
                        object_archived: r.get::<_, String>(27)? == "archived",
                        object_revision_stale: false,
                        design_version_no: None,
                        task_title: None,
                        task_item_exists: false,
                        report_count: 0,
                        latest_report_id: None,
                        latest_report_result: None,
                        latest_verification_outcome: None,
                    },
                    r.get::<_, String>(12)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("交接不存在或不属于当前项目: {handoff_id}")))?;
    let (mut handoff, raw_ref_ids) = (row.0, row.1);
    handoff.object_revision_stale = handoff.object_current_revision != handoff.object_revision;
    handoff.authorized_refs =
        load_authorized_refs(conn, project_id, &handoff.object_id, &parse_ref_ids(&raw_ref_ids))?;

    if let Some(task_id) = handoff.task_item_id.as_deref() {
        handoff.task_title = conn
            .query_row(
                "SELECT title FROM workspace_items WHERE id = ?1 AND project_id = ?2",
                params![task_id, project_id],
                |r| r.get(0),
            )
            .optional()?;
        handoff.task_item_exists = handoff.task_title.is_some();
    }
    if let Some(design_id) = handoff.design_version_id.as_deref() {
        handoff.design_version_no = conn
            .query_row(
                "SELECT version_no FROM game_design_versions
                 WHERE id = ?1 AND project_id = ?2 AND object_id = ?3",
                params![design_id, project_id, handoff.object_id],
                |r| r.get(0),
            )
            .optional()?;
    }

    let (report_count, latest_report_id, latest_result): (i64, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT COUNT(*),
                    (SELECT id FROM game_delivery_reports
                     WHERE project_id = ?1 AND handoff_id = ?2
                     ORDER BY created_at DESC, id DESC LIMIT 1),
                    (SELECT result FROM game_delivery_reports
                     WHERE project_id = ?1 AND handoff_id = ?2
                     ORDER BY created_at DESC, id DESC LIMIT 1)
             FROM game_delivery_reports WHERE project_id = ?1 AND handoff_id = ?2",
            params![project_id, handoff_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
    handoff.report_count = report_count;
    handoff.latest_report_result = latest_result;
    if let Some(report_id) = latest_report_id.as_deref() {
        handoff.latest_verification_outcome = conn
            .query_row(
                "SELECT outcome FROM game_delivery_verifications
                 WHERE project_id = ?1 AND report_id = ?2",
                params![project_id, report_id],
                |r| r.get(0),
            )
            .optional()?;
        handoff.latest_report_id = Some(report_id.to_string());
    }
    Ok(handoff)
}

fn load_report(conn: &Connection, project_id: &str, report_id: &str) -> AppResult<GameDeliveryReport> {
    conn.query_row(
        "SELECT r.id, r.project_id, r.handoff_id, r.object_id, r.base_object_revision,
                r.design_version_id, r.result, r.summary, r.completed_items_json,
                r.changed_files_json, r.commit_refs_json, r.test_commands_json,
                r.test_results_json, r.evidence_json, r.unverified_scope, r.deviations,
                r.risks, r.rollback_plan, r.submitted_by, r.source, r.request_id, r.created_at,
                v.id, v.outcome, v.note, v.verified_by, v.created_at
         FROM game_delivery_reports r
         LEFT JOIN game_delivery_verifications v
           ON v.report_id = r.id AND v.project_id = r.project_id
         WHERE r.id = ?1 AND r.project_id = ?2",
        params![report_id, project_id],
        |r| {
            Ok(GameDeliveryReport {
                id: r.get(0)?,
                project_id: r.get(1)?,
                handoff_id: r.get(2)?,
                object_id: r.get(3)?,
                base_object_revision: r.get(4)?,
                design_version_id: r.get(5)?,
                result: r.get(6)?,
                summary: r.get(7)?,
                completed_items: parse_list(&r.get::<_, String>(8)?),
                changed_files: parse_list(&r.get::<_, String>(9)?),
                commit_refs: parse_list(&r.get::<_, String>(10)?),
                test_commands: parse_list(&r.get::<_, String>(11)?),
                test_results: parse_list(&r.get::<_, String>(12)?),
                evidence: parse_list(&r.get::<_, String>(13)?),
                unverified_scope: r.get(14)?,
                deviations: r.get(15)?,
                risks: r.get(16)?,
                rollback_plan: r.get(17)?,
                submitted_by: r.get(18)?,
                source: r.get(19)?,
                request_id: r.get(20)?,
                created_at: r.get(21)?,
                verification_id: r.get(22)?,
                verification_outcome: r.get(23)?,
                verification_note: r.get(24)?,
                verified_by: r.get(25)?,
                verified_at: r.get(26)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("成果回执不存在: {report_id}")))
}

fn load_verification(
    conn: &Connection,
    project_id: &str,
    verification_id: &str,
) -> AppResult<GameDeliveryVerification> {
    conn.query_row(
        "SELECT id, project_id, report_id, handoff_id, outcome, note, verified_by, request_id, created_at
         FROM game_delivery_verifications
         WHERE id = ?1 AND project_id = ?2",
        params![verification_id, project_id],
        |r| {
            Ok(GameDeliveryVerification {
                id: r.get(0)?,
                project_id: r.get(1)?,
                report_id: r.get(2)?,
                handoff_id: r.get(3)?,
                outcome: r.get(4)?,
                note: r.get(5)?,
                verified_by: r.get(6)?,
                request_id: r.get(7)?,
                created_at: r.get(8)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("核验记录不存在: {verification_id}")))
}

pub fn get_handoff_context_in_conn(
    conn: &Connection,
    project_id: &str,
    handoff_id: &str,
) -> AppResult<GameHandoff> {
    load_handoff(conn, project_id, handoff_id)
}

pub fn get_delivery_report_in_conn(
    conn: &Connection,
    project_id: &str,
    report_id: &str,
) -> AppResult<GameDeliveryReport> {
    load_report(conn, project_id, report_id)
}

pub fn game_content_handoff_overview_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameHandoffOverview> {    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(validation("项目 ID 和对象 ID 不能为空"));
    }
    let limit = limit.unwrap_or(50).clamp(1, 200);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        load_object_meta(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_handoffs WHERE project_id = ?1 AND object_id = ?2",
            params![project_id, object_id],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT id FROM game_handoffs
             WHERE project_id = ?1 AND object_id = ?2
             ORDER BY created_at DESC, id DESC LIMIT ?3 OFFSET ?4",
        )?;
        let ids = stmt
            .query_map(params![project_id, object_id, limit, offset], |r| {
                r.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut handoffs = Vec::with_capacity(ids.len());
        for id in ids {
            handoffs.push(load_handoff(conn, &project_id, &id)?);
        }

        let mut stmt = conn.prepare(
            "SELECT r.id FROM game_delivery_reports r
             WHERE r.project_id = ?1 AND r.object_id = ?2
             ORDER BY r.created_at DESC, r.id DESC LIMIT ?3",
        )?;
        let report_ids = stmt
            .query_map(params![project_id, object_id, MAX_REPORTS], |r| {
                r.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut reports = Vec::with_capacity(report_ids.len());
        for id in report_ids {
            reports.push(load_report(conn, &project_id, &id)?);
        }

        let mut stmt = conn.prepare(
            "SELECT v.id FROM game_delivery_verifications v
             JOIN game_delivery_reports r
               ON r.id = v.report_id AND r.project_id = v.project_id
             WHERE v.project_id = ?1 AND r.object_id = ?2
             ORDER BY v.created_at DESC, v.id DESC LIMIT ?3",
        )?;
        let verification_ids = stmt
            .query_map(params![project_id, object_id, MAX_REPORTS], |r| {
                r.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut verifications = Vec::with_capacity(verification_ids.len());
        for id in verification_ids {
            verifications.push(load_verification(conn, &project_id, &id)?);
        }

        Ok(GameHandoffOverview {
            handoffs,
            reports,
            verifications,
            total,
            offset,
            limit,
        })
    })
}

pub fn game_content_handoff_create_impl(
    db: &Db,
    input: GameHandoffCreateInput,
) -> AppResult<GameHandoff> {
    let project_id = input.project_id.trim().to_string();
    let object_id = input.object_id.trim().to_string();
    let task_item_id = input.task_item_id.trim().to_string();
    let summary = clean_required(&input.summary, "交接摘要", MAX_SUMMARY)?;
    let request_id = clean_required(&input.request_id, "requestId", 128)?;
    if project_id.is_empty() || object_id.is_empty() || task_item_id.is_empty() {
        return Err(validation("项目、对象与交接任务不能为空"));
    }
    if input.object_revision < 1 {
        return Err(validation("对象 revision 非法"));
    }
    let goals = clean_list(&input.goals, "目标", MAX_LIST_ITEMS)?;
    let non_goals = clean_list(&input.non_goals, "非目标", MAX_LIST_ITEMS)?;
    let allowed_scope = clean_list(&input.allowed_scope, "允许修改范围", MAX_LIST_ITEMS)?;
    let acceptance_criteria =
        clean_list(&input.acceptance_criteria, "验收标准", MAX_LIST_ITEMS)?;
    let forbidden_actions = clean_list(&input.forbidden_actions, "禁止操作", MAX_LIST_ITEMS)?;
    if acceptance_criteria.is_empty() {
        return Err(validation("交接必须至少包含 1 条验收标准"));
    }
    let target_agent_id = clean_optional(input.target_agent_id.as_deref(), "目标 Agent", 120)?;
    let created_by = clean_optional(input.created_by.as_deref(), "创建人", 120)?;
    let created_by = if created_by.is_empty() {
        "local".to_string()
    } else {
        created_by
    };
    let context_budget = input.context_budget.unwrap_or(8000);
    if !(1000..=30000).contains(&context_budget) {
        return Err(validation("上下文预算必须在 1000–30000 之间"));
    }
    let design_version_id = input
        .design_version_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let request_hash = {
        // 并发令牌不参与幂等指纹：重试时客户端可能已刷新 revision，同一 requestId 仍应重放原结果。
        let mut hash_input = input.clone();
        hash_input.object_revision = 0;
        request_hash("game.handoff.create", &hash_input)?
    };

    let handoff = db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let object = load_object_meta(conn, &project_id, &object_id)?;
        require_writable_object(&object)?;
        if object.revision != input.object_revision {
            return Err(AppError::Conflict(format!(
                "对象已更新（当前 revision={}，提交 {}），请刷新后重新装配交接",
                object.revision, input.object_revision
            )));
        }
        let task = load_task_meta(conn, &project_id, &task_item_id)?;
        if task.status == "archived" {
            return Err(validation("交接任务已归档，请选择未归档事项"));
        }
        let design = match design_version_id.as_deref() {
            Some(id) => {
                let design = load_design_meta(conn, &project_id, &object_id, id)?;
                if design.status != "approved" {
                    return Err(validation("交接只能绑定已批准设计版本"));
                }
                Some(design)
            }
            None => None,
        };
        let refs = load_authorized_refs(conn, &project_id, &object_id, &input.authorized_ref_ids)?;

        let existing: Option<(String, String)> = conn
            .query_row(
                "SELECT id, request_hash FROM game_handoffs
                 WHERE project_id = ?1 AND request_id = ?2",
                params![project_id, request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, hash)) = existing {
            if hash != request_hash {
                return Err(AppError::Conflict(
                    "同一 requestId 已用于不同的交接内容".into(),
                ));
            }
            return load_handoff(conn, &project_id, &id);
        }

        let context = build_context_snapshot(
            conn,
            &project_id,
            &object,
            &object_id,
            &task,
            &task_item_id,
            design.as_ref(),
            design_version_id.as_deref(),
            &refs,
            context_budget,
        )?;
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_handoffs
               (id, project_id, object_id, object_revision, design_version_id, task_item_id,
                target_agent_id, status, summary, goals_json, non_goals_json, allowed_scope_json,
                authorized_ref_ids_json, acceptance_criteria_json, forbidden_actions_json,
                context_budget, context_snapshot_json, request_id, request_hash, created_by,
                revision, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,'ready',?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,1,?20,?20)",
            params![
                id,
                project_id,
                object_id,
                object.revision,
                design_version_id,
                task_item_id,
                target_agent_id,
                summary,
                serde_json::to_string(&goals)?,
                serde_json::to_string(&non_goals)?,
                serde_json::to_string(&allowed_scope)?,
                serde_json::to_string(&input.authorized_ref_ids)?,
                serde_json::to_string(&acceptance_criteria)?,
                serde_json::to_string(&forbidden_actions)?,
                context_budget,
                serde_json::to_string(&context)?,
                request_id,
                request_hash,
                created_by,
                now,
            ],
        )?;
        load_handoff(conn, &project_id, &id)
    })?;
    Ok(handoff)
}

pub fn game_content_handoff_cancel_impl(
    db: &Db,
    input: GameHandoffCancelInput,
) -> AppResult<GameHandoff> {
    let project_id = input.project_id.trim().to_string();
    let handoff_id = input.handoff_id.trim().to_string();
    let reason = clean_required(&input.reason, "取消原因", MAX_TEXT)?;
    if project_id.is_empty() || handoff_id.is_empty() {
        return Err(validation("项目 ID 和交接 ID 不能为空"));
    }
    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let handoff = load_handoff(conn, &project_id, &handoff_id)?;
        if handoff.status == "verified" {
            return Err(validation("已核验的交接不能取消"));
        }
        if handoff.status == "cancelled" {
            return Err(validation("交接已取消"));
        }
        if handoff.revision != input.expected_revision {
            return Err(AppError::Conflict(format!(
                "交接版本已变化（当前 revision={}，提交 {}）",
                handoff.revision, input.expected_revision
            )));
        }
        let now = now_iso();
        let next_revision = handoff.revision + 1;
        conn.execute(
            "UPDATE game_handoffs
             SET status = 'cancelled', cancelled_at = ?1, cancel_reason = ?2,
                 revision = ?3, updated_at = ?1
             WHERE id = ?4 AND project_id = ?5 AND revision = ?6",
            params![now, reason, next_revision, handoff_id, project_id, handoff.revision],
        )?;
        load_handoff(conn, &project_id, &handoff_id)
    })
}

pub fn game_content_delivery_create_impl(
    db: &Db,
    input: GameDeliveryCreateInput,
) -> AppResult<GameDeliveryReport> {
    db.with_transaction(|conn| create_delivery_in_conn(conn, input))
}

pub fn create_delivery_in_conn(
    conn: &Connection,
    input: GameDeliveryCreateInput,
) -> AppResult<GameDeliveryReport> {
    let input = normalize_delivery_input(input)?;
    let report_hash = {
        let mut hash_input = input.clone();
        hash_input.expected_handoff_revision = 0;
        request_hash("game.delivery.create", &hash_input)?
    };
    let report_hash = report_hash.as_str();
    ensure_game_project(conn, &input.project_id, true)?;
    let handoff = load_handoff(conn, &input.project_id, &input.handoff_id)?;
    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT id, request_hash FROM game_delivery_reports
             WHERE project_id = ?1 AND request_id = ?2",
            params![input.project_id, input.request_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((id, hash)) = existing {
        if hash.as_str() != report_hash {
            return Err(AppError::Conflict(
                "同一 requestId 已用于不同的回执内容".into(),
            ));
        }
        return load_report(conn, &input.project_id, &id);
    }
    if !matches!(handoff.status.as_str(), "ready" | "rejected") {
        return Err(AppError::Conflict(match handoff.status.as_str() {
            "delivered" => "该交接已有待核验回执；请先完成核验或等待核验结果".into(),
            "verified" => "该交接已核验通过，不能追加回执".into(),
            "cancelled" => "该交接已取消".into(),
            _ => "交接状态不允许提交回执".into(),
        }));
    }
    if handoff.revision != input.expected_handoff_revision {
        return Err(AppError::Conflict(format!(
            "交接版本已变化（当前 revision={}，提交 {}）",
            handoff.revision, input.expected_handoff_revision
        )));
    }
    if handoff.object_archived {
        return Err(validation("对象已归档，不能提交回执"));
    }
    if handoff.object_current_revision != handoff.object_revision || handoff.object_revision_stale {
        return Err(AppError::Conflict(
            "对象在交接装配后已变化；旧交接不得继续回执，请重新装配".into(),
        ));
    }
    if let Some(design_id) = handoff.design_version_id.as_deref() {
        let design = load_design_meta(conn, &input.project_id, &handoff.object_id, design_id)?;
        if design.status != "approved" {
            return Err(AppError::Conflict("交接绑定的设计版本不再批准".into()));
        }
    }
    let now = now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO game_delivery_reports
           (id, project_id, handoff_id, object_id, base_object_revision, design_version_id,
            result, summary, completed_items_json, changed_files_json, commit_refs_json,
            test_commands_json, test_results_json, evidence_json, unverified_scope,
            deviations, risks, rollback_plan, submitted_by, source, request_id, request_hash,
            created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,'reported',?20,?21,?22)",
        params![
            id,
            input.project_id,
            handoff.id,
            handoff.object_id,
            handoff.object_revision,
            handoff.design_version_id,
            input.result,
            input.summary,
            serde_json::to_string(&input.completed_items)?,
            serde_json::to_string(&input.changed_files)?,
            serde_json::to_string(&input.commit_refs)?,
            serde_json::to_string(&input.test_commands)?,
            serde_json::to_string(&input.test_results)?,
            serde_json::to_string(&input.evidence)?,
            input.unverified_scope,
            input.deviations,
            input.risks,
            input.rollback_plan,
            input.submitted_by,
            input.request_id,
            report_hash,
            now,
        ],
    )?;
    let next_revision = handoff.revision + 1;
    conn.execute(
        "UPDATE game_handoffs
         SET status = 'delivered', revision = ?1, updated_at = ?2
         WHERE id = ?3 AND project_id = ?4 AND revision = ?5",
        params![next_revision, now, handoff.id, handoff.project_id, handoff.revision],
    )?;
    load_report(conn, &handoff.project_id, &id)
}

fn normalize_delivery_input(mut input: GameDeliveryCreateInput) -> AppResult<GameDeliveryCreateInput> {
    input.project_id = input.project_id.trim().to_string();
    input.handoff_id = input.handoff_id.trim().to_string();
    input.request_id = clean_required(&input.request_id, "requestId", 128)?;
    input.summary = clean_required(&input.summary, "回执摘要", MAX_SUMMARY)?;
    input.submitted_by = clean_required(&input.submitted_by, "提交人", 120)?;
    input.result = input.result.trim().to_string();
    if !matches!(
        input.result.as_str(),
        "completed" | "partial" | "blocked" | "failed"
    ) {
        return Err(validation("回执结果必须是 completed/partial/blocked/failed"));
    }
    input.completed_items = clean_list(&input.completed_items, "完成项", MAX_LIST_ITEMS)?;
    input.changed_files = clean_list(&input.changed_files, "变更文件", MAX_LIST_ITEMS)?;
    input.commit_refs = clean_list(&input.commit_refs, "提交引用", MAX_LIST_ITEMS)?;
    input.test_commands = clean_list(&input.test_commands, "测试命令", MAX_LIST_ITEMS)?;
    input.test_results = clean_list(&input.test_results, "测试结果", MAX_LIST_ITEMS)?;
    input.evidence = clean_list(&input.evidence, "证据引用", MAX_LIST_ITEMS)?;
    input.unverified_scope =
        clean_optional(Some(&input.unverified_scope), "未验证范围", MAX_TEXT)?;
    input.deviations = clean_optional(Some(&input.deviations), "偏差", MAX_TEXT)?;
    input.risks = clean_optional(Some(&input.risks), "剩余风险", MAX_TEXT)?;
    input.rollback_plan =
        clean_optional(Some(&input.rollback_plan), "回滚说明", MAX_TEXT)?;
    if input.test_commands.len() != input.test_results.len() && !input.test_results.is_empty() {
        return Err(validation(
            "测试命令与测试结果条数不一致；请按命令逐条记录结果",
        ));
    }
    if input.result == "completed" && input.unverified_scope.is_empty() {
        // 未验证范围必须明确写「无」或具体范围，不能用空字符串伪装全部已验证。
        return Err(validation(
            "completed 回执必须填写未验证范围（没有则填“无”）",
        ));
    }
    Ok(input)
}

pub fn game_content_delivery_verify_impl(
    db: &Db,
    input: GameDeliveryVerifyInput,
) -> AppResult<GameDeliveryVerification> {
    let project_id = input.project_id.trim().to_string();
    let report_id = input.report_id.trim().to_string();
    let request_id = clean_required(&input.request_id, "requestId", 128)?;
    let note = clean_required(&input.note, "核验说明", MAX_TEXT)?;
    let verified_by = clean_required(&input.verified_by, "核验人", 120)?;
    let outcome = input.outcome.trim().to_string();
    if !matches!(outcome.as_str(), "verified" | "rejected") {
        return Err(validation("核验结论必须是 verified/rejected"));
    }
    let mut normalized = input.clone();
    normalized.project_id = project_id.clone();
    normalized.report_id = report_id.clone();
    normalized.request_id = request_id.clone();
    normalized.note = note.clone();
    normalized.verified_by = verified_by.clone();
    normalized.outcome = outcome.clone();
    normalized.expected_handoff_revision = 0;
    let verify_hash = request_hash("game.delivery.verify", &normalized)?;

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let existing: Option<(String, String)> = conn
            .query_row(
                "SELECT id, request_hash FROM game_delivery_verifications
                 WHERE project_id = ?1 AND request_id = ?2",
                params![project_id, request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, hash)) = existing {
            if hash != verify_hash {
                return Err(AppError::Conflict(
                    "同一 requestId 已用于不同的核验内容".into(),
                ));
            }
            return load_verification(conn, &project_id, &id);
        }

        let report = load_report(conn, &project_id, &report_id)?;
        if report.verification_id.is_some() {
            return Err(AppError::Conflict("该回执已完成核验，不能重复核验".into()));
        }
        let handoff = load_handoff(conn, &project_id, &report.handoff_id)?;
        if handoff.status != "delivered" {
            return Err(AppError::Conflict(format!(
                "交接状态为 {}，当前没有待核验回执",
                handoff.status
            )));
        }
        if handoff.revision != input.expected_handoff_revision {
            return Err(AppError::Conflict(format!(
                "交接版本已变化（当前 revision={}，提交 {}）",
                handoff.revision, input.expected_handoff_revision
            )));
        }
        if handoff.object_current_revision != handoff.object_revision
            || handoff.object_revision_stale
        {
            return Err(AppError::Conflict(
                "对象在回执提交后已变化；请重新装配交接后再核验".into(),
            ));
        }
        if report.submitted_by.eq_ignore_ascii_case(&verified_by) {
            return Err(validation("独立核验人不能与回执提交人相同"));
        }
        let now = now_iso();
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO game_delivery_verifications
               (id, project_id, report_id, handoff_id, outcome, note, verified_by,
                request_id, request_hash, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                id,
                project_id,
                report_id,
                handoff.id,
                outcome,
                note,
                verified_by,
                request_id,
                verify_hash,
                now,
            ],
        )?;
        let next_revision = handoff.revision + 1;
        conn.execute(
            "UPDATE game_handoffs
             SET status = ?1, revision = ?2, updated_at = ?3
             WHERE id = ?4 AND project_id = ?5 AND revision = ?6",
            params![
                outcome,
                next_revision,
                now,
                handoff.id,
                handoff.project_id,
                handoff.revision
            ],
        )?;
        load_verification(conn, &project_id, &id)
    })
}

#[tauri::command]
pub fn game_content_handoff_overview(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    project_id: String,
    object_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameHandoffOverview> {
    game_content_handoff_overview_impl(&db, &project_id, &object_id, limit, offset)
}

#[tauri::command]
pub fn game_content_handoff_create(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    input: GameHandoffCreateInput,
) -> AppResult<GameHandoff> {
    game_content_handoff_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_handoff_cancel(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    input: GameHandoffCancelInput,
) -> AppResult<GameHandoff> {
    game_content_handoff_cancel_impl(&db, input)
}

#[tauri::command]
pub fn game_content_delivery_create(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    input: GameDeliveryCreateInput,
) -> AppResult<GameDeliveryReport> {
    game_content_delivery_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_delivery_verify(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    input: GameDeliveryVerifyInput,
) -> AppResult<GameDeliveryVerification> {
    game_content_delivery_verify_impl(&db, input)
}

fn context_edges(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    limit: i64,
) -> AppResult<(Vec<Value>, i64)> {
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM game_content_edges
         WHERE project_id = ?1 AND (source_object_id = ?2 OR target_object_id = ?2)",
        params![project_id, object_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT e.relation_type,
                CASE WHEN e.source_object_id = ?2 THEN 'outgoing' ELSE 'incoming' END,
                CASE WHEN e.source_object_id = ?2 THEN e.target_object_id ELSE e.source_object_id END,
                o.name, o.object_type, o.lifecycle_status
         FROM game_content_edges e
         JOIN game_content_objects o
           ON o.id = CASE WHEN e.source_object_id = ?2 THEN e.target_object_id ELSE e.source_object_id END
          AND o.project_id = e.project_id
         WHERE e.project_id = ?1 AND (e.source_object_id = ?2 OR e.target_object_id = ?2)
         ORDER BY e.relation_type, o.name LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![project_id, object_id, limit], |r| {
        Ok(json!({
            "relationType": r.get::<_, String>(0)?,
            "direction": r.get::<_, String>(1)?,
            "objectId": r.get::<_, String>(2)?,
            "name": r.get::<_, String>(3)?,
            "objectType": r.get::<_, String>(4)?,
            "lifecycleStatus": r.get::<_, String>(5)?,
        }))
    })?;
    Ok((rows.collect::<Result<Vec<_>, _>>()?, total))
}

fn build_context_snapshot(
    conn: &Connection,
    project_id: &str,
    object: &ObjectMeta,
    object_id: &str,
    task: &TaskMeta,
    task_item_id: &str,
    design: Option<&DesignMeta>,
    design_version_id: Option<&str>,
    refs: &[GameHandoffAuthorizedRef],
    budget: i64,
) -> AppResult<Value> {
    let parent = object
        .parent_object_id
        .as_deref()
        .map(|parent_id| {
            conn.query_row(
                "SELECT id, name, object_type FROM game_content_objects
                 WHERE id = ?1 AND project_id = ?2",
                params![parent_id, project_id],
                |r| {
                    Ok(json!({
                        "objectId": r.get::<_, String>(0)?,
                        "name": r.get::<_, String>(1)?,
                        "objectType": r.get::<_, String>(2)?,
                    }))
                },
            )
            .optional()
        })
        .transpose()?
        .flatten();
    let facts = conn
        .query_row(
            "SELECT engine, engine_version, detection_method
             FROM game_project_facts WHERE project_id = ?1",
            [project_id],
            |r| {
                Ok(json!({
                    "engine": r.get::<_, String>(0)?,
                    "engineVersion": r.get::<_, String>(1)?,
                    "detectionMethod": r.get::<_, String>(2)?,
                }))
            },
        )
        .optional()?
        .unwrap_or_else(|| json!({"engine":"unknown","engineVersion":"","detectionMethod":"unknown"}));

    // 预算只裁剪一跳关系；对象/任务/设计版本等必需字段不静默截断。
    let relation_limit = ((budget / 500).clamp(4, 40)) as i64;
    let (edges, edge_total) = context_edges(conn, project_id, object_id, relation_limit)?;
    let test_case_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM game_test_cases WHERE project_id = ?1 AND object_id = ?2 AND status = 'active'",
        params![project_id, object_id],
        |r| r.get(0),
    )?;
    let impl_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM game_content_asset_links
         WHERE project_id = ?1 AND object_id = ?2 AND role LIKE 'impl:%'",
        params![project_id, object_id],
        |r| r.get(0),
    )?;

    Ok(json!({
        "generatedAt": now_iso(),
        "generator": "task-dock/game-handoff/v1",
        "trust": {
            "handoff": "user-assembled",
            "agentReport": "reported",
            "verification": "independent-human"
        },
        "project": {"projectId": project_id, "facts": facts},
        "object": {
            "objectId": object_id,
            "objectType": object.object_type,
            "name": object.name,
            "revision": object.revision,
            "lifecycleStatus": object.lifecycle,
            "summary": object.summary,
            "parent": parent,
        },
        "task": {
            "itemId": task_item_id,
            "title": task.title,
            "status": task.status,
            "stage": task.stage,
        },
        "designVersion": design.map(|d| json!({
            "designVersionId": design_version_id,
            "versionNo": d.version_no,
            "status": d.status,
            "summary": d.summary,
            "contentHash": d.content_hash,
        })),
        "authorizedRefs": refs,
        "relations": edges,
        "counts": {
            "relations": edge_total,
            "returnedRelations": edges.len(),
            "activeTestCases": test_case_count,
            "implementationRefs": impl_count,
        },
        "truncated": {
            "relations": edge_total > relation_limit as i64,
            "notes": if edge_total > relation_limit as i64 {
                vec!["一跳关系按上下文预算截断；如需更多关系请重新装配或分页读取".to_string()]
            } else {
                Vec::<String>::new()
            },
        },
        "constraints": {
            "noShell": true,
            "noEngineExecution": true,
            "noFileOpen": true,
            "pathsOnlyThroughAuthorizedRefs": true,
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::{
        read_bundle, write_bundle, BackupKind, BackupSources, BACKUP_TABLES,
    };
    use crate::commands::data::{import_parsed_with, validate_bundle, ImportOptions};
    use crate::commands::game_content::{
        game_content_design_version_approve_impl, game_content_design_version_create_impl,
        game_content_save_impl, game_content_set_lifecycle_impl, GameContentDesignVersionInput,
        GameContentSaveInput,
    };
    use crate::commands::project_workspace::{
        workspace_item_save_impl, workspace_project_save_impl, WorkspaceProject,
    };

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn make_project(db: &Db, name: &str) -> WorkspaceProject {
        workspace_project_save_impl(
            db,
            None,
            name.to_string(),
            "game".to_string(),
            None,
            None,
            None,
        )
        .expect("创建游戏项目")
    }

    fn make_object(db: &Db, project_id: &str) -> crate::commands::game_content::GameContentObject {
        game_content_save_impl(
            db,
            GameContentSaveInput {
                project_id: project_id.to_string(),
                object_type: "mechanic".to_string(),
                name: "闪避机制".to_string(),
                summary: Some("测试交接对象".to_string()),
                ..Default::default()
            },
        )
        .expect("创建对象")
    }

    fn make_item(db: &Db, project_id: &str) -> crate::commands::project_workspace::WorkspaceItem {
        workspace_item_save_impl(
            db,
            None,
            project_id.to_string(),
            None,
            "接入闪避能力".to_string(),
            None,
            None,
            None,
            None,
        )
        .expect("创建事项")
    }

    fn make_design(
        db: &Db,
        project_id: &str,
        object_id: &str,
    ) -> crate::commands::game_content::GameContentDesignVersion {
        let draft = game_content_design_version_create_impl(
            db,
            GameContentDesignVersionInput {
                project_id: project_id.to_string(),
                object_id: object_id.to_string(),
                summary: Some("W6 交接设计".to_string()),
                author: Some("tests".to_string()),
            },
        )
        .expect("创建设计版本");
        game_content_design_version_approve_impl(db, &draft.id).expect("批准设计版本")
    }

    fn handoff_input(
        project_id: &str,
        object_revision: i64,
        task_id: &str,
        design_id: &str,
        request_id: &str,
    ) -> GameHandoffCreateInput {
        GameHandoffCreateInput {
            project_id: project_id.to_string(),
            object_id: String::new(),
            object_revision,
            task_item_id: task_id.to_string(),
            design_version_id: Some(design_id.to_string()),
            target_agent_id: Some("agent:game-dev".to_string()),
            summary: "把闪避参数接入运行时".to_string(),
            goals: vec!["接入无敌帧".to_string()],
            non_goals: vec!["不改动画资源".to_string()],
            allowed_scope: vec!["src/combat/dodge.rs".to_string()],
            authorized_ref_ids: Vec::new(),
            acceptance_criteria: vec!["无敌帧窗口与设计一致".to_string()],
            forbidden_actions: vec!["不得执行引擎或打开任意文件".to_string()],
            context_budget: Some(4000),
            request_id: request_id.to_string(),
            created_by: Some("local".to_string()),
        }
    }

    fn create_handoff(
        db: &Db,
        project_id: &str,
        object_id: &str,
        task_id: &str,
        design_id: &str,
        request_id: &str,
    ) -> GameHandoff {
        let object_revision: i64 = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT revision FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
                    params![object_id, project_id],
                    |r| r.get(0),
                )?)
            })
            .expect("读取对象 revision");
        let mut input = handoff_input(
            project_id,
            object_revision,
            task_id,
            design_id,
            request_id,
        );
        input.object_id = object_id.to_string();
        game_content_handoff_create_impl(db, input).expect("创建交接")
    }

    fn delivery_input(
        project_id: &str,
        handoff: &GameHandoff,
        request_id: &str,
    ) -> GameDeliveryCreateInput {
        GameDeliveryCreateInput {
            project_id: project_id.to_string(),
            handoff_id: handoff.id.clone(),
            expected_handoff_revision: handoff.revision,
            result: "completed".to_string(),
            summary: "已完成闪避运行时接入".to_string(),
            completed_items: vec!["无敌帧窗口".to_string()],
            changed_files: vec!["src/combat/dodge.rs".to_string()],
            commit_refs: vec!["abc1234".to_string()],
            test_commands: vec!["cargo test dodge".to_string()],
            test_results: vec!["12 passed".to_string()],
            evidence: vec!["tmp/acceptance/w6.log".to_string()],
            unverified_scope: "无".to_string(),
            deviations: String::new(),
            risks: String::new(),
            rollback_plan: "回滚提交 abc1234".to_string(),
            submitted_by: "agent:game-dev".to_string(),
            request_id: request_id.to_string(),
        }
    }

    #[test]
    fn migration_v115_and_backup_rules_are_registered() {
        let db = memdb();
        let version: i64 = db
            .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
            .unwrap();
        assert!(version >= 115, "迁移链应至少到 v115，当前 {version}");
        for table in [
            "game_handoffs",
            "game_delivery_reports",
            "game_delivery_verifications",
        ] {
            let exists: bool = db
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                        [table],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert!(exists, "缺少表 {table}");
            assert!(
                BACKUP_TABLES.iter().any(|rule| rule.table == table),
                "备份表未登记 {table}"
            );
        }
    }

    #[test]
    fn handoff_snapshot_is_immutable_idempotent_and_revision_guarded() {
        let db = memdb();
        let project = make_project(&db, "W6 交接项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let mut input = handoff_input(
            &project.id,
            object.revision,
            &item.id,
            &design.id,
            "handoff-1",
        );
        input.object_id = object.id.clone();
        let handoff = game_content_handoff_create_impl(&db, input.clone()).unwrap();
        assert_eq!(handoff.status, "ready");
        assert_eq!(handoff.object_revision, object.revision);
        assert_eq!(handoff.design_version_no, Some(1));
        assert_eq!(handoff.context_budget, 4000);
        assert_eq!(
            handoff.context_snapshot["designVersion"]["versionNo"],
            json!(1)
        );
        assert_eq!(
            handoff.context_snapshot["constraints"]["noEngineExecution"],
            json!(true)
        );
        let again = game_content_handoff_create_impl(&db, input.clone()).unwrap();
        assert_eq!(again.id, handoff.id, "同 requestId 应返回同一交接");
        input.summary = "不同摘要".to_string();
        let conflict = game_content_handoff_create_impl(&db, input.clone()).unwrap_err();
        assert!(matches!(conflict, AppError::Conflict(_)));

        let mut stale = input.clone();
        stale.request_id = "handoff-stale".to_string();
        stale.object_revision = object.revision + 1;
        let conflict = game_content_handoff_create_impl(&db, stale).unwrap_err();
        assert!(matches!(conflict, AppError::Conflict(_)));

        let overview =
            game_content_handoff_overview_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(overview.total, 1);
        assert_eq!(overview.handoffs[0].id, handoff.id);
        assert!(overview.reports.is_empty());
    }

    #[test]
    fn delivery_is_reported_then_independently_verified_and_final() {
        let db = memdb();
        let project = make_project(&db, "W6 核验项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-v",
        );
        let report =
            game_content_delivery_create_impl(&db, delivery_input(&project.id, &handoff, "rep-1"))
                .unwrap();
        assert_eq!(report.source, "reported");
        assert_eq!(report.base_object_revision, object.revision);
        let handoff = db
            .with_read(|conn| load_handoff(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "delivered");
        assert_eq!(handoff.revision, 2);

        let duplicate =
            game_content_delivery_create_impl(&db, delivery_input(&project.id, &handoff, "rep-1"))
                .unwrap();
        assert_eq!(duplicate.id, report.id, "回执重放应幂等");
        let second = game_content_delivery_create_impl(
            &db,
            delivery_input(&project.id, &handoff, "rep-2"),
        );
        assert!(
            matches!(second, Err(AppError::Conflict(_))),
            "待核验期间不得追加第二条回执"
        );

        let mut verify_input = GameDeliveryVerifyInput {
            project_id: project.id.clone(),
            report_id: report.id.clone(),
            expected_handoff_revision: 2,
            outcome: "verified".to_string(),
            note: "已独立复跑并核对证据".to_string(),
            verified_by: "agent:game-dev".to_string(),
            request_id: "verify-same".to_string(),
        };
        let same = game_content_delivery_verify_impl(&db, verify_input.clone()).unwrap_err();
        assert!(matches!(same, AppError::Validation(_)));
        verify_input.verified_by = "本地验收人".to_string();
        verify_input.request_id = "verify-1".to_string();
        let verification = game_content_delivery_verify_impl(&db, verify_input.clone()).unwrap();
        assert_eq!(verification.outcome, "verified");
        let handoff = db
            .with_read(|conn| get_handoff_context_in_conn(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "verified");
        assert_eq!(handoff.revision, 3);
        assert_eq!(
            handoff.latest_verification_outcome.as_deref(),
            Some("verified")
        );

        let replay = game_content_delivery_verify_impl(&db, verify_input).unwrap();
        assert_eq!(replay.id, verification.id, "核验重放应幂等");
        let mut second_verify = GameDeliveryVerifyInput {
            project_id: project.id.clone(),
            report_id: report.id.clone(),
            expected_handoff_revision: 3,
            outcome: "verified".to_string(),
            note: "重复核验".to_string(),
            verified_by: "本地验收人".to_string(),
            request_id: "verify-2".to_string(),
        };
        assert!(matches!(
            game_content_delivery_verify_impl(&db, second_verify.clone()),
            Err(AppError::Conflict(_))
        ));
        second_verify.request_id = "verify-3".to_string();
        second_verify.note = "对象变化后再核验".to_string();
        assert!(matches!(
            game_content_delivery_verify_impl(&db, second_verify),
            Err(AppError::Conflict(_))
        ));
    }

    #[test]
    fn rejected_delivery_allows_rework_but_stale_or_archived_handoff_does_not() {
        let db = memdb();
        let project = make_project(&db, "W6 返工项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-rework",
        );
        let mut partial = delivery_input(&project.id, &handoff, "rep-reject");
        partial.result = "partial".to_string();
        partial.unverified_scope = "iOS 触屏与主机手柄未验".to_string();
        let report = game_content_delivery_create_impl(&db, partial).unwrap();
        let verify = GameDeliveryVerifyInput {
            project_id: project.id.clone(),
            report_id: report.id.clone(),
            expected_handoff_revision: 2,
            outcome: "rejected".to_string(),
            note: "未验证范围包含发布必需平台".to_string(),
            verified_by: "本地验收人".to_string(),
            request_id: "verify-reject".to_string(),
        };
        game_content_delivery_verify_impl(&db, verify).unwrap();
        let handoff = db
            .with_read(|conn| get_handoff_context_in_conn(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "rejected");
        assert_eq!(handoff.revision, 3);
        let rework = game_content_delivery_create_impl(
            &db,
            delivery_input(&project.id, &handoff, "rep-rework"),
        )
        .unwrap();
        assert_eq!(rework.result, "completed");

        // 对象 revision 前进后，旧交接进入 stale，不能再回执。
        let stale_handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-stale",
        );
        game_content_save_impl(
            &db,
            GameContentSaveInput {
                project_id: project.id.clone(),
                id: Some(object.id.clone()),
                object_type: "mechanic".to_string(),
                name: "闪避机制".to_string(),
                summary: Some("对象已改动".to_string()),
                expected_revision: Some(object.revision),
                ..Default::default()
            },
        )
        .unwrap();
        let stale_input = delivery_input(&project.id, &stale_handoff, "rep-stale");
        let stale = game_content_delivery_create_impl(&db, stale_input).unwrap_err();
        assert!(matches!(stale, AppError::Conflict(_)));

        // 归档对象后，即使新建交接也会被拒绝。
        let object = make_object(&db, &project.id);
        game_content_set_lifecycle_impl(&db, &object.id, true, object.revision).unwrap();
        let mut archived = handoff_input(
            &project.id,
            object.revision + 1,
            &item.id,
            &design.id,
            "handoff-archived",
        );
        archived.object_id = object.id.clone();
        let err = game_content_handoff_create_impl(&db, archived).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn cancel_keeps_history_and_blocks_writes() {
        let db = memdb();
        let project = make_project(&db, "W6 取消项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-cancel",
        );
        let cancelled = game_content_handoff_cancel_impl(
            &db,
            GameHandoffCancelInput {
                project_id: project.id.clone(),
                handoff_id: handoff.id.clone(),
                expected_revision: 1,
                reason: "需求改走另一分支".to_string(),
            },
        )
        .unwrap();
        assert_eq!(cancelled.status, "cancelled");
        assert_eq!(cancelled.revision, 2);
        let mut report = delivery_input(&project.id, &cancelled, "rep-after-cancel");
        report.expected_handoff_revision = 2;
        let err = game_content_delivery_create_impl(&db, report).unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));
    }

    #[test]
    fn full_and_quick_backup_roundtrip_keep_handoff_chain() {
        let db = memdb();
        let project = make_project(&db, "W6 备份项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-backup",
        );
        let report = game_content_delivery_create_impl(
            &db,
            delivery_input(&project.id, &handoff, "rep-backup"),
        )
        .unwrap();
        game_content_delivery_verify_impl(
            &db,
            GameDeliveryVerifyInput {
                project_id: project.id.clone(),
                report_id: report.id.clone(),
                expected_handoff_revision: 2,
                outcome: "verified".to_string(),
                note: "备份前独立核验".to_string(),
                verified_by: "本地验收人".to_string(),
                request_id: "verify-backup".to_string(),
            },
        )
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let dir = std::env::temp_dir().join(format!(
                "taskdock-w6-backup-{:?}-{}",
                kind,
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            let target = dir.join("backup.json");
            write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
            let read = read_bundle(&target, &dir.join("staging")).unwrap();
            let dst = memdb();
            let parsed = validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
            import_parsed_with(
                &dst,
                parsed,
                &ImportOptions {
                    allow_extended: true,
                    commit_marker: None,
                },
            )
            .unwrap();
            let imported =
                game_content_handoff_overview_impl(&dst, &project.id, &object.id, None, None).unwrap();
            assert_eq!(imported.handoffs.len(), 1, "{kind:?} 交接包丢失");
            assert_eq!(imported.reports.len(), 1, "{kind:?} 回执丢失");
            assert_eq!(imported.verifications.len(), 1, "{kind:?} 核验丢失");
            assert_eq!(imported.handoffs[0].status, "verified");
            let violations: i64 = dst
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT COUNT(*) FROM pragma_foreign_key_check",
                        [],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert_eq!(violations, 0, "{kind:?} 恢复后外键存在违例");
            std::fs::remove_dir_all(dir).ok();
        }
    }
}
