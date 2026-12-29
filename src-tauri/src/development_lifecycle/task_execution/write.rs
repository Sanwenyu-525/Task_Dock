use super::{query::OWNED, task_state, AppError, AppResult, Connection, Db};
use crate::agent_access::{
    handoff,
    store::{self, WriteGuard},
    Principal, Source,
};
use crate::collab::actor::Actor;
use crate::development_lifecycle::links::{operation_replay, record_operation, request_digest};
use crate::project_hub::service::append_project_event;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;

const ACTION: &str = "task_execution";

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskExecutionWrite {
    pub workspace_project_id: String,
    pub task_id: String,
    pub expected_task_revision: String,
    pub operation_id: String,
    pub action: TaskExecutionAction,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum TaskExecutionAction {
    Assign {
        agent_row_id: String,
        summary: String,
        next_steps: Vec<String>,
    },
    Accept {
        handoff_id: String,
        base_revision: i64,
    },
    Cancel {
        handoff_id: String,
        base_revision: i64,
    },
    Complete {
        handoff_id: String,
        base_revision: i64,
    },
    Report {
        handoff_id: String,
        base_revision: i64,
        result: String,
        summary: String,
        #[serde(default)]
        pending_items: Vec<String>,
        #[serde(default)]
        completed_items: Vec<String>,
        #[serde(default)]
        risks: Vec<String>,
        #[serde(default)]
        files_changed: Vec<String>,
    },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskExecutionReceipt {
    pub workspace_project_id: String,
    pub task_id: String,
    pub handoff_id: String,
    pub report_id: Option<String>,
    pub replayed: bool,
}

struct ExecutionGuard<'a> {
    request: &'a TaskExecutionWrite,
    digest: String,
}

impl ExecutionGuard<'_> {
    fn revision(&self, conn: &Connection, id: &str) -> AppResult<i64> {
        let r = self.request;
        conn.query_row(
            &format!("SELECT revision FROM agent_handoffs WHERE {OWNED} AND id=?3"),
            params![r.workspace_project_id, r.task_id, id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("当前任务没有这条交接".into()))
    }

    fn saved(&self, conn: &Connection) -> AppResult<Option<TaskExecutionReceipt>> {
        let r = self.request;
        let receipt = operation_replay::<TaskExecutionReceipt>(
            conn,
            &Actor::ui(),
            &r.workspace_project_id,
            &r.operation_id,
            ACTION,
            &self.digest,
        )?;
        if let Some(saved) = &receipt {
            self.revision(conn, &saved.handoff_id)?;
            if let Some(id) = &saved.report_id {
                let exists: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM agent_work_reports
                    WHERE project_id=?1 AND task_id=?2 AND handoff_id=?3 AND id=?4)",
                    params![r.workspace_project_id, r.task_id, saved.handoff_id, id],
                    |row| row.get(0),
                )?;
                if !exists {
                    return Err(AppError::Conflict("原工作报告已不可用，请刷新核对".into()));
                }
            }
        }
        Ok(receipt)
    }

    fn replay(&self, db: &Db) -> AppResult<Option<TaskExecutionReceipt>> {
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            task_state(
                &tx,
                &self.request.workspace_project_id,
                &self.request.task_id,
            )?;
            let receipt = self.saved(&tx)?;
            // 通用报告服务会解释项目归属错误。先在当前任务内定位，避免回显其他项目。
            if receipt.is_none() {
                if let TaskExecutionAction::Report { handoff_id, .. } = &self.request.action {
                    self.revision(&tx, handoff_id)?;
                }
            }
            tx.commit()?;
            Ok(receipt.map(|mut value| {
                value.replayed = true;
                value
            }))
        })
    }
}

