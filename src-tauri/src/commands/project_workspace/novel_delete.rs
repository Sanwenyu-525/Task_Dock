//! UI 与 Agent 共用卷/章删除核心，调用方持有事务。
use super::*;
use crate::agent_access::{domains::novel, store::NoGuard, Principal, Source};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NovelStructureDeletionConfirmation {
    project_id: String,
    expected_revision: i64,
    preview_hash: String,
}

pub(super) fn delete_confirmed_novel_structure(
    db: &Db,
    id: String,
    kind: novel::DeleteKind,
    confirmation: NovelStructureDeletionConfirmation,
) -> AppResult<()> {
    let input = novel::DeleteInput {
        id,
        expected_revision: confirmation.expected_revision,
        preview_hash: confirmation.preview_hash,
        confirm: true,
    };
    novel::delete_resource(
        db,
        &Principal::local(Source::Ui),
        &confirmation.project_id,
        kind,
        input,
        &uuid::Uuid::new_v4().to_string(),
        &NoGuard,
    )?;
    Ok(())
}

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
        crate::commands::novel_delete_impact::ensure_no_pending_recovery_in_conn(
            conn,
            &owner,
            crate::commands::novel_delete_impact::ImpactTarget::Volume(id),
        )?;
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
        crate::commands::novel_delete_impact::ensure_no_pending_recovery_in_conn(
            conn,
            &project_id,
            crate::commands::novel_delete_impact::ImpactTarget::Chapter(id),
        )?;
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

#[cfg(test)]
mod pending_recovery_delete_tests {
    use super::*;
    use crate::commands::novel_manuscript_recovery::{store, RecoveryWrite};
    use crate::commands::novel_revisions::{revision_create_impl, NovelManuscriptRevisionDraft};
    use serde_json::Value;

    fn seed(db: &Db, name: &str) -> (String, String, String) {
        let project = workspace_project_save_impl(
            db, None, name.into(), "novel".into(), None, None, None,
        ).unwrap().id;
        let volume = novel_volume_save_impl(
            db, None, project.clone(), "Volume".into(), None,
        ).unwrap().id;
        let chapter = novel_chapter_save_impl(
            db, None, project.clone(), Some(volume.clone()), "Chapter".into(), None,
        ).unwrap().id;
        novel_chapter_save_content_impl(db, &chapter, "saved original".into()).unwrap();
        revision_create_impl(db, &project, &chapter, NovelManuscriptRevisionDraft {
            source: "manual".into(), note: "synthetic prior snapshot".into(),
        }).unwrap();
        (project, volume, chapter)
    }

    fn checkpoint(db: &Db, project: &str, chapter: &str) -> RecoveryWrite {
        let draft = RecoveryWrite {
            project_id: project.into(),
            chapter_id: chapter.into(),
            id: uuid::Uuid::new_v4().to_string(),
            sequence: 1,
            base_sha256: content_sha256("saved original"),
            content: "unique unsaved original\\n🌊".into(),
            selection_start: 0,
            selection_end: 0,
            scroll_top: 0.0,
        };
        db.with_transaction(|conn| store::write_in_conn(conn, &draft)).unwrap();
        draft
    }

    fn preview(db: &Db, project: &str, kind: novel::DeleteKind, id: &str) -> AppResult<Value> {
        novel::preview_deletion(db, &Principal::local(Source::Ui), project, kind, id)
    }

    fn confirm(db: &Db, project: &str, kind: novel::DeleteKind, p: &Value) -> AppResult<()> {
        let id = p["target"]["id"].as_str().unwrap().to_string();
        delete_confirmed_novel_structure(db, id, kind, NovelStructureDeletionConfirmation {
            project_id: project.into(),
            expected_revision: p["target"]["revision"].as_i64().unwrap(),
            preview_hash: p["previewHash"].as_str().unwrap().into(),
        })
    }

    fn assert_preserved(db: &Db, draft: &RecoveryWrite) {
        assert_eq!(novel_chapter_get_impl(db, &draft.chapter_id).unwrap().content, "saved original");
        db.with_read(|conn| {
            let restored = store::get_in_conn(conn, &draft.project_id, &draft.chapter_id,
                &draft.id, draft.sequence)?;
            assert_eq!(restored.content, draft.content);
            assert_eq!(conn.query_row(
                "SELECT COUNT(*) FROM novel_manuscript_revisions WHERE project_id=?1 AND chapter_id=?2",
                params![draft.project_id, draft.chapter_id], |r| r.get::<_,i64>(0)
            )?, 1);
            Ok(())
        }).unwrap();
    }

    fn clear(db: &Db, draft: &RecoveryWrite) {
        // Existing explicitly-discard path, with exact checkpoint sequence.
        db.with_transaction(|conn| store::clear_in_conn(conn, &draft.project_id,
            &draft.chapter_id, &draft.id, draft.sequence)).unwrap();
    }

