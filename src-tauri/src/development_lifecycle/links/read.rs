use super::super::EntityRef;
use super::{guard, LifecycleLink, LinksPage, LinksRequest};
use crate::collab::actor::Actor;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};

const SELECT: &str = "SELECT l.id,l.workspace_project_id,l.issue_id,i.project_id,l.feature_id,f.project_id,l.relation,l.created_by,l.created_at,'feature'
 FROM collab_issue_feature_links l JOIN collab_issues i ON i.id=l.issue_id
 JOIN planning_features f ON f.id=l.feature_id
 JOIN planning_projects ip ON ip.id=i.project_id JOIN planning_projects fp ON fp.id=f.project_id
 WHERE l.workspace_project_id=?1 AND ip.workspace_project_id=?1 AND fp.workspace_project_id=?1
 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)";
const TASK_SELECT: &str = "SELECT l.id,l.workspace_project_id,l.issue_id,i.project_id,l.task_id,NULL,l.relation,l.created_by,l.created_at,'task'
 FROM collab_issue_task_links l JOIN collab_issues i ON i.id=l.issue_id JOIN tasks t ON t.id=l.task_id
 JOIN planning_projects ip ON ip.id=i.project_id WHERE l.workspace_project_id=?1 AND ip.workspace_project_id=?1
 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
 AND (EXISTS(SELECT 1 FROM workspace_task_links s WHERE s.project_id=?1 AND s.task_id=t.id)
 OR EXISTS(SELECT 1 FROM task_plan_links s WHERE s.project_id=?1 AND s.task_id=t.id))";
/// 开发事项不是计划内对象：`planning_project_id` 恒为 NULL，用项目根直接限定归属。
const ITEM_SELECT: &str = "SELECT l.id,l.workspace_project_id,l.issue_id,i.project_id,l.item_id,NULL,l.relation,l.created_by,l.created_at,'item'
 FROM collab_issue_item_links l JOIN collab_issues i ON i.id=l.issue_id JOIN workspace_items t ON t.id=l.item_id
 JOIN planning_projects ip ON ip.id=i.project_id WHERE l.workspace_project_id=?1 AND ip.workspace_project_id=?1
 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
 AND t.project_id=?1";

/// 能力需求不是计划内对象：`planning_project_id` 恒为 NULL，按项目根限定归属。
const CAPABILITY_SELECT: &str = "SELECT l.id,l.workspace_project_id,l.issue_id,i.project_id,l.capability_requirement_id,NULL,l.relation,l.created_by,l.created_at,'capability'
 FROM collab_issue_capability_links l JOIN collab_issues i ON i.id=l.issue_id
 JOIN project_capability_requirements r ON r.id=l.capability_requirement_id
 JOIN planning_projects ip ON ip.id=i.project_id WHERE l.workspace_project_id=?1 AND ip.workspace_project_id=?1
 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
 AND r.project_id=?1";

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<LifecycleLink> {
    let root: String = r.get(1)?;
    Ok(LifecycleLink {
        id: r.get(0)?,
        workspace_project_id: root.clone(),
        issue: EntityRef {
            workspace_project_id: root.clone(),
            kind: "issue".into(),
            id: r.get(2)?,
            planning_project_id: Some(r.get(3)?),
        },
        target: EntityRef {
            workspace_project_id: root,
            kind: r.get(9)?,
            id: r.get(4)?,
            planning_project_id: r.get(5)?,
        },
        relation: r.get(6)?,
        created_by: r.get(7)?,
        created_at: r.get(8)?,
    })
}
pub(super) fn load(conn: &Connection, root: &str, id: &str) -> AppResult<LifecycleLink> {
    let sql = format!("{SELECT} AND l.id=?2 UNION ALL {TASK_SELECT} AND l.id=?2 UNION ALL {ITEM_SELECT} AND l.id=?2 UNION ALL {CAPABILITY_SELECT} AND l.id=?2");
    conn.query_row(&sql, params![root, id], row)
        .optional()?
        .ok_or_else(|| AppError::NotFound("关系不存在或不属于该项目".into()))
}
pub fn list_in_conn(
    conn: &Connection,
    actor: &Actor,
    request: &LinksRequest,
) -> AppResult<LinksPage> {
    let entity = &request.r#ref;
    guard::root(conn, actor, &entity.workspace_project_id, false)?;
    if let Some(plan_id) = &entity.planning_project_id {
        guard::plan(conn, &entity.workspace_project_id, plan_id, false)?;
    }
    match entity.kind.as_str() {
        "issue" => {
            let current =
                guard::issue(conn, &entity.workspace_project_id, &entity.id, None, false)?;
            if entity
                .planning_project_id
                .as_deref()
                .is_some_and(|p| p != current.project_id)
            {
                return Err(AppError::Forbidden("引用计划不属于此对象".into()));
            }
        }
        "feature" | "task" | "item" | "capability" => {
            let target = guard::target(
                conn,
                &entity.workspace_project_id,
                &entity.kind,
                &entity.id,
                None,
                false,
            )?;
            if entity.kind == "feature"
                && entity.planning_project_id.is_some()
                && entity.planning_project_id != target.planning_project_id
            {
                return Err(AppError::Forbidden("引用计划不属于此对象".into()));
            }
        }
        _ => {
            return Err(AppError::Validation(
                "关系读取仅支持需求、功能、任务、开发事项或能力需求".into(),
            ))
        }
    }
    let (f, t, i, c) = match entity.kind.as_str() {
        "issue" => ("l.issue_id", "l.issue_id", "l.issue_id", "l.issue_id"),
        "feature" => ("l.feature_id", "''", "''", "''"),
        "task" => ("''", "l.task_id", "''", "''"),
        "item" => ("''", "''", "l.item_id", "''"),
        _ => ("''", "''", "''", "l.capability_requirement_id"),
    };
    let limit = request.limit.unwrap_or(100).clamp(1, 200);
    let sql=format!("SELECT * FROM ({SELECT} AND {f}=?2 UNION ALL {TASK_SELECT} AND {t}=?2 UNION ALL {ITEM_SELECT} AND {i}=?2 UNION ALL {CAPABILITY_SELECT} AND {c}=?2) ORDER BY 1 LIMIT ?3");
    let mut stmt = conn.prepare(&sql)?;
    let mut links = stmt
        .query_map(
            params![entity.workspace_project_id, entity.id, (limit + 1) as i64],
            row,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    let truncated = links.len() > limit;
    links.truncate(limit);
    Ok(LinksPage { links, truncated })
}
