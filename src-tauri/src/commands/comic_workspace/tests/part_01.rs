//! 漫剧测试分片 01/04。

use super::*;

#[test]
fn comic_crud_ordering_relations_adoption_and_script_persist() {
    let db = Db::open_in_memory().unwrap();
    let fx = seed_fixture_data(&db);

    // 剧集与镜头按默认顺序持久；每集 3 镜头。
    let episodes = comic_episode_list_impl(&db, &fx.project.id).unwrap();
    assert_eq!(episodes.len(), 2);
    assert_eq!(episodes[0].title, "第一集");
    assert_eq!(episodes[0].script, "第一场剧本正文。");
    assert_eq!(episodes[0].shot_count, 3);
    assert_eq!(episodes[1].shot_count, 3);

    let shots_ep1 =
        comic_shot_list_impl(&db, &fx.project.id, Some(fx.episodes[0].id.clone())).unwrap();
    assert_eq!(shots_ep1.len(), 3);
    assert_eq!(
        shots_ep1[0].character_ids,
        vec![fx.characters[0].id.clone(), fx.characters[1].id.clone()]
    );
    assert_eq!(shots_ep1[0].scene_id, Some(fx.scenes[0].id.clone()));

    // 重排剧集：逆序后重新读出，顺序必须持久。
    comic_episode_reorder_impl(
        &db,
        &fx.project.id,
        vec![fx.episodes[1].id.clone(), fx.episodes[0].id.clone()],
    )
    .unwrap();
    let reordered = comic_episode_list_impl(&db, &fx.project.id).unwrap();
    assert_eq!(reordered[0].id, fx.episodes[1].id);
    assert_eq!(reordered[1].id, fx.episodes[0].id);

    // 重排镜头：同集内逆序持久。
    comic_shot_reorder_impl(
        &db,
        &fx.project.id,
        &fx.episodes[0].id,
        vec![
            shots_ep1[2].id.clone(),
            shots_ep1[1].id.clone(),
            shots_ep1[0].id.clone(),
        ],
    )
    .unwrap();
    let shots_after =
        comic_shot_list_impl(&db, &fx.project.id, Some(fx.episodes[0].id.clone())).unwrap();
    assert_eq!(shots_after[0].id, shots_ep1[2].id);

    // 剧本保存与恢复：改名 + 改剧本后 get 逐字返回。
    let updated = comic_episode_save_impl(
        &db,
        Some(fx.episodes[0].id.clone()),
        fx.project.id.clone(),
        Some(1),
        "第一集（修订）".into(),
        "修订简介".into(),
        "修订后的剧本正文。".into(),
        "storyboard".to_string(),
        55,
        // 第一集镜头仍引用 c1/c2：移出任一角色都会被守卫拒绝，这里保留完整名单。
        Some(vec![
            fx.characters[0].id.clone(),
            fx.characters[1].id.clone(),
        ]),
        None,
    )
    .unwrap();
    assert_eq!(updated.title, "第一集（修订）");
    let got = comic_episode_get_impl(&db, &fx.episodes[0].id).unwrap();
    assert_eq!(got.script, "修订后的剧本正文。");
    assert_eq!(got.progress, 55);
    assert_eq!(
        got.character_ids,
        vec![fx.characters[0].id.clone(), fx.characters[1].id.clone()]
    );

    // 采用唯一：v2 采用后，v1 回到候选；同镜头不能有第二个 adopted。
    comic_media_adopt_impl(&db, &fx.versions[1].id).unwrap();
    let list = comic_media_list_impl(&db, &fx.project.id, Some(shots_ep1[0].id.clone())).unwrap();
    let adopted: Vec<_> = list.iter().filter(|v| v.status == "adopted").collect();
    assert_eq!(adopted.len(), 1);
    assert_eq!(adopted[0].id, fx.versions[1].id);
    let v1 = db
        .with_read(|conn| read_media(conn, &fx.versions[0].id))
        .unwrap();
    assert_eq!(v1.status, "candidate");

    // 切项目隔离：另一项目看不到本项目数据。
    let other = create_comic_project(&db, "另一部漫剧");
    assert!(comic_episode_list_impl(&db, &other.id).unwrap().is_empty());
    assert!(comic_shot_list_impl(&db, &other.id, None)
        .unwrap()
        .is_empty());
    assert!(comic_character_list_impl(&db, &other.id)
        .unwrap()
        .is_empty());
    assert!(comic_scene_list_impl(&db, &other.id).unwrap().is_empty());
    assert!(comic_media_list_impl(&db, &other.id, None)
        .unwrap()
        .is_empty());
}

