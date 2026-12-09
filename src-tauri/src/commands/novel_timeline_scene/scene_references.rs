//! 从设定或大纲节点反查场景；仅设定引用包含主地点。
use super::*;
use serde_json::{json, Value};

const MATCHED: &str = "WITH matched(id) AS (
    SELECT id FROM novel_scene_plans WHERE ?3='worldview' AND project_id=?1 AND location_id=?2
    UNION
    SELECT scene_id FROM novel_scene_links
    WHERE project_id=?1 AND entity_type=?3 AND entity_id=?2
)";

pub(crate) enum SceneReferenceTarget<'a> {
    Worldview(&'a str),
    OutlineNode(&'a str),
}

pub(crate) fn referenced_scenes_in_conn(
    conn: &Connection,
    project: &str,
    target: SceneReferenceTarget<'_>,
    limit: i64,
    offset: i64,
) -> AppResult<Value> {
    ensure_novel_project(conn, project, false)?;
    let (kind, id) = match target {
        SceneReferenceTarget::Worldview(id) => {
            ensure_worldview(conn, project, id)?;
            ("worldview", id)
        }
        SceneReferenceTarget::OutlineNode(id) => {
            ensure_outline_node(conn, project, id)?;
            ("outline_node", id)
        }
    };
    if !(1..=200).contains(&limit) || offset < 0 {
        return Err(AppError::Validation(
            "每页可查 1 到 200 个场景，起始位置不能为负".into(),
        ));
    }
    let total: i64 = conn.query_row(
        &format!("{MATCHED} SELECT COUNT(*) FROM matched"),
        params![project, id, kind],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "{MATCHED}
        SELECT s.id, s.title, c.id, c.title, v.title, (?3='worldview' AND s.location_id IS ?2),
               l.id IS NOT NULL, COALESCE(l.role,''), COALESCE(l.note,'')
        FROM matched m JOIN novel_scene_plans s ON s.id=m.id AND s.project_id=?1
        JOIN novel_chapters c ON c.id=s.chapter_id AND c.project_id=?1
        LEFT JOIN novel_volumes v ON v.id=c.volume_id AND v.project_id=?1
        LEFT JOIN novel_scene_links l ON l.project_id=?1 AND l.scene_id=s.id
              AND l.entity_type=?3 AND l.entity_id=?2
        ORDER BY v.id IS NULL, v.sort_order, v.created_at, v.id,
                 c.sort_order, c.created_at, c.id, s.sort_order, s.created_at, s.id
        LIMIT ?4 OFFSET ?5"
    ))?;
    let scenes = stmt.query_map(params![project, id, kind, limit, offset], |row| {
        Ok(json!({
            "sceneId":row.get::<_,String>(0)?, "sceneTitle":row.get::<_,String>(1)?,
            "chapterId":row.get::<_,String>(2)?, "chapterTitle":row.get::<_,String>(3)?,
            "volumeTitle":row.get::<_,Option<String>>(4)?, "primaryLocation":row.get::<_,bool>(5)?,
            "linked":row.get::<_,bool>(6)?, "role":row.get::<_,String>(7)?, "note":row.get::<_,String>(8)?,
        }))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut result = json!({"scenes":scenes, "total":total});
    if let SceneReferenceTarget::OutlineNode(id) = target {
        result["outlineNodeId"] = json!(id);
    }
    Ok(result)
}
