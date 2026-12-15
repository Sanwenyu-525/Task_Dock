//! 人物/设定删除共享同事务版本与引用传播，旧IPC保留可选前置条件兼容。
use super::*;
use crate::agent_access::{
    domains::revision::{bump_revision_from, read_revision_snapshot},
    Principal,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum NovelEntityKind {
    Character,
    Worldview,
}
impl NovelEntityKind {
    pub fn from_cli(value: &str) -> Option<Self> {
        match value {
            "character" => Some(Self::Character),
            "worldview" => Some(Self::Worldview),
            _ => None,
        }
    }
    pub fn resource_kind(self) -> &'static str {
        match self {
            Self::Character => "novel.character",
            Self::Worldview => "novel.worldview",
        }
    }
    pub fn delete_operation(self) -> &'static str {
        match self {
            Self::Character => "novel.character.delete",
            Self::Worldview => "novel.worldview.delete",
        }
    }
    pub fn flag(self) -> &'static str {
        match self {
            Self::Character => "--character-id",
            Self::Worldview => "--entry-id",
        }
    }
}
pub(super) fn entity_target_in_conn(
    conn: &Connection,
    project: &str,
    kind: NovelEntityKind,
    id: &str,
) -> AppResult<(serde_json::Value, String)> {
    let (mut value, at) = match kind {
        NovelEntityKind::Character => {
            let row = novel_character_get_in_project(conn, project, id)?;
            let at = row.updated_at.clone();
            (serde_json::json!(row), at)
        }
        NovelEntityKind::Worldview => {
            let row = novel_worldview_get_in_project(conn, project, id)?;
            let at = row.updated_at.clone();
            (serde_json::json!(row), at)
        }
    };
    value["revision"] =
        serde_json::json!(read_revision_snapshot(conn, kind.resource_kind(), id, &at)?.revision);
    Ok((value, at))
}
pub fn entity_delete_in_conn(
    conn: &Connection,
    project: &str,
    kind: NovelEntityKind,
    id: &str,
    expected: Option<i64>,
    preview_hash: Option<&str>,
    actor: &Principal,
) -> AppResult<i64> {
    ensure_novel_project(conn, project, true)?;
    let (_, at) = entity_target_in_conn(conn, project, kind, id)?;
    let revision = read_revision_snapshot(conn, kind.resource_kind(), id, &at)?.revision;
    if expected.is_some_and(|v| v != revision) {
        return Err(AppError::Conflict(
            "人物或设定已变化，请重新读取后确认".into(),
        ));
    }
    if let Some(hash) = preview_hash {
        let preview = entity_delete_impact_in_conn(conn, project, kind, id)?;
        if preview["previewHash"].as_str() != Some(hash) {
            return Err(AppError::Conflict(
                "关联、位置或历史引用已变化，请重新预览并确认".into(),
            ));
        }
    }
    note_entity_reference_delete(conn, project, kind, id, actor)?;
    if kind == NovelEntityKind::Worldview {
        faction_membership::detach_faction_members(conn, project, id, actor)?;
    }
    match kind {
        NovelEntityKind::Character => character_delete_data_in_conn(conn, id)?,
        NovelEntityKind::Worldview => worldview_delete_data_in_conn(conn, id)?,
    }
    bump_revision_from(
        conn,
        kind.resource_kind(),
        id,
        None,
        actor,
        &at,
        &now_iso(),
        "",
    )
}
fn note_entity_reference_delete(
    conn: &Connection,
    project: &str,
    kind: NovelEntityKind,
    id: &str,
    actor: &Principal,
) -> AppResult<()> {
    use crate::commands::novel_timeline_scene as timeline;
    let (scene_sql,event_sql,ref_target)=match kind {
        NovelEntityKind::Character=>("SELECT EXISTS(SELECT 1 FROM novel_scene_plans WHERE project_id=?1 AND pov_character_id=?2) OR EXISTS(SELECT 1 FROM novel_scene_links WHERE project_id=?1 AND entity_type='character' AND entity_id=?2)","SELECT EXISTS(SELECT 1 FROM novel_timeline_event_links WHERE project_id=?1 AND entity_type='character' AND entity_id=?2)",EntityRefReferenceTarget::Character(id)),
        NovelEntityKind::Worldview=>("SELECT EXISTS(SELECT 1 FROM novel_scene_plans WHERE project_id=?1 AND location_id=?2) OR EXISTS(SELECT 1 FROM novel_scene_links WHERE project_id=?1 AND entity_type='worldview' AND entity_id=?2)","SELECT EXISTS(SELECT 1 FROM novel_timeline_events WHERE project_id=?1 AND location_id=?2) OR EXISTS(SELECT 1 FROM novel_timeline_event_links WHERE project_id=?1 AND entity_type='worldview' AND entity_id=?2)",EntityRefReferenceTarget::Worldview(id)),
    };
    let scene_changed: bool = conn.query_row(scene_sql, params![project, id], |r| r.get(0))?;
    let event_changed: bool = conn.query_row(event_sql, params![project, id], |r| r.get(0))?;
    if scene_changed {
        timeline::touch_scene(conn, project, actor)?;
    }
    if event_changed {
        timeline::touch_timeline(conn, project, actor)?;
    }
    note_entity_refs_reference_delete(conn, project, ref_target, actor)
}
