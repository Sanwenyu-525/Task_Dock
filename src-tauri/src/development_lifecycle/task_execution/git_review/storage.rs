use super::*;
use crate::agent_access::store;
use crate::commands::development_workspace::dev_project_bases;
use crate::project_hub::service::append_project_event;
use rusqlite::{params, OptionalExtension};
use std::collections::HashMap;

pub(super) struct Context {
    pub task: super::super::TaskState,
    pub report_summary: Option<String>,
    pub scope_digest: String,
}

pub(super) fn context(conn: &Connection, target: &GitReviewTarget) -> AppResult<Context> {
    let root = &target.workspace_project_id;
    let task = super::super::task_state(conn, root, &target.task_id)?;
    let report = match (&target.handoff_id, &target.report_id) {
        (None, None) => None,
        (Some(handoff), Some(id)) => {
            let revision: i64 = conn
                .query_row(
                    &format!(
                        "SELECT revision FROM agent_handoffs WHERE {} AND id=?3",
                        super::super::query::OWNED
                    ),
                    params![root, target.task_id, handoff],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound("当前任务没有这条交接".into()))?;
            let row = conn
                .query_row(
                    &format!(
                        "SELECT {} FROM agent_work_reports WHERE {} AND id=?4",
                        store::REPORT_COLS,
                        super::super::query::REPORT_SCOPE
                    ),
                    params![handoff, root, target.task_id, id],
                    store::report_from_row,
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound("当前交接没有这份报告".into()))?;
            Some((revision, row))
        }
        _ => {
            return Err(AppError::Validation(
                "请同时指定工作报告及其所属交接".into(),
            ))
        }
    };
    let scope_digest =
        request_digest(&(target, &task.revision, &task.title, &task.status, &report))?;
    Ok(Context {
        task,
        report_summary: report.map(|(_, r)| r.summary),
        scope_digest,
    })
}

pub(super) fn repositories(
    conn: &Connection,
    target: &GitReviewTarget,
) -> AppResult<Vec<Repository>> {
    Ok(dev_project_bases(conn, &target.workspace_project_id)?
        .into_iter()
        .filter(|repo| !repo.root_path.trim().is_empty())
        .map(|repo| Repository {
            dev_project_id: repo.dev_project_id,
            name: repo.name,
            root_path: repo.root_path,
        })
        .collect())
}

pub(super) fn repository(
    conn: &Connection,
    selection: &GitReviewSelection,
) -> AppResult<Repository> {
    repositories(conn, &selection.target)?
        .into_iter()
        .find(|repo| repo.dev_project_id == selection.dev_project_id)
        .ok_or_else(|| AppError::Forbidden("仓库未关联当前开发项目或已失效".into()))
}

const SCOPE: &str = "workspace_project_id=?1 AND actor_id=?2 AND action=?3
    AND json_extract(result_json,'$.snapshot.target.taskId')=?4";

// One pass, bounded to a total and the reports on the visible page.
pub(in crate::development_lifecycle::task_execution) fn counts<'a>(
    conn: &Connection,
    root: &str,
    task: &str,
    reports: impl Iterator<Item = &'a str>,
) -> AppResult<(i64, HashMap<String, i64>)> {
    let ids = serde_json::to_string(&reports.collect::<Vec<_>>())?;
    let mut stmt = conn.prepare(&format!(
        "SELECT CASE WHEN json_extract(result_json,'$.snapshot.target.reportId') IN
         (SELECT value FROM json_each(?5)) THEN json_extract(result_json,'$.snapshot.target.reportId') END,
         count(*) FROM development_lifecycle_operations WHERE {SCOPE} GROUP BY 1"
    ))?;
    let mut total = 0;
    let mut counts = HashMap::new();
    let rows = stmt.query_map(params![root, Actor::ui().id, ACTION, task, ids], |r| {
        Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?))
    })?;
    for row in rows {
        let (id, count) = row?;
        total += count;
        if let Some(id) = id {
            counts.insert(id, count);
        }
    }
    Ok((total, counts))
}

