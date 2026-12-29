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
pub enum LocationReferenceTarget<'a> {
    Scene(&'a str),
    Chapter(&'a str),
    Volume(&'a str),
}
pub fn capture_scene_reference_versions(
    conn: &Connection,
    project: &str,
    scene: &str,
) -> AppResult<Vec<SceneReferenceVersion>> {
    capture_location_reference_versions(conn, project, LocationReferenceTarget::Scene(scene))
}
pub fn capture_location_reference_versions(
    conn: &Connection,
    project: &str,
    target: LocationReferenceTarget<'_>,
) -> AppResult<Vec<SceneReferenceVersion>> {
    let (id,condition)=match target {
        LocationReferenceTarget::Scene(id)=>(id,"{a}.scene_id=?2"),
        LocationReferenceTarget::Chapter(id)=>(id,"({a}.chapter_id=?2 OR {a}.scene_id IN(SELECT id FROM novel_scene_plans WHERE project_id=?1 AND chapter_id=?2))"),
        LocationReferenceTarget::Volume(id)=>(id,"({a}.chapter_id IN(SELECT id FROM novel_chapters WHERE project_id=?1 AND volume_id=?2) OR {a}.scene_id IN(SELECT s.id FROM novel_scene_plans s JOIN novel_chapters c ON c.id=s.chapter_id AND c.project_id=s.project_id WHERE s.project_id=?1 AND c.volume_id=?2))"),
    };
    let queries = [
        ("novel.character_arc_node", "n", "SELECT n.id,n.updated_at FROM novel_character_arc_nodes n WHERE n.project_id=?1 AND {condition} ORDER BY n.id"),
        ("novel.character_arc", "n", "SELECT DISTINCT a.id,a.updated_at FROM novel_character_arcs a JOIN novel_character_arc_nodes n ON n.arc_id=a.id AND n.project_id=a.project_id WHERE n.project_id=?1 AND {condition} ORDER BY a.id"),
        ("novel.relation_stage", "s", "SELECT s.id,s.updated_at FROM novel_relation_stages s WHERE s.project_id=?1 AND {condition} ORDER BY s.id"),
        ("novel.character_relation", "s", "SELECT DISTINCT r.id,r.updated_at FROM novel_character_relations r JOIN novel_relation_stages s ON s.relation_id=r.id AND s.project_id=r.project_id WHERE s.project_id=?1 AND {condition} ORDER BY r.id"),
        ("novel.story_thread", "h", "SELECT DISTINCT t.id,t.updated_at FROM novel_story_threads t JOIN novel_story_thread_status_history h ON h.thread_id=t.id AND h.project_id=t.project_id WHERE h.project_id=?1 AND {condition} ORDER BY t.id"),
    ];
    let mut values = Vec::new();
    for (kind, alias, template) in queries {
        let sql = template.replace("{condition}", &condition.replace("{a}", alias));
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![project, id], |r| {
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

pub(super) fn ensure_scene(
    conn: &Connection,
    project_id: &str,
    id: &str,
    expected_chapter: Option<&str>,
) -> AppResult<()> {
    let chapter: Option<String> = conn.query_row(
        "SELECT chapter_id FROM novel_scene_plans WHERE id=?1 AND project_id=?2",
        params![id, project_id],
        |r| r.get(0),
    ).optional()?;
    let Some(chapter) = chapter else {
        return Err(AppError::Validation("场景不属于当前小说项目".into()));
    };
    if expected_chapter.is_some_and(|expected| expected != chapter.as_str()) {
        return Err(AppError::Validation("所选场景不属于指定章节".into()));
    }
    super::ensure_chapter(conn, project_id, &chapter)
}
