//! 开发功能完成。事务外核验文件，事务内重新检查任务、验收范围和最新记录。
use super::{evidence_detail, links, quality, quality_queue, release_manifest::ItemRef, releases};
use std::collections::HashSet;
use crate::{
    collab::actor::Actor,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension};

pub(crate) struct Checked {
    root: String,
    review: String,
    digest: String,
}

pub(crate) fn development_root(conn: &Connection, plan: &str) -> AppResult<Option<String>> {
    Ok(conn.query_row(
        "SELECT w.id FROM planning_projects p JOIN workspace_projects w ON w.id=COALESCE(NULLIF(p.workspace_project_id,''),p.id)
         WHERE p.id=?1 AND w.kind='development'", [plan], |r| r.get(0),
    ).optional()?)
}

pub(super) fn pending_bugs(conn: &Connection, root: &str, feature: &str) -> AppResult<i64> {
    let pending = super::sql::pending_bug_predicate();
    Ok(conn.query_row(
        &format!("SELECT count(*) FROM collab_issue_feature_links l
          JOIN collab_issues i ON i.id=l.issue_id JOIN planning_projects p ON p.id=i.project_id
          WHERE l.workspace_project_id=?1 AND l.feature_id=?2 AND l.relation='affects'
          AND p.workspace_project_id=?1 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
          AND ({pending})"),
        params![root, feature],
        |r| r.get(0),
    )?)
}

fn tasks_ready(conn: &Connection, root: &str, feature: &str) -> AppResult<()> {
    let pending: i64 = conn.query_row(
        "SELECT count(*) FROM planning_feature_task_links l LEFT JOIN tasks t ON t.id=l.task_id
         WHERE l.workspace_project_id=?1 AND l.feature_id=?2 AND t.status IS NOT 'completed'",
        params![root, feature],
        |r| r.get(0),
    )?;
    if pending != 0 {
        return Err(AppError::Validation(format!(
            "还有 {pending} 个关联任务未完成，请先完成任务，再验收功能"
        )));
    }
    let bugs = pending_bugs(conn, root, feature)?;
    if bugs != 0 {
        return Err(AppError::Validation(format!(
            "还有 {bugs} 个影响此功能的 Bug 未验证，请先修复并完成人工验证"
        )));
    }
    Ok(())
}

pub(super) fn passed(q: &quality::Quality) -> AppResult<&quality::Review> {
    if q.read_only {
        return Err(AppError::Forbidden("归档功能只能查看".into()));
    }
    let standards = q.criteria.lines().map(str::trim).filter(|s| !s.is_empty());
    if standards.clone().next().is_none() {
        return Err(AppError::Validation(
            "请先填写并保存验收标准，再逐项验收".into(),
        ));
    }
    let latest = q
        .history
        .first()
        .ok_or_else(|| AppError::Validation("请先在质量页完成逐项人工验收".into()))?;
    if !latest.current {
        return Err(AppError::Conflict(
            latest
                .stale_reason
                .clone()
                .unwrap_or_else(|| "验收已过期，请重新验收".into()),
        ));
    }
    if !standards.eq(latest.results.iter().map(|r| r.result.criterion.as_str()))
        || latest.results.iter().any(|r| r.result.verdict != "pass")
    {
        return Err(AppError::Validation(
            "最新人工验收尚未全部通过，请处理未通过、阻塞或豁免项后重新验收".into(),
        ));
    }
    if !q.requires_artifact
        && latest.results.iter().any(|saved| {
            let row = &saved.result;
            !q.evidence
                .iter()
                .any(|e| e.available && e.kind == row.evidence_kind && e.id == row.evidence_id)
        })
    {
        return Err(AppError::Conflict(
            "验收证据已不可用，请重新核对并验收".into(),
        ));
    }
    Ok(latest)
}

fn validate_saved(conn: &Connection, root: &str, feature: &str) -> AppResult<quality::Quality> {
    tasks_ready(conn, root, feature)?;
    super::task_execution::git_review::decision::approved(conn, root, feature)?;
    let q = quality::read_in_conn(conn, root, feature)?;
    for saved in &passed(&q)?.results {
        quality::check_passing_evidence(conn, &saved.result)?;
    }
    Ok(q)
}

pub(crate) fn prepare(
    db: &Db,
    feature: &str,
    status: Option<&str>,
    expected_root: Option<&str>,
) -> AppResult<Option<Checked>> {
    if status != Some("completed") {
        return Ok(None);
    }
    let root = db.with_read(|conn| {
        let row: Option<(String,String)> = conn.query_row(
            "SELECT f.project_id,f.status FROM planning_features f JOIN planning_projects p ON p.id=f.project_id
             JOIN workspace_projects w ON w.id=COALESCE(NULLIF(p.workspace_project_id,''),p.id)
             WHERE f.id=?1 AND p.archived=0 AND w.status='active'", [feature], |r| Ok((r.get(0)?,r.get(1)?))
        ).optional()?;
        let Some((plan, current)) = row else { return Ok(None) };
        if current == "completed" { return Ok(None); }
        let root = development_root(conn,&plan)?;
        if let Some(root) = &root {
            if expected_root.is_some_and(|id| id != root) {
                return Err(AppError::NotFound("功能不属于当前项目".into()));
            }
            tasks_ready(conn,root,feature)?;
        }
        Ok(root)
    })?;
    let Some(root) = root else { return Ok(None) };
    super::task_execution::git_review::decision::recheck(db, &root, feature)?;
    let q = quality::read(db, &root, feature)?;
    let latest = passed(&q)?;
    Ok(Some(Checked {
        root,
        review: latest.id.clone(),
        digest: links::request_digest(latest)?,
    }))
}

pub(crate) fn confirm(
    conn: &Connection,
    root: &str,
    feature: &str,
    checked: Option<&Checked>,
) -> AppResult<String> {
    let q = validate_saved(conn, root, feature)?;
    let latest = &q.history[0];
    let digest = links::request_digest(latest)?;
    if !checked.is_some_and(|c| c.root == root && c.review == latest.id && c.digest == digest) {
        return Err(AppError::Conflict(
            "验收依据已变化，请刷新后重新确认完成".into(),
        ));
    }
    if q.requires_artifact {
        releases::artifacts::binding(
            conn,
            root,
            &ItemRef {
                kind: "feature".into(),
                id: feature.into(),
                review_id: Some(latest.id.clone()),
            },
        )?;
    }
    Ok(latest.id.clone())
}

fn is_completed(conn: &Connection, root: &str, feature: &str) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM planning_features f JOIN planning_projects p ON p.id=f.project_id
         WHERE f.id=?1 AND p.workspace_project_id=?2 AND f.status='completed')",
        params![feature, root], |r| r.get(0),
    )?)
}

