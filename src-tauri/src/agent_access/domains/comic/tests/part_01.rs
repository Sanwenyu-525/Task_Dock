//! 漫画 Agent 域单元测试分片 01/02。

use super::*;

#[test]
fn episode_list_hides_script_and_reports_revision() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_episode(&db, &project, "ep1", "完整剧本正文 SECRET");
    let (list, page) = list_episodes(&db, &p, &project, None, None).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(page.total, 1);
    let json = serde_json::to_value(&list[0]).unwrap();
    assert!(json.get("script").is_none(), "剧集列表不得返回完整剧本");
    assert_eq!(json["revision"], 0);
}

#[test]
fn episode_get_and_script_read_are_bounded_and_project_scoped() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "ai_comic", "active", "");
    let other = seed_project(&db, "ai_comic", "active", "");
    seed_episode(&db, &project, "ep1", "ABCDE中文剧本");
    seed_episode(&db, &other, "ep-other", "OTHER SECRET SCRIPT");

    let detail = get_episode(&db, &p, &project, "ep1").unwrap();
    assert_eq!(detail.script_bytes, 17);
    assert!(detail.has_script);
    assert_eq!(detail.revision, 0);
    let json = serde_json::to_value(&detail).unwrap();
    assert!(json.get("script").is_none(), "剧集详情不得返回完整剧本");
    assert_eq!(json["scriptBytes"], 17);

    let first = read_episode_script(&db, &p, &project, "ep1", None, Some(16)).unwrap();
    assert_eq!(first.script, "ABCDE中文剧");
    assert_eq!(first.total_bytes, 17);
    assert_eq!(first.returned_bytes, 14);
    assert_eq!(first.next_offset, Some(14));
    assert_eq!(first.revision, 0);

    let second = read_episode_script(&db, &p, &project, "ep1", Some(14), Some(16)).unwrap();
    assert_eq!(second.script, "本");
    assert_eq!(second.next_offset, None);

    let cross = read_episode_script(&db, &p, &project, "ep-other", None, None)
        .unwrap_err()
        .to_string();
    let missing = read_episode_script(&db, &p, &project, "missing", None, None)
        .unwrap_err()
        .to_string();
    assert_eq!(cross, missing, "跨项目与不存在必须返回同一错误");

    assert!(read_episode_script(&db, &p, &project, "ep1", Some(15), None).is_err());
    assert!(read_episode_script(&db, &p, &project, "ep1", None, Some(8)).is_err());
    assert!(read_episode_script(&db, &p, &project, "ep1", Some(99), None).is_err());

    let (action, detail_text): (String, String) = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT action, detail FROM agent_activity_logs
                 WHERE action = 'comic.episode.script.read' AND resource_id = 'ep1'
                   AND detail LIKE '%returned=14%'
                 ORDER BY rowid DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(action, "comic.episode.script.read");
    assert!(detail_text.contains("returned=14"), "审计应记录分页窗口");
    assert!(!detail_text.contains("ABCDE"), "审计不得记录剧本正文");
}

