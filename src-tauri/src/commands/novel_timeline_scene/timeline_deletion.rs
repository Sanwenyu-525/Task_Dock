//! 时间线删除预览绑定级联行、锚点依赖与跨模块引用；不删除章节或证据文字。
use super::*;
use crate::agent_access::{domains::idempotency::fingerprint, Principal};
use serde_json::{json, Value};
pub fn timeline_delete_impact_in_conn(
    conn: &Connection,
    project: &str,
    kind: TimelineResourceKind,
    id: &str,
) -> AppResult<Value> {
    let target = timeline_detail_in_conn(conn, project, kind, id)?;
    let mut impact = json!({"eventsDeleted":0,"relationsDeleted":0,"presentationsDeleted":0,"eventLinksRemoved":0,"arcNodesDetached":0,"relationStagesDetached":0,"threadHistoryDetached":0,"arcParentsTouched":0,"relationParentsTouched":0,"threadsTouched":0,"weakSceneLinksPreserved":0,"weakThreadLinksPreserved":0,"chaptersDeleted":0});
    let mut body =
        json!({"projectId":project,"target":target,"kind":kind.operation(),"blockedByAnchors":[]});
    match kind {
        TimelineResourceKind::Event => {
            let relations = timeline_relations_for_event(conn, project, id)?;
            let presentations = timeline_presentations_for_event(conn, project, id)?;
            let mut stmt=conn.prepare("SELECT id,title,relative_anchor_event_id,updated_at FROM novel_timeline_events WHERE project_id=?1 AND relative_anchor_event_id=?2 ORDER BY id")?;
            let anchors=stmt.query_map(params![project,id],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"anchorId":r.get::<_,String>(2)?,"updatedAt":r.get::<_,String>(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
            let versions = crate::commands::novel_arcs_threads::capture_event_reference_versions(
                conn, project, id,
            )?;
            impact["eventsDeleted"] = json!(1);
            impact["relationsDeleted"] = json!(relations.len());
            impact["presentationsDeleted"] = json!(presentations.len());
            impact["eventLinksRemoved"] = json!(target["links"].as_array().map_or(0, Vec::len));
            for (field, resource) in [
                ("arcNodesDetached", "novel.character_arc_node"),
                ("relationStagesDetached", "novel.relation_stage"),
                ("arcParentsTouched", "novel.character_arc"),
                ("relationParentsTouched", "novel.character_relation"),
                ("threadsTouched", "novel.story_thread"),
            ] {
                impact[field] = json!(versions
                    .iter()
                    .filter(|v| v.resource_kind == resource)
                    .count());
            }
            let mut stmt=conn.prepare("SELECT id,thread_id,timeline_event_id,changed_at FROM novel_story_thread_status_history WHERE project_id=?1 AND timeline_event_id=?2 ORDER BY id")?;
            let history=stmt.query_map(params![project,id],|r|Ok(json!({"id":r.get::<_,String>(0)?,"threadId":r.get::<_,String>(1)?,"eventId":r.get::<_,String>(2)?,"changedAt":r.get::<_,String>(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
            impact["threadHistoryDetached"] = json!(history.len());
            body["historyReferences"] = json!(history);
            body["relations"] = json!(relations);
            body["presentations"] = json!(presentations);
            body["blockedByAnchors"] = json!(anchors);
            body["referenceVersions"] = json!(versions);
            for (field,sql) in [
                ("weakSceneLinksPreserved","SELECT id,scene_id,role,note,created_at FROM novel_scene_links WHERE project_id=?1 AND entity_type='timeline_event' AND entity_id=?2 ORDER BY id"),
                ("weakThreadLinksPreserved","SELECT id,thread_id,role,note,created_at FROM novel_story_thread_links WHERE project_id=?1 AND target_type='timeline_event' AND target_id=?2 ORDER BY id")
            ] {
                let mut stmt=conn.prepare(sql)?;
                let links=stmt.query_map(params![project,id],|r|Ok(json!({"id":r.get::<_,String>(0)?,"ownerId":r.get::<_,String>(1)?,"role":r.get::<_,String>(2)?,"note":r.get::<_,String>(3)?,"createdAt":r.get::<_,String>(4)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
                impact[field]=json!(links.len());body[field]=json!(links);
            }
        }
        TimelineResourceKind::Relation => impact["relationsDeleted"] = json!(1),
        TimelineResourceKind::Presentation => impact["presentationsDeleted"] = json!(1),
    }
    let research = if matches!(kind, TimelineResourceKind::Event) {
        Some(crate::commands::novel_object_research::object_research_deletion_fingerprint_in_conn(
            conn, project, "timeline_event", id,
        )?)
    } else { None };
    if let Some(research) = research.as_ref() {
        impact["objectResearchPreserved"] = json!(research.count);
    }
    body["impact"] = impact;
    let hash = if let Some(research) = research {
        fingerprint("novel.timeline.delete", &json!({
            "preview": &body, "objectResearch": research,
        }))
    } else { fingerprint("novel.timeline.delete", &body) };
    body["previewHash"] = json!(hash);
    Ok(body)
}
pub fn timeline_delete_in_conn(
    conn: &Connection,
    project: &str,
    kind: TimelineResourceKind,
    id: &str,
    expected: Option<i64>,
    preview_hash: Option<&str>,
    actor: &Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project, true)?;
    check_timeline_expected(conn, project, expected)?;
    if let Some(hash) = preview_hash {
        let preview = timeline_delete_impact_in_conn(conn, project, kind, id)?;
        if preview["previewHash"].as_str() != Some(hash) {
            return Err(AppError::Conflict(
                "时间线、关联或引用已变化，请重新预览并确认".into(),
            ));
        }
    }
    match kind {
        TimelineResourceKind::Event => {
            let versions = crate::commands::novel_arcs_threads::capture_event_reference_versions(
                conn, project, id,
            )?;
            timeline_event_delete_data_in_conn(conn, project, id)?;
            crate::commands::novel_arcs_threads::finish_event_reference_versions(
                conn, versions, actor,
            )?;
        }
        TimelineResourceKind::Relation => timeline_relation_delete_data_in_conn(conn, project, id)?,
        TimelineResourceKind::Presentation => {
            event_presentation_delete_data_in_conn(conn, project, id)?
        }
    }
    touch_timeline(conn, project, actor)?;
    Ok(())
}
