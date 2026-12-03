//! 定位对象删除只解除范围引用，不替作者关闭 Finding；版本与外层删除同事务。
use super::*;
use crate::agent_access::Principal;
pub enum ContinuityReferenceTarget<'a> {
    Volume(&'a str),
    Chapter(&'a str),
    Scene(&'a str),
}
type FindingReferences = (String, String, Option<String>, Option<String>);
pub struct ContinuityReferenceBaseline {
    project: String,
    findings: Vec<FindingReferences>,
}
pub fn capture_continuity_references(
    conn: &Connection,
    project: &str,
    target: ContinuityReferenceTarget<'_>,
) -> AppResult<ContinuityReferenceBaseline> {
    let (id, clause) = match target {
        ContinuityReferenceTarget::Scene(id) => (id,"scope_scene_id=?2"),
        ContinuityReferenceTarget::Chapter(id) => (id,"scope_chapter_id=?2 OR scope_scene_id IN(SELECT id FROM novel_scene_plans WHERE project_id=?1 AND chapter_id=?2)"),
        ContinuityReferenceTarget::Volume(id) => (id,"scope_chapter_id IN(SELECT id FROM novel_chapters WHERE project_id=?1 AND volume_id=?2) OR scope_scene_id IN(SELECT s.id FROM novel_scene_plans s JOIN novel_chapters c ON c.id=s.chapter_id AND c.project_id=s.project_id WHERE c.project_id=?1 AND c.volume_id=?2)"),
    };
    let mut stmt=conn.prepare(&format!("SELECT id,updated_at,scope_chapter_id,scope_scene_id FROM novel_continuity_findings WHERE project_id=?1 AND ({clause})"))?;
    let findings = stmt
        .query_map(params![project, id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ContinuityReferenceBaseline {
        project: project.into(),
        findings,
    })
}
pub fn finish_continuity_reference_changes(
    conn: &Connection,
    before: ContinuityReferenceBaseline,
    actor: &Principal,
) -> AppResult<()> {
    finish_continuity_context_changes(conn, before, actor, false)
}
/// 不改历史范围或作者状态；换章引起的定位变化仍推进Finding和检查集合版本。
pub fn finish_continuity_scene_parent_change(
    conn: &Connection,
    before: ContinuityReferenceBaseline,
    actor: &Principal,
) -> AppResult<()> {
    finish_continuity_context_changes(conn, before, actor, true)
}
fn finish_continuity_context_changes(
    conn: &Connection,
    before: ContinuityReferenceBaseline,
    actor: &Principal,
    context_changed: bool,
) -> AppResult<()> {
    let now = now_iso();
    let mut changed = false;
    for (id, at, chapter, scene) in before.findings {
        let after:Option<(Option<String>,Option<String>)>=conn.query_row("SELECT scope_chapter_id,scope_scene_id FROM novel_continuity_findings WHERE project_id=?1 AND id=?2",params![before.project,id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
        if after.is_some_and(|after| context_changed || after != (chapter, scene)) {
            conn.execute(
                "UPDATE novel_continuity_findings SET updated_at=?1 WHERE project_id=?2 AND id=?3",
                params![now, before.project, id],
            )?;
            note_finding_write(conn, &id, &at, &now, None, actor)?;
            changed = true;
        }
    }
    if changed {
        touch_continuity(conn, &before.project, actor)?;
    }
    Ok(())
}
