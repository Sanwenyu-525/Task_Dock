mod criterion;
use super::{
    artifact_tests::review,
    evidence::{self, Evidence},
    links,
};
use crate::{
    collab::{
        actor::Actor,
        util::{new_id, now_iso, sha256_bytes, validate_text},
    },
    commands::development_workspace::ensure_development_project,
    db::Db,
    error::{AppError, AppResult},
};
use criterion::bound_criterion;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CriterionResult {
    pub criterion: String,
    pub verdict: String,
    pub evidence_kind: String,
    pub evidence_id: String,
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assertion_name: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedCriterion {
    #[serde(flatten)]
    pub result: CriterionResult,
    pub evidence_title: Option<String>,
    pub evidence_detail: Option<String>,
    pub evidence_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assertion_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<review::Artifact>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcceptanceInput {
    pub operation_id: String,
    pub expected_revision: i64,
    pub criteria_version: String,
    pub scope_version: String,
    pub code_snapshot: String,
    pub results: Vec<CriterionResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<review::Choice>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub id: String,
    pub feature_revision: i64,
    pub criteria_version: String,
    pub code_snapshot: String,
    pub results: Vec<SavedCriterion>,
    pub actor: String,
    pub at: String,
    pub current: bool,
    pub stale_reason: Option<String>,
    pub artifact: Option<review::Artifact>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quality {
    pub feature_id: String,
    pub completed: bool,
    pub pending_bugs: i64,
    pub plan_id: String,
    pub title: String,
    pub revision: i64,
    pub criteria: String,
    pub criteria_version: String,
    pub scope_version: String,
    pub code_snapshot: Option<String>,
    pub evidence: Vec<Evidence>,
    pub truncated: bool,
    pub unavailable_sources: Vec<String>,
    pub history: Vec<Review>,
    pub read_only: bool,
    pub requires_artifact: bool,
    pub artifact_runs: Vec<review::Candidate>,
    pub runs_truncated: bool,
}

struct Baseline {
    title: String,
    revision: i64,
    criteria: String,
    criteria_version: String,
    scope_version: String,
    head: Option<String>,
    archived: bool,
    requires_artifact: bool,
}
fn baseline(conn: &Connection, root: &str, feature: &str) -> AppResult<Baseline> {
    let (_, status) = ensure_development_project(conn, root, false)?;
    let (title,revision,criteria,archived):(String,i64,String,bool)=conn.query_row(
       "SELECT f.title,f.revision,f.acceptance_criteria,p.archived FROM planning_features f JOIN planning_projects p ON p.id=f.project_id WHERE f.id=?1 AND p.workspace_project_id=?2",
       params![feature,root],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?.ok_or_else(||AppError::NotFound("未找到本项目的功能".into()))?;
    let mut versions = super::quality_queue::versions(conn, root, &[feature.to_owned()])?;
    let scope_version = versions
        .hashes
        .remove(feature)
        .expect("requested feature hash");
    Ok(Baseline {
        criteria_version: sha256_bytes(criteria.as_bytes()),
        scope_version,
        title,
        revision,
        criteria,
        head: versions.head,
        archived: archived || status != "active",
        requires_artifact: versions.builds.contains(feature),
    })
}

pub fn read(db: &Db, root: &str, feature: &str) -> AppResult<Quality> {
    let mut quality = db.with_read(|conn| read_transaction(conn, root, feature))?;
    evidence::inspect(&mut quality.evidence)?;
    let mut inspection = review::Inspection::default();
    recheck_current(db, root, &mut quality, &mut inspection);
    for run in &mut quality.artifact_runs {
        match inspection.check(db, run) {
            review::Status::Unavailable(reason) => run.unavailable_reason = Some(reason),
            review::Status::Pending => run.verification_pending = true,
            review::Status::Verified => {}
        }
    }
    Ok(quality)
}

pub(super) fn recheck_current(
    db: &Db,
    root: &str,
    quality: &mut Quality,
    inspection: &mut review::Inspection,
) {
    if let Some(latest) = quality.history.first_mut().filter(|r| r.current) {
        if let Some(target) = &latest.artifact {
            latest.stale_reason = match inspection.recheck(db, root, &quality.feature_id, target) {
                review::Status::Verified => None,
                review::Status::Unavailable(reason) => Some(reason),
                review::Status::Pending => Some("制品尚未核验".into()),
            };
            latest.current = latest.stale_reason.is_none();
        }
    }
}

fn read_transaction(conn: &Connection, root: &str, feature: &str) -> AppResult<Quality> {
    let tx = conn.unchecked_transaction()?;
    let mut result = read_in_conn(&tx, root, feature)?;
    if result.requires_artifact {
        result.artifact_runs = review::candidates(&tx, root, feature, None)?;
        result.runs_truncated = result.artifact_runs.len() > 20;
        result.artifact_runs.truncate(20);
    }
    tx.commit()?;
    Ok(result)
}

pub(super) fn read_in_conn(conn: &Connection, root: &str, feature: &str) -> AppResult<Quality> {
    let base = baseline(conn, root, feature)?;
    let evidence = evidence::records(conn, root, feature);
    let mut truncated = evidence.truncated;
    let mut stmt=conn.prepare("SELECT id,feature_revision,criteria_version,scope_version,code_snapshot,results_json,actor,created_at,observed_head
           FROM development_feature_reviews WHERE workspace_project_id=?1 AND feature_id=?2 ORDER BY created_at DESC,rowid DESC LIMIT 101")?;
    let mut cursor = stmt.query(params![root, feature])?;
    let mut history = Vec::new();
    while let Some(r) = cursor.next()? {
        if history.len() == 100 {
            truncated = true;
            break;
        }
        let feature_revision = r.get(1)?;
        let criteria_version: String = r.get(2)?;
        let code_snapshot: String = r.get(4)?;
        let mut results: Vec<SavedCriterion> = serde_json::from_str(&r.get::<_, String>(5)?)?;
        let artifact = results.first_mut().and_then(|row| row.artifact.take());
        let stale_reason = if history.is_empty() {
            let carried = feature_revision == base.revision - 1
                && super::completion::carried(
                    conn,
                    root,
                    feature,
                    base.revision,
                    &r.get::<_, String>(0)?,
                    &base.scope_version,
                )?;
            review::reason(
                feature_revision == base.revision || carried,
                criteria_version == base.criteria_version,
                (carried || r.get::<_, String>(3)? == base.scope_version)
                    && r.get::<_, Option<String>>(8)? == base.head,
                base.requires_artifact,
                artifact.as_ref(),
                Some(&code_snapshot),
                base.head.as_deref(),
            )
        } else {
            Some("已有更新的人工验收记录".into())
        };
        history.push(Review {
            id: r.get(0)?,
            feature_revision,
            criteria_version,
            code_snapshot,
            results,
            actor: r.get(6)?,
            at: r.get(7)?,
            current: stale_reason.is_none(),
            stale_reason,
            artifact,
        });
    }
    let (completed, plan_id) = conn.query_row(
        "SELECT status='completed',project_id FROM planning_features WHERE id=?1",
        [feature],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Quality {
        completed,
        plan_id,
        pending_bugs: super::completion::pending_bugs(conn, root, feature)?,
        feature_id: feature.into(),
        title: base.title,
        revision: base.revision,
        criteria: base.criteria,
        criteria_version: base.criteria_version,
        scope_version: base.scope_version,
        code_snapshot: base.head,
        evidence: evidence.items,
        unavailable_sources: evidence.unavailable_sources,
        truncated,
        history,
        read_only: base.archived,
        requires_artifact: base.requires_artifact,
        artifact_runs: vec![],
        runs_truncated: false,
    })
}

pub(super) fn check_passing_evidence(conn: &Connection, result: &CriterionResult) -> AppResult<()> {
    if result.verdict == "pass" && result.evidence_kind == "collab" {
        let bug: Option<String> = conn.query_row(
            "SELECT i.id FROM collab_evidence e JOIN collab_issues i ON i.id=e.subject_id
             AND i.project_id=e.project_id WHERE e.id=?1 AND e.subject_kind IN ('issue','bug') AND i.kind='bug'",
            [&result.evidence_id], |r| r.get(0),
        ).optional()?;
        if let Some(id) = bug {
            let issue = crate::collab::issue::load_issue(conn, &id)?;
            if crate::collab::issue::superseded_evidence(conn, &issue)?.contains(&result.evidence_id) {
                return Err(AppError::Validation("该证据属于 Bug 重开前的验收，请选择本轮复测证据".into()));
            }
        }
    }
    if result.verdict == "pass" && result.evidence_kind == "acceptance" {
        let passed: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM dev_acceptance_records WHERE id=?1 AND verdict='pass')",
            [&result.evidence_id],
            |r| r.get(0),
        )?;
        if !passed {
            return Err(AppError::Validation(
                "请为通过项选择结论为通过的验收记录".into(),
            ));
        }
    }
    Ok(())
}

pub fn accept(db: &Db, root: &str, feature: &str, input: &AcceptanceInput) -> AppResult<String> {
    let actor = Actor::ui();
    let digest = links::request_digest(&(feature, input))?;
    let op = validate_text(&input.operation_id, "操作标识", 180, true)?;
    let mut sampled = Vec::new();
    if let Some(choice) = &input.artifact {
        let (replay, candidate) = db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            if baseline(&tx, root, feature)?.archived {
                return Err(AppError::Forbidden("归档功能只能查看验收历史".into()));
            }
            let replay =
                links::operation_replay::<String>(&tx, &actor, root, &op, "accept", &digest)?;
            let candidate = if replay.is_none() {
                Some(review::selected(&tx, root, feature, choice)?)
            } else {
                None
            };
            tx.commit()?;
            Ok((replay, candidate))
        })?;
        if let Some(id) = replay {
            return Ok(id);
        }
        if let Some(run) = candidate {
            run.verify(db, &mut Default::default())
                .map_err(|e| AppError::Conflict(format!("验收依据不可核验，请刷新后重试。{e}")))?;
        }
    } else {
        sampled = read(db, root, feature)?.evidence;
    }
    if input.results.iter().any(|r| r.verdict == "pass") {
        if let Some(id) = db.with_read(|conn| {
            if baseline(conn, root, feature)?.archived {
                return Err(AppError::Forbidden("归档功能只能查看验收历史".into()));
            }
            links::operation_replay(conn, &actor, root, &op, "accept", &digest)
        })? {
            return Ok(id);
        }
        super::task_execution::git_review::decision::recheck(db, root, feature)?;
    }
    db.with_transaction(|conn| {
        accept_transaction(conn, root, feature, input, &actor, &digest, &sampled)
    })
}

fn accept_transaction(
    conn: &Connection,
    root: &str,
    feature: &str,
    input: &AcceptanceInput,
    actor: &Actor,
    digest: &str,
    sampled: &[Evidence],
) -> AppResult<String> {
    let b = baseline(conn, root, feature)?;
    if b.archived {
        return Err(AppError::Forbidden("归档功能只能查看验收历史".into()));
    }
    let op = validate_text(&input.operation_id, "操作标识", 180, true)?;
    if let Some(id) = links::operation_replay(conn, &actor, root, &op, "accept", &digest)? {
        return Ok(id);
    }
    if input.results.iter().any(|r| r.verdict == "pass") {
        if input.results.iter().all(|r| r.verdict == "pass")
            && super::completion::pending_bugs(conn, root, feature)? > 0
        {
            return Err(AppError::Validation("影响此功能的 Bug 尚未全部验证，不能登记全部通过".into()));
        }
        super::feature_design::review::ensure_approved(conn, root, feature)?;
        super::task_execution::git_review::decision::approved(conn, root, feature)?;
    }
    if b.revision != input.expected_revision
        || b.criteria_version != input.criteria_version
        || b.scope_version != input.scope_version
    {
        return Err(AppError::Conflict(
            "需求、标准或代码依据已更新，请刷新并重新核对".into(),
        ));
    }
    let code = validate_text(&input.code_snapshot, "代码或构建快照", 256, true)?;
    let target = input
        .artifact
        .as_ref()
        .map(|choice| review::selected(conn, root, feature, choice))
        .transpose()?;
    if target
        .as_ref()
        .is_some_and(|run| run.artifact.commit != code)
    {
        return Err(AppError::Conflict("验收提交与制品的完整提交不一致".into()));
    }
    let criteria = b
        .criteria
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    if criteria.is_empty() || criteria.len() > 200 || criteria.len() != input.results.len() {
        return Err(AppError::Validation(
            "请先定义验收标准，再逐项记录结论".into(),
        ));
    }
    let live = if target.is_none() {
        evidence::records(conn, root, feature).items
    } else {
        vec![]
    };
    let mut saved = Vec::with_capacity(input.results.len());
    for (criterion, result) in criteria.iter().zip(&input.results) {
        if *criterion != result.criterion
            || !matches!(
                result.verdict.as_str(),
                "pass" | "fail" | "blocked" | "waived"
            )
        {
            return Err(AppError::Validation("标准或验收结论不匹配".into()));
        }
        validate_text(&result.note, "验收说明", 3000, result.verdict != "pass")?;
        if let Some(run) = &target {
            saved.push(bound_criterion(run, result)?);
            continue;
        }
        if result.assertion_name.is_some() || (b.requires_artifact && result.verdict == "pass") {
            return Err(AppError::Validation(
                "有构建关联的功能必须选择制品、测试执行和通过的断言".into(),
            ));
        }
        let has_ref = !result.evidence_id.is_empty() || !result.evidence_kind.is_empty();
        let matches = |e: &Evidence| e.kind == result.evidence_kind && e.id == result.evidence_id;
        let record = sampled.iter().find(|e| matches(e) && e.available);
        if (result.verdict == "pass" || has_ref) && !(live.iter().any(matches) && record.is_some())
        {
            return Err(AppError::Validation(
                "请为该标准选择此功能范围内可读取的证据".into(),
            ));
        }
        check_passing_evidence(conn, result)?;
        saved.push(SavedCriterion {
            result: result.clone(),
            evidence_title: record.map(|e| e.title.clone()),
            evidence_detail: record.map(|e| e.detail.clone()),
            evidence_at: record.map(|e| e.at.clone()),
            assertion_status: None,
            artifact: None,
        });
    }
    // 保持 results_json 的数组契约。整次验收只选一个执行，共用的快照随第一项保存一次。
    if let Some(run) = target {
        saved[0].artifact = Some(run.artifact);
    }
    let id = new_id("review");
    conn.execute("INSERT INTO development_feature_reviews(id,workspace_project_id,feature_id,feature_revision,criteria_version,scope_version,code_snapshot,observed_head,results_json,actor,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
           params![id,root,feature,b.revision,b.criteria_version,b.scope_version,code,b.head,serde_json::to_string(&saved)?,actor.id,now_iso()])?;
    links::record_operation(conn, &actor, root, &op, "accept", &digest, &id)?;
    Ok(id)
}

#[tauri::command]
pub async fn development_lifecycle_quality<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    feature_id: String,
) -> AppResult<Quality> {
    super::artifact_tests::desktop(window, db, move |db| {
        read(db, &workspace_project_id, &feature_id)
    })
    .await
}
#[tauri::command]
pub async fn development_lifecycle_accept<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    feature_id: String,
    input: AcceptanceInput,
) -> AppResult<String> {
    super::artifact_tests::desktop(window, db, move |db| {
        accept(db, &workspace_project_id, &feature_id, &input)
    })
    .await
}

#[cfg(test)]
mod scope_tests;
