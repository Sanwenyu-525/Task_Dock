use super::*;

const FEATURE_TASK_LINK_SELECT: &str = "SELECT l.id, l.workspace_project_id, l.feature_id,
       l.task_id, l.relation, l.created_by, l.created_at,
       t.title, t.status, t.priority, t.due_at
   FROM planning_feature_task_links l
   JOIN tasks t ON t.id = l.task_id";

const TASK_FEATURE_LINK_SELECT: &str = "SELECT l.id, l.workspace_project_id, l.feature_id,
       l.task_id, l.relation, l.created_by, l.created_at,
       f.title, f.status, f.priority, f.target_date, f.project_id, p.name
   FROM planning_feature_task_links l
   JOIN planning_features f ON f.id = l.feature_id
   JOIN planning_projects p ON p.id = f.project_id";

fn validate_id(label: &str, value: &str) -> AppResult<()> {
    if value.is_empty() {
        return Err(AppError::Validation(format!("{label}不能为空")));
    }
    Ok(())
}

fn validate_link_input(workspace_project_id: &str, feature_id: &str, task_id: &str) -> AppResult<()> {
    validate_id("项目 ID", workspace_project_id)?;
    validate_id("功能 ID", feature_id)?;
    validate_id("任务 ID", task_id)
}

fn validate_relation(relation: &str) -> AppResult<()> {
    if !FEATURE_TASK_RELATIONS.contains(&relation) {
        return Err(AppError::Validation(format!(
            "未知关系类型: {relation}（仅支持 implements / tests / supports）"
        )));
    }
    Ok(())
}

fn workspace_project_status(conn: &Connection, workspace_project_id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT status FROM workspace_projects WHERE id = ?1",
        rusqlite::params![workspace_project_id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("项目不存在: {workspace_project_id}")))
}

fn ensure_project_writable(conn: &Connection, workspace_project_id: &str) -> AppResult<()> {
    let status = workspace_project_status(conn, workspace_project_id)?;
    if status == "archived" {
        return Err(AppError::Validation(
            "归档项目的需求关系为只读".into(),
        ));
    }
    Ok(())
}

fn feature_workspace_project(conn: &Connection, feature_id: &str) -> AppResult<String> {
    let scope: Option<Option<String>> = conn
        .query_row(
            "SELECT p.workspace_project_id
               FROM planning_features f
               JOIN planning_projects p ON p.id = f.project_id
              WHERE f.id = ?1",
            rusqlite::params![feature_id],
            |row| row.get(0),
        )
        .optional()?;
    match scope {
        None => Err(AppError::NotFound(format!("功能不存在: {feature_id}"))),
        Some(Some(value)) if !value.trim().is_empty() => Ok(value),
        _ => Err(AppError::Validation(format!(
            "功能未归属项目根: {feature_id}"
        ))),
    }
}

fn ensure_feature_scope(
    conn: &Connection,
    workspace_project_id: &str,
    feature_id: &str,
) -> AppResult<()> {
    let scope = feature_workspace_project(conn, feature_id)?;
    if scope != workspace_project_id {
        return Err(AppError::Forbidden("功能不属于该项目".into()));
    }
    Ok(())
}

fn ensure_feature_writable(conn: &Connection, feature_id: &str) -> AppResult<()> {
    let archived: i64 = conn.query_row(
        "SELECT p.archived
           FROM planning_features f
           JOIN planning_projects p ON p.id = f.project_id
          WHERE f.id = ?1",
        rusqlite::params![feature_id],
        |row| row.get(0),
    )?;
    if archived != 0 {
        return Err(AppError::Validation(
            "归档计划的需求关系为只读".into(),
        ));
    }
    Ok(())
}

fn task_exists(conn: &Connection, task_id: &str) -> AppResult<bool> {
    let exists: i64 = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?1)",
        rusqlite::params![task_id],
        |row| row.get(0),
    )?;
    Ok(exists != 0)
}

fn task_in_project(
    conn: &Connection,
    workspace_project_id: &str,
    task_id: &str,
) -> AppResult<bool> {
    let linked: i64 = conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM workspace_task_links
             WHERE project_id = ?1 AND task_id = ?2
         ) OR EXISTS(
            SELECT 1 FROM task_plan_links
             WHERE project_id = ?1 AND task_id = ?2
         )",
        rusqlite::params![workspace_project_id, task_id],
        |row| row.get(0),
    )?;
    Ok(linked != 0)
}

