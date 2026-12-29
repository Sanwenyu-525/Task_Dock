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

#[test]
fn failed_restore_after_db_commit_preserves_local_novel_recovery_draft_and_source() {
    use crate::commands::{
        novel_manuscript_recovery::{store, RecoveryWrite},
        project_workspace as workspace,
    };
    let (_, source) = make_source_bundle("novel-rollback-source", false);
    let target_root = temp_dir("novel-rollback-target");
    let db = make_target_db();
    let project = workspace::workspace_project_save_impl(
        &db,
        None,
        "小说资料".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let chapter =
        workspace::novel_chapter_save_impl(&db, None, project.clone(), None, "章".into(), None)
            .unwrap()
            .id;
    workspace::novel_chapter_save_content_impl(&db, &chapter, "正式正文".into()).unwrap();
    let annotation_op = crate::mobile_sync::sync::SyncOp {
        id: uuid::Uuid::new_v4().to_string(),
        op_id: uuid::Uuid::new_v4().to_string(),
        entity: "novel_annotation".into(),
        base_rev: 0, deleted: false, base_fields: Default::default(),
        patch: serde_json::json!({
            "projectId":project.clone(), "chapterId":chapter.clone(), "paragraphIndex":0,
            "excerpt":"正式正文", "note":"本机批注", "anchorHash":null, "chapterHash":null, "timestamp":1,
        }).as_object().unwrap().clone(),
    };
    let annotation_device = "ANNOTATION_OWNER_ROLLBACK_ONLY";
    assert_eq!(crate::mobile_sync::sync::apply_push(&db, annotation_device, &[annotation_op.clone()]).unwrap().ack.len(),1);
    let input = RecoveryWrite {
        project_id: project.clone(),
        chapter_id: chapter.clone(),
        id: uuid::Uuid::new_v4().to_string(),
        sequence: 7,
        base_sha256: workspace::content_sha256("正式正文"),
        content: "PRIVATE_UNSAVED_CHECKPOINT_TEST_ONLY".into(),
        selection_start: 1,
        selection_end: 3,
        scroll_top: 23.0,
    };
    let folder = target_root.join("local-synthetic-novel-source");
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.to_string_lossy().into_owned();
    let absolute = folder.join("draft.md").to_string_lossy().into_owned();
    let now = now_iso();
    db.with_transaction(|c| {
        store::write_in_conn(c, &input)?;
        c.execute(
            "INSERT INTO novel_source_root_settings
             (id,project_id,folder_path,created_at,updated_at)
             VALUES ('root-local',?1,?2,?3,?3)",
            rusqlite::params![project,path,now],
        )?;
        c.execute(
            "INSERT INTO novel_source_files
             (id,project_id,root_id,relative_path,absolute_path,file_name,ext,
              manual_kind,last_seen_at,first_seen_at,updated_at)
             VALUES ('file-local',?1,'root-local','draft.md',?2,'draft.md','md','chapter',?3,?3,?3)",
            rusqlite::params![project,absolute,now],
        )?;
        c.execute(
            "INSERT INTO novel_chapter_source_provenance
             (id,project_id,chapter_id,source_label,source_file_id,relative_path,source_file_name,
              section_key,last_imported_source_hash,last_synced_chapter_hash,imported_at,created_at,updated_at)
             VALUES ('prov-local',?1,?2,?3,'file-local','draft.md','draft.md','section-local',
               ?4,?4,?5,?5,?5)",
            rusqlite::params![project,chapter,path,input.base_sha256,now],
        )?;
        // v175：提交所有权只留本机（靠侧车回滚）；收件行可移植，靠预备份回填。
        c.execute(
            "INSERT INTO novel_mobile_intake
             (id,kind,snapshot_hash,project_id,chapter_id,excerpt_text,
              client_saved_at,client_sent_at,received_at)
             VALUES ('intake-local','excerpt','h',?1,?2,'灯塔眨了三下',1,2,?3)",
            rusqlite::params![project,chapter,now],
        )?;
        c.execute(
            "INSERT INTO novel_mobile_submission_owners
             (submission_kind,submission_id,device_id,payload_hash,accepted_at)
             VALUES ('excerpt','intake-local','OWNER_DEVICE_ROLLBACK_ONLY','h',?1)",
            rusqlite::params![now],
        )?;
        Ok(())
    }).unwrap();

    let result = restore_bundle(
        &target_root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_after_db_commit: true,
            ..Default::default()
        }),
    );
    // The restore must fail; the rollback itself must have succeeded.
    assert!(result.is_err());
    assert_eq!(
        read_journal_state(&target_root),
        Some(RestoreState::RolledBack)
    );
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(task_title(&db, "src-task").is_none());
    assert_eq!(
        workspace::novel_chapter_get_impl(&db, &chapter)
            .unwrap()
            .content,
        "正式正文",
    );
    db.with_read(|c| {
        let check: (String,i64,i64,i64,f64) = c.query_row(
            "SELECT content,sequence,selection_start,selection_end,scroll_top
             FROM novel_manuscript_recovery_drafts WHERE id=?1 AND project_id=?2 AND chapter_id=?3",
            rusqlite::params![input.id, project, chapter],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )?;
        assert_eq!(check, (input.content.clone(),7,1,3,23.0));
        let root: String = c.query_row(
            "SELECT folder_path FROM novel_source_root_settings WHERE id='root-local' AND project_id=?1",
            [&project], |r| r.get(0),
        )?;
        let provenance: String = c.query_row(
            "SELECT source_label FROM novel_chapter_source_provenance WHERE id='prov-local' AND project_id=?1",
            [&project], |r| r.get(0),
        )?;
        let manual: String = c.query_row(
            "SELECT manual_kind FROM novel_source_files WHERE id='file-local' AND project_id=?1",
            [&project], |r| r.get(0),
        )?;
        assert_eq!(root, path);
        assert_eq!(provenance, path);
        assert_eq!(manual,"chapter");
        let owner: String = c.query_row(
            "SELECT device_id FROM novel_mobile_submission_owners
             WHERE submission_kind='excerpt' AND submission_id='intake-local'",
            [], |r| r.get(0),
        )?;
        let intake: String = c.query_row(
            "SELECT excerpt_text FROM novel_mobile_intake WHERE id='intake-local'",
            [], |r| r.get(0),
        )?;
        assert_eq!(owner, "OWNER_DEVICE_ROLLBACK_ONLY");
        assert_eq!(intake, "灯塔眨了三下");
        assert_eq!(c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get::<_,i64>(0))?, 0);
        Ok(())
    }).unwrap();
    let restored_annotation_revision = db.with_read(|c| {
        let (deleted, revision, raw): (bool, i64, String) = c.query_row(
            "SELECT deleted,revision,fields_json FROM novel_annotations WHERE id=?1",
            [&annotation_op.id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))
        )?;
        assert!(!deleted);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&raw).unwrap()["note"], "本机批注");
        let owner: String = c.query_row("SELECT device_id FROM novel_annotation_receipts WHERE op_id=?1",
            [&annotation_op.op_id], |row| row.get(0))?;
        assert_eq!(owner, annotation_device);
        Ok(revision)
    }).unwrap();
    let replay = crate::mobile_sync::sync::apply_push(&db, annotation_device, &[annotation_op.clone()]).unwrap();
    assert_eq!(replay.ack, vec![annotation_op.op_id.clone()]);
    assert!(replay.conflicts.is_empty());
    db.with_read(|c| {
        let current: i64 = c.query_row("SELECT revision FROM novel_annotations WHERE id=?1", [&annotation_op.id], |row| row.get(0))?;
        assert_eq!(current, restored_annotation_revision, "回滚后重试仅回执，不重复修改批注");
        Ok(())
    }).unwrap();
    let journal = read_journal(&target_root).unwrap().unwrap();
    let before = std::fs::read_to_string(journal.pre_backup.unwrap()).unwrap();
    assert!(!before.contains(annotation_device), "portable rollback bundle must omit annotation receipt owner");
    assert!(
        !before.contains(&input.content),
        "portable rollback bundle must still omit private draft text"
    );
    assert!(
        !before.contains("local-synthetic-novel-source"),
        "portable rollback bundle must omit local source root"
    );
    assert!(
        !before.contains("OWNER_DEVICE_ROLLBACK_ONLY"),
        "portable rollback bundle must omit submission owners"
    );
}

