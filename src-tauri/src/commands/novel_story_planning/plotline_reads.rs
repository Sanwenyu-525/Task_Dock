//! 剧情线定向详情和删除影响；弱引用保留，节点关联级联移除。
use super::*;
use serde_json::{json, Value};

pub fn read_plotline_in_conn(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    ensure_novel_project(conn, project, false)?;
    let mut value = json!(read_plotline(conn, project, id)?);
    value["revision"] = json!(plotline_revision_in_conn(conn, project)?);
    Ok(value)
}
pub fn plotline_delete_impact_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<Value> {
    let target = read_plotline_in_conn(conn, project, id)?;
    let mut stmt = conn.prepare(
        "SELECT id,project_id,node_id,plotline_id,created_at FROM novel_outline_node_plotlines
         WHERE project_id=?1 AND plotline_id=?2 ORDER BY id",
    )?;
    let links = stmt.query_map(params![project, id], |r| {
        Ok(json!({"id":r.get::<_,String>(0)?,"projectId":r.get::<_,String>(1)?,
            "nodeId":r.get::<_,String>(2)?,"plotlineId":r.get::<_,String>(3)?,"createdAt":r.get::<_,String>(4)?}))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = conn.prepare(
        "SELECT id,thread_id,role,note,created_at FROM novel_story_thread_links
         WHERE project_id=?1 AND target_type='plotline' AND target_id=?2 ORDER BY id",
    )?;
    let weak = stmt.query_map(params![project, id], |r| {
        Ok(json!({"id":r.get::<_,String>(0)?,"threadId":r.get::<_,String>(1)?,"role":r.get::<_,String>(2)?,
            "note":r.get::<_,String>(3)?,"createdAt":r.get::<_,String>(4)?}))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    let current = super::delete_references::read_current_references(
        conn,
        project,
        id,
        super::delete_references::ReferenceTarget::Plotline,
    )?;
    let hash = crate::agent_access::domains::idempotency::fingerprint(
        "novel.plotline.delete",
        &json!({"projectId":project,"target":target,"nodeLinks":links,"weakThreadLinks":weak,"currentReferences":current}),
    );
    Ok(
        json!({"projectId":project,"target":target,"previewHash":hash,
        "nodeLinks":links.iter().map(|row|json!({"id":row["id"],"nodeId":row["nodeId"]})).collect::<Vec<_>>(),
        "currentReferences":current,
        "impact":{"nodeLinksRemoved":links.len(),"weakThreadLinksPreserved":weak.len(),"nodesDeleted":0,"chaptersDeleted":0,
        "sceneLinksRemoved":current.scene_links.len(),"eventLinksRemoved":current.event_links.len(),"scenesTouched":current.scenes.len(),"timelineEventsTouched":current.timeline_events.len()}}),
    )
}
