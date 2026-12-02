//! 大纲节点与同次关联保存共用事务；旧impl保留。
use super::*;
use crate::agent_access::{Principal, Source};
use serde_json::{json, Value};
pub fn outline_node_save_impl(
    db: &Db,
    project: &str,
    id: Option<String>,
    draft: NovelOutlineNodeDraft,
) -> AppResult<NovelOutlineNode> {
    db.with_transaction(|conn| {
        outline_node_save_in_conn(
            conn,
            project,
            id,
            draft,
            None,
            &Principal::local(Source::Ui),
        )
    })
}
pub fn outline_save_checked_impl(
    db: &Db,
    project: &str,
    id: Option<String>,
    draft: NovelOutlineNodeDraft,
    expected: Option<i64>,
    plotlines: Option<Vec<String>>,
) -> AppResult<Value> {
    db.with_transaction(|conn| {
        outline_save_in_conn(
            conn,
            project,
            id,
            draft,
            expected,
            plotlines,
            &Principal::local(Source::Ui),
        )
    })
}
pub fn outline_save_in_conn(
    conn: &Connection,
    project: &str,
    id: Option<String>,
    draft: NovelOutlineNodeDraft,
    expected: Option<i64>,
    plotlines: Option<Vec<String>>,
    actor: &Principal,
) -> AppResult<Value> {
    let saved = outline_node_save_in_conn(conn, project, id, draft, expected, actor)?;
    if let Some(ids) = plotlines {
        replace_node_plotlines_data(conn, project, &saved.id, ids)?;
        touch_plotlines(conn, project, actor)?;
    }
    outline_node_detail_in_conn(conn, project, &saved.id)
}
pub fn outline_node_save_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    mut draft: NovelOutlineNodeDraft,
    expected: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelOutlineNode> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    draft.parent_id = normalize_outline_ref(draft.parent_id)?;
    draft.target_chapter_id = normalize_outline_ref(draft.target_chapter_id)?;
    let title = validate_text(&draft.title, "节点标题", MAX_TITLE_CHARS, false)?;
    let summary = validate_text(&draft.summary, "节点摘要", MAX_LONG_TEXT_CHARS, true)?;
    let kind = validate_enum(&draft.node_kind, "节点类型", OUTLINE_NODE_KINDS)?;
    let status = validate_enum(&draft.status, "节点状态", OUTLINE_NODE_STATUSES)?;
    let sort_order = validate_sort_order(draft.sort_order)?;
    let id = id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    ensure_novel_project(conn, &project_id, true)?;
    check_outline_expected(conn, &project_id, expected)?;
    ensure_parent(conn, &project_id, id.as_deref(), draft.parent_id.as_deref())?;
    ensure_target_chapter(conn, &project_id, draft.target_chapter_id.as_deref())?;
    let now = now_iso();

    let saved_id = match id {
        None => {
            let parent = draft.parent_id.as_deref();
            if sibling_count(conn, &project_id, parent)? >= MAX_SIBLINGS {
                return Err(AppError::Validation(format!(
                    "同一分组最多 {MAX_SIBLINGS} 个节点"
                )));
            }
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO novel_outline_nodes
                     (id, project_id, parent_id, node_kind, title, summary, status,
                      target_chapter_id, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                params![
                    new_id,
                    project_id,
                    draft.parent_id,
                    kind,
                    title,
                    summary,
                    status,
                    draft.target_chapter_id,
                    sort_order,
                    now
                ],
            )?;
            place_node_at(
                conn,
                &project_id,
                &new_id,
                draft.parent_id.as_deref(),
                sort_order,
            )?;
            new_id
        }
        Some(node_id) => {
            let current = read_node(conn, &project_id, &node_id)?;
            conn.execute(
                "UPDATE novel_outline_nodes
                     SET node_kind = ?2, title = ?3, summary = ?4, status = ?5,
                         target_chapter_id = ?6, updated_at = ?7
                     WHERE id = ?1 AND project_id = ?8",
                params![
                    node_id,
                    kind,
                    title,
                    summary,
                    status,
                    draft.target_chapter_id,
                    now,
                    project_id
                ],
            )?;
            if current.parent_id != draft.parent_id || current.sort_order != sort_order {
                let old_parent = current.parent_id.clone();
                conn.execute(
                    "UPDATE novel_outline_nodes
                         SET parent_id = ?2, updated_at = ?3
                         WHERE id = ?1 AND project_id = ?4",
                    params![node_id, draft.parent_id, now, project_id],
                )?;
                if old_parent != draft.parent_id {
                    renumber_siblings(conn, &project_id, old_parent.as_deref())?;
                }
                place_node_at(
                    conn,
                    &project_id,
                    &node_id,
                    draft.parent_id.as_deref(),
                    sort_order,
                )?;
            }
            node_id
        }
    };
    touch_outline(conn, &project_id, actor)?;
    read_node(conn, &project_id, &saved_id)
}
