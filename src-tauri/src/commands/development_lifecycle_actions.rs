//! Scoped desktop entry points for the existing Collab domain writes.

use std::sync::Arc;

use rusqlite::{params, Connection};
use serde::Deserialize;
use tauri::State;

use crate::collab::{actor::Actor, issue::load_issue, model::*, plan::load_plan, service::Core};
use crate::db::Db;
use crate::development_lifecycle::intake::{self, require_writable_plan};
pub use crate::development_lifecycle::intake::{
    create_issue_for_lifecycle, create_issue_for_lifecycle_at, preview_issue_for_lifecycle,
    preview_issue_for_lifecycle_at, LifecycleIssueConfirmation, LifecycleIssuePreview,
};
use crate::error::{AppError, AppResult};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleWriteRef {
    workspace_project_id: String,
    planning_project_id: String,
    kind: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LifecycleIssueAction {
    Edit {
        patch: Box<IssuePatch>,
    },
    Triage,
    RecordTriage {
        priority: String,
        impact: String,
        reason: String,
    },
    Start,
    Resolve {
        resolution: String,
    },
    Close {
        reason: String,
    },
    CloseException {
        reason: String,
        gate_version: String,
        confirmed: bool,
    },
    Reject {
        reason: String,
    },
    Reopen {
        reason: String,
    },
    Duplicate {
        target: LifecycleWriteRef,
        expected_target_revision: i64,
        reason: String,
    },
    AttachEvidence {
        title: String,
        evidence_text: String,
    },
    Verify {
        evidence_id: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LifecyclePlanAction {
    Edit { patch: PlanPatch },
    Submit,
    Review { decision: String, note: String },
    CreateTasks,
}

fn require_current_object(
    conn: &Connection,
    target: &LifecycleWriteRef,
    plan: &str,
    status: &str,
    revision: i64,
    expected: i64,
) -> AppResult<()> {
    let sql = if target.kind == "issue" {
        "SELECT EXISTS (SELECT 1 FROM collab_issues WHERE id=?1 AND (workspace_project_id='' OR workspace_project_id=?2))"
    } else {
        "SELECT EXISTS (SELECT 1 FROM collab_plans WHERE id=?1 AND (workspace_project_id='' OR workspace_project_id=?2))"
    };
    let compatible_owner: bool = conn.query_row(
        sql,
        params![target.id, target.workspace_project_id],
        |row| row.get(0),
    )?;
    if plan != target.planning_project_id || !compatible_owner {
        return Err(AppError::NotFound("未找到此计划的研发工作项".into()));
    }
    if status == "archived" {
        return Err(AppError::Forbidden("已归档的工作项只能读取".into()));
    }
    if revision != expected {
        return Err(AppError::Conflict("工作项已被更新，请读取最新版本".into()));
    }
    Ok(())
}

mod issue_preview;
pub use issue_preview::{LifecycleIssuePreview as LegacyIssuePreview, LifecycleIssuePreviews};

#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum IssuePreviewResponse {
    Signed(LifecycleIssuePreview),
    Legacy(LegacyIssuePreview),
}

fn ui_issue_previews() -> &'static LifecycleIssuePreviews {
    static PREVIEWS: std::sync::OnceLock<LifecycleIssuePreviews> = std::sync::OnceLock::new();
    PREVIEWS.get_or_init(LifecycleIssuePreviews::default)
}

fn require_manual_window<R: tauri::Runtime>(window: &tauri::Window<R>) -> AppResult<()> {
    if !matches!(window.label(), "main" | "workspace") {
        return Err(AppError::Forbidden("手工登记只允许本机工作台".into()));
    }
    Ok(())
}

#[tauri::command]
pub async fn development_lifecycle_preview_issue<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    planning_project_id: String,
    input: IssueInput,
) -> AppResult<IssuePreviewResponse> {
    require_manual_window(&window)?;
    let origin = window.label().to_owned();
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        // Signed previews bind the request ID before review. Legacy UIs supply it only at create.
        if input.client_request_id.is_some() {
            return intake::preview_from_window(
                &db,
                &workspace_project_id,
                &planning_project_id,
                &input,
                &origin,
                chrono::Utc::now(),
            )
            .map(IssuePreviewResponse::Signed);
        }
        issue_preview::preview(
            &db,
            ui_issue_previews(),
            &Actor::ui(),
            &origin,
            &workspace_project_id,
            &planning_project_id,
            &input,
        )
        .map(IssuePreviewResponse::Legacy)
    })
    .await
    .map_err(|err| AppError::Unavailable(format!("查重预览失败：{err}")))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn development_lifecycle_create_issue<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    planning_project_id: String,
    input: IssueInput,
    confirmation: Option<LifecycleIssueConfirmation>,
    client_request_id: Option<String>,
    preview_id: Option<String>,
    confirmed: Option<bool>,
) -> AppResult<IssueCreateResult> {
    require_manual_window(&window)?;
    let origin = window.label().to_owned();
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        match (confirmation, client_request_id, preview_id, confirmed) {
            (Some(proof), None, None, None) if input.client_request_id.is_some() => {
                intake::create_from_window(
                    &db,
                    &workspace_project_id,
                    &planning_project_id,
                    &input,
                    Some(&proof),
                    &origin,
                    chrono::Utc::now,
                )
            }
            (None, Some(request), Some(preview), Some(confirmed))
                if input.client_request_id.is_none() =>
            {
                issue_preview::create(
                    &db,
                    ui_issue_previews(),
                    &Actor::ui(),
                    &origin,
                    &workspace_project_id,
                    &planning_project_id,
                    &input,
                    &request,
                    &preview,
                    confirmed,
                )
            }
            _ => Err(AppError::Forbidden(
                "请使用同一次查重预览并明确确认登记".into(),
            )),
        }
    })
    .await
    .map_err(|err| AppError::Unavailable(format!("登记失败：{err}")))?
}

