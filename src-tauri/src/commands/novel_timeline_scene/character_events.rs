use super::*;
use serde_json::{json, Value};

pub fn character_events_in_conn(
    conn: &Connection,
    project: &str,
    character: &str,
    limit: i64,
    offset: i64,
) -> AppResult<Value> {
    ensure_novel_project(conn, project, false)?;
    ensure_character(conn, project, character)?;
    if !(1..=200).contains(&limit) || offset < 0 {
        return Err(AppError::Validation("分页范围无效".into()));
    }
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_timeline_event_links
         WHERE project_id = ?1 AND entity_type = 'character' AND entity_id = ?2",
        params![project, character],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT e.id, e.project_id, e.title, e.summary, e.time_kind, e.start_value, e.end_value,
                e.time_precision, e.calendar_ref, e.relative_anchor_event_id, e.relative_offset,
                e.location_id, e.status, e.created_at, e.updated_at, l.id, l.role, l.note, a.title
         FROM novel_timeline_event_links l
         JOIN novel_timeline_events e ON e.project_id = l.project_id AND e.id = l.event_id
         LEFT JOIN novel_timeline_events a ON a.project_id = e.project_id AND a.id = e.relative_anchor_event_id
         WHERE l.project_id = ?1 AND l.entity_type = 'character' AND l.entity_id = ?2
         ORDER BY e.updated_at DESC, e.created_at DESC, e.id
         LIMIT ?3 OFFSET ?4",
    )?;
    let rows = stmt.query_map(params![project, character, limit, offset], |r| {
        Ok(json!({
            "event": map_event(r)?, "linkId": r.get::<_, String>(15)?,
            "role": r.get::<_, String>(16)?, "note": r.get::<_, String>(17)?,
            "anchorTitle": r.get::<_, Option<String>>(18)?,
        }))
    })?;
    let events = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"characterId": character, "total": total, "events": events}))
}
