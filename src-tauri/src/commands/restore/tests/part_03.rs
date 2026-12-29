//! 文件工作空间测试分片 03/03。

use super::*;

/// 旧备份没有剪贴板设置键：恢复后必须保留本机的关闭/暂停偏好，
/// 绝不能因为“缺失即默认”把自动记录重新打开。
#[test]
fn old_bundle_without_clipboard_settings_keeps_disabled_and_paused() {
    let (_, source) = make_source_bundle("legacy-settings", false);
    rewrite_bundle(&source.bundle, |values| {
        for value in values.iter_mut() {
            if value.get("record").and_then(|r| r.as_str()) == Some("section")
                && value.get("table").and_then(|t| t.as_str()) == Some("settings")
            {
                if let Some(map) = value.get_mut("value").and_then(|v| v.as_object_mut()) {
                    map.retain(|key, _| !key.starts_with("clipboard_"));
                }
            }
        }
    });
    // 删除设置键后同步完整性行中的 settings 计数（SHA 只覆盖其前面的行）。
    {
        let mut lines = bundle_lines(&source.bundle);
        let footer_index = lines.len() - 1;
        let settings_count = lines[..footer_index]
            .iter()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .find(|value| {
                value.get("record").and_then(|r| r.as_str()) == Some("section")
                    && value.get("table").and_then(|t| t.as_str()) == Some("settings")
            })
            .and_then(|value| {
                value
                    .get("value")
                    .and_then(|v| v.as_object())
                    .map(|m| m.len())
            })
            .unwrap();
        let mut footer: Value = serde_json::from_str(&lines[footer_index]).unwrap();
        footer["counts"]["application_settings"] = json!(settings_count);
        lines[footer_index] = serde_json::to_string(&footer).unwrap();
        write_bundle_lines(&source.bundle, &lines);
    }
    let root = temp_dir("legacy-settings-target");
    let db = make_target_db();
    db.set_setting("clipboard_enabled", json!(false)).unwrap();
    db.set_setting("clipboard_paused", json!(true)).unwrap();

    let outcome = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults::default()),
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    let config = crate::db::Settings::load_clipboard(&db);
    assert!(config.error.is_none());
    assert!(
        !config.settings.clipboard_enabled,
        "旧备份缺失剪贴板设置不得把记录重新打开"
    );
    assert!(
        config.settings.clipboard_paused,
        "旧备份恢复必须保留暂停偏好"
    );
    assert!(!config.capture_allowed());
}

/// 备份里带着「备份那一刻」的剪贴板开关（enabled=true/paused=false），
/// 而用户此刻已经关闭并暂停了记录：恢复必须保留本机当前偏好，
/// 绝不能因为旧备份里的开关值把剪贴板采集重新打开。
#[test]
fn bundle_with_stale_clipboard_switches_keeps_local_preference() {
    let (_, source) = make_source_bundle("stale-settings", false);
    // 全新库默认不采集（clipboard_enabled=false），不能依赖源库默认值伪造「旧备份」；
    // 显式把设置段改回备份时的开启/未暂停状态并重算完整性。
    rewrite_bundle(&source.bundle, |values| {
        for value in values.iter_mut() {
            if value.get("record").and_then(|r| r.as_str()) == Some("section")
                && value.get("table").and_then(|t| t.as_str()) == Some("settings")
            {
                if let Some(settings) = value.get_mut("value").and_then(|v| v.as_object_mut()) {
                    settings.insert("clipboard_enabled".into(), json!(true));
                    settings.insert("clipboard_paused".into(), json!(false));
                }
            }
        }
    });
    // 先确认这份备份确实带着会「打开记录」的旧开关值，否则本用例是空转。
    let bundle_settings = bundle_lines(&source.bundle)
        .iter()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|value| {
            value.get("record").and_then(|r| r.as_str()) == Some("section")
                && value.get("table").and_then(|t| t.as_str()) == Some("settings")
        })
        .and_then(|value| value.get("value").and_then(|v| v.as_object()).cloned())
        .expect("备份必须带设置段");
    assert_eq!(
        bundle_settings
            .get("clipboard_enabled")
            .and_then(|v| v.as_bool()),
        Some(true),
        "备份里必须含开启状态的旧开关值，本用例才有意义"
    );

    let root = temp_dir("stale-settings-target");
    let db = make_target_db();
    db.set_setting("clipboard_enabled", json!(false)).unwrap();
    db.set_setting("clipboard_paused", json!(true)).unwrap();

    let outcome = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults::default()),
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    let config = crate::db::Settings::load_clipboard(&db);
    assert!(config.error.is_none());
    assert!(
        !config.settings.clipboard_enabled,
        "旧备份里的开关值不得把用户已关闭的剪贴板记录重新打开"
    );
    assert!(
        config.settings.clipboard_paused,
        "旧备份里的开关值不得覆盖用户当前的暂停偏好"
    );
    assert!(!config.capture_allowed());
}

