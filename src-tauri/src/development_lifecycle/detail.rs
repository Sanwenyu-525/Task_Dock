use super::{projection, query, scope, sql, types::*};
use crate::error::{AppError, AppResult};
use rusqlite::{types::Value, Connection, OptionalExtension};

const RELATIONS: &str = r#"
, relation_refs AS (
  SELECT CASE l.target_kind WHEN 'plan' THEN 'collab_plan' ELSE 'issue' END AS kind,
    l.target_id AS id,
    CASE WHEN l.target_kind='plan' AND l.relation='related' THEN 'issue_plan' ELSE l.relation END AS relation
    FROM collab_issue_links l
    WHERE ?4='issue' AND l.issue_id=?5
  UNION SELECT 'issue', l.issue_id, 'reverse:'||l.relation FROM collab_issue_links l
    WHERE ?4='issue' AND l.target_kind='issue' AND l.target_id=?5
  UNION SELECT 'collab_plan', c.id, 'issue_plan' FROM collab_plans c
    WHERE ?4='issue' AND c.issue_id=?5
  UNION SELECT 'issue', c.issue_id, 'plan_issue' FROM collab_plans c
    WHERE ?4='collab_plan' AND c.id=?5 AND c.issue_id IS NOT NULL
  UNION SELECT CASE l.target_kind WHEN 'issue' THEN 'issue' WHEN 'feature' THEN 'feature' ELSE 'task' END,
    l.target_id, CASE l.target_kind WHEN 'task' THEN 'plan_task' WHEN 'issue' THEN 'plan_issue' ELSE 'related' END
    FROM collab_plan_links l WHERE ?4='collab_plan' AND l.plan_id=?5
    AND l.target_kind IN ('issue','feature','task')
  UNION SELECT 'collab_plan', l.plan_id,
    CASE l.target_kind WHEN 'task' THEN 'task_plan' WHEN 'issue' THEN 'issue_plan' ELSE 'related' END
    FROM collab_plan_links l WHERE l.target_id=?5
    AND ((?4='issue' AND l.target_kind='issue') OR (?4='feature' AND l.target_kind='feature')
      OR (?4='task' AND l.target_kind='task'))
  UNION SELECT 'task', l.task_id, l.relation FROM planning_feature_task_links l
    WHERE ?4='feature' AND l.feature_id=?5 AND l.workspace_project_id=?1
  UNION SELECT 'feature', l.feature_id, l.relation FROM planning_feature_task_links l
    WHERE ?4='task' AND l.task_id=?5 AND l.workspace_project_id=?1
)
"#;

fn origin(conn: &Connection, entity: &EntityRef) -> AppResult<Option<LifecycleOrigin>> {
    if entity.kind != "issue" {
        return Ok(None);
    }
    let Some(plan_id) = &entity.planning_project_id else {
        return Ok(None);
    };
    let values = rusqlite::params![entity.workspace_project_id, entity.id, plan_id];
    // Feedback has its own immutable release identity; both its stored plan and
    // the Issue's actual plan must still match this already-authorized object.
    let release = conn
        .query_row(
            "SELECT r.release_id,v.version,r.problem,r.cause,r.action
         FROM development_release_retros r JOIN development_releases v ON v.id=r.release_id
         JOIN collab_issues i ON i.id=r.issue_id AND i.project_id=r.planning_project_id
         JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
         WHERE v.workspace_project_id=?1 AND i.id=?2 AND i.project_id=?3
           AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
         ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1",
            values,
            |row| {
                Ok(LifecycleOrigin::Release {
                    release_id: row.get(0)?,
                    version: row.get(1)?,
                    problem: row.get(2)?,
                    cause: row.get(3)?,
                    action: row.get(4)?,
                })
            },
        )
        .optional()?;
    if release.is_some() {
        return Ok(release);
    }
    let imported: Option<(String,i64,String)> = conn.query_row(
        "SELECT m.source,m.original_index,m.original_text FROM development_lifecycle_import_items m
         JOIN collab_issues i ON i.id=m.issue_id
         JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
         WHERE m.workspace_project_id=?1 AND i.id=?2 AND i.project_id=?3
           AND (i.workspace_project_id='' OR i.workspace_project_id=?1) AND m.original_index>=0
         ORDER BY m.created_at DESC,m.rowid DESC LIMIT 1", values,
        |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    ).optional()?;
    // Current text/JSON import indexes are zero-based. Never emit a fabricated
    // zero/negative line for malformed legacy metadata.
    Ok(imported.and_then(|(source, index, original_text)| {
        index.checked_add(1).map(|line| LifecycleOrigin::Import {
            source,
            line,
            original_text,
        })
    }))
}

