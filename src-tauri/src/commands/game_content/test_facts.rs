//! Unified read projection: project ledgers and immutable object runs remain separate facts.
use super::test_execution::{
    artifact_evidence_check_in_conn, run_evidence_status_in_conn, GameArtifactCheck,
};
use super::test_runs::load_test_run;
use crate::commands::game_workspace::{ensure_game_project, game_test_get_in_conn, GameTestRecord};
use crate::error::AppResult;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameTestFact {
    pub fact_id: String,
    pub record_kind: String,
    pub record_id: String,
    pub project_id: String,
    pub registered_by: Option<String>,
    pub registration_source: Option<String>,
    pub object_id: Option<String>,
    pub case_id: Option<String>,
    pub case_revision: Option<i64>,
    pub design_version_id: Option<String>,
    pub build_id: Option<String>,
    pub title: String,
    pub scope: String,
    pub result: String,
    pub source: String,
    pub trust: String,
    pub executed_at: String,
    pub environment: String,
    pub evidence_status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_check: Option<GameArtifactCheck>,
    pub execution_request_id: Option<String>,
    pub executor_id: Option<String>,
    pub external_source: Option<String>,
    pub external_record_id: Option<String>,
    pub item_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_test: Option<GameTestRecord>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameTestFactList {
    pub facts: Vec<GameTestFact>,
    pub total: i64,
}

pub(crate) fn game_test_fact_list_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameTestFactList> {
    ensure_game_project(conn, project_id, false)?;
    let total = conn.query_row(
        "SELECT (SELECT COUNT(*) FROM game_tests WHERE project_id=?1)
        +(SELECT COUNT(*) FROM game_test_runs WHERE project_id=?1)",
        [project_id],
        |r| r.get(0),
    )?;
    let keys = fact_keys_in_conn(conn, project_id, limit, offset)?;
    let mut facts = Vec::with_capacity(keys.len());
    for (kind, id) in keys {
        if let Some(fact) = game_test_fact_get_in_conn(conn, project_id, &format!("{kind}:{id}"))? {
            facts.push(fact);
        }
    }
    Ok(GameTestFactList { facts, total })
}

fn fact_keys_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<Vec<(String, String)>> {
    let limit = limit.unwrap_or(100).clamp(1, 200);
    let offset = offset.unwrap_or(0).max(0);
    let mut stmt=conn.prepare("SELECT kind,id FROM (
      SELECT 'project_test' kind,id,tested_at executed_at,created_at FROM game_tests WHERE project_id=?1
      UNION ALL
      SELECT 'object_run' kind,id,executed_at,created_at FROM game_test_runs WHERE project_id=?1)
      ORDER BY executed_at DESC,created_at DESC,id DESC LIMIT ?2 OFFSET ?3")?;
    let keys = stmt
        .query_map(params![project_id, limit, offset], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(keys)
}

pub(crate) fn game_test_fact_list_impl(
    db: &crate::db::Db,
    project: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameTestFactList> {
    let ids: Vec<_> = db
        .with_read(|conn| fact_keys_in_conn(conn, project, limit, offset))?
        .into_iter()
        .filter_map(|(kind, id)| (kind == "object_run").then_some(id))
        .collect();
    let _proof = super::test_execution::prepare_artifact_evidence(
        db,
        project,
        super::test_execution::ArtifactCheckScope::Runs(&ids),
        false,
    )?;
    db.with_read(|conn| game_test_fact_list_in_conn(conn, project, limit, offset))
}

/// Raw IDs retain their historical project-ledger meaning. Object runs require an explicit prefix.
pub(crate) fn game_test_fact_get_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<GameTestFact>> {
    ensure_game_project(conn, project_id, false)?;
    if let Some(id) = id.strip_prefix("object_run:") {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_test_runs WHERE project_id=?1 AND id=?2)",
            params![project_id, id],
            |row| row.get(0),
        )?;
        if !exists {
            return Ok(None);
        }
        let row = load_test_run(conn, project_id, id)?;
        let artifact_check = artifact_evidence_check_in_conn(conn, project_id, id)?;
        let evidence_status = match &artifact_check {
            Some(check) => check.status.clone(),
            None => run_evidence_status_in_conn(conn, project_id, id)?,
        };
        return Ok(Some(GameTestFact {
            fact_id: format!("object_run:{}", row.id),
            record_kind: "object_run".into(),
            record_id: row.id,
            project_id: row.project_id,
            registered_by: None,
            registration_source: None,
            object_id: Some(row.object_id),
            case_id: Some(row.case_id),
            case_revision: Some(row.case_revision),
            design_version_id: row.design_version_id,
            build_id: Some(row.build_id),
            title: row.case_title,
            scope: format!("用例 revision {}", row.case_revision),
            result: row.result,
            source: row.source,
            trust: row.trust,
            executed_at: row.executed_at,
            environment: row.environment,
            evidence_status,
            artifact_check,
            execution_request_id: row.execution_request_id,
            executor_id: row.executor_id,
            external_source: row.external_source,
            external_record_id: row.external_record_id,
            item_id: row.item_id,
            project_test: None,
        }));
    }
    let id = id.strip_prefix("project_test:").unwrap_or(id);
    let Some(row) = game_test_get_in_conn(conn, project_id, id)? else {
        return Ok(None);
    };
    let metadata:Option<(String,String,String)>=conn.query_row(
        "SELECT m.updated_by,m.actor_kind,m.source FROM agent_resource_revisions m
         JOIN game_tests t ON t.id=m.resource_id AND t.project_id=?1
         WHERE m.resource_kind='game.test' AND t.id=?2 AND m.revision>0 AND m.updated_at=t.updated_at",
        params![project_id,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).optional()?;
    let (registered_by, registration_source) = match metadata {
        Some((name, kind, source)) if !name.is_empty() => (
            Some(if kind == "agent" {
                format!("agent:{name}")
            } else {
                name
            }),
            Some(source),
        ),
        _ => (None, None),
    };
    Ok(Some(GameTestFact {
        fact_id: format!("project_test:{}", row.id),
        record_kind: "project_test".into(),
        record_id: row.id.clone(),
        project_id: row.project_id.clone(),
        registered_by,
        registration_source,
        object_id: None,
        case_id: None,
        case_revision: None,
        design_version_id: None,
        build_id: row.build_id.clone(),
        title: row.title.clone(),
        scope: row.scope.clone(),
        result: row.result.clone(),
        source: "manual".into(),
        trust: "manual".into(),
        executed_at: row.tested_at.clone(),
        environment: String::new(),
        evidence_status: "reported".into(),
        artifact_check: None,
        execution_request_id: None,
        executor_id: None,
        external_source: None,
        external_record_id: None,
        item_id: row.item_id.clone(),
        project_test: Some(row),
    }))
}

/// The raw historical project-test fingerprint is intentionally byte-for-byte compatible.
/// New object-run references opt in through their explicit prefix; no guessed cross-table IDs.
pub(crate) fn passed_test_revision_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<String>> {
    if let Some(id) = id.strip_prefix("object_run:") {
        return passed_object_revision(conn, project_id, id);
    }
    let id = id.strip_prefix("project_test:").unwrap_or(id);
    let snapshot:Option<String>=conn.query_row(
        "SELECT json_array(t.updated_at, t.build_id, t.title, t.scope, t.tested_at, t.summary,
                               t.defect_count, b.updated_at, b.artifact_path, b.built_at)
             FROM game_tests t JOIN game_builds b ON b.project_id = t.project_id AND b.id = t.build_id
             WHERE t.project_id = ?1 AND t.id = ?2 AND t.result = 'passed' AND b.status = 'success'
               AND NOT EXISTS (
                 SELECT 1 FROM game_tests x WHERE x.project_id = t.project_id AND x.build_id = t.build_id
                   AND x.title = t.title AND x.scope = t.scope AND x.result IN ('passed', 'failed', 'blocked')
                   AND (COALESCE(julianday(x.tested_at), 0), x.rowid) >
                       (COALESCE(julianday(t.tested_at), 0), t.rowid)
               )",params![project_id,id],|r|r.get(0)).optional()?;
    Ok(snapshot.map(|value| format!("{:x}", Sha256::digest(value.as_bytes()))))
}

fn passed_object_revision(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<Option<String>> {
    if run_evidence_status_in_conn(conn, project_id, id)? != "available" {
        return Ok(None);
    }
    let baseline: Option<(String, String)> = conn
        .query_row(
            "SELECT c.object_id,d.content_hash FROM game_test_runs r
         JOIN game_test_cases c ON c.id=r.case_id AND c.project_id=r.project_id
         JOIN game_design_versions d ON d.id=r.design_version_id AND d.project_id=r.project_id
         WHERE r.project_id=?1 AND r.id=?2 AND d.status='approved'",
            params![project_id, id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((object_id, approved_hash)) = baseline else {
        return Ok(None);
    };
    let (_, _, live_hash) =
        super::acceptance_gate::current_design_binding_in_conn(conn, project_id, &object_id)?;
    if approved_hash != live_hash {
        return Ok(None);
    }
    let snapshot:Option<String>=conn.query_row("SELECT json_array(r.id,r.case_revision,r.design_version_id,
      r.build_id,r.result,r.actual_result,r.evidence_asset_id,r.executed_at,r.source,b.updated_at,b.artifact_path)
      FROM game_test_runs r JOIN game_test_cases c ON c.id=r.case_id AND c.project_id=r.project_id
      JOIN game_design_versions d ON d.id=r.design_version_id AND d.project_id=r.project_id
      JOIN game_content_objects o ON o.id=c.object_id AND o.project_id=c.project_id
      JOIN game_builds b ON b.id=r.build_id AND b.project_id=r.project_id
      WHERE r.project_id=?1 AND r.id=?2 AND r.result='passed' AND b.status='success'
        AND c.status='active' AND o.lifecycle_status NOT IN ('archived','deprecated')
        AND c.revision=r.case_revision AND c.design_version_id=r.design_version_id AND d.status='approved'
        AND NOT EXISTS(SELECT 1 FROM game_test_runs x WHERE x.project_id=r.project_id AND x.case_id=r.case_id
          AND x.build_id=r.build_id AND x.result IN ('passed','failed','blocked','skipped','unknown')
          AND (COALESCE(julianday(x.executed_at),0),x.created_at,x.id)>
              (COALESCE(julianday(r.executed_at),0),r.created_at,r.id))",
      params![project_id,id],|r|r.get(0)).optional()?;
    Ok(snapshot.map(|value| format!("{:x}", Sha256::digest(value.as_bytes()))))
}
