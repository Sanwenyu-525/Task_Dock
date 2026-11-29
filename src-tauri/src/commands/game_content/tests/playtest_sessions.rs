use super::*;

#[test]
fn playtest_sessions_bind_build_external_version_and_multiple_objects() {
    let db = memdb();
    let project = make_project(&db, "试玩会话项目", "game");
    let other_project = make_project(&db, "别的游戏", "game");
    let system =
        game_content_save_impl(&db, save_input(&project.id, "system", "战斗系统")).unwrap();
    let mechanic =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制")).unwrap();
    let level = game_content_save_impl(&db, save_input(&project.id, "level", "冰封遗迹")).unwrap();
    let version = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: project.id.clone(),
            object_id: system.id.clone(),
            summary: Some("首测基线".into()),
            author: None,
        },
    )
    .unwrap();
    let build = game_build_save_impl(
        &db,
        None,
        project.id.clone(),
        "Windows".into(),
        Some("unity".into()),
        Some("dev".into()),
        "success".into(),
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();

    let session = game_content_playtest_session_create_impl(
        &db,
        GamePlaytestSessionCreateInput {
            project_id: project.id.clone(),
            object_links: vec![
                GamePlaytestObjectLinkInput {
                    object_id: system.id.clone(),
                    design_version_id: Some(version.id.clone()),
                },
                GamePlaytestObjectLinkInput {
                    object_id: mechanic.id.clone(),
                    design_version_id: None,
                },
            ],
            build_id: Some(build.id.clone()),
            external_version: Some("internal-0.4".into()),
            environment: Some("PC / 手柄 / 60fps".into()),
            goal: Some("验证闪避冷却".into()),
            participants: Some("3 名首测玩家".into()),
            played_at: Some("2026-11-27T20:30".into()),
            source: Some("manual".into()),
            notes: Some("第一轮".into()),
        },
    )
    .unwrap();
    assert_eq!(session.objects.len(), 2);
    assert_eq!(session.build_target.as_deref(), Some("Windows"));
    let system_link = session
        .objects
        .iter()
        .find(|row| row.object_id == system.id)
        .unwrap();
    assert_eq!(
        system_link.design_version_id.as_deref(),
        Some(version.id.as_str())
    );
    assert_eq!(system_link.design_version_no, Some(1));
    let mechanic_link = session
        .objects
        .iter()
        .find(|row| row.object_id == mechanic.id)
        .unwrap();
    assert_eq!(mechanic_link.design_version_id, None);

    let mechanic_list =
        game_content_playtest_session_list_impl(&db, &project.id, &mechanic.id, None, None)
            .unwrap();
    assert_eq!(mechanic_list.total, 1);
    assert_eq!(mechanic_list.sessions[0].objects.len(), 2);
    let level_list =
        game_content_playtest_session_list_impl(&db, &project.id, &level.id, None, None).unwrap();
    assert_eq!(level_list.total, 0);

    // 没有构建时外部版本是必填事实；构建与外部版本可同时保留。
    let external_session = game_content_playtest_session_create_impl(
        &db,
        GamePlaytestSessionCreateInput {
            project_id: project.id.clone(),
            object_links: vec![GamePlaytestObjectLinkInput {
                object_id: level.id.clone(),
                design_version_id: None,
            }],
            build_id: None,
            external_version: Some("itch-0.4".into()),
            played_at: Some("2026-11-27T21:00".into()),
            source: Some("imported".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(external_session.build_id, None);
    assert_eq!(external_session.external_version, "itch-0.4");
    assert_eq!(external_session.source, "imported");

    let missing_version = game_content_playtest_session_create_impl(
        &db,
        GamePlaytestSessionCreateInput {
            project_id: project.id.clone(),
            object_links: vec![GamePlaytestObjectLinkInput {
                object_id: level.id.clone(),
                design_version_id: None,
            }],
            build_id: None,
            external_version: None,
            played_at: Some("2026-11-27T21:10".into()),
            ..Default::default()
        },
    );
    assert!(matches!(missing_version, Err(AppError::Validation(_))));

    let duplicate_object = game_content_playtest_session_create_impl(
        &db,
        GamePlaytestSessionCreateInput {
            project_id: project.id.clone(),
            object_links: vec![
                GamePlaytestObjectLinkInput {
                    object_id: level.id.clone(),
                    design_version_id: None,
                },
                GamePlaytestObjectLinkInput {
                    object_id: level.id.clone(),
                    design_version_id: None,
                },
            ],
            build_id: None,
            external_version: Some("itch-0.5".into()),
            played_at: Some("2026-11-27T21:20".into()),
            ..Default::default()
        },
    );
    assert!(matches!(duplicate_object, Err(AppError::Validation(_))));

    // 设计版本必须属于当前对象；跨项目/跨对象不能拿来做绑定。
    let other_object =
        game_content_save_impl(&db, save_input(&other_project.id, "mechanic", "别的机制")).unwrap();
    let other_version = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: other_project.id.clone(),
            object_id: other_object.id.clone(),
            summary: None,
            author: None,
        },
    )
    .unwrap();
    let cross_version = game_content_playtest_session_create_impl(
        &db,
        GamePlaytestSessionCreateInput {
            project_id: project.id.clone(),
            object_links: vec![GamePlaytestObjectLinkInput {
                object_id: level.id.clone(),
                design_version_id: Some(other_version.id.clone()),
            }],
            build_id: None,
            external_version: Some("itch-0.6".into()),
            played_at: Some("2026-11-27T21:30".into()),
            ..Default::default()
        },
    );
    assert!(matches!(cross_version, Err(AppError::Validation(_))));

    // 归档对象不能新增试玩会话。
    game_content_set_lifecycle_impl(&db, &level.id, true, 1).unwrap();
    let archived_object = game_content_playtest_session_create_impl(
        &db,
        GamePlaytestSessionCreateInput {
            project_id: project.id.clone(),
            object_links: vec![GamePlaytestObjectLinkInput {
                object_id: level.id.clone(),
                design_version_id: None,
            }],
            build_id: None,
            external_version: Some("itch-0.7".into()),
            played_at: Some("2026-11-27T21:40".into()),
            ..Default::default()
        },
    );
    assert!(matches!(archived_object, Err(AppError::Validation(_))));
}