#[test]
fn comic_episode_ui_save_advances_revision_and_rejects_stale_token() {
    let db = Db::open_in_memory().unwrap();
    let fx = seed_fixture_data(&db);
    let episode = fx.episodes[0].clone();
    let revision = |row: &ComicEpisode| -> i64 {
        db.with_read(|conn| {
            Ok(
                crate::agent_access::domains::revision::read_revision_snapshot(
                    conn,
                    "comic.episode",
                    &row.id,
                    &row.updated_at,
                )?
                .revision,
            )
        })
        .unwrap()
    };
    assert_eq!(revision(&episode), 0, "新建剧集必须建立 revision=0 基线");

    let first = comic_episode_save_with_token_impl(
        &db,
        Some(episode.id.clone()),
        fx.project.id.clone(),
        Some(episode.episode_no),
        "第一集".into(),
        "".into(),
        "第一次修订".into(),
        "draft".into(),
        0,
        Some(episode.character_ids.clone()),
        None,
        Some(episode.updated_at.clone()),
    )
    .unwrap();
    assert_eq!(revision(&first), 1, "第一次 UI 保存必须推进 revision");

    let second = comic_episode_save_with_token_impl(
        &db,
        Some(episode.id.clone()),
        fx.project.id.clone(),
        Some(episode.episode_no),
        "第一集".into(),
        "".into(),
        "第二次修订".into(),
        "storyboard".into(),
        0,
        Some(episode.character_ids.clone()),
        None,
        Some(first.updated_at.clone()),
    )
    .unwrap();
    assert_eq!(
        revision(&second),
        2,
        "连续 UI 保存必须逐次推进，不能被 effective_revision 折叠"
    );

    let stale = comic_episode_save_with_token_impl(
        &db,
        Some(episode.id.clone()),
        fx.project.id.clone(),
        Some(episode.episode_no),
        "第一集".into(),
        "".into(),
        "旧页面覆盖".into(),
        "draft".into(),
        0,
        Some(episode.character_ids.clone()),
        None,
        Some("2000-01-01T00:00:00Z".into()),
    );
    assert!(matches!(stale, Err(AppError::Conflict(_))));

    let reordered = comic_episode_reorder_impl(
        &db,
        &fx.project.id,
        vec![fx.episodes[1].id.clone(), fx.episodes[0].id.clone()],
    )
    .unwrap();
    let moved = reordered
        .iter()
        .find(|row| row.id == episode.id)
        .expect("重排结果包含第一集");
    assert_eq!(revision(moved), 3, "剧集排序也必须推进 revision");
}

