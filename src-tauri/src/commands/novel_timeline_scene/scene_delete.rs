//! 场景删除与审校引用版本同事务，不改动问题证据或状态历史。
use super::*;
use crate::agent_access::{Principal, Source};

pub fn scene_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    let project_id = project_id.trim();
    let id = id.trim();
    db.with_transaction(|conn| {
        scene_delete_in_conn(conn, project_id, id, &Principal::local(Source::Ui))
    })
}
pub fn scene_delete_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
    actor: &Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project_id, true)?;
    read_scene(conn, project_id, id)?;
    let versions = crate::commands::novel_arcs_threads::capture_scene_reference_versions(
        conn, project_id, id,
    )?;
    let before = crate::commands::novel_revisions::capture_review_references(
        conn,
        project_id,
        crate::commands::novel_revisions::ReviewReferenceTarget::Scene(id),
    )?;
    let continuity_before = crate::commands::novel_continuity::capture_continuity_references(
        conn,
        project_id,
        crate::commands::novel_continuity::ContinuityReferenceTarget::Scene(id),
    )?;
    note_timeline_reference_delete(conn, project_id, TimelineReferenceTarget::Scene(id), actor)?;
    let changed = conn.execute(
        "DELETE FROM novel_scene_plans WHERE id=?1 AND project_id=?2",
        params![id, project_id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("场景不存在".into()));
    }
    crate::commands::novel_revisions::finish_review_reference_changes(conn, before, actor)?;
    crate::commands::novel_arcs_threads::finish_scene_reference_versions(conn, versions, actor)?;
    crate::commands::novel_continuity::finish_continuity_reference_changes(
        conn,
        continuity_before,
        actor,
    )?;
    touch_scene(conn, project_id, actor)?;
    Ok(())
}
