//! 节点关联写入也推进剧情线聚合版本，防止旧删除确认遗漏新关联。
use super::*;
pub fn node_plotlines_set_impl(
    db: &Db,
    project: &str,
    node: &str,
    ids: Vec<String>,
) -> AppResult<Vec<NovelNodePlotlineLink>> {
    let actor = crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
    db.with_transaction(|conn| node_plotlines_set_in_conn(conn, project, node, ids, &actor))
}
pub fn node_plotlines_set_checked_impl(
    db: &Db,
    project: &str,
    node: &str,
    ids: Vec<String>,
    expected: Option<i64>,
) -> AppResult<Vec<NovelNodePlotlineLink>> {
    let actor = crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
    db.with_transaction(|conn| {
        check_outline_expected(conn, project, expected)?;
        node_plotlines_set_in_conn(conn, project, node, ids, &actor)
    })
}
pub fn node_plotlines_set_in_conn(
    conn: &Connection,
    project: &str,
    node: &str,
    ids: Vec<String>,
    actor: &crate::agent_access::Principal,
) -> AppResult<Vec<NovelNodePlotlineLink>> {
    let result = replace_node_plotlines_data(conn, project, node, ids)?;
    touch_plotlines(conn, project, actor)?;
    touch_outline(conn, project, actor)?;
    Ok(result)
}
pub(super) fn replace_node_plotlines_data(
    conn: &Connection,
    project_id: &str,
    node_id: &str,
    plotline_ids: Vec<String>,
) -> AppResult<Vec<NovelNodePlotlineLink>> {
    let project_id = project_id.trim().to_string();
    let node_id = node_id.trim().to_string();
    if project_id.is_empty() || node_id.is_empty() {
        return Err(AppError::Validation("项目与节点 ID 不能为空".to_string()));
    }
    if plotline_ids.len() > MAX_NODE_PLOTLINES {
        return Err(AppError::Validation(format!(
            "一个节点最多关联 {MAX_NODE_PLOTLINES} 条剧情线"
        )));
    }
    let unique: Vec<String> = plotline_ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    ensure_novel_project(conn, &project_id, true)?;

    ensure_node_in_project(conn, &project_id, &node_id)?;
    for plotline_id in &unique {
        ensure_plotline_in_project(conn, &project_id, plotline_id)?;
    }
    conn.execute(
        "DELETE FROM novel_outline_node_plotlines
             WHERE project_id = ?1 AND node_id = ?2",
        params![project_id, node_id],
    )?;
    let now = now_iso();
    for plotline_id in &unique {
        conn.execute(
            "INSERT INTO novel_outline_node_plotlines
                 (id, project_id, node_id, plotline_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                node_id,
                plotline_id,
                now
            ],
        )?;
    }
    query_links(conn, &project_id)
}
