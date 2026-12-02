//! 备份测试分片 06/06。

use super::*;

    #[test]
    fn continuity_tables_roundtrip_full_and_quick() {
        use crate::commands::project_workspace::workspace_project_save_impl;

        let db = memdb();
        let project = workspace_project_save_impl(
            &db,
            None,
            "连续性备份".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap();
        let chapter = uuid::Uuid::new_v4().to_string();
        let run = uuid::Uuid::new_v4().to_string();
        let finding = uuid::Uuid::new_v4().to_string();
        let evidence = uuid::Uuid::new_v4().to_string();
        let history = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_chapters
                    (id, project_id, volume_id, title, content, word_count, sort_order,
                     created_at, updated_at)
                 VALUES (?1, ?2, NULL, '第一章', '', 0, 0, ?3, ?3)",
                params![chapter, project.id, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_runs
                    (id, project_id, scope_kind, scope_id, scope_name, rule_ids_json, source,
                     status, findings_total, new_count, stale_count, error, started_at,
                     ended_at, created_at)
                 VALUES (?1, ?2, 'book', NULL, '全书',
                         '[\"thread.resolved_without_actual\"]', 'deterministic', 'completed',
                         1, 1, 0, '', ?3, ?3, ?3)",
                params![run, project.id, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_findings
                    (id, project_id, rule_id, rule_version, rule_title, source, severity,
                     confidence, title, explanation, target_type, target_id, target_label,
                     scope_chapter_id, scope_scene_id, status, fingerprint, first_seen_at,
                     last_seen_at, status_reason, created_at, updated_at)
                 VALUES (?1, ?2, 'thread.resolved_without_actual', 1,
                         '已回收线索缺少实际位置', 'deterministic', 'high', 0.95,
                         '线索缺少实际位置', '规则检出', 'thread', 't1', '铜钥匙',
                         NULL, NULL, 'accepted', 'fp-backup', ?3, ?3, '作者确认', ?3, ?3)",
                params![finding, project.id, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_finding_evidence
                    (id, project_id, finding_id, ref_type, ref_id, role, label, excerpt,
                     created_at)
                 VALUES (?1, ?2, ?3, 'chapter', ?4, 'context', '第一章', '测试证据', ?5)",
                params![evidence, project.id, finding, chapter, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_finding_history
                    (id, project_id, finding_id, from_status, to_status, reason, changed_at)
                 VALUES (?1, ?2, ?3, 'new', 'accepted', '作者确认', ?4)",
                params![history, project.id, finding, now],
            )?;
            Ok(())
        })
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            for (table, expected) in [
                ("novel_continuity_runs", 1),
                ("novel_continuity_findings", 1),
                ("novel_continuity_finding_evidence", 1),
                ("novel_continuity_finding_history", 1),
            ] {
                assert_eq!(
                    spilled_rows(&read, table).len(),
                    expected,
                    "{:?} 缺少 {table}",
                    kind
                );
            }
            let dst = memdb();
            import_read(&dst, &read).unwrap();
            dst.with_conn(|conn| {
                let finding_status: String = conn.query_row(
                    "SELECT status FROM novel_continuity_findings WHERE id = ?1",
                    params![finding],
                    |row| row.get(0),
                )?;
                assert_eq!(finding_status, "accepted");
                let evidence_excerpt: String = conn.query_row(
                    "SELECT excerpt FROM novel_continuity_finding_evidence WHERE id = ?1",
                    params![evidence],
                    |row| row.get(0),
                )?;
                assert_eq!(evidence_excerpt, "测试证据");
                let history_reason: String = conn.query_row(
                    "SELECT reason FROM novel_continuity_finding_history WHERE id = ?1",
                    params![history],
                    |row| row.get(0),
                )?;
                assert_eq!(history_reason, "作者确认");
                let run_scope: String = conn.query_row(
                    "SELECT scope_name FROM novel_continuity_runs WHERE id = ?1",
                    params![run],
                    |row| row.get(0),
                )?;
                assert_eq!(run_scope, "全书");
                Ok(())
            })
            .unwrap();
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn full_backup_100k_events_10k_notifications_roundtrip() {
        // 自动化用可控开关而非 #[ignore]：默认快速跳过，显式开启后执行完整断言。
        // 断言内容不随开关变化，避免「开关改变了被测语义」。
        if std::env::var("TASK_DOCK_SCALE_TEST").as_deref() != Ok("1") {
            eprintln!("跳过十万级备份验收：设置 TASK_DOCK_SCALE_TEST=1 后执行");
            return;
        }
        let src_root = temp_dir("scale-src");
        let dst_root = temp_dir("scale-dst");
        let src_clip = src_root.join("clipboard");
        let src_archive = src_root.join("archive");
        let dst_clip = dst_root.join("clipboard");

        let src_db = Arc::new(Db::open(&src_root.join("taskdock.db")).unwrap());
        let started = Instant::now();
        let seed = seed_full_scale(src_db.as_ref(), &src_clip, &src_archive);
        let seed_ms = started.elapsed().as_millis();
        let source_counts = src_db.with_read(table_counts).unwrap();
        let source_db_bytes = std::fs::metadata(src_root.join("taskdock.db"))
            .map(|m| m.len())
            .unwrap_or(0);

        let dst_db = Arc::new(Db::open(&dst_root.join("taskdock.db")).unwrap());
        seed_restore_target(dst_db.as_ref(), &dst_clip);

        let bundle = src_root.join("full-scale.json");
        let mem_baseline = mem_snapshot();
        let mon = MonitorHandle::start(src_db.clone());
        let started = Instant::now();
        let written = write_bundle(
            src_db.as_ref(),
            BackupSources {
                archive_dir: Some(&src_archive),
                clipboard_dir: Some(&src_clip),
                shelf_dir: None,
                data_dir: None,
            },
            &bundle,
            BackupKind::Full,
        )
        .unwrap();
        let backup_ms = started.elapsed().as_millis();
        let monitor_backup = mon.stop();
        let mem_after_backup = mem_snapshot();

        assert_eq!(written.kind, "full");
        assert!(!written.partial);
        assert_eq!(written.counts["agent_events"].as_i64(), Some(SCALE_EVENTS));
        assert_eq!(
            written.counts["notification_history"].as_i64(),
            Some(SCALE_NOTIFICATIONS)
        );
        assert_eq!(
            written.counts["clipboard_items"].as_i64(),
            Some(SCALE_CLIP_ITEMS)
        );
        assert_eq!(
            written.counts["clipboard_assets"].as_i64(),
            Some((SCALE_IMAGES * 2) as i64)
        );
        assert_eq!(
            written.counts["workspace_snapshots"].as_i64(),
            Some(SCALE_WORKSPACES)
        );
        assert_eq!(
            written.counts["workspace_snapshot_items"].as_i64(),
            Some(SCALE_WORKSPACES * 4)
        );
        assert_eq!(written.counts["action_acks"].as_i64(), Some(500));
        assert_eq!(
            written.counts["clipboard_snapshot_links"].as_i64(),
            Some(100)
        );
        assert_eq!(
            written.counts["assets"].as_i64(),
            Some((SCALE_IMAGES * 2) as i64)
        );
        assert_eq!(written.counts["archives"].as_i64(), Some(2));
        assert!(
            written.bytes > 20 * 1024 * 1024,
            "十万事件完整备份不应只有 {} 字节",
            written.bytes
        );
        assert!(
            !file_contains_line(&bundle, SCALE_SECRET),
            "http_token 等本机安全项绝不能被导出"
        );
        assert!(
            file_contains_line(&bundle, "window_rect") && file_contains_line(&bundle, "autostart"),
            "窗口/自启动等设备相关设置必须进入备份"
        );
        drop(src_db);

        let mem_before_restore = mem_snapshot();
        let mon = MonitorHandle::start(dst_db.clone());
        let started = Instant::now();
        let outcome = restore_bundle(
            &dst_root,
            dst_db.as_ref(),
            &bundle,
            &RestoreOptions::default(),
        )
        .unwrap();
        let restore_ms = started.elapsed().as_millis();
        let monitor_restore = mon.stop();
        let mem_after_restore = mem_snapshot();

        assert_eq!(outcome.state, RestoreState::Completed);
        assert_eq!(outcome.backup_kind, "full");
        assert!(!outcome.partial);
        assert!(!outcome.extended_preserved);
        assert_eq!(outcome.assets, SCALE_IMAGES * 2);
        assert_eq!(outcome.archives, 2);
        let pre_backup = outcome.pre_backup.clone().expect("必须生成恢复点");
        assert!(Path::new(&pre_backup).exists(), "恢复点必须保留");
        let pre_meta = bundle_meta(Path::new(&pre_backup)).expect("恢复点必须是合法分块备份");
        assert_eq!(pre_meta["kind"], "full");
        assert_eq!(
            pre_meta["counts"]["tasks"], 1,
            "恢复点必须包含被替换前的数据"
        );
        assert!(
            !dst_root.join("restore").exists(),
            "恢复完成后必须清理恢复日志与会话目录"
        );

        let dst_counts = dst_db.with_read(table_counts).unwrap();
        assert_eq!(dst_counts.len(), source_counts.len());
        for (table, expect) in &source_counts {
            assert_eq!(
                dst_counts.get(table).copied().unwrap_or(-1),
                *expect,
                "表 {table} 恢复后行数不一致"
            );
        }
        assert_eq!(
            query_i64(&dst_db, "SELECT COUNT(*) FROM pragma_foreign_key_check"),
            0,
            "恢复后存在外键引用不一致"
        );
        assert_eq!(expect_str0(&dst_db, "PRAGMA integrity_check"), "ok");
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COALESCE(MAX(ingest_seq), 0) FROM agent_events"
            ),
            SCALE_EVENTS,
            "事件受理水位必须在恢复后保持"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COALESCE(MAX(last_ingest_seq), 0) FROM agent_runs"
            ),
            SCALE_EVENTS,
            "轮次水位必须在恢复后保持"
        );
        assert_eq!(
            query_i64(&dst_db, "SELECT COUNT(*) FROM tasks WHERE id = 'orig-task'"),
            0,
            "完整恢复必须整体替换旧任务"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM clipboard_items WHERE id = 'target-item'"
            ),
            0,
            "完整恢复必须整体替换旧剪贴板数据"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT category FROM tasks WHERE id = ?1",
                "t-0000"
            ),
            "cat-0"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT recurrence_rule_id FROM tasks WHERE id = ?1",
                "t-0000"
            ),
            "rr-0"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id FROM task_reminders WHERE id = ?1",
                "rem-000"
            ),
            "t-0000"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id FROM task_agent_links WHERE id = ?1",
                "tal-000"
            ),
            "t-0000"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id || '|' || target_id FROM task_navigation_targets WHERE id = ?1",
                "tnt-000"
            ),
            "t-0100|nav-000"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM clipboard_assets WHERE item_id = 'c-0000'"
            ),
            2
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM clipboard_group_items WHERE group_id = 'g-000'"
            ),
            10
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id || '|' || target_id FROM clipboard_task_links WHERE id = ?1",
                "ctl-000"
            ),
            "t-0200|g-000"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id FROM workspace_snapshots WHERE id = ?1",
                "ws-000"
            ),
            "t-0300"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM workspace_snapshot_items WHERE snapshot_id = 'ws-000'"
            ),
            4
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT target_id FROM clipboard_snapshot_links WHERE id = ?1",
                "csl-000"
            ),
            "c-0000"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM action_acks WHERE event_id = 'ack-000499'"
            ),
            1
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM notification_history WHERE id = 'nt-09999'"
            ),
            1
        );

        // 每个资产文件都要恢复为与来源逐字节一致（SHA-256 + 大小 + 数据库记录）。
        let mut asset_rows = 0usize;
        dst_db
            .with_read(|c| {
                let mut stmt =
                    c.prepare("SELECT path, byte_size FROM clipboard_assets ORDER BY path")?;
                let rows =
                    stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
                for row in rows {
                    let (rel, size) = row?;
                    asset_rows += 1;
                    let (src_size, src_sha) = sha256_file(&src_clip.join(&rel))?;
                    let dst_file = dst_clip.join(&rel);
                    assert!(dst_file.exists(), "恢复后缺少剪贴板资产文件: {rel}");
                    let (dst_size, dst_sha) = sha256_file(&dst_file)?;
                    assert_eq!(src_size, dst_size, "资产 {rel} 大小不一致");
                    assert_eq!(src_sha, dst_sha, "资产 {rel} SHA-256 不一致");
                    assert_eq!(size as u64, dst_size, "资产 {rel} 数据库大小不一致");
                }
                Ok::<_, AppError>(())
            })
            .unwrap();
        assert_eq!(asset_rows, SCALE_IMAGES * 2);
        for rel in &seed.image_rels {
            let (_, src_sha) = sha256_file(&src_clip.join(rel)).unwrap();
            let (_, dst_sha) = sha256_file(&dst_clip.join(rel)).unwrap();
            assert_eq!(src_sha, dst_sha, "资产文件 {rel} 未完整恢复");
        }

        let dst_archive = crate::agents::retention::archive_dir(&dst_root);
        for name in &seed.archive_names {
            let (src_size, src_sha) = sha256_file(&src_archive.join(name)).unwrap();
            let (dst_size, dst_sha) = sha256_file(&dst_archive.join(name)).unwrap();
            assert_eq!(src_size, dst_size, "归档 {name} 大小不一致");
            assert_eq!(src_sha, dst_sha, "归档 {name} SHA-256 不一致");
        }

        for (k, v) in &seed.settings {
            let restored =
                query_setting(&dst_db, k).unwrap_or_else(|| panic!("恢复后缺少设置 {k}"));
            assert_eq!(&restored, v, "设置 {k} 未按备份恢复");
        }
        assert_eq!(
            query_setting(&dst_db, "http_token"),
            Some(json!(TARGET_LOCAL_TOKEN)),
            "目标库本机令牌绝不能被备份覆盖"
        );
        assert_eq!(query_setting(&dst_db, "theme"), Some(json!("dark")));
        assert!(
            query_setting(&dst_db, RESTORE_COMMIT_KEY).is_none(),
            "恢复完成后必须清理提交标记"
        );

        let dst_db_bytes = std::fs::metadata(dst_root.join("taskdock.db"))
            .map(|m| m.len())
            .unwrap_or(0)
            + std::fs::metadata(dst_root.join("taskdock.db-wal"))
                .map(|m| m.len())
                .unwrap_or(0);
        let peak_ws = mem_after_restore
            .1
            .max(monitor_backup.max_ws)
            .max(monitor_restore.max_ws);

        let mb = |bytes: usize| (bytes as f64 / 1_048_576.0 * 10.0).round() / 10.0;
        let evidence = json!({
            "test": "full_backup_100k_events_10k_notifications_roundtrip",
            "generated_at": now_iso(),
            "seed": {
                "ms": seed_ms,
                "events": SCALE_EVENTS,
                "notifications": SCALE_NOTIFICATIONS,
                "clipboard_items": SCALE_CLIP_ITEMS,
                "clipboard_image_items": SCALE_IMAGES,
                "clipboard_assets": SCALE_IMAGES * 2,
                "workspaces": SCALE_WORKSPACES,
                "tasks": 1_000,
            },
            "backup": {
                "ms": backup_ms,
                "bytes": written.bytes,
                "sha256": written.sha256,
                "counts": written.counts.clone(),
                "sqlite_read_latency_us": monitor_backup.stats.clone(),
                "observed_max_ws_bytes": monitor_backup.max_ws,
            },
            "restore": {
                "ms": restore_ms,
                "state": outcome.state.as_str(),
                "assets": outcome.assets,
                "archives": outcome.archives,
                "partial": outcome.partial,
                "backup_kind": outcome.backup_kind,
                "pre_backup": outcome.pre_backup.clone(),
                "sqlite_read_latency_us": monitor_restore.stats.clone(),
                "observed_max_ws_bytes": monitor_restore.max_ws,
            },
            "memory_mb": {
                "baseline": mb(mem_baseline.0),
                "after_backup": mb(mem_after_backup.0),
                "before_restore": mb(mem_before_restore.0),
                "after_restore": mb(mem_after_restore.0),
                "observed_peak": mb(peak_ws),
            },
            "sizes": {
                "source_db_bytes": source_db_bytes,
                "dst_db_bytes": dst_db_bytes,
                "bundle_bytes": written.bytes,
            },
        });
        let evidence_json = serde_json::to_string_pretty(&evidence).unwrap();
        let evidence_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("acceptance");
        std::fs::create_dir_all(&evidence_dir).unwrap();
        let evidence_path = evidence_dir.join("v05-scale-100k.json");
        std::fs::write(&evidence_path, &evidence_json).unwrap();

        eprintln!(
            "SCALE backup: bytes={} ms={} assets={} archives={} sha256={}",
            written.bytes, backup_ms, outcome.assets, outcome.archives, written.sha256
        );
        eprintln!(
            "SCALE restore: ms={} state={} pre_backup={}",
            restore_ms,
            outcome.state.as_str(),
            pre_backup
        );
        eprintln!(
            "SCALE memory_mb: baseline={} after_backup={} before_restore={} after_restore={} observed_peak={}",
            mb(mem_baseline.0),
            mb(mem_after_backup.0),
            mb(mem_before_restore.0),
            mb(mem_after_restore.0),
            mb(peak_ws)
        );
        eprintln!(
            "SCALE sqlite_latency_us backup: n={} p50={} p95={} p99={} max={} errors={}",
            monitor_backup.stats.n,
            monitor_backup.stats.p50_us,
            monitor_backup.stats.p95_us,
            monitor_backup.stats.p99_us,
            monitor_backup.stats.max_us,
            monitor_backup.stats.errors
        );
        eprintln!(
            "SCALE sqlite_latency_us restore: n={} p50={} p95={} p99={} max={} errors={}",
            monitor_restore.stats.n,
            monitor_restore.stats.p50_us,
            monitor_restore.stats.p95_us,
            monitor_restore.stats.p99_us,
            monitor_restore.stats.max_us,
            monitor_restore.stats.errors
        );
        eprintln!("SCALE_EVIDENCE_FILE {}", evidence_path.display());
        eprintln!(
            "SCALE_EVIDENCE {}",
            serde_json::to_string(&evidence).unwrap()
        );

        drop(dst_db);
        std::fs::remove_dir_all(&src_root).ok();
        std::fs::remove_dir_all(&dst_root).ok();
    }
