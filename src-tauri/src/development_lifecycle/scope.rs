use super::types::*;
use crate::collab::actor::{assert_workspace_scope, Actor};
use crate::commands::development_workspace::ensure_development_project;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};

pub(super) struct Scope {
    pub root: String,
    pub read_only: bool,
    pub plans: Vec<LifecyclePlan>,
    pub selected: Vec<String>,
    pub restrict_tasks_to_plans: bool,
}

pub(super) fn resolve(conn: &Connection, request: &LifecycleRequest) -> AppResult<Scope> {
    let root = request.workspace_project_id.trim();
    if root.is_empty() || root.len() > 200 {
        return Err(AppError::Validation("项目标识不能为空或过长".into()));
    }
    assert_workspace_scope(conn, &Actor::ui(), root)?;
    let (_, status) = ensure_development_project(conn, root, false)?;
    let plan_scope = request.plan_scope.as_deref().unwrap_or("project");
    if !matches!(plan_scope, "project" | "current" | "history") {
        return Err(AppError::Validation("不支持的计划范围".into()));
    }
    let active: Option<String> = conn.query_row(
        "SELECT active_plan_id FROM workspace_projects WHERE id=?1",
        [root],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, name, archived FROM planning_projects
         WHERE workspace_project_id=?1 ORDER BY archived, created_at, id",
    )?;
    let plans = stmt
        .query_map([root], |row| {
            let id: String = row.get(0)?;
            let is_active = active.as_deref() == Some(id.as_str());
            Ok(LifecyclePlan {
                id,
                title: row.get(1)?,
                archived: row.get::<_, i64>(2)? != 0,
                active: is_active,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(active) = active.as_deref().filter(|id| !id.is_empty()) {
        if !plans.iter().any(|plan| plan.id == active) {
            return Err(AppError::Conflict(
                "当前计划不属于该项目，请先修复项目结构".into(),
            ));
        }
    }
    let explicit = request
        .planning_project_id
        .as_deref()
        .filter(|id| !id.is_empty());
    if let Some(id) = explicit {
        if !plans.iter().any(|plan| plan.id == id) {
            return Err(AppError::Forbidden("所选计划不属于该项目".into()));
        }
    }
    let selected = plans
        .iter()
        .filter(|plan| match explicit {
            Some(id) => plan.id == id,
            None => match plan_scope {
                "history" => true,
                "current" => active.as_deref() == Some(plan.id.as_str()) && !plan.archived,
                _ => !plan.archived,
            },
        })
        .map(|plan| plan.id.clone())
        .collect();
    Ok(Scope {
        root: root.into(),
        read_only: status != "active",
        plans,
        selected,
        restrict_tasks_to_plans: explicit.is_some() || plan_scope == "current",
    })
}

pub(super) fn assert_ref_plan(
    conn: &Connection,
    scope: &Scope,
    entity: &EntityRef,
) -> AppResult<()> {
    if let Some(plan_id) = &entity.planning_project_id {
        let owner: Option<String> = conn
            .query_row(
                "SELECT workspace_project_id FROM planning_projects WHERE id=?1",
                params![plan_id],
                |row| row.get(0),
            )
            .optional()?;
        if owner.as_deref() != Some(scope.root.as_str()) {
            return Err(AppError::Forbidden("对象计划不属于该项目".into()));
        }
    }
    Ok(())
}
