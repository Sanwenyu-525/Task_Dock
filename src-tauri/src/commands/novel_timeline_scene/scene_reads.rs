//! 定向场景详情与删除预览；读取不创建版本，也不读取章节正文。
use super::*;
use crate::agent_access::{
    domains::{idempotency::fingerprint, revision::read_revision_snapshot},
    Principal,
};
use serde_json::{json, Value};

pub fn scene_detail_in_conn(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    ensure_novel_project(conn, project, false)?;
    let mut value = json!(read_scene(conn, project, id)?);
    let mut stmt = conn.prepare("SELECT id,project_id,scene_id,entity_type,entity_id,role,note,created_at FROM novel_scene_links WHERE project_id=?1 AND scene_id=?2 ORDER BY created_at,id")?;
    let links = stmt
        .query_map(params![project, id], |r| {
            Ok(NovelSceneLink {
                id: r.get(0)?,
                project_id: r.get(1)?,
                scene_id: r.get(2)?,
                entity_type: r.get(3)?,
                entity_id: r.get(4)?,
                role: r.get(5)?,
                note: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    value["revision"] = json!(scene_revision_in_conn(conn, project)?);
    value["links"] = json!(links);
    Ok(value)
}
pub fn scene_delete_impact_in_conn(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    let target = scene_detail_in_conn(conn, project, id)?;
    let versions =
        crate::commands::novel_arcs_threads::capture_scene_reference_versions(conn, project, id)?;
    let mut body = json!({"projectId":project,"target":target,"referenceVersions":versions});
    let mut impact = json!({"scenesDeleted":1,"sceneLinksRemoved":target["links"].as_array().map_or(0,Vec::len),"chaptersDeleted":0,"presentationsDetached":0,"arcNodesDetached":0,"relationStagesDetached":0,"threadHistoryDetached":0,"reviewIssuesDetached":0,"reviewRoundsTouched":0,"findingsDetached":0,"weakThreadLinksPreserved":0});
    for (field,kind,sql) in [
        ("presentationsDetached","novel.timeline","SELECT id,updated_at FROM novel_event_presentations WHERE project_id=?1 AND scene_id=?2 ORDER BY id"),
        ("reviewIssuesDetached","novel.review_issue","SELECT id,updated_at FROM novel_review_issues WHERE project_id=?1 AND scene_id=?2 ORDER BY id"),
        ("reviewRoundsTouched","novel.review_round","SELECT id,updated_at FROM novel_review_rounds WHERE project_id=?1 AND (scope_scene_id=?2 OR id IN(SELECT round_id FROM novel_review_issues WHERE project_id=?1 AND scene_id=?2)) ORDER BY id"),
        ("findingsDetached","novel.continuity_finding","SELECT id,updated_at FROM novel_continuity_findings WHERE project_id=?1 AND scope_scene_id=?2 ORDER BY id"),
        ("weakFindingsPreserved","novel.continuity_finding","SELECT id,updated_at FROM novel_continuity_findings WHERE project_id=?1 AND target_type='scene' AND target_id=?2 ORDER BY id"),
    ] {
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![project,id], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut refs = Vec::new();
        for (id,at) in rows {
            let revision = if kind=="novel.timeline" { timeline_revision_in_conn(conn,project)? } else {read_revision_snapshot(conn,kind,&id,&at)?.revision};
            refs.push(json!({"id":id,"updatedAt":at,"revision":revision}));
        }
        impact[field] = json!(refs.len()); body[field] = json!(refs);
    }
    for (field, kind) in [
        ("arcNodesDetached", "novel.character_arc_node"),
        ("relationStagesDetached", "novel.relation_stage"),
    ] {
        impact[field] = json!(versions.iter().filter(|v| v.resource_kind == kind).count());
    }
    for (field,sql) in [
        ("threadHistoryDetached","SELECT id,thread_id,changed_at FROM novel_story_thread_status_history WHERE project_id=?1 AND scene_id=?2 ORDER BY id"),
        ("weakThreadLinksPreserved","SELECT id,thread_id,created_at FROM novel_story_thread_links WHERE project_id=?1 AND target_type='scene' AND target_id=?2 ORDER BY id"),
        ("weakEvidencePreserved","SELECT id,finding_id,created_at FROM novel_continuity_finding_evidence WHERE project_id=?1 AND ref_type='scene' AND ref_id=?2 ORDER BY id"),
        ("weakRunsPreserved","SELECT id,scope_id,created_at FROM novel_continuity_runs WHERE project_id=?1 AND scope_kind='scene' AND scope_id=?2 ORDER BY id"),
    ] {
        let mut stmt=conn.prepare(sql)?;
        let rows=stmt.query_map(params![project,id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        impact[field]=json!(rows.len());body[field]=json!(rows);
    }
    let research = crate::commands::novel_object_research::object_research_deletion_fingerprint_in_conn(
        conn, project, "scene", id,
    )?;
    impact["objectResearchPreserved"] = json!(research.count);
    body["impact"] = impact;
    body["previewHash"] = json!(fingerprint("novel.scene.delete", &json!({
        "preview": &body, "objectResearch": research,
    })));
    Ok(body)
}
pub fn scene_delete_checked_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    expected: Option<i64>,
    hash: Option<&str>,
    actor: &Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project, true)?;
    check_scene_expected(conn, project, expected)?;
    if let Some(hash) = hash {
        let preview = scene_delete_impact_in_conn(conn, project, id)?;
        if preview["previewHash"].as_str() != Some(hash) {
            return Err(AppError::Conflict(
                "场景关联或引用已变化，请重新预览并确认".into(),
            ));
        }
    }
    scene_delete_in_conn(conn, project, id, actor)
}
pub fn scene_read_impl(db: &Db, project: &str, delete_id: Option<&str>) -> AppResult<Value> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = if let Some(id) = delete_id {
            scene_delete_impact_in_conn(&tx, project, id)?
        } else {
            json!(scene_planning_snapshot_in_conn(&tx, project)?)
        };
        tx.commit()?;
        Ok(value)
    })
}