/// In-process manual adapter for integration tests with isolated preview stores.
/// Not an IPC/Agent endpoint.
pub fn legacy_preview_issue_for_lifecycle(
    db: &Db,
    previews: &LifecycleIssuePreviews,
    root: &str,
    plan: &str,
    input: &IssueInput,
) -> AppResult<LegacyIssuePreview> {
    issue_preview::preview(db, previews, &Actor::ui(), "workspace", root, plan, input)
}

/// In-process manual adapter with the same proof checks as the registered IPC.
#[allow(clippy::too_many_arguments)]
pub fn legacy_create_issue_for_lifecycle(
    db: &Db,
    previews: &LifecycleIssuePreviews,
    root: &str,
    plan: &str,
    input: &IssueInput,
    client_request_id: &str,
    preview_id: &str,
    confirmed: bool,
) -> AppResult<IssueCreateResult> {
    issue_preview::create(
        db,
        previews,
        &Actor::ui(),
        "workspace",
        root,
        plan,
        input,
        client_request_id,
        preview_id,
        confirmed,
    )
}

#[tauri::command(async, rename_all = "camelCase")]
pub fn development_lifecycle_write_issue<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    target: LifecycleWriteRef,
    expected_revision: i64,
    action: LifecycleIssueAction,
) -> AppResult<Issue> {
    if matches!(&action, LifecycleIssueAction::CloseException { .. })
        && !matches!(window.label(), "main" | "workspace")
    {
        return Err(AppError::Forbidden(
            "例外关闭须由本机工作空间人工确认".into(),
        ));
    }
    write_issue_for_lifecycle(&db, &target, expected_revision, action)
}

