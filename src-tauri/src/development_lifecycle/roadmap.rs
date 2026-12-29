use super::{query, scope, sql, LifecycleRequest};
use crate::{
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, params_from_iter, types::Value};
use serde::Serialize;
use std::{collections::BTreeMap, sync::Arc};
use tauri::State;
pub mod impact;
mod schedule;
pub use schedule::{save, ScheduleInput};

#[derive(Serialize, Clone)]
pub struct Dependency {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadmapRow {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub planning_project_id: Option<String>,
    pub start_at: Option<String>,
    pub due_at: Option<String>,
    pub depends_on: Vec<Dependency>,
    pub schedule_revision: Option<i64>,
}
#[derive(Serialize)]
pub struct Roadmap {
    pub rows: Vec<RoadmapRow>,
    pub total: usize,
    pub truncated: bool,
}

pub fn read(db: &Db, request: &LifecycleRequest) -> AppResult<Roadmap> {
    db.with_read(|conn| read_transaction(conn, request))
}

fn read_transaction(conn: &rusqlite::Connection, request: &LifecycleRequest) -> AppResult<Roadmap> {
    let tx = conn.unchecked_transaction()?;

    let scope = scope::resolve(&tx, request)?;
    let filter = request.type_filter.as_deref().unwrap_or("");
    let search = request.query.as_deref().unwrap_or("").trim();
    if search.chars().count() > 500 {
        return Err(AppError::Validation("路线图搜索词过长".into()));
    }
    let mut values = query::base_values(&scope)?;
    values.push(Value::Text(filter.into()));
    values.push(Value::Text(search.into()));
    values.push(Value::Text(
        request.status_filter.clone().unwrap_or_default(),
    ));
    values.push(Value::Text(
        request.priority_filter.clone().unwrap_or_default(),
    ));
    let limit = request.limit.unwrap_or(200).clamp(1, 500) as usize;
    let cte = format!("{}, schedule AS (
          SELECT w.id,w.kind,w.title,w.plan_id,s.start_at,NULLIF(w.due_at,'') AS due_at,w.status,CAST(w.priority AS TEXT) AS priority,
            CASE WHEN NOT w.archived AND (w.kind='feature' OR w.task_can_move) THEN COALESCE(s.revision,0) END AS schedule_revision
          FROM work_items w LEFT JOIN development_schedules s ON s.workspace_project_id=?1 AND s.kind=w.kind AND s.item_id=w.id
          WHERE w.kind IN ('feature','task')
          UNION ALL SELECT m.id,m.kind,m.name,p.id,CASE WHEN m.kind='phase' THEN NULLIF(m.start_date,'') END,NULLIF(m.target_date,''),NULL,NULL,NULL
          FROM planning_milestones m JOIN selected_plans p ON p.id=m.project_id
        ) SELECT id,kind,title,plan_id,start_at,due_at,count(*) OVER(),schedule_revision FROM schedule
          WHERE (?4='' OR kind=?4) AND (?5='' OR instr(lower(title),lower(?5))>0)
            AND (?6='' OR status=?6 OR kind||':'||status=?6)
            AND (?7='' OR priority=?7 OR kind||':'||priority=?7)
          ORDER BY due_at IS NULL, due_at, title,id LIMIT {limit}",sql::WORK_ITEMS);
    let mut stmt = tx.prepare(&cte)?;
    let mut rows = Vec::new();
    let mut total = 0;
    let mut cursor = stmt.query(params_from_iter(values))?;
    while let Some(r) = cursor.next()? {
        total = r.get::<_, i64>(6)? as usize;
        rows.push(RoadmapRow {
            id: r.get(0)?,
            kind: r.get(1)?,
            title: r.get(2)?,
            planning_project_id: r.get(3)?,
            start_at: r.get(4)?,
            due_at: r.get(5)?,
            depends_on: Vec::new(),
            schedule_revision: if scope.read_only { None } else { r.get(7)? },
        });
    }
    drop(cursor);
    drop(stmt);
    let phase_ids = rows
        .iter()
        .filter(|r| r.kind == "phase")
        .map(|r| &r.id)
        .collect::<Vec<_>>();
    let mut deps = tx.prepare(
        "SELECT d.phase_id,b.id,b.name FROM plan_dependencies d
            JOIN planning_milestones a ON a.id=d.phase_id AND a.kind='phase'
            JOIN planning_milestones b ON b.id=d.depends_on_phase_id AND b.kind='phase'
            JOIN planning_projects p ON p.id=b.project_id AND p.workspace_project_id=d.project_id
            WHERE d.project_id=?1 AND a.id IN(SELECT value FROM json_each(?2))
              AND b.project_id IN(SELECT value FROM json_each(?3)) ORDER BY a.id,b.sort_order,b.id",
    )?;
    let mut by_phase = BTreeMap::<String, Vec<Dependency>>::new();
    for row in deps.query_map(
        params![
            scope.root,
            serde_json::to_string(&phase_ids)?,
            serde_json::to_string(&scope.selected)?
        ],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                Dependency {
                    id: r.get(1)?,
                    title: r.get(2)?,
                    warning: None,
                },
            ))
        },
    )? {
        let (phase, dep) = row?;
        by_phase.entry(phase).or_default().push(dep);
    }
    for row in &mut rows {
        if row.kind == "phase" {
            row.depends_on = by_phase.remove(&row.id).unwrap_or_default();
        }
    }
    drop(deps);
    schedule::attach(&tx, &scope.root, &mut rows)?;
    tx.commit()?;
    Ok(Roadmap {
        truncated: total > rows.len(),
        rows,
        total,
    })
}

#[tauri::command]
pub fn development_lifecycle_schedule_save(
    db: State<'_, Arc<Db>>,
    input: ScheduleInput,
) -> AppResult<()> {
    save(&db, &input)
}

#[tauri::command]
pub fn development_lifecycle_roadmap(
    db: State<'_, Arc<Db>>,
    request: LifecycleRequest,
) -> AppResult<Roadmap> {
    read(&db, &request)
}
