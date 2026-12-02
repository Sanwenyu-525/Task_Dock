//! 大纲移动与同级完整排序使用同一个项目版本。
use super::*;
use crate::agent_access::{Principal, Source};
pub fn outline_node_move_impl(
    db: &Db,
    project: &str,
    id: &str,
    parent: Option<String>,
    order: i64,
) -> AppResult<Vec<NovelOutlineNode>> {
    outline_move_checked_impl(db, project, id, parent, order, None)
}
pub fn outline_move_checked_impl(
    db: &Db,
    project: &str,
    id: &str,
    parent: Option<String>,
    order: i64,
    expected: Option<i64>,
) -> AppResult<Vec<NovelOutlineNode>> {
    db.with_transaction(|conn| {
        outline_node_move_in_conn(
            conn,
            project,
            id,
            parent,
            order,
            expected,
            &Principal::local(Source::Ui),
        )?;
        query_nodes(conn, project)
    })
}
pub fn outline_reorder_impl(
    db: &Db,
    project: &str,
    parent: Option<String>,
    ids: Vec<String>,
) -> AppResult<Vec<NovelOutlineNode>> {
    outline_reorder_checked_impl(db, project, parent, ids, None)
}
pub fn outline_reorder_checked_impl(
    db: &Db,
    project: &str,
    parent: Option<String>,
    ids: Vec<String>,
    expected: Option<i64>,
) -> AppResult<Vec<NovelOutlineNode>> {
    db.with_transaction(|conn| {
        outline_reorder_in_conn(
            conn,
            project,
            parent,
            ids,
            expected,
            &Principal::local(Source::Ui),
        )?;
        query_nodes(conn, project)
    })
}
pub fn outline_node_move_in_conn(
    conn: &Connection,
    project_id: &str,
    node_id: &str,
    parent_id: Option<String>,
    sort_order: i64,
    expected: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    let parent_id = normalize_outline_ref(parent_id)?;
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    let node_id = node_id.trim().to_string();
    let sort_order = validate_sort_order(sort_order)?;

    ensure_novel_project(conn, &project_id, true)?;
    check_outline_expected(conn, &project_id, expected)?;
    ensure_node_in_project(conn, &project_id, &node_id)?;
    ensure_parent(conn, &project_id, Some(&node_id), parent_id.as_deref())?;
    let old_parent: Option<String> = conn.query_row(
        "SELECT parent_id FROM novel_outline_nodes WHERE id = ?1 AND project_id = ?2",
        params![node_id, project_id],
        |row| row.get(0),
    )?;
    let now = now_iso();
    conn.execute(
        "UPDATE novel_outline_nodes SET parent_id = ?2, updated_at = ?3
             WHERE id = ?1 AND project_id = ?4",
        params![node_id, parent_id, now, project_id],
    )?;
    if old_parent != parent_id {
        renumber_siblings(conn, &project_id, old_parent.as_deref())?;
    }
    place_node_at(
        conn,
        &project_id,
        &node_id,
        parent_id.as_deref(),
        sort_order,
    )?;
    touch_outline(conn, &project_id, actor)?;
    Ok(())
}
pub fn outline_reorder_in_conn(
    conn: &Connection,
    project_id: &str,
    parent_id: Option<String>,
    ordered_ids: Vec<String>,
    expected: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    let parent_id = normalize_outline_ref(parent_id)?;
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }

    ensure_novel_project(conn, &project_id, true)?;
    check_outline_expected(conn, &project_id, expected)?;
    ensure_parent(conn, &project_id, None, parent_id.as_deref())?;
    let current = sibling_ids(conn, &project_id, parent_id.as_deref(), None)?;
    if current.len() as i64 > MAX_SIBLINGS {
        return Err(AppError::Validation(format!(
            "同一分组最多 {MAX_SIBLINGS} 个节点"
        )));
    }
    if ordered_ids.len() != current.len() {
        return Err(AppError::Validation("重排必须提交完整的分组".to_string()));
    }
    let current_set: HashSet<&String> = current.iter().collect();
    let ordered_set: HashSet<&String> = ordered_ids.iter().collect();
    if ordered_set.len() != ordered_ids.len() || ordered_set != current_set {
        return Err(AppError::Validation(
            "重排 ID 集合与当前分组不一致".to_string(),
        ));
    }
    for (position, id) in ordered_ids.iter().enumerate() {
        conn.execute(
            "UPDATE novel_outline_nodes SET sort_order = ?2 WHERE id = ?1 AND project_id = ?3",
            params![id, position as i64, project_id],
        )?;
    }
    touch_outline(conn, &project_id, actor)?;
    Ok(())
}
