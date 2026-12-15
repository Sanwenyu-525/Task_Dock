//! Narrow Agent projections of existing lifecycle facts. Never return local paths or approval tools.
use super::{
    evidence,
    links::{self, guard},
    quality,
};
use crate::{
    collab::actor::{conceal_object_existence, Actor},
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

pub(crate) fn authorize_link(
    conn: &Connection,
    actor: &Actor,
    root: &str,
    plan: &str,
    issue: &str,
    kind: &str,
    target: &str,
) -> AppResult<()> {
    conceal_object_existence(
        actor,
        (|| {
            guard::root(conn, actor, root, true)?;
            guard::plan(conn, root, plan, true)?;
            if guard::issue(conn, root, issue, None, true)?.project_id != plan {
                return Err(AppError::Forbidden("需求不属于所选计划".into()));
            }
            guard::target(conn, root, kind, target, None, true)?;
            if kind == "task"
                && !super::item_write::task_has_writable_source(
                    conn,
                    &super::EntityRef {
                        workspace_project_id: root.into(),
                        kind: kind.into(),
                        id: target.into(),
                        planning_project_id: None,
                    },
                )?
            {
                return Err(AppError::Forbidden("任务没有当前项目的可写归属".into()));
            }
            Ok(())
        })(),
    )
}

pub(crate) fn link(
    conn: &Connection,
    actor: &Actor,
    planning_id: &str,
    req: &links::LinkRequest,
) -> AppResult<links::LinkResult> {
    authorize_link(
        conn,
        actor,
        &req.workspace_project_id,
        planning_id,
        &req.issue_id,
        &req.target_kind,
        &req.target_id,
    )?;
    conceal_object_existence(actor, links::link_in_conn(conn, actor, req))
}

pub(crate) fn feature(
    db: &Db,
    actor: &Actor,
    root: &str,
    plan: &str,
    id: &str,
    include_evidence: bool,
) -> AppResult<Value> {
    let mut result = conceal_object_existence(
        actor,
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            guard::root(&tx, actor, root, false)?;
            guard::plan(&tx, root, plan, false)?;
            let owner = guard::target(&tx, root, "feature", id, None, false)?;
            if owner.planning_project_id.as_deref() != Some(plan) {
                return Err(AppError::Forbidden("功能不属于所选计划".into()));
            }
            let result = quality::read_in_conn(&tx, root, id)?;
            tx.commit()?;
            Ok(result)
        }),
    )?;
    if include_evidence {
        evidence::inspect(&mut result.evidence)?;
        return Ok(json!({
            "featureId": id, "truncated": result.truncated, "unavailableSources": result.unavailable_sources,
            "items": result.evidence.iter().map(|entry| json!({
                "kind":entry.kind, "id":entry.id, "title":entry.title,
                "subjectId":entry.subject_id, "recordedAt":entry.at, "available":entry.available
            })).collect::<Vec<_>>()
        }));
    }
    quality::recheck_current(db, root, &mut result, &mut Default::default());
    let latest = result.history.first().map(|review| json!({
        "id":review.id, "current":review.current, "recordedAt":review.at, "featureRevision":review.feature_revision,
        "results":review.results.iter().map(|saved| json!({
            "criterion":saved.result.criterion, "verdict":saved.result.verdict
        })).collect::<Vec<_>>()
    }));
    Ok(
        json!({"featureId":id,"revision":result.revision, "latestHumanReview":latest, "readOnly":result.read_only}),
    )
}

pub(crate) fn releases(db: &Db, actor: &Actor, root: &str) -> AppResult<Value> {
    conceal_object_existence(
        actor,
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            guard::root(&tx, actor, root, false)?;
            let result = super::releases::agent_summary(&tx, root)?;
            tx.commit()?;
            Ok(result)
        }),
    )
}

pub(super) fn release_events(
    conn: &Connection,
    root: &str,
    release_id: &str,
) -> AppResult<(Vec<Value>, bool)> {
    let mut stmt = conn.prepare(
        "SELECT e.kind,e.target,e.method,e.created_at FROM development_release_events e
          JOIN development_releases r ON r.id=e.release_id
          WHERE r.workspace_project_id=?1 AND r.id=?2
          ORDER BY e.created_at DESC,e.rowid DESC LIMIT 101",
    )?;
    let mut rows = stmt
        .query_map(params![root, release_id], |row| {
            Ok(json!({
                "kind":row.get::<_, String>(0)?, "target":row.get::<_, String>(1)?,
                "method":row.get::<_, String>(2)?, "recordedAt":row.get::<_, String>(3)?
            }))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let truncated = rows.len() > 100;
    rows.truncate(100);
    Ok((rows, truncated))
}
