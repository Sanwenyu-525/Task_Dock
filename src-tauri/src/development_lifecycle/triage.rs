//! Explicit local triage and bounded history of actual disposition audit records.
use rusqlite::{params, Connection};

use super::{
    EntityRef, LifecycleTriageContext, LifecycleTriageEntry, LifecycleTriageHistory, WorkItem,
};
use crate::collab::{
    actor::{write_audit, Actor},
    model::{Issue, IssuePatch, MAX_DESCRIPTION, PRIORITIES},
    service::Core,
    util::{validate_enum, validate_text},
};
use crate::error::{AppError, AppResult};

const HISTORY_LIMIT: usize = 20;

/// Read current decision inputs from the same snapshot as the authorized detail.
pub(super) fn context(
    conn: &Connection,
    entity: &EntityRef,
) -> AppResult<Option<LifecycleTriageContext>> {
    if entity.kind != "issue" {
        return Ok(None);
    }
    let plan = entity
        .planning_project_id
        .as_deref()
        .ok_or_else(|| AppError::Validation("工作项缺少实际计划引用".into()))?;
    let context = conn.query_row(
        "SELECT i.impact,i.acceptance FROM collab_issues i
         JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
         WHERE i.id=?2 AND i.project_id=?3
           AND (i.workspace_project_id='' OR i.workspace_project_id=?1)",
        params![entity.workspace_project_id, entity.id, plan],
        |row| {
            Ok(LifecycleTriageContext {
                impact: row.get(0)?,
                acceptance: row.get(1)?,
            })
        },
    )?;
    Ok(Some(context))
}

/// Only detail projection performs this extra lookup, using its authorized ref.
pub(super) fn restrict_action(conn: &Connection, item: &mut WorkItem) -> AppResult<()> {
    if item.r#ref.kind != "issue" {
        return Ok(());
    }
    let Some(action) = item
        .actions
        .iter_mut()
        .find(|action| action.id == "triage" && action.enabled)
    else {
        return Ok(());
    };
    let plan = item
        .r#ref
        .planning_project_id
        .as_deref()
        .ok_or_else(|| AppError::Validation("工作项缺少实际计划引用".into()))?;
    let blocked = match super::sql::has_effective_duplicate(
        conn,
        &item.r#ref.workspace_project_id,
        plan,
        &item.r#ref.id,
    ) {
        Ok(true) => Some("DUPLICATE"),
        Ok(false) => None,
        Err(AppError::Db(_)) => Some("SOURCE_UNAVAILABLE"),
        Err(error) => return Err(error),
    };
    if let Some(reason) = blocked {
        action.enabled = false;
        action.reason_code = Some(reason.into());
    }
    Ok(())
}

pub(crate) fn require_not_duplicate(
    conn: &Connection,
    root: &str,
    current: &Issue,
) -> AppResult<()> {
    if super::sql::has_effective_duplicate(conn, root, &current.project_id, &current.id)? {
        return Err(AppError::Conflict(
            "该工作项已标记有效重复关系，不能采纳分诊".into(),
        ));
    }
    Ok(())
}

/// The caller has checked the exact root, plan, object and revision in its write
/// transaction; the normal Core update and explicit decision share that transaction.
#[allow(clippy::too_many_arguments)]
pub(crate) fn record(
    conn: &Connection,
    actor: &Actor,
    root: &str,
    current: &Issue,
    expected: i64,
    priority: &str,
    impact: &str,
    reason: &str,
) -> AppResult<Issue> {
    actor.require_review()?;
    if current.status != "open" {
        return Err(AppError::Conflict("仅待处理的工作项可以采纳分诊".into()));
    }
    let priority = validate_enum(priority, "优先级", PRIORITIES)?;
    let impact = validate_text(impact, "影响范围", MAX_DESCRIPTION, true)?;
    let reason = validate_text(reason, "采纳依据", MAX_DESCRIPTION, true)?;
    require_not_duplicate(conn, root, current)?;
    let updated = Core::new(conn).update_issue(
        actor,
        &current.id,
        expected,
        &IssuePatch {
            status: Some("triaged".into()),
            priority: Some(priority.clone()),
            impact: Some(impact.clone()),
            ..Default::default()
        },
    )?;
    write_audit(
        conn,
        &current.project_id,
        "issue",
        &current.id,
        "triage",
        actor,
        Some(current.revision),
        Some(updated.revision),
        serde_json::json!({
            "from":current.status,"to":updated.status,"reason":reason,
            "priorityBefore":current.priority,"priority":priority,"impact":impact,
            "grantsVerification":false
        }),
    )?;
    Ok(updated)
}

/// Only called after `project_item` authorizes the actual object reference.
pub(super) fn history(conn: &Connection, entity: &EntityRef) -> Option<LifecycleTriageHistory> {
    if entity.kind != "issue" {
        return None;
    }
    Some(
        read_history(conn, entity).unwrap_or_else(|_| LifecycleTriageHistory {
            state: "unavailable".into(),
            entries: Vec::new(),
            truncated: false,
        }),
    )
}

fn read_history(conn: &Connection, entity: &EntityRef) -> AppResult<LifecycleTriageHistory> {
    let plan = entity
        .planning_project_id
        .as_deref()
        .ok_or_else(|| AppError::Validation("工作项缺少实际计划引用".into()))?;
    let mut stmt = conn.prepare(
        "SELECT a.id,a.action,a.actor,a.created_at,a.detail_json
         FROM collab_audit a JOIN collab_issues i ON i.id=a.entity_id AND i.project_id=a.project_id
         JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
         WHERE a.entity_kind='issue' AND i.id=?2 AND i.project_id=?3
           AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
           AND a.action IN ('triage','reject','duplicate','reopen')
         ORDER BY a.created_at DESC,a.rowid DESC LIMIT ?4",
    )?;
    let rows = stmt.query_map(
        params![
            entity.workspace_project_id,
            entity.id,
            plan,
            HISTORY_LIMIT + 1
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        },
    )?;
    let mut entries = Vec::new();
    let mut truncated = false;
    for row in rows {
        let (id, action, actor, created_at, raw) = row?;
        if entries.len() == HISTORY_LIMIT {
            truncated = true;
            break;
        }
        let detail: serde_json::Value = serde_json::from_str(&raw)?;
        let reason = detail
            .get("reason")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| AppError::Validation("分诊记录缺少原始依据".into()))?
            .to_string();
        entries.push(LifecycleTriageEntry {
            id,
            priority: (action == "triage")
                .then(|| detail.get("priority").and_then(serde_json::Value::as_str))
                .flatten()
                .map(str::to_string),
            impact: (action == "triage")
                .then(|| detail.get("impact").and_then(serde_json::Value::as_str))
                .flatten()
                .map(str::to_string),
            action,
            reason,
            actor,
            created_at,
        });
    }
    Ok(LifecycleTriageHistory {
        state: "ready".into(),
        entries,
        truncated,
    })
}
