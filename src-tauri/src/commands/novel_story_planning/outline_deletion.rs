//! 大纲级联删除导致剧情线关联减少时，在同一事务推进聚合版本。
use super::*;
pub fn outline_node_delete_impl(
    db: &Db,
    project: &str,
    node: &str,
    cascade: bool,
) -> AppResult<()> {
    outline_delete_checked_impl(db, project, node, cascade, None, None)
}
pub fn outline_delete_checked_impl(
    db: &Db,
    project: &str,
    node: &str,
    cascade: bool,
    expected: Option<i64>,
    hash: Option<&str>,
) -> AppResult<()> {
    let actor = crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
    db.with_transaction(|conn| {
        outline_delete_checked_in_conn(conn, project, node, cascade, expected, hash, &actor)
    })
}
pub fn outline_delete_checked_in_conn(
    conn: &Connection,
    project: &str,
    node: &str,
    cascade: bool,
    expected: Option<i64>,
    hash: Option<&str>,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project, true)?;
    check_outline_expected(conn, project, expected)?;
    if let Some(hash) = hash {
        let current = outline_delete_impact_in_conn(conn, project, node)?;
        if current["previewHash"].as_str() != Some(hash) {
            return Err(AppError::Conflict(
                "大纲子树、关联或弧光引用已变化，请重新预览并确认".into(),
            ));
        }
    }
    outline_node_delete_in_conn(conn, project, node, cascade, actor)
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
    let refs = crate::commands::novel_arcs_threads::capture_arc_outline_references(
        conn,
        &project_id,
        &node_id,
    )?;
    super::delete_references::detach_current_references(
        conn,
        &project_id,
        &node_id,
        super::delete_references::ReferenceTarget::Outline,
        actor,
    )?;
    conn.execute(
        "DELETE FROM novel_outline_nodes WHERE id = ?1 AND project_id = ?2",
        params![node_id, project_id],
    )?;
    crate::commands::novel_arcs_threads::finish_arc_outline_references(conn, refs, actor)?;
    let after: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_outline_node_plotlines WHERE project_id=?1",
        [&project_id],
        |r| r.get(0),
    )?;
    if before != after {
        touch_plotlines(conn, &project_id, actor)?;
    }
    touch_outline(conn, &project_id, actor)?;
    Ok(())
}
