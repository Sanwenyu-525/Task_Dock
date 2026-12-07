//! 对象调研权限、原子回滚、直接删除及章卷级联删除的历史保留。
use super::*;

fn preview(f: &Fixture, kind: &str, id: &str) -> Value {
    match kind {
        "worldview" => novel::preview_entity_deletion(
            &f.db,
            &f.principal,
            &f.project,
            crate::commands::novel_workspace::NovelEntityKind::Worldview,
            id,
        )
        .unwrap(),
        "timeline_event" => novel::preview_timeline_deletion(
            &f.db,
            &f.principal,
            &f.project,
            novel::TimelineResourceKind::Event,
            id,
        )
        .unwrap(),
        "scene" => novel::preview_scene_deletion(&f.db, &f.principal, &f.project, id).unwrap(),
        _ => unreachable!(),
    }
}

fn delete(f: &Fixture, kind: &str, value: &Value, request: &str) -> AppResult<Value> {
    let input = json!({"id":value["target"]["id"],"expectedRevision":value["target"]["revision"],"previewHash":value["previewHash"],"confirm":true});
    let guard = crate::agent_access::store::NoGuard;
    match kind {
        "worldview" => novel::delete_entity(
            &f.db,
            &f.principal,
            &f.project,
            crate::commands::novel_workspace::NovelEntityKind::Worldview,
            serde_json::from_value(input).unwrap(),
            request,
            &guard,
        ),
        "timeline_event" => novel::delete_timeline_resource(
            &f.db,
            &f.principal,
            &f.project,
            novel::TimelineResourceKind::Event,
            serde_json::from_value(input).unwrap(),
            request,
            &guard,
        ),
        "scene" => novel::delete_scene(
            &f.db,
            &f.principal,
            &f.project,
            serde_json::from_value(input).unwrap(),
            request,
            &guard,
        ),
        _ => unreachable!(),
    }
}

#[test]
fn private_note_permissions_filter_before_pagination_and_revalidate_frozen_replay() {
    let f = fixture();
    let (kind, id) = &f.targets[0];
    let input = payload(kind, id, &f.note, &f.link);
    assert!(save(&f, &f.principal, input.clone(), "denied").is_err());
    grant_note(&f);
    let first = save(&f, &f.principal, input.clone(), "allowed").unwrap();
    let hidden = notes::create(
        &f.db,
        CreateNoteInput {
            title: Some("不可读来源".into()),
            content: Some("真实调研原文".into()),
            category_id: None,
        },
    )
    .unwrap();
    let hidden_link = workspace_resources::save_impl(&f.db, &f.project, "note", &hidden.id, "", "")
        .unwrap()
        .id;
    save(
        &f,
        &Principal::local(Source::Cli),
        payload(kind, id, &hidden, &hidden_link),
        "hidden",
    )
    .unwrap();
    save(&f, &f.principal, input.clone(), "second").unwrap();
    let (rows, page) = novel::list_object_research(
        &f.db,
        &f.principal,
        &f.project,
        Some(kind),
        Some(id),
        Some(1),
        Some(1),
    )
    .unwrap();
    assert_eq!(page.total, 2);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].note_id, f.note.id);
    f.db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM mcp_agent_capabilities WHERE agent_row_id=?1 AND capability='notes.read'",
            [f.principal.agent_row_id.as_deref().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    let (rows, page) =
        novel::list_object_research(&f.db, &f.principal, &f.project, None, None, None, None)
            .unwrap();
    assert!(rows.is_empty());
    assert_eq!(page.total, 0);
    assert!(novel::get_object_research_note(
        &f.db,
        &f.principal,
        &f.project,
        first["id"].as_str().unwrap()
    )
    .is_err());
    assert!(save(&f, &f.principal, input.clone(), "allowed").is_err());
    f.db.with_transaction(|conn| {
        crate::mcp::permissions::record_note_owner(
            conn,
            &f.note.id,
            f.principal.agent_row_id.as_deref().unwrap(),
        )
    })
    .unwrap();
    f.db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM workspace_resource_links WHERE id=?1",
            [&f.link],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(save(&f, &f.principal, input, "allowed").unwrap(), first);
    let local = Principal::local(Source::Cli);
    for p in [&f.principal, &local] {
        let (history, _) =
            novel::list_object_research(&f.db, p, &f.project, Some(kind), Some(id), None, None)
                .unwrap();
        let record = history
            .iter()
            .find(|row| row.id == first["id"].as_str().unwrap())
            .unwrap();
        assert!(!record.source_available);
        assert!(novel::get_object_research_note(&f.db, p, &f.project, &record.id).is_err());
    }
}

#[test]
fn object_research_response_failure_rolls_back_record_and_version_only() {
    struct FailResponse;
    impl WriteGuard for FailResponse {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
            Err(AppError::Validation("模拟对象调研冻结失败".into()))
        }
    }
    let f = fixture();
    grant_note(&f);
    let (kind, id) = &f.targets[0];
    let before = target_value(&f, kind, id);
    let input = payload(kind, id, &f.note, &f.link);
    assert!(novel::save_object_research(
        &f.db,
        &f.principal,
        &f.project,
        serde_json::from_value(input.clone()).unwrap(),
        "response-fail",
        &FailResponse
    )
    .is_err());
    assert_eq!(
        novel::list_object_research(&f.db, &f.principal, &f.project, None, None, None, None)
            .unwrap()
            .1
            .total,
        0
    );
    f.db.with_read(|conn|{let count:u32=conn.query_row("SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.object_research'",[],|row|row.get(0))?;assert_eq!(count,0);Ok(())}).unwrap();
    assert_eq!(target_value(&f, kind, id), before);
    save(&f, &f.principal, input, "response-fail").unwrap();
}

