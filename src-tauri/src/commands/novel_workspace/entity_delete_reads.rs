//! 删除预览绑定完整持久字段、级联行与将保留的弱引用；写响应只返回影响摘要。
use super::*;
use crate::agent_access::domains::{idempotency::fingerprint, revision::read_revision_snapshot};
use rusqlite::types::Value as SqlValue;
use serde_json::{json, Value};

fn rows(
    conn: &Connection,
    project: &str,
    id: &str,
    sql: &str,
    resource: Option<&str>,
) -> AppResult<Vec<Value>> {
    let mut stmt = conn.prepare(sql)?;
    let values = stmt
        .query_map(params![project, id], |row| {
            let id: String = row.get("id")?;
            let at: Option<String> = if resource.is_some() {
                Some(row.get("updated_at")?)
            } else {
                None
            };
            let mut object = serde_json::Map::new();
            for (index, name) in row.as_ref().column_names().iter().enumerate() {
                let value = match row.get::<_, SqlValue>(index)? {
                    SqlValue::Null => Value::Null,
                    SqlValue::Integer(v) => json!(v),
                    SqlValue::Real(v) => json!(v),
                    SqlValue::Text(v) => json!(v),
                    SqlValue::Blob(v) => json!({"sqliteBlob":v}),
                };
                object.insert((*name).into(), value);
            }
            Ok((Value::Object(object), id, at))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for (mut value, id, at) in values {
        if let (Some(kind), Some(at)) = (resource, at) {
            value["resourceRevision"] =
                json!(read_revision_snapshot(conn, kind, &id, &at)?.revision);
        }
        out.push(value);
    }
    Ok(out)
}
pub fn entity_delete_impact_in_conn(
    conn: &Connection,
    project: &str,
    kind: NovelEntityKind,
    id: &str,
) -> AppResult<Value> {
    ensure_novel_project(conn, project, false)?;
    let (target, _) = entity_deletion::entity_target_in_conn(conn, project, kind, id)?;
    let queries:&[(&str,Option<&str>,&str)]=match kind {
        NovelEntityKind::Character=>&[
            ("relations",Some("novel.character_relation"),"SELECT * FROM novel_character_relations WHERE project_id=?1 AND (from_character_id=?2 OR to_character_id=?2) ORDER BY id"),
            ("arcs",Some("novel.character_arc"),"SELECT * FROM novel_character_arcs WHERE project_id=?1 AND character_id=?2 ORDER BY id"),
            ("arcNodes",Some("novel.character_arc_node"),"SELECT * FROM novel_character_arc_nodes WHERE project_id=?1 AND arc_id IN(SELECT id FROM novel_character_arcs WHERE project_id=?1 AND character_id=?2) ORDER BY id"),
            ("stages",Some("novel.relation_stage"),"SELECT * FROM novel_relation_stages WHERE project_id=?1 AND relation_id IN(SELECT id FROM novel_character_relations WHERE project_id=?1 AND (from_character_id=?2 OR to_character_id=?2)) ORDER BY id"),
            ("refs",None,"SELECT * FROM novel_entity_refs WHERE project_id=?1 AND entity_type='character' AND entity_id=?2 ORDER BY id"),
            ("timelineLinks",None,"SELECT * FROM novel_timeline_event_links WHERE project_id=?1 AND entity_type='character' AND entity_id=?2 ORDER BY id"),
            ("sceneLinks",None,"SELECT * FROM novel_scene_links WHERE project_id=?1 AND entity_type='character' AND entity_id=?2 ORDER BY id"),
            ("scenes",None,"SELECT * FROM novel_scene_plans WHERE project_id=?1 AND pov_character_id=?2 ORDER BY id"),
            ("weakThreadLinks",None,"SELECT * FROM novel_story_thread_links WHERE project_id=?1 AND target_type='character' AND target_id=?2 ORDER BY id"),
            ("characterAdoptions",None,"SELECT * FROM novel_character_adoptions WHERE project_id=?1 AND character_id=?2 ORDER BY id"),
        ],
        NovelEntityKind::Worldview=>&[
            ("factionMembers",Some("novel.character"),"SELECT id,updated_at,faction_entry_id FROM novel_characters WHERE project_id=?1 AND faction_entry_id=?2 ORDER BY id"),
            ("refs",None,"SELECT * FROM novel_entity_refs WHERE project_id=?1 AND entity_type='worldview' AND entity_id=?2 ORDER BY id"),
            ("timelineLinks",None,"SELECT * FROM novel_timeline_event_links WHERE project_id=?1 AND entity_type='worldview' AND entity_id=?2 ORDER BY id"),
            ("sceneLinks",None,"SELECT * FROM novel_scene_links WHERE project_id=?1 AND entity_type='worldview' AND entity_id=?2 ORDER BY id"),
            ("scenes",None,"SELECT * FROM novel_scene_plans WHERE project_id=?1 AND location_id=?2 ORDER BY id"),
            ("events",None,"SELECT * FROM novel_timeline_events WHERE project_id=?1 AND location_id=?2 ORDER BY id"),
            ("weakThreadLinks",None,"SELECT * FROM novel_story_thread_links WHERE project_id=?1 AND target_type='worldview' AND target_id=?2 ORDER BY id"),
            ("weakEvidence",None,"SELECT * FROM novel_continuity_finding_evidence WHERE project_id=?1 AND ref_type='worldview' AND ref_id=?2 ORDER BY id"),
        ],
    };
    let mut captured = serde_json::Map::new();
    for (name, resource, sql) in queries {
        captured.insert(
            (*name).into(),
            json!(rows(conn, project, id, sql, *resource)?),
        );
    }
    let count = |key: &str| {
        captured
            .get(key)
            .and_then(Value::as_array)
            .map_or(0, Vec::len)
    };
    let character = kind == NovelEntityKind::Character;
    let scene_changed = count("scenes") + count("sceneLinks") > 0;
    let time_changed = count("events") + count("timelineLinks") > 0;
    let refs_revision = if count("refs") > 0 {
        Some(entity_refs_revision_in_conn(conn, project)?)
    } else {
        None
    };
    let scene_revision = if scene_changed {
        Some(crate::commands::novel_timeline_scene::scene_revision_in_conn(conn, project)?)
    } else {
        None
    };
    let timeline_revision = if time_changed {
        Some(crate::commands::novel_timeline_scene::timeline_revision_in_conn(conn, project)?)
    } else {
        None
    };
    let research = if character { None } else {
        Some(crate::commands::novel_object_research::object_research_deletion_fingerprint_in_conn(
            conn, project, "worldview", id,
        )?)
    };
    let mut impact = json!({"charactersDeleted":usize::from(character),"worldviewsDeleted":usize::from(!character),"relationsDeleted":count("relations"),"arcsDeleted":count("arcs"),"arcNodesDeleted":count("arcNodes"),"relationStagesDeleted":count("stages"),"entityRefsDeleted":count("refs"),"timelineLinksRemoved":count("timelineLinks"),"sceneLinksRemoved":count("sceneLinks"),"scenePovDetached":if character {count("scenes")} else {0},"sceneLocationsDetached":if character {0} else {count("scenes")},"eventLocationsDetached":count("events"),"weakThreadLinksPreserved":count("weakThreadLinks"),"weakContinuityEvidencePreserved":count("weakEvidence"),"characterAdoptionsPreserved":count("characterAdoptions"),"chaptersDeleted":0,"manuscriptsDeleted":0});
    impact["factionMembersDetached"] = json!(count("factionMembers"));
    let mut hash_body = json!({"projectId":project,"target":target,"rows":captured,"refsRevision":refs_revision,"sceneRevision":scene_revision,"timelineRevision":timeline_revision});
    if let Some(research) = research {
        impact["objectResearchPreserved"] = json!(research.count);
        hash_body["objectResearch"] = json!(research);
    }
    let hash = fingerprint(kind.delete_operation(), &hash_body);
    Ok(json!({"projectId":project,"target":target,"impact":impact,"previewHash":hash}))
}
