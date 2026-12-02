//! 小说快照查询，IPC 与 CLI 共用连接内核心。
use super::*;

pub fn story_planning_snapshot_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelStoryPlanningSnapshot> {
    db.with_read(|conn| story_planning_snapshot_in_conn(conn, project_id))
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
        brief_revision: story_brief_revision_in_conn(conn, project_id)?,
        brief: read_brief(conn, project_id)?,
        nodes: query_nodes(conn, project_id)?,
        plotlines: query_plotlines(conn, project_id)?,
        node_plotlines: query_links(conn, project_id)?,
    })
}
