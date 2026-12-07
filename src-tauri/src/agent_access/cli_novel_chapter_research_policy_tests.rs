//! 正文调研的权限过滤、失败回滚和章卷删除历史回归。
use super::*;

#[test]
fn note_permission_filters_history_before_pages_and_controls_cached_replay() {
    let (db, p, project, chapter, note, link) = fixture();
    let before = body(&db, &p, &project, &chapter);
    let input = payload(
        &chapter,
        before["contentSha256"].as_str().unwrap(),
        &note,
        &link,
        Value::Null,
    );
    assert!(save(&db, &p, &project, input.clone(), "denied").is_err());
    grant_note(&db, &p, &note.id);
    let first = save(&db, &p, &project, input.clone(), "allowed").unwrap();
    let local = Principal::local(Source::Cli);
    let hidden_note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("不可读来源".into()),
            content: Some("真实调研原文".into()),
            category_id: None,
        },
    )
    .unwrap();
    let hidden_link =
        workspace_resources::save_impl(&db, &project, "note", &hidden_note.id, "", "")
            .unwrap()
            .id;
    save(
        &db,
        &local,
        &project,
        payload(
            &chapter,
            before["contentSha256"].as_str().unwrap(),
            &hidden_note,
            &hidden_link,
            Value::Null,
        ),
        "hidden",
    )
    .unwrap();
    save(&db, &p, &project, input.clone(), "second").unwrap();
    let (rows, page) =
        novel::list_chapter_research(&db, &p, &project, Some(&chapter), Some(1), Some(1)).unwrap();
    assert_eq!(page.total, 2);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].note_id, note.id);
    db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM mcp_agent_capabilities WHERE agent_row_id=?1 AND capability='notes.read'",
            [p.agent_row_id.as_deref().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    let (rows, page) = novel::list_chapter_research(&db, &p, &project, None, None, None).unwrap();
    assert!(rows.is_empty());
    assert_eq!(page.total, 0);
    assert!(
        novel::get_chapter_research_note(&db, &p, &project, first["id"].as_str().unwrap()).is_err()
    );
    assert!(save(&db, &p, &project, input.clone(), "allowed").is_err());
    grant_note(&db, &p, &note.id);
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1", [&link])?;
        Ok(())
    })
    .unwrap();
    projects::novel_chapter_save_content_impl(&db, &chapter, "正文后续变化".into()).unwrap();
    assert_eq!(save(&db, &p, &project, input, "allowed").unwrap(), first);
    for actor in [&local, &p] {
        let (history, _) =
            novel::list_chapter_research(&db, actor, &project, Some(&chapter), None, None).unwrap();
        let record = history
            .iter()
            .find(|row| row.id == first["id"].as_str().unwrap())
            .unwrap();
        assert!(!record.source_available);
        assert!(!record.location_current);
        assert!(novel::get_chapter_research_note(&db, actor, &project, &record.id).is_err());
    }
}

#[test]
fn response_failure_rolls_back_research_and_resource_version_without_touching_body() {
    struct FailResponse;
    impl WriteGuard for FailResponse {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
            Err(AppError::Validation("模拟正文调研响应失败".into()))
        }
    }
    let (db, p, project, chapter, note, link) = fixture();
    grant_note(&db, &p, &note.id);
    let before = body(&db, &p, &project, &chapter);
    let input = payload(
        &chapter,
        before["contentSha256"].as_str().unwrap(),
        &note,
        &link,
        Value::Null,
    );
    assert!(novel::save_chapter_research(
        &db,
        &p,
        &project,
        serde_json::from_value(input.clone()).unwrap(),
        "response-fail",
        &FailResponse
    )
    .is_err());
    assert_eq!(
        novel::list_chapter_research(&db, &p, &project, None, None, None)
            .unwrap()
            .1
            .total,
        0
    );
    db.with_read(|conn|{let count:u32=conn.query_row("SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.chapter_research'",[],|row|row.get(0))?;assert_eq!(count,0);Ok(())}).unwrap();
    assert_eq!(body(&db, &p, &project, &chapter), before);
    save(&db, &p, &project, input, "response-fail").unwrap();
}

#[test]
fn chapter_and_volume_delete_previews_expire_after_research_and_keep_weak_history() {
    for volume_case in [false, true] {
        let (db, p, project, chapter, note, link) = fixture();
        grant_note(&db, &p, &note.id);
        let (kind, target) = if volume_case {
            let volume = novel::save_volume(
                &db,
                &p,
                &project,
                serde_json::from_value(json!({"title":"第一卷"})).unwrap(),
                "volume",
                &crate::agent_access::store::NoGuard,
            )
            .unwrap();
            let id = volume["id"].as_str().unwrap().to_string();
            projects::novel_chapter_save_impl(
                &db,
                Some(chapter.clone()),
                project.clone(),
                Some(id.clone()),
                "正文第一章".into(),
                None,
            )
            .unwrap();
            (novel::DeleteKind::Volume, id)
        } else {
            (novel::DeleteKind::Chapter, chapter.clone())
        };
        let before = novel::preview_deletion(&db, &p, &project, kind, &target).unwrap();
        let content = body(&db, &p, &project, &chapter);
        save(
            &db,
            &p,
            &project,
            payload(
                &chapter,
                content["contentSha256"].as_str().unwrap(),
                &note,
                &link,
                Value::Null,
            ),
            "research",
        )
        .unwrap();
        let after = novel::preview_deletion(&db, &p, &project, kind, &target).unwrap();
        assert_eq!(before["target"]["revision"], after["target"]["revision"]);
        assert_ne!(before["previewHash"], after["previewHash"]);
        assert!(
            after.get("chapterResearch").is_none(),
            "预览不返回私有来源正文"
        );
        assert!(matches!(novel::delete_resource(&db,&p,&project,kind,serde_json::from_value(json!({"id":target,"expectedRevision":before["target"]["revision"],"previewHash":before["previewHash"],"confirm":true})).unwrap(),"stale-delete",&crate::agent_access::store::NoGuard),Err(AppError::Conflict(_))));
        novel::delete_resource(&db,&p,&project,kind,serde_json::from_value(json!({"id":target,"expectedRevision":after["target"]["revision"],"previewHash":after["previewHash"],"confirm":true})).unwrap(),"fresh-delete",&crate::agent_access::store::NoGuard).unwrap();
        let (history, page) =
            novel::list_chapter_research(&db, &p, &project, Some(&chapter), None, None).unwrap();
        assert_eq!(page.total, 1);
        assert!(!history[0].chapter_available);
        assert!(!history[0].location_current);
    }
}
