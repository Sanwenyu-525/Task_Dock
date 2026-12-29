//! 备份测试分片 03/06。

use super::*;

#[test]
fn task_reminder_links_roundtrip_in_full_and_quick_backup() {
    let db = memdb();
    let now = now_iso();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at)
                 VALUES ('t1','联动任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO workspace_snapshots (id, name, note, source, item_count, created_at, updated_at)
                 VALUES ('ws-1','任务现场','', 'manual', 0, ?1, ?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    crate::commands::tasks::reminder_link_set_inner(&db, "t1", "workspace", "ws-1").unwrap();

    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (_, read, dir) = write_then_read(&db, kind);
        assert!(
            !spilled_rows(&read, "task_reminder_links").is_empty(),
            "{:?} 备份缺少 task_reminder_links",
            kind
        );
        // 恢复到全新库：联动逐行还原且目标可解析
        let dst = memdb();
        import_read(&dst, &read).unwrap();
        let link = crate::commands::tasks::reminder_link_get_inner(&dst, "t1")
            .unwrap()
            .expect("{:?} 备份恢复后提醒联动丢失");
        assert_eq!(link.target_kind, "workspace");
        assert_eq!(link.target_id, "ws-1");
        assert_eq!(link.label, "任务现场");
        std::fs::remove_dir_all(dir).ok();
    }
}

/// 旧版本备份（registry 头没有规划中心表）在升级后的应用上仍可恢复，
/// 不因「缺 planning_* section」被误判为扩展模块不完整。
#[test]
fn old_backup_without_planning_tables_still_imports() {
    let db = memdb();
    seed_minimal(&db);
    let (_, read, dir) = write_then_read(&db, BackupKind::Full);
    // 构造旧 registry：从文件头剔除规划中心表
    let mut header = read.data.clone();
    header["manifest_version"] = json!(2);
    // 旧 writer 登记了项目中枢和协作中心表，但没有输出对应 section。
    for &table in EXTENDED_TABLES {
        if table_rule(table).is_some_and(|rule| (770..=800).contains(&rule.restore_order)) {
            std::fs::remove_file(read.rows_dir.join(format!("{table}.jsonl"))).unwrap();
        }
    }
    let registry = header
        .get_mut("registry")
        .and_then(|v| v.as_array_mut())
        .expect("bundle 头应包含 registry");
    registry.retain(|r| {
        r.get("table")
            .and_then(|t| t.as_str())
            .map(|t| !t.starts_with("planning_"))
            .unwrap_or(true)
    });
    let dst = memdb();
    // 直接用改过 registry 的头 + 原始 section 走 bundle 校验导入
    let parsed = data::validate_bundle(&dst, &header, &read.rows_dir).unwrap();
    data::import_parsed_with(
        &dst,
        parsed,
        &data::ImportOptions {
            allow_extended: true,
            commit_marker: None,
        },
    )
    .unwrap();
    let tasks = spilled_count(&dst);
    assert!(tasks >= 1, "旧备份恢复后任务应保留");
    std::fs::remove_dir_all(dir).ok();
}

fn spilled_count(db: &Db) -> i64 {
    db.with_conn(|c| {
        c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
            .map_err(AppError::from)
    })
    .unwrap()
}

