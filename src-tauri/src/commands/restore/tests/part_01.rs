//! 文件工作空间测试分片 01/03。

use super::*;

#[test]
fn full_restore_commits_db_assets_archives_and_cleans() {
    let (_, source) = make_source_bundle("full-ok", false);
    let target_root = temp_dir("full-target");
    let target_clip = target_root.join("clipboard");
    std::fs::create_dir_all(&target_clip).unwrap();
    let target_archive = crate::agents::retention::archive_dir(&target_root);
    let db = make_target_db();

    let outcome = restore_bundle(
        &target_root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults::default()),
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    assert_eq!(outcome.assets, 2);
    assert_eq!(outcome.archives, 2);
    assert_eq!(task_title(&db, "src-task").as_deref(), Some("来源任务"));
    assert!(task_title(&db, "orig-task").is_none());
    assert_eq!(
        std::fs::read(target_clip.join("images/i1.png")).unwrap(),
        b"PNG-IMAGE-1"
    );
    assert_eq!(
        std::fs::read(target_clip.join("thumbs/i1.png")).unwrap(),
        b"PNG-THUMB-1"
    );
    assert_eq!(
        std::fs::read(target_archive.join("a1.jsonl")).unwrap(),
        b"{\"event\":1}\n"
    );
    assert!(marker(&db).is_none(), "完成后必须清理提交标记");
    assert!(
        !restore_root(&target_root).exists(),
        "完成后必须清理恢复日志与会话目录"
    );
    assert!(
        outcome
            .pre_backup
            .as_deref()
            .map(Path::new)
            .map(|p| p.exists())
            .unwrap_or(false),
        "恢复前完整备份必须保留"
    );
}

