//! 文件工作空间测试分片 02/02。

use super::*;

#[test]
fn non_game_writes_rejected_and_archived_is_read_only() {
    let db = memdb();
    let novel = workspace_project_save_impl(
        &db,
        None,
        "小说项目".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap();

    // 非 game 类型：写入命令必须明确拒绝。
    assert!(game_asset_save_impl(
        &db,
        None,
        novel.id.clone(),
        "image".into(),
        "串线".into(),
        "C:/x.png".into(),
        None,
        None,
    )
    .is_err());
    assert!(game_build_save_impl(
        &db,
        None,
        novel.id.clone(),
        "Win".into(),
        None,
        None,
        "planned".into(),
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .is_err());
    assert!(game_test_save_impl(
        &db,
        None,
        novel.id.clone(),
        None,
        "串线测试".into(),
        None,
        "unknown".into(),
        None,
        None,
        None,
        None,
        None,
    )
    .is_err());

    let game = make_game_project(&db, "游戏项目", None);
    // 归档后写入被拒，读取仍可用。
    workspace_project_set_status_impl(&db, &game.id, "archived".into()).unwrap();
    assert!(game_asset_save_impl(
        &db,
        None,
        game.id.clone(),
        "image".into(),
        "归档写入".into(),
        "C:/y.png".into(),
        None,
        None,
    )
    .is_err());
    assert!(game_asset_list_impl(&db, &game.id).unwrap().is_empty());
    assert!(game_build_list_impl(&db, &game.id).unwrap().is_empty());
    assert!(game_test_list_impl(&db, &game.id).unwrap().is_empty());
}

#[test]
fn game_tables_roundtrip_in_full_and_quick_backup() {
    let db = memdb();
    let project = make_game_project(&db, "备份项目", None);
    let item = workspace_item_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "核心机制".into(),
        Some("system".into()),
        Some("doing".into()),
        None,
        None,
    )
    .unwrap();

    game_project_facts_save_impl(
        &db,
        project.id.clone(),
        "unity".into(),
        "auto".into(),
        Some("ProjectSettings/ProjectVersion.txt".into()),
        Some("2022.3.10f1".into()),
    )
    .unwrap();
    let asset = game_asset_save_impl(
        &db,
        None,
        project.id.clone(),
        "image".into(),
        "贴图".into(),
        "C:/proj/tex.png".into(),
        Some(item.id.clone()),
        Some("备注".to_string()),
    )
    .unwrap();
    let build = game_build_save_impl(
        &db,
        None,
        project.id.clone(),
        "Android".into(),
        Some("Unity".into()),
        Some("Development".into()),
        "success".into(),
        None,
        None,
        Some("构建成功".into()),
        None,
        Some(item.id.clone()),
        None,
    )
    .unwrap();
    let test = game_test_save_impl(
        &db,
        None,
        project.id.clone(),
        Some(build.id.clone()),
        "冒烟测试".into(),
        Some("启动流程".into()),
        "passed".into(),
        None,
        Some("通过".into()),
        Some(1),
        Some(item.id.clone()),
        None,
    )
    .unwrap();

    for kind in [BackupKind::Full, BackupKind::Quick] {
        let dir = temp_dir("roundtrip");
        let target = dir.join("backup.json");
        write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
        let read = read_bundle(&target, &dir.join("staging")).unwrap();

        let dst = memdb();
        let parsed = validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
        import_parsed_with(
            &dst,
            parsed,
            &ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
        .unwrap();

        let restored_facts = game_project_facts_get_impl(&dst, &project.id)
            .unwrap()
            .facts
            .unwrap();
        assert_eq!(restored_facts.engine, "unity", "{kind:?} 引擎事实丢失");
        assert_eq!(restored_facts.engine_version, "2022.3.10f1");

        let restored_assets = game_asset_list_impl(&dst, &project.id).unwrap();
        assert_eq!(restored_assets.len(), 1, "{kind:?} 资源丢失");
        assert_eq!(restored_assets[0].name, "贴图");
        assert_eq!(restored_assets[0].item_id, Some(item.id.clone()));
        assert_eq!(restored_assets[0].note, "备注");

        let restored_builds = game_build_list_impl(&dst, &project.id).unwrap();
        assert_eq!(restored_builds.len(), 1, "{kind:?} 构建记录丢失");
        assert_eq!(restored_builds[0].target, "Android");
        assert_eq!(restored_builds[0].status, "success");

        let restored_tests = game_test_list_impl(&dst, &project.id).unwrap();
        assert_eq!(restored_tests.len(), 1, "{kind:?} 测试记录丢失");
        assert_eq!(restored_tests[0].build_id, Some(build.id.clone()));
        assert_eq!(restored_tests[0].defect_count, 1);
        assert_eq!(restored_tests[0].id, test.id);

        let violations: i64 = dst
            .with_read(|conn| {
                Ok(
                    conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                        r.get(0)
                    })?,
                )
            })
            .unwrap();
        assert_eq!(violations, 0, "{kind:?} 恢复后外键存在违例");
        std::fs::remove_dir_all(dir).ok();
    }

    // 项目删除级联四张表。
    workspace_project_delete_impl(&db, &project.id).unwrap();
    let counts: (i64, i64, i64, i64) = db
        .with_read(|conn| {
            let f: i64 =
                conn.query_row("SELECT COUNT(*) FROM game_project_facts", [], |r| r.get(0))?;
            let a: i64 = conn.query_row("SELECT COUNT(*) FROM game_assets", [], |r| r.get(0))?;
            let b: i64 = conn.query_row("SELECT COUNT(*) FROM game_builds", [], |r| r.get(0))?;
            let t: i64 = conn.query_row("SELECT COUNT(*) FROM game_tests", [], |r| r.get(0))?;
            Ok((f, a, b, t))
        })
        .unwrap();
    assert_eq!(counts, (0, 0, 0, 0));
    let _ = asset;
}

