use super::{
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
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedCriterion {
    #[serde(flatten)]
    pub result: CriterionResult,
    pub evidence_title: Option<String>,
    pub evidence_detail: Option<String>,
    pub evidence_at: Option<String>,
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
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quality {
    pub feature_id: String,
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
}

struct Baseline {
    title: String,
    revision: i64,
    criteria: String,
    criteria_version: String,
    scope_version: String,
    head: Option<String>,
    archived: bool,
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
    })
}

pub fn read(db: &Db, root: &str, feature: &str) -> AppResult<Quality> {
    let mut quality = db.with_read(|conn| read_transaction(conn, root, feature))?;
    evidence::inspect(&mut quality.evidence)?;
    Ok(quality)
}

fn read_transaction(conn: &Connection, root: &str, feature: &str) -> AppResult<Quality> {
    let tx = conn.unchecked_transaction()?;
    let base = baseline(&tx, root, feature)?;
    let evidence = evidence::records(&tx, root, feature);
    let mut truncated = evidence.truncated;
    let mut stmt=tx.prepare("SELECT id,feature_revision,criteria_version,scope_version,code_snapshot,results_json,actor,created_at,observed_head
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
        let current = history.is_empty()
            && feature_revision == base.revision
            && criteria_version == base.criteria_version
            && r.get::<_, String>(3)? == base.scope_version
            && base.head.as_ref().is_none_or(|head| head == &code_snapshot)
            && r.get::<_, Option<String>>(8)? == base.head;
        history.push(Review {
            id: r.get(0)?,
            feature_revision,
            criteria_version,
            code_snapshot,
            results: serde_json::from_str(&r.get::<_, String>(5)?)?,
            actor: r.get(6)?,
            at: r.get(7)?,
            current,
        });
    }
    drop(cursor);
    drop(stmt);
    tx.commit()?;
    Ok(Quality {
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
    })
}

pub fn accept(db: &Db, root: &str, feature: &str, input: &AcceptanceInput) -> AppResult<String> {
    let actor = Actor::ui();
    let digest = links::request_digest(&(feature, input))?;
    let sampled = read(db, root, feature)?;
    db.with_transaction(|conn| {
        accept_transaction(
            conn,
            root,
            feature,
            input,
            &actor,
            &digest,
            &sampled.evidence,
        )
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
    if b.revision != input.expected_revision
        || b.criteria_version != input.criteria_version
        || b.scope_version != input.scope_version
    {
        return Err(AppError::Conflict(
            "需求、标准或代码依据已更新，请刷新并重新核对".into(),
        ));
    }
    let code = validate_text(&input.code_snapshot, "代码或构建快照", 256, true)?;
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
    let live = evidence::records(conn, root, feature).items;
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
        let has_ref = !result.evidence_id.is_empty() || !result.evidence_kind.is_empty();
        let matches = |e: &Evidence| e.kind == result.evidence_kind && e.id == result.evidence_id;
        let record = sampled.iter().find(|e| matches(e) && e.available);
        if (result.verdict == "pass" || has_ref) && !(live.iter().any(matches) && record.is_some())
        {
            return Err(AppError::Validation(
                "请为该标准选择此功能范围内可读取的证据".into(),
            ));
        }
        saved.push(SavedCriterion {
            result: result.clone(),
            evidence_title: record.map(|e| e.title.clone()),
            evidence_detail: record.map(|e| e.detail.clone()),
            evidence_at: record.map(|e| e.at.clone()),
        });
    }
    let id = new_id("review");
    conn.execute("INSERT INTO development_feature_reviews(id,workspace_project_id,feature_id,feature_revision,criteria_version,scope_version,code_snapshot,observed_head,results_json,actor,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
           params![id,root,feature,b.revision,b.criteria_version,b.scope_version,code,b.head,serde_json::to_string(&saved)?,actor.id,now_iso()])?;
    links::record_operation(conn, &actor, root, &op, "accept", &digest, &id)?;
    Ok(id)
}

#[tauri::command]
pub fn development_lifecycle_quality(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    feature_id: String,
) -> AppResult<Quality> {
    read(&db, &workspace_project_id, &feature_id)
}
#[tauri::command]
pub fn development_lifecycle_accept(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    feature_id: String,
    input: AcceptanceInput,
) -> AppResult<String> {
    accept(&db, &workspace_project_id, &feature_id, &input)
}
