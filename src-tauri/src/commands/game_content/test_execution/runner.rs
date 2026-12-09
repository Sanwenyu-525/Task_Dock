use super::super::test_runs::create_run_in_conn;
use super::super::test_types::GameContentTestRunInput;
use super::files::observe_artifact;
use super::{load_execution, validate_request_context, GameTestExecution, EXECUTOR_ID};
use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};

fn paths(conn: &Connection, request: &GameTestExecution) -> AppResult<(String, String)> {
    Ok(conn.query_row(
        "SELECT p.root_path,b.artifact_path FROM workspace_projects p
        JOIN game_builds b ON b.project_id=p.id WHERE p.id=?1 AND b.id=?2",
        params![request.project_id, request.build_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?)
}

/// Desktop human action only. Agent interfaces expose requests and reads, never this runner.
/// No DB connection is held while opening or hashing the artifact.
pub fn game_test_execution_run_impl(
    db: &Db,
    project_id: &str,
    request_id: &str,
) -> AppResult<GameTestExecution> {
    let (request, root, path) = db.with_read(|conn| {
        let request = load_execution(conn, project_id, request_id)?;
        crate::commands::game_workspace::ensure_game_project(conn, project_id, false)?;
        if request.status == "completed" {
            return Ok((request, String::new(), String::new()));
        }
        validate_request_context(conn, &request)?;
        let (root, path) = paths(conn, &request)?;
        Ok((request, root, path))
    })?;
    if request.status == "completed" {
        return Ok(request);
    }
    let started_at = now_iso();
    let observation = observe_artifact(&root, &path);
    let completed_at = now_iso();
    let environment = format!(
        "{} / {} / Task Dock {}",
        std::env::consts::OS,
        std::env::consts::ARCH,
        env!("CARGO_PKG_VERSION")
    );
    // Authorization and all request baselines are checked again after the unlocked filesystem work.
    let result = db.with_transaction(|conn| {
        let latest=load_execution(conn,project_id,request_id)?;
        if latest.status=="completed" {return Ok(latest);}
        validate_request_context(conn,&latest)?;
        let (current_root,current_path)=paths(conn,&latest)?;
        if current_root!=root || current_path!=path {return Err(AppError::Conflict("项目根目录或构建产物登记已变化".into()));}
        if let Ok(observed) = &observation {
            observed.ensure_current(&root, &path).map_err(|failure| failure.error)?;
        }
        let (result,reason)=match &observation {
            Ok(observed) if observed.sha256==latest.expected_sha256 =>
                ("passed","产物 SHA-256 与请求预期一致".to_owned()),
            Ok(_) => ("failed","产物 SHA-256 与请求预期不一致".to_owned()),
            Err(error) => ("blocked",error.user_message()),
        };
        let actual_sha=observation.as_ref().ok().map(|o|o.sha256.clone());
        let run=create_run_in_conn(conn,GameContentTestRunInput {
            project_id:latest.project_id.clone(),object_id:latest.object_id.clone(),case_id:latest.case_id.clone(),
            expected_case_revision:Some(latest.case_revision),build_id:latest.build_id.clone(),result:result.into(),
            actual_result:format!("{}；expected={}；actual={}",reason,latest.expected_sha256,actual_sha.as_deref().unwrap_or("unavailable")),
            source:Some("automated".into()),executed_by:EXECUTOR_ID.into(),executed_at:completed_at.clone(),
            environment:environment.clone(),note:"仅验证构建产物完整性；不代表玩法、性能或完整验收通过".into(),
            ..Default::default()
        })?;
        conn.execute("INSERT INTO game_test_execution_receipts
            (execution_id,project_id,run_id,executor_id,environment,started_at,completed_at,result,reason,
             actual_sha256,artifact_path,artifact_size,artifact_modified)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![latest.id,project_id,run.id,EXECUTOR_ID,environment,started_at,completed_at,result,reason,actual_sha,
                observation.as_ref().ok().map(|o|o.path.as_str()).unwrap_or(""),
                observation.as_ref().ok().map(|o|o.size),observation.as_ref().ok().map(|o|o.modified.as_str())])?;
        conn.execute("UPDATE game_test_execution_requests SET status='completed' WHERE id=?1 AND project_id=?2 AND status='requested'",
            params![latest.id,project_id])?;
        load_execution(conn,project_id,request_id)
    })?;
    if let Ok(observed) = &observation {
        super::evidence_cache::remember_execution(observed, &completed_at);
    }
    Ok(result)
}
