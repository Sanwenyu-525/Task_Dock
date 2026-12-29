use super::*;
use crate::commands::development_workspace::{dev_project_bases, ensure_development_project};
use crate::project_hub::service::append_project_event;
use rusqlite::{params, Connection};

#[derive(PartialEq)]
pub(super) struct Scope {
    pub repo: String,
    pub read_only: bool,
}

pub(super) fn scope(conn: &Connection, target: &Target) -> AppResult<Scope> {
    let project = &target.workspace_project_id;
    assert_workspace_scope(conn, &Actor::ui(), project)?;
    let (_, status) = ensure_development_project(conn, project, false)?;
    let repo = dev_project_bases(conn, project)?
        .into_iter()
        .find(|repo| repo.dev_project_id == target.dev_project_id && !repo.root_path.is_empty())
        .ok_or_else(|| AppError::Forbidden("构建仓库不属于当前项目或已失效".into()))?;
    Ok(Scope {
        repo: repo.root_path,
        read_only: status != "active",
    })
}

// 保留同名制品的过往执行。是否仍是同一版本，另按已核验的提交、摘要与字节判断。
const FILTER: &str = "workspace_project_id=?1 AND actor_id=?2 AND action=?3
    AND json_extract(result_json,'$.snapshot.target.devProjectId')=?4
    AND json_extract(result_json,'$.snapshot.target.buildId')=?5
    AND json_extract(result_json,'$.snapshot.target.artifactName')=?6";

pub(super) fn history(conn: &Connection, t: &Target) -> AppResult<Vec<Run>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT operation_id,result_json FROM development_lifecycle_operations
        WHERE {FILTER} ORDER BY created_at DESC,rowid DESC LIMIT 21"
    ))?;
    let rows = stmt.query_map(
        params![
            t.workspace_project_id,
            Actor::ui().id,
            ACTION,
            t.dev_project_id,
            t.build_id,
            t.artifact_name
        ],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    let mut history = Vec::new();
    for row in rows {
        let (id, raw) = row?;
        let run: Run = serde_json::from_str(&raw)?;
        if id != run.operation_id
            || run.snapshot.target.workspace_project_id != t.workspace_project_id
        {
            return Err(AppError::Conflict("测试记录与当前项目不一致".into()));
        }
        history.push(run);
    }
    Ok(history)
}

pub(super) fn record(conn: &Connection, run: &Run, digest: &str) -> AppResult<()> {
    let s = &run.snapshot;
    let t = &s.target;
    let artifact = &s.current.artifact;
    // 改名或复制同一份报告不产生第二次执行。不同构建、制品或报告仍各自保留。
    let exists: bool = conn.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM development_lifecycle_operations
        WHERE {FILTER} AND json_extract(result_json,'$.snapshot.current.commit')=?7
        AND json_extract(result_json,'$.snapshot.current.artifact.sha256')=?8
        AND json_extract(result_json,'$.snapshot.report.reportSha256')=?9)"
        ),
        params![
            t.workspace_project_id,
            Actor::ui().id,
            ACTION,
            t.dev_project_id,
            t.build_id,
            t.artifact_name,
            s.current.commit,
            artifact.sha256,
            s.report.report_sha256
        ],
        |r| r.get(0),
    )?;
    if exists && run.provenance != "local_vitest" {
        return Err(AppError::Conflict(
            "这份报告已关联当前制品，请重新读取历史记录".into(),
        ));
    }
    record_operation(
        conn,
        &Actor::ui(),
        &t.workspace_project_id,
        &run.operation_id,
        ACTION,
        digest,
        run,
    )?;
    append_project_event(
        conn,
        &t.workspace_project_id,
        ACTION,
        if run.provenance == "local_vitest" { "已执行本机制品测试" } else { "已关联制品测试报告" },
        serde_json::json!({
            "operationId":run.operation_id,"devProjectId":t.dev_project_id,"buildId":t.build_id,
            "commit":s.current.commit,"artifactName":artifact.name,"artifactSha256":artifact.sha256,
            "verdict":s.report.verdict,"passed":s.report.passed,"failed":s.report.failed,"skipped":s.report.skipped
        }),
    )
}