/// 导出清理策略是本机文件删除偏好：备份里即使带 auto=true/保留 1 天，
/// 恢复也不得写回，避免旧备份在下次启动删除本机仍需保留的导出包。
#[test]
fn restore_does_not_apply_backup_export_cleanup_policy() {
    let (_, source) = make_source_bundle("export-cleanup-policy", false);
    rewrite_bundle(&source.bundle, |values| {
        for value in values.iter_mut() {
            if value.get("record").and_then(|r| r.as_str()) == Some("section")
                && value.get("table").and_then(|t| t.as_str()) == Some("settings")
            {
                if let Some(settings) = value.get_mut("value").and_then(|v| v.as_object_mut()) {
                    settings.insert("clipboard_export_auto_purge".into(), json!(true));
                    settings.insert("clipboard_export_retention_days".into(), json!(1));
                }
            }
        }
    });

    let root = temp_dir("export-cleanup-policy-target");
    let db = make_target_db();
    db.set_setting("clipboard_export_auto_purge", json!(false))
        .unwrap();
    db.set_setting("clipboard_export_retention_days", json!(30))
        .unwrap();
    let outcome = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults::default()),
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    let settings = crate::db::Settings::load(&db).unwrap();
    assert!(
        !settings.clipboard_export_auto_purge,
        "旧备份不得开启本机自动清理"
    );
    assert_eq!(
        settings.clipboard_export_retention_days, 30,
        "旧备份不得改短本机导出保留窗口"
    );
}

#[test]
fn duplicate_archive_name_is_rejected() {
    let (_, source) = make_source_bundle("dup-archive", false);
    rewrite_bundle(&source.bundle, |values| {
        let first = values
            .iter()
            .find(|v| {
                v.get("record").and_then(|r| r.as_str()) == Some("archive")
                    && v.get("chunk").and_then(|c| c.as_u64()) == Some(0)
            })
            .cloned()
            .unwrap();
        values.push(first);
    });
    let root = temp_dir("dup-archive-target");
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(Default::default()),
    )
    .unwrap_err();
    assert!(err.to_string().contains("重复"), "{}", err);
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
}

#[test]
fn malicious_asset_path_is_rejected() {
    let (_, source) = make_source_bundle("evil-path", false);
    rewrite_bundle(&source.bundle, |values| {
        for value in values.iter_mut() {
            if value.get("record").and_then(|r| r.as_str()) == Some("asset") {
                value["path"] = Value::String("../evil.png".into());
                break;
            }
        }
    });
    let root = temp_dir("evil-path-target");
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(Default::default()),
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("非法") || err.to_string().contains("资产"),
        "{}",
        err
    );
    assert!(!root.join("evil.png").exists());
    assert!(!root.parent().unwrap().join("evil.png").exists());
}

