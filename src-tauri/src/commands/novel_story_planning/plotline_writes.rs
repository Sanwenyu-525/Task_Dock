//! 剧情线写入：业务与项目级聚合版本同事务。
use super::*;
use crate::agent_access::{Principal, Source};

pub fn plotline_save_impl(
    db: &Db,
    project: &str,
    id: Option<String>,
    draft: NovelPlotlineDraft,
) -> AppResult<NovelPlotline> {
    plotline_save_checked_impl(db, project, id, draft, None)
}
pub fn plotline_save_checked_impl(
    db: &Db,
    project: &str,
    id: Option<String>,
    draft: NovelPlotlineDraft,
    expected: Option<i64>,
) -> AppResult<NovelPlotline> {
    db.with_transaction(|conn| {
        plotline_save_in_conn(
            conn,
            project,
            id,
            draft,
            expected,
            &Principal::local(Source::Ui),
        )
    })
}
pub fn plotline_delete_impl(db: &Db, project: &str, id: &str) -> AppResult<()> {
    plotline_delete_checked_impl(db, project, id, None, None)
}
pub fn plotline_delete_checked_impl(
    db: &Db,
    project: &str,
    id: &str,
    expected: Option<i64>,
    hash: Option<&str>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        plotline_delete_in_conn(
            conn,
            project,
            id,
            expected,
            hash,
            &Principal::local(Source::Ui),
        )
    })
}
pub fn plotline_reorder_impl(
    db: &Db,
    project: &str,
    ids: Vec<String>,
) -> AppResult<Vec<NovelPlotline>> {
    plotline_reorder_checked_impl(db, project, ids, None)
}
pub fn plotline_reorder_checked_impl(
    db: &Db,
    project: &str,
    ids: Vec<String>,
    expected: Option<i64>,
) -> AppResult<Vec<NovelPlotline>> {
    db.with_transaction(|conn| {
        plotline_reorder_in_conn(conn, project, ids, expected, &Principal::local(Source::Ui))
    })
}

pub fn plotline_save_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    draft: NovelPlotlineDraft,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<NovelPlotline> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    let name = validate_text(&draft.name, "剧情线名称", MAX_TITLE_CHARS, false)?;
    let core_question =
        validate_text(&draft.core_question, "核心问题", MAX_SHORT_TEXT_CHARS, true)?;
    let summary = validate_text(&draft.summary, "剧情线摘要", MAX_LONG_TEXT_CHARS, true)?;
    let kind = validate_enum(&draft.kind, "剧情线类型", PLOTLINE_KINDS)?;
    let status = validate_enum(&draft.status, "剧情线状态", PLOTLINE_STATUSES)?;
    let sort_order = validate_sort_order(draft.sort_order)?;
    let id = id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    ensure_novel_project(conn, &project_id, true)?;
    check_plotline_expected(conn, &project_id, expected)?;
    let now = now_iso();
    let saved_id = match id {
        None => {
            let new_id = uuid::Uuid::new_v4().to_string();
            let order = if sort_order == 0 {
                next_plotline_order(conn, &project_id)?
            } else {
                sort_order
            };
            conn.execute(
                "INSERT INTO novel_plotlines
                     (id, project_id, name, kind, core_question, summary, status,
                      sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
                params![
                    new_id,
                    project_id,
                    name,
                    kind,
                    core_question,
                    summary,
                    status,
                    order,
                    now
                ],
            )?;
            new_id
        }
        Some(plotline_id) => {
            let current = read_plotline(conn, &project_id, &plotline_id)?;
            let order = if sort_order == 0 {
                current.sort_order
            } else {
                sort_order
            };
            conn.execute(
                "UPDATE novel_plotlines
                     SET name = ?2, kind = ?3, core_question = ?4, summary = ?5,
                         status = ?6, sort_order = ?7, updated_at = ?8
                     WHERE id = ?1 AND project_id = ?9",
                params![
                    plotline_id,
                    name,
                    kind,
                    core_question,
                    summary,
                    status,
                    order,
                    now,
                    project_id
                ],
            )?;
            plotline_id
        }
    };
    touch_plotlines(conn, &project_id, actor)?;
    read_plotline(conn, &project_id, &saved_id)
}

pub fn plotline_reorder_in_conn(
    conn: &Connection,
    project_id: &str,
    ordered_ids: Vec<String>,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<Vec<NovelPlotline>> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    ensure_novel_project(conn, &project_id, true)?;
    check_plotline_expected(conn, &project_id, expected)?;
    let current: Vec<String> = query_plotlines(conn, &project_id)?
        .into_iter()
        .map(|plotline| plotline.id)
        .collect();
    if ordered_ids.len() != current.len() {
        return Err(AppError::Validation(
            "重排必须提交完整的剧情线列表".to_string(),
        ));
    }
    let current_set: HashSet<&String> = current.iter().collect();
    let ordered_set: HashSet<&String> = ordered_ids.iter().collect();
    if ordered_set.len() != ordered_ids.len() || ordered_set != current_set {
        return Err(AppError::Validation(
            "重排 ID 集合与当前剧情线不一致".to_string(),
        ));
    }
    for (position, id) in ordered_ids.iter().enumerate() {
        conn.execute(
            "UPDATE novel_plotlines SET sort_order = ?2 WHERE id = ?1 AND project_id = ?3",
            params![id, position as i64, project_id],
        )?;
    }
    touch_plotlines(conn, &project_id, actor)?;
    query_plotlines(conn, &project_id)
}

pub fn plotline_delete_in_conn(
    conn: &Connection,
    project_id: &str,
    plotline_id: &str,
    expected: Option<i64>,
    preview_hash: Option<&str>,
    actor: &Principal,
) -> AppResult<()> {
    let project_id = project_id.trim().to_string();
    let plotline_id = plotline_id.trim().to_string();
    if project_id.is_empty() || plotline_id.is_empty() {
        return Err(AppError::Validation("项目与剧情线 ID 不能为空".to_string()));
    }
    ensure_novel_project(conn, &project_id, true)?;
    check_plotline_expected(conn, &project_id, expected)?;
    if let Some(hash) = preview_hash {
        let preview = plotline_delete_impact_in_conn(conn, &project_id, &plotline_id)?;
        if preview["previewHash"].as_str() != Some(hash) {
            return Err(AppError::Conflict(
                "剧情线或关联已变化，请重新预览并确认".into(),
            ));
        }
    }
    ensure_plotline_in_project(conn, &project_id, &plotline_id)?;
    let has_links: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM novel_outline_node_plotlines WHERE project_id=?1 AND plotline_id=?2)", params![project_id,plotline_id], |r|r.get(0))?;
    super::delete_references::detach_current_references(
        conn,
        &project_id,
        &plotline_id,
        super::delete_references::ReferenceTarget::Plotline,
        actor,
    )?;
    conn.execute(
        "DELETE FROM novel_plotlines WHERE id = ?1 AND project_id = ?2",
        params![plotline_id, project_id],
    )?;
    touch_plotlines(conn, &project_id, actor)?;
    if has_links {
        touch_outline(conn, &project_id, actor)?;
    }
    Ok(())
}