pub fn write_issue_for_lifecycle(
    db: &Db,
    target: &LifecycleWriteRef,
    expected: i64,
    action: LifecycleIssueAction,
) -> AppResult<Issue> {
    use crate::development_lifecycle::requirement_close;
    let exception = match &action {
        LifecycleIssueAction::Close { .. } => None,
        LifecycleIssueAction::CloseException {
            gate_version,
            confirmed,
            ..
        } => {
            if !confirmed || gate_version.is_empty() {
                return Err(AppError::Validation("请明确确认本次例外关闭".into()));
            }
            Some(gate_version.as_str())
        }
        _ => return db.with_transaction(|conn| write_issue(conn, target, expected, action)),
    };
    if target.kind != "issue" {
        return Err(AppError::Validation("请选择需求或 Bug".into()));
    }
    let prepared = requirement_close::prepare(
        db,
        &target.workspace_project_id,
        &target.planning_project_id,
        &target.id,
        expected,
        exception,
    )?;
    let reason = match &action {
        LifecycleIssueAction::Close { reason }
        | LifecycleIssueAction::CloseException { reason, .. } => reason,
        _ => unreachable!(),
    };
    db.with_transaction(|conn| {
        Core::new(conn).close_checked(&Actor::ui(), &target.id, expected, reason, &prepared)
    })
}

fn write_issue(
    conn: &Connection,
    target: &LifecycleWriteRef,
    expected: i64,
    action: LifecycleIssueAction,
) -> AppResult<Issue> {
    if target.kind != "issue" {
        return Err(AppError::Validation("此操作需要需求或 Bug 引用".into()));
    }
    require_writable_plan(
        conn,
        &target.workspace_project_id,
        &target.planning_project_id,
    )?;
    let id = &target.id;
    let current = load_issue(conn, id)?;
    require_current_object(
        conn,
        target,
        &current.project_id,
        &current.status,
        current.revision,
        expected,
    )?;
    let core = Core::new(conn);
    let actor = Actor::ui();
    let status = current.status.as_str();
    let bug = current.kind == "bug";

    match action {
        LifecycleIssueAction::Edit { patch } if patch.status.is_none() => {
            let updated = core.update_issue(&actor, id, expected, &patch)?;
            crate::development_lifecycle::issue_work::snapshot(
                conn,
                &target.workspace_project_id,
                &current,
                &updated,
            )?;
            Ok(updated)
        }
        LifecycleIssueAction::RecordTriage {
            priority,
            impact,
            reason,
        } => crate::development_lifecycle::triage::record(
            conn,
            &actor,
            &target.workspace_project_id,
            &current,
            expected,
            &priority,
            &impact,
            &reason,
        ),
        LifecycleIssueAction::Triage if status == "open" => {
            crate::development_lifecycle::triage::require_not_duplicate(
                conn,
                &target.workspace_project_id,
                &current,
            )?;
            core.update_issue(
                &actor,
                id,
                expected,
                &IssuePatch {
                    status: Some("triaged".into()),
                    ..Default::default()
                },
            )
        }
        LifecycleIssueAction::Start if matches!(status, "open" | "triaged") => core.update_issue(
            &actor,
            id,
            expected,
            &IssuePatch {
                status: Some("in_progress".into()),
                ..Default::default()
            },
        ),
        LifecycleIssueAction::Resolve { resolution }
            if bug && matches!(status, "open" | "triaged" | "in_progress") =>
        {
            core.resolve_bug(&actor, id, expected, &resolution)
        }
        LifecycleIssueAction::Resolve { resolution } if !bug => {
            core.resolve_issue(&actor, id, expected, &resolution)
        }
        LifecycleIssueAction::Reject { reason } => core.reject_issue(&actor, id, expected, &reason),
        LifecycleIssueAction::Reopen { reason } => core.reopen_issue(&actor, id, expected, &reason),
        LifecycleIssueAction::Duplicate {
            target: duplicate,
            expected_target_revision,
            reason,
        } => {
            if duplicate.kind != "issue"
                || duplicate.workspace_project_id != target.workspace_project_id
                || duplicate.planning_project_id != target.planning_project_id
            {
                return Err(AppError::Validation(
                    "重复目标必须是本项目同一计划内的需求或 Bug".into(),
                ));
            }
            let other = load_issue(conn, &duplicate.id)?;
            require_current_object(
                conn,
                &duplicate,
                &other.project_id,
                &other.status,
                other.revision,
                expected_target_revision,
            )?;
            core.mark_duplicate_issue(
                &actor,
                id,
                expected,
                &duplicate.id,
                expected_target_revision,
                &reason,
            )
        }
        LifecycleIssueAction::AttachEvidence {
            title,
            evidence_text,
        } => {
            let attached = core.attach_evidence_text(
                &actor,
                &current.project_id,
                &EvidenceInput {
                    subject_kind: "issue".into(),
                    subject_id: id.clone(),
                    kind: "test".into(),
                    title,
                    text: Some(evidence_text),
                    path: None,
                    mime: None,
                    meta: None,
                },
            )?;
            if crate::collab::issue::superseded_evidence(conn, &current)?.contains(&attached.id) {
                return Err(AppError::Validation(
                    "回归记录与上轮已验收的内容相同，请补充本轮测试版本、步骤或实际结果".into(),
                ));
            }
            Ok(current)
        }
        LifecycleIssueAction::Verify { evidence_id } if bug && status == "resolved" => {
            core.verify_bug(&actor, id, expected, &evidence_id)
        }
        _ => Err(AppError::Conflict("当前状态无法执行该操作".into())),
    }
}

