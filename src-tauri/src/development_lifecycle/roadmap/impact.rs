//! 单次只读快照。筛选、分页只影响入口，不截断项目内的依赖链。
use super::{scope, sql, AppError, AppResult, Db, LifecycleRequest};
use rusqlite::params;
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    pub title: String,
    pub plan_id: Option<String>,
    pub status: Option<String>,
    pub start_at: Option<String>,
    pub due_at: Option<String>,
    pub missing: usize,
    pub predecessors: Vec<String>,
}

pub fn read(db: &Db, root: &str, kind: &str, id: &str) -> AppResult<Vec<Node>> {
    if !matches!(kind, "feature" | "task" | "phase") || id.is_empty() {
        return Err(AppError::Validation("请选择功能、任务或计划阶段".into()));
    }
    db.with_read(|conn| read_in_conn(conn, root, kind, id))
}

fn read_in_conn(
    conn: &rusqlite::Connection,
    root: &str,
    kind: &str,
    id: &str,
) -> AppResult<Vec<Node>> {
    let tx = conn.unchecked_transaction()?;
    let scope = scope::resolve(
        &tx,
        &LifecycleRequest {
            workspace_project_id: root.into(),
            plan_scope: Some("history".into()),
            ..Default::default()
        },
    )?;
    let prefix = sql::for_sources(&[if kind == "phase" { "feature" } else { kind }]);
    let items = if kind == "phase" {
        "SELECT m.id,m.name,m.project_id,NULL,m.start_date,m.target_date
             FROM planning_milestones m JOIN selected_plans p ON p.id=m.project_id WHERE m.kind='phase'"
    } else {
        "SELECT w.id,w.title,w.plan_id,w.status,s.start_at,w.due_at FROM work_items w
             LEFT JOIN development_schedules s ON s.workspace_project_id=?1 AND s.kind=w.kind AND s.item_id=w.id"
    };
    let edges = if kind == "phase" {
        "SELECT phase_id,depends_on_phase_id FROM plan_dependencies WHERE project_id=?1"
    } else {
        "SELECT item_id,predecessor_id FROM development_dependencies WHERE workspace_project_id=?1 AND kind=?4"
    };
    let query=format!("{prefix},
           nodes(id,title,plan,status,start,due) AS ({items}),
           raw(child,parent) AS ({edges}),
           edges(child,parent) AS (
             SELECT DISTINCT d.child,d.parent FROM raw d JOIN nodes a ON a.id=d.child JOIN nodes b ON b.id=d.parent
             WHERE ?4<>'feature' OR a.plan=b.plan
           ),
           adjacent(a,b) AS (SELECT child,parent FROM edges UNION ALL SELECT parent,child FROM edges),
           connected(id) AS (
             SELECT id FROM nodes WHERE id=?5
             UNION SELECT a.b FROM connected c JOIN adjacent a ON a.a=c.id LIMIT 2001
           )
           SELECT n.id,n.title,n.plan,n.status,NULLIF(n.start,''),NULLIF(n.due,''),
             (SELECT count(DISTINCT parent) FROM raw WHERE child=n.id) - count(e.parent),
             json_group_array(e.parent) FILTER (WHERE e.parent IS NOT NULL)
           FROM connected c JOIN nodes n ON n.id=c.id LEFT JOIN edges e ON e.child=c.id
           GROUP BY n.id ORDER BY n.id");
    let mut stmt = tx.prepare(&query)?;
    let mut cursor = stmt.query(params![
        scope.root,
        serde_json::to_string(&scope.selected)?,
        0,
        kind,
        id
    ])?;
    let mut out = Vec::new();
    let mut count = 0;
    while let Some(r) = cursor.next()? {
        let mut predecessors: Vec<String> = serde_json::from_str(&r.get::<_, String>(7)?)?;
        predecessors.sort();
        count += predecessors.len();
        if out.len() >= 2000 || count > 10000 {
            return Err(AppError::Validation(
                "依赖网络超过 2000 项或 10000 条关系，无法完整分析".into(),
            ));
        }
        out.push(Node {
            id: r.get(0)?,
            title: r.get(1)?,
            plan_id: r.get(2)?,
            status: r.get(3)?,
            start_at: r.get(4)?,
            due_at: r.get(5)?,
            missing: r.get(6)?,
            predecessors,
        });
    }
    if out.is_empty() {
        return Err(AppError::NotFound("排期对象已移除或不属于本项目".into()));
    }
    drop(cursor);
    drop(stmt);
    tx.commit()?;
    Ok(out)
}

#[tauri::command(async)]
pub fn development_schedule_impact(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    kind: String,
    id: String,
) -> AppResult<Vec<Node>> {
    read(&db, &workspace_project_id, &kind, &id)
}
