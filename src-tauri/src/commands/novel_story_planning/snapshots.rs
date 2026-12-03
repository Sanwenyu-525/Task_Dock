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

/// 概览专用的轻量摘要：只读 brief 与两张表的行数，不加载大纲树、剧情线明细及节点关联。
pub fn story_planning_summary_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelStoryPlanningSummary> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = story_planning_summary_in_conn(&tx, project_id)?;
        tx.commit()?;
        Ok(value)
    })
}

pub fn story_planning_summary_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelStoryPlanningSummary> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    ensure_novel_project(conn, project_id, false)?;
    let outline_nodes = conn.query_row(
        "SELECT COUNT(*) FROM novel_outline_nodes WHERE project_id = ?1",
        params![project_id],
        |row| row.get::<_, i64>(0),
    )?;
    let plotlines = conn.query_row(
        "SELECT COUNT(*) FROM novel_plotlines WHERE project_id = ?1",
        params![project_id],
        |row| row.get::<_, i64>(0),
    )?;
    Ok(NovelStoryPlanningSummary {
        brief: read_brief(conn, project_id)?,
        outline_nodes,
        plotlines,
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
        outline_revision: outline_revision_in_conn(conn, project_id)?,
        plotline_revision: plotline_revision_in_conn(conn, project_id)?,
        brief_revision: story_brief_revision_in_conn(conn, project_id)?,
        brief: read_brief(conn, project_id)?,
        nodes: query_nodes(conn, project_id)?,
        plotlines: query_plotlines(conn, project_id)?,
        node_plotlines: query_links(conn, project_id)?,
    })
}

/// 仅在只读入口提供定向删除预览；旧后端忽略新增参数时也不会执行删除。
pub fn story_planning_read_impl(
    db: &Db,
    project: &str,
    plotline_delete_id: Option<&str>,
) -> AppResult<serde_json::Value> {
    if let Some(id) = plotline_delete_id {
        return db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let value = plotline_delete_impact_in_conn(&tx, project, id)?;
            tx.commit()?;
            Ok(value)
        });
    }
    Ok(serde_json::json!(story_planning_snapshot_impl(
        db, project
    )?))
}

/// 两种预览均走只读入口；不支持的新参数在旧后端也不能触发删除。
pub fn story_planning_read_with_outline_impl(
    db: &Db,
    project: &str,
    plotline: Option<&str>,
    outline: Option<&str>,
) -> AppResult<serde_json::Value> {
    if plotline.is_some() && outline.is_some() {
        return Err(AppError::Validation("一次只能请求一种删除预览".into()));
    }
    if let Some(id) = outline {
        return db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let value = outline_delete_impact_in_conn(&tx, project, id)?;
            tx.commit()?;
            Ok(value)
        });
    }
    story_planning_read_impl(db, project, plotline)
}