impl WriteGuard for ExecutionGuard<'_> {
    fn check(&self, conn: &Connection) -> AppResult<()> {
        let r = self.request;
        let state = task_state(conn, &r.workspace_project_id, &r.task_id)?;
        if self.saved(conn)?.is_some() {
            return Err(AppError::Conflict("此操作已经提交".into()));
        }
        if state.revision != r.expected_task_revision {
            return Err(AppError::Conflict(
                "任务已改变，请重新核对任务与交接".into(),
            ));
        }
        use TaskExecutionAction::*;
        match &r.action {
            Assign { .. } => {
                let sql = format!(
                    "SELECT EXISTS(SELECT 1 FROM agent_handoffs
                     WHERE {OWNED} AND status IN ('pending','accepted'))"
                );
                let active: bool =
                    conn.query_row(&sql, params![r.workspace_project_id, r.task_id], |row| {
                        row.get(0)
                    })?;
                if active {
                    return Err(AppError::Conflict(
                        "任务存在待领取或进行中的交接，请先核对".into(),
                    ));
                }
            }
            Accept {
                handoff_id,
                base_revision,
            }
            | Cancel {
                handoff_id,
                base_revision,
            }
            | Complete {
                handoff_id,
                base_revision,
            }
            | Report {
                handoff_id,
                base_revision,
                ..
            } => {
                if self.revision(conn, handoff_id)? != *base_revision {
                    return Err(AppError::Conflict("交接版本已变化，请刷新后核对".into()));
                }
            }
        }
        Ok(())
    }

    fn record_operation(&self, conn: &Connection, kind: &str, id: &str) -> AppResult<()> {
        let r = self.request;
        let (handoff_id, report_id) = match &r.action {
            TaskExecutionAction::Report { handoff_id, .. } if kind == "report" => {
                (handoff_id.clone(), Some(id.to_string()))
            }
            TaskExecutionAction::Assign { agent_row_id, .. } => {
                // 通用入口也接受 Agent 的外部名称。桌面必须命中本次明确选择的注册行。
                let matched: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM agent_handoffs
                         WHERE id=?1 AND to_agent_row_id=?2 AND project_id=?3 AND task_id=?4)",
                    params![id, agent_row_id, r.workspace_project_id, r.task_id],
                    |row| row.get(0),
                )?;
                if !matched {
                    return Err(AppError::Conflict(
                        "目标 Agent 的登记已变化，请重新选择".into(),
                    ));
                }
                (id.to_string(), None)
            }
            _ => (id.to_string(), None),
        };
        let receipt = TaskExecutionReceipt {
            workspace_project_id: r.workspace_project_id.clone(),
            task_id: r.task_id.clone(),
            handoff_id,
            report_id,
            replayed: false,
        };
        let summary = match &r.action {
            TaskExecutionAction::Assign { .. } => "创建任务交接",
            TaskExecutionAction::Accept { .. } => "本机协调者代为领取任务",
            TaskExecutionAction::Cancel { .. } => "取消任务交接",
            TaskExecutionAction::Complete { .. } => "结束任务交接",
            TaskExecutionAction::Report { .. } => "本机协调者记录工作进展",
        };
        append_project_event(
            conn,
            &r.workspace_project_id,
            ACTION,
            summary,
            json!({"taskId":r.task_id,"handoffId":receipt.handoff_id,"reportId":receipt.report_id}),
        )?;
        record_operation(
            conn,
            &Actor::ui(),
            &r.workspace_project_id,
            &r.operation_id,
            ACTION,
            &self.digest,
            &receipt,
        )
    }

    fn complete(&self, _: &Connection) -> AppResult<()> {
        Ok(())
    }
}

fn apply(db: &Db, guard: &ExecutionGuard<'_>) -> AppResult<()> {
    let r = guard.request;
    let actor = Principal::local(Source::Ui);
    use TaskExecutionAction::*;
    match &r.action {
        Assign {
            agent_row_id,
            summary,
            next_steps,
        } => {
            if next_steps.is_empty() || next_steps.iter().any(|step| step.trim().is_empty()) {
                return Err(AppError::Validation(
                    "请填写明确的执行计划，每行一个步骤".into(),
                ));
            }
            handoff::create_handoff_guarded(
                db,
                &actor,
                store::HandoffInput {
                    to_agent_id: agent_row_id.clone(),
                    summary: summary.clone(),
                    next_steps: next_steps.clone(),
                    task_id: Some(r.task_id.clone()),
                    project_id: Some(r.workspace_project_id.clone()),
                    project_kind: None,
                    completed_items: vec![],
                    pending_items: vec![],
                    decisions: vec![],
                    files_changed: vec![],
                    risks: vec![],
                },
                guard,
            )?;
        }
        Report {
            handoff_id,
            result,
            summary,
            pending_items,
            completed_items,
            risks,
            files_changed,
            ..
        } => {
            handoff::create_report_guarded(
                db,
                &actor,
                store::ReportInput {
                    handoff_id: Some(handoff_id.clone()),
                    project_id: Some(r.workspace_project_id.clone()),
                    task_id: Some(r.task_id.clone()),
                    summary: summary.clone(),
                    result: Some(result.clone()),
                    pending_items: pending_items.clone(),
                    completed_items: completed_items.clone(),
                    files_changed: files_changed.clone(),
                    risks: risks.clone(),
                    evidence: vec![],
                },
                guard,
            )?;
        }
        Accept {
            handoff_id,
            base_revision,
        }
        | Cancel {
            handoff_id,
            base_revision,
        }
        | Complete {
            handoff_id,
            base_revision,
        } => {
            let next = match &r.action {
                Accept { .. } => "accepted",
                Cancel { .. } => "cancelled",
                _ => "completed",
            };
            handoff::transition_guarded(db, &actor, handoff_id, next, *base_revision, None, guard)?;
        }
    }
    Ok(())
}

