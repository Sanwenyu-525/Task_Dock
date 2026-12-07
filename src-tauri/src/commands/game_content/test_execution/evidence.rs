use super::super::links::asset_path_status;
use super::files::{artifact_path, modified_stamp};
use super::{build_fingerprint, load_execution, EXECUTOR_ID};
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};

/// Available means evidence is eligible, not that the full object is accepted.
/// Legacy self-declared automated/imported rows are never upgraded to controlled observations.
pub(crate) fn run_evidence_status_in_conn(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> AppResult<String> {
    let row:Option<(String,Option<String>,Option<String>,bool,Option<String>)>=conn.query_row(
        "SELECT r.source,r.evidence_asset_id,a.path,
           EXISTS(SELECT 1 FROM game_test_run_origins o WHERE o.run_id=r.id AND o.project_id=r.project_id),
           q.request_id
         FROM game_test_runs r
         LEFT JOIN game_assets a ON a.id=r.evidence_asset_id AND a.project_id=r.project_id
         LEFT JOIN game_test_execution_receipts e ON e.run_id=r.id AND e.project_id=r.project_id
         LEFT JOIN game_test_execution_requests q ON q.id=e.execution_id AND q.project_id=r.project_id
         WHERE r.project_id=?1 AND r.id=?2",
        params![project_id,run_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)),
    ).optional()?;
    let Some((source, asset, path, has_origin, request_id)) = row else {
        return Ok("missing".into());
    };
    if source == "manual" || (source == "imported" && has_origin) {
        return Ok(if asset.is_some()
            && path
                .as_deref()
                .is_some_and(|p| asset_path_status(p) == "available")
        {
            "available"
        } else {
            "missing"
        }
        .into());
    }
    if source != "automated" {
        return Ok("untrusted".into());
    }
    let Some(request_id) = request_id else {
        return Ok("untrusted".into());
    };
    let request = load_execution(conn, project_id, &request_id)?;
    let Some(receipt) = request.receipt else {
        return Ok("untrusted".into());
    };
    if request.status != "completed"
        || receipt.executor_id != EXECUTOR_ID
        || receipt.run_id != run_id
    {
        return Ok("untrusted".into());
    }
    if receipt.result != "passed"
        || receipt.actual_sha256.as_deref() != Some(request.expected_sha256.as_str())
    {
        return Ok("missing".into());
    }
    let matches:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM game_test_cases c
       JOIN game_design_versions d ON d.id=c.design_version_id AND d.project_id=c.project_id
       JOIN game_test_runs r ON r.case_id=c.id AND r.project_id=c.project_id
       WHERE c.project_id=?1 AND c.id=?2 AND c.object_id=?3 AND c.status='active'
         AND c.revision=?4 AND c.automation_kind='artifact_sha256' AND c.design_version_id=?5
         AND d.object_id=c.object_id AND d.status='approved'
         AND r.id=?6 AND r.case_revision=?4 AND r.design_version_id=?5 AND r.build_id=?7 AND r.result='passed')",
       params![project_id,request.case_id,request.object_id,request.case_revision,request.design_version_id,run_id,request.build_id],
       |r|r.get(0))?;
    let current_build = match build_fingerprint(conn, project_id, &request.build_id) {
        Ok(hash) => Some(hash),
        Err(AppError::Validation(_) | AppError::NotFound(_)) => None,
        Err(error) => return Err(error),
    };
    if !matches || current_build.as_deref() != Some(request.build_fingerprint.as_str()) {
        return Ok("stale".into());
    }
    let version =
        super::super::design_versions::design_version_by_id(conn, &request.design_version_id)?;
    let (_, _, live_hash) = super::super::acceptance_gate::current_design_binding_in_conn(
        conn,
        project_id,
        &request.object_id,
    )?;
    if version.as_ref().is_none_or(|v| v.content_hash != live_hash) {
        return Ok("stale".into());
    }
    let root: String = conn.query_row(
        "SELECT root_path FROM workspace_projects WHERE id=?1",
        [project_id],
        |r| r.get(0),
    )?;
    let state: (Option<i64>,Option<String>)=conn.query_row(
        "SELECT artifact_size,artifact_modified FROM game_test_execution_receipts WHERE run_id=?1 AND project_id=?2",
        params![run_id,project_id],|r|Ok((r.get(0)?,r.get(1)?)))?;
    let Ok((_, path)) = artifact_path(&root, &receipt.artifact_path) else {
        return Ok("missing".into());
    };
    let Ok(metadata) = std::fs::metadata(path) else {
        return Ok("missing".into());
    };
    if !metadata.is_file()
        || state.0 != Some(metadata.len() as i64)
        || modified_stamp(&metadata).ok() != state.1
    {
        return Ok("stale".into());
    }
    Ok("available".into())
}