#[test]
fn quick_backup_is_explicitly_partial_and_truncates_events() {
    let db = memdb();
    seed_minimal(&db);
    db.with_conn(|c| {
            for i in 0..QUICK_EVENT_LIMIT + 5 {
                c.execute(
                    "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at) VALUES (?1,'codex','s','status','completed',?2)",
                    rusqlite::params![
                        format!("e{:05}", i),
                        format!(
                            "2026-10-30T{:02}:{:02}:{:02}+00:00",
                            10 + i / 3600,
                            (i / 60) % 60,
                            i % 60
                        )
                    ],
                )?;
            }
            // 进行中的受保护事件：时间很旧，但仍必须完整进入快速备份
            for i in 0..3 {
                c.execute(
                    "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at) VALUES (?1,'codex','s','status','running',?2)",
                    rusqlite::params![format!("live-{}", i), format!("2020-01-01T00:00:0{}+00:00", i)],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    let (target, read, dir) = write_then_read(&db, BackupKind::Quick);
    let rows = spilled_rows(&read, "agent_events");
    assert_eq!(
        rows.len(),
        QUICK_EVENT_LIMIT as usize + 3,
        "最近 20000 条 + 全部 running 事件"
    );
    for i in 0..3 {
        assert!(
            rows.iter().any(|r| r["id"] == format!("live-{}", i)),
            "受保护的进行中事件不得被时间窗口截掉"
        );
    }
    assert!(read.partial, "快速备份必须标记为部分");
    assert_eq!(read.kind, "quick");
    let meta = bundle_meta(&target).unwrap();
    assert_eq!(meta["partial"], true);
    assert_eq!(
        meta["counts"]["agent_events"],
        QUICK_EVENT_LIMIT + 8,
        "元信息展示数据库总量，partial 表明导出已截断"
    );
    // 完整备份不截断
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn full_backup_includes_all_events_and_notifications() {
    let db = memdb();
    seed_minimal(&db);
    db.with_conn(|c| {
            for i in 0..1_500 {
                c.execute(
                    "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at) VALUES (?1,'codex','s','status','running',?2)",
                    rusqlite::params![format!("e{}", i), now_iso()],
                )?;
            }
            for i in 0..600 {
                c.execute(
                    "INSERT INTO notification_history (id,kind,title,body,ref_type,ref_id,occurrence,is_read,created_at) VALUES (?1,'k','t','',NULL,NULL,NULL,0,?2)",
                    rusqlite::params![format!("x{}", i), now_iso()],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    let (_, read, dir) = write_then_read(&db, BackupKind::Full);
    assert_eq!(spilled_rows(&read, "agent_events").len(), 1_500);
    assert_eq!(spilled_rows(&read, "notification_history").len(), 601);
    assert!(!read.partial);
    std::fs::remove_dir_all(dir).ok();
}

fn rewrite_lines(src: &Path, dst: &Path, mutate: impl Fn(&mut Vec<serde_json::Value>)) {
    let raw = std::fs::read_to_string(src).unwrap();
    let mut lines: Vec<serde_json::Value> = raw
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    // 完整性行（最后一行）也交给调用方改（例如行数），改完再重算哈希。
    mutate(&mut lines);
    let mut footer = lines.pop().unwrap();
    let mut hasher = Sha256::new();
    let mut out = String::new();
    for line in &lines {
        let s = serde_json::to_string(line).unwrap() + "\n";
        hasher.update(s.as_bytes());
        out.push_str(&s);
    }
    footer["sha256"] = serde_json::Value::String(sha_hex(hasher));
    out.push_str(&serde_json::to_string(&footer).unwrap());
    out.push('\n');
    std::fs::write(dst, out).unwrap();
}

#[test]
fn truncated_bundle_is_rejected() {
    let db = memdb();
    seed_minimal(&db);
    let (target, _, dir) = write_then_read(&db, BackupKind::Full);
    let raw = std::fs::read_to_string(&target).unwrap();
    let mut lines: Vec<&str> = raw.lines().collect();
    lines.pop();
    std::fs::write(&target, lines.join("\n") + "\n").unwrap();
    let err = read_bundle(&target, &dir.join("staging")).unwrap_err();
    assert!(err.to_string().contains("完整性校验行"));
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn tampered_bundle_is_rejected_before_restore() {
    let db = memdb();
    seed_minimal(&db);
    let (target, _, dir) = write_then_read(&db, BackupKind::Full);
    let raw = std::fs::read_to_string(&target).unwrap();
    let tampered = raw.replacen("\"任务\"", "\"被篡改\"", 1);
    std::fs::write(&target, tampered).unwrap();
    let err = read_bundle(&target, &dir.join("staging")).unwrap_err();
    assert!(err.to_string().contains("完整性校验失败"));
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn archives_are_chunked_restored_and_hash_checked() {
    let db = memdb();
    seed_minimal(&db);
    let dir = temp_dir("archives");
    let archive = dir.join("archive");
    std::fs::create_dir_all(&archive).unwrap();
    // >1 MiB 且含中文：必须跨多个块，且块边界不能切断 UTF-8 字符
    let body = (0..60_000)
        .map(|i| format!("{{\"id\":{},\"text\":\"事件归档\"}}\n", i))
        .collect::<String>();
    std::fs::write(archive.join("agent-events-1.jsonl"), &body).unwrap();
    std::fs::write(archive.join("agent-events-2.jsonl"), "").unwrap();
    std::fs::write(archive.join("ignored.txt"), "x").unwrap();
    let target = dir.join("backup.json");
    let result = write_bundle(
        &db,
        BackupSources {
            archive_dir: Some(&archive),
            clipboard_dir: None,
            shelf_dir: None,
            data_dir: None,
        },
        &target,
        BackupKind::Full,
    )
    .unwrap();
    assert_eq!(result.counts["archives"], 2);
    let staging = dir.join("staging");
    let read = read_bundle(&target, &staging).unwrap();
    assert_eq!(read.archives.len(), 2);
    let restored = std::fs::read_to_string(staging.join("agent-events-1.jsonl")).unwrap();
    assert_eq!(restored, body);
    assert_eq!(
        std::fs::read_to_string(staging.join("agent-events-2.jsonl")).unwrap(),
        ""
    );
    let out = dir.join("archive-restored");
    assert_eq!(commit_archives(&read.archives, &out).unwrap(), 2);
    assert_eq!(
        std::fs::read_to_string(out.join("agent-events-1.jsonl")).unwrap(),
        body
    );
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn corrupt_archive_is_rejected_even_with_valid_integrity_line() {
    let db = memdb();
    seed_minimal(&db);
    let dir = temp_dir("archive-corrupt");
    let archive = dir.join("archive");
    std::fs::create_dir_all(&archive).unwrap();
    std::fs::write(archive.join("a.jsonl"), "{\"id\":1}\n").unwrap();
    let target = dir.join("backup.json");
    write_bundle(
        &db,
        BackupSources {
            archive_dir: Some(&archive),
            clipboard_dir: None,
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
            if line.get("record").and_then(|v| v.as_str()) == Some("archive") {
                line["data"] = json!("{\"id\":2}\n");
                break;
            }
        }
    });
    let err = read_bundle(&bad, &dir.join("staging")).unwrap_err();
    assert!(
        err.to_string().contains("归档") && err.to_string().contains("校验"),
        "实际错误: {}",
        err
    );
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn invalid_row_fails_validation_and_leaves_target_db_untouched() {
    let src = memdb();
    seed_minimal(&src);
    let (target, _, dir) = write_then_read(&src, BackupKind::Full);
    let bad = dir.join("bad.json");
    rewrite_lines(&target, &bad, |lines| {
        for line in lines.iter_mut() {
            if line.get("table").and_then(|v| v.as_str()) == Some("agent_runs") {
                if let Some(rows) = line.get_mut("rows").and_then(|v| v.as_array_mut()) {
                    rows.clear();
                }
            }
            if line.get("table").and_then(|v| v.as_str()) == Some("tasks") {
                if let Some(rows) = line.get_mut("rows").and_then(|v| v.as_array_mut()) {
                    for row in rows {
                        row["recurrence_rule_id"] = json!("missing-rule");
                    }
                }
            }
        }
    });
    let read = read_bundle(&bad, &dir.join("staging")).unwrap();
    let dst = memdb();
    dst.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) VALUES ('keep','保留','',0,'pending','','[]',0,?1,?1)",
                rusqlite::params![now_iso()],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    assert!(data::validate_bundle(&dst, &read.data, &read.rows_dir).is_err());
    let kept: String = dst
        .with_conn(|c| {
            c.query_row("SELECT id FROM tasks", [], |r| r.get(0))
                .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(kept, "keep", "恢复失败不得改动原库");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn duplicate_event_ids_and_dedupe_keys_are_rejected_without_touching_target() {
    let src = memdb();
    seed_minimal(&src);
    let now = now_iso();
    src.with_conn(|c| {
            c.execute(
                "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at,dedupe_key) VALUES ('ev-1','codex','s1','status','completed',?1,'dk-1')",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    let (target, _, dir) = write_then_read(&src, BackupKind::Full);

    // 同一 id 出现两次：必须在写库阶段被拒绝，且目标库保持原样。
    let dup_id = dir.join("dup-id.json");
    rewrite_lines(&target, &dup_id, |lines| {
        for line in lines.iter_mut() {
            if line.get("table").and_then(|v| v.as_str()) == Some("agent_events") {
                if let Some(rows) = line.get_mut("rows").and_then(|v| v.as_array_mut()) {
                    let first = rows[0].clone();
                    rows.push(first);
                }
            }
            // 完整性行里的行数也要一起改，否则先被行数校验挡下（测不到重复检测）。
            if line.get("record").and_then(|v| v.as_str()) == Some("integrity") {
                line["counts"]["agent_events"] = json!(2);
            }
        }
    });
    let read = read_bundle(&dup_id, &dir.join("staging")).unwrap();
    let dst = memdb();
    dst.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) VALUES ('keep','保留','',0,'pending','','[]',0,?1,?1)",
                rusqlite::params![now_iso()],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    let err = import_read(&dst, &read).unwrap_err();
    assert!(
        err.to_string().contains("重复 id"),
        "重复 id 必须被拒绝，实际错误: {}",
        err
    );
    let kept: String = dst
        .with_conn(|c| {
            c.query_row("SELECT id FROM tasks", [], |r| r.get(0))
                .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(kept, "keep", "拒绝重复事件不得改动原库");
    let events: i64 = dst
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM agent_events", [], |r| r.get(0))
                .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(events, 0, "被拒绝的导入不得留下事件行");

    // dedupe_key 重复（id 不同）：同样必须被拒绝。
    let dup_key = dir.join("dup-key.json");
    rewrite_lines(&target, &dup_key, |lines| {
        for line in lines.iter_mut() {
            if line.get("table").and_then(|v| v.as_str()) == Some("agent_events") {
                if let Some(rows) = line.get_mut("rows").and_then(|v| v.as_array_mut()) {
                    let mut second = rows[0].clone();
                    second["id"] = json!("ev-2");
                    rows.push(second);
                }
            }
            if line.get("record").and_then(|v| v.as_str()) == Some("integrity") {
                line["counts"]["agent_events"] = json!(2);
            }
        }
    });
    let read = read_bundle(&dup_key, &dir.join("staging")).unwrap();
    let err = import_read(&dst, &read).unwrap_err();
    assert!(
        err.to_string().contains("重复 dedupe_key"),
        "重复 dedupe_key 必须被拒绝，实际错误: {}",
        err
    );
    let events: i64 = dst
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM agent_events", [], |r| r.get(0))
                .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(events, 0, "被拒绝的导入不得留下事件行");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn failed_replace_never_destroys_existing_backup() {
    let dir = temp_dir("replace");
    let target = dir.join("backup.json");
    std::fs::write(&target, "old-valid").unwrap();
    let missing = dir.join("missing.tmp");
    assert!(commit_file(&missing, &target).is_err());
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "old-valid");
    std::fs::write(dir.join("new.tmp"), "new-valid").unwrap();
    commit_file(&dir.join("new.tmp"), &target).unwrap();
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "new-valid");
    assert_eq!(
        std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("previous"))
            .count(),
        0
    );
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn directory_target_is_never_replaced_by_backup_file() {
    let dir = temp_dir("dirtarget");
    let target = dir.join("target-dir");
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(target.join("keep.txt"), "user-data").unwrap();
    std::fs::write(dir.join("new.tmp"), "new-bundle").unwrap();
    let err = commit_file(&dir.join("new.tmp"), &target).unwrap_err();
    assert!(
        err.to_string().contains("目录"),
        "目标是目录时必须明确拒绝，实际错误: {}",
        err
    );
    assert!(target.is_dir(), "目录必须仍在原路径，不能被备份文件顶替");
    assert_eq!(
        std::fs::read_to_string(target.join("keep.txt")).unwrap(),
        "user-data",
        "目录内容不得被动过"
    );
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn export_import_export_is_consistent() {
    let src = memdb();
    seed_minimal(&src);
    src.with_conn(|c| {
            for i in 0..300 {
                c.execute(
                    "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at,ingest_seq) VALUES (?1,'codex','s','status','completed',?2,?3)",
                    rusqlite::params![format!("e{}", i), now_iso(), i as i64 + 1],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    let dir1 = temp_dir("rt1");
    let b1 = dir1.join("b1.json");
    write_bundle(&src, BackupSources::default(), &b1, BackupKind::Full).unwrap();
    let read1 = read_bundle(&b1, &dir1.join("staging")).unwrap();
    let dst = memdb();
    import_read(&dst, &read1).unwrap();
    let dir2 = temp_dir("rt2");
    let b2 = dir2.join("b2.json");
    write_bundle(&dst, BackupSources::default(), &b2, BackupKind::Full).unwrap();
    let read2 = read_bundle(&b2, &dir2.join("staging")).unwrap();
    assert_eq!(spilled_rows(&read1, "tasks"), spilled_rows(&read2, "tasks"));
    assert_eq!(
        spilled_rows(&read1, "agent_events"),
        spilled_rows(&read2, "agent_events")
    );
    assert_eq!(read2.counts["agent_events"], 300);
    std::fs::remove_dir_all(dir1).ok();
    std::fs::remove_dir_all(dir2).ok();
}

#[test]
fn life_tables_and_document_links_survive_backup_restore() {
    let src = memdb();
    seed_minimal(&src);
    src.with_conn(|c| {
            c.execute(
                "INSERT INTO life_items (id,name,normalized_name,category,aliases,note,created_at,updated_at) \
                 VALUES ('li-1','大米','大米','粮油','[]','普通袋装','2026-09-01T00:00:00Z','2026-11-03T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO life_events (id,event_type,title,description,occurred_at,merchant,source,created_at,updated_at) \
                 VALUES ('le-1','purchase','大米','','2026-11-03T00:00:00Z','某超市','manual','2026-11-16T00:00:00Z','2026-11-16T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO life_event_items (id,event_id,item_id,item_name_snapshot,quantity_value,quantity_unit,total_price_minor,currency,amount_scale,created_at,updated_at) \
                 VALUES ('lei-1','le-1','li-1','大米','5','kg',4800,'CNY',2,'2026-11-16T00:00:00Z','2026-11-16T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO life_document_links (id,owner_type,owner_id,document_ref,document_source,document_name,mime,byte_size,transfer_state,remote_ref,remote_source,created_at,updated_at) \
                 VALUES ('ld-1','event','le-1','asset-1','capture_asset','大米小票.jpg','image/jpeg',1024,'transferred','shelf-1','shelf_item','2026-11-16T00:00:00Z','2026-11-16T00:00:00Z')",
                [],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

    let dir = temp_dir("life-backup");
    let bundle = dir.join("backup.json");
    write_bundle(&src, BackupSources::default(), &bundle, BackupKind::Full).unwrap();
    let read = read_bundle(&bundle, &dir.join("staging")).unwrap();
    assert_eq!(read.counts["life_items"], 1);
    assert_eq!(read.counts["life_events"], 1);
    assert_eq!(read.counts["life_event_items"], 1);
    assert_eq!(read.counts["life_document_links"], 1);

    let dst = memdb();
    import_read(&dst, &read).unwrap();
    dst.with_conn(|c| {
            let occurred_at: String = c.query_row(
                "SELECT occurred_at FROM life_events WHERE id = 'le-1'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(occurred_at, "2026-11-03T00:00:00Z", "实际购买日期不能被创建时间替代");
            let total: i64 = c.query_row(
                "SELECT total_price_minor FROM life_event_items WHERE id = 'lei-1'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(total, 4800);
            let amount_scale: i64 = c.query_row(
                "SELECT amount_scale FROM life_event_items WHERE id = 'lei-1'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(amount_scale, 2);
            let link: (String, String, String, String) = c.query_row(
                "SELECT owner_id, transfer_state, remote_ref, remote_source FROM life_document_links WHERE id = 'ld-1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
            assert_eq!(
                link,
                (
                    "le-1".to_string(),
                    "transferred".to_string(),
                    "shelf-1".to_string(),
                    "shelf_item".to_string()
                )
            );
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn drop_target_order_survives_backup_restore() {
    // 历史库/旧备份里可能带重复 sort_order：备份→恢复必须原样保留，
    // 且恢复后的上下移动仍然生效（否则界面点了没反应）。
    let src = memdb();
    seed_minimal(&src);
    let dir = temp_dir("drop-order");
    src.with_conn(|c| {
            for (id, name, created) in [
                ("a", "A", "2026-01-01T00:00:01Z"),
                ("b", "B", "2026-01-01T00:00:02Z"),
                ("c", "C", "2026-01-01T00:00:03Z"),
            ] {
                c.execute(
                    "INSERT INTO shelf_drop_targets \
                     (id,name,path,sort_order,show_in_capsule,op_mode,conflict,created_at,updated_at) \
                     VALUES (?1,?2,?3,5,1,'copy','rename',?4,?4)",
                    rusqlite::params![id, name, dir.join(id).to_string_lossy(), created],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

    let bundle = dir.join("backup.json");
    write_bundle(&src, BackupSources::default(), &bundle, BackupKind::Full).unwrap();
    let read = read_bundle(&bundle, &dir.join("staging")).unwrap();
    assert_eq!(spilled_rows(&read, "shelf_drop_targets").len(), 3);

    let dst = memdb();
    import_read(&dst, &read).unwrap();
    let order = |db: &Db| -> Vec<String> {
        crate::shelf::drop_targets::list(db)
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect()
    };
    assert_eq!(order(&dst), vec!["a", "b", "c"], "恢复后顺序与备份一致");
    let moved = crate::shelf::drop_targets::reorder(&dst, "c", "up").unwrap();
    assert_eq!(
        moved.into_iter().map(|t| t.id).collect::<Vec<_>>(),
        vec!["a", "c", "b"],
        "重复排序值在恢复后仍可正确调整"
    );
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn runs_watermarks_survive_roundtrip() {
    let src = memdb();
    src.with_conn(|c| {
            let now = now_iso();
            c.execute(
                "INSERT INTO agent_sources (id,display_name,kind,enabled,verified,transport_verified,homepage,note,config,adapter,icon,hidden,created_at,updated_at) VALUES ('codex','Codex','cli',1,1,1,'','','','','',0,?1,?1) ON CONFLICT(id) DO NOTHING",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO agent_sessions (id,source_id,external_id,title,status,first_seen_at,last_seen_at) VALUES ('s1','codex','ext','','running',?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO agent_runs (id,session_id,source_id,external_run_id,task_title,status,started_at,updated_at,last_ingest_seq,last_event_at) VALUES ('r1','s1','codex','ext-r','','waiting',?1,?1,987654321,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    let (_, read, dir) = write_then_read(&src, BackupKind::Full);
    assert_eq!(
        spilled_rows(&read, "agent_runs")[0]["last_ingest_seq"],
        987654321i64
    );
    let dst = memdb();
    import_read(&dst, &read).unwrap();
    let seq: i64 = dst
        .with_conn(|c| {
            c.query_row(
                "SELECT last_ingest_seq FROM agent_runs WHERE id = 'r1'",
                [],
                |r| r.get(0),
            )
            .map_err(crate::error::AppError::from)
        })
        .unwrap();
    assert_eq!(seq, 987654321);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn managed_backup_source_checks_relative_regular_file() {
    let dir = temp_dir("managed-source");
    let root = dir.join("clipboard");
    std::fs::create_dir_all(root.join("images")).unwrap();
    let file = root.join("images").join("a.png");
    std::fs::write(&file, b"ordinary").unwrap();
    assert_eq!(checked_managed_source(&root, "images/a.png").unwrap(), file.canonicalize().unwrap());
    assert!(checked_managed_source(&root, "images").is_err());
    assert!(checked_managed_source(&root, "images/missing.png").is_err());
    assert!(checked_managed_source(&root, "images/../images/a.png").is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"ordinary");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn backup_default_roots_and_explicit_api_sources_are_distinct() {
    let dir = temp_dir("root-boundary");
    let data_dir = dir.join("appdata");
    let default_root = data_dir.join("clipboard");
    let explicit = dir.join("separate-source");
    std::fs::create_dir_all(&default_root).unwrap();
    std::fs::create_dir_all(&explicit).unwrap();
    assert_eq!(
        prepare_backup_source_root(Some(&data_dir), &default_root, "clipboard").unwrap().canonicalize().unwrap(),
        default_root.canonicalize().unwrap(),
    );
    assert_eq!(
        prepare_backup_source_root(Some(&data_dir), &explicit, "clipboard").unwrap(),
        explicit.canonicalize().unwrap(),
    );
    assert_eq!(
        prepare_backup_source_root(None, &explicit, "clipboard").unwrap(),
        explicit.canonicalize().unwrap(),
    );
    let shelf = data_dir.join("shelf");
    assert!(prepare_backup_source_root(Some(&data_dir), &shelf, "shelf").is_ok());
    std::fs::write(&shelf, b"not a directory").unwrap();
    assert!(prepare_backup_source_root(Some(&data_dir), &shelf, "shelf").is_err());
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn archive_listing_only_accepts_regular_matching_files() {
    let dir = temp_dir("archive-file-types");
    std::fs::write(dir.join("accepted.jsonl"), b"").unwrap();
    std::fs::create_dir_all(dir.join("ignored.txt")).unwrap();
    let rows = list_archive_files(&dir).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, "accepted.jsonl");
    std::fs::create_dir_all(dir.join("not-a-file.jsonl")).unwrap();
    assert!(list_archive_files(&dir).is_err());
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn backup_source_canonical_boundary_requires_both_leaf_and_parent() {
    // Synthetic canonical resolution only; no actual links or external files.
    let dir = temp_dir("source-boundary");
    let root = dir.join("assets");
    let sibling = dir.join("assets-other");
    let leaf = root.join("file.png");
    assert!(source_paths_within(&root, &leaf, &root));
    assert!(!source_paths_within(&root, &sibling.join("file.png"), &root));
    assert!(!source_paths_within(&root, &leaf, &sibling));
    std::fs::remove_dir_all(dir).ok();
}