/// A completed, non-artifact feature's passing review and only its required
/// collab attachment identities. Optional/older evidence is not a release gate.
pub(super) struct ReleaseChecked {
    checked: Checked,
    collab: Vec<evidence_detail::RequiredCollabProof>,
}

pub(super) fn prepare_release_evidence(
    db: &Db,
    root: &str,
    feature: &str,
    verified: &mut HashSet<evidence_detail::RequiredCollabProof>,
) -> AppResult<Option<ReleaseChecked>> {
    let sampled = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        if !is_completed(&tx, root, feature)? {
            tx.commit()?;
            return Ok(None);
        }
        let q = quality::read_in_conn(&tx, root, feature)?;
        if q.requires_artifact {
            tx.commit()?;
            return Ok(None); // Existing artifact-specific preflight owns this case.
        }
        let latest = passed(&q)?;
        let checked = Checked {
            root: root.into(), review: latest.id.clone(), digest: links::request_digest(latest)?,
        };
        let mut seen = HashSet::new();
        let mut collab = Vec::new();
        for saved in &latest.results {
            let row = &saved.result; // passed() already required all pass and scoped live records.
            if row.evidence_kind == "collab" && seen.insert(row.evidence_id.as_str()) {
                collab.push(evidence_detail::required_collab_proof(&tx, root, &row.evidence_id)?);
            }
        }
        tx.commit()?;
        Ok(Some(ReleaseChecked { checked, collab }))
    })?;
    // File I/O is outside both read snapshot and write transaction.
    // Verify each unique required record once even if multiple release items cite it.
    if let Some(proof) = &sampled {
        for file in &proof.collab {
            if verified.insert(file.clone()) {
                file.verify()?;
            }
        }
    }
    Ok(sampled)
}

// 已完成功能不能在任务重开或验收失效后继续以旧结论登记发布。
pub(super) fn check_release(
    conn: &Connection,
    root: &str,
    feature: &str,
    prepared: Option<&ReleaseChecked>,
) -> AppResult<()> {
    super::task_execution::git_review::decision::approved(conn, root, feature)?;
    super::feature_design::review::ensure_approved(conn, root, feature)?;
    if is_completed(conn, root, feature)? {
        let q = validate_saved(conn, root, feature)?;
        if !q.requires_artifact {
            let latest = &q.history[0];
            let stale = || AppError::Conflict("发布所需的人工验收或协作证据已变化，请重新核对".into());
            let proof = prepared.ok_or_else(stale)?;
            if proof.checked.root != root || proof.checked.review != latest.id
                || proof.checked.digest != links::request_digest(latest)?
            {
                return Err(stale());
            }
            // Only metadata/scope and latest review identity are checked while
            // holding the write lock; no disk read in this transaction.
            for file in &proof.collab {
                if evidence_detail::required_collab_proof(conn, root, &file.id)? != *file {
                    return Err(stale());
                }
            }
        }
    }
    Ok(())
}

// 只为单次纯状态转换保存回执。保留原始验收版本、时间、签署人及证据。
pub(crate) fn record(
    conn: &Connection,
    root: &str,
    feature: &str,
    revision: i64,
    review: &str,
) -> AppResult<()> {
    let versions = quality_queue::versions(conn, root, &[feature.to_owned()])?;
    let scope = &versions.hashes[feature];
    links::record_operation(
        conn,
        &Actor::ui(),
        root,
        &format!("completion:{review}"),
        "feature_complete",
        &links::request_digest(&(feature, revision, scope))?,
        &review,
    )
}

pub(super) fn carried(
    conn: &Connection,
    root: &str,
    feature: &str,
    revision: i64,
    review: &str,
    scope: &str,
) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM development_lifecycle_operations
         WHERE workspace_project_id=?1 AND actor_id=?2 AND operation_id=?3 AND action='feature_complete'
         AND request_digest=?4 AND result_json=?5)",
        params![root,Actor::ui().id,format!("completion:{review}"),links::request_digest(&(feature,revision,scope))?,serde_json::to_string(review)?],
        |r|r.get(0),
    )?)
}
