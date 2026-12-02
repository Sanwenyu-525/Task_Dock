//! 全量规模测试的种子、监视与查询辅助。

use super::*;

    pub(crate) const SCALE_SOURCE: &str = "scale-agent";
    pub(crate) const SCALE_EVENTS: i64 = 100_000;
    pub(crate) const SCALE_NOTIFICATIONS: i64 = 10_000;
    pub(crate) const SCALE_CLIP_ITEMS: i64 = 5_000;
    pub(crate) const SCALE_IMAGES: usize = 250;
    pub(crate) const SCALE_WORKSPACES: i64 = 100;
    pub(crate) const SCALE_SECRET: &str = "SCALE-SECRET-TOKEN-DO-NOT-EXPORT-7f3a";
    pub(crate) const TARGET_LOCAL_TOKEN: &str = "TARGET-LOCAL-TOKEN-KEEP-ME";

    pub(crate) struct ScaleSeed {
        pub image_rels: Vec<String>,
        pub archive_names: Vec<String>,
        pub settings: Vec<(String, serde_json::Value)>,
    }

    pub(crate) fn seed_full_scale(db: &Db, clipboard_root: &Path, archive_root: &Path) -> ScaleSeed {
        std::fs::create_dir_all(clipboard_root.join("images")).unwrap();
        std::fs::create_dir_all(clipboard_root.join("thumbs")).unwrap();
        std::fs::create_dir_all(archive_root).unwrap();

        let mut image_rels = Vec::with_capacity(SCALE_IMAGES * 2);
        for i in 0..SCALE_IMAGES {
            let mut rgba = vec![0u8; 96 * 96 * 4];
            for (px, px4) in rgba.chunks_exact_mut(4).enumerate() {
                let x = (px % 96) as u8;
                let y = (px / 96) as u8;
                px4[0] = x.wrapping_mul(3).wrapping_add(i as u8);
                px4[1] = y.wrapping_mul(5).wrapping_add((i * 2) as u8);
                px4[2] = x ^ y;
                px4[3] = 255;
            }
            let png = crate::clipboard::image::encode_png(&rgba, 96, 96).unwrap();
            let img_rel = format!("images/img-{i:03}.png");
            std::fs::write(clipboard_root.join(&img_rel), &png).unwrap();

            let mut thumb_rgba = vec![0u8; 32 * 32 * 4];
            for (px, px4) in thumb_rgba.chunks_exact_mut(4).enumerate() {
                let x = (px % 32) as u8;
                let y = (px / 32) as u8;
                px4[0] = x.wrapping_add(i as u8);
                px4[1] = y;
                px4[2] = (x ^ y).wrapping_add(1);
                px4[3] = 255;
            }
            let thumb = crate::clipboard::image::encode_png(&thumb_rgba, 32, 32).unwrap();
            let thumb_rel = format!("thumbs/img-{i:03}.png");
            std::fs::write(clipboard_root.join(&thumb_rel), &thumb).unwrap();

            image_rels.push(img_rel);
            image_rels.push(thumb_rel);
        }

        let mut archive_names = Vec::new();
        for (a, day) in [(0usize, 29u32), (1usize, 28u32)] {
            let name = format!("events-2026-10-{day:02}.jsonl");
            let file = File::create(archive_root.join(&name)).unwrap();
            let mut out = BufWriter::new(file);
            for i in 0..40_000 {
                writeln!(
                    out,
                    "{{\"id\":\"arch-{a}-{i}\",\"state\":\"completed\",\"seq\":{i}}}"
                )
                .unwrap();
            }
            out.flush().unwrap();
            archive_names.push(name);
        }

        let settings: Vec<(String, serde_json::Value)> = vec![
            ("theme", json!("dark")),
            ("mode", json!("compact")),
            ("material", json!("solid")),
            ("auto_backup", json!(false)),
            ("backup_retain_days", json!(30)),
            ("clipboard_enabled", json!(true)),
            ("clipboard_retention_days", json!(90)),
            ("clipboard_max_items", json!(5_000)),
            ("clipboard_max_storage_mb", json!(1_024)),
            ("workspace_enabled", json!(true)),
            ("actions_enabled", json!(true)),
            ("notify_agent", json!(false)),
            ("http_port", json!(47_654)),
            ("nav_prefer_focus", json!(false)),
            (
                "window_rect",
                json!({"x": 10, "y": 20, "width": 1280, "height": 800}),
            ),
            ("snap_state", json!({"edge": "right", "offset": 12})),
            ("nav_window_memory", json!({"nav-000": {"x": 1, "y": 2}})),
            ("autostart", json!(true)),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();

        db.with_conn(|c| {
            let now = now_iso();
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO agent_sources (id,display_name,kind,enabled,verified,transport_verified,homepage,note,config,adapter,icon,hidden,last_event_at,created_at,updated_at)
                 VALUES (?1,?2,'transport',1,1,1,'','','{}','scale','',0,?3,?3,?3)",
                rusqlite::params![SCALE_SOURCE, "Scale Agent", now],
            )?;
            tx.execute(
                "INSERT INTO agent_instances (id,source_id,instance_key,display_name,exe_path,first_seen_at,last_seen_at,meta)
                 VALUES ('scale-inst',?1,'inst-key','Scale Instance','',?2,?2,'{}')",
                rusqlite::params![SCALE_SOURCE, now],
            )?;
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO agent_sessions (id,source_id,external_id,title,status,first_seen_at,last_seen_at,last_run_id,instance_id)
                     VALUES (?1,?2,?3,?4,?5,?6,?6,NULL,'scale-inst')",
                )?;
                for i in 0..10i64 {
                    stmt.execute(rusqlite::params![
                        format!("s-{i}"),
                        SCALE_SOURCE,
                        format!("ext-s-{i}"),
                        format!("规模会话 {i}"),
                        if i == 0 { "running" } else { "idle" },
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO agent_runs (id,session_id,source_id,external_run_id,task_title,status,started_at,updated_at,ended_at,pending_items,meta,instance_id,parent_run_id,last_ingest_seq,last_event_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?7,NULL,'[]','{}','scale-inst',NULL,?8,?7)",
                )?;
                for i in 0..100i64 {
                    stmt.execute(rusqlite::params![
                        format!("r-{i:03}"),
                        format!("s-{}", i % 10),
                        SCALE_SOURCE,
                        format!("ext-r-{i:03}"),
                        format!("规模轮次 {i}"),
                        if i == 99 { "running" } else { "completed" },
                        now,
                        (i + 1) * 1_000,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO agent_events (id,source_id,session_external_id,run_external_id,event_type,state,message,received_at,schema_version,event_id,instance_id,parent_run_id,occurred_at,transport,evidence_type,confidence,dedupe_key,ingest_seq)
                     VALUES (?1,'scale-agent',?2,?3,'status',?4,'progress',?5,2,?1,'scale-inst',NULL,?5,'http','observed',1.0,?1,?6)",
                )?;
                for i in 0..SCALE_EVENTS {
                    let seq = i + 1;
                    stmt.execute(rusqlite::params![
                        format!("ev-{i:06}"),
                        format!("ext-s-{}", i % 10),
                        format!("ext-r-{:03}", i % 100),
                        if seq % 3 == 0 { "completed" } else { "running" },
                        now,
                        seq,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO notification_history (id,kind,title,body,ref_type,ref_id,occurrence,is_read,created_at)
                     VALUES (?1,'scale','规模验收通知','',NULL,NULL,NULL,?2,?3)",
                )?;
                for i in 0..SCALE_NOTIFICATIONS {
                    stmt.execute(rusqlite::params![format!("nt-{i:05}"), i % 2, now])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO task_categories (id,name,color,sort_order,created_at)
                     VALUES (?1,?2,'#6366f1',?3,?4)",
                )?;
                for i in 0..10 {
                    stmt.execute(rusqlite::params![
                        format!("cat-{i}"),
                        format!("分类 {i}"),
                        i,
                        now
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO recurrence_rules (id,freq,interval,by_weekday,by_monthday,until,anchor,created_at)
                     VALUES (?1,'daily',1,'[]',NULL,NULL,'',?2)",
                )?;
                for i in 0..10 {
                    stmt.execute(rusqlite::params![format!("rr-{i}"), now])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO tasks (id,title,description,priority,status,category,tags,due_at,remind_at,advance_minutes,recurrence_rule_id,created_at,updated_at,completed_at)
                     VALUES (?1,?2,'',?3,?4,?5,'[]',?6,NULL,0,?7,?8,?8,?9)",
                )?;
                for i in 0..1_000i64 {
                    let completed = i % 10 == 0;
                    stmt.execute(rusqlite::params![
                        format!("t-{i:04}"),
                        format!("规模任务 {i}"),
                        i % 4,
                        if completed { "completed" } else { "pending" },
                        format!("cat-{}", i % 10),
                        format!("2026-11-{:02}T09:00:00+00:00", (i % 28) + 1),
                        format!("rr-{}", i % 10),
                        now,
                        if completed { Some(now.clone()) } else { None },
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO task_reminders (id,task_id,remind_at,occurrence,kind,fired,fired_at)
                     VALUES (?1,?2,?3,?4,'due',?5,?6)",
                )?;
                for i in 0..200i64 {
                    stmt.execute(rusqlite::params![
                        format!("rem-{i:03}"),
                        format!("t-{i:04}"),
                        format!("2026-11-{:02}T10:00:00+00:00", (i % 28) + 1),
                        format!("occ-{i}"),
                        i % 2,
                        if i % 2 == 0 { Some(now.clone()) } else { None },
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO task_agent_links (id,task_id,source_id,session_external_id,run_external_id,created_at,origin)
                     VALUES (?1,?2,'scale-agent',?3,?4,?5,'user')",
                )?;
                for i in 0..100i64 {
                    stmt.execute(rusqlite::params![
                        format!("tal-{i:03}"),
                        format!("t-{i:04}"),
                        format!("ext-s-{}", i % 10),
                        format!("ext-r-{i:03}"),
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO navigation_targets (id,display_name,target_type,app_key,exe_path,launch_args,working_dir,app_user_model_id,url,path,agent_source_id,agent_session_id,window_title_hint,icon,category,favorite,hidden,last_used_at,use_count,created_at,updated_at)
                     VALUES (?1,?2,?3,?4,?5,'','','',?6,?7,?8,?9,'','','',0,0,?10,0,?10,?10)",
                )?;
                for i in 0..100i64 {
                    let (kind, app_key, exe, url, path, src, sess) = match i % 5 {
                        0 => (
                            "url",
                            format!("https://example.com/{i}"),
                            String::new(),
                            format!("https://example.com/{i}"),
                            String::new(),
                            String::new(),
                            String::new(),
                        ),
                        1 => (
                            "file",
                            format!("c:/scale/file-{i}.txt"),
                            String::new(),
                            String::new(),
                            format!("C:/scale/file-{i}.txt"),
                            String::new(),
                            String::new(),
                        ),
                        2 => (
                            "directory",
                            format!("c:/scale/dir-{i}"),
                            String::new(),
                            String::new(),
                            format!("C:/scale/dir-{i}"),
                            String::new(),
                            String::new(),
                        ),
                        3 => (
                            "application",
                            format!("c:/apps/app-{i}.exe"),
                            format!("C:/Apps/app-{i}.exe"),
                            String::new(),
                            String::new(),
                            String::new(),
                            String::new(),
                        ),
                        _ => (
                            "agent_session",
                            format!("scale-agent/ext-s-{}", i % 10),
                            String::new(),
                            String::new(),
                            String::new(),
                            SCALE_SOURCE.to_string(),
                            format!("ext-s-{}", i % 10),
                        ),
                    };
                    stmt.execute(rusqlite::params![
                        format!("nav-{i:03}"),
                        format!("目标 {i}"),
                        kind,
                        app_key,
                        exe,
                        url,
                        path,
                        src,
                        sess,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO task_navigation_targets (id,task_id,target_id,display_order,is_default,launch_behavior,created_at,window_identity,window_fallback)
                     VALUES (?1,?2,?3,0,?4,'default',?5,NULL,'reselect')",
                )?;
                for i in 0..100i64 {
                    stmt.execute(rusqlite::params![
                        format!("tnt-{i:03}"),
                        format!("t-{:04}", i + 100),
                        format!("nav-{i:03}"),
                        (i == 0) as i64,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO navigation_log (id,target_id,target_name,requested_action,actual_action,success,fallback_used,reason,verification_level,created_at)
                     VALUES (?1,?2,?3,'launch','launch',1,0,'','observed',?4)",
                )?;
                for i in 0..500i64 {
                    stmt.execute(rusqlite::params![
                        format!("nl-{i:04}"),
                        format!("nav-{:03}", i % 100),
                        format!("目标 {}", i % 100),
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                     VALUES (?1,?2,?3,'',?4,?5,?6,'scale','Scale App',?7,?8,'[]',?9,?10,1,?11,?11)",
                )?;
                for i in 0..SCALE_CLIP_ITEMS {
                    let image = (i as usize) < SCALE_IMAGES;
                    let (kind, text, preview, width, height, byte_size) = if image {
                        let idx = i as usize;
                        let size = std::fs::metadata(
                            clipboard_root.join(format!("images/img-{idx:03}.png")),
                        )
                        .unwrap()
                        .len() as i64;
                        (
                            "image",
                            String::new(),
                            format!("[image {idx}]"),
                            Some(96i64),
                            Some(96i64),
                            size,
                        )
                    } else {
                        let text = format!(
                            "剪贴板文本 {i} 真实内容用于规模验收 {}",
                            "x".repeat(40)
                        );
                        let byte_size = text.len() as i64;
                        (
                            "text",
                            text.clone(),
                            text.chars().take(40).collect::<String>(),
                            None,
                            None,
                            byte_size,
                        )
                    };
                    stmt.execute(rusqlite::params![
                        format!("c-{i:04}"),
                        kind,
                        text,
                        preview,
                        format!("hash-{i:05}"),
                        byte_size,
                        width,
                        height,
                        (i % 100 == 0) as i64,
                        (i % 137 == 0) as i64,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_assets (id,item_id,role,path,byte_size,width,height,created_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                )?;
                for idx in 0..SCALE_IMAGES {
                    let item = format!("c-{idx:04}");
                    let img_rel = format!("images/img-{idx:03}.png");
                    let thumb_rel = format!("thumbs/img-{idx:03}.png");
                    let img_size = std::fs::metadata(clipboard_root.join(&img_rel))
                        .unwrap()
                        .len() as i64;
                    let thumb_size = std::fs::metadata(clipboard_root.join(&thumb_rel))
                        .unwrap()
                        .len() as i64;
                    stmt.execute(rusqlite::params![
                        format!("ca-img-{idx:03}"),
                        &item,
                        "image",
                        &img_rel,
                        img_size,
                        96i64,
                        96i64,
                        now,
                    ])?;
                    stmt.execute(rusqlite::params![
                        format!("ca-thumb-{idx:03}"),
                        &item,
                        "thumb",
                        &thumb_rel,
                        thumb_size,
                        32i64,
                        32i64,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_groups (id,name,mode,status,favorite,pinned,created_at,updated_at,closed_at)
                     VALUES (?1,?2,'manual','closed',?3,0,?4,?4,?4)",
                )?;
                for i in 0..50i64 {
                    stmt.execute(rusqlite::params![
                        format!("g-{i:03}"),
                        format!("分组 {i}"),
                        (i % 5 == 0) as i64,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_group_items (group_id,item_id,position,origin,added_at)
                     VALUES (?1,?2,?3,'manual',?4)",
                )?;
                for i in 0..500i64 {
                    stmt.execute(rusqlite::params![
                        format!("g-{:03}", i / 10),
                        format!("c-{i:04}"),
                        i % 10,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_task_links (id,task_id,target_type,target_id,created_at)
                     VALUES (?1,?2,?3,?4,?5)",
                )?;
                for i in 0..100i64 {
                    let (target_type, target_id) = if i < 50 {
                        ("group", format!("g-{i:03}"))
                    } else {
                        ("item", format!("c-{:04}", i - 50))
                    };
                    stmt.execute(rusqlite::params![
                        format!("ctl-{i:03}"),
                        format!("t-{:04}", i + 200),
                        target_type,
                        target_id,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_paste_jobs (id,group_id,target_title,target_exe,status,total,sent,started_at,ended_at,message,remaining_items,restored)
                     VALUES (?1,?2,'目标窗口','target.exe','done',4,4,?3,?3,'','[]',0)",
                )?;
                for i in 0..100i64 {
                    stmt.execute(rusqlite::params![
                        format!("pj-{i:03}"),
                        format!("g-{:03}", i % 50),
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO workspace_snapshots (id,task_id,name,note,source,item_count,created_at,updated_at,last_restored_at,restore_count)
                     VALUES (?1,?2,?3,'','task',4,?4,?4,?4,?5)",
                )?;
                for i in 0..SCALE_WORKSPACES {
                    stmt.execute(rusqlite::params![
                        format!("ws-{i:03}"),
                        format!("t-{:04}", i + 300),
                        format!("工作现场 {i}"),
                        now,
                        i,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO workspace_snapshot_items (id,snapshot_id,display_order,item_kind,display_name,target_id,app_key,exe_path,launch_args,working_dir,app_user_model_id,url,path,agent_source_id,agent_session_id,window_title_hint,window_class,window_title,restore_note,last_result,last_verification,last_restored_at)
                     VALUES (?1,?2,?3,?4,?5,?6,'','','','','',?7,?8,'','','','','','','','observed',?9)",
                )?;
                for i in 0..SCALE_WORKSPACES {
                    for j in 0..4i64 {
                        let nav = format!("nav-{:03}", (i * 4 + j) % 100);
                        let (kind, url, path) = match j {
                            0 => ("application", String::new(), String::new()),
                            1 => ("url", format!("https://example.com/ws/{i}/{j}"), String::new()),
                            2 => (
                                "file",
                                String::new(),
                                format!("C:/scale/ws/{i}/file-{j}.txt"),
                            ),
                            _ => ("directory", String::new(), format!("C:/scale/ws/{i}/dir-{j}")),
                        };
                        stmt.execute(rusqlite::params![
                            format!("wsi-{i:03}-{j}"),
                            format!("ws-{i:03}"),
                            j,
                            kind,
                            format!("现场项 {i}-{j}"),
                            nav,
                            url,
                            path,
                            now,
                        ])?;
                    }
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_snapshot_links (id,snapshot_id,target_type,target_id,created_at)
                     VALUES (?1,?2,?3,?4,?5)",
                )?;
                for i in 0..100i64 {
                    let (target_type, target_id) = if i < 50 {
                        ("item", format!("c-{i:04}"))
                    } else {
                        ("group", format!("g-{:03}", i - 50))
                    };
                    stmt.execute(rusqlite::params![
                        format!("csl-{i:03}"),
                        format!("ws-{i:03}"),
                        target_type,
                        target_id,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt =
                    tx.prepare("INSERT INTO action_acks (event_id,acked_at) VALUES (?1,?2)")?;
                // 不与 agent_events 的 ev-* 撞 ID：导入后的 origin 回填会把事件级
                // ack 展开成 run: 级 ack，撞 ID 会让「恢复后行数一致」断言失真。
                for i in 0..500i64 {
                    stmt.execute(rusqlite::params![format!("ack-{i:06}"), now])?;
                }
            }
            for (k, v) in &settings {
                tx.execute(
                    "INSERT INTO application_settings (key,value,updated_at) VALUES (?1,?2,?3)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    rusqlite::params![k, serde_json::to_string(v).expect("设置序列化"), now],
                )?;
            }
            tx.execute(
                "INSERT INTO application_settings (key,value,updated_at) VALUES ('http_token',?1,?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![format!("\"{}\"", SCALE_SECRET), now],
            )?;
            tx.commit()?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        ScaleSeed {
            image_rels,
            archive_names,
            settings,
        }
    }

    pub(crate) fn seed_restore_target(db: &Db, clipboard_root: &Path) {
        std::fs::create_dir_all(clipboard_root.join("images")).unwrap();
        // 无资产表引用的旧文件：恢复提交时必须被同路径的新资产原子替换
        std::fs::write(clipboard_root.join("images/img-000.png"), b"STALE-IMAGE").unwrap();
        db.with_conn(|c| {
            let now = now_iso();
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at)
                 VALUES ('orig-task','原始任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,file_paths,created_at,last_seen_at)
                 VALUES ('target-item','text','本机旧内容','','旧内容','target-hash',12,'','','[]',?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO application_settings (key,value,updated_at) VALUES ('http_token',?1,?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![format!("\"{}\"", TARGET_LOCAL_TOKEN), now],
            )?;
            c.execute(
                "INSERT INTO application_settings (key,value,updated_at) VALUES ('theme','\"light\"',?1)
                 ON CONFLICT(key) DO UPDATE SET value = '\"light\"', updated_at = excluded.updated_at",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    #[derive(Default, Serialize, Clone)]
    pub(crate) struct LatencyStats {
        pub n: usize,
        pub p50_us: u64,
        pub p95_us: u64,
        pub p99_us: u64,
        pub max_us: u64,
        pub errors: usize,
    }

    pub(crate) struct MonitorOutput {
        pub stats: LatencyStats,
        pub max_ws: usize,
    }

    pub(crate) struct MonitorHandle {
        stop: Arc<AtomicBool>,
        handle: Option<JoinHandle<MonitorOutput>>,
    }

    pub(crate) fn percentile(sorted: &[u64], p: f64) -> u64 {
        if sorted.is_empty() {
            return 0;
        }
        let idx = (((sorted.len() - 1) as f64) * p).round() as usize;
        sorted[idx.min(sorted.len() - 1)]
    }

    pub(crate) fn mem_snapshot() -> (usize, usize) {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::ProcessStatus::{
                GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
            };
            use windows_sys::Win32::System::Threading::GetCurrentProcess;
            let mut counters = PROCESS_MEMORY_COUNTERS {
                cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
                ..Default::default()
            };
            if GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) != 0 {
                return (counters.WorkingSetSize, counters.PeakWorkingSetSize);
            }
            (0, 0)
        }
        #[cfg(not(windows))]
        {
            (0, 0)
        }
    }

    impl MonitorHandle {
        pub(crate) fn start(db: Arc<Db>) -> Self {
            let stop = Arc::new(AtomicBool::new(false));
            let flag = stop.clone();
            let handle = std::thread::spawn(move || {
                let baseline_ws = mem_snapshot().0;
                let mut max_ws = baseline_ws;
                let mut samples: Vec<u64> = Vec::new();
                let mut errors = 0usize;
                while !flag.load(AtomicOrdering::Relaxed) {
                    let (ws, _) = mem_snapshot();
                    max_ws = max_ws.max(ws);
                    let started = Instant::now();
                    let query = db.with_read(|c| {
                        c.query_row(
                            "SELECT COUNT(*) FROM tasks WHERE status='pending'",
                            [],
                            |r| r.get::<_, i64>(0),
                        )
                        .map_err(AppError::from)
                    });
                    match query {
                        Ok(_) => samples.push(started.elapsed().as_micros() as u64),
                        Err(_) => errors += 1,
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                let mut stats = LatencyStats {
                    n: samples.len(),
                    errors,
                    ..Default::default()
                };
                if !samples.is_empty() {
                    samples.sort_unstable();
                    stats.p50_us = percentile(&samples, 0.50);
                    stats.p95_us = percentile(&samples, 0.95);
                    stats.p99_us = percentile(&samples, 0.99);
                    stats.max_us = *samples.last().unwrap();
                }
                MonitorOutput { stats, max_ws }
            });
            Self {
                stop,
                handle: Some(handle),
            }
        }

        pub(crate) fn stop(mut self) -> MonitorOutput {
            self.stop.store(true, AtomicOrdering::Relaxed);
            self.handle.take().unwrap().join().unwrap()
        }
    }

    pub(crate) fn query_i64(db: &Db, sql: &str) -> i64 {
        db.with_read(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
            .unwrap()
    }

    pub(crate) fn expect_str0(db: &Db, sql: &str) -> String {
        db.with_read(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
            .unwrap()
    }

    pub(crate) fn expect_str1(db: &Db, sql: &str, p: &str) -> String {
        db.with_read(|c| c.query_row(sql, [p], |r| r.get(0)).map_err(AppError::from))
            .unwrap()
    }

    pub(crate) fn query_setting(db: &Db, key: &str) -> Option<serde_json::Value> {
        db.with_read(|c| {
            Ok(c.query_row(
                "SELECT value FROM application_settings WHERE key = ?1",
                [key],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok()))
        })
        .unwrap()
    }

    pub(crate) fn file_contains_line(path: &Path, needle: &str) -> bool {
        let file = File::open(path).expect("打开备份文件");
        BufReader::new(file)
            .lines()
            .any(|line| line.map(|l| l.contains(needle)).unwrap_or(false))
    }
