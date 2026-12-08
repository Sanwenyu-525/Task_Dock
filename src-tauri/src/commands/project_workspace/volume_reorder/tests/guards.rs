use super::*;

#[test]
fn changed_directory_and_volume_versions_reject_old_previews_without_partial_writes() {
    for change in [
        "volume",
        "chapter_placement",
        "volume_version",
        "new_volume",
        "new_chapter",
    ] {
        let (db, project, v) = fixture();
        let chapter_id = chapter(&db, &project, Some(&v[0]), "原章");
        let request = input(&v[0], &v[2], NovelVolumeReorderPlacement::After);
        let preview = novel_volume_reorder_preview_impl(&db, &project, request.clone()).unwrap();
        match change {
            "volume" => {
                novel_volume_save_impl(
                    &db,
                    Some(v[1].clone()),
                    project.clone(),
                    "改卷名".into(),
                    None,
                )
                .unwrap();
            }
            "chapter_placement" => {
                novel_chapter_save_impl(
                    &db,
                    Some(chapter_id),
                    project.clone(),
                    Some(v[1].clone()),
                    "原章".into(),
                    None,
                )
                .unwrap();
            }
            "new_volume" => {
                novel_volume_save_impl(&db, None, project.clone(), "新卷".into(), None).unwrap();
            }
            "new_chapter" => {
                chapter(&db, &project, Some(&v[0]), "新章");
            }
            _ => {
                db.with_transaction(|conn| {
                    let row = read_volume_in_project(conn, &project, &v[1])?;
                    revision::note_ui_write(
                        conn,
                        "novel.volume",
                        &row.id,
                        &row.updated_at,
                        &row.updated_at,
                    )?;
                    Ok(())
                })
                .unwrap();
            }
        }
        let before_apply = state(&db);
        assert!(
            matches!(
                novel_volume_reorder_apply_impl(&db, &project, request, &preview.preview_hash),
                Err(AppError::Conflict(_))
            ),
            "{change}"
        );
        assert_eq!(state(&db), before_apply, "{change}");
    }
}

#[test]
fn concurrent_body_save_can_coexist_with_confirmed_volume_order() {
    let (db, project, v) = fixture();
    let id = chapter(&db, &project, Some(&v[0]), "并行续写章");
    let request = input(&v[0], &v[2], NovelVolumeReorderPlacement::After);
    let preview = novel_volume_reorder_preview_impl(&db, &project, request.clone()).unwrap();
    novel_chapter_save_content_impl(&db, &id, "另外一端保存的新稿".into()).unwrap();
    let with_new_body = novel_chapter_get_impl(&db, &id).unwrap();

    let result =
        novel_volume_reorder_apply_impl(&db, &project, request, &preview.preview_hash).unwrap();
    assert_eq!(result.volumes[2].id, v[0]);
    let reordered = novel_chapter_get_impl(&db, &id).unwrap();
    assert_eq!(json!(reordered), json!(with_new_body));
}

