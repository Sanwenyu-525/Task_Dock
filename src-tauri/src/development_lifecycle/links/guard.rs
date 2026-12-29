use super::super::EntityRef;
use crate::collab::{
    actor::{assert_workspace_scope, conceal_object_existence, Actor, Capability},
    issue::load_issue,
    model::Issue,
};
use crate::commands::development_workspace::ensure_development_project;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

pub fn root(conn: &Connection, actor: &Actor, root: &str, write: bool) -> AppResult<()> {
    actor.require(if write {
        Capability::IssuesWrite
    } else {
        Capability::IssuesRead
    })?;
    conceal_object_existence(actor, assert_workspace_scope(conn, actor, root))?;
    ensure_development_project(conn, root, write)?;
    Ok(())
}
pub fn plan(conn: &Connection, root: &str, plan: &str, write: bool) -> AppResult<bool> {
    let archived: Option<bool> = conn
        .query_row(
            "SELECT archived FROM planning_projects WHERE id=?1 AND workspace_project_id=?2",
            params![plan, root],
            |r| r.get(0),
        )
        .optional()?;
    let archived = archived.ok_or_else(|| AppError::Forbidden("对象不属于该项目".into()))?;
    if write && archived {
        return Err(AppError::Forbidden("归档计划只能读取".into()));
    }
    Ok(archived)
}
pub fn issue(
    conn: &Connection,
    root: &str,
    id: &str,
    expected: Option<i64>,
    write: bool,
) -> AppResult<Issue> {
    let issue = load_issue(conn, id)?;
    plan(conn, root, &issue.project_id, write)?;
    let compatible: bool = conn.query_row(
        "SELECT workspace_project_id='' OR workspace_project_id=?2 FROM collab_issues WHERE id=?1",
        params![id, root],
        |r| r.get(0),
    )?;
    if !compatible {
        return Err(AppError::Forbidden("对象不属于该项目".into()));
    }
    if write && issue.status == "archived" {
        return Err(AppError::Forbidden("归档工作项只能读取".into()));
    }
    if expected.is_some_and(|r| r != issue.revision) {
        return Err(AppError::Conflict("工作项已改变，请刷新后重试".into()));
    }
    Ok(issue)
}
pub fn target(
    conn: &Connection,
    root: &str,
    kind: &str,
    id: &str,
    expected: Option<&Value>,
    write: bool,
) -> AppResult<EntityRef> {
    let planning_project_id = match kind {
        "feature" => {
            let row: Option<(String, i64)> = conn
                .query_row(
                    "SELECT project_id,revision FROM planning_features WHERE id=?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (plan_id, rev) = row.ok_or_else(|| AppError::NotFound("功能不存在".into()))?;
            plan(conn, root, &plan_id, write)?;
            if expected.is_some_and(|value| value.as_i64() != Some(rev)) {
                return Err(AppError::Conflict("功能已改变，请刷新后重试".into()));
            }
            Some(plan_id)
        }
        "task" => {
            let row: Option<String> = conn
                .query_row("SELECT updated_at FROM tasks WHERE id=?1", [id], |r| {
                    r.get(0)
                })
                .optional()?;
            let revision = row.ok_or_else(|| AppError::NotFound("任务不存在".into()))?;
            let belongs:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM workspace_task_links WHERE project_id=?1 AND task_id=?2)
                OR EXISTS(SELECT 1 FROM task_plan_links WHERE project_id=?1 AND task_id=?2)",params![root,id],|r|r.get(0))?;
            if !belongs {
                return Err(AppError::Forbidden("任务没有该项目的有效归属".into()));
            }
            if expected.is_some_and(|value| value.as_str() != Some(revision.as_str())) {
                return Err(AppError::Conflict("任务已改变，请刷新后重试".into()));
            }
            None
        }
        "item" => {
            let row: Option<(String, String, String)> = conn
                .query_row(
                    "SELECT project_id,updated_at,status FROM workspace_items WHERE id=?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let (project_id, revision, status) =
                row.ok_or_else(|| AppError::NotFound("开发事项不存在".into()))?;
            if project_id != root {
                return Err(AppError::Forbidden("开发事项不属于该项目".into()));
            }
            if write && status == "archived" {
                return Err(AppError::Forbidden("归档事项只能读取".into()));
            }
            if expected.is_some_and(|value| value.as_str() != Some(revision.as_str())) {
                return Err(AppError::Conflict("开发事项已改变，请刷新后重试".into()));
            }
            None
        }
        "capability" => {
            let row: Option<(String, i64)> = conn
                .query_row(
                    "SELECT project_id,revision FROM project_capability_requirements WHERE id=?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (project_id, revision) =
                row.ok_or_else(|| AppError::NotFound("能力需求不存在".into()))?;
            if project_id != root {
                return Err(AppError::Forbidden("能力需求不属于该项目".into()));
            }
            if expected.is_some_and(|value| value.as_i64() != Some(revision)) {
                return Err(AppError::Conflict("能力需求已改变，请刷新后重试".into()));
            }
            // 能力需求不属于任何计划：与开发事项一样，planning_project_id 恒为 NULL。
            None
        }
        _ => {
            return Err(AppError::Validation(
                "关联目标仅支持功能、任务、开发事项或能力需求".into(),
            ))
        }
    };
    Ok(EntityRef {
        workspace_project_id: root.into(),
        kind: kind.into(),
        id: id.into(),
        planning_project_id,
    })
}
/// For new Development Space task relationships only. Reuse the same root-level
/// writable source as item editing, without turning historical reads or unlink
/// into task writes. The caller already validates the issue/feature and task.
pub(crate) fn require_new_task_relation_source(
    conn: &Connection,
    root: &str,
    task: &str,
) -> AppResult<()> {
    let target = EntityRef {
        workspace_project_id: root.into(),
        kind: "task".into(),
        id: task.into(),
        planning_project_id: None,
    };
    if !super::super::item_write::task_has_writable_source(conn, &target)? {
        return Err(AppError::Forbidden("任务没有可写的项目归属，不能新增研发关系".into()));
    }
    Ok(())
}

pub fn relation(issue: &Issue, kind: &str, relation: &str) -> AppResult<()> {
    let allowed = match (issue.kind == "bug", kind) {
        (true, "feature") => "affects",
        (false, "feature") => "implemented_by",
        (true, "task") => "fixed_by",
        (false, "task") => "handled_by",
        // 事项只作跟进容器：需求与 Bug 用同一关系，避免再分叉出「修复事项」这类没有写侧支持的语义。
        (_, "item") => "tracked_by",
        // 能力需求只作来源：需求与 Bug 都可登记「源自某项能力需求」，不引入反向维护关系。
        (_, "capability") => "sourced_from",
        _ => "",
    };
    if relation != allowed {
        return Err(AppError::Validation(
            "关系类型与需求/Bug 或目标类型不兼容".into(),
        ));
    }
    Ok(())
}
