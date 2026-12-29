//! 备份测试分片 05/06。

use super::*;

fn sealed_bundle_restores_into_encrypted_target_with_local_reencryption() {
    let dir = temp_dir("sealed-encrypted-target");
    let root = dir.join("clipboard");
    let db = memdb();
    seed_clipboard(&db, &root);
    db.with_conn(|c| {
        c.execute(
            "UPDATE clipboard_items SET text='PLAIN-RESTORE', preview='preview-restore', \
                 title='title-restore', source_app='app-restore', source_title='window-restore', \
                 file_paths='[\"C:/a.txt\"]' WHERE id='i1'",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let target = dir.join("portable.json");
    write_bundle_sealed(
        &db,
        BackupSources {
            archive_dir: None,
            clipboard_dir: Some(&root),
            shelf_dir: None,
            data_dir: None,
        },
        &target,
        BackupKind::Full,
        "correct horse battery",
    )
    .unwrap();

    let dest = memdb();
    dest.set_setting("clipboard_encrypt_history", serde_json::json!(true))
        .unwrap();
    let mut read = read_bundle_with_secret(
        &target,
        &dir.join("dest-read"),
        Some("correct horse battery"),
    )
    .unwrap();
    assert!(read.clipboard_sealed, "密封备份必须被识别为 sealed");
    assert_eq!(
        bundle_meta(&target).unwrap()["clipboard_migration_required"],
        false
    );
    normalize_clipboard_for_restore(&dest, &mut read).unwrap();

    // 1) 暂存行已按目标机 CEK 重加密，且解密回原文
    let rows = spilled_rows(&read, "clipboard_items");
    let stored = rows[0]["text"].as_str().unwrap();
    assert!(secure::is_encrypted_field(stored), "恢复暂存行必须已加密");
    assert_eq!(
        secure::decrypt_if_encrypted(&secure::item_field_aad("i1", "text"), stored).unwrap(),
        "PLAIN-RESTORE"
    );
    for (field, plain) in [
        ("preview", "preview-restore"),
        ("title", "title-restore"),
        ("source_app", "app-restore"),
        ("source_title", "window-restore"),
        ("file_paths", "[\"C:/a.txt\"]"),
    ] {
        let stored = rows[0][field].as_str().unwrap();
        assert!(
            secure::is_encrypted_field(stored),
            "恢复暂存行的 {field} 必须已加密"
        );
        assert_eq!(
            secure::decrypt_if_encrypted(&secure::item_field_aad("i1", field), stored).unwrap(),
            plain
        );
    }
    // 2) 暂存图片已重写为目标机容器，字节可解密回原图
    let image = read
        .assets
        .iter()
        .find(|a| a.rel == "images/i1.png")
        .unwrap();
    let bytes = std::fs::read(&image.path).unwrap();
    assert!(secure::is_encrypted_blob(&bytes), "恢复暂存图片必须已加密");
    let plain =
        secure::decrypt_blob_if_encrypted(&secure::item_asset_aad("i1", "image"), &bytes).unwrap();
    assert_eq!(&plain[..], b"\x89PNG\r\n\x1a\nimage-bytes-12345");

    // 3) 导入目标库后字段保持密文，读取侧可解
    import_read(&dest, &read).unwrap();
    for (field, plain) in [
        ("text", "PLAIN-RESTORE"),
        ("preview", "preview-restore"),
        ("title", "title-restore"),
        ("source_app", "app-restore"),
        ("source_title", "window-restore"),
        ("file_paths", "[\"C:/a.txt\"]"),
    ] {
        let stored: String = dest
            .with_conn(|c| {
                c.query_row(
                    &format!("SELECT {field} FROM clipboard_items WHERE id='i1'"),
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert!(
            secure::is_encrypted_field(&stored),
            "{field} 导入后必须保持密文"
        );
        assert_eq!(
            secure::decrypt_if_encrypted(&secure::item_field_aad("i1", field), &stored).unwrap(),
            plain
        );
    }
    let restored_root = dir.join("clipboard-restored");
    assert_eq!(commit_assets(&read.assets, &restored_root).unwrap(), 2);
    let restored = std::fs::read(restored_root.join("images/i1.png")).unwrap();
    assert!(secure::is_encrypted_blob(&restored));
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn unsealed_legacy_bundle_is_migrated_into_encrypted_target() {
    let dir = temp_dir("legacy-plain-encrypted-target");
    let root = dir.join("clipboard");
    let db = memdb();
    seed_clipboard(&db, &root);
    db.with_conn(|c| {
        c.execute(
            "UPDATE clipboard_items SET text='LEGACY-BODY', preview='legacy-preview', \
                 title='legacy-title', source_app='legacy-app', source_title='legacy-window', \
                 file_paths='[\"C:/legacy.txt\"]' WHERE id='i1'",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let source = dir.join("legacy-plain.json");
    write_bundle(
        &db,
        BackupSources {
            archive_dir: None,
            clipboard_dir: Some(&root),
            shelf_dir: None,
            data_dir: None,
        },
        &source,
        BackupKind::Full,
    )
    .unwrap();
    let meta = bundle_meta(&source).unwrap();
    assert_eq!(meta["clipboard_sealed"], false);
    assert_eq!(meta["clipboard_migration_required"], true);

    let dest = memdb();
    dest.set_setting("clipboard_encrypt_history", serde_json::json!(true))
        .unwrap();
    let mut read = read_bundle(&source, &dir.join("dest-read")).unwrap();
    assert!(!read.clipboard_sealed, "旧包必须被识别为未密封");

    // 旧明文包导入加密目标：正文与图片在提交前完成一次性迁移。
    let report = normalize_clipboard_for_restore(&dest, &mut read).unwrap();
    assert!(report.encrypted);
    assert_eq!(report.rows, 1);
    assert_eq!(report.assets, 2);

    let rows = spilled_rows(&read, "clipboard_items");
    for (field, plain) in [
        ("text", "LEGACY-BODY"),
        ("preview", "legacy-preview"),
        ("title", "legacy-title"),
        ("source_app", "legacy-app"),
        ("source_title", "legacy-window"),
        ("file_paths", "[\"C:/legacy.txt\"]"),
    ] {
        let stored = rows[0][field].as_str().unwrap();
        assert!(
            secure::is_encrypted_field(stored),
            "旧明文包的 {field} 必须在导入前迁移为密文"
        );
        assert_eq!(
            secure::decrypt_if_encrypted(&secure::item_field_aad("i1", field), stored).unwrap(),
            plain
        );
    }

    let image = read
        .assets
        .iter()
        .find(|a| a.rel == "images/i1.png")
        .unwrap();
    let bytes = std::fs::read(&image.path).unwrap();
    assert!(
        secure::is_encrypted_blob(&bytes),
        "旧明文图片必须迁移为 CEK 容器"
    );
    let plain =
        secure::decrypt_blob_if_encrypted(&secure::item_asset_aad("i1", "image"), &bytes).unwrap();
    assert_eq!(&plain[..], b"\x89PNG\r\n\x1a\nimage-bytes-12345");

    import_read(&dest, &read).unwrap();
    let stored: String = dest
        .with_conn(|c| {
            c.query_row("SELECT text FROM clipboard_items WHERE id='i1'", [], |r| {
                r.get(0)
            })
            .map_err(AppError::from)
        })
        .unwrap();
    assert!(
        secure::is_encrypted_field(&stored),
        "导入后正文必须保持密文"
    );
    assert_eq!(
        secure::decrypt_if_encrypted(&secure::item_field_aad("i1", "text"), &stored).unwrap(),
        "LEGACY-BODY"
    );
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn quick_and_full_bundles_include_all_voice_tables_and_assets() {
    let dir = temp_dir("voice-assets");
    let data_dir = dir.join("appdata");
    let voice_root = data_dir.join("audio").join("voice-packs");
    std::fs::create_dir_all(&voice_root).unwrap();
    let bytes = b"self-contained voice asset bytes";
    let sha = Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let rel = format!("{sha}.mp3");
    std::fs::write(voice_root.join(&rel), bytes).unwrap();

    let db = memdb();
    let now = now_iso();
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO voice_packs (id,name,created_at,updated_at) VALUES ('00000000-0000-0000-0000-000000000004','默认',?1,?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_assets (id,sha256,media_type,duration_ms,size_bytes,created_at) VALUES ('asset-v',?1,'audio/mpeg',1000,?2,?3)",
                rusqlite::params![sha, bytes.len() as i64, now],
            )?;
            conn.execute(
                "INSERT INTO voice_pack_assets (pack_id,asset_id,display_name,created_at) VALUES ('00000000-0000-0000-0000-000000000004','asset-v','done.mp3',?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_bindings (pack_id,event_kind,asset_id) VALUES ('00000000-0000-0000-0000-000000000004','agent_done','asset-v')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    db.set_setting(
        "tts_voice_pack_id",
        serde_json::json!("00000000-0000-0000-0000-000000000004"),
    )
    .unwrap();
    db.set_setting("tts_voice_pack_enabled", serde_json::json!(true))
        .unwrap();
    db.set_setting("tts_voice_route", serde_json::json!("custom"))
        .unwrap();

    for kind in [BackupKind::Quick, BackupKind::Full] {
        let bundle = dir.join(format!("voice-{}.jsonl", kind.as_str()));
        let written = write_bundle(
            &db,
            BackupSources {
                data_dir: Some(&data_dir),
                ..Default::default()
            },
            &bundle,
            kind,
        )
        .unwrap();
        assert_eq!(written.counts["voice_assets"], 1);
        assert_eq!(written.counts["voice_asset_bytes"], bytes.len() as i64);
        let staging = dir.join(format!("staging-{}", kind.as_str()));
        let read = read_bundle(&bundle, &staging).unwrap();
        assert!(read
            .assets
            .iter()
            .any(|asset| asset.rel == format!("voice/{rel}")));
        assert_eq!(
            read.data["settings"]["tts_voice_pack_id"],
            "00000000-0000-0000-0000-000000000004"
        );
        assert_eq!(read.data["settings"]["tts_voice_pack_enabled"], true);
        assert_eq!(read.data["settings"]["tts_voice_route"], "custom");
        data::validate_bundle(&db, &read.data, &read.rows_dir).unwrap();
        let staged_voice = read
            .assets
            .iter()
            .find(|asset| asset.rel == format!("voice/{rel}"))
            .expect("备份应包含语音资产");
        assert_eq!(std::fs::read(&staged_voice.path).unwrap(), bytes);
    }

    assert!(safe_asset_rel(&format!("voice/{rel}")).is_ok());
    assert!(safe_asset_rel(&format!("voice/{}.MP3", "a".repeat(64))).is_err());
    assert!(safe_asset_rel(&format!("voice/{}.mp3/extra", "a".repeat(64))).is_err());
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn full_bundle_fails_when_referenced_asset_is_missing() {
    let dir = temp_dir("clipboard-missing");
    let root = dir.join("clipboard");
    let db = memdb();
    seed_clipboard(&db, &root);
    std::fs::remove_file(root.join("thumbs/i1.png")).unwrap();
    let target = dir.join("full.json");
    let err = write_bundle(
        &db,
        BackupSources {
            archive_dir: None,
            clipboard_dir: Some(&root),
            shelf_dir: None,
            data_dir: None,
        },
        &target,
        BackupKind::Full,
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("剪贴板资产缺失"),
        "实际错误: {}",
        err
    );
    assert!(!target.exists(), "失败不得留下不完整备份");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn tampered_asset_is_rejected_even_with_recomputed_integrity() {
    let dir = temp_dir("asset-tamper");
    let root = dir.join("clipboard");
    let db = memdb();
    seed_clipboard(&db, &root);
    let target = dir.join("full.json");
    write_bundle(
        &db,
        BackupSources {
            archive_dir: None,
            clipboard_dir: Some(&root),
            shelf_dir: None,
            data_dir: None,
        },
        &target,
        BackupKind::Full,
    )
    .unwrap();
    let bad = dir.join("bad.json");
    rewrite_lines(&target, &bad, |lines| {
        for line in lines.iter_mut() {
            if line.get("record").and_then(|v| v.as_str()) == Some("asset")
                && line.get("path").and_then(|v| v.as_str()) == Some("images/i1.png")
            {
                line["data"] = json!("AAAA");
                break;
            }
        }
    });
    let err = read_bundle(&bad, &dir.join("staging")).unwrap_err();
    assert!(
        err.to_string().contains("剪贴板资产") && err.to_string().contains("校验"),
        "实际错误: {}",
        err
    );
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn legacy_restore_preserves_clipboard_and_workspace_modules() {
    let db = memdb();
    let root = temp_dir("legacy-preserve");
    seed_clipboard(&db, &root);
    // 旧版 JSON：只有任务/Agent 等旧表，没有扩展模块键
    let data = json!({
        "app": "task-dock",
        "version": 5,
        "exported_at": now_iso(),
        "tasks": [{
            "id": "t1", "title": "任务-新", "description": "", "priority": 2,
            "status": "pending", "category": "", "tags": "[]", "due_at": null,
            "remind_at": null, "advance_minutes": 0, "recurrence_rule_id": null,
            "created_at": now_iso(), "updated_at": now_iso(), "completed_at": null
        }],
        "recurrence_rules": [], "task_reminders": [], "task_agent_links": [],
        "task_categories": [], "agent_sources": [], "agent_instances": [],
        "agent_sessions": [], "agent_runs": [], "agent_events": [],
        "notification_history": [], "navigation_targets": [],
        "task_navigation_targets": [], "navigation_log": [], "settings": {}
    });
    data::import_value(&db, &data).unwrap();
    let (items, links, snapshots, ws_task): (i64, i64, i64, Option<String>) = db
        .with_conn(|c| {
            Ok((
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| r.get(0))?,
                c.query_row("SELECT COUNT(*) FROM clipboard_task_links", [], |r| {
                    r.get(0)
                })?,
                c.query_row("SELECT COUNT(*) FROM workspace_snapshots", [], |r| r.get(0))?,
                c.query_row(
                    "SELECT task_id FROM workspace_snapshots WHERE id='w1'",
                    [],
                    |r| r.get(0),
                )?,
            ))
        })
        .unwrap();
    assert_eq!(items, 1, "旧备份恢复不得删除剪贴板历史");
    assert_eq!(links, 1, "任务仍存在时关联必须恢复");
    assert_eq!(snapshots, 1, "旧备份恢复不得删除工作现场");
    assert_eq!(ws_task.as_deref(), Some("t1"), "工作现场任务关联必须恢复");
    let title: String = db
        .with_conn(|c| {
            c.query_row("SELECT title FROM tasks WHERE id='t1'", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(title, "任务-新");
    std::fs::remove_dir_all(root).ok();
}

// ── 大规模端到端验收 ──────────────────────────────────────────────
// 100k 事件 / 10k 通知 / 5k 剪贴板条目 / 250 张真实 PNG（500 个资产）/ 100 个工作现场/
// 真实归档与完整设置；备份后通过 restore_bundle 做一次完整恢复并逐项比对。
// 默认跳过（不拖慢常规测试门禁），仅在显式开启时真实执行（建议 Release，测量才有意义）：
//   $env:TASK_DOCK_SCALE_TEST="1"
//   cargo test --release --lib commands::backup::tests::full_backup_100k_events_10k_notifications_roundtrip -- --nocapture
const SCALE_SOURCE: &str = "scale-agent";
const SCALE_EVENTS: i64 = 100_000;
const SCALE_NOTIFICATIONS: i64 = 10_000;
const SCALE_CLIP_ITEMS: i64 = 5_000;
const SCALE_IMAGES: usize = 250;
const SCALE_WORKSPACES: i64 = 100;
const SCALE_SECRET: &str = "SCALE-SECRET-TOKEN-DO-NOT-EXPORT-7f3a";
const TARGET_LOCAL_TOKEN: &str = "TARGET-LOCAL-TOKEN-KEEP-ME";

struct ScaleSeed {
    image_rels: Vec<String>,
    archive_names: Vec<String>,
    settings: Vec<(String, serde_json::Value)>,
}

#[test]
fn desktop_layout_paths_excluded_from_full_quick_and_target_raw_kept() {
    const ZONES: &str = "desktop_layer_zone_overrides";
    const ORDER: &str = "desktop_layer_item_order";
    let source = memdb();
    seed_minimal(&source);
    source.set_setting(ZONES, json!({"version":2,"zones":{"C:/source/private-file.txt":"docs"},"custom_partitions":[]})).unwrap();
    source.set_setting(ORDER, json!({"version":1,"order":["C:/source/private-file.txt"]})).unwrap();
    source.set_setting("theme", json!("light")).unwrap();

    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (bundle, read, root) = write_then_read(&source, kind);
        assert!(read.data["settings"].get(ZONES).is_none());
        assert!(read.data["settings"].get(ORDER).is_none());
        assert_eq!(read.data["settings"]["theme"], "light");
        let content = std::fs::read_to_string(&bundle).unwrap();
        assert!(!content.contains("private-file.txt"));

        let target = memdb();
        let zones = r#" { "version": 1, "zones": {"C:/target/local.txt":"inbox"} } "#;
        let order = r#" { "version": 1, "order": ["C:/target/local.txt"] } "#;
        target.with_conn(|conn| {
            for (key, raw) in [(ZONES, zones), (ORDER, order)] {
                conn.execute("INSERT INTO application_settings (key,value,updated_at) VALUES (?1,?2,?3)",
                    params![key, raw, now_iso()])?;
            }
            Ok(())
        }).unwrap();
        import_read(&target, &read).unwrap();
        assert_eq!(target.get_setting_raw(ZONES).unwrap().as_deref(), Some(zones));
        assert_eq!(target.get_setting_raw(ORDER).unwrap().as_deref(), Some(order));
        assert_eq!(target.get_setting_raw("theme").unwrap().as_deref(), Some("\"light\""));
        std::fs::remove_dir_all(root).unwrap();
    }
}
