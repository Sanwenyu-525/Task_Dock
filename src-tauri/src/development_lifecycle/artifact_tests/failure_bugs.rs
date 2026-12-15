//! 从保存的制品测试断言关联 Bug。执行快照不可改写，关联也不改变 Bug 状态。
mod query;
pub(super) use query::counts;
mod types;
pub use query::{read, sources};
pub use types::*;

use super::{desktop, storage, Run};
use crate::{
    collab::{
        actor::{write_audit, Actor},
        model::{Issue, IssueCreateResult, IssueInput},
    },
    db::Db,
    development_lifecycle::{
        intake::{Intake, LifecycleIssueConfirmation, LifecycleIssuePreview},
        links::{guard, operation_replay, record_operation, request_digest},
    },
    error::{AppError, AppResult},
    project_hub::service::append_project_event,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::sync::Arc;
use tauri::State;

const ACTION: &str = "artifact_failure_bug_link";

impl FailureRef {
    fn load(&self, conn: &Connection, write: bool) -> AppResult<(Run, bool)> {
        let root = &self.workspace_project_id;
        guard::root(conn, &Actor::ui(), root, write)?;
        let raw: String = conn
            .query_row(
                "SELECT result_json FROM development_lifecycle_operations
             WHERE workspace_project_id=?1 AND actor_id=?2 AND operation_id=?3 AND action=?4",
                params![root, Actor::ui().id, self.run_id, super::ACTION],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("未找到此项目已保存的测试记录".into()))?;
        let run: Run = serde_json::from_str(&raw)?;
        let s = &run.snapshot;
        let mut matches = s
            .report
            .assertions
            .iter()
            .filter(|a| a.name == self.assertion_name);
        if run.operation_id != self.run_id
            || s.target.workspace_project_id != *root
            || run.target_binding != "operator_declared"
            || run.provenance != "operator_imported_report"
            || s.report.verdict != "fail"
            || s.report.failed == 0
            || !matches.next().is_some_and(|a| a.status == "failed")
            || matches.next().is_some()
        {
            return Err(AppError::Validation(
                "只能关联此执行中明确失败的测试用例".into(),
            ));
        }
        let scope = storage::scope(conn, &s.target)?;
        Ok((run, scope.read_only))
    }

    fn binding(&self, conn: &Connection, input: &IssueInput) -> AppResult<String> {
        if input.kind != "bug" {
            return Err(AppError::Validation("测试失败只能登记为 Bug".into()));
        }
        let (run, _) = self.load(conn, true)?;
        request_digest(&(ACTION, self, run))
    }
}

fn require_bug(issue: &Issue, plan: &str) -> AppResult<()> {
    if issue.kind != "bug" || issue.project_id != plan {
        return Err(AppError::Conflict("请选择所属计划内的 Bug".into()));
    }
    Ok(())
}

fn save(
    conn: &Connection,
    failure: &FailureRef,
    issue: &Issue,
    operation: &str,
    digest: &str,
) -> AppResult<Receipt> {
    let root = &failure.workspace_project_id;
    let actor = Actor::ui();
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM development_lifecycle_operations
          WHERE workspace_project_id=?1 AND actor_id=?2 AND action=?3
          AND json_extract(result_json,'$.failure.runId')=?4
          AND json_extract(result_json,'$.failure.assertionName')=?5
          AND json_extract(result_json,'$.bugId')=?6)",
        params![
            root,
            actor.id,
            ACTION,
            failure.run_id,
            failure.assertion_name,
            issue.id
        ],
        |r| r.get(0),
    )?;
    if exists {
        return Err(AppError::Conflict("此用例已关联该 Bug，请刷新查看".into()));
    }
    let receipt = Receipt {
        failure: failure.clone(),
        planning_project_id: issue.project_id.clone(),
        bug_id: issue.id.clone(),
        linked_at: Utc::now().to_rfc3339(),
    };
    record_operation(conn, &actor, root, operation, ACTION, digest, &receipt)?;
    let detail = serde_json::to_value(&receipt)?;
    write_audit(
        conn,
        &issue.project_id,
        "issue",
        &issue.id,
        ACTION,
        &actor,
        Some(issue.revision),
        Some(issue.revision),
        detail.clone(),
    )?;
    append_project_event(conn, root, ACTION, "已将失败测试用例关联到 Bug", detail)?;
    Ok(receipt)
}

