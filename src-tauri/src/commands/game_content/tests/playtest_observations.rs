use super::*;

#[test]
fn playtest_observations_append_and_transition_with_guardrails() {
    let db = memdb();
    let project = make_project(&db, "试玩观察项目", "game");
    let object =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制")).unwrap();
    let item = make_item(&db, &project.id, "程序：闪避判定");
    let dir = temp_dir("playtest-evidence");
    let path = dir.join("clip.png");
    std::fs::write(&path, b"png").unwrap();
    let asset = make_asset(&db, &project.id, &path);
    let session = game_content_playtest_session_create_impl(
        &db,
        GamePlaytestSessionCreateInput {
            project_id: project.id.clone(),
            object_links: vec![GamePlaytestObjectLinkInput {
                object_id: object.id.clone(),
                design_version_id: None,
            }],
            build_id: None,
            external_version: Some("itch-0.4".into()),
            played_at: Some("2026-11-27T20:30".into()),
            ..Default::default()
        },
    )
    .unwrap();

    let created = game_content_playtest_observation_create_impl(
        &db,
        GamePlaytestObservationCreateInput {
            project_id: project.id.clone(),
            session_id: session.id.clone(),
            object_id: object.id.clone(),
            description: Some("闪避后摇太长，连续按键会误触".into()),
            expected: Some("后摇不超过 0.15 秒".into()),
            actual: Some("约 0.3 秒".into()),
            category: "feel".into(),
            impact_scope: Some("全部战斗".into()),
            evidence_asset_id: Some(asset.id.clone()),
            evidence_timecode: Some("00:42".into()),
            confidence: Some("high".into()),
        },
    )
    .unwrap();
    assert_eq!(created.status, "open");
    assert_eq!(created.revision, 1);
    assert_eq!(created.evidence_asset_status.as_deref(), Some("available"));
    assert_eq!(created.evidence_asset_name.as_deref(), Some("关联截图"));

    let triaged = game_content_playtest_observation_status_impl(
        &db,
        GamePlaytestObservationStatusInput {
            project_id: project.id.clone(),
            observation_id: created.id.clone(),
            expected_revision: Some(1),
            status: "triaged".into(),
            note: Some("确认是后摇配置问题".into()),
            item_id: None,
        },
    )
    .unwrap();
    assert_eq!(triaged.status, "triaged");
    assert_eq!(triaged.revision, 2);

    let stale = game_content_playtest_observation_status_impl(
        &db,
        GamePlaytestObservationStatusInput {
            project_id: project.id.clone(),
            observation_id: created.id.clone(),
            expected_revision: Some(1),
            status: "dismissed".into(),
            note: Some("stale".into()),
            item_id: None,
        },
    );
    assert!(matches!(stale, Err(AppError::Conflict(_))));

    let linked = game_content_playtest_observation_status_impl(
        &db,
        GamePlaytestObservationStatusInput {
            project_id: project.id.clone(),
            observation_id: created.id.clone(),
            expected_revision: Some(2),
            status: "action_linked".into(),
            note: Some("交给程序调整参数".into()),
            item_id: Some(item.id.clone()),
        },
    )
    .unwrap();
    assert_eq!(linked.status, "action_linked");
    assert_eq!(linked.item_id.as_deref(), Some(item.id.as_str()));
    assert_eq!(linked.item_title.as_deref(), Some("程序：闪避判定"));
    assert_eq!(linked.revision, 3);

    let missing_note = game_content_playtest_observation_status_impl(
        &db,
        GamePlaytestObservationStatusInput {
            project_id: project.id.clone(),
            observation_id: created.id.clone(),
            expected_revision: Some(3),
            status: "resolved".into(),
            note: Some("   ".into()),
            item_id: None,
        },
    );
    assert!(matches!(missing_note, Err(AppError::Validation(_))));

    let resolved = game_content_playtest_observation_status_impl(
        &db,
        GamePlaytestObservationStatusInput {
            project_id: project.id.clone(),
            observation_id: created.id.clone(),
            expected_revision: Some(3),
            status: "resolved".into(),
            note: Some("后摇已降到 0.15 秒，复测通过".into()),
            item_id: None,
        },
    )
    .unwrap();
    assert_eq!(resolved.status, "resolved");
    assert_eq!(resolved.revision, 4);
    assert_eq!(resolved.item_id.as_deref(), Some(item.id.as_str()));

    let backward = game_content_playtest_observation_status_impl(
        &db,
        GamePlaytestObservationStatusInput {
            project_id: project.id.clone(),
            observation_id: created.id.clone(),
            expected_revision: Some(4),
            status: "triaged".into(),
            note: None,
            item_id: None,
        },
    );
    assert!(matches!(backward, Err(AppError::Validation(_))));

    let second = game_content_playtest_observation_create_impl(
        &db,
        GamePlaytestObservationCreateInput {
            project_id: project.id.clone(),
            session_id: session.id.clone(),
            object_id: object.id.clone(),
            description: Some("复测仍有轻微粘键".into()),
            category: "defect".into(),
            confidence: Some("medium".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let dismiss_no_note = game_content_playtest_observation_status_impl(
        &db,
        GamePlaytestObservationStatusInput {
            project_id: project.id.clone(),
            observation_id: second.id.clone(),
            expected_revision: Some(1),
            status: "dismissed".into(),
            note: None,
            item_id: None,
        },
    );
    assert!(matches!(dismiss_no_note, Err(AppError::Validation(_))));
    let dismissed = game_content_playtest_observation_status_impl(
        &db,
        GamePlaytestObservationStatusInput {
            project_id: project.id.clone(),
            observation_id: second.id.clone(),
            expected_revision: Some(1),
            status: "dismissed".into(),
            note: Some("确认是输入设备延迟，不是本机制问题".into()),
            item_id: None,
        },
    )
    .unwrap();
    assert_eq!(dismissed.status, "dismissed");

    let listed =
        game_content_playtest_session_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(listed.total, 1);
    assert_eq!(listed.sessions[0].observations.len(), 2);
    assert_eq!(listed.sessions[0].observations[0].status, "resolved");
    assert_eq!(listed.sessions[0].observations[0].revision, 4);
    assert_eq!(listed.sessions[0].observations[1].status, "dismissed");

    // 观察必须属于会话已关联对象；跨项目事项不能作为动作。
    let other_project = make_project(&db, "另一项目", "game");
    let other_object =
        game_content_save_impl(&db, save_input(&other_project.id, "mechanic", "别的机制")).unwrap();
    let wrong_object = game_content_playtest_observation_create_impl(
        &db,
        GamePlaytestObservationCreateInput {
            project_id: project.id.clone(),
            session_id: session.id.clone(),
            object_id: other_object.id.clone(),
            description: Some("不属于该会话对象".into()),
            category: "defect".into(),
            ..Default::default()
        },
    );
    assert!(matches!(wrong_object, Err(AppError::NotFound(_))));
    let missing_evidence = game_content_playtest_observation_create_impl(
        &db,
        GamePlaytestObservationCreateInput {
            project_id: project.id.clone(),
            session_id: session.id.clone(),
            object_id: object.id.clone(),
            description: Some("证据资源不存在".into()),
            category: "defect".into(),
            evidence_asset_id: Some("missing-asset".into()),
            ..Default::default()
        },
    );
    assert!(matches!(missing_evidence, Err(AppError::NotFound(_))));

    // 对象归档后不能继续推进观察状态。
    game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
    let archived_status = game_content_playtest_observation_status_impl(
        &db,
        GamePlaytestObservationStatusInput {
            project_id: project.id.clone(),
            observation_id: created.id.clone(),
            expected_revision: Some(4),
            status: "dismissed".into(),
            note: Some("归档后不应再可写".into()),
            item_id: None,
        },
    );
    assert!(matches!(archived_status, Err(AppError::Validation(_))));

    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn playtest_rejects_observations_that_would_be_hidden_by_the_read_limit() {
    use super::super::policy::MAX_PLAYTEST_OBSERVATIONS;

    let db = memdb();
    let project = make_project(&db, "试玩观察容量", "game");
    let first = game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避")).unwrap();
    let second = game_content_save_impl(&db, save_input(&project.id, "mechanic", "格挡")).unwrap();
    let session = game_content_playtest_session_create_impl(
        &db,
        GamePlaytestSessionCreateInput {
            project_id: project.id.clone(),
            object_links: [&first, &second]
                .iter()
                .map(|object| GamePlaytestObjectLinkInput {
                    object_id: object.id.clone(),
                    design_version_id: None,
                })
                .collect(),
            external_version: Some("demo".into()),
            played_at: Some("2026-11-27T20:30".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let append = |object_id: &str| {
        game_content_playtest_observation_create_impl(
            &db,
            GamePlaytestObservationCreateInput {
                project_id: project.id.clone(),
                session_id: session.id.clone(),
                object_id: object_id.to_string(),
                description: Some("记录操作反馈".into()),
                category: "feel".into(),
                ..Default::default()
            },
        )
    };

    let created_ids: Vec<_> = (0..MAX_PLAYTEST_OBSERVATIONS)
        .map(|_| append(&first.id).unwrap().id)
        .collect();
    assert!(matches!(append(&first.id), Err(AppError::Validation(_))));
    let other = append(&second.id).unwrap();

    let first_list =
        game_content_playtest_session_list_impl(&db, &project.id, &first.id, None, None).unwrap();
    let first_observations = &first_list.sessions[0].observations;
    assert_eq!(first_observations.len(), created_ids.len());
    assert!(created_ids
        .iter()
        .all(|id| first_observations.iter().any(|observation| &observation.id == id)));
    let second_list =
        game_content_playtest_session_list_impl(&db, &project.id, &second.id, None, None).unwrap();
    assert_eq!(second_list.sessions[0].observations.len(), 1);
    assert_eq!(second_list.sessions[0].observations[0].id, other.id);

    let count: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM game_playtest_observations WHERE session_id = ?1",
                params![session.id],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, MAX_PLAYTEST_OBSERVATIONS + 1);
}