#[test]
fn comic_commands_reject_non_comic_kind_and_enforce_archived_read_only() {
    let db = Db::open_in_memory().unwrap();
    let comic = create_comic_project(&db, "漫剧");
    let ep = comic_episode_save_impl(
        &db,
        None,
        comic.id.clone(),
        None,
        "第一集".into(),
        "".into(),
        "剧本".into(),
        "draft".to_string(),
        0,
        None,
        None,
    )
    .unwrap();
    let shot = comic_shot_save_impl(
        &db,
        None,
        comic.id.clone(),
        ep.id.clone(),
        None,
        "镜头".into(),
        None,
        None,
        "".into(),
        "".into(),
        "".into(),
        None,
        "todo".to_string(),
        None,
        "".into(),
        None,
    )
    .unwrap();

    // 非 ai_comic 项目：读写一律拒绝。
    for kind in ["game", "development", "general", "novel"] {
        let p = workspace_project_save_impl(&db, None, kind.into(), kind.into(), None, None, None)
            .unwrap();
        assert!(
            comic_episode_list_impl(&db, &p.id).is_err(),
            "{kind} 不应读剧集"
        );
        assert!(
            comic_episode_save_impl(
                &db,
                None,
                p.id.clone(),
                None,
                "偷渡集".into(),
                "".into(),
                "".into(),
                "draft".to_string(),
                0,
                None,
                None,
            )
            .is_err(),
            "{kind} 不应写剧集"
        );
        assert!(
            comic_shot_list_impl(&db, &p.id, None).is_err(),
            "{kind} 不应读镜头"
        );
        assert!(
            comic_character_list_impl(&db, &p.id).is_err(),
            "{kind} 不应读角色"
        );
        assert!(
            comic_scene_list_impl(&db, &p.id).is_err(),
            "{kind} 不应读场景"
        );
        assert!(
            comic_media_list_impl(&db, &p.id, None).is_err(),
            "{kind} 不应读素材"
        );
    }

    // 归档：读取允许，所有写入拒绝。
    workspace_project_set_status_impl(&db, &comic.id, "archived".into()).unwrap();
    assert_eq!(comic_episode_list_impl(&db, &comic.id).unwrap().len(), 1);
    assert_eq!(comic_shot_list_impl(&db, &comic.id, None).unwrap().len(), 1);
    assert!(comic_episode_save_impl(
        &db,
        Some(ep.id.clone()),
        comic.id.clone(),
        None,
        "改名".into(),
        "".into(),
        "".into(),
        "draft".to_string(),
        0,
        None,
        None,
    )
    .is_err());
    assert!(comic_episode_delete_impl(&db, &ep.id).is_err());
    assert!(comic_shot_save_impl(
        &db,
        Some(shot.id.clone()),
        comic.id.clone(),
        ep.id.clone(),
        None,
        "改名".into(),
        None,
        None,
        "".into(),
        "".into(),
        "".into(),
        None,
        "todo".to_string(),
        None,
        "".into(),
        None,
    )
    .is_err());
    assert!(comic_shot_delete_impl(&db, &shot.id).is_err());
    assert!(comic_character_save_impl(
        &db,
        None,
        comic.id.clone(),
        "偷渡角色".into(),
        "".into(),
        "".into(),
        None,
        None,
    )
    .is_err());
    assert!(comic_media_import_impl(
        &db,
        None,
        comic.id.clone(),
        Some(shot.id.clone()),
        None,
        None,
        "C:/x.png".into(),
        "image".to_string(),
        None,
        None,
    )
    .is_err());

    // 恢复 active 后可写。
    workspace_project_set_status_impl(&db, &comic.id, "active".into()).unwrap();
    comic_episode_delete_impl(&db, &ep.id).unwrap();
    let violations: i64 = db
        .with_read(|conn| {
            Ok(
                conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(violations, 0);
}

#[test]
fn comic_missing_media_path_degrades_without_crash() {
    let db = Db::open_in_memory().unwrap();
    let fx = seed_fixture_data(&db);

    // 引用路径为不存在的位置：读侧必须返回 file_exists=false，而不是报错/崩溃。
    let missing = comic_media_import_impl(
        &db,
        None,
        fx.project.id.clone(),
        Some(fx.shots[0].id.clone()),
        None,
        None,
        "C:/definitely/not/existing/shot-missing.png".into(),
        "image".to_string(),
        Some("缺失版本".into()),
        None,
    )
    .unwrap();
    assert!(!missing.file_exists, "不存在路径必须标记为文件缺失");

    let list = comic_media_list_impl(&db, &fx.project.id, Some(fx.shots[0].id.clone())).unwrap();
    let row = list.iter().find(|v| v.id == missing.id).unwrap();
    assert!(!row.file_exists);
    // fixture 路径同样不存在，也应降级而不是报错。
    assert!(list
        .iter()
        .all(|v| !v.file_exists || v.file_path.is_empty()));

    // 角色/场景参考图空路径不报错。
    let chars = comic_character_list_impl(&db, &fx.project.id).unwrap();
    assert!(chars.iter().all(|c| !c.ref_image_exists));
    let scenes = comic_scene_list_impl(&db, &fx.project.id).unwrap();
    assert!(scenes.iter().all(|s| !s.ref_image_exists));
}

#[test]
fn comic_tables_roundtrip_in_full_and_quick_backup() {
    let db = Db::open_in_memory().unwrap();
    let fx = seed_fixture_data(&db);
    comic_media_adopt_impl(&db, &fx.versions[1].id).unwrap();

    for kind in [BackupKind::Full, BackupKind::Quick] {
        let dir = temp_dir("roundtrip");
        let target = dir.join("backup.json");
        write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
        let staging = dir.join("staging");
        let read = read_bundle(&target, &staging).unwrap();

        let dst = Db::open_in_memory().unwrap();
        let parsed = data::validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
        data::import_parsed_with(
            &dst,
            parsed,
            &ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
        .unwrap();

        let restored = comic_episode_list_impl(&dst, &fx.project.id).unwrap();
        assert_eq!(restored.len(), 2, "{:?} 恢复后剧集丢失", kind);
        assert_eq!(restored[0].script, "第一场剧本正文。");
        let restored_shots = comic_shot_list_impl(&dst, &fx.project.id, None).unwrap();
        assert_eq!(restored_shots.len(), 6, "{:?} 恢复后镜头丢失", kind);
        assert_eq!(restored_shots[0].character_ids.len(), 2);
        let restored_chars = comic_character_list_impl(&dst, &fx.project.id).unwrap();
        assert_eq!(restored_chars.len(), 3, "{:?} 恢复后角色丢失", kind);
        let restored_scenes = comic_scene_list_impl(&dst, &fx.project.id).unwrap();
        assert_eq!(restored_scenes.len(), 2, "{:?} 恢复后场景丢失", kind);
        let restored_media = comic_media_list_impl(&dst, &fx.project.id, None).unwrap();
        assert_eq!(restored_media.len(), 2, "{:?} 恢复后素材版本丢失", kind);
        let adopted: Vec<_> = restored_media
            .iter()
            .filter(|v| v.status == "adopted")
            .collect();
        assert_eq!(adopted.len(), 1, "{:?} 采用状态必须随备份还原", kind);
        std::fs::remove_dir_all(&dir).ok();
    }
}

// ── V1 收口验收：隔离文件库 + 真实临时素材文件的全流程 ──────────────────────

/// 隔离数据目录 / 素材目录：优先取验收环境变量，缺省回退系统临时目录，保证测试可独立复跑。

#[test]
fn comic_long_script_roundtrip_without_truncation() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "长剧本漫剧");
    // 多行、含标点与空白的长文本：往返必须逐字一致，不截断、不去首尾空白。
    let long_script = (1..=1200)
        .map(|i| format!("第 {} 行：林野在三分线外接球起跳，篮网应声落网。\n", i))
        .collect::<String>();
    let episode = comic_episode_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "长剧本集".into(),
        "简介".into(),
        long_script.clone(),
        "scripting".into(),
        0,
        None,
        None,
    )
    .unwrap();
    let got = comic_episode_get_impl(&db, &episode.id).unwrap();
    assert_eq!(got.script, long_script, "剧本往返必须逐字一致");
    assert_eq!(got.script.len(), long_script.len(), "剧本字节长度不得变化");
    assert!(
        got.script.starts_with("第 1 行："),
        "开头换行与缩进必须保留"
    );
    assert!(got.script.ends_with("落网。\n"), "结尾换行必须保留");
}
