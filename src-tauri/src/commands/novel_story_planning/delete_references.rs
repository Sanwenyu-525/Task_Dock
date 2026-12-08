//! 删除规划对象时，仅解除场景/事件的现行关联；历史弱引用与正文保持独立。
use super::*;
use crate::agent_access::Principal;
use crate::commands::novel_timeline_scene as timeline;
use std::collections::BTreeMap;

#[derive(Clone, Copy)]
pub(super) enum ReferenceTarget {
    Outline,
    Plotline,
}
impl ReferenceTarget {
    fn query_parts(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Outline => (
                super::outline_reads::SUBTREE,
                "outline_node",
                "IN(SELECT id FROM subtree)",
            ),
            Self::Plotline => ("", "plotline", "=?2"),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CurrentLink {
    id: String,
    object_id: String,
    entity_id: String,
    role: String,
    note: String,
    created_at: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReferencedObject {
    id: String,
    title: String,
    updated_at: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CurrentReferences {
    pub scene_links: Vec<CurrentLink>,
    pub event_links: Vec<CurrentLink>,
    pub scenes: Vec<ReferencedObject>,
    pub timeline_events: Vec<ReferencedObject>,
    scene_revision: Option<i64>,
    timeline_revision: Option<i64>,
}

fn read_group(
    conn: &Connection,
    project: &str,
    id: &str,
    target: ReferenceTarget,
    table: &str,
    owner_column: &str,
    owner_table: &str,
) -> AppResult<(Vec<CurrentLink>, Vec<ReferencedObject>)> {
    let (prefix, entity_type, condition) = target.query_parts();
    let mut stmt = conn.prepare(&format!(
        "{prefix} SELECT l.id,l.{owner_column},l.entity_id,l.role,l.note,l.created_at,o.title,o.updated_at
         FROM {table} l JOIN {owner_table} o ON o.id=l.{owner_column} AND o.project_id=l.project_id
         WHERE l.project_id=?1 AND l.entity_type=?3 AND l.entity_id {condition} ORDER BY l.id"
    ))?;
    let mut rows = stmt.query(params![project, id, entity_type])?;
    let mut links = Vec::new();
    let mut objects = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let object_id: String = row.get(1)?;
        objects.insert(
            object_id.clone(),
            ReferencedObject {
                id: object_id.clone(),
                title: row.get(6)?,
                updated_at: row.get(7)?,
            },
        );
        links.push(CurrentLink {
            id: row.get(0)?,
            object_id,
            entity_id: row.get(2)?,
            role: row.get(3)?,
            note: row.get(4)?,
            created_at: row.get(5)?,
        });
    }
    Ok((links, objects.into_values().collect()))
}

pub(super) fn read_current_references(
    conn: &Connection,
    project: &str,
    id: &str,
    target: ReferenceTarget,
) -> AppResult<CurrentReferences> {
    let (scene_links, scenes) = read_group(
        conn,
        project,
        id,
        target,
        "novel_scene_links",
        "scene_id",
        "novel_scene_plans",
    )?;
    let (event_links, timeline_events) = read_group(
        conn,
        project,
        id,
        target,
        "novel_timeline_event_links",
        "event_id",
        "novel_timeline_events",
    )?;
    let scene_revision = if scene_links.is_empty() {
        None
    } else {
        Some(timeline::scene_revision_in_conn(conn, project)?)
    };
    let timeline_revision = if event_links.is_empty() {
        None
    } else {
        Some(timeline::timeline_revision_in_conn(conn, project)?)
    };
    Ok(CurrentReferences {
        scene_links,
        event_links,
        scenes,
        timeline_events,
        scene_revision,
        timeline_revision,
    })
}

/// 调用方持有删除事务；每个聚合只推进一次，任一步失败会随主对象删除一起回滚。
pub(super) fn detach_current_references(
    conn: &Connection,
    project: &str,
    id: &str,
    target: ReferenceTarget,
    actor: &Principal,
) -> AppResult<()> {
    let (prefix, entity_type, condition) = target.query_parts();
    let scenes = conn.execute(
        &format!(
            "{prefix} DELETE FROM novel_scene_links
         WHERE project_id=?1 AND entity_type=?3 AND entity_id {condition}"
        ),
        params![project, id, entity_type],
    )?;
    let events = conn.execute(
        &format!(
            "{prefix} DELETE FROM novel_timeline_event_links
         WHERE project_id=?1 AND entity_type=?3 AND entity_id {condition}"
        ),
        params![project, id, entity_type],
    )?;
    if scenes > 0 {
        timeline::touch_scene(conn, project, actor)?;
    }
    if events > 0 {
        timeline::touch_timeline(conn, project, actor)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
