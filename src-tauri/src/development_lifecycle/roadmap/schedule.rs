use super::{scope, sql, AppError, AppResult, Db, Dependency, LifecycleRequest, RoadmapRow};
use chrono::{DateTime, NaiveDate};
use rusqlite::{params, Connection};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScheduleInput {
    pub workspace_project_id: String,
    pub kind: String,
    pub id: String,
    pub expected_revision: i64,
    pub expected_due_at: Option<String>,
    pub start_at: Option<String>,
    pub predecessor_ids: Vec<String>,
}

fn later(kind: &str, left: &str, right: &str) -> AppResult<bool> {
    let invalid = |_| AppError::Validation("日期无效，请核对开始和目标时间".into());
    if kind == "feature" {
        let date = |s: &str| {
            let day = NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(invalid)?;
            if day.to_string() != s {
                return Err(AppError::Validation("功能日期请使用 YYYY-MM-DD".into()));
            }
            Ok(day)
        };
        Ok(date(left)? > date(right)?)
    } else {
        Ok(DateTime::parse_from_rfc3339(left).map_err(invalid)?
            > DateTime::parse_from_rfc3339(right).map_err(invalid)?)
    }
}

// 依赖按项目读取，搜索和分页只能筛选展示行，不能隐去已保存的前置关系。
pub(super) fn attach(conn: &Connection, root: &str, rows: &mut [RoadmapRow]) -> AppResult<()> {
    let mut index = HashMap::new();
    for (i, r) in rows
        .iter()
        .enumerate()
        .filter(|(_, r)| r.kind == "feature" || r.kind == "task")
    {
        index.insert((r.kind.clone(), r.id.clone()), i);
    }
    if index.is_empty() {
        return Ok(());
    }
    let statement = format!("{}, visible(kind,id) AS (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?4))
        SELECT d.kind,d.item_id,d.predecessor_id,w.title,w.status,NULLIF(w.due_at,''),w.plan_id
        FROM visible v JOIN development_dependencies d ON d.workspace_project_id=?1 AND d.kind=v.kind AND d.item_id=v.id
        LEFT JOIN work_items w ON w.kind=d.kind AND w.id=d.predecessor_id
        ORDER BY d.kind,d.item_id,d.predecessor_id", sql::for_sources(&["feature","task"]));
    let plans: String = conn.query_row(
        "SELECT json_group_array(id) FROM planning_projects WHERE workspace_project_id=?1",
        [root],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(&statement)?;
    let mut cursor = stmt.query(params![
        root,
        plans,
        0,
        serde_json::to_string(&index.keys().collect::<Vec<_>>())?
    ])?;
    while let Some(r) = cursor.next()? {
        let key = (r.get::<_, String>(0)?, r.get::<_, String>(1)?);
        let Some(&i) = index.get(&key) else { continue };
        let row = &mut rows[i];
        let title: Option<String> = r.get(3)?;
        let status: Option<String> = r.get(4)?;
        let due: Option<String> = r.get(5)?;
        let visible = title.is_some()
            && (row.kind == "task" || row.planning_project_id == r.get::<_, Option<String>>(6)?);
        let mut warnings = Vec::new();
        if !visible {
            warnings.push("来源已失效，请移除依赖");
        } else {
            if status.as_deref() != Some("completed") {
                warnings.push("前置未完成");
            }
            if let (Some(end), Some(start)) = (
                due.as_deref(),
                row.start_at.as_deref().or(row.due_at.as_deref()),
            ) {
                match later(&row.kind, end, start) {
                    Ok(true) => warnings.push(if row.start_at.is_some() {
                        "前置截止晚于本项开始"
                    } else {
                        "前置截止晚于本项目标"
                    }),
                    Err(_) => warnings.push("日期待核对"),
                    _ => {}
                }
            }
        }
        row.depends_on.push(Dependency {
            id: r.get(2)?,
            title: if visible {
                title.unwrap_or_default()
            } else {
                "失效的前置项".into()
            },
            warning: (!warnings.is_empty()).then(|| warnings.join(" · ")),
        });
    }
    Ok(())
}

pub fn save(db: &Db, input: &ScheduleInput) -> AppResult<()> {
    let kind = input.kind.as_str();
    let id = input.id.as_str();
    if !matches!(kind, "task" | "feature")
        || id.trim().is_empty()
        || input.predecessor_ids.len() > 64
    {
        return Err(AppError::Validation(
            "仅支持功能或任务，每项最多 64 个前置项".into(),
        ));
    }
    let mut ids = HashSet::from([id]);
    for pred in &input.predecessor_ids {
        if !ids.insert(pred.as_str()) {
            return Err(AppError::Validation("不能依赖自身或重复选择前置项".into()));
        }
    }
    db.with_transaction(|conn| save_in_conn(conn, input, ids))
}

fn save_in_conn(conn: &Connection, input: &ScheduleInput, ids: HashSet<&str>) -> AppResult<()> {
    let kind = input.kind.as_str();
    let id = input.id.as_str();
    let scope = scope::resolve(
        conn,
        &LifecycleRequest {
            workspace_project_id: input.workspace_project_id.clone(),
            ..Default::default()
        },
    )?;
    if scope.read_only {
        return Err(AppError::Forbidden("归档项目不能修改排期".into()));
    }
    let root = &scope.root;
    let statement = format!(
        "{} SELECT id,plan_id,NULLIF(due_at,'') FROM work_items
            WHERE kind=?4 AND id IN(SELECT value FROM json_each(?5)) AND NOT archived
              AND (kind='feature' OR task_can_move)",
        sql::for_sources(&[kind])
    );
    let mut stmt = conn.prepare(&statement)?;
    let items = stmt
        .query_map(
            params![
                root,
                serde_json::to_string(&scope.selected)?,
                0,
                kind,
                serde_json::to_string(&ids)?
            ],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    (
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ),
                ))
            },
        )?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let Some((plan, due)) = items.get(id) else {
        return Err(AppError::Forbidden(
            "排期对象已归档或不属于本项目的可写范围".into(),
        ));
    };
    if items.len() != ids.len() || (kind == "feature" && items.values().any(|(p, _)| p != plan)) {
        return Err(AppError::Forbidden(
            "功能前置项必须在同一计划，任务必须正式关联当前项目且可写".into(),
        ));
    }
    if due != &input.expected_due_at {
        return Err(AppError::Conflict(
            "截止时间已变化，请刷新路线图后重试".into(),
        ));
    }
    if let Some(start) = &input.start_at {
        if later(kind, start, due.as_deref().unwrap_or(start))? {
            return Err(AppError::Validation(
                "开始时间不能晚于目标或截止时间".into(),
            ));
        }
    }
    for item in ids {
        conn.execute("INSERT INTO development_schedules(workspace_project_id,kind,item_id,feature_id,task_id)
              VALUES(?1,?2,?3,CASE WHEN ?2='feature' THEN ?3 END,CASE WHEN ?2='task' THEN ?3 END)
              ON CONFLICT(workspace_project_id,kind,item_id) DO NOTHING",params![root,kind,item])?;
    }
    if conn.execute(
        "UPDATE development_schedules SET start_at=?4,revision=revision+1
            WHERE workspace_project_id=?1 AND kind=?2 AND item_id=?3 AND revision=?5",
        params![root, kind, id, input.start_at, input.expected_revision],
    )? != 1
    {
        return Err(AppError::Conflict(
            "排期已被修改，请刷新路线图后重新核对".into(),
        ));
    }
    conn.execute("DELETE FROM development_dependencies WHERE workspace_project_id=?1 AND kind=?2 AND item_id=?3",params![root,kind,id])?;
    let cycle: bool = conn.query_row(
        "WITH RECURSIVE upstream(id) AS (
            SELECT value FROM json_each(?4) UNION
            SELECT d.predecessor_id FROM upstream u JOIN development_dependencies d
              ON d.workspace_project_id=?1 AND d.kind=?2 AND d.item_id=u.id)
            SELECT EXISTS(SELECT 1 FROM upstream WHERE id=?3)",
        params![
            root,
            kind,
            id,
            serde_json::to_string(&input.predecessor_ids)?
        ],
        |r| r.get(0),
    )?;
    if cycle {
        return Err(AppError::Validation(
            "这些前置项会形成循环依赖，请重新选择".into(),
        ));
    }
    for pred in &input.predecessor_ids {
        conn.execute(
            "INSERT INTO development_dependencies(workspace_project_id,kind,item_id,predecessor_id)
                VALUES(?1,?2,?3,?4)",
            params![root, kind, id, pred],
        )?;
    }
    Ok(())
}