#[test]
fn all_three_direct_delete_previews_expire_after_research_and_preserve_history() {
    let f = fixture();
    grant_note(&f);
    for (kind, id) in &f.targets {
        let before = preview(&f, kind, id);
        let input = payload(kind, id, &f.note, &f.link);
        let request = format!("record-{kind}");
        let first = save(&f, &f.principal, input.clone(), &request).unwrap();
        let after = preview(&f, kind, id);
        assert_eq!(before["target"]["revision"], after["target"]["revision"]);
        assert_ne!(before["previewHash"], after["previewHash"]);
        assert!(!after.to_string().contains("真实调研原文"));
        assert!(!after.to_string().contains("作者对对象的调研结论"));
        assert!(matches!(
            delete(&f, kind, &before, &format!("stale-{kind}")),
            Err(AppError::Conflict(_))
        ));
        delete(&f, kind, &after, &format!("fresh-{kind}")).unwrap();
        let (history, page) = novel::list_object_research(
            &f.db,
            &f.principal,
            &f.project,
            Some(kind),
            Some(id),
            None,
            None,
        )
        .unwrap();
        assert_eq!(page.total, 1);
        assert!(!history[0].target_available);
        assert!(history[0].source_available);
        let note = novel::get_object_research_note(&f.db, &f.principal, &f.project, &history[0].id)
            .unwrap();
        assert_eq!(note["content"], f.note.content);
        assert_eq!(save(&f, &f.principal, input, &request).unwrap(), first);
    }
}

#[test]
fn chapter_and_volume_cascade_bind_scene_research_and_keep_v145_chapter_capture() {
    for volume_case in [false, true] {
        let f = fixture();
        grant_note(&f);
        let guard = crate::agent_access::store::NoGuard;
        let (kind, target) = if volume_case {
            let volume = novel::save_volume(
                &f.db,
                &f.principal,
                &f.project,
                serde_json::from_value(json!({"title":"第一卷"})).unwrap(),
                "volume",
                &guard,
            )
            .unwrap();
            let id = volume["id"].as_str().unwrap().to_string();
            projects::novel_chapter_save_impl(
                &f.db,
                Some(f.chapter.clone()),
                f.project.clone(),
                Some(id.clone()),
                "第一章".into(),
                None,
            )
            .unwrap();
            (novel::DeleteKind::Volume, id)
        } else {
            (novel::DeleteKind::Chapter, f.chapter.clone())
        };
        let before =
            novel::preview_deletion(&f.db, &f.principal, &f.project, kind, &target).unwrap();
        let scene = &f.targets[2].1;
        save(
            &f,
            &f.principal,
            payload("scene", scene, &f.note, &f.link),
            "scene-research",
        )
        .unwrap();
        let middle =
            novel::preview_deletion(&f.db, &f.principal, &f.project, kind, &target).unwrap();
        assert_eq!(
            middle["impact"]["weakInvalid"]["objectResearchPreserved"],
            1
        );
        assert_ne!(before["previewHash"], middle["previewHash"]);
        assert_eq!(before["target"]["revision"], middle["target"]["revision"]);
        let content =
            novel::read_chapter_content(&f.db, &f.principal, &f.project, &f.chapter).unwrap();
        novel::save_chapter_research(&f.db,&f.principal,&f.project,serde_json::from_value(json!({"chapterId":f.chapter,"expectedContentSha256":content.content_sha256,"source":{"linkId":f.link,"noteId":f.note.id,"noteRevision":f.note.revision,"sourceExcerpts":["真实调研原文"],"appliedText":"章自身调研"},"anchor":null})).unwrap(),"chapter-research",&guard).unwrap();
        let after =
            novel::preview_deletion(&f.db, &f.principal, &f.project, kind, &target).unwrap();
        assert_ne!(middle["previewHash"], after["previewHash"]);
        assert_eq!(middle["target"]["revision"], after["target"]["revision"]);
        assert!(after.get("sceneResearch").is_none());
        assert!(after.get("chapterResearch").is_none());
        let delete_payload = |view: &Value| {
            serde_json::from_value(json!({"id":target,"expectedRevision":view["target"]["revision"],"previewHash":view["previewHash"],"confirm":true})).unwrap()
        };
        for old in [&before, &middle] {
            assert!(matches!(
                novel::delete_resource(
                    &f.db,
                    &f.principal,
                    &f.project,
                    kind,
                    delete_payload(old),
                    "stale-cascade",
                    &guard
                ),
                Err(AppError::Conflict(_))
            ));
        }
        novel::delete_resource(
            &f.db,
            &f.principal,
            &f.project,
            kind,
            delete_payload(&after),
            "fresh-cascade",
            &guard,
        )
        .unwrap();
        let (history, page) = novel::list_object_research(
            &f.db,
            &f.principal,
            &f.project,
            Some("scene"),
            Some(scene),
            None,
            None,
        )
        .unwrap();
        assert_eq!(page.total, 1);
        assert!(!history[0].target_available);
        let (chapter_history, page) = novel::list_chapter_research(
            &f.db,
            &f.principal,
            &f.project,
            Some(&f.chapter),
            None,
            None,
        )
        .unwrap();
        assert_eq!(page.total, 1);
        assert!(!chapter_history[0].chapter_available);
    }
}
