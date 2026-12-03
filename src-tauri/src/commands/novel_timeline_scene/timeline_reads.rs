//! 定向读取避免加载无关事件的关系与呈现，也不缓存整张时间图。
use super::*;
use serde_json::{json, Value};

fn map_timeline_relation(r: &Row<'_>) -> rusqlite::Result<NovelTimelineRelation> {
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
}
pub(super) fn timeline_relation_read(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<NovelTimelineRelation> {
    conn.query_row("SELECT id,project_id,from_event_id,to_event_id,relation_type,hard_constraint,note,created_at,updated_at FROM novel_timeline_event_relations WHERE project_id=?1 AND id=?2",params![project,id],map_timeline_relation).optional()?.ok_or_else(||AppError::NotFound("时间线记录不存在".into()))
}
pub(super) fn timeline_relations_for_event(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<Vec<NovelTimelineRelation>> {
    let mut stmt=conn.prepare("SELECT id,project_id,from_event_id,to_event_id,relation_type,hard_constraint,note,created_at,updated_at FROM novel_timeline_event_relations WHERE project_id=?1 AND (from_event_id=?2 OR to_event_id=?2) ORDER BY id")?;
    let rows = stmt
        .query_map(params![project, id], map_timeline_relation)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}
fn map_timeline_presentation(r: &Row<'_>) -> rusqlite::Result<NovelEventPresentation> {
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
}
pub(super) fn timeline_presentation_read(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<NovelEventPresentation> {
    conn.query_row("SELECT id,project_id,event_id,chapter_id,scene_id,presentation_order,presentation_mode,disclosure_level,note,created_at,updated_at FROM novel_event_presentations WHERE project_id=?1 AND id=?2",params![project,id],map_timeline_presentation).optional()?.ok_or_else(||AppError::NotFound("时间线记录不存在".into()))
}
pub(super) fn timeline_presentations_for_event(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<Vec<NovelEventPresentation>> {
    let mut stmt=conn.prepare("SELECT id,project_id,event_id,chapter_id,scene_id,presentation_order,presentation_mode,disclosure_level,note,created_at,updated_at FROM novel_event_presentations WHERE project_id=?1 AND (event_id=?2) ORDER BY id")?;
    let rows = stmt
        .query_map(params![project, id], map_timeline_presentation)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}
pub fn timeline_detail_in_conn(
    conn: &Connection,
    project: &str,
    kind: TimelineResourceKind,
    id: &str,
) -> AppResult<Value> {
    ensure_novel_project(conn, project, false)?;
    let mut value = match kind {
        TimelineResourceKind::Event => json!(read_event(conn, project, id)?),
        TimelineResourceKind::Relation => json!(timeline_relation_read(conn, project, id)?),
        TimelineResourceKind::Presentation => json!(timeline_presentation_read(conn, project, id)?),
    };
    value["revision"] = json!(timeline_revision_in_conn(conn, project)?);
    if kind == TimelineResourceKind::Event {
        let mut stmt=conn.prepare("SELECT id,project_id,event_id,entity_type,entity_id,role,note,created_at FROM novel_timeline_event_links WHERE project_id=?1 AND event_id=?2 ORDER BY entity_type,entity_id,id")?;
        let links = stmt
            .query_map(params![project, id], |r| {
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
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        value["links"] = json!(links);
    }
    Ok(value)
}
/// 只读预览附加参数，旧后端忽略参数时仍只会读取。
pub fn timeline_read_impl(
    db: &Db,
    project: &str,
    delete_kind: Option<&str>,
    delete_id: Option<&str>,
) -> AppResult<Value> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = match (delete_kind, delete_id) {
            (None, None) => json!(timeline_snapshot_in_conn(&tx, project)?),
            (Some(group), Some(id)) => {
                let kind = TimelineResourceKind::from_cli(group)
                    .ok_or_else(|| AppError::Validation("无效时间线预览类型".into()))?;
                timeline_delete_impact_in_conn(&tx, project, kind, id)?
            }
            _ => return Err(AppError::Validation("预览类型与ID必须同时提供".into())),
        };
        tx.commit()?;
        Ok(value)
    })
}
