//! 大纲级联删除导致剧情线关联减少时，在同一事务推进聚合版本。
use super::*;
pub fn outline_node_delete_impl(
    db: &Db,
    project: &str,
    node: &str,
    cascade: bool,
) -> AppResult<()> {
    let actor = crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
    db.with_transaction(|conn| outline_node_delete_in_conn(conn, project, node, cascade, &actor))
}
pub fn outline_node_delete_in_conn(
    conn: &Connection,
    project_id: &str,
    node_id: &str,
    cascade_children: bool,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    let project_id = project_id.trim().to_string();
    let node_id = node_id.trim().to_string();
    if project_id.is_empty() || node_id.is_empty() {
        return Err(AppError::Validation("项目与节点 ID 不能为空".to_string()));
    }
    ensure_novel_project(conn, &project_id, true)?;
    let before: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_outline_node_plotlines WHERE project_id=?1",
        [&project_id],
        |r| r.get(0),
    )?;
    ensure_node_in_project(conn, &project_id, &node_id)?;
    let children: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_outline_nodes
             WHERE project_id = ?1 AND parent_id = ?2",
        params![project_id, node_id],
        |row| row.get(0),
    )?;
    if children > 0 && !cascade_children {
        return Err(AppError::Validation(format!(
            "该节点有 {children} 个子节点，请确认级联删除后再试"
        )));
    }
    conn.execute(
        "DELETE FROM novel_outline_nodes WHERE id = ?1 AND project_id = ?2",
        params![node_id, project_id],
    )?;
    let after: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_outline_node_plotlines WHERE project_id=?1",
        [&project_id],
        |r| r.get(0),
    )?;
    if before != after {
        touch_plotlines(conn, &project_id, actor)?;
    }
    Ok(())
}
