//! 文件工作空间测试共享夹具。

use super::*;

pub(crate) fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

pub(crate) fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("td-restore-{}-{}", tag, uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

pub(crate) fn seed_task(db: &Db, id: &str, title: &str) {
    let now = now_iso();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at)
                 VALUES (?1,?2,'',2,'pending','','[]',0,?3,?3)",
                rusqlite::params![id, title, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
}

pub(crate) fn task_title(db: &Db, id: &str) -> Option<String> {
    db.with_conn(|c| {
        Ok(
            c.query_row("SELECT title FROM tasks WHERE id = ?1", [id], |r| r.get(0))
                .ok(),
        )
    })
    .unwrap()
}

pub(crate) fn marker(db: &Db) -> Option<String> {
    read_marker(db).unwrap()
}

pub(crate) struct BundleSource {
    pub(crate) bundle: PathBuf,
}

/// 构造带 2 个剪贴板资产、2 个归档的源库与完整备份。
pub(crate) fn make_source_bundle(tag: &str, partial: bool) -> (Db, BundleSource) {
    let root = temp_dir(tag);
    let archive_dir = root.join("archive");
    let clipboard_dir = root.join("clipboard");
    std::fs::create_dir_all(archive_dir.join("nested")).unwrap();
    std::fs::create_dir_all(clipboard_dir.join("images")).unwrap();
    std::fs::create_dir_all(clipboard_dir.join("thumbs")).unwrap();
    std::fs::write(archive_dir.join("a1.jsonl"), b"{\"event\":1}\n").unwrap();
    std::fs::write(archive_dir.join("a2.jsonl"), b"{\"event\":2}\n").unwrap();
    std::fs::write(clipboard_dir.join("images/i1.png"), b"PNG-IMAGE-1").unwrap();
    std::fs::write(clipboard_dir.join("thumbs/i1.png"), b"PNG-THUMB-1").unwrap();
    // 去掉未使用的嵌套目录，保持归档目录只有两个文件
    let _ = std::fs::remove_dir_all(archive_dir.join("nested"));

    let db = memdb();
    seed_task(&db, "src-task", "来源任务");
    let now = now_iso();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                 VALUES ('ci1','image','','','预览','hash1',12,'','',10,10,'[]',0,0,1,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_assets (id,item_id,role,path,byte_size,width,height,created_at)
                 VALUES ('ca1','ci1','image','images/i1.png',11,10,10,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_assets (id,item_id,role,path,byte_size,width,height,created_at)
                 VALUES ('ca2','ci1','thumb','thumbs/i1.png',11,10,10,?1)",
                rusqlite::params![now],
            )?;
            // 与来源任务关联，验证旧备份/回滚时的关联保护
            c.execute(
                "INSERT INTO clipboard_task_links (id,task_id,target_type,target_id,created_at)
                 VALUES ('ctl1','src-task','item','ci1',?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

    let bundle = root.join("src-bundle.json");
    let sources = BackupSources {
        archive_dir: Some(&archive_dir),
        clipboard_dir: Some(&clipboard_dir),
        shelf_dir: None,
        data_dir: None,
    };
    backup::write_bundle(
        &db,
        sources,
        &bundle,
        if partial {
            BackupKind::Quick
        } else {
            BackupKind::Full
        },
    )
    .unwrap();
    (db, BundleSource { bundle })
}

/// 目标库：一个原任务 + 一个原有剪贴板项，用于验证回滚/保留。
pub(crate) fn make_target_db() -> Db {
    let db = memdb();
    seed_task(&db, "orig-task", "原任务");
    let now = now_iso();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                 VALUES ('keep-item','text','内容','','保留项','hash-keep',2,'','',NULL,NULL,'[]',0,0,1,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    db
}

pub(crate) fn restore_opts(faults: RestoreFaults) -> RestoreOptions {
    RestoreOptions {
        allow_partial: true,
        clipboard_secret: None,
        clipboard_recovery: None,
        faults,
    }
}

pub(crate) fn read_journal_state(data_dir: &Path) -> Option<RestoreState> {
    read_journal(data_dir).unwrap().map(|j| j.state)
}

pub(crate) fn bundle_lines(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(|s| s.to_string())
        .collect()
}

pub(crate) fn write_bundle_lines(path: &Path, lines: &[String]) {
    std::fs::write(path, format!("{}\n", lines.join("\n"))).unwrap();
}

/// 重写 bundle：可选修改各行并重算完整性行（模拟恶意/损坏但哈希自洽的文件）。
pub(crate) fn rewrite_bundle<F>(path: &Path, mut edit: F)
where
    F: FnMut(&mut Vec<Value>),
{
    let lines = bundle_lines(path);
    let mut values: Vec<Value> = lines
        .iter()
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .collect();
    let integrity = values.pop().expect("integrity");
    assert_eq!(integrity["record"], "integrity");
    edit(&mut values);
    let mut hasher = Sha256::new();
    let mut out: Vec<String> = Vec::new();
    for value in &values {
        let mut line = serde_json::to_string(value).unwrap();
        line.push('\n');
        hasher.update(line.as_bytes());
        out.push(line.trim_end().to_string());
    }
    let mut footer = integrity;
    footer["sha256"] = Value::String(
        hasher
            .finalize()
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect(),
    );
    out.push(serde_json::to_string(&footer).unwrap());
    write_bundle_lines(path, &out);
}

pub(crate) fn make_pre_voice_bundle(path: &Path) {
    rewrite_bundle(path, |values| {
        let voice_tables = [
            "voice_packs",
            "voice_assets",
            "voice_pack_assets",
            "voice_bindings",
        ];
        let header = values
            .iter_mut()
            .find(|value| value["record"] == "header")
            .unwrap();
        header["registry"].as_array_mut().unwrap().retain(|entry| {
            !entry
                .get("table")
                .and_then(Value::as_str)
                .is_some_and(|table| voice_tables.contains(&table))
        });
        values.retain_mut(|value| {
            if value["record"] == "section" {
                let table = value["table"].as_str().unwrap_or_default();
                if voice_tables.contains(&table) {
                    return false;
                }
                if table == "settings" {
                    if let Some(settings) = value["value"].as_object_mut() {
                        settings.remove("tts_voice_pack_enabled");
                        settings.remove("tts_voice_pack_id");
                        settings.remove("tts_voice_route");
                    }
                }
            }
            if value["record"] == "asset"
                && value["path"]
                    .as_str()
                    .unwrap_or_default()
                    .starts_with("voice/")
            {
                return false;
            }
            true
        });
    });
    // Old manifest did not advertise voice table counts. Footer counts are outside the payload hash.
    let mut lines = bundle_lines(path);
    let mut footer: Value = serde_json::from_str(lines.last().unwrap()).unwrap();
    let counts = footer["counts"].as_object_mut().unwrap();
    for table in [
        "voice_packs",
        "voice_assets",
        "voice_pack_assets",
        "voice_bindings",
        "voice_asset_bytes",
    ] {
        counts.remove(table);
    }
    *lines.last_mut().unwrap() = serde_json::to_string(&footer).unwrap();
    write_bundle_lines(path, &lines);
}

pub(crate) fn seed_target_voice(db: &Db, data_dir: &Path) -> (String, PathBuf, Vec<u8>) {
    let root = data_dir.join("audio").join("voice-packs");
    std::fs::create_dir_all(&root).unwrap();
    let bytes = b"pre-existing managed voice file".to_vec();
    let sha = Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    std::fs::write(root.join(format!("{sha}.wav")), &bytes).unwrap();
    let now = now_iso();
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO voice_packs (id,name,created_at,updated_at) VALUES ('00000000-0000-0000-0000-000000000002','Keep voice',?1,?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_assets (id,sha256,media_type,duration_ms,size_bytes,created_at) VALUES ('keep-asset',?1,'audio/wav',1000,?2,?3)",
                rusqlite::params![sha, bytes.len() as i64, now],
            )?;
            conn.execute(
                "INSERT INTO voice_pack_assets (pack_id,asset_id,display_name,created_at) VALUES ('00000000-0000-0000-0000-000000000002','keep-asset','keep.wav',?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_bindings (pack_id,event_kind,asset_id) VALUES ('00000000-0000-0000-0000-000000000002','agent_done','keep-asset')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    db.set_setting(
        "tts_voice_pack_id",
        json!("00000000-0000-0000-0000-000000000002"),
    )
    .unwrap();
    db.set_setting("tts_voice_pack_enabled", json!(true))
        .unwrap();
    db.set_setting("tts_voice_route", json!("custom")).unwrap();
    (sha, root, bytes)
}

pub(crate) fn rebuild_bundle_with_voice(
    db: &Db,
    original_bundle: &Path,
) -> (PathBuf, String, Vec<u8>) {
    let source_root = original_bundle.parent().unwrap();
    let data_dir = source_root.join("appdata");
    let voice_root = data_dir.join("audio").join("voice-packs");
    std::fs::create_dir_all(&voice_root).unwrap();
    let bytes = b"restored custom voice bytes".to_vec();
    let sha = Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    std::fs::write(voice_root.join(format!("{sha}.wav")), &bytes).unwrap();
    let now = now_iso();
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO voice_packs (id,name,created_at,updated_at) VALUES ('00000000-0000-0000-0000-000000000001','Source voice',?1,?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_assets (id,sha256,media_type,duration_ms,size_bytes,created_at) VALUES ('source-asset',?1,'audio/wav',1000,?2,?3)",
                rusqlite::params![sha, bytes.len() as i64, now],
            )?;
            conn.execute(
                "INSERT INTO voice_pack_assets (pack_id,asset_id,display_name,created_at) VALUES ('00000000-0000-0000-0000-000000000001','source-asset','source.wav',?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_bindings (pack_id,event_kind,asset_id) VALUES ('00000000-0000-0000-0000-000000000001','agent_done','source-asset')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    db.set_setting(
        "tts_voice_pack_id",
        json!("00000000-0000-0000-0000-000000000001"),
    )
    .unwrap();
    db.set_setting("tts_voice_pack_enabled", json!(true))
        .unwrap();
    db.set_setting("tts_voice_route", json!("custom")).unwrap();

    let bundle = source_root.join("with-voice.jsonl");
    let archive_dir = source_root.join("archive");
    let clipboard_dir = source_root.join("clipboard");
    backup::write_bundle(
        db,
        BackupSources {
            archive_dir: Some(&archive_dir),
            clipboard_dir: Some(&clipboard_dir),
            shelf_dir: None,
            data_dir: Some(&data_dir),
        },
        &bundle,
        BackupKind::Full,
    )
    .unwrap();
    (bundle, sha, bytes)
}

/// 构造带用户配置的完整 bundle；返回 (源库, bundle 路径, 源数据目录)。
pub(crate) fn bundle_with_user_config(tag: &str) -> (Db, PathBuf, PathBuf) {
    use crate::hotkeys::model::{find_def, HotkeyBinding, HotkeyConfigFile, CONFIG_VERSION};
    let root = temp_dir(tag);
    let db = memdb();
    seed_task(&db, "cfg-task", "配置来源任务");
    let widgets = crate::user_preferences::normalize_widgets(&serde_json::json!([
        {"type":"today-tasks","enabled":true,"config":{"maxItems":8}},
        {"type":"unknown-widget","enabled":true}
    ]))
    .0;
    crate::user_preferences::write_preferences(
        &root,
        Some("en-US"),
        Some(&widgets),
        Some(&["__taskdock_app_add__".to_string(), "app-b".to_string()]),
    )
    .unwrap();
    let hotkeys = HotkeyConfigFile {
        version: CONFIG_VERSION,
        bindings: vec![HotkeyBinding {
            action: "quick_add_task".into(),
            scope: find_def("quick_add_task").unwrap().scope,
            accelerator: "Ctrl+Shift+K".into(),
            enabled: true,
        }],
    };
    crate::hotkeys::store::save_config_atomic(&root.join("hotkeys.json"), &hotkeys).unwrap();
    let bundle = root.join("with-config.json");
    let sources = BackupSources {
        archive_dir: None,
        clipboard_dir: None,
        shelf_dir: None,
        data_dir: Some(&root),
    };
    backup::write_bundle(&db, sources, &bundle, BackupKind::Full).unwrap();
    (db, bundle, root)
}

// ── 恢复日志信任边界（安全回归） ────────────────────────────────────

pub(crate) fn guard_root(tag: &str) -> PathBuf {
    let root =
        std::env::temp_dir().join(format!("td-restore-guard-{}-{}", tag, uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("restore").join("sessions")).unwrap();
    root
}

pub(crate) fn guard_journal(root: &Path, dest: PathBuf) -> RestoreJournal {
    let session_id = uuid::Uuid::new_v4().to_string();
    let session = session_dir(root, &session_id);
    RestoreJournal {
        version: JOURNAL_VERSION,
        session_id,
        state: RestoreState::Completed,
        phase: "files".into(),
        source: "test".into(),
        source_kind: "bundle".into(),
        backup_kind: "full".into(),
        partial: false,
        created_at: String::new(),
        updated_at: String::new(),
        pre_backup: None,
        plan: vec![PlannedFile {
            kind: "asset".into(),
            rel: "images/a.png".into(),
            staged: session
                .join("staging")
                .join("images")
                .join("a.png")
                .to_string_lossy()
                .to_string(),
            dest: dest.to_string_lossy().to_string(),
            vault: session
                .join("vault")
                .join("assets")
                .join("images")
                .join("a.png")
                .to_string_lossy()
                .to_string(),
            existed: false,
            size: 1,
            sha256: "00".into(),
            vault_sha256: None,
            vault_size: None,
        }],
        error: None,
        config: None,
        config_applied: false,
    }
}
