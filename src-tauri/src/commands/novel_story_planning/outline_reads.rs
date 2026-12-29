//! 大纲详情与子树删除影响；哈希逐行计算，不缓存整个子树摘要正文。
use super::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
pub(super) const SUBTREE: &str = "WITH RECURSIVE subtree(id) AS (SELECT id FROM novel_outline_nodes WHERE project_id=?1 AND id=?2 UNION SELECT n.id FROM novel_outline_nodes n JOIN subtree s ON n.parent_id=s.id WHERE n.project_id=?1)";
pub fn outline_node_detail_in_conn(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    ensure_novel_project(conn, project, false)?;
    let mut value = json!(read_node(conn, project, id)?);
    value["revision"] = json!(outline_revision_in_conn(conn, project)?);
    let mut stmt=conn.prepare("SELECT plotline_id FROM novel_outline_node_plotlines WHERE project_id=?1 AND node_id=?2 ORDER BY plotline_id")?;
    let ids = stmt
        .query_map(params![project, id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    value["plotlineIds"] = json!(ids);
    Ok(value)
}
fn note_hash(hash: &mut Sha256, kind: &str, value: Value) {
    hash.update(crate::agent_access::domains::idempotency::fingerprint(kind, &value).as_bytes());
}
pub fn outline_delete_impact_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<Value> {
    let target = outline_node_detail_in_conn(conn, project, id)?;
    let mut hash = Sha256::new();
    note_hash(
        &mut hash,
        "novel.outline.delete",
        json!({"projectId":project,"target":target}),
    );
    let mut summaries = Vec::new();
    let mut stmt = conn.prepare(&format!(
        "{SUBTREE} {NODE_SELECT} WHERE project_id=?1 AND id IN(SELECT id FROM subtree) ORDER BY id"
    ))?;
    let mut rows = stmt.query(params![project, id])?;
    while let Some(row) = rows.next()? {
        let node = row_to_node(row)?;
        summaries.push(json!({"id":node.id,"title":node.title,"parentId":node.parent_id,"nodeKind":node.node_kind}));
        note_hash(&mut hash, "node", json!(node));
    }
    let mut links = Vec::new();
    let mut stmt=conn.prepare(&format!("{SUBTREE} SELECT id,node_id,plotline_id,created_at FROM novel_outline_node_plotlines WHERE project_id=?1 AND node_id IN(SELECT id FROM subtree) ORDER BY id"))?;
    let mut rows = stmt.query(params![project, id])?;
    while let Some(r) = rows.next()? {
        let row = json!({"id":r.get::<_,String>(0)?,"nodeId":r.get::<_,String>(1)?,"plotlineId":r.get::<_,String>(2)?,"createdAt":r.get::<_,String>(3)?});
        links.push(json!({"id":row["id"],"nodeId":row["nodeId"],"plotlineId":row["plotlineId"]}));
        note_hash(&mut hash, "link", row);
    }
    let arcs =
        crate::commands::novel_arcs_threads::capture_arc_outline_references(conn, project, id)?;
    for arc in &arcs {
        note_hash(&mut hash, "arc-ref", json!(arc));
    }
    let arc_count = arcs.iter().map(|a| &a.arc_id).collect::<HashSet<_>>().len();
    let current = super::delete_references::read_current_references(
        conn,
        project,
        id,
        super::delete_references::ReferenceTarget::Outline,
    )?;
    note_hash(&mut hash, "current-references", json!(&current));
    // The subtree also cascades its explicit story-brief field captures and
    // version watermarks. Bind the persisted evidence, not just the aggregate
    // outline revision, and report counts without copying long captured text.
    let mut brief_ref_versions = 0usize;
    let mut stmt = conn.prepare(&format!(
        "{SUBTREE} SELECT node_id,version,created_at,updated_at FROM novel_outline_brief_ref_versions
         WHERE project_id=?1 AND node_id IN(SELECT id FROM subtree) ORDER BY node_id"
    ))?;
    let mut rows = stmt.query(params![project, id])?;
    while let Some(row) = rows.next()? {
        brief_ref_versions += 1;
        note_hash(&mut hash, "brief-ref-version", json!({
            "nodeId":row.get::<_,String>(0)?, "version":row.get::<_,i64>(1)?,
            "createdAt":row.get::<_,String>(2)?, "updatedAt":row.get::<_,String>(3)?,
        }));
    }
    let mut brief_refs = 0usize;
    let mut brief_ref_fields = std::collections::BTreeMap::<String, usize>::new();
    let mut stmt = conn.prepare(&format!(
        "{SUBTREE} SELECT node_id,field,captured_value,captured_brief_revision FROM novel_outline_brief_refs
         WHERE project_id=?1 AND node_id IN(SELECT id FROM subtree) ORDER BY node_id,field"
    ))?;
    let mut rows = stmt.query(params![project, id])?;
    while let Some(row) = rows.next()? {
        let field: String = row.get(1)?;
        brief_refs += 1;
        *brief_ref_fields.entry(field.clone()).or_default() += 1;
        note_hash(&mut hash, "brief-ref", json!({
            "nodeId":row.get::<_,String>(0)?, "field":field,
            "capturedValue":row.get::<_,String>(2)?, "capturedBriefRevision":row.get::<_,i64>(3)?,
        }));
    }
    let digest = format!("{:x}", hash.finalize());
    Ok(
        json!({"projectId":project,"target":target,"previewHash":digest,"nodes":summaries,"nodeLinks":links,"currentReferences":current,"briefRefFields":brief_ref_fields,
        "impact":{"nodesDeleted":summaries.len(),"descendants":summaries.len().saturating_sub(1),"nodeLinksRemoved":links.len(),"arcNodesDetached":arcs.len(),"arcsTouched":arc_count,"chaptersDeleted":0,"briefRefsRemoved":brief_refs,"briefRefVersionsRemoved":brief_ref_versions,
        "sceneLinksRemoved":current.scene_links.len(),"eventLinksRemoved":current.event_links.len(),"scenesTouched":current.scenes.len(),"timelineEventsTouched":current.timeline_events.len()}}),
    )
}
