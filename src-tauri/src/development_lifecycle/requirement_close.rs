//! 需求关闭只认原始关联和最新验收。文件验证在写事务外，提交时重读完整范围。
use super::{
    completion,
    links::{self, guard},
    quality,
};
use crate::{
    collab::{actor::Actor, model::Issue},
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Feature {
    pub id: String,
    pub title: String,
    pub completed: bool,
    pub pending_bugs: i64,
    pub review_id: Option<String>,
    pub problems: Vec<String>,
    scope: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub issue_id: String,
    pub revision: i64,
    pub version: String,
    pub features: Vec<Feature>,
    pub blocked: bool,
}

pub(crate) struct Prepared {
    root: String,
    plan: String,
    baseline: String,
    report: Report,
    proofs: HashMap<String, completion::ReleaseChecked>,
    exception: bool,
}

fn stale() -> AppError {
    AppError::Conflict("需求、功能或验收依据已变化，请重新核对关闭条件".into())
}

fn scope(c: &Connection, root: &str, plan: &str, id: &str, expected: i64) -> AppResult<Issue> {
    guard::root(c, &Actor::ui(), root, true)?;
    let i = guard::issue(c, root, id, Some(expected), true)?;
    if i.project_id != plan {
        return Err(AppError::Forbidden("工作项不属于当前计划".into()));
    }
    if i.kind != "bug" && i.status != "resolved" {
        return Err(AppError::Conflict("需求需先记录处理结果".into()));
    }
    Ok(i)
}

fn collect(c: &Connection, root: &str, issue: &Issue) -> AppResult<Vec<Feature>> {
    if issue.kind == "bug" {
        return Ok(Vec::new());
    }
    let mut stmt=c.prepare("SELECT feature_id FROM collab_issue_feature_links
        WHERE workspace_project_id=?1 AND issue_id=?2 AND relation='implemented_by' ORDER BY feature_id")?;
    let ids = stmt
        .query_map(params![root, issue.id], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut rows = Vec::new();
    for id in ids {
        let q = quality::read_in_conn(c, root, &id)?;
        let mut problems = Vec::new();
        if !q.completed {
            problems.push("功能未完成".into());
        }
        if q.pending_bugs > 0 {
            problems.push(format!("{} 个关联 Bug 待修复或验证", q.pending_bugs));
        }
        let pending: i64 = c.query_row(
            "SELECT count(*) FROM planning_feature_task_links l LEFT JOIN tasks t ON t.id=l.task_id
            WHERE l.workspace_project_id=?1 AND l.feature_id=?2 AND t.status IS NOT 'completed'",
            params![root, id],
            |r| r.get(0),
        )?;
        if pending > 0 {
            problems.push(format!("{pending} 个关联任务未完成"));
        }
        let check = completion::passed(&q).and_then(|review| {
            for row in &review.results {
                quality::check_passing_evidence(c, &row.result)?;
            }
            super::feature_design::review::ensure_approved(c, root, &id)?;
            super::task_execution::git_review::decision::approved(c, root, &id)?;
            if q.requires_artifact {
                super::releases::artifacts::binding(
                    c,
                    root,
                    &super::release_manifest::ItemRef {
                        kind: "feature".into(),
                        id: id.clone(),
                        review_id: Some(review.id.clone()),
                    },
                )?;
            }
            Ok(())
        });
        if let Err(e) = check {
            if matches!(e, AppError::Db(_)) {
                return Err(e);
            }
            problems.push(e.to_string());
        }
        let scope =
            links::request_digest(&(&q.plan_id, q.revision, &q.scope_version, q.history.first()))?;
        rows.push(Feature {
            id,
            title: q.title,
            completed: q.completed,
            pending_bugs: q.pending_bugs,
            review_id: q.history.first().map(|r| r.id.clone()),
            problems,
            scope,
        });
    }
    Ok(rows)
}

pub(crate) fn prepare(
    db: &Db,
    root: &str,
    plan: &str,
    id: &str,
    expected: i64,
    exception: Option<&str>,
) -> AppResult<Prepared> {
    let mut features = db.with_read(|c| {
        let tx = c.unchecked_transaction()?;
        let i = scope(&tx, root, plan, id, expected)?;
        if i.kind == "bug" && exception.is_some() {
            return Err(AppError::Forbidden("Bug 关闭不能使用需求例外".into()));
        }
        collect(&tx, root, &i)
    })?;
    let baseline = links::request_digest(&features)?;
    let mut proofs = HashMap::new();
    for item in &mut features {
        if !item.problems.is_empty() {
            continue;
        }
        let check = (|| -> AppResult<()> {
            super::task_execution::git_review::decision::recheck(db, root, &item.id)?;
            if let Some(proof) =
                completion::prepare_release_evidence(db, root, &item.id, &mut HashSet::new())?
            {
                proofs.insert(item.id.clone(), proof);
            } else {
                let q = quality::read(db, root, &item.id)?;
                if !q.completed || !q.requires_artifact {
                    return Err(stale());
                }
                completion::passed(&q)?;
            }
            Ok(())
        })();
        if let Err(e) = check {
            if matches!(e, AppError::Db(_)) {
                return Err(e);
            }
            item.problems.push(e.to_string());
        }
    }
    let blocked = features.iter().any(|f| !f.problems.is_empty());
    let version = links::request_digest(&(root, plan, id, expected, &features))?;
    if exception.is_some_and(|v| v != version || !blocked) {
        return Err(stale());
    }
    Ok(Prepared {
        root: root.into(),
        plan: plan.into(),
        baseline,
        proofs,
        exception: exception.is_some(),
        report: Report {
            issue_id: id.into(),
            revision: expected,
            features,
            blocked,
            version,
        },
    })
}

pub(crate) fn confirm<'a>(
    c: &Connection,
    issue: &Issue,
    gate: Option<&'a Prepared>,
) -> AppResult<Option<&'a Report>> {
    if issue.kind == "bug" {
        return Ok(None);
    }
    let Some(gate) = gate else {
        let linked:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM collab_issue_feature_links WHERE issue_id=?1 AND relation='implemented_by')",[&issue.id],|r|r.get(0))?;
        return if linked { Err(stale()) } else { Ok(None) };
    };
    let report = &gate.report;
    if issue.id != report.issue_id
        || issue.revision != report.revision
        || issue.project_id != gate.plan
    {
        return Err(stale());
    }
    scope(c, &gate.root, &gate.plan, &issue.id, issue.revision)?;
    let live = collect(c, &gate.root, issue)?;
    if links::request_digest(&live)? != gate.baseline {
        return Err(stale());
    }
    if report.blocked && !gate.exception {
        let messages = report
            .features
            .iter()
            .filter(|f| !f.problems.is_empty())
            .map(|f| format!("「{}」{}", f.title, f.problems.join("、")))
            .collect::<Vec<_>>();
        return Err(AppError::Validation(format!(
            "需求关闭条件未满足：{}",
            messages.join("；")
        )));
    }
    for item in report.features.iter().filter(|f| f.problems.is_empty()) {
        completion::check_release(c, &gate.root, &item.id, gate.proofs.get(&item.id))?;
    }
    Ok(gate.exception.then_some(report))
}

pub fn preview(db: &Db, root: &str, plan: &str, id: &str, expected: i64) -> AppResult<Report> {
    Ok(prepare(db, root, plan, id, expected, None)?.report)
}

#[tauri::command(async)]
pub fn development_requirement_close_check(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    plan_id: String,
    issue_id: String,
    expected_revision: i64,
) -> AppResult<Report> {
    preview(
        &db,
        &workspace_project_id,
        &plan_id,
        &issue_id,
        expected_revision,
    )
}
