//! UI 与 Agent 共用卷/章删除核心，调用方持有事务。
use super::*;

pub fn novel_volume_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        novel_volume_delete_in_conn(
            conn,
            id,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub(crate) fn novel_volume_delete_in_conn(
    conn: &Connection,
    id: &str,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    (|| {
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_volumes WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(owner) = owner else {
            return Err(AppError::NotFound("卷不存在或已被删除".into()));
        };
        ensure_novel_project(conn, &owner, true)?;
        let review_before = crate::commands::novel_revisions::capture_review_references(
            conn,
            &owner,
            crate::commands::novel_revisions::ReviewReferenceTarget::Volume(id),
        )?;
        // 章节由 v58 外键 ON DELETE CASCADE 一并删除。
        let continuity_before = crate::commands::novel_continuity::capture_continuity_references(
            conn,
            &owner,
            crate::commands::novel_continuity::ContinuityReferenceTarget::Volume(id),
        )?;
        crate::commands::novel_story_planning::note_outline_reference_delete(
            conn,
            &owner,
            crate::commands::novel_story_planning::OutlineReferenceTarget::Volume(id),
            actor,
        )?;
        crate::commands::novel_timeline_scene::note_timeline_reference_delete(
            conn,
            &owner,
            crate::commands::novel_timeline_scene::TimelineReferenceTarget::Volume(id),
            actor,
        )?;
        crate::commands::novel_timeline_scene::note_scene_parent_delete(
            conn,
            &owner,
            crate::commands::novel_timeline_scene::TimelineReferenceTarget::Volume(id),
            actor,
        )?;
        let planning_before=crate::commands::novel_arcs_threads::scene_reference_versions::capture_location_reference_versions(conn,&owner,crate::commands::novel_arcs_threads::scene_reference_versions::LocationReferenceTarget::Volume(id))?;
        crate::commands::novel_workspace::note_entity_refs_reference_delete(
            conn,
            &owner,
            crate::commands::novel_workspace::EntityRefReferenceTarget::Volume(id),
            actor,
        )?;
        conn.execute("DELETE FROM novel_volumes WHERE id = ?1", params![id])?;
        crate::commands::novel_arcs_threads::finish_scene_reference_versions(
            conn,
            planning_before,
            actor,
        )?;
        crate::commands::novel_continuity::finish_continuity_reference_changes(
            conn,
            continuity_before,
            actor,
        )?;
        crate::commands::novel_revisions::finish_review_reference_changes(
            conn,
            review_before,
            actor,
        )?;
        Ok(())
    })()
}

pub fn novel_chapter_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        novel_chapter_delete_in_conn(
            conn,
            id,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub(crate) fn novel_chapter_delete_in_conn(
    conn: &Connection,
    id: &str,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    (|| {
        let project_id = chapter_project_id(conn, id)?;
        ensure_novel_project(conn, &project_id, true)?;
        let review_before = crate::commands::novel_revisions::capture_review_references(
            conn,
            &project_id,
            crate::commands::novel_revisions::ReviewReferenceTarget::Chapter(id),
        )?;
        let continuity_before = crate::commands::novel_continuity::capture_continuity_references(
            conn,
            &project_id,
            crate::commands::novel_continuity::ContinuityReferenceTarget::Chapter(id),
        )?;
        crate::commands::novel_story_planning::note_outline_reference_delete(
            conn,
            &project_id,
            crate::commands::novel_story_planning::OutlineReferenceTarget::Chapter(id),
            actor,
        )?;
        crate::commands::novel_timeline_scene::note_timeline_reference_delete(
            conn,
            &project_id,
            crate::commands::novel_timeline_scene::TimelineReferenceTarget::Chapter(id),
            actor,
        )?;
        crate::commands::novel_timeline_scene::note_scene_parent_delete(
            conn,
            &project_id,
            crate::commands::novel_timeline_scene::TimelineReferenceTarget::Chapter(id),
            actor,
        )?;
        let planning_before=crate::commands::novel_arcs_threads::scene_reference_versions::capture_location_reference_versions(conn,&project_id,crate::commands::novel_arcs_threads::scene_reference_versions::LocationReferenceTarget::Chapter(id))?;
        crate::commands::novel_workspace::note_entity_refs_reference_delete(
            conn,
            &project_id,
            crate::commands::novel_workspace::EntityRefReferenceTarget::Chapter(id),
            actor,
        )?;
        conn.execute("DELETE FROM novel_chapters WHERE id = ?1", params![id])?;
        crate::commands::novel_arcs_threads::finish_scene_reference_versions(
            conn,
            planning_before,
            actor,
        )?;
        crate::commands::novel_continuity::finish_continuity_reference_changes(
            conn,
            continuity_before,
            actor,
        )?;
        crate::commands::novel_revisions::finish_review_reference_changes(
            conn,
            review_before,
            actor,
        )?;
        Ok(())
    })()
}