/// A single authorized projection, without relations or provenance lookups.
/// Graph reads share this path so object references retain the detail guards.
pub(super) fn project_item(
    conn: &Connection,
    scope: &scope::Scope,
    entity: &EntityRef,
    observed_at: &str,
) -> AppResult<projection::ItemRow> {
    if entity.id.is_empty()
        || entity.id.len() > 200
        || !matches!(
            entity.kind.as_str(),
            "issue" | "feature" | "task" | "collab_plan"
        )
    {
        return Err(AppError::Validation("无效的工作项引用".into()));
    }
    if entity.workspace_project_id != scope.root {
        return Err(AppError::Forbidden("工作项不属于该项目".into()));
    }
    scope::assert_ref_plan(conn, scope, entity)?;
    let mut values = query::base_values(scope)?;
    // A root-context task with an actual writable source stays a project task.
    // A history-only relationship must not reclassify it as an archived task.
    // Explicit and already-restricted plan scopes preserve their original domain.
    if entity.kind == "task"
        && entity.planning_project_id.is_none()
        && !scope.restrict_tasks_to_plans
        && !scope.read_only
    {
        let active = scope
            .selected
            .iter()
            .filter(|id| scope.plans.iter().any(|plan| &plan.id == *id && !plan.archived))
            .collect::<Vec<_>>();
        if active.len() != scope.selected.len()
            && super::item_write::task_has_writable_source(conn, entity)?
        {
            values[1] = serde_json::to_string(&active)?.into();
        }
    }
    values.extend([
        Value::from(entity.kind.clone()),
        Value::from(entity.id.clone()),
    ]);
    let item_sql = format!(
        "{} SELECT {} FROM work_items WHERE kind=?4 AND id=?5",
        sql::for_sources(&[entity.kind.as_str()]),
        sql::COLUMNS
    );
    let record = conn
        .prepare_cached(&item_sql)?
        .query_row(rusqlite::params_from_iter(values.iter()), |row| {
            projection::map_row(row, scope, observed_at)
        })
        .optional()?
        .ok_or_else(|| AppError::NotFound("工作项不存在或不属于该项目".into()))?;
    if let Some(plan_id) = &entity.planning_project_id {
        let valid = if entity.kind == "task" {
            let check = format!(
                "{} SELECT EXISTS(SELECT 1 FROM task_memberships WHERE task_id=?5 AND plan_id=?6)",
                sql::WORK_ITEMS
            );
            let mut check_values = values.clone();
            check_values.push(plan_id.clone().into());
            conn.prepare_cached(&check)?
                .query_row(rusqlite::params_from_iter(check_values.iter()), |row| {
                    row.get::<_, bool>(0)
                })?
        } else {
            record.item.r#ref.planning_project_id.as_deref() == Some(plan_id.as_str())
        };
        if !valid {
            return Err(AppError::Forbidden("工作项不属于所选计划".into()));
        }
    }
    Ok(record)
}

