//! 小说快照查询，IPC 与 CLI 共用连接内核心。
use super::*;

pub fn story_planning_snapshot_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelStoryPlanningSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = story_planning_snapshot_in_conn(&tx, project_id)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn story_planning_snapshot_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelStoryPlanningSnapshot> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    ensure_novel_project(conn, project_id, false)?;
    Ok(NovelStoryPlanningSnapshot {
        plotline_revision: plotline_revision_in_conn(conn, project_id)?,
        brief_revision: story_brief_revision_in_conn(conn, project_id)?,
        brief: read_brief(conn, project_id)?,
        nodes: query_nodes(conn, project_id)?,
        plotlines: query_plotlines(conn, project_id)?,
        node_plotlines: query_links(conn, project_id)?,
    })
}

/// 仅在只读入口提供定向删除预览；旧后端忽略新增参数时也不会执行删除。
pub fn story_planning_read_impl(db: &Db, project: &str, plotline_delete_id: Option<&str>) -> AppResult<serde_json::Value> {
    if let Some(id) = plotline_delete_id {
        return db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let value = plotline_delete_impact_in_conn(&tx, project, id)?;
            tx.commit()?;
            Ok(value)
        });
    }
    Ok(serde_json::json!(story_planning_snapshot_impl(db, project)?))
}