/// 隔离库 + 真实目录夹具验证（环境变量驱动；未设置时跳过，不进入常规套件）。
///
/// - `GAME_G1_DATA_DIR`：隔离 SQLite 目录（真实文件，非内存库；严禁指向用户真实库）；
/// - `GAME_G1_FIXTURE_DIR`：自建夹具根（unity/unreal/godot/custom/empty/conflict/outside-assets）。
///
/// 结果同时写入 `<data_dir>/verify-report.json` 作为可复核证据。
#[test]
fn isolated_file_db_real_fixture_verification() {
    let Some(data_dir) = std::env::var_os("GAME_G1_DATA_DIR") else {
        return;
    };
    let Some(fixture_root) = std::env::var_os("GAME_G1_FIXTURE_DIR") else {
        return;
    };
    let data_dir = PathBuf::from(data_dir);
    let fixture_root = PathBuf::from(fixture_root);
    std::fs::create_dir_all(&data_dir).expect("创建隔离数据目录");
    let db_path = data_dir.join("task-dock.db");
    let _ = std::fs::remove_file(&db_path);
    let db = Db::open(&db_path).expect("打开隔离 SQLite 文件");

    let mut checks: Vec<(String, bool, String)> = Vec::new();
    let mut check = |name: &str, ok: bool, detail: String| {
        checks.push((name.to_string(), ok, detail));
    };

    // 1. 真实夹具识别：引擎 / 版本 / 证据 / 冲突 / 根目录存在性。
    let cases: [(&str, &str, Option<&str>); 7] = [
        ("unity", "unity", Some("2022.3.10f1")),
        ("unreal", "unreal", Some("5.3")),
        ("godot", "godot", None),
        ("custom", "custom", None),
        ("empty", "unknown", None),
        ("conflict", "unity", Some("2021.3.0f1")),
        ("missing", "unknown", None),
    ];
    for (tag, expect_engine, expect_version) in cases {
        let root = if tag == "missing" {
            fixture_root.join("missing-root").join("gone")
        } else {
            fixture_root.join(tag)
        };
        let project = make_game_project(&db, &format!("夹具-{tag}"), Some(&root));
        let report = game_project_detect_impl(&db, &project.id).expect("识别不得 panic");
        let engine_ok = report.detection.engine == expect_engine;
        let version_ok = match expect_version {
            Some(v) => report.detection.engine_version == v,
            None => true,
        };
        let conflict_ok = if tag == "conflict" {
            report.detection.conflicts.len() >= 2
        } else {
            report.detection.conflicts.is_empty()
        };
        let root_exists_ok = if tag == "missing" {
            !report.detection.root_exists
        } else {
            report.detection.root_exists
        };
        check(
            &format!("detect.{tag}"),
            engine_ok && version_ok && conflict_ok && root_exists_ok,
            format!(
                "engine={} version={} evidence={:?} conflicts={:?} root_exists={}",
                report.detection.engine,
                report.detection.engine_version,
                report.detection.evidence,
                report.detection.conflicts,
                report.detection.root_exists
            ),
        );
    }

    // 2. 两个游戏项目：资源 / 构建 / 测试归属与跨项目隔离。
    let proj_a = make_game_project(&db, "隔离-A", Some(&fixture_root.join("unity")));
    let proj_b = make_game_project(&db, "隔离-B", Some(&fixture_root.join("godot")));
    let item_a = workspace_item_save_impl(
        &db,
        None,
        proj_a.id.clone(),
        None,
        "A 事项".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let item_b = workspace_item_save_impl(
        &db,
        None,
        proj_b.id.clone(),
        None,
        "B 事项".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();

    let inside_asset = game_asset_save_impl(
        &db,
        None,
        proj_a.id.clone(),
        "image".into(),
        "根内贴图".into(),
        fixture_root
            .join("unity")
            .join("Assets")
            .join("hero.png")
            .to_string_lossy()
            .into_owned(),
        Some(item_a.id.clone()),
        None,
    )
    .unwrap();
    let outside_asset = game_asset_save_impl(
        &db,
        None,
        proj_a.id.clone(),
        "audio".into(),
        "外部音频".into(),
        fixture_root
            .join("outside-assets")
            .join("ref.wav")
            .to_string_lossy()
            .into_owned(),
        None,
        None,
    )
    .unwrap();
    check(
        "asset.inside_outside",
        inside_asset.location == "inside" && outside_asset.location == "outside",
        format!(
            "inside rel={} outside rel={}",
            inside_asset.relative_path, outside_asset.relative_path
        ),
    );

    // B 项目看不到 A 的资源。
    let b_assets = game_asset_list_impl(&db, &proj_b.id).unwrap();
    check(
        "asset.isolation",
        b_assets.is_empty(),
        format!("B 资源数={}", b_assets.len()),
    );

    // 跨项目绑定事项必须拒绝。
    let cross_item = game_asset_save_impl(
        &db,
        None,
        proj_a.id.clone(),
        "image".into(),
        "越界绑定".into(),
        fixture_root
            .join("unity")
            .join("x.png")
            .to_string_lossy()
            .into_owned(),
        Some(item_b.id.clone()),
        None,
    );
    check(
        "asset.cross_item_rejected",
        cross_item.is_err(),
        "跨项目事项绑定".into(),
    );

    let build_a = game_build_save_impl(
        &db,
        None,
        proj_a.id.clone(),
        "Windows".into(),
        Some("Unity".into()),
        Some("Release".into()),
        "success".into(),
        None,
        None,
        Some("构建通过".into()),
        None,
        Some(item_a.id.clone()),
        None,
    )
    .unwrap();
    let test_a = game_test_save_impl(
        &db,
        None,
        proj_a.id.clone(),
        Some(build_a.id.clone()),
        "主流程回归".into(),
        Some("启动流程".into()),
        "passed".into(),
        None,
        Some("3 项通过".into()),
        Some(2),
        Some(item_a.id.clone()),
        None,
    )
    .unwrap();

    let a_builds = game_build_list_impl(&db, &proj_a.id).unwrap();
    let a_tests = game_test_list_impl(&db, &proj_a.id).unwrap();
    let b_builds = game_build_list_impl(&db, &proj_b.id).unwrap();
    let b_tests = game_test_list_impl(&db, &proj_b.id).unwrap();
    check(
        "record.ownership",
        a_builds.len() == 1 && a_tests.len() == 1 && b_builds.is_empty() && b_tests.is_empty(),
        format!(
            "A builds={} tests={} B builds={} tests={}",
            a_builds.len(),
            a_tests.len(),
            b_builds.len(),
            b_tests.len()
        ),
    );

    // 跨项目绑定构建必须拒绝。
    let cross_build = game_test_save_impl(
        &db,
        None,
        proj_b.id.clone(),
        Some(build_a.id.clone()),
        "串线测试".into(),
        None,
        "unknown".into(),
        None,
        None,
        None,
        None,
        None,
    );
    check(
        "test.cross_build_rejected",
        cross_build.is_err(),
        "跨项目构建绑定".into(),
    );

    // 手动指定事实持久化。
    let facts = game_project_facts_save_impl(
        &db,
        proj_a.id.clone(),
        "godot".into(),
        "manual".into(),
        Some("用户手动指定".into()),
        Some("4.3".into()),
    )
    .unwrap();
    check(
        "facts.manual_persisted",
        facts.detection_method == "manual" && facts.engine_version == "4.3",
        format!(
            "engine={} method={} evidence={}",
            facts.engine, facts.detection_method, facts.evidence
        ),
    );

    // 弱引用失效：删除构建与事项后，读侧标注 exists=false。
    game_build_delete_impl(&db, &build_a.id).unwrap();
    workspace_item_delete_impl(&db, &item_a.id).unwrap();
    let test_row = game_test_list_impl(&db, &proj_a.id)
        .unwrap()
        .into_iter()
        .next()
        .expect("测试记录保留");
    check(
        "weak_ref.marked_missing",
        !test_row.build_exists && !test_row.item_exists,
        format!(
            "build_exists={} item_exists={}",
            test_row.build_exists, test_row.item_exists
        ),
    );

    // 归档后写入被拒，读取仍可用。
    workspace_project_set_status_impl(&db, &proj_b.id, "archived".into()).unwrap();
    let archived_write = game_asset_save_impl(
        &db,
        None,
        proj_b.id.clone(),
        "image".into(),
        "归档写入".into(),
        fixture_root
            .join("godot")
            .join("x.png")
            .to_string_lossy()
            .into_owned(),
        None,
        None,
    );
    let archived_read = game_asset_list_impl(&db, &proj_b.id).unwrap();
    check(
        "archived.read_only",
        archived_write.is_err() && archived_read.is_empty(),
        format!(
            "write_err={} read_count={}",
            archived_write.is_err(),
            archived_read.len()
        ),
    );

    // 汇总计数真实来自 DB。
    let counts: (i64, i64, i64, i64) = db
        .with_read(|conn| {
            let f: i64 =
                conn.query_row("SELECT COUNT(*) FROM game_project_facts", [], |r| r.get(0))?;
            let a: i64 = conn.query_row("SELECT COUNT(*) FROM game_assets", [], |r| r.get(0))?;
            let b: i64 = conn.query_row("SELECT COUNT(*) FROM game_builds", [], |r| r.get(0))?;
            let t: i64 = conn.query_row("SELECT COUNT(*) FROM game_tests", [], |r| r.get(0))?;
            Ok((f, a, b, t))
        })
        .unwrap();

    let report = serde_json::json!({
        "db_path": db_path.to_string_lossy(),
        "fixture_root": fixture_root.to_string_lossy(),
        "counts": { "facts": counts.0, "assets": counts.1, "builds": counts.2, "tests": counts.3 },
        "checks": checks.iter().map(|(name, ok, detail)| {
            serde_json::json!({ "name": name, "ok": ok, "detail": detail })
        }).collect::<Vec<_>>(),
    });
    std::fs::write(
        data_dir.join("verify-report.json"),
        serde_json::to_vec_pretty(&report).expect("序列化证据 JSON"),
    )
    .expect("写入证据 JSON");

    let failed: Vec<String> = checks
        .iter()
        .filter(|(_, ok, _)| !ok)
        .map(|(name, _, detail)| format!("{name}: {detail}"))
        .collect();
    assert!(
        failed.is_empty(),
        "隔离库验证未通过:\n{}",
        failed.join("\n")
    );
    let _ = test_a;
}
