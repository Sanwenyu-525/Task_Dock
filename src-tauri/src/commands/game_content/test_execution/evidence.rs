use super::super::links::asset_path_status;
use super::evidence_cache::{self, FileCheck};
use super::evidence_history::latest_check_in_conn;
use super::evidence_refresh::scoped_file_check;
use super::files::prepare_artifact;
use super::{build_fingerprint, load_execution, EXECUTOR_ID};
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameArtifactCheck {
    pub(crate) id: Option<String>,
    pub(crate) status: String,
    pub(crate) reason: String,
    pub(crate) checked_at: Option<String>,
    pub(crate) source: String,
    pub(crate) original_sha256: String,
    pub(crate) current_sha256: Option<String>,
    pub(crate) artifact_path: String,
    pub(crate) executor_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Binding {
    pub run_id: String,
    pub receipt_id: String,
    pub build_id: String,
    pub root: String,
    pub registered_path: Option<String>,
    pub original_path: String,
    pub original_sha256: String,
    pub result: String,
    pub reason: String,
}

impl Binding {
    pub(super) fn result(&self, file: FileCheck) -> GameArtifactCheck {
        let (status, reason) = match file.failure {
            Some((status, reason)) => (status, reason),
            None if file.sha256.as_deref() == Some(self.original_sha256.as_str()) => {
                ("available", "当前产物 SHA-256 与原回执一致".into())
            }
            None => ("stale", "当前产物 SHA-256 与原回执不一致".into()),
        };
        GameArtifactCheck {
            id: Some(file.id),
            status: status.into(),
            reason,
            checked_at: Some(file.checked_at),
            source: "local_sha256".into(),
            original_sha256: self.original_sha256.clone(),
            current_sha256: file.sha256,
            artifact_path: self.original_path.clone(),
            executor_id: EXECUTOR_ID.into(),
        }
    }

    fn pending(&self, status: &str, reason: &str) -> GameArtifactCheck {
        GameArtifactCheck {
            id: None,
            status: status.into(),
            reason: reason.into(),
            checked_at: None,
            source: "pending".into(),
            original_sha256: self.original_sha256.clone(),
            current_sha256: None,
            artifact_path: self.original_path.clone(),
            executor_id: EXECUTOR_ID.into(),
        }
    }
}

pub(super) fn binding_in_conn(
    conn: &Connection,
    project: &str,
    run: &str,
) -> AppResult<Option<Binding>> {
    Ok(conn
        .query_row(
            "SELECT e.execution_id, r.build_id, p.root_path, b.artifact_path, e.artifact_path,
                COALESCE(e.actual_sha256,q.expected_sha256), e.result, e.reason
         FROM game_test_runs r
         JOIN game_test_execution_receipts e ON e.project_id=r.project_id AND e.run_id=r.id
         JOIN game_test_execution_requests q ON q.project_id=r.project_id AND q.id=e.execution_id
         JOIN workspace_projects p ON p.id=r.project_id
         LEFT JOIN game_builds b ON b.project_id=r.project_id AND b.id=r.build_id
         WHERE r.project_id=?1 AND r.id=?2 AND r.source='automated'
           AND q.status='completed' AND e.executor_id=?3 AND q.build_id=r.build_id
           AND (e.result<>'passed' OR (r.result='passed' AND e.actual_sha256=q.expected_sha256))",
            params![project, run, EXECUTOR_ID],
            |row| {
                Ok(Binding {
                    run_id: run.into(),
                    receipt_id: row.get(0)?,
                    build_id: row.get(1)?,
                    root: row.get(2)?,
                    registered_path: row.get(3)?,
                    original_path: row.get(4)?,
                    original_sha256: row.get(5)?,
                    result: row.get(6)?,
                    reason: row.get(7)?,
                })
            },
        )
        .optional()?)
}

pub(crate) fn artifact_evidence_check_in_conn(
    conn: &Connection,
    project: &str,
    run: &str,
) -> AppResult<Option<GameArtifactCheck>> {
    let Some(binding) = binding_in_conn(conn, project, run)? else {
        return Ok(None);
    };
    if binding.result != "passed" {
        let status = if binding.result == "blocked" {
            "blocked"
        } else {
            "untrusted"
        };
        let mut result = binding.pending(status, &binding.reason);
        result.source = "execution_receipt".into();
        return Ok(Some(result));
    }
    let Some(path) = binding.registered_path.as_deref() else {
        return Ok(Some(
            binding.pending("missing", "登记构建已丢失，无法复核产物"),
        ));
    };
    let mut result = match prepare_artifact(&binding.root, path) {
        Ok(current) => match scoped_file_check(project, run, &current.identity).or_else(|| {
            current
                .reusable
                .then(|| evidence_cache::cached(&current.identity))
                .flatten()
        }) {
            Some(check) => binding.result(check),
            None => binding.pending("blocked", "尚未取得当前文件的校验结果，请重新复核"),
        },
        Err(error) => binding.pending(error.status, &error.error.user_message()),
    };
    if result.id.is_none() {
        if let Some(history) = latest_check_in_conn(conn, project, run)? {
            // A historical time or digest is never presented as a current observation.
            result.checked_at = history.checked_at;
            result.reason = format!("{}。时间为最近一条复核记录", result.reason);
        }
    }
    if result.status == "available" {
        if let Some(reason) = invalid_baseline_in_conn(conn, project, &binding.receipt_id, run)? {
            result.status = "stale".into();
            result.reason = reason.into();
        }
    }
    Ok(Some(result))
}

pub(crate) fn artifact_evidence_reason_in_conn(
    conn: &Connection,
    project: &str,
    run: &str,
) -> AppResult<Option<String>> {
    Ok(artifact_evidence_check_in_conn(conn, project, run)?.map(|check| check.reason))
}

/// Manual and imported attachment semantics are independent of controlled artifact evidence.
pub(crate) fn run_evidence_status_in_conn(
    conn: &Connection,
    project: &str,
    run: &str,
) -> AppResult<String> {
    let row:Option<(String,Option<String>,bool)>=conn.query_row(
        "SELECT r.source,a.path,EXISTS(SELECT 1 FROM game_test_run_origins o WHERE o.run_id=r.id AND o.project_id=r.project_id)
         FROM game_test_runs r LEFT JOIN game_assets a ON a.id=r.evidence_asset_id AND a.project_id=r.project_id
         WHERE r.project_id=?1 AND r.id=?2",
        params![project,run],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).optional()?;
    let Some((source, path, has_origin)) = row else {
        return Ok("missing".into());
    };
    if source == "manual" || (source == "imported" && has_origin) {
        return Ok(if path
            .as_deref()
            .is_some_and(|path| asset_path_status(path) == "available")
        {
            "available"
        } else {
            "missing"
        }
        .into());
    }
    Ok(artifact_evidence_check_in_conn(conn, project, run)?
        .map_or_else(|| "untrusted".into(), |check| check.status))
}

fn invalid_baseline_in_conn(
    conn: &Connection,
    project: &str,
    receipt: &str,
    run: &str,
) -> AppResult<Option<&'static str>> {
    let request_id: String = conn.query_row(
        "SELECT request_id FROM game_test_execution_requests WHERE project_id=?1 AND id=?2",
        params![project, receipt],
        |row| row.get(0),
    )?;
    let request = load_execution(conn, project, &request_id)?;
    let matches: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM game_test_cases c
       JOIN game_design_versions d ON d.id=c.design_version_id AND d.project_id=c.project_id
       JOIN game_test_runs r ON r.case_id=c.id AND r.project_id=c.project_id
       WHERE c.project_id=?1 AND c.id=?2 AND c.object_id=?3 AND c.status='active'
         AND c.revision=?4 AND c.automation_kind='artifact_sha256' AND c.design_version_id=?5
         AND d.object_id=c.object_id AND d.status='approved'
         AND r.id=?6 AND r.case_revision=?4 AND r.design_version_id=?5 AND r.build_id=?7 AND r.result='passed')",
       params![project,request.case_id,request.object_id,request.case_revision,request.design_version_id,run,request.build_id],
       |row| row.get(0))?;
    if !matches {
        return Ok(Some("用例修订、执行授权或已批准设计已变化，请重新执行测试"));
    }
    match build_fingerprint(conn, project, &request.build_id) {
        Ok(hash) if hash == request.build_fingerprint => (),
        Ok(_) | Err(AppError::Validation(_) | AppError::NotFound(_)) => {
            return Ok(Some("候选构建登记已变化，请按当前构建重新执行测试"));
        }
        Err(error) => return Err(error),
    }
    let version =
        super::super::design_versions::design_version_by_id(conn, &request.design_version_id)?;
    let (_, _, live_hash) = super::super::acceptance_gate::current_design_binding_in_conn(
        conn,
        project,
        &request.object_id,
    )?;
    Ok(version
        .as_ref()
        .is_none_or(|v| v.content_hash != live_hash)
        .then_some("对象设计已变化，请批准新版设计后重新执行测试"))
}