pub fn write(db: &Db, request: &TaskExecutionWrite) -> AppResult<TaskExecutionReceipt> {
    let guard = ExecutionGuard {
        request,
        digest: request_digest(request)?,
    };
    if let Some(receipt) = guard.replay(db)? {
        return Ok(receipt);
    }
    // 业务服务自己开启 IMMEDIATE 事务，守卫与业务数据同事务。并发重放或提交后
    // 读回失败时，仅用匹配同一请求摘要的持久回执恢复。
    let result = apply(db, &guard);
    if let Some(mut receipt) = guard.replay(db)? {
        receipt.replayed = result.is_err();
        return Ok(receipt);
    }
    result?;
    Err(AppError::Conflict(
        "交接已提交但回执不可用，请返回核对".into(),
    ))
}

/// This is a historical observation, not a guarantee that the handoff or report
/// still exists, or that an unobserved original request cannot commit later.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalTaskExecutionReceipt {
    pub workspace_project_id: String,
    pub task_id: String,
    pub operation_id: String,
    pub handoff_id: String,
    pub report_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum TaskExecutionReceiptObservation {
    NotObserved,
    Committed {
        historical_receipt: HistoricalTaskExecutionReceipt,
    },
}

/// Read only the exact operation's original ledger receipt. This deliberately
/// does not call task_state, apply, or the live handoff/report checks in `write`.
/// A local actor may recover its own receipt after the project becomes read-only.
pub fn read_receipt(
    db: &Db,
    actor: &Actor,
    original: &TaskExecutionWrite,
) -> AppResult<TaskExecutionReceiptObservation> {
    let local = Actor::ui();
    if actor.kind != local.kind || actor.id != local.id || actor.source != local.source {
        return Err(AppError::Forbidden("只能核对本机原交接回执".into()));
    }
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        crate::development_lifecycle::links::guard::root(
            &tx, actor, &original.workspace_project_id, false,
        )?;
        let digest = request_digest(original)?;
        let recorded = operation_replay::<TaskExecutionReceipt>(
            &tx, actor, &original.workspace_project_id, &original.operation_id, ACTION, &digest,
        )?;
        let observation = match recorded {
            None => TaskExecutionReceiptObservation::NotObserved,
            Some(value) => {
                let expected_handoff = match &original.action {
                    TaskExecutionAction::Assign { .. } => None,
                    TaskExecutionAction::Accept { handoff_id, .. }
                    | TaskExecutionAction::Cancel { handoff_id, .. }
                    | TaskExecutionAction::Complete { handoff_id, .. }
                    | TaskExecutionAction::Report { handoff_id, .. } => Some(handoff_id),
                };
                let report_matches = if matches!(&original.action, TaskExecutionAction::Report { .. }) {
                    value.report_id.as_ref().is_some_and(|id| !id.trim().is_empty())
                } else {
                    value.report_id.is_none()
                };
                if value.workspace_project_id != original.workspace_project_id
                    || value.task_id != original.task_id
                    || value.handoff_id.trim().is_empty()
                    || expected_handoff.is_some_and(|id| id != &value.handoff_id)
                    || !report_matches
                    || value.replayed
                {
                    return Err(AppError::Conflict("历史交接回执与原请求不一致，请停止并核对".into()));
                }
                TaskExecutionReceiptObservation::Committed {
                    historical_receipt: HistoricalTaskExecutionReceipt {
                        workspace_project_id: value.workspace_project_id,
                        task_id: value.task_id,
                        operation_id: original.operation_id.clone(),
                        handoff_id: value.handoff_id,
                        report_id: value.report_id,
                    },
                }
            }
        };
        tx.commit()?;
        Ok(observation)
    })
}