#[test]
fn pre_voice_bundle_preserves_current_voice_tables_settings_and_files() {
    let (_, source) = make_source_bundle("pre-voice-source", false);
    make_pre_voice_bundle(&source.bundle);

    let target_root = temp_dir("pre-voice-target");
    let db = make_target_db();
    let (sha, voice_root, bytes) = seed_target_voice(&db, &target_root);
    let original_id = db.get_setting("tts_voice_pack_id").unwrap();
    let original_enabled = db.get_setting("tts_voice_pack_enabled").unwrap();
    let original_route = db.get_setting("tts_voice_route").unwrap();

    let outcome = restore_bundle(
        &target_root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults::default()),
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    for table in [
        "voice_packs",
        "voice_assets",
        "voice_pack_assets",
        "voice_bindings",
    ] {
        let count: i64 = db
            .with_conn(|conn| {
                conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(count, 1, "旧 bundle 未提供的 {table} 应保留");
    }
    assert_eq!(db.get_setting("tts_voice_pack_id").unwrap(), original_id);
    assert_eq!(
        db.get_setting("tts_voice_pack_enabled").unwrap(),
        original_enabled
    );
    assert_eq!(db.get_setting("tts_voice_route").unwrap(), original_route);
    assert_eq!(
        std::fs::read(voice_root.join(format!("{sha}.wav"))).unwrap(),
        bytes
    );
    assert!(crate::audio::voice_packs::voice_asset_path(&db, &voice_root, "keep-asset").is_ok());
    let violations: i64 = db
        .with_conn(|conn| {
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(violations, 0, "旧 bundle 恢复后语音表不得产生悬挂引用");
}

#[test]
fn voice_asset_restore_commits_managed_audio_file() {
    let (source_db, source) = make_source_bundle("voice-restore-source", false);
    let (bundle, sha, bytes) = rebuild_bundle_with_voice(&source_db, &source.bundle);
    let target_root = temp_dir("voice-restore-target");
    let target_db = make_target_db();

    let outcome = restore_bundle(
        &target_root,
        &target_db,
        &bundle,
        &restore_opts(RestoreFaults::default()),
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    assert_eq!(outcome.assets, 3, "应恢复两个图片资产与一个语音资产");
    let voice_root = target_root.join("audio").join("voice-packs");
    assert_eq!(
        std::fs::read(voice_root.join(format!("{sha}.wav"))).unwrap(),
        bytes
    );
    assert!(
        crate::audio::voice_packs::voice_asset_path(&target_db, &voice_root, "source-asset")
            .is_ok()
    );
}

#[test]
fn archive_failure_rolls_back_voice_asset_and_database() {
    let (source_db, source) = make_source_bundle("voice-rollback-source", false);
    let (bundle, sha, _bytes) = rebuild_bundle_with_voice(&source_db, &source.bundle);
    let target_root = temp_dir("voice-rollback-target");
    let target_db = make_target_db();
    let (old_sha, voice_root, old_bytes) = seed_target_voice(&target_db, &target_root);

    let err = restore_bundle(
        &target_root,
        &target_db,
        &bundle,
        &restore_opts(RestoreFaults {
            fail_archive_at: Some(0),
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(err.to_string().contains("已自动回滚"), "实际错误: {err}");
    assert!(std::fs::read(voice_root.join(format!("{old_sha}.wav"))).unwrap() == old_bytes);
    assert!(
        !voice_root.join(format!("{sha}.wav")).exists(),
        "失败恢复写入的新语音文件必须删除"
    );
    let pack_count: i64 = target_db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM voice_packs WHERE id = '00000000-0000-0000-0000-000000000002'", [], |row| row.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
    assert_eq!(pack_count, 1);
    let source_pack_count: i64 = target_db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM voice_packs WHERE id = '00000000-0000-0000-0000-000000000001'", [], |row| row.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
    assert_eq!(source_pack_count, 0);
    assert!(
        crate::audio::voice_packs::voice_asset_path(&target_db, &voice_root, "keep-asset").is_ok()
    );
}

#[test]
fn restore_applies_user_config_and_marks_pending_for_next_start() {
    let (_src_db, bundle, src_root) = bundle_with_user_config("cfg-apply");
    let target_root = temp_dir("cfg-target");
    let db = make_target_db();

    let outcome = restore_bundle(
        &target_root,
        &db,
        &bundle,
        &restore_opts(RestoreFaults::default()),
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    let summary = outcome.config.expect("恢复结果必须报告配置摘要");
    assert_eq!(summary.locale.as_deref(), Some("en-US"));
    assert_eq!(summary.widgets, 6);
    // 测试进程没有初始化快捷键管理器：不能在摘要里声称已注册。
    assert_eq!(summary.hotkeys_applied, 0);
    assert!(!summary.hotkeys_pending);
    // 测试进程没有初始化快捷键管理器：必须明确提示“下次启动注册”，不能伪装成功。
    assert!(outcome
        .warnings
        .iter()
        .any(|w| w.contains("将在下次启动时注册")));

    // preferences.json / hotkeys.json 落盘；pending 标记供前端下次启动覆盖 localStorage。
    let loaded = crate::user_preferences::load_preferences(&target_root);
    assert_eq!(loaded.locale.as_deref(), Some("en-US"));
    assert_eq!(loaded.widgets.unwrap().len(), 6);
    assert_eq!(
        loaded.app_grid_order.as_deref(),
        Some(&["__taskdock_app_add__".to_string(), "app-b".to_string()][..])
    );
    let (restore_id, warning) = crate::user_preferences::pending_restore(&target_root);
    assert!(warning.is_none());
    assert_eq!(restore_id.as_deref(), Some(outcome.session_id.as_str()));
    let hotkeys_raw = std::fs::read_to_string(target_root.join("hotkeys.json")).unwrap();
    assert!(hotkeys_raw.contains("Ctrl+Shift+K"));
    // 任务数据同时被恢复（配置失败/成功都不影响数据事务）。
    assert!(task_title(&db, "cfg-task").is_some());
    std::fs::remove_dir_all(src_root).ok();
    std::fs::remove_dir_all(target_root).ok();
}

#[test]
fn restore_old_bundle_without_config_keeps_local_preferences() {
    let src_root = temp_dir("cfg-old-src");
    let db = memdb();
    seed_task(&db, "old-task", "旧备份任务");
    let bundle = src_root.join("old.json");
    backup::write_bundle(&db, BackupSources::default(), &bundle, BackupKind::Full).unwrap();

    let target_root = temp_dir("cfg-old-target");
    let target_db = memdb();
    let widgets = crate::user_preferences::normalize_widgets(&serde_json::json!([])).0;
    crate::user_preferences::write_preferences(
        &target_root,
        Some("zh-CN"),
        Some(&widgets),
        Some(&["app-local".to_string()]),
    )
    .unwrap();
    let local_hotkeys = crate::hotkeys::model::HotkeyConfigFile {
        version: crate::hotkeys::model::CONFIG_VERSION,
        bindings: vec![crate::hotkeys::model::HotkeyBinding {
            action: "quick_add_task".into(),
            scope: crate::hotkeys::model::HotkeyScope::AppLocal,
            accelerator: "Ctrl+Shift+L".into(),
            enabled: true,
        }],
    };
    crate::hotkeys::store::save_config_atomic(&target_root.join("hotkeys.json"), &local_hotkeys)
        .unwrap();

    let outcome = restore_bundle(
        &target_root,
        &target_db,
        &bundle,
        &restore_opts(RestoreFaults::default()),
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    assert!(outcome.config.is_none());
    assert!(outcome.warnings.is_empty());
    let loaded = crate::user_preferences::load_preferences(&target_root);
    assert_eq!(loaded.locale.as_deref(), Some("zh-CN"));
    // 旧备份没有排序字段：本机已有排序必须保留。
    assert_eq!(
        loaded.app_grid_order.as_deref(),
        Some(&["app-local".to_string()][..])
    );
    let hotkeys_raw = std::fs::read_to_string(target_root.join("hotkeys.json")).unwrap();
    assert!(hotkeys_raw.contains("Ctrl+Shift+L"));
    assert!(!target_root
        .join(crate::user_preferences::PREFERENCES_PENDING_FILE)
        .exists());
    std::fs::remove_dir_all(src_root).ok();
    std::fs::remove_dir_all(target_root).ok();
}

#[test]
fn restore_failure_before_commit_leaves_config_files_untouched() {
    let (_src_db, bundle, src_root) = bundle_with_user_config("cfg-fail-src");
    let target_root = temp_dir("cfg-fail-target");
    let db = make_target_db();
    let widgets = crate::user_preferences::normalize_widgets(&serde_json::json!([])).0;
    crate::user_preferences::write_preferences(&target_root, Some("zh-CN"), Some(&widgets), None)
        .unwrap();
    let before = std::fs::read_to_string(target_root.join("preferences.json")).unwrap();

    let error = restore_bundle(
        &target_root,
        &db,
        &bundle,
        &restore_opts(RestoreFaults {
            fail_before_db_commit: true,
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(error.to_string().contains("模拟故障"));
    let after = std::fs::read_to_string(target_root.join("preferences.json")).unwrap();
    assert_eq!(before, after, "数据库提交前失败不得改动本机偏好");
    assert!(!target_root
        .join(crate::user_preferences::PREFERENCES_PENDING_FILE)
        .exists());
    std::fs::remove_dir_all(src_root).ok();
    std::fs::remove_dir_all(target_root).ok();
}

#[test]
fn partial_bundle_requires_explicit_confirmation() {
    let (_, source) = make_source_bundle("partial-flag", true);
    let root = temp_dir("partial-target");
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &RestoreOptions {
            allow_partial: false,
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(err.to_string().contains("部分备份"), "{}", err);
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(marker(&db).is_none());
    assert!(read_journal_state(&root).is_none(), "中止后必须清理日志");

    // 显式确认后可以恢复
    let outcome = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &RestoreOptions {
            allow_partial: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    assert!(task_title(&db, "orig-task").is_none());
}

#[test]
fn corrupt_bundle_is_rejected_without_touching_db() {
    let (_, source) = make_source_bundle("corrupt", false);
    // 翻转正文中一个字节，使完整性校验失败
    let mut bytes = std::fs::read(&source.bundle).unwrap();
    let pos = bytes.len() / 2;
    bytes[pos] = if bytes[pos] == b'a' { b'b' } else { b'a' };
    std::fs::write(&source.bundle, &bytes).unwrap();
    let root = temp_dir("corrupt-target");
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(Default::default()),
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("完整性") || err.to_string().contains("JSON"),
        "{}",
        err
    );
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(marker(&db).is_none());
    assert!(read_journal_state(&root).is_none());
}

#[test]
fn failure_before_db_commit_leaves_original_data() {
    let (_, source) = make_source_bundle("before-db", false);
    let root = temp_dir("before-db-target");
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_before_db_commit: true,
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(err.to_string().contains("模拟故障"), "{}", err);
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(task_title(&db, "src-task").is_none());
    assert!(marker(&db).is_none());
    assert!(read_journal_state(&root).is_none());
}

#[test]
fn mid_transaction_failure_rolls_back_all_tables() {
    let (_, source) = make_source_bundle("mid-tx", false);
    let root = temp_dir("mid-tx-target");
    let db = make_target_db();
    // SQLite 触发器让导入在写完部分表后失败，验证单事务整体回滚
    db.with_conn(|c| {
        c.execute_batch(
            "CREATE TRIGGER fail_clip AFTER INSERT ON clipboard_items
                 BEGIN SELECT RAISE(ABORT, 'injected'); END;",
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(Default::default()),
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("失败") || err.to_string().contains("injected"),
        "{}",
        err
    );
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(task_title(&db, "src-task").is_none());
    assert!(marker(&db).is_none());
    let keep: i64 = db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT COUNT(*) FROM clipboard_items WHERE id='keep-item'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(keep, 1);
}