pub(super) fn get_object(
    conn: &Connection,
    request: &LifecycleObjectRequest,
) -> AppResult<LifecycleDetail> {
    let entity = &request.r#ref;
    let scope = scope::resolve(
        conn,
        &LifecycleRequest {
            workspace_project_id: entity.workspace_project_id.clone(),
            plan_scope: Some("history".into()),
            ..Default::default()
        },
    )?;
    let mut record = project_item(conn, &scope, entity, &chrono::Utc::now().to_rfc3339())?;
    // Retain an explicit, validated Task plan context: the same global task may
    // also belong to another active plan or have a workspace-level link.
    if entity.kind == "task" {
        if let Some(plan_id) = &entity.planning_project_id {
            record.item.r#ref.planning_project_id = Some(plan_id.clone());
            record.item.archived |= super::links::guard::plan(conn, &scope.root, plan_id, false)?;
            if record.item.archived {
                record.item.actions.clear();
            }
        }
    }
    let formal_task = entity.kind == "task" && super::has_formal_task_link(conn, &record.item.r#ref)?;
    let fields = match record.item.r#ref.kind.as_str() {
        "feature" => {
            let feature = crate::commands::planning::load_feature_tx(conn, &entity.id)?;
            let mut options = conn.prepare(
                "SELECT id,name,kind FROM planning_milestones
                 WHERE project_id=?1 ORDER BY sort_order,id",
            )?;
            let milestones = options
                .query_map([&feature.project_id], |row| Ok(LifecycleMilestoneOption {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    kind: row.get(2)?,
                }))?
                .collect::<Result<Vec<_>, _>>()?;
            Some(LifecycleItemFields::Feature {
                acceptance_criteria: feature.acceptance_criteria,
                milestone_id: feature.milestone_id,
                milestones,
            })
        }
        "task" => {
            let target = &record.item.r#ref;
            let mut task = crate::commands::tasks::get_task_in_conn(conn, &entity.id)?;
            let project_agent_count = if formal_task {
                crate::commands::context::count_lifecycle_task_agents(conn, target)?
            } else {
                0
            };
            task.linked_agents = project_agent_count;
            Some(LifecycleItemFields::Task {
                task: Box::new(task),
                writable_source: super::item_write::task_has_writable_source(conn, target)?,
                project_agent_count,
            })
        }
        _ => None,
    };
    super::triage::restrict_action(conn, &mut record.item)?;
    super::requirement_trace::attach(conn, &scope.root, std::slice::from_mut(&mut record.item))?;
    let (relations, relations_truncated, relations_unavailable) =
        match relations(conn, &scope, &record.item.r#ref, formal_task) {
            Ok((relations, truncated)) => (relations, truncated, false),
            Err(AppError::Db(_)) => (Vec::new(), false, true),
            Err(error) => return Err(error),
        };
    Ok(LifecycleDetail {
        fields,
        origin: origin(conn, &record.item.r#ref)?,
        triage_history: super::triage::history(conn, &record.item.r#ref),
        triage_context: super::triage::context(conn, &record.item.r#ref)?,
        item: record.item,
        description: record.description,
        relations,
        relations_truncated,
        relations_unavailable,
    })
}

fn relations(
    conn: &Connection,
    scope: &scope::Scope,
    entity: &EntityRef,
    formal_task: bool,
) -> AppResult<(Vec<LifecycleRelation>, bool)> {
    let mut values = query::base_values(scope)?;
    values.extend([
        Value::from(entity.kind.clone()),
        Value::from(entity.id.clone()),
    ]);
    let relation_sql = format!(
        "{} {} SELECT w.kind,w.id,w.plan_id,w.title,r.relation FROM work_items w
         JOIN relation_refs r ON r.kind=w.kind AND r.id=w.id
         ORDER BY w.kind,w.id,r.relation LIMIT 201",
        sql::WORK_ITEMS,
        RELATIONS
    );
    let mut stmt = conn.prepare(&relation_sql)?;
    let mut relations = stmt
        .query_map(rusqlite::params_from_iter(values.iter()), |row| {
            Ok(LifecycleRelation {
                r#ref: EntityRef {
                    workspace_project_id: scope.root.clone(),
                    kind: row.get(0)?,
                    id: row.get(1)?,
                    planning_project_id: row.get(2)?,
                },
                title: row.get(3)?,
                relation: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut relations_truncated = relations.len() > 200;
    relations.truncate(200);
    // Typed links are read only here. Weak Task references remain readable in
    // lifecycle detail, but do not qualify for the typed relationship service.
    if matches!(entity.kind.as_str(), "issue" | "feature") || formal_task {
        let linked = super::links::list_in_conn(
            conn,
            &crate::collab::actor::Actor::ui(),
            &super::links::LinksRequest {
                r#ref: entity.clone(),
                limit: Some(200),
            },
        )?;
        relations_truncated |= linked.truncated;
        for link in linked.links {
            let (other, relation) = if entity.kind == "issue" {
                (link.target, link.relation)
            } else {
                (link.issue, format!("reverse:{}", link.relation))
            };
            let title_sql = match other.kind.as_str() {
                "issue" => "SELECT title FROM collab_issues WHERE id=?1",
                "feature" => "SELECT title FROM planning_features WHERE id=?1",
                "item" => "SELECT title FROM workspace_items WHERE id=?1",
                "capability" => "SELECT c.name FROM project_capability_requirements r JOIN project_capabilities c ON c.id=r.capability_id WHERE r.id=?1",
                _ => "SELECT title FROM tasks WHERE id=?1",
            };
            let title: String = conn.query_row(title_sql, [&other.id], |row| row.get(0))?;
            relations.push(LifecycleRelation {
                r#ref: other,
                title,
                relation,
            });
        }
        if relations.len() > 200 {
            relations_truncated = true;
            relations.truncate(200);
        }
    }
    Ok((relations, relations_truncated))
}