#[test]
fn pre_backup_failure_blocks_restore() {
    let (_, source) = make_source_bundle("pre-fail", false);
    let root = temp_dir("pre-fail-target");
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_pre_backup: true,
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(err.to_string().contains("备份"), "{}", err);
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(marker(&db).is_none());
    assert!(read_journal_state(&root).is_none());
}

#[test]
fn legacy_json_import_creates_recovery_point_and_preserves_modules() {
    let root = temp_dir("legacy-json");
    let db = make_target_db();
    let now = now_iso();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO workspace_snapshots (id,task_id,name,note,source,item_count,created_at,updated_at)
                 VALUES ('ws-keep',NULL,'现场','','manual',0,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    let data = json!({
        "app": "task-dock",
        "version": 2,
        "exported_at": now,
        "tasks": [{
            "id": "json-task", "title": "JSON 任务", "description": "", "priority": 2,
            "status": "pending", "category": "", "tags": "[]", "due_at": null,
            "remind_at": null, "advance_minutes": 0, "recurrence_rule_id": null,
            "created_at": now, "updated_at": now, "completed_at": null
        }],
        "recurrence_rules": [], "task_reminders": [], "task_agent_links": [],
        "task_categories": [], "agent_sources": [], "agent_instances": [],
        "agent_sessions": [], "agent_runs": [], "agent_events": [],
        "notification_history": [], "navigation_targets": [],
        "task_navigation_targets": [], "navigation_log": [],
        "settings": {}
    });
    let source = root.join("legacy.json");
    std::fs::write(&source, serde_json::to_vec(&data).unwrap()).unwrap();
    let outcome = restore_legacy_json(&root, &db, &source, &data).unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    assert!(outcome.extended_preserved);
    assert_eq!(task_title(&db, "json-task").as_deref(), Some("JSON 任务"));
    let keep: i64 = db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT COUNT(*) FROM clipboard_items WHERE id='keep-item'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(keep, 1, "旧 JSON 不得删除剪贴板数据");
    let ws: i64 = db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT COUNT(*) FROM workspace_snapshots WHERE id='ws-keep'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(ws, 1, "旧 JSON 不得删除工作现场");
    assert!(outcome
        .pre_backup
        .as_deref()
        .map(Path::new)
        .map(|p| p.exists())
        .unwrap_or(false));
    assert!(marker(&db).is_none());
    assert!(read_journal_state(&root).is_none());
}

#[test]
fn data_only_read_does_not_materialize_files() {
    let (_, source) = make_source_bundle("data-only", false);
    let rows_dir = temp_dir("data-only-rows");
    let read = backup::read_bundle_data_only(&source.bundle, &rows_dir).unwrap();
    assert_eq!(read.assets.len(), 2);
    assert!(read.assets.iter().all(|a| a.path.as_os_str().is_empty()));
    assert_eq!(read.archives.len(), 2);
    assert!(read.archives.iter().all(|a| a.path.as_os_str().is_empty()));
    // 表行落到 rows_dir，内存 data 只保留元信息。
    assert!(read.data.get("tasks").is_none());
    let mut tasks = 0usize;
    backup::for_each_spilled_row(&read.rows_dir, "tasks", |_, row| {
        assert_eq!(row["id"], "src-task");
        tasks += 1;
        Ok(())
    })
    .unwrap();
    assert_eq!(tasks, 1);
    let _ = std::fs::remove_dir_all(&rows_dir);
}

#[test]
fn journal_with_traversal_session_id_is_rejected() {
    let root = guard_root("sid");
    let mut journal = guard_journal(&root, root.join("clipboard").join("images").join("a.png"));
    journal.session_id = r"..\..\victim".into();
    std::fs::write(
        root.join("restore").join("journal.json"),
        serde_json::to_vec(&journal).unwrap(),
    )
    .unwrap();
    let error = read_journal(&root).unwrap_err().to_string();
    assert!(error.contains("会话标识非法"), "{error}");
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn cleanup_session_refuses_path_traversal() {
    let base = std::env::temp_dir().join(format!("td-restore-clean-{}", uuid::Uuid::new_v4()));
    let data = base.join("data");
    std::fs::create_dir_all(data.join("restore").join("sessions")).unwrap();
    let victim = base.join("victim");
    std::fs::create_dir_all(&victim).unwrap();
    std::fs::write(victim.join("keep.txt"), b"keep").unwrap();

    cleanup_session(&data, r"..\..\victim");
    cleanup_session(&data, "..");
    cleanup_session(&data, r"C:\Windows");

    assert!(
        victim.join("keep.txt").exists(),
        "越界会话标识不得触发递归删除"
    );
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn journal_with_out_of_tree_dest_is_rejected() {
    let root = guard_root("dest");
    let victim = std::env::temp_dir().join(format!("td-restore-victim-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&victim).unwrap();
    let journal = guard_journal(&root, victim.join("evil.txt"));
    let error = validate_journal_paths(&root, &journal)
        .unwrap_err()
        .to_string();
    assert!(error.contains("目标文件越界"), "{error}");
    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&victim);
}

#[test]
fn journal_with_in_tree_paths_is_accepted() {
    let root = guard_root("ok");
    let journal = guard_journal(&root, root.join("clipboard").join("images").join("a.png"));
    assert!(validate_journal_paths(&root, &journal).is_ok());
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn restore_physical_guard_checks_existing_and_missing_paths() {
    let root = guard_root("physical");
    let managed = root.join("clipboard");
    std::fs::create_dir_all(&managed).unwrap();
    let file = managed.join("ordinary.txt");
    std::fs::write(&file, b"ordinary").unwrap();
    assert!(ensure_within(&root, &file, &managed, "test").is_ok());
    assert!(ensure_within(&root, &managed.join("missing").join("leaf.txt"), &managed, "test").is_ok());
    assert!(ensure_within(&root, &managed.join("..").join("clipboard").join("ordinary.txt"), &managed, "test").is_err());
    assert!(ensure_within(&root, Path::new("relative.txt"), &managed, "test").is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"ordinary");
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn restore_physical_guard_checks_leaf_and_operation_parent() {
    let root = guard_root("physical-pair");
    let trusted = root.join("clipboard");
    let elsewhere = root.join("unrelated");
    std::fs::create_dir_all(&trusted).unwrap();
    std::fs::create_dir_all(&elsewhere).unwrap();
    let target = trusted.join("item.txt");
    let accepted = physical_pair_within(&target, &trusted, |p| Ok(p.to_path_buf())).unwrap();
    assert!(accepted);
    // Deterministic resolver fixture. No system links, permissions or external files are used.
    let parent_mismatch = physical_pair_within(&target, &trusted, |p| {
        Ok(if p == target { target.clone() } else { elsewhere.clone() })
    }).unwrap();
    assert!(!parent_mismatch);
    let leaf_mismatch = physical_pair_within(&target, &trusted, |p| {
        Ok(if p == target { elsewhere.join("item.txt") } else { trusted.clone() })
    }).unwrap();
    assert!(!leaf_mismatch);
    let prefix_mismatch = physical_pair_within(&target, &trusted, |p| {
        let sibling = root.join("clipboard-other");
        Ok(if p == target { sibling.join("item.txt") } else { sibling })
    }).unwrap();
    assert!(!prefix_mismatch);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn restore_managed_paths_reject_wrong_file_types() {
    let root = guard_root("managed-types");
    let clipboard = root.join("clipboard");
    std::fs::write(&clipboard, b"keep").unwrap();
    assert!(ensure_managed_directory(&root, &clipboard).is_err());
    assert!(ensure_managed_file(&root, &root.join("restore")).is_err());
    assert_eq!(std::fs::read(&clipboard).unwrap(), b"keep");
    let _ = std::fs::remove_dir_all(&root);
}