pub(super) fn history(
    conn: &Connection,
    target: &GitReviewTarget,
    before_id: Option<&str>,
) -> AppResult<Vec<GitReviewReceipt>> {
    let cursor = before_id.map(|id| -> AppResult<(String, i64)> {
        conn.query_row(&format!("SELECT created_at,rowid FROM development_lifecycle_operations
          WHERE {SCOPE} AND (?5 IS NULL OR (json_extract(result_json,'$.snapshot.target.reportId')=?5
          AND json_extract(result_json,'$.snapshot.target.handoffId')=?6)) AND operation_id=?7"),
          params![target.workspace_project_id,Actor::ui().id,ACTION,target.task_id,target.report_id,target.handoff_id,id],
          |r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or_else(stale)
    }).transpose()?;
    let mut stmt = conn.prepare(&format!(
        "SELECT operation_id,result_json FROM development_lifecycle_operations WHERE {SCOPE}
         AND (?5 IS NULL OR (json_extract(result_json,'$.snapshot.target.reportId')=?5
         AND json_extract(result_json,'$.snapshot.target.handoffId')=?6))
         AND (?7 IS NULL OR (created_at,rowid)<(?7,?8))
         ORDER BY created_at DESC,rowid DESC LIMIT 21"
    ))?;
    let rows = stmt.query_map(
        params![
            target.workspace_project_id,
            Actor::ui().id,
            ACTION,
            target.task_id,
            target.report_id,
            target.handoff_id,
            cursor.as_ref().map(|c| &c.0),
            cursor.as_ref().map(|c| c.1)
        ],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )?;
    let mut result = Vec::new();
    for row in rows {
        let (id, raw) = row?;
        let receipt: GitReviewReceipt = serde_json::from_str(&raw)?;
        if receipt.operation_id != id
            || receipt.snapshot.target.workspace_project_id != target.workspace_project_id
        {
            return Err(AppError::Conflict("核对记录与当前项目不一致".into()));
        }
        result.push(receipt);
    }
    Ok(result)
}

pub(super) fn record(conn: &Connection, receipt: &GitReviewReceipt, digest: &str) -> AppResult<()> {
    let s = &receipt.snapshot;
    let t = &s.target;
    let candidate = &s.candidate;
    let exists: bool = conn.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM development_lifecycle_operations WHERE {SCOPE}
         AND json_extract(result_json,'$.snapshot.target.reportId') IS ?5
         AND json_extract(result_json,'$.snapshot.target.handoffId') IS ?6
         AND json_extract(result_json,'$.snapshot.repository.devProjectId')=?7
         AND json_extract(result_json,'$.snapshot.repository.rootPath')=?8
         AND json_extract(result_json,'$.snapshot.candidate.integrationTaskId')=?9
         AND json_extract(result_json,'$.snapshot.candidate.fromCommit')=?10
         AND json_extract(result_json,'$.snapshot.candidate.toCommit')=?11)"
        ),
        params![
            t.workspace_project_id,
            Actor::ui().id,
            ACTION,
            t.task_id,
            t.report_id,
            t.handoff_id,
            s.repository.dev_project_id,
            s.repository.root_path,
            candidate.integration_task_id,
            candidate.from_commit,
            candidate.to_commit
        ],
        |r| r.get(0),
    )?;
    if exists {
        return Err(AppError::Conflict(
            "已核对这段提交，请刷新查看原记录".into(),
        ));
    }
    record_operation(
        conn,
        &Actor::ui(),
        &t.workspace_project_id,
        &receipt.operation_id,
        ACTION,
        digest,
        receipt,
    )?;
    append_project_event(
        conn,
        &t.workspace_project_id,
        ACTION,
        "人工核对任务代码变更",
        serde_json::json!({"taskId":t.task_id,"handoffId":t.handoff_id,"reportId":t.report_id,
            "operationId":receipt.operation_id,"devProjectId":s.repository.dev_project_id,
            "integrationTaskId":candidate.integration_task_id,"from":candidate.from_commit,"commit":candidate.to_commit}),
    )
}