#[test]
fn failed_import_restores_authenticated_annotation_history_without_foreign_tombstones() {
    use crate::commands::project_workspace as workspace;
    use crate::mobile_sync::{authenticate_device,authenticate_sync_device,complete_pairing,revoke_device,MobileSyncState,PairOutcome,PairRequest,sync::{apply_push,apply_push_with_remote_permit,pull_with_entities,pull_with_remote_permit,permit_rejection,PermitRejection,SyncOp}};
    use serde_json::{json,Value};
    fn seed_annotations(db:&Db, name:&str, note:&str, device:&str)->(SyncOp,SyncOp) {
        let project=workspace::workspace_project_save_impl(db,None,name.into(),"novel".into(),None,None,None).unwrap().id;
        let chapter=workspace::novel_chapter_save_impl(db,None,project.clone(),None,"chapter".into(),None).unwrap().id;
        workspace::novel_chapter_save_content_impl(db,&chapter,"synthetic original".into()).unwrap();
        let op=||SyncOp{id:uuid::Uuid::new_v4().to_string(),op_id:uuid::Uuid::new_v4().to_string(),entity:"novel_annotation".into(),base_rev:0,deleted:false,base_fields:Default::default(),patch:json!({"projectId":project,"chapterId":chapter,"paragraphIndex":0,"excerpt":"synthetic original","note":note,"anchorHash":null,"chapterHash":null,"timestamp":1}).as_object().unwrap().clone()};
        let alive=op(); let dead=op();
        assert_eq!(apply_push(db,device,&[alive.clone(),dead.clone()]).unwrap().ack.len(),2);
        let mut deletion=dead.clone(); deletion.op_id=uuid::Uuid::new_v4().to_string(); deletion.deleted=true;
        deletion.base_rev=db.with_read(|c|Ok(c.query_row("SELECT revision FROM novel_annotations WHERE id=?1",[&dead.id],|r|r.get(0))?)).unwrap();
        assert_eq!(apply_push(db,device,&[deletion]).unwrap().ack.len(),1);
        (alive,dead)
    }
    fn pair(db:&Db,state:&MobileSyncState,code:&str,name:&str)->PairOutcome {
        state.start_session_for_test(code);
        complete_pairing(db,state,PairRequest{code:code.into(),device_name:name.into(),platform:"android".into(),device_uid:uuid::Uuid::new_v4().to_string()},Some("127.0.0.1".into())).unwrap()
    }
    let source_db=memdb();
    let (foreign,foreign_dead)=seed_annotations(&source_db,"foreign novel","FOREIGN_FAILED_IMPORT_NOTE_ONLY","desktop:local");
    let source_root=temp_dir("annotation-foreign-source"); let source=source_root.join("source.jsonl");
    backup::write_bundle(&source_db,BackupSources::default(),&source,BackupKind::Full).unwrap();
    let db=make_target_db(); let root=temp_dir("annotation-auth-rollback");
    db.set_setting("mobile_sync_enabled",json!(true)).unwrap();
    let state=MobileSyncState::new(&db,root.join("mobile_files"));
    let paired=pair(&db,&state,"135790","original paired device");
    let revoked=pair(&db,&state,"246801","original revoked device");
    assert!(revoke_device(&db,&revoked.device_id).unwrap());
    let owner=authenticate_device(&db,&paired.token,None).unwrap().unwrap();
    assert_eq!(owner.id,paired.device_id);
    let (alive,dead)=seed_annotations(&db,"original novel","ORIGINAL_LOCAL_NOTE_ONLY",&owner.id);
    let original_rows=db.with_read(|c| {
        let mut stmt=c.prepare("SELECT id,fields_json,deleted,revision FROM novel_annotations ORDER BY id")?;
        let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,bool>(2)?,r.get::<_,i64>(3)?)))?.collect::<Result<Vec<_>,_>>()?;
        Ok(rows)
    }).unwrap();
    let task_base:i64=db.with_read(|c|Ok(c.query_row("SELECT MAX(seq) FROM sync_changes WHERE entity='task' AND id='orig-task'",[],|r|r.get(0))?)).unwrap();
    let generic=SyncOp{id:"orig-task".into(),op_id:uuid::Uuid::new_v4().to_string(),entity:"task".into(),base_rev:task_base,deleted:false,base_fields:Default::default(),patch:json!({"title":"paired edit"}).as_object().unwrap().clone()};
    assert_eq!(apply_push(&db,&owner.id,&[generic.clone()]).unwrap().ack.len(),1);
    let old_cursor:i64=db.with_read(|c|Ok(c.query_row("SELECT MAX(seq) FROM sync_changes",[],|r|r.get(0))?)).unwrap();
    let in_flight=authenticate_sync_device(&db,&paired.token,None).unwrap().unwrap();
    let result=restore_bundle(&root,&db,&source,&restore_opts(RestoreFaults{fail_after_db_commit:true,..Default::default()}));
    assert!(result.is_err()); assert_eq!(read_journal_state(&root),Some(RestoreState::RolledBack));
    let authenticated=authenticate_device(&db,&paired.token,None).unwrap().expect("original bearer must remain paired after failure rollback");
    assert_eq!(authenticated.id,owner.id); assert!(authenticate_device(&db,&revoked.token,None).unwrap().is_none());
    // Failed restore keeps the original token, but cannot revive an already
    // authenticated request or let it read current data/ack an old operation.
    assert!(matches!(pull_with_remote_permit(&db,old_cursor,500,None,&["novel_annotation".into()],&in_flight),Err(ref e) if matches!(permit_rejection(e),Some(PermitRejection::Retry))));
    assert!(matches!(apply_push_with_remote_permit(&db,&[alive.clone(),generic.clone()],None,&in_flight),Err(ref e) if matches!(permit_rejection(e),Some(PermitRejection::Retry))));
    let fresh_permit=authenticate_sync_device(&db,&paired.token,None).unwrap().unwrap();
    let fresh_page=pull_with_remote_permit(&db,old_cursor,500,None,&["novel_annotation".into()],&fresh_permit).unwrap();
    assert!(fresh_page.changes.iter().any(|c|c.id==alive.id&&!c.deleted));

    db.with_read(|c| {
        let mut stmt=c.prepare("SELECT id,fields_json,deleted,revision FROM novel_annotations ORDER BY id")?;
        let current=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,bool>(2)?,r.get::<_,i64>(3)?)))?.collect::<Result<Vec<_>,_>>()?;
        assert_eq!(current.len(),2);
        for (old,new) in original_rows.iter().zip(&current) {
            assert_eq!((&old.0,&old.1,old.2),(&new.0,&new.1,new.2)); assert!(new.3>old_cursor);
        }
        for id in [&foreign.id,&foreign_dead.id] {
            assert_eq!(c.query_row("SELECT COUNT(*) FROM novel_annotations WHERE id=?1",[id],|r|r.get::<_,i64>(0))?,0);
            assert_eq!(c.query_row("SELECT COUNT(*) FROM sync_changes WHERE entity='novel_annotation' AND id=?1",[id],|r|r.get::<_,i64>(0))?,0);
        }
        assert_eq!(c.query_row("SELECT COUNT(*) FROM sync_ops WHERE op_id=?1 AND device_id=?2",rusqlite::params![generic.op_id,owner.id],|r|r.get::<_,i64>(0))?,1);
        Ok(())
    }).unwrap();
    let page=pull_with_entities(&db,old_cursor,500,None,&["novel_annotation".into()]).unwrap();
    assert!(page.changes.iter().any(|c|c.id==alive.id&&!c.deleted)); assert!(page.changes.iter().any(|c|c.id==dead.id&&c.deleted));
    assert!(!serde_json::to_string(&page).unwrap().contains("FOREIGN_FAILED_IMPORT_NOTE_ONLY"));
    assert!(page.changes.iter().all(|c|c.entity!="novel_annotation"||c.id==alive.id||c.id==dead.id));
    let before_replay:i64=db.with_read(|c|Ok(c.query_row("SELECT MAX(seq) FROM sync_changes",[],|r|r.get(0))?)).unwrap();
    assert_eq!(apply_push_with_remote_permit(&db,&[alive.clone(),generic.clone()],None,&fresh_permit).unwrap().ack.len(),2);
    assert_eq!(db.with_read(|c|Ok(c.query_row("SELECT MAX(seq) FROM sync_changes",[],|r|r.get::<_,i64>(0))?)).unwrap(),before_replay);
    let mut stale=alive.clone(); stale.op_id=uuid::Uuid::new_v4().to_string(); stale.base_rev=original_rows.iter().find(|v|v.0==alive.id).unwrap().3;
    stale.patch.insert("note".into(),json!("stale edit must conflict"));
    assert_eq!(apply_push(&db,&authenticated.id,&[stale]).unwrap().conflicts[0].reason,"stale_revision");
    let after=root.join("after-rollback.jsonl"); backup::write_bundle(&db,BackupSources::default(),&after,BackupKind::Full).unwrap();
    let portable=std::fs::read_to_string(&after).unwrap();
    let pre=std::fs::read_to_string(read_journal(&root).unwrap().unwrap().pre_backup.unwrap()).unwrap();
    for text in [&portable,&pre] {
        assert!(!text.contains(&paired.token)); assert!(!text.contains(&crate::mobile_sync::hash_token(&paired.token)));
        // Audit history may contain a non-secret device UUID, but credentials
        // and operation owner rows must never be part of the portable snapshot.
        let footer:Value=serde_json::from_str(text.lines().last().unwrap()).unwrap();
        for table in ["mobile_devices","sync_ops","novel_annotation_receipts"] {
            assert_eq!(footer["counts"][table].as_u64(),Some(0));
        }
        assert!(!text.contains("FOREIGN_FAILED_IMPORT_NOTE_ONLY"));
    }
    assert!(portable.contains("ORIGINAL_LOCAL_NOTE_ONLY"));
    // Successful portable restore still revokes local pairing and does not import foreign owners.
    let result=restore_bundle(&root,&db,&source,&restore_opts(RestoreFaults::default())).unwrap();
    assert_eq!(result.state,RestoreState::Completed);
    assert!(authenticate_device(&db,&paired.token,None).unwrap().is_none());
    assert!(matches!(pull_with_remote_permit(&db,old_cursor,500,None,&["novel_annotation".into()],&fresh_permit),Err(ref e) if matches!(permit_rejection(e),Some(PermitRejection::Unauthorized))));
    assert!(matches!(apply_push_with_remote_permit(&db,&[alive.clone(),generic.clone()],None,&fresh_permit),Err(ref e) if matches!(permit_rejection(e),Some(PermitRejection::Unauthorized))));
    db.with_read(|c| {
        let (deleted,raw):(bool,String)=c.query_row("SELECT deleted,fields_json FROM novel_annotations WHERE id=?1",[&foreign.id],|r|Ok((r.get(0)?,r.get(1)?)))?;
        assert!(!deleted); assert_eq!(serde_json::from_str::<Value>(&raw).unwrap()["note"],"FOREIGN_FAILED_IMPORT_NOTE_ONLY");
        assert!(c.query_row("SELECT deleted FROM novel_annotations WHERE id=?1",[&alive.id],|r|r.get::<_,bool>(0))?);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM novel_annotation_receipts",[],|r|r.get::<_,i64>(0))?,0);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM sync_ops",[],|r|r.get::<_,i64>(0))?,0);
        Ok(())
    }).unwrap();
}

