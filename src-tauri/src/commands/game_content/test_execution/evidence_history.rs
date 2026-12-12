//! Append-only integrity observations. Restored events are audit history, never live authority.

use super::evidence::GameArtifactCheck;
use super::EXECUTOR_ID;
use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const EVENT_KIND: &str = "game_artifact_integrity_checked";

// Deliberately omit filesystem paths and identity tokens from portable audit events.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckEvent {
    run_id: String,
    execution_id: String,
    check: StoredCheck,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredCheck {
    id: String,
    status: String,
    reason: String,
    checked_at: String,
    source: String,
    original_sha256: String,
    current_sha256: Option<String>,
    executor_id: String,
}

fn receipt_binding(
    conn: &Connection,
    project: &str,
    run: &str,
) -> AppResult<Option<(String, String)>> {
    Ok(conn
        .query_row(
            "SELECT q.id,e.actual_sha256
             FROM game_test_execution_receipts e
             JOIN game_test_execution_requests q ON q.id=e.execution_id AND q.project_id=e.project_id
             JOIN game_test_runs r ON r.id=e.run_id AND r.project_id=e.project_id
             WHERE e.project_id=?1 AND e.run_id=?2 AND e.executor_id=?3
               AND q.status='completed' AND r.source='automated'
               AND e.result='passed' AND r.result='passed' AND e.actual_sha256=q.expected_sha256
               AND r.case_id=q.case_id AND r.case_revision=q.case_revision
               AND r.design_version_id=q.design_version_id AND r.build_id=q.build_id",
            params![project, run, EXECUTOR_ID],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?)
}

/// Only actual observations have an ID and time. Cached replays retain their first audit fact.
pub(crate) fn record_check_in_conn(
    conn: &Connection,
    project: &str,
    run: &str,
    check: &GameArtifactCheck,
) -> AppResult<()> {
    let (Some(id), Some(checked_at)) = (&check.id, &check.checked_at) else {
        return Ok(());
    };
    ensure_game_project(conn, project, true)?;
    let (execution_id, original_sha256) = receipt_binding(conn, project, run)?
        .ok_or_else(|| AppError::NotFound("测试运行未绑定同项目受控执行回执".into()))?;
    if check.executor_id != EXECUTOR_ID || check.original_sha256 != original_sha256 {
        return Err(AppError::Conflict("完整性检查与原始执行回执不一致".into()));
    }
    let payload = CheckEvent {
        run_id: run.to_owned(),
        execution_id,
        check: StoredCheck {
            id: id.clone(),
            status: check.status.clone(),
            reason: check.reason.clone(),
            checked_at: checked_at.clone(),
            source: check.source.clone(),
            original_sha256: check.original_sha256.clone(),
            current_sha256: check.current_sha256.clone(),
            executor_id: check.executor_id.clone(),
        },
    };
    // One filesystem observation can support multiple runs; each binding has its own event.
    let key = serde_json::to_vec(&(project, run, id))?;
    let event_id = format!("game-artifact-check:{:x}", Sha256::digest(key));
    conn.execute(
        "INSERT INTO project_events (id,project_id,kind,actor,summary,payload_json,created_at)
         VALUES (?1,?2,?3,'system','构建产物完整性复核',?4,?5)
         ON CONFLICT(id) DO NOTHING",
        params![
            event_id,
            project,
            EVENT_KIND,
            serde_json::to_string(&payload)?,
            now_iso()
        ],
    )?;
    Ok(())
}

/// UI/audit fallback only: even a historical pass cannot authorize current evidence.
pub(crate) fn latest_check_in_conn(
    conn: &Connection,
    project: &str,
    run: &str,
) -> AppResult<Option<GameArtifactCheck>> {
    ensure_game_project(conn, project, false)?;
    let Some((execution_id, _)) = receipt_binding(conn, project, run)? else {
        return Ok(None);
    };
    let payload: Option<String> = conn
        .query_row(
            "SELECT payload_json FROM project_events
             WHERE project_id=?1 AND kind=?2 AND actor='system'
               AND json_extract(payload_json,'$.runId')=?3
               AND json_extract(payload_json,'$.executionId')=?4
             ORDER BY json_extract(payload_json,'$.check.checkedAt') DESC,created_at DESC,id DESC
             LIMIT 1",
            params![project, EVENT_KIND, run, execution_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(payload) = payload else {
        return Ok(None);
    };
    let event: CheckEvent = serde_json::from_str(&payload)?;
    Ok(Some(GameArtifactCheck {
        id: Some(event.check.id),
        status: "untrusted".into(),
        reason: format!(
            "历史检查结果为 {}；{}。历史记录不能证明当前文件有效，请重新复核",
            event.check.status, event.check.reason
        ),
        checked_at: Some(event.check.checked_at),
        source: "history".into(),
        original_sha256: event.check.original_sha256,
        current_sha256: event.check.current_sha256,
        artifact_path: String::new(),
        executor_id: event.check.executor_id,
    }))
}

#[cfg(test)]
#[path = "evidence_history_tests.rs"]
mod tests;
