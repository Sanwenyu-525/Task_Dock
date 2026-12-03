//! 事件、关系与关联读取。

use super::*;

// ── 读取 ────────────────────────────────────────────────────────────

pub(crate) fn map_event(r: &Row<'_>) -> rusqlite::Result<NovelTimelineEvent> {
    Ok(NovelTimelineEvent {
        id: r.get(0)?,
        project_id: r.get(1)?,
        title: r.get(2)?,
        summary: r.get(3)?,
        time_kind: r.get(4)?,
        start_value: r.get(5)?,
        end_value: r.get(6)?,
        time_precision: r.get(7)?,
        calendar_ref: r.get(8)?,
        relative_anchor_event_id: r.get(9)?,
        relative_offset: r.get(10)?,
        location_id: r.get(11)?,
        status: r.get(12)?,
        created_at: r.get(13)?,
        updated_at: r.get(14)?,
    })
}

pub(crate) fn read_event(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelTimelineEvent> {
    conn.query_row(
        "SELECT id, project_id, title, summary, time_kind, start_value, end_value,
                time_precision, calendar_ref, relative_anchor_event_id, relative_offset,
                location_id, status, created_at, updated_at
         FROM novel_timeline_events WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
        map_event,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("时间线事件不存在".into()))
}

pub(crate) fn read_events(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelTimelineEvent>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, title, summary, time_kind, start_value, end_value,
                time_precision, calendar_ref, relative_anchor_event_id, relative_offset,
                location_id, status, created_at, updated_at
         FROM novel_timeline_events WHERE project_id = ?1
         ORDER BY updated_at DESC, created_at DESC, id",
    )?;
    let rows = stmt.query_map(params![project_id], map_event)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub(crate) fn read_relations(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelTimelineRelation>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, from_event_id, to_event_id, relation_type,
                hard_constraint, note, created_at, updated_at
         FROM novel_timeline_event_relations WHERE project_id = ?1
         ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(NovelTimelineRelation {
            id: r.get(0)?,
            project_id: r.get(1)?,
            from_event_id: r.get(2)?,
            to_event_id: r.get(3)?,
            relation_type: r.get(4)?,
            hard_constraint: r.get::<_, i64>(5)? != 0,
            note: r.get(6)?,
            created_at: r.get(7)?,
            updated_at: r.get(8)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub(crate) fn read_presentations(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelEventPresentation>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, event_id, chapter_id, scene_id, presentation_order,
                presentation_mode, disclosure_level, note, created_at, updated_at
         FROM novel_event_presentations WHERE project_id = ?1
         ORDER BY chapter_id, presentation_order, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(NovelEventPresentation {
            id: r.get(0)?,
            project_id: r.get(1)?,
            event_id: r.get(2)?,
            chapter_id: r.get(3)?,
            scene_id: r.get(4)?,
            presentation_order: r.get(5)?,
            presentation_mode: r.get(6)?,
            disclosure_level: r.get(7)?,
            note: r.get(8)?,
            created_at: r.get(9)?,
            updated_at: r.get(10)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub(crate) fn read_event_links(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelEventLink>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, event_id, entity_type, entity_id, role, note, created_at
         FROM novel_timeline_event_links WHERE project_id = ?1
         ORDER BY event_id, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(NovelEventLink {
            id: r.get(0)?,
            project_id: r.get(1)?,
            event_id: r.get(2)?,
            entity_type: r.get(3)?,
            entity_id: r.get(4)?,
            role: r.get(5)?,
            note: r.get(6)?,
            created_at: r.get(7)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}