struct MergedProvenanceRollbackFixture {
    db: Db,
    root: PathBuf,
    project: String,
    target: String,
    source: String,
}

fn merged_provenance_rollback_fixture() -> MergedProvenanceRollbackFixture {
    use crate::commands::project_workspace::chapter_merge::{
        novel_chapter_merge_apply_impl, novel_chapter_merge_preview_impl, NovelChapterMergeInput,
    };
    use crate::commands::{
        novel_manuscript_recovery::{store, RecoveryWrite},
        project_workspace as workspace,
    };
    let root = temp_dir("merged-provenance-rollback");
    let db = make_target_db();
    let project = workspace::workspace_project_save_impl(
        &db,
        None,
        "合章回滚测试作品".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let mut ids = Vec::new();
    for (index, (tag, body)) in [
        ("target", "保留章原稿"),
        ("source", "来源章原稿"),
        ("ordinary", "独立章原稿"),
    ]
    .into_iter()
    .enumerate()
    {
        let chapter = workspace::novel_chapter_save_impl(
            &db,
            None,
            project.clone(),
            None,
            format!("测试章-{tag}"),
            Some(index as i64),
        )
        .unwrap()
        .id;
        workspace::novel_chapter_save_content_impl(&db, &chapter, body.into()).unwrap();
        let folder = root.join(format!("FROZEN_ROLLBACK_ROOT_ONLY_{tag}"));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("draft.md");
        std::fs::write(&file, body).unwrap();
        let label = folder.to_string_lossy().into_owned();
        let absolute = file.to_string_lossy().into_owned();
        let root_id = format!("merged-root-{tag}");
        let file_id = format!("merged-file-{tag}");
        let provenance_id = format!("merged-prov-{tag}");
        let hash = workspace::content_sha256(body);
        let now = now_iso();
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO novel_source_root_settings
                 (id,project_id,folder_path,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?4)",
                rusqlite::params![root_id, project, label, now],
            )?;
            conn.execute(
                "INSERT INTO novel_source_files
                 (id,project_id,root_id,relative_path,absolute_path,file_name,ext,manual_kind,
                  content_hash,last_seen_at,first_seen_at,updated_at)
                 VALUES (?1,?2,?3,'draft.md',?4,'draft.md','md','chapter',?5,?6,?6,?6)",
                rusqlite::params![file_id, project, root_id, absolute, hash, now],
            )?;
            conn.execute(
                "INSERT INTO novel_chapter_source_provenance
                 (id,project_id,chapter_id,source_label,source_file_id,relative_path,source_file_name,
                  section_key,last_imported_source_hash,last_synced_chapter_hash,imported_at,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5,'draft.md','draft.md','body',?6,?6,?7,?7,?7)",
                rusqlite::params![provenance_id, project, chapter, label, file_id, hash, now],
            )?;
            Ok(())
        }).unwrap();
        ids.push(chapter);
    }
    let target = ids[0].clone();
    let source = ids[1].clone();
    let input = NovelChapterMergeInput {
        target_chapter_id: target.clone(),
        source_chapter_id: source.clone(),
    };
    let preview = novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    novel_chapter_merge_apply_impl(&db, &project, input, &preview.preview_hash).unwrap();
    let combined = workspace::novel_chapter_get_impl(&db, &target)
        .unwrap()
        .content;
    assert_eq!(combined, "保留章原稿\n\n来源章原稿");
    assert_eq!(
        workspace::novel_chapter_get_impl(&db, &source)
            .unwrap()
            .content,
        "来源章原稿"
    );
    // Real post-merge recovery checkpoint on the surviving (active) chapter.
    let input = RecoveryWrite {
        project_id: project.clone(),
        chapter_id: target.clone(),
        id: uuid::Uuid::new_v4().to_string(),
        sequence: 11,
        base_sha256: workspace::content_sha256(&combined),
        content: "PRIVATE_MERGED_RECOVERY_CHECKPOINT_ONLY".into(),
        selection_start: 1,
        selection_end: 4,
        scroll_top: 31.0,
    };
    db.with_transaction(|conn| {
        store::write_in_conn(conn, &input)?;
        Ok(())
    })
    .unwrap();
    MergedProvenanceRollbackFixture {
        db,
        root,
        project,
        target,
        source,
    }
}

