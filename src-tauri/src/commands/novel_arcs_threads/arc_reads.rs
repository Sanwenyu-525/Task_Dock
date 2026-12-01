//! 人物弧光、节点与关系阶段查询，UI/CLI 共用同一资源版本。
use super::*;
fn resource_revision(row: &Row<'_>) -> rusqlite::Result<i64> {
    Ok(crate::agent_access::store::effective_revision(
        row.get("revision_counter")?,
        &row.get::<_, String>("revision_at")?,
        &row.get::<_, String>("updated_at")?,
    ))
}
fn map_arc(row: &Row<'_>) -> rusqlite::Result<NovelCharacterArc> {
    Ok(NovelCharacterArc {
        revision: resource_revision(row)?,
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        character_id: row.get("character_id")?,
        character_name: row.get("character_name")?,
        title: row.get("title")?,
        premise: row.get("premise")?,
        initial_belief: row.get("initial_belief")?,
        initial_goal: row.get("initial_goal")?,
        inner_flaw: row.get("inner_flaw")?,
        key_challenge: row.get("key_challenge")?,
        final_state: row.get("final_state")?,
        status: row.get("status")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn read_arcs(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelCharacterArc>> {
    let mut stmt = conn.prepare(
        "SELECT a.id, a.project_id, a.character_id, COALESCE(c.name, '') AS character_name,
                a.title, a.premise, a.initial_belief, a.initial_goal, a.inner_flaw,
                a.key_challenge, a.final_state, a.status, a.sort_order,
                a.created_at, a.updated_at, COALESCE(v.revision,0) AS revision_counter, COALESCE(v.updated_at,'') AS revision_at
         FROM novel_character_arcs a
         LEFT JOIN agent_resource_revisions v ON v.resource_kind='novel.character_arc' AND v.resource_id=a.id
         LEFT JOIN novel_characters c
           ON c.id = a.character_id AND c.project_id = a.project_id
         WHERE a.project_id = ?1
         ORDER BY a.character_id, a.sort_order, a.created_at, a.id",
    )?;
    let rows = stmt.query_map(params![project_id], map_arc)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

fn map_arc_node(row: &Row<'_>) -> rusqlite::Result<NovelCharacterArcNode> {
    Ok(NovelCharacterArcNode {
        revision: resource_revision(row)?,
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        arc_id: row.get("arc_id")?,
        title: row.get("title")?,
        node_kind: row.get("node_kind")?,
        description: row.get("description")?,
        chapter_id: row.get("chapter_id")?,
        scene_id: row.get("scene_id")?,
        timeline_event_id: row.get("timeline_event_id")?,
        outline_node_id: row.get("outline_node_id")?,
        chapter_title: row.get("chapter_title")?,
        scene_title: row.get("scene_title")?,
        timeline_event_title: row.get("timeline_event_title")?,
        outline_node_title: row.get("outline_node_title")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn read_arc_nodes(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelCharacterArcNode>> {
    let mut stmt = conn.prepare(
        "SELECT n.id, n.project_id, n.arc_id, n.title, n.node_kind, n.description,
                n.chapter_id, n.scene_id, n.timeline_event_id, n.outline_node_id,
                COALESCE(ch.title, '') AS chapter_title,
                COALESCE(sc.title, '') AS scene_title,
                COALESCE(ev.title, '') AS timeline_event_title,
                COALESCE(outline_node.title, '') AS outline_node_title,
                n.sort_order, n.created_at, n.updated_at, COALESCE(v.revision,0) AS revision_counter, COALESCE(v.updated_at,'') AS revision_at
         FROM novel_character_arc_nodes n
         LEFT JOIN agent_resource_revisions v ON v.resource_kind='novel.character_arc_node' AND v.resource_id=n.id
         LEFT JOIN novel_chapters ch
           ON ch.id = n.chapter_id AND ch.project_id = n.project_id
         LEFT JOIN novel_scene_plans sc
           ON sc.id = n.scene_id AND sc.project_id = n.project_id
         LEFT JOIN novel_timeline_events ev
           ON ev.id = n.timeline_event_id AND ev.project_id = n.project_id
         LEFT JOIN novel_outline_nodes outline_node
           ON outline_node.id = n.outline_node_id AND outline_node.project_id = n.project_id
         WHERE n.project_id = ?1
         ORDER BY n.arc_id, n.sort_order, n.created_at, n.id",
    )?;
    let rows = stmt.query_map(params![project_id], map_arc_node)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

fn map_relation_stage(row: &Row<'_>) -> rusqlite::Result<NovelRelationStage> {
    Ok(NovelRelationStage {
        revision: resource_revision(row)?,
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        relation_id: row.get("relation_id")?,
        from_name: row.get("from_name")?,
        to_name: row.get("to_name")?,
        label: row.get("label")?,
        relation_type: row.get("relation_type")?,
        change_reason: row.get("change_reason")?,
        chapter_id: row.get("chapter_id")?,
        scene_id: row.get("scene_id")?,
        start_event_id: row.get("start_event_id")?,
        end_event_id: row.get("end_event_id")?,
        chapter_title: row.get("chapter_title")?,
        scene_title: row.get("scene_title")?,
        start_event_title: row.get("start_event_title")?,
        end_event_title: row.get("end_event_title")?,
        effective_from: row.get("effective_from")?,
        effective_to: row.get("effective_to")?,
        is_current: row.get::<_, i64>("is_current")? == 1,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn read_relation_stages(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelRelationStage>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.project_id, s.relation_id,
                COALESCE(fc.name, '') AS from_name, COALESCE(tc.name, '') AS to_name,
                s.label, s.relation_type, s.change_reason,
                s.chapter_id, s.scene_id, s.start_event_id, s.end_event_id,
                COALESCE(ch.title, '') AS chapter_title,
                COALESCE(sc.title, '') AS scene_title,
                COALESCE(sev.title, '') AS start_event_title,
                COALESCE(eev.title, '') AS end_event_title,
                s.effective_from, s.effective_to, s.is_current, s.sort_order,
                s.created_at, s.updated_at, COALESCE(v.revision,0) AS revision_counter, COALESCE(v.updated_at,'') AS revision_at
         FROM novel_relation_stages s
         LEFT JOIN agent_resource_revisions v ON v.resource_kind='novel.relation_stage' AND v.resource_id=s.id
         LEFT JOIN novel_character_relations r
           ON r.id = s.relation_id AND r.project_id = s.project_id
         LEFT JOIN novel_characters fc
           ON fc.id = r.from_character_id AND fc.project_id = r.project_id
         LEFT JOIN novel_characters tc
           ON tc.id = r.to_character_id AND tc.project_id = r.project_id
         LEFT JOIN novel_chapters ch
           ON ch.id = s.chapter_id AND ch.project_id = s.project_id
         LEFT JOIN novel_scene_plans sc
           ON sc.id = s.scene_id AND sc.project_id = s.project_id
         LEFT JOIN novel_timeline_events sev
           ON sev.id = s.start_event_id AND sev.project_id = s.project_id
         LEFT JOIN novel_timeline_events eev
           ON eev.id = s.end_event_id AND eev.project_id = s.project_id
         WHERE s.project_id = ?1
         ORDER BY s.relation_id, s.sort_order, s.created_at, s.id",
    )?;
    let rows = stmt.query_map(params![project_id], map_relation_stage)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

pub fn read_arc(conn: &Connection, project_id: &str, id: &str) -> AppResult<NovelCharacterArc> {
    read_arcs(conn, project_id)?
        .into_iter()
        .find(|arc| arc.id == id)
        .ok_or_else(|| AppError::NotFound("人物弧光不存在或已被删除".into()))
}

pub fn read_arc_node(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelCharacterArcNode> {
    read_arc_nodes(conn, project_id)?
        .into_iter()
        .find(|node| node.id == id)
        .ok_or_else(|| AppError::NotFound("弧光节点不存在或已被删除".into()))
}

pub fn read_relation_stage(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelRelationStage> {
    read_relation_stages(conn, project_id)?
        .into_iter()
        .find(|stage| stage.id == id)
        .ok_or_else(|| AppError::NotFound("关系阶段不存在或已被删除".into()))
}