pub fn link(db: &Db, request: &LinkRequest) -> AppResult<Receipt> {
    if !request.confirmed {
        return Err(AppError::Forbidden("请明确确认关联 Bug".into()));
    }
    db.with_transaction(|conn| {
        let failure = &request.failure;
        let root = &failure.workspace_project_id;
        let (run, _) = failure.load(conn, true)?;
        let digest = request_digest(&(request, run))?;
        let issue = guard::issue(conn, root, &request.bug_id, None, true)?;
        require_bug(&issue, &request.planning_project_id)?;
        if let Some(receipt) = operation_replay(
            conn,
            &Actor::ui(),
            root,
            &request.operation_id,
            ACTION,
            &digest,
        )? {
            return Ok(receipt);
        }
        if issue.revision != request.expected_revision {
            return Err(AppError::Conflict("Bug 已改变，请刷新后重新确认".into()));
        }
        save(conn, failure, &issue, &request.operation_id, &digest)
    })
}

pub fn preview(
    db: &Db,
    failure: &FailureRef,
    plan: &str,
    input: &IssueInput,
) -> AppResult<LifecycleIssuePreview> {
    preview_from(db, failure, plan, input, "workspace")
}

fn preview_from(
    db: &Db,
    failure: &FailureRef,
    plan: &str,
    input: &IssueInput,
    origin: &str,
) -> AppResult<LifecycleIssuePreview> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let binding = failure.binding(&tx, input)?;
        let result = Intake {
            root: &failure.workspace_project_id,
            plan,
            input,
            origin,
            binding: Some(&binding),
        }
        .preview(&tx, Utc::now())?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn create(
    db: &Db,
    failure: &FailureRef,
    plan: &str,
    input: &IssueInput,
    confirmation: &LifecycleIssueConfirmation,
) -> AppResult<IssueCreateResult> {
    create_from(db, failure, plan, input, confirmation, "workspace")
}

fn create_from(
    db: &Db,
    failure: &FailureRef,
    plan: &str,
    input: &IssueInput,
    confirmation: &LifecycleIssueConfirmation,
    origin: &str,
) -> AppResult<IssueCreateResult> {
    db.with_transaction(|conn| {
        let binding = failure.binding(conn, input)?;
        let created = Intake {
            root: &failure.workspace_project_id,
            plan,
            input,
            origin,
            binding: Some(&binding),
        }
        .create(conn, Some(confirmation), Utc::now)?;
        require_bug(&created.issue, plan)?;
        if !created.idempotent_replay {
            save(
                conn,
                failure,
                &created.issue,
                &uuid::Uuid::new_v4().to_string(),
                &binding,
            )?;
        }
        Ok(created)
    })
}

#[tauri::command]
pub async fn development_failure_bugs<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    failure: FailureRef,
) -> AppResult<Page> {
    desktop(window, db, move |db| read(db, &failure)).await
}

#[tauri::command]
pub async fn development_bug_failures<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    bug_id: String,
) -> AppResult<Sources> {
    desktop(window, db, move |db| {
        sources(db, &workspace_project_id, &bug_id)
    })
    .await
}

#[tauri::command]
pub async fn development_failure_bug_link<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    request: LinkRequest,
) -> AppResult<Receipt> {
    desktop(window, db, move |db| link(db, &request)).await
}

#[tauri::command]
pub async fn development_failure_bug_preview<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    failure: FailureRef,
    planning_project_id: String,
    input: IssueInput,
) -> AppResult<LifecycleIssuePreview> {
    let origin = window.label().to_owned();
    desktop(window, db, move |db| {
        preview_from(db, &failure, &planning_project_id, &input, &origin)
    })
    .await
}

#[tauri::command]
pub async fn development_failure_bug_create<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    failure: FailureRef,
    planning_project_id: String,
    input: IssueInput,
    confirmation: LifecycleIssueConfirmation,
) -> AppResult<IssueCreateResult> {
    let origin = window.label().to_owned();
    desktop(window, db, move |db| {
        create_from(
            db,
            &failure,
            &planning_project_id,
            &input,
            &confirmation,
            &origin,
        )
    })
    .await
}
