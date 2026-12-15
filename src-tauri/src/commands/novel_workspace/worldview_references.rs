//! 类型切换保留地点/历史事件绑定的不变量；普通历史脏引用仍可读取和解绑。
use super::*;
use crate::agent_access::Principal;

pub(super) fn validate_worldview_kind_change(
    conn: &Connection,
    project: &str,
    id: &str,
    next: &str,
) -> AppResult<()> {
    let before = novel_worldview_get_in_project(conn, project, id)?;
    if before.kind == next {
        return Ok(());
    }
    if before.kind == "faction" {
        let bound: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_characters WHERE project_id=?1 AND faction_entry_id=?2)",
            params![project, id], |row| row.get(0),
        )?;
        if bound {
            return Err(AppError::Validation(
                "该势力仍有人物归属，请先解除人物所属势力再修改类型".into(),
            ));
        }
    }
    if before.kind == "location" {
        let bound: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_scene_plans WHERE project_id=?1 AND location_id=?2) OR EXISTS(SELECT 1 FROM novel_timeline_events WHERE project_id=?1 AND location_id=?2)",
            params![project,id], |r|r.get(0))?;
        if bound {
            return Err(AppError::Validation(
                "该地点仍被场景或时间线使用，请先解除地点绑定再修改类型".into(),
            ));
        }
    }
    if before.kind == "event" {
        let mut stmt=conn.prepare("SELECT role FROM novel_timeline_event_links WHERE project_id=?1 AND entity_type='worldview' AND entity_id=?2")?;
        let roles = stmt.query_map(params![project, id], |r| r.get::<_, String>(0))?;
        for role in roles {
            if role?.trim() == "worldview_history" {
                return Err(AppError::Validation(
                    "该事件仍绑定为历史大事，请先解除历史事件关联再修改类型".into(),
                ));
            }
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn novel_worldview_save_with_actor_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    description: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
    actor: &Principal,
) -> AppResult<NovelWorldviewEntry> {
    let before = id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| novel_worldview_get_in_project(conn, project_id.trim(), id))
        .transpose()?;
    let saved = novel_worldview_save_in_conn(
        conn,
        id,
        project_id,
        kind,
        name,
        description,
        tags,
        sort_order,
    )?;
    if before.is_some_and(|row| row.kind != saved.kind) {
        note_entity_refs_reference_delete(
            conn,
            &saved.project_id,
            EntityRefReferenceTarget::Worldview(&saved.id),
            actor,
        )?;
    }
    Ok(saved)
}