/// The original immutable history identities and real local-only rows, not just counts.
fn merged_provenance_state(db: &Db, project: &str) -> Value {
    db.with_read(|conn| {
        let rows = |sql: &str| -> AppResult<Vec<Value>> {
            let mut query = conn.prepare(sql)?;
            let mut out = Vec::new();
            for value in query.query_map([project], |row| row.get::<_, String>(0))? {
                out.push(serde_json::from_str(&value?)?);
            }
            Ok(out)
        };
        Ok(json!({
            "chapters": rows("SELECT json_object('id',id,'title',title,'content',content,'wordCount',word_count)
                 FROM novel_chapters WHERE project_id=?1 ORDER BY id")?,
            "active": rows("SELECT json_object('id',id) FROM novel_active_chapters WHERE project_id=?1 ORDER BY id")?,
            "revisions": rows("SELECT json_object('id',id,'chapter',chapter_id,'revisionNo',revision_no,'content',content,
                 'hash',content_sha256,'source',source,'note',note,'createdAt',created_at)
                 FROM novel_manuscript_revisions WHERE project_id=?1 ORDER BY chapter_id,revision_no")?,
            "merges": rows("SELECT json_object('id',id,'source',source_chapter_id,'target',target_chapter_id,
                 'sourceBefore',source_before_revision_id,'targetBefore',target_before_revision_id,
                 'targetAfter',target_after_revision_id,'separator',separator,'createdAt',created_at)
                 FROM novel_chapter_merges WHERE project_id=?1 ORDER BY id")?,
            "provenance": rows("SELECT json_object('id',id,'chapter',chapter_id,'label',source_label,'fileId',source_file_id,
                 'relativePath',relative_path,'section',section_key,'sourceHash',last_imported_source_hash,
                 'chapterHash',last_synced_chapter_hash,'enabled',sync_enabled,'blockReason',sync_block_reason)
                 FROM novel_chapter_source_provenance WHERE project_id=?1 ORDER BY id")?,
            "roots": rows("SELECT json_object('id',id,'path',folder_path)
                 FROM novel_source_root_settings WHERE project_id=?1 ORDER BY id")?,
            "files": rows("SELECT json_object('id',id,'rootId',root_id,'path',absolute_path,'kind',manual_kind,'hash',content_hash)
                 FROM novel_source_files WHERE project_id=?1 ORDER BY id")?,
            "drafts": rows("SELECT json_object('id',id,'chapter',chapter_id,'sequence',sequence,'base',base_sha256,
                 'hash',content_sha256,'content',content,'start',selection_start,'end',selection_end,
                 'scroll',scroll_top,'cleared',cleared)
                 FROM novel_manuscript_recovery_drafts WHERE project_id=?1 ORDER BY id")?,
        }))
    }).unwrap()
}

fn assert_merged_source_guards(db: &Db, fixture: &MergedProvenanceRollbackFixture) {
    for chapter in [&fixture.target, &fixture.source] {
        // Even a no-op normal update must remain frozen, not merely a changed label.
        let err = db
            .with_transaction(|conn| {
                conn.execute(
                    "UPDATE novel_chapter_source_provenance SET source_label=source_label
                 WHERE project_id=?1 AND chapter_id=?2",
                    rusqlite::params![fixture.project, chapter],
                )?;
                Ok(())
            })
            .unwrap_err();
        assert!(err.to_string().contains("合章来源已停用文件同步"), "{err}");
    }
    assert_eq!(
        db.with_read(|conn| {
            Ok(
                conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap(),
        0
    );
}

#[test]
fn failed_restore_after_commit_rolls_back_frozen_merge_provenance_and_private_checkpoint() {
    let fixture = merged_provenance_rollback_fixture();
    let before = merged_provenance_state(&fixture.db, &fixture.project);
    assert_eq!(before["revisions"].as_array().unwrap().len(), 3);
    assert_eq!(before["merges"].as_array().unwrap().len(), 1);
    assert_eq!(
        before["provenance"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["blockReason"] == "chapter_merge")
            .count(),
        2
    );
    assert_eq!(before["drafts"].as_array().unwrap().len(), 1);
    assert_merged_source_guards(&fixture.db, &fixture);
    let (_, source) = make_source_bundle("merged-provenance-rollback-source", false);
    let outcome = restore_bundle(
        &fixture.root,
        &fixture.db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_after_db_commit: true,
            ..Default::default()
        }),
    );
    assert!(outcome.is_err());
    assert_eq!(
        read_journal_state(&fixture.root),
        Some(RestoreState::RolledBack),
        "a successful pre-backup import alone is not a completed local rollback: {outcome:?}",
    );
    assert_eq!(
        task_title(&fixture.db, "orig-task").as_deref(),
        Some("原任务")
    );
    assert!(task_title(&fixture.db, "src-task").is_none());
    assert_eq!(
        merged_provenance_state(&fixture.db, &fixture.project),
        before
    );
    assert_merged_source_guards(&fixture.db, &fixture);
    let pre = read_journal(&fixture.root)
        .unwrap()
        .unwrap()
        .pre_backup
        .unwrap();
    let portable = std::fs::read_to_string(pre).unwrap();
    assert!(!portable.contains("PRIVATE_MERGED_RECOVERY_CHECKPOINT_ONLY"));
    assert!(!portable.contains("FROZEN_ROLLBACK_ROOT_ONLY_"));
}

#[test]
fn merged_provenance_portable_full_and_quick_restore_detach_labels_keep_history_and_guards() {
    let fixture = merged_provenance_rollback_fixture();
    let before = merged_provenance_state(&fixture.db, &fixture.project);
    let mut expected = before.clone();
    for row in expected["provenance"].as_array_mut().unwrap() {
        row["label"] = json!("");
    }
    expected["roots"] = json!([]);
    expected["files"] = json!([]);
    expected["drafts"] = json!([]);
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let bundle = fixture
            .root
            .join(format!("portable-{}.json", kind.as_str()));
        backup::write_bundle(&fixture.db, BackupSources::default(), &bundle, kind).unwrap();
        let text = std::fs::read_to_string(&bundle).unwrap();
        assert!(!text.contains("PRIVATE_MERGED_RECOVERY_CHECKPOINT_ONLY"));
        assert!(!text.contains("FROZEN_ROLLBACK_ROOT_ONLY_"));
        let target_root = temp_dir("merged-portable-restore");
        let target = memdb();
        let outcome = restore_bundle(
            &target_root,
            &target,
            &bundle,
            &restore_opts(RestoreFaults::default()),
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert_eq!(merged_provenance_state(&target, &fixture.project), expected);
        assert_merged_source_guards(&target, &fixture);
    }
    assert_eq!(
        merged_provenance_state(&fixture.db, &fixture.project),
        before
    );
}

#[test]
fn merged_provenance_rollback_sidecar_identity_mismatch_is_rejected_before_db_replacement_and_retryable(
) {
    let fixture = merged_provenance_rollback_fixture();
    let before = merged_provenance_state(&fixture.db, &fixture.project);
    let (_, source) = make_source_bundle("merged-provenance-retry-source", false);
    // Actual commit followed by a simulated process interruption before files.
    let result = restore_bundle(
        &fixture.root,
        &fixture.db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            crash_after_db_commit: true,
            ..Default::default()
        }),
    );
    assert!(result.is_err());
    assert_eq!(
        task_title(&fixture.db, "src-task").as_deref(),
        Some("来源任务")
    );
    let mut journal = read_journal(&fixture.root).unwrap().unwrap();
    let session = checked_session_dir(&fixture.root, &journal.session_id).unwrap();
    let sidecar = session.join("device-index.sqlite");
    assert!(sidecar.is_file());
    // Simulate a corrupted local rollback sidecar only. Same provenance ID,
    // different project is not permission to restore the original root label.
    {
        let snapshot = rusqlite::Connection::open(&sidecar).unwrap();
        assert_eq!(
            snapshot
                .execute(
                    "UPDATE novel_chapter_source_provenance SET project_id='wrong-project'
             WHERE id='merged-prov-target'",
                    [],
                )
                .unwrap(),
            1
        );
    }
    journal.state = RestoreState::RollbackRequired;
    journal.phase = "rollback_required".into();
    journal.error = Some("测试故障：请求回滚".into());
    write_journal(&fixture.root, &mut journal).unwrap();
    let retry = recover_pending(&fixture.root, &fixture.db);
    assert!(retry.is_err());
    assert_eq!(
        read_journal_state(&fixture.root),
        Some(RestoreState::FailedUnrecovered)
    );
    // A mismatched sidecar must fail before the old portable business rows
    // replace today's database. The retry evidence stays available.
    assert_eq!(
        task_title(&fixture.db, "src-task").as_deref(),
        Some("来源任务")
    );
    assert!(task_title(&fixture.db, "orig-task").is_none());
    assert!(sidecar.is_file());
    assert!(Path::new(journal.pre_backup.as_deref().unwrap()).is_file());
    {
        let snapshot = rusqlite::Connection::open(&sidecar).unwrap();
        assert_eq!(
            snapshot
                .execute(
                    "UPDATE novel_chapter_source_provenance SET project_id=?1
             WHERE id='merged-prov-target'",
                    [&fixture.project],
                )
                .unwrap(),
            1
        );
    }
    let recovered = recover_pending(&fixture.root, &fixture.db)
        .unwrap()
        .unwrap();
    assert_eq!(recovered.state, RestoreState::RolledBack);
    assert_eq!(
        task_title(&fixture.db, "orig-task").as_deref(),
        Some("原任务")
    );
    assert_eq!(
        merged_provenance_state(&fixture.db, &fixture.project),
        before
    );
    assert_merged_source_guards(&fixture.db, &fixture);
}

fn start_merged_rollback_after_commit(
    fixture: &MergedProvenanceRollbackFixture,
    tag: &str,
) -> (RestoreJournal, PathBuf) {
    let (_, source) = make_source_bundle(tag, false);
    let result = restore_bundle(
        &fixture.root,
        &fixture.db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            crash_after_db_commit: true,
            ..Default::default()
        }),
    );
    assert!(result.is_err());
    assert_eq!(
        task_title(&fixture.db, "src-task").as_deref(),
        Some("来源任务")
    );
    assert!(task_title(&fixture.db, "orig-task").is_none());
    let mut journal = read_journal(&fixture.root).unwrap().unwrap();
    let session = checked_session_dir(&fixture.root, &journal.session_id).unwrap();
    assert!(session.join("device-index.sqlite").is_file());
    assert!(session.join("capability_skill_files.jsonl").is_file());
    journal.state = RestoreState::RollbackRequired;
    journal.phase = "rollback_required".into();
    journal.error = Some("测试故障：请求完整回滚".into());
    write_journal(&fixture.root, &mut journal).unwrap();
    (journal, session)
}

