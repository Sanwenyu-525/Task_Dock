use super::super::{detail, scope, types::*};
use crate::collab::actor::Actor;
use crate::error::{AppError, AppResult};
use rusqlite::{Connection, OptionalExtension};

pub(super) fn load(
    conn: &Connection,
    actor: &Actor,
    scope: &scope::Scope,
    entity: &EntityRef,
    observed: &str,
) -> AppResult<(WorkItem, String)> {
    if entity.kind != "visual" {
        let record = detail::project_item(conn, scope, entity, observed)?;
        let mut item = record.item;
        if !actor.allows(crate::collab::actor::Capability::IssuesWrite) {
            item.actions.clear();
        } else if !actor.allows(crate::collab::actor::Capability::PlansReview) {
            item.actions
                .retain(|action| !matches!(action.id.as_str(), "verify" | "review"));
        }
        return Ok((item, record.description));
    }
    actor.require(crate::collab::actor::Capability::VisualRead)?;
    let row:Option<(String,String,String,String,i64,String,String)>=conn.query_row(
        "SELECT project_id,title,status,description,revision,updated_at,workspace_project_id FROM collab_visual_docs WHERE id=?1",
        [&entity.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).optional()?;
    let (plan_id, title, status, description, revision, updated, mirror) =
        row.ok_or_else(|| AppError::NotFound("设计文档不存在".into()))?;
    if entity
        .planning_project_id
        .as_ref()
        .is_some_and(|id| id != &plan_id)
    {
        return Err(AppError::Forbidden("设计文档不属于引用计划".into()));
    }
    let archived = super::super::links::guard::plan(conn, &scope.root, &plan_id, false)?;
    if !mirror.is_empty() && mirror != scope.root {
        return Err(AppError::Forbidden("设计文档不属于该项目".into()));
    }
    let plan = scope.plans.iter().find(|p| p.id == plan_id);
    Ok((
        WorkItem {
            r#ref: EntityRef {
                workspace_project_id: scope.root.clone(),
                kind: "visual".into(),
                id: entity.id.clone(),
                planning_project_id: Some(plan_id),
            },
            display_kind: "visual".into(),
            title,
            native_status: NativeStatus {
                namespace: "visual".into(),
                label: match status.as_str() {
                    "draft" => "草稿",
                    "published" => "已发布",
                    "archived" => "已归档",
                    s => s,
                }
                .into(),
                value: status.clone(),
            },
            priority: None,
            native_revision: Some(revision.into()),
            due_at: None,
            archived: scope.read_only || archived || status == "archived",
            actions: Vec::new(),
            source: WorkItemSource {
                domain: "collab".into(),
                observed_at: observed.into(),
            },
            assignee: None,
            updated_at: updated,
            planning_project_title: plan.map(|p| p.title.clone()),
            requirement_trace: None,
        },
        description,
    ))
}
pub(super) fn matches(
    scope: &scope::Scope,
    request: &LifecycleRequest,
    item: &WorkItem,
    description: &str,
) -> bool {
    // project_item already applies selected-plan task membership in SQL.
    if item.r#ref.kind != "task"
        && !item
            .r#ref
            .planning_project_id
            .as_ref()
            .is_some_and(|p| scope.selected.contains(p))
    {
        return false;
    }
    if let Some(kind) = request.type_filter.as_deref().filter(|s| !s.is_empty()) {
        let actual = if item.r#ref.kind == "issue" {
            if item.display_kind == "bug" {
                "bug"
            } else {
                "requirement"
            }
        } else {
            item.r#ref.kind.as_str()
        };
        if kind != actual {
            return false;
        }
    }
    if let Some(query) = request
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let query = query.to_ascii_lowercase();
        if !item.title.to_ascii_lowercase().contains(&query)
            && !description.to_ascii_lowercase().contains(&query)
        {
            return false;
        }
    }
    if let Some(status) = request.status_filter.as_deref().filter(|s| !s.is_empty()) {
        if status != item.native_status.value
            && status
                != format!(
                    "{}:{}",
                    item.native_status.namespace, item.native_status.value
                )
        {
            return false;
        }
    }
    if let Some(priority) = request.priority_filter.as_deref().filter(|s| !s.is_empty()) {
        let Some(actual) = &item.priority else {
            return false;
        };
        let raw = actual
            .raw
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| actual.raw.to_string());
        if priority != raw && priority != format!("{}:{raw}", actual.namespace) {
            return false;
        }
    }
    true
}
