//! 小说快照查询，IPC 与 CLI 共用连接内核心。
use super::*;

pub fn timeline_snapshot_impl(db: &Db, project_id: &str) -> AppResult<NovelTimelineSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = timeline_snapshot_in_conn(&tx, project_id)?;
        tx.commit()?;
        Ok(value)
    })
}

/// 概览最近编辑专用：只取最近更新事件的标题/时间，不加载关系、展示与事件关联。
pub fn recent_timeline_events_impl(
    db: &Db,
    project_id: &str,
    limit: Option<u32>,
) -> AppResult<Vec<NovelTimelineEvent>> {
    db.with_read(|conn| recent_timeline_events_in_conn(conn, project_id, limit))
}

pub fn recent_timeline_events_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: Option<u32>,
) -> AppResult<Vec<NovelTimelineEvent>> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    ensure_novel_project(conn, project_id, false)?;
    let limit = limit.unwrap_or(20).clamp(1, 50);
    let mut stmt = conn.prepare(
        "SELECT id, project_id, title, summary, time_kind, start_value, end_value,
                time_precision, calendar_ref, relative_anchor_event_id, relative_offset,
                location_id, status, created_at, updated_at
         FROM novel_timeline_events WHERE project_id = ?1
         ORDER BY updated_at DESC, created_at DESC, id
         LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![project_id, i64::from(limit)], map_event)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn timeline_snapshot_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelTimelineSnapshot> {
    let project_id = project_id.trim();
    ensure_novel_project(conn, project_id, false)?;
    Ok(NovelTimelineSnapshot {
        timeline_revision: timeline_revision_in_conn(conn, project_id)?,
        events: read_events(conn, project_id)?,
        relations: read_relations(conn, project_id)?,
        presentations: read_presentations(conn, project_id)?,
        event_links: read_event_links(conn, project_id)?,
    })
}

pub fn scene_planning_snapshot_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<NovelScenePlanningSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = scene_planning_snapshot_in_conn(&tx, project_id)?;
        tx.commit()?;
        Ok(value)
    })
}

pub fn scene_planning_snapshot_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelScenePlanningSnapshot> {
    let project_id = project_id.trim();
    ensure_novel_project(conn, project_id, false)?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, chapter_id, title, summary, sort_order, scene_goal,
                conflict, outcome, pov_character_id, location_id, story_time_ref,
                target_word_count, emotional_start, emotional_end, status,
                created_at, updated_at, preconditions
         FROM novel_scene_plans WHERE project_id = ?1
         ORDER BY chapter_id, sort_order, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], map_scene)?;
    let mut scenes = Vec::new();
    for row in rows {
        scenes.push(row?);
    }
    let mut links_stmt = conn.prepare(
        "SELECT id, project_id, scene_id, entity_type, entity_id, role, note, created_at
         FROM novel_scene_links WHERE project_id = ?1
         ORDER BY scene_id, created_at, id",
    )?;
    let links_rows = links_stmt.query_map(params![project_id], |r| {
        Ok(NovelSceneLink {
            id: r.get(0)?,
            project_id: r.get(1)?,
            scene_id: r.get(2)?,
            entity_type: r.get(3)?,
            entity_id: r.get(4)?,
            role: r.get(5)?,
            note: r.get(6)?,
            created_at: r.get(7)?,
        })
    })?;
    let mut links = Vec::new();
    for row in links_rows {
        links.push(row?);
    }
    Ok(NovelScenePlanningSnapshot {
        scene_revision: scene_revision_in_conn(conn, project_id)?,
        scenes,
        links,
    })
}