#[test]
fn successful_reorder_invalidates_earlier_previews_and_rejects_payload_substitution() {
    let (db, project, v) = fixture();
    let request = input(&v[0], &v[2], NovelVolumeReorderPlacement::After);
    let preview = novel_volume_reorder_preview_impl(&db, &project, request.clone()).unwrap();
    let substituted = input(&v[0], &v[3], NovelVolumeReorderPlacement::After);
    assert!(matches!(
        novel_volume_reorder_apply_impl(&db, &project, substituted, &preview.preview_hash),
        Err(AppError::Conflict(_))
    ));
    novel_volume_reorder_apply_impl(&db, &project, request.clone(), &preview.preview_hash).unwrap();
    let before_replay = state(&db);
    assert!(matches!(
        novel_volume_reorder_apply_impl(&db, &project, request, &preview.preview_hash),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(state(&db), before_replay);
}

#[test]
fn archived_wrong_kind_missing_and_cross_project_targets_cannot_reorder() {
    let (db, project, v) = fixture();
    let other =
        workspace_project_save_impl(&db, None, "别的书".into(), "novel".into(), None, None, None)
            .unwrap()
            .id;
    let foreign = novel_volume_save_impl(&db, None, other, "外卷".into(), None)
        .unwrap()
        .id;
    for request in [
        input(&v[0], &foreign, NovelVolumeReorderPlacement::Before),
        input(&foreign, &v[0], NovelVolumeReorderPlacement::After),
        input(&v[0], "missing", NovelVolumeReorderPlacement::After),
        input("missing", &v[0], NovelVolumeReorderPlacement::Before),
    ] {
        assert!(matches!(
            novel_volume_reorder_preview_impl(&db, &project, request.clone()),
            Err(AppError::NotFound(_))
        ));
        assert!(novel_volume_reorder_apply_impl(&db, &project, request, "invalid").is_err());
    }
    let request = input(&v[0], &v[1], NovelVolumeReorderPlacement::After);
    let preview = novel_volume_reorder_preview_impl(&db, &project, request.clone()).unwrap();
    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    let before = state(&db);
    assert!(novel_volume_reorder_preview_impl(&db, &project, request.clone()).is_err());
    assert!(
        novel_volume_reorder_apply_impl(&db, &project, request.clone(), &preview.preview_hash)
            .is_err()
    );
    assert_eq!(state(&db), before);
    let general = workspace_project_save_impl(
        &db,
        None,
        "普通项目".into(),
        "general".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    assert!(novel_volume_reorder_preview_impl(&db, &general, request).is_err());
}

#[test]
fn malformed_input_is_rejected_and_ids_use_consistent_trimming() {
    let (db, project, v) = fixture();
    for request in [
        input(&v[0], &v[0], NovelVolumeReorderPlacement::After),
        input(" ", &v[0], NovelVolumeReorderPlacement::Before),
        input(&v[0], "bad\nid", NovelVolumeReorderPlacement::Before),
        input(&"a".repeat(201), &v[0], NovelVolumeReorderPlacement::Before),
    ] {
        assert!(novel_volume_reorder_preview_impl(&db, &project, request).is_err());
    }
    for payload in [
        json!({"volumeId":v[0],"placement":"before"}),
        json!({"volumeId":v[0],"anchorVolumeId":v[1],"placement":"start"}),
        json!({"volumeId":v[0],"anchorVolumeId":v[1],"placement":"before","confirm":true}),
    ] {
        assert!(serde_json::from_value::<NovelVolumeReorderInput>(payload).is_err());
    }
    let request = input(&v[0], &v[2], NovelVolumeReorderPlacement::After);
    let preview = novel_volume_reorder_preview_impl(&db, &project, request).unwrap();
    let padded = input(
        &format!(" {} ", v[0]),
        &format!(" {} ", v[2]),
        NovelVolumeReorderPlacement::After,
    );
    novel_volume_reorder_apply_impl(&db, &format!(" {project} "), padded, &preview.preview_hash)
        .unwrap();
}

#[test]
fn later_directory_or_version_failure_rolls_back_every_prior_update() {
    for failure in ["directory", "version"] {
        let (db, project, v) = fixture();
        chapter(&db, &project, Some(&v[0]), "回滚正文");
        let request = input(&v[2], &v[0], NovelVolumeReorderPlacement::Before);
        let preview = novel_volume_reorder_preview_impl(&db, &project, request.clone()).unwrap();
        let before = state(&db);
        db.with_transaction(|conn| {
            let sql = if failure == "directory" {
                "CREATE TEMP TRIGGER reject_reorder BEFORE UPDATE OF sort_order ON novel_volumes
                 WHEN OLD.sort_order=0 BEGIN SELECT RAISE(ABORT,'directory rejected'); END;"
            } else {
                "CREATE TEMP TRIGGER reject_reorder BEFORE INSERT ON agent_resource_revisions
                 WHEN NEW.resource_kind='novel.volume' AND EXISTS(
                   SELECT 1 FROM novel_volumes WHERE id=NEW.resource_id AND sort_order=1)
                 BEGIN SELECT RAISE(ABORT,'version rejected'); END;"
            };
            conn.execute_batch(sql)?;
            Ok(())
        })
        .unwrap();
        assert!(
            novel_volume_reorder_apply_impl(&db, &project, request, &preview.preview_hash).is_err(),
            "{failure}"
        );
        assert_eq!(state(&db), before, "{failure}");
    }
}
