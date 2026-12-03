//! 场景移章或删除影响规划定位与历史上下文，父子资源各推进一次版本。
use super::*;
use crate::agent_access::{
    domains::revision::{bump_revision_from, read_revision_snapshot},
    Principal,
};
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneReferenceVersion {
    pub resource_kind: &'static str,
    pub id: String,
    pub revision: i64,
    updated_at: String,
}
pub fn capture_scene_reference_versions(
    conn: &Connection,
    project: &str,
    scene: &str,
) -> AppResult<Vec<SceneReferenceVersion>> {
    let queries = [
        ("novel.character_arc_node", "SELECT id,updated_at FROM novel_character_arc_nodes WHERE project_id=?1 AND scene_id=?2 ORDER BY id"),
        ("novel.character_arc", "SELECT DISTINCT a.id,a.updated_at FROM novel_character_arcs a JOIN novel_character_arc_nodes n ON n.arc_id=a.id AND n.project_id=a.project_id WHERE n.project_id=?1 AND n.scene_id=?2 ORDER BY a.id"),
        ("novel.relation_stage", "SELECT id,updated_at FROM novel_relation_stages WHERE project_id=?1 AND scene_id=?2 ORDER BY id"),
        ("novel.character_relation", "SELECT DISTINCT r.id,r.updated_at FROM novel_character_relations r JOIN novel_relation_stages s ON s.relation_id=r.id AND s.project_id=r.project_id WHERE s.project_id=?1 AND s.scene_id=?2 ORDER BY r.id"),
        ("novel.story_thread", "SELECT DISTINCT t.id,t.updated_at FROM novel_story_threads t JOIN novel_story_thread_status_history h ON h.thread_id=t.id AND h.project_id=t.project_id WHERE h.project_id=?1 AND h.scene_id=?2 ORDER BY t.id"),
    ];
    let mut values = Vec::new();
    for (kind, sql) in queries {
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![project, scene], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (id, updated_at) = row?;
            let revision = read_revision_snapshot(conn, kind, &id, &updated_at)?.revision;
            values.push(SceneReferenceVersion {
                resource_kind: kind,
                id,
                revision,
                updated_at,
            });
        }
    }
    Ok(values)
}
pub fn finish_scene_reference_versions(
    conn: &Connection,
    values: Vec<SceneReferenceVersion>,
    actor: &Principal,
) -> AppResult<()> {
    for value in values {
        let table = match value.resource_kind {
            "novel.character_arc_node" => "novel_character_arc_nodes",
            "novel.character_arc" => "novel_character_arcs",
            "novel.relation_stage" => "novel_relation_stages",
            "novel.character_relation" => "novel_character_relations",
            "novel.story_thread" => "novel_story_threads",
            _ => unreachable!(),
        };
        let after: String = conn.query_row(
            &format!("SELECT updated_at FROM {table} WHERE id=?1"),
            params![value.id],
            |r| r.get(0),
        )?;
        bump_revision_from(
            conn,
            value.resource_kind,
            &value.id,
            None,
            actor,
            &value.updated_at,
            &after,
            "",
        )?;
    }
    Ok(())
}

pub(super) fn ensure_scene(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("场景不属于当前小说项目".into()))
    }
}