fn row_to_feature_task_link(row: &rusqlite::Row<'_>) -> rusqlite::Result<FeatureTaskLink> {
    Ok(FeatureTaskLink {
        id: row.get(0)?,
        workspace_project_id: row.get(1)?,
        feature_id: row.get(2)?,
        task_id: row.get(3)?,
        relation: row.get(4)?,
        created_by: row.get(5)?,
        created_at: row.get(6)?,
        task_title: row.get(7)?,
        task_status: row.get(8)?,
        task_priority: row.get(9)?,
        task_due_at: row.get(10)?,
    })
}

fn row_to_task_feature_link(row: &rusqlite::Row<'_>) -> rusqlite::Result<TaskFeatureLink> {
    Ok(TaskFeatureLink {
        id: row.get(0)?,
        workspace_project_id: row.get(1)?,
        feature_id: row.get(2)?,
        task_id: row.get(3)?,
        relation: row.get(4)?,
        created_by: row.get(5)?,
        created_at: row.get(6)?,
        feature_title: row.get(7)?,
        feature_status: row.get(8)?,
        feature_priority: row.get(9)?,
        feature_target_date: row.get(10)?,
        project_id: row.get(11)?,
        project_name: row.get(12)?,
    })
}

fn fetch_feature_task_link(
    conn: &Connection,
    workspace_project_id: &str,
    feature_id: &str,
    task_id: &str,
    relation: &str,
) -> AppResult<FeatureTaskLink> {
    let sql = format!(
        "{FEATURE_TASK_LINK_SELECT}
          WHERE l.workspace_project_id = ?1
            AND l.feature_id = ?2
            AND l.task_id = ?3
            AND l.relation = ?4"
    );
    conn.query_row(
        &sql,
        rusqlite::params![workspace_project_id, feature_id, task_id, relation],
        row_to_feature_task_link,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("功能任务关系不存在".into()))
}

pub fn add_feature_task_link_inner(
    conn: &Connection,
    workspace_project_id: &str,
    feature_id: &str,
    task_id: &str,
    relation: &str,
    created_by: &str,
) -> AppResult<FeatureTaskLink> {
    ensure_project_writable(conn, workspace_project_id)?;
    ensure_feature_scope(conn, workspace_project_id, feature_id)?;
    ensure_feature_writable(conn, feature_id)?;
    if !task_exists(conn, task_id)? {
        return Err(AppError::NotFound(format!("任务不存在: {task_id}")));
    }
    if !task_in_project(conn, workspace_project_id, task_id)? {
        return Err(AppError::Validation(
            "任务尚未关联到该项目，请先在项目里关联任务".into(),
        ));
    }

    // This shared entry point also serves the roadmap. Only new development
    // relationships require a writable task source; historical idempotent reads
    // and other workspace kinds retain their existing behavior.
    let existing: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM planning_feature_task_links
         WHERE workspace_project_id=?1 AND feature_id=?2 AND task_id=?3 AND relation=?4)",
        rusqlite::params![workspace_project_id, feature_id, task_id, relation],
        |row| row.get(0),
    )?;
    if !existing && conn.query_row(
        "SELECT kind='development' FROM workspace_projects WHERE id=?1",
        [workspace_project_id],
        |row| row.get::<_, bool>(0),
    )? {
        crate::development_lifecycle::links::guard::require_new_task_relation_source(
            conn, workspace_project_id, task_id,
        )?;
    }

    let id = uuid::Uuid::new_v4().to_string();
    let created_at = crate::agents::now_iso();
    conn.execute(
        "INSERT OR IGNORE INTO planning_feature_task_links
            (id, workspace_project_id, feature_id, task_id, relation, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![
            id,
            workspace_project_id,
            feature_id,
            task_id,
            relation,
            created_by,
            created_at
        ],
    )?;
    fetch_feature_task_link(conn, workspace_project_id, feature_id, task_id, relation)
}

pub fn add_feature_task_link_impl(
    db: &Db,
    workspace_project_id: &str,
    feature_id: &str,
    task_id: &str,
    relation: &str,
    created_by: &str,
) -> AppResult<FeatureTaskLink> {
    let workspace_project_id = workspace_project_id.trim();
    let feature_id = feature_id.trim();
    let task_id = task_id.trim();
    let relation = relation.trim();
    validate_link_input(workspace_project_id, feature_id, task_id)?;
    validate_relation(relation)?;
    let created_by = created_by.trim();
    if created_by.chars().count() > 64 {
        return Err(AppError::Validation("创建者标识过长".into()));
    }
    db.with_transaction(|conn| {
        add_feature_task_link_inner(
            conn,
            workspace_project_id,
            feature_id,
            task_id,
            relation,
            created_by,
        )
    })
}