    #[test]
    fn chapter_checkpoint_after_preview_blocks_checked_and_legacy_deletion() {
        let db = Db::open_in_memory().unwrap();
        let (project, _, chapter) = seed(&db, "chapter checkpoint");
        let previous = preview(&db, &project, novel::DeleteKind::Chapter, &chapter).unwrap();
        let draft = checkpoint(&db, &project, &chapter);
        assert!(matches!(confirm(&db, &project, novel::DeleteKind::Chapter, &previous),
            Err(AppError::Conflict(_))));
        assert!(matches!(novel_chapter_delete_impl(&db, &chapter), Err(AppError::Conflict(_))));
        assert!(matches!(preview(&db, &project, novel::DeleteKind::Chapter, &chapter),
            Err(AppError::Conflict(_))));
        assert_preserved(&db, &draft);
        let (other, _, other_chapter) = seed(&db, "other project unaffected");
        let current = preview(&db, &other, novel::DeleteKind::Chapter, &other_chapter).unwrap();
        confirm(&db, &other, novel::DeleteKind::Chapter, &current).unwrap();
        assert_preserved(&db, &draft);
        clear(&db, &draft);
        let current = preview(&db, &project, novel::DeleteKind::Chapter, &chapter).unwrap();
        confirm(&db, &project, novel::DeleteKind::Chapter, &current).unwrap();
        assert!(novel_chapter_get_impl(&db, &chapter).is_err());
    }

    #[test]
    fn root_pending_recovery_blocks_public_deletes_without_touching_other_project() {
        let db = Db::open_in_memory().unwrap();
        let (project, _, chapter) = seed(&db, "root checkpoint");
        let (other, _, other_chapter) = seed(&db, "other root");
        workspace_set_active_project_impl(&db, Some(project.clone())).unwrap();
        let draft = checkpoint(&db, &project, &chapter);
        let snapshot = || db.with_read(|conn| {
            let mut result = Vec::new();
            for table in ["workspace_projects", "planning_projects", "novel_volumes",
                "novel_chapters", "novel_manuscript_revisions", "novel_manuscript_recovery_drafts",
                "application_settings", "workspace_task_links", "capability_contexts"] {
                let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))?;
                let n = stmt.column_count();
                let rows = stmt.query_map([], |row| {
                    (0..n).map(|i| row.get::<_, rusqlite::types::Value>(i))
                        .collect::<rusqlite::Result<Vec<_>>>()
                })?;
                result.push(rows.collect::<rusqlite::Result<Vec<_>>>()?);
            }
            Ok(result)
        }).unwrap();
        let before = snapshot();
        assert!(matches!(workspace_project_delete_impl(&db, &project),
            Err(AppError::Conflict(_))));
        assert_eq!(snapshot(), before);
        assert!(matches!(crate::project_hub::service::delete_project(&db, &project),
            Err(AppError::Conflict(_))));
        assert_eq!(snapshot(), before);
        assert_preserved(&db, &draft);

        workspace_project_delete_impl(&db, &other).unwrap();
        assert!(novel_chapter_get_impl(&db, &other_chapter).is_err());
        assert_preserved(&db, &draft);
        clear(&db, &draft);
        crate::project_hub::service::delete_project(&db, &project).unwrap();
        assert!(novel_chapter_get_impl(&db, &chapter).is_err());
        assert!(workspace_project_get_impl(&db, &project).is_err());
    }

    #[test]
    fn volume_checkpoint_after_preview_protects_entire_volume_and_sibling() {
        let db = Db::open_in_memory().unwrap();
        let (project, volume, chapter) = seed(&db, "volume checkpoint");
        let sibling = novel_chapter_save_impl(&db, None, project.clone(), Some(volume.clone()),
            "Sibling".into(), None).unwrap().id;
        let previous = preview(&db, &project, novel::DeleteKind::Volume, &volume).unwrap();
        let draft = checkpoint(&db, &project, &chapter);
        assert!(matches!(confirm(&db, &project, novel::DeleteKind::Volume, &previous),
            Err(AppError::Conflict(_))));
        assert!(matches!(novel_volume_delete_impl(&db, &volume), Err(AppError::Conflict(_))));
        assert!(matches!(preview(&db, &project, novel::DeleteKind::Volume, &volume),
            Err(AppError::Conflict(_))));
        assert_preserved(&db, &draft);
        assert!(novel_chapter_get_impl(&db, &sibling).is_ok());
        clear(&db, &draft);
        let current = preview(&db, &project, novel::DeleteKind::Volume, &volume).unwrap();
        confirm(&db, &project, novel::DeleteKind::Volume, &current).unwrap();
        assert!(novel_chapter_get_impl(&db, &chapter).is_err());
        assert!(novel_chapter_get_impl(&db, &sibling).is_err());
    }
}
