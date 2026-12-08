use super::*;

#[test]
fn old_previews_track_link_text_new_owners_and_affected_aggregate_versions() {
    for target in [ReferenceTarget::Outline, ReferenceTarget::Plotline] {
        let f = Fixture::new();
        f.link(
            true,
            "s1",
            target,
            f.target_id(target),
            "s-link",
            &f.project,
        );
        f.link(
            false,
            "e1",
            target,
            f.target_id(target),
            "e-link",
            &f.project,
        );
        let old = f.preview(target);
        f.db.with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_scene_links SET note='同时间戳新备注' WHERE id='s-link'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(matches!(
            f.delete(target, old["previewHash"].as_str()),
            Err(AppError::Conflict(_))
        ));
        let old = f.preview(target);
        f.link(
            false,
            "e2",
            target,
            f.target_id(target),
            "new-event-owner",
            &f.project,
        );
        assert!(matches!(
            f.delete(target, old["previewHash"].as_str()),
            Err(AppError::Conflict(_))
        ));
        for scene in [true, false] {
            let old = f.preview(target);
            f.db.with_transaction(|conn| {
                let actor = Principal::local(crate::agent_access::Source::Ui);
                if scene {
                    timeline::touch_scene(conn, &f.project, &actor)?;
                } else {
                    timeline::touch_timeline(conn, &f.project, &actor)?;
                }
                Ok(())
            })
            .unwrap();
            assert!(matches!(
                f.delete(target, old["previewHash"].as_str()),
                Err(AppError::Conflict(_))
            ));
        }
        assert_eq!(f.count("novel_scene_links", &f.project), 1);
        assert_eq!(f.count("novel_timeline_event_links", &f.project), 2);
    }
}

#[test]
fn main_delete_failure_rolls_back_detached_links_and_all_aggregate_revisions() {
    for target in [ReferenceTarget::Outline, ReferenceTarget::Plotline] {
        let f = Fixture::new();
        f.link(
            true,
            "s1",
            target,
            f.target_id(target),
            "s-link",
            &f.project,
        );
        f.link(
            false,
            "e1",
            target,
            f.target_id(target),
            "e-link",
            &f.project,
        );
        let before = f.revisions();
        let preview = f.preview(target);
        let table = match target {
            ReferenceTarget::Outline => "novel_outline_nodes",
            ReferenceTarget::Plotline => "novel_plotlines",
        };
        f.db.with_transaction(|conn| {conn.execute_batch(&format!("CREATE TRIGGER reject_planning_delete BEFORE DELETE ON {table} BEGIN SELECT RAISE(ABORT,'test reject delete'); END;"))?;Ok(())}).unwrap();
        assert!(f.delete(target, preview["previewHash"].as_str()).is_err());
        assert_eq!(f.revisions(), before);
        assert_eq!(f.preview(target), preview);
    }
}

#[test]
fn archived_and_wrong_project_deletes_leave_current_references_untouched() {
    for target in [ReferenceTarget::Outline, ReferenceTarget::Plotline] {
        let f = Fixture::new();
        f.link(
            true,
            "s1",
            target,
            f.target_id(target),
            "s-link",
            &f.project,
        );
        let before = f.revisions();
        let actor = Principal::local(crate::agent_access::Source::Ui);
        let wrong = f.db.with_transaction(|conn| match target {
            ReferenceTarget::Outline => planning::outline_delete_checked_in_conn(
                conn, &f.other, &f.node, true, None, None, &actor,
            ),
            ReferenceTarget::Plotline => {
                planning::plotline_delete_in_conn(conn, &f.other, &f.plotline, None, None, &actor)
            }
        });
        assert!(wrong.is_err());
        workspace::workspace_project_set_status_impl(&f.db, &f.project, "archived".into()).unwrap();
        let preview = f.preview(target);
        assert!(f.delete(target, preview["previewHash"].as_str()).is_err());
        assert_eq!(f.revisions(), before);
        assert_eq!(f.count("novel_scene_links", &f.project), 1);
    }
}
