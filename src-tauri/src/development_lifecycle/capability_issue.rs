//! 「能力需求 → 研发需求」转需求入口（FLOW-03 方案 D 扩展）。
//!
//! 复用既有手工登记的查重预览与签名确认：创建需求与写入来源关系
//! （`collab_issue_capability_links`，关系固定 `sourced_from`）在同一事务内完成，
//! 任一步失败整体回滚。语义边界：
//! - 只把 `status='open'` 的能力需求转为非 Bug 的研发需求；已解决或已豁免的能力需求只能查看/解除历史关联；
//! - 不改写能力需求状态（何时标记 resolved 仍由人工决定），也不让需求状态自动回写能力需求。

use super::intake::{Intake, LifecycleIssueConfirmation, LifecycleIssuePreview};
use super::links::{self, guard};
use crate::collab::{
    actor::Actor,
    model::{IssueCreateResult, IssueInput},
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use chrono::Utc;
use rusqlite::{Connection, OptionalExtension};
use serde_json::json;
use std::sync::Arc;
use tauri::State;

const SOURCE_KIND: &str = "capability_requirement_issue";

struct SourceRequirement {
    name: String,
    revision: i64,
    status: String,
}

/// 归属与可写性检查：能力需求必须存在、属于当前项目；写侧要求项目可写且处于 `open`。
fn load_requirement(
    conn: &Connection,
    root: &str,
    requirement_id: &str,
    write: bool,
) -> AppResult<SourceRequirement> {
    guard::root(conn, &Actor::ui(), root, write)?;
    let row: Option<(String, String, i64, String)> = conn
        .query_row(
            "SELECT r.project_id,c.name,r.revision,r.status
             FROM project_capability_requirements r
             JOIN project_capabilities c ON c.id=r.capability_id
             WHERE r.id=?1",
            [requirement_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let (project_id, name, revision, status) =
        row.ok_or_else(|| AppError::NotFound("能力需求不存在".into()))?;
    if project_id != root {
        return Err(AppError::Forbidden("能力需求不属于该项目".into()));
    }
    if write && status != "open" {
        return Err(AppError::Validation(
            "只有未完成（open）的能力需求可以转为研发需求".into(),
        ));
    }
    Ok(SourceRequirement {
        name,
        revision,
        status,
    })
}

fn binding(
    root: &str,
    requirement_id: &str,
    input: &IssueInput,
    requirement: &SourceRequirement,
) -> AppResult<String> {
    if input.kind == "bug" {
        return Err(AppError::Validation(
            "能力需求只能转为需求，不能登记为 Bug".into(),
        ));
    }
    links::request_digest(&(
        SOURCE_KIND,
        root,
        requirement_id,
        &requirement.name,
        requirement.revision,
        &requirement.status,
    ))
}

fn require_manual_window<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) -> AppResult<()> {
    if !matches!(window.label(), "main" | "workspace") {
        return Err(AppError::Forbidden("手工登记只允许本机工作台".into()));
    }
    Ok(())
}

pub fn preview_capability_issue(
    db: &Db,
    root: &str,
    requirement_id: &str,
    plan: &str,
    input: &IssueInput,
) -> AppResult<LifecycleIssuePreview> {
    preview_from(db, root, requirement_id, plan, input, "workspace")
}

fn preview_from(
    db: &Db,
    root: &str,
    requirement_id: &str,
    plan: &str,
    input: &IssueInput,
    origin: &str,
) -> AppResult<LifecycleIssuePreview> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let requirement = load_requirement(&tx, root, requirement_id, true)?;
        let binding = binding(root, requirement_id, input, &requirement)?;
        let result = Intake {
            root,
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

fn create_from(
    db: &Db,
    root: &str,
    requirement_id: &str,
    plan: &str,
    input: &IssueInput,
    confirmation: &LifecycleIssueConfirmation,
    origin: &str,
) -> AppResult<IssueCreateResult> {
    db.with_transaction(|conn| {
        let requirement = load_requirement(conn, root, requirement_id, true)?;
        let binding = binding(root, requirement_id, input, &requirement)?;
        let created = Intake {
            root,
            plan,
            input,
            origin,
            binding: Some(&binding),
        }
        .create(conn, Some(confirmation), Utc::now)?;
        if created.issue.kind == "bug" {
            return Err(AppError::Validation(
                "能力需求只能转为需求，不能登记为 Bug".into(),
            ));
        }
        if !created.idempotent_replay {
            let request = links::LinkRequest {
                workspace_project_id: root.into(),
                issue_id: created.issue.id.clone(),
                target_kind: "capability".into(),
                target_id: requirement_id.into(),
                relation: "sourced_from".into(),
                expected_issue_revision: created.issue.revision,
                expected_target_revision: json!(requirement.revision),
                operation_id: uuid::Uuid::new_v4().to_string(),
            };
            links::insert_link(conn, &Actor::ui(), &request)?;
        }
        Ok(created)
    })
}

pub fn create_capability_issue(
    db: &Db,
    root: &str,
    requirement_id: &str,
    plan: &str,
    input: &IssueInput,
    confirmation: &LifecycleIssueConfirmation,
) -> AppResult<IssueCreateResult> {
    create_from(db, root, requirement_id, plan, input, confirmation, "workspace")
}

#[tauri::command]
pub async fn development_lifecycle_capability_issue_preview<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    requirement_id: String,
    planning_project_id: String,
    input: IssueInput,
) -> AppResult<LifecycleIssuePreview> {
    require_manual_window(&window)?;
    let origin = window.label().to_owned();
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        preview_from(
            &db,
            &workspace_project_id,
            &requirement_id,
            &planning_project_id,
            &input,
            &origin,
        )
    })
    .await
    .map_err(|_| AppError::Unavailable("能力需求转研发需求预览未完成".into()))?
}

#[tauri::command]
pub async fn development_lifecycle_capability_issue_create<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    requirement_id: String,
    planning_project_id: String,
    input: IssueInput,
    confirmation: LifecycleIssueConfirmation,
) -> AppResult<IssueCreateResult> {
    require_manual_window(&window)?;
    let origin = window.label().to_owned();
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        create_from(
            &db,
            &workspace_project_id,
            &requirement_id,
            &planning_project_id,
            &input,
            &confirmation,
            &origin,
        )
    })
    .await
    .map_err(|_| AppError::Unavailable("能力需求转研发需求创建未完成".into()))?
}