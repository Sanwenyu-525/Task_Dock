//! 七类写入共用连接内业务核心，旧impl与CLI/IPC共享同一个项目版本。
use super::*;
use crate::agent_access::Principal;
pub fn timeline_event_save_in_conn(
    conn: &Connection,
    project: &str,
    id: Option<String>,
    mut draft: NovelTimelineEventDraft,
    expected: Option<i64>,
    links: Option<Vec<NovelEventLinkDraft>>,
    actor: &Principal,
) -> AppResult<NovelTimelineEvent> {
    ensure_novel_project(conn, project, true)?;
    check_timeline_expected(conn, project, expected)?;
    draft.relative_anchor_event_id = strict_timeline_id(draft.relative_anchor_event_id)?;
    draft.location_id = strict_timeline_id(draft.location_id)?;
    let saved = timeline_event_save_data_in_conn(conn, project, id, draft)?;
    if let Some(links) = links {
        timeline_event_links_set_data_in_conn(conn, project, &saved.id, links)?;
    }
    touch_timeline(conn, project, actor)?;
    Ok(saved)
}
pub fn timeline_relation_save_in_conn(
    conn: &Connection,
    project: &str,
    id: Option<String>,
    draft: NovelTimelineRelationDraft,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<NovelTimelineRelation> {
    ensure_novel_project(conn, project, true)?;
    check_timeline_expected(conn, project, expected)?;
    let saved = timeline_relation_save_data_in_conn(conn, project, id, draft)?;
    touch_timeline(conn, project, actor)?;
    Ok(saved)
}
pub fn event_presentation_save_in_conn(
    conn: &Connection,
    project: &str,
    id: Option<String>,
    mut draft: NovelEventPresentationDraft,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<NovelEventPresentation> {
    ensure_novel_project(conn, project, true)?;
    check_timeline_expected(conn, project, expected)?;
    draft.scene_id = strict_timeline_id(draft.scene_id)?;
    let saved = event_presentation_save_data_in_conn(conn, project, id, draft)?;
    touch_timeline(conn, project, actor)?;
    Ok(saved)
}
pub fn timeline_event_links_set_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    links: Vec<NovelEventLinkDraft>,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<Vec<NovelEventLink>> {
    ensure_novel_project(conn, project, true)?;
    check_timeline_expected(conn, project, expected)?;
    let saved = timeline_event_links_set_data_in_conn(conn, project, id, links)?;
    touch_timeline(conn, project, actor)?;
    Ok(saved)
}
pub(super) fn ensure_relation_update_no_cycle(
    conn: &Connection,
    project: &str,
    id: Option<&str>,
    from: &str,
    to: &str,
    kind: &str,
) -> AppResult<()> {
    let mut stmt=conn.prepare("SELECT from_event_id,to_event_id,relation_type FROM novel_timeline_event_relations WHERE project_id=?1 AND hard_constraint=1 AND id<>?2")?;
    let rows = stmt.query_map(params![project, id.unwrap_or("")], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    let mut edges = Vec::new();
    for row in rows {
        let (a, b, k) = row?;
        if let Some(edge) = temporal_edge(&a, &b, &k) {
            edges.push(edge);
        }
    }
    if let Some(edge) = temporal_edge(from, to, kind) {
        edges.push(edge);
    }
    if has_cycle(&edges) {
        return Err(AppError::Validation(
            "硬时间关系形成循环；请改为软约束或调整关系方向".into(),
        ));
    }
    Ok(())
}
