//! Scoped desktop commands; the Planning and Task services own the actual writes.
use super::{detail, links::guard, scope, EntityRef, LifecycleRequest};
use crate::{
    collab::actor::Actor,
    commands::{planning, tasks},
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;
use tauri::State;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ItemWrite {
    Feature { patch: planning::FeaturePatch },
    Task { patch: TaskPatch },
    TaskStatus { status: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskPatch {
    title: Option<String>,
    description: Option<String>,
    priority: Option<u8>,
    #[serde(default, deserialize_with = "tasks::deserialize_optional_field")]
    due_at: Option<Option<String>>,
}

pub(super) fn task_has_writable_source(conn: &Connection, target: &EntityRef) -> AppResult<bool> {
    let valid = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_task_links WHERE project_id=?1 AND task_id=?2)
          OR EXISTS(SELECT 1 FROM task_plan_links l
           JOIN planning_milestones m ON m.id=l.phase_id OR m.id=l.milestone_id
           JOIN planning_projects p ON p.id=m.project_id
           WHERE l.project_id=?1 AND l.task_id=?2 AND p.workspace_project_id=?1 AND p.archived=0
             AND (?3 IS NULL OR p.id=?3))",
        params![
            target.workspace_project_id,
            target.id,
            target.planning_project_id
        ],
        |row| row.get(0),
    )?;
    Ok(valid)
}

pub fn write(db: &Db, target: &EntityRef, expected: &Value, action: ItemWrite) -> AppResult<()> {
    let checked = match &action {
        ItemWrite::Feature { patch } if target.kind == "feature" => super::completion::prepare(
            db,
            &target.id,
            patch.status.as_deref(),
            Some(&target.workspace_project_id),
        )?,
        _ => None,
    };
    db.with_transaction(|conn| {
        let root = &target.workspace_project_id;
        guard::root(conn, &Actor::ui(), root, true)?;
        if let Some(plan) = target.planning_project_id.as_deref() {
            guard::plan(conn, root, plan, true)?;
        }
        let scope = scope::resolve(
            conn,
            &LifecycleRequest {
                workspace_project_id: root.clone(),
                plan_scope: Some("history".into()),
                ..Default::default()
            },
        )?;
        let current = detail::project_item(conn, &scope, target, &crate::agents::now_iso())?.item;
        if current.archived {
            return Err(AppError::Forbidden("已归档工作项只能读取".into()));
        }
        if current.native_revision.as_ref() != Some(expected) {
            return Err(AppError::Conflict("工作项已变化，请读取最新版本".into()));
        }
        match (target.kind.as_str(), action) {
            ("feature", ItemWrite::Feature { mut patch }) => {
                patch.expected_revision = Some(
                    expected
                        .as_i64()
                        .ok_or_else(|| AppError::Validation("缺少功能修订号".into()))?,
                );
                // A same-status save must not advance completed_at.
                if patch.status.as_deref() == Some(current.native_status.value.as_str()) {
                    patch.status = None;
                }
                if patch.sort_order.is_some() {
                    return Err(AppError::Validation(
                        "不能在工作项详情中调整功能排序".into(),
                    ));
                }
                planning::update_feature_checked_tx(
                    conn,
                    target.id.clone(),
                    patch,
                    checked.as_ref(),
                )?;
            }
            ("task", ItemWrite::Task { patch }) => {
                if !task_has_writable_source(conn, target)? {
                    return Err(AppError::Forbidden("任务没有可写的项目归属".into()));
                }
                let task = tasks::get_task_in_conn(conn, &target.id)?;
                if patch.priority.is_some_and(|priority| priority > 3) {
                    return Err(AppError::Validation("任务优先级必须为 0–3".into()));
                }
                tasks::update_task_in_conn(
                    conn,
                    &target.id,
                    tasks::TaskInput {
                        title: patch.title.unwrap_or(task.title),
                        description: patch.description.unwrap_or(task.description),
                        priority: patch.priority,
                        due_at: patch.due_at,
                        ..Default::default()
                    },
                )?;
            }
            ("task", ItemWrite::TaskStatus { status }) => {
                if !task_has_writable_source(conn, target)? {
                    return Err(AppError::Forbidden("任务没有可写的项目归属".into()));
                }
                if !matches!(status.as_str(), "pending" | "completed") {
                    return Err(AppError::Validation("任务只支持待办和已完成".into()));
                }
                if status != current.native_status.value {
                    let task = tasks::get_task_in_conn(conn, &target.id)?;
                    let updated = tasks::toggle_task_in_conn(conn, &task, None)?;
                    // The native service can return the unchanged snapshot for an exhausted
                    // rule. Never report a successful occurrence completion in that case.
                    if task.status == "pending"
                        && task.recurrence.is_some()
                        && updated.due_at == task.due_at
                    {
                        return Err(AppError::Validation(
                            "当前重复期次未推进，请检查重复规则与结束日期".into(),
                        ));
                    }
                }
            }
            _ => return Err(AppError::Validation("工作项类型与操作不匹配".into())),
        }
        Ok(())
    })
}

#[tauri::command]
pub fn development_lifecycle_write_item(
    db: State<'_, Arc<Db>>,
    target: EntityRef,
    expected_revision: Value,
    action: ItemWrite,
) -> AppResult<()> {
    write(&db, &target, &expected_revision, action)
}