#[test]
fn character_and_scene_detail_is_project_scoped() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let root = std::env::temp_dir().join(format!(
        "taskdock-comic-agent-detail-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(root.join("assets")).unwrap();
    std::fs::write(root.join("assets").join("char.png"), b"x").unwrap();
    let project = seed_project(&db, "ai_comic", "active", root.to_string_lossy().as_ref());
    let other = seed_project(&db, "ai_comic", "active", "");
    seed_character(
        &db,
        &project,
        "char-own",
        root.join("assets")
            .join("char.png")
            .to_string_lossy()
            .as_ref(),
    );
    seed_character(&db, &other, "char-other", "");
    seed_scene(&db, &project, "scene-own", "");
    seed_scene(&db, &other, "scene-other", "");

    let character = get_character(&db, &p, &project, "char-own").unwrap();
    assert_eq!(character.name, "林远");
    assert_eq!(character.role, "主角");
    assert_eq!(
        character.reference_image.relative_path.as_deref(),
        Some("assets/char.png")
    );
    assert!(character.reference_image.exists);
    let json = serde_json::to_string(&character).unwrap();
    assert!(
        !json.contains(root.to_string_lossy().as_ref()),
        "不得泄露绝对路径"
    );

    let scene = get_scene(&db, &p, &project, "scene-own").unwrap();
    assert_eq!(scene.name, "篮球场");
    assert!(scene.reference_image.relative_path.is_none());

    let (characters, page) = list_characters(&db, &p, &project, None, None).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(characters[0].name, "林远");
    let (scenes, page) = list_scenes(&db, &p, &project, None, None).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(scenes[0].name, "篮球场");

    let cross = get_character(&db, &p, &project, "char-other").unwrap_err();
    let missing = get_character(&db, &p, &project, "char-missing").unwrap_err();
    assert_eq!(format!("{:?}", cross), format!("{:?}", missing));
    let cross = get_scene(&db, &p, &project, "scene-other").unwrap_err();
    let missing = get_scene(&db, &p, &project, "scene-missing").unwrap_err();
    assert_eq!(format!("{:?}", cross), format!("{:?}", missing));
    assert!(matches!(
        get_character(&db, &p, &project, "  "),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        get_scene(&db, &p, &project, ""),
        Err(AppError::Validation(_))
    ));

    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn candidate_and_rejected_updates_work_but_adopted_is_rejected() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_episode(&db, &project, "ep1", "");
    seed_shot(&db, &project, "ep1", "shot1");
    seed_media(&db, &project, "shot1", "m1", "");

    let (m, rev) = update(
        &db,
        &p,
        &project,
        "m1",
        "候选版",
        Some("candidate"),
        "备注",
        0,
    )
    .unwrap();
    assert_eq!(m.status, "candidate");
    assert_eq!(rev, 1);
    let (m2, rev2) = update(
        &db,
        &p,
        &project,
        "m1",
        "拒收版",
        Some("rejected"),
        "不行",
        1,
    )
    .unwrap();
    assert_eq!(m2.status, "rejected");
    assert_eq!(rev2, 2);
    let err = update(&db, &p, &project, "m1", "采用版", Some("adopted"), "", 2).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
}

#[test]
fn version_label_and_review_note_limits_are_enforced_in_core() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_episode(&db, &project, "ep1", "");
    seed_shot(&db, &project, "ep1", "shot1");
    seed_media(&db, &project, "shot1", "m1", "");

    let label_241 = "a".repeat(241);
    let err = update(&db, &p, &project, "m1", &label_241, None, "", 0).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    let label_240 = "a".repeat(240);
    assert!(update(&db, &p, &project, "m1", &label_240, None, "", 0).is_ok());

    let note_4001 = "b".repeat(4001);
    let err = update(&db, &p, &project, "m1", "v", None, &note_4001, 1).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    let note_4000 = "b".repeat(4000);
    assert!(update(&db, &p, &project, "m1", "v", None, &note_4000, 1).is_ok());

    let err = update(&db, &p, &project, "m1", "v\u{1}", None, "", 2).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    // 失败事务不留下部分写入
    let (m, rev) = update(&db, &p, &project, "m1", "正常", None, "正常备注", 2).unwrap();
    assert_eq!(m.version_label, "正常");
    assert_eq!(rev, 3);
}

#[test]
fn adopt_moves_revisions_on_both_old_and_new_versions() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_episode(&db, &project, "ep1", "");
    seed_shot(&db, &project, "ep1", "shot1");
    seed_media(&db, &project, "shot1", "m1", "");
    seed_media(&db, &project, "shot1", "m2", "");
    adopt_media_with_guard(&db, &p, &project, "m1", 0, &NoGuard).unwrap();
    let (_, r2) = adopt_media_with_guard(&db, &p, &project, "m2", 0, &NoGuard).unwrap();
    assert_eq!(r2, 1);
    let (media, page) = list_media(&db, &p, &project, Some("shot1"), None, None).unwrap();
    assert_eq!(page.total, 2);
    let m1 = media.iter().find(|m| m.id == "m1").unwrap();
    let m2 = media.iter().find(|m| m.id == "m2").unwrap();
    assert_eq!(m1.status, "candidate");
    assert!(m1.revision >= 1);
    assert_eq!(m2.status, "adopted");
    assert_eq!(m2.revision, 1);
    assert_eq!(
        media.iter().filter(|m| m.status == "adopted").count(),
        1,
        "同一镜头最多一个 adopted"
    );
}

#[test]
fn stale_revision_does_not_overwrite_newer_content() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_episode(&db, &project, "ep1", "");
    seed_shot(&db, &project, "ep1", "shot1");
    seed_media(&db, &project, "shot1", "m1", "");
    update(&db, &p, &project, "m1", "新版本", None, "", 0).unwrap();
    let err = update(&db, &p, &project, "m1", "旧客户端", None, "", 0).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)));
    let (list, _) = list_media(&db, &p, &project, None, None, None).unwrap();
    assert_eq!(list[0].version_label, "新版本");
}

#[test]
fn shot_list_omits_legacy_asset_paths_and_reports_revision() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_episode(&db, &project, "ep1", "");
    seed_shot(&db, &project, "ep1", "shot1");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE comic_shots SET asset_refs_json = ?2 WHERE id = ?1",
            rusqlite::params!["shot1", r#"["C:\\Users\\secret\\legacy-frame.png"]"#],
        )?;
        Ok(())
    })
    .unwrap();

    let (shots, page) = list_shots(&db, &p, &project, None, None, None).unwrap();
    assert_eq!(page.total, 1);
    let json = serde_json::to_value(&shots[0]).unwrap();
    assert_eq!(json["revision"], 0);
    assert!(
        json.get("assetRefs").is_none(),
        "Agent DTO 不得返回历史绝对路径列"
    );
    assert!(!json.to_string().contains("legacy-frame"));
    assert_eq!(shots[0].status, "todo");
}