#[tauri::command(rename_all = "camelCase")]
pub fn development_lifecycle_create_plan(
    db: State<'_, Arc<Db>>,
    target: LifecycleWriteRef,
    expected_revision: i64,
) -> AppResult<Plan> {
    db.with_transaction(|conn| {
        if target.kind != "issue" {
            return Err(AppError::Validation("请选择来源需求或 Bug".into()));
        }
        require_writable_plan(
            conn,
            &target.workspace_project_id,
            &target.planning_project_id,
        )?;
        let issue = load_issue(conn, &target.id)?;
        require_current_object(
            conn,
            &target,
            &issue.project_id,
            &issue.status,
            issue.revision,
            expected_revision,
        )?;
        Core::new(conn).create_plan_from_issue(&Actor::ui(), &target.id)
    })
}

#[tauri::command(rename_all = "camelCase")]
pub fn development_lifecycle_write_plan(
    db: State<'_, Arc<Db>>,
    target: LifecycleWriteRef,
    expected_revision: i64,
    action: LifecyclePlanAction,
) -> AppResult<Plan> {
    db.with_transaction(|conn| {
        if target.kind != "collab_plan" {
            return Err(AppError::Validation("此操作需要研发方案引用".into()));
        }
        require_writable_plan(
            conn,
            &target.workspace_project_id,
            &target.planning_project_id,
        )?;
        let id = &target.id;
        let current = load_plan(conn, id)?;
        require_current_object(
            conn,
            &target,
            &current.project_id,
            &current.status,
            current.revision,
            expected_revision,
        )?;
        let core = Core::new(conn);
        let actor = Actor::ui();
        match action {
            LifecyclePlanAction::Edit { patch } => {
                if !matches!(current.status.as_str(), "draft" | "changes_requested")
                    || patch.status.is_some()
                    || patch.review_note.is_some()
                {
                    return Err(AppError::Conflict(
                        "此处仅可编辑草稿或退回方案的内容与任务拆解".into(),
                    ));
                }
                core.update_plan(&actor, id, expected_revision, &patch)
            }
            LifecyclePlanAction::Submit => core.submit_plan(&actor, id, expected_revision),
            LifecyclePlanAction::Review { decision, note } => {
                core.review_plan(&actor, id, expected_revision, &decision, Some(&note))
            }
            LifecyclePlanAction::CreateTasks => Ok(core.create_tasks_from_plan(&actor, id)?.plan),
        }
    })
}