pub fn remove_feature_task_link_impl(
    db: &Db,
    workspace_project_id: &str,
    feature_id: &str,
    task_id: &str,
    relation: &str,
) -> AppResult<()> {
    let workspace_project_id = workspace_project_id.trim();
    let feature_id = feature_id.trim();
    let task_id = task_id.trim();
    let relation = relation.trim();
    validate_link_input(workspace_project_id, feature_id, task_id)?;
    validate_relation(relation)?;
    db.with_transaction(|conn| {
        ensure_project_writable(conn, workspace_project_id)?;
        ensure_feature_scope(conn, workspace_project_id, feature_id)?;
        ensure_feature_writable(conn, feature_id)?;
        let removed = conn.execute(
            "DELETE FROM planning_feature_task_links
              WHERE workspace_project_id = ?1
                AND feature_id = ?2
                AND task_id = ?3
                AND relation = ?4",
            rusqlite::params![workspace_project_id, feature_id, task_id, relation],
        )?;
        if removed == 0 {
            return Err(AppError::NotFound("功能任务关系不存在".into()));
        }
        Ok(())
    })
}

pub fn list_feature_task_links_impl(
    db: &Db,
    workspace_project_id: &str,
    feature_id: &str,
) -> AppResult<Vec<FeatureTaskLink>> {
    let workspace_project_id = workspace_project_id.trim();
    let feature_id = feature_id.trim();
    validate_id("项目 ID", workspace_project_id)?;
    validate_id("功能 ID", feature_id)?;
    db.with_read(|conn| {
        workspace_project_status(conn, workspace_project_id)?;
        ensure_feature_scope(conn, workspace_project_id, feature_id)?;
        let sql = format!(
            "{FEATURE_TASK_LINK_SELECT}
              WHERE l.workspace_project_id = ?1 AND l.feature_id = ?2
              ORDER BY l.created_at, l.id"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            rusqlite::params![workspace_project_id, feature_id],
            row_to_feature_task_link,
        )?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

pub fn list_task_feature_links_impl(
    db: &Db,
    workspace_project_id: &str,
    task_id: &str,
) -> AppResult<Vec<TaskFeatureLink>> {
    let workspace_project_id = workspace_project_id.trim();
    let task_id = task_id.trim();
    validate_id("项目 ID", workspace_project_id)?;
    validate_id("任务 ID", task_id)?;
    db.with_read(|conn| {
        workspace_project_status(conn, workspace_project_id)?;
        if !task_exists(conn, task_id)? {
            return Err(AppError::NotFound(format!("任务不存在: {task_id}")));
        }
        let sql = format!(
            "{TASK_FEATURE_LINK_SELECT}
              WHERE l.workspace_project_id = ?1 AND l.task_id = ?2
              ORDER BY l.created_at, l.id"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            rusqlite::params![workspace_project_id, task_id],
            row_to_task_feature_link,
        )?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

#[tauri::command]
pub fn planning_add_feature_task_link(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    feature_id: String,
    task_id: String,
    relation: String,
    created_by: Option<String>,
) -> AppResult<FeatureTaskLink> {
    add_feature_task_link_impl(
        &db,
        &workspace_project_id,
        &feature_id,
        &task_id,
        &relation,
        created_by.as_deref().unwrap_or(""),
    )
}

#[tauri::command]
pub fn planning_remove_feature_task_link(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    feature_id: String,
    task_id: String,
    relation: String,
) -> AppResult<()> {
    remove_feature_task_link_impl(
        &db,
        &workspace_project_id,
        &feature_id,
        &task_id,
        &relation,
    )
}

#[tauri::command]
pub fn planning_list_feature_task_links(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    feature_id: String,
) -> AppResult<Vec<FeatureTaskLink>> {
    list_feature_task_links_impl(&db, &workspace_project_id, &feature_id)
}

#[tauri::command]
pub fn planning_list_task_feature_links(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    task_id: String,
) -> AppResult<Vec<TaskFeatureLink>> {
    list_task_feature_links_impl(&db, &workspace_project_id, &task_id)
}
