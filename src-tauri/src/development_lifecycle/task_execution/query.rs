use super::{task_state, AppError, AppResult, Connection, Db};
use crate::agent_access::{handoff, store};
use rusqlite::params;
use serde::{Deserialize, Serialize};

const PAGE_SIZE: u32 = 10;

// v92 以前可能保留计划 ID。项目根优先，避免把同名根的记录映射到别的项目。
pub(super) const OWNED: &str = "task_id=?2 AND (project_id=?1 OR
    (project_id IN (SELECT id FROM planning_projects WHERE workspace_project_id=?1)
     AND project_id NOT IN (SELECT id FROM workspace_projects)))";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskExecutionQuery {
    pub workspace_project_id: String,
    pub task_id: String,
    #[serde(default)]
    pub offset: u32,
    pub handoff_id: Option<String>,
    #[serde(default)]
    pub report_offset: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExecutionTarget {
    row_id: String,
    agent_id: String,
    display_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskHandoff {
    #[serde(flatten)]
    handoff: store::Handoff,
    claim_actor: Option<String>,
    target_available: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskWorkReport {
    #[serde(flatten)]
    report: store::WorkReport,
    author_kind: Option<String>,
    git_review_count: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskExecutionPage {
    workspace_project_id: String,
    task_id: String,
    task_title: String,
    task_status: String,
    task_revision: String,
    read_only: bool,
    can_assign: bool,
    agents: Vec<ExecutionTarget>,
    active_count: i64,
    claimed_handoff_id: Option<String>,
    handoffs: Vec<TaskHandoff>,
    total: i64,
    offset: u32,
    selected_handoff_id: Option<String>,
    reports: Vec<TaskWorkReport>,
    report_total: i64,
    report_offset: u32,
    git_review_count: Option<i64>,
}

fn eligible_agents(conn: &Connection, root: &str) -> AppResult<Vec<ExecutionTarget>> {
    let mut stmt = conn.prepare(
        "SELECT id,agent_id,display_name FROM mcp_agents WHERE revoked_at IS NULL AND scope='project_rw'
         ORDER BY display_name,agent_id,id",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(ExecutionTarget {
            row_id: row.get(0)?,
            agent_id: row.get(1)?,
            display_name: row.get(2)?,
        })
    })?;
    let mut targets = Vec::new();
    for row in rows {
        let target = row?;
        match handoff::require_task_agent(conn, root, &target.row_id) {
            Ok(()) => targets.push(target),
            Err(AppError::Agent(_) | AppError::Forbidden(_)) => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(targets)
}

fn handoffs(
    conn: &Connection,
    request: &TaskExecutionQuery,
    agents: &[ExecutionTarget],
) -> AppResult<Vec<TaskHandoff>> {
    let statement = format!(
        "SELECT {},to_agent_row_id,
           (SELECT CASE WHEN a.actor_kind='local' THEN 'local'
                     WHEN a.actor_kind='agent' AND a.agent_row_id=h.to_agent_row_id THEN 'agent' END
            FROM agent_activity_logs a WHERE a.resource_kind='handoff' AND a.resource_id=h.id
            AND a.project_id=h.project_id AND a.action='handoff.accept' AND a.success=1
            ORDER BY a.created_at DESC,a.rowid DESC LIMIT 1) AS claim_actor
         FROM agent_handoffs h WHERE {OWNED}
         ORDER BY CASE status WHEN 'accepted' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
            updated_at DESC,id DESC LIMIT ?3 OFFSET ?4",
        store::HANDOFF_COLS
    );
    let mut stmt = conn.prepare(&statement)?;
    let rows = stmt.query_map(
        params![
            request.workspace_project_id,
            request.task_id,
            PAGE_SIZE,
            request.offset
        ],
        |row| {
            let mut handoff = store::handoff_from_row(row)?;
            let target: Option<String> = row.get("to_agent_row_id")?;
            let target_available = agents
                .iter()
                .any(|a| Some(&a.row_id) == target.as_ref() && a.agent_id == handoff.to_agent_id);
            handoff.project_id = request.workspace_project_id.clone();
            Ok(TaskHandoff {
                claim_actor: row.get("claim_actor")?,
                handoff,
                target_available,
            })
        },
    )?;
    Ok(rows.collect::<Result<_, _>>()?)
}

// Legacy reports may omit the task but must have an exact, owned handoff.
pub(super) const REPORT_SCOPE: &str = "handoff_id=?1 AND (project_id=?2 OR
    project_id=(SELECT project_id FROM agent_handoffs WHERE id=?1))
    AND (task_id=?3 OR task_id IS NULL OR task_id='')";

fn reports(
    conn: &Connection,
    request: &TaskExecutionQuery,
    id: &str,
) -> AppResult<(i64, Vec<TaskWorkReport>)> {
    // 旧报告可以只带交接 ID。显式项目或任务冲突的记录不得出现在当前任务中。
    // id 已在当前页按项目根解析。旧报告可能使用该交接存储的原计划 ID。
    const FILTER: &str = REPORT_SCOPE;
    let total = conn.query_row(
        &format!("SELECT COUNT(*) FROM agent_work_reports WHERE {FILTER}"),
        params![id, request.workspace_project_id, request.task_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {},CASE
            WHEN agent_row_id IS NOT NULL AND source IN ('cli','mcp','rest') THEN 'agent'
            WHEN agent_row_id IS NULL AND agent_id='local' AND source IN ('ui','cli') THEN 'local'
         END AS author_kind FROM agent_work_reports WHERE {FILTER}
         ORDER BY created_at DESC,rowid DESC LIMIT ?4 OFFSET ?5",
        store::REPORT_COLS
    ))?;
    let rows = stmt.query_map(
        params![
            id,
            request.workspace_project_id,
            request.task_id,
            PAGE_SIZE,
            request.report_offset
        ],
        |row| {
            let mut report = store::report_from_row(row)?;
            report.project_id = request.workspace_project_id.clone();
            Ok(TaskWorkReport {
                report,
                author_kind: row.get("author_kind")?,
                git_review_count: None,
            })
        },
    )?;
    Ok((total, rows.collect::<Result<_, _>>()?))
}

pub fn query(db: &Db, request: &TaskExecutionQuery) -> AppResult<TaskExecutionPage> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let root = &request.workspace_project_id;
        let task = &request.task_id;
        let state = task_state(&tx, root, task)?;
        let (total, active_count, claimed_handoff_id) = tx.query_row(
            &format!(
                "SELECT count(*),count(CASE WHEN status IN ('pending','accepted') THEN 1 END),
                MIN(CASE WHEN status='accepted' THEN id END) FROM agent_handoffs WHERE {OWNED}"
            ),
            params![root, task],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let agents = eligible_agents(&tx, root)?;
        let handoffs = handoffs(&tx, request, &agents)?;
        let selected_handoff_id = match &request.handoff_id {
            Some(id) if !handoffs.iter().any(|h| &h.handoff.id == id) => {
                return Err(AppError::Conflict("交接不在本页，请刷新任务交接".into()))
            }
            Some(id) => Some(id.clone()),
            None => handoffs.first().map(|h| h.handoff.id.clone()),
        };
        let (report_total, mut reports) = match &selected_handoff_id {
            Some(id) => reports(&tx, request, id)?,
            None => (0, Vec::new()),
        };
        // Keep handoff history readable if the receipt store is unavailable.
        let counts = super::git_review::counts(
            &tx,
            root,
            task,
            reports.iter().map(|r| r.report.id.as_str()),
        )
        .ok();
        if let Some((_, by_report)) = &counts {
            for row in &mut reports {
                row.git_review_count = Some(*by_report.get(&row.report.id).unwrap_or(&0));
            }
        }
        tx.commit()?;
        Ok(TaskExecutionPage {
            workspace_project_id: root.clone(),
            task_id: task.clone(),
            can_assign: state.can_assign(),
            task_title: state.title,
            task_status: state.status,
            task_revision: state.revision,
            read_only: state.read_only,
            agents,
            active_count,
            claimed_handoff_id,
            handoffs,
            total,
            offset: request.offset,
            selected_handoff_id,
            reports,
            report_total,
            report_offset: request.report_offset,
            git_review_count: counts.map(|(total, _)| total),
        })
    })
}
