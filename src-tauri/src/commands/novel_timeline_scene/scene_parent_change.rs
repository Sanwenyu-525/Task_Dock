//! 场景移章：呈现和当前规划位置跟随；审校与连续性保留历史范围并失效。
use super::*;
use crate::{
    agent_access::Principal,
    commands::{
        novel_arcs_threads as arcs, novel_continuity as continuity, novel_revisions as review,
    },
};

pub(super) fn scene_parent_changed(
    conn: &Connection,
    project: &str,
    scene: &str,
    chapter: &str,
    actor: &Principal,
) -> AppResult<()> {
    let review_before = review::capture_review_references(
        conn,
        project,
        review::ReviewReferenceTarget::Scene(scene),
    )?;
    let continuity_before = continuity::capture_continuity_references(
        conn,
        project,
        continuity::ContinuityReferenceTarget::Scene(scene),
    )?;
    let versions = arcs::capture_scene_reference_versions(conn, project, scene)?;
    // 呈现唯一性由服务层维护；移动不能把既有多条呈现静默合并或丢弃。
    let duplicate: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_event_presentations WHERE project_id=?1 AND scene_id=?2 GROUP BY event_id HAVING COUNT(*)>1)",
        params![project, scene], |r| r.get(0))?;
    if duplicate {
        return Err(AppError::Validation(
            "场景存在同一事件的重复呈现，请先整理后移章".into(),
        ));
    }
    let now = now_iso();
    let changed = conn.execute("UPDATE novel_event_presentations SET chapter_id=?1,updated_at=?2 WHERE project_id=?3 AND scene_id=?4 AND chapter_id<>?1", params![chapter,now,project,scene])?;
    if changed > 0 {
        touch_timeline(conn, project, actor)?;
    }
    // 弧光节点和关系阶段是可编辑规划；其章节与场景必须继续一致。
    for table in ["novel_character_arc_nodes", "novel_relation_stages"] {
        conn.execute(&format!("UPDATE {table} SET chapter_id=?1,updated_at=?2 WHERE project_id=?3 AND scene_id=?4"), params![chapter,now,project,scene])?;
    }
    arcs::finish_scene_reference_versions(conn, versions, actor)?;
    review::finish_review_scene_parent_change(conn, review_before, actor)?;
    continuity::finish_continuity_scene_parent_change(conn, continuity_before, actor)?;
    Ok(())
}