#[test]
fn malformed_local_draft_sidecar_rolls_back_portable_replacement_and_can_retry() {
    let fixture = merged_provenance_rollback_fixture();
    let before = merged_provenance_state(&fixture.db, &fixture.project);
    let draft_id = before["drafts"][0]["id"].as_str().unwrap().to_owned();
    let (journal, session) =
        start_merged_rollback_after_commit(&fixture, "merged-sidecar-fk-failure");
    let sidecar = session.join("device-index.sqlite");
    let epoch = fixture
        .db
        .get_setting_raw(backup::NOVEL_PREVIEW_EPOCH_KEY)
        .unwrap();
    // Provenance identities still match; this failure occurs later when the
    // real local-only checkpoint table is inserted into the target database.
    {
        let snapshot = rusqlite::Connection::open(&sidecar).unwrap();
        assert_eq!(
            snapshot
                .execute(
                    "UPDATE novel_manuscript_recovery_drafts
             SET chapter_id='missing-checkpoint-chapter' WHERE id=?1 AND project_id=?2",
                    rusqlite::params![draft_id, fixture.project],
                )
                .unwrap(),
            1
        );
    }
    let retry = recover_pending(&fixture.root, &fixture.db);
    assert!(retry.is_err());
    assert_eq!(
        read_journal_state(&fixture.root),
        Some(RestoreState::FailedUnrecovered)
    );
    assert_eq!(
        task_title(&fixture.db, "src-task").as_deref(),
        Some("来源任务")
    );
    assert!(task_title(&fixture.db, "orig-task").is_none());
    assert_eq!(
        fixture
            .db
            .get_setting_raw(backup::NOVEL_PREVIEW_EPOCH_KEY)
            .unwrap(),
        epoch,
        "failed local index restore must not commit a new restore epoch"
    );
    assert!(sidecar.is_file());
    assert!(Path::new(journal.pre_backup.as_deref().unwrap()).is_file());
    {
        let snapshot = rusqlite::Connection::open(&sidecar).unwrap();
        let retained: String = snapshot
            .query_row(
                "SELECT content FROM novel_manuscript_recovery_drafts WHERE id=?1",
                [&draft_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retained, "PRIVATE_MERGED_RECOVERY_CHECKPOINT_ONLY");
        assert_eq!(
            snapshot
                .execute(
                    "UPDATE novel_manuscript_recovery_drafts SET chapter_id=?1
             WHERE id=?2 AND project_id=?3",
                    rusqlite::params![fixture.target, draft_id, fixture.project],
                )
                .unwrap(),
            1
        );
    }
    let recovered = recover_pending(&fixture.root, &fixture.db)
        .unwrap()
        .unwrap();
    assert_eq!(recovered.state, RestoreState::RolledBack);
    assert_eq!(
        task_title(&fixture.db, "orig-task").as_deref(),
        Some("原任务")
    );
    assert_eq!(
        merged_provenance_state(&fixture.db, &fixture.project),
        before
    );
    assert_merged_source_guards(&fixture.db, &fixture);
}

#[test]
fn missing_skill_index_with_device_snapshot_never_reports_rolled_back_or_deletes_private_draft() {
    let fixture = merged_provenance_rollback_fixture();
    let before = merged_provenance_state(&fixture.db, &fixture.project);
    let draft_id = before["drafts"][0]["id"].as_str().unwrap().to_owned();
    let (journal, session) =
        start_merged_rollback_after_commit(&fixture, "merged-sidecar-missing-index");
    let sidecar = session.join("device-index.sqlite");
    let skill = session.join("capability_skill_files.jsonl");
    let held = session.join("test-held-skill-index.jsonl");
    let epoch = fixture
        .db
        .get_setting_raw(backup::NOVEL_PREVIEW_EPOCH_KEY)
        .unwrap();
    assert!(skill.is_file() && !held.exists());
    // Only rename the independently generated synthetic session file; the
    // device snapshot remains valid and contains the unique unsaved manuscript.
    std::fs::rename(&skill, &held).unwrap();
    let retry = recover_pending(&fixture.root, &fixture.db);
    assert!(
        retry.is_err(),
        "a present device sidecar without its skill index is not a completed rollback"
    );
    assert_eq!(
        read_journal_state(&fixture.root),
        Some(RestoreState::FailedUnrecovered)
    );
    assert_eq!(
        task_title(&fixture.db, "src-task").as_deref(),
        Some("来源任务")
    );
    assert!(task_title(&fixture.db, "orig-task").is_none());
    assert_eq!(
        fixture
            .db
            .get_setting_raw(backup::NOVEL_PREVIEW_EPOCH_KEY)
            .unwrap(),
        epoch
    );
    assert!(sidecar.is_file() && held.is_file());
    assert!(Path::new(journal.pre_backup.as_deref().unwrap()).is_file());
    {
        let snapshot = rusqlite::Connection::open(&sidecar).unwrap();
        let retained: String = snapshot
            .query_row(
                "SELECT content FROM novel_manuscript_recovery_drafts WHERE id=?1",
                [&draft_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retained, "PRIVATE_MERGED_RECOVERY_CHECKPOINT_ONLY");
    }
    std::fs::rename(&held, &skill).unwrap();
    let recovered = recover_pending(&fixture.root, &fixture.db)
        .unwrap()
        .unwrap();
    assert_eq!(recovered.state, RestoreState::RolledBack);
    assert_eq!(
        task_title(&fixture.db, "orig-task").as_deref(),
        Some("原任务")
    );
    assert_eq!(
        merged_provenance_state(&fixture.db, &fixture.project),
        before
    );
    assert_merged_source_guards(&fixture.db, &fixture);
}
