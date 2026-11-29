//! data 模块单元测试（自 commands/data.rs 拆出，用例与断言不变）。

    use super::*;

    fn seed_voice_pack(db: &Db) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO voice_packs (id,name,created_at,updated_at) VALUES ('00000000-0000-0000-0000-000000000003','保留包',?1,?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_assets (id,sha256,media_type,duration_ms,size_bytes,created_at) VALUES ('asset-keep',?1,'audio/wav',1000,4,?2)",
                rusqlite::params!["a".repeat(64), now],
            )?;
            conn.execute(
                "INSERT INTO voice_pack_assets (pack_id,asset_id,display_name,created_at) VALUES ('00000000-0000-0000-0000-000000000003','asset-keep','keep.wav',?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_bindings (pack_id,event_kind,asset_id) VALUES ('00000000-0000-0000-0000-000000000003','agent_done','asset-keep')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        db.set_setting(
            "tts_voice_pack_id",
            serde_json::json!("00000000-0000-0000-0000-000000000003"),
        )
        .unwrap();
        db.set_setting("tts_voice_pack_enabled", serde_json::json!(true))
            .unwrap();
    }

    fn registry_for(tables: &[&str]) -> serde_json::Value {
        serde_json::Value::Array(
            tables
                .iter()
                .map(|table| serde_json::json!({"table": table}))
                .collect(),
        )
    }

    #[test]
    fn voice_tables_restore_has_missing_empty_and_declared_missing_states() {
        let db = memdb();
        seed_voice_pack(&db);
        let old_header = serde_json::json!({
            "extended_modules": true,
            "registry": registry_for(&[]),
        });
        let old = parse_extended(&db, &old_header, SectionSource::Value(&old_header)).unwrap();
        assert!(old.active);
        assert!(!old.tables.contains_key("voice_packs"));
        import_parsed_with(
            &db,
            ParsedImport {
                extended: old,
                ..Default::default()
            },
            &ImportOptions {
                allow_extended: true,
                ..Default::default()
            },
        )
        .unwrap();
        let retained: i64 = db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM voice_packs", [], |row| row.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(retained, 1, "旧 registry 未包含语音表时必须保留现有语音包");
        assert_eq!(
            db.get_setting("tts_voice_pack_id").unwrap(),
            Some(serde_json::json!("00000000-0000-0000-0000-000000000003"))
        );

        let voice_tables = [
            "voice_packs",
            "voice_assets",
            "voice_pack_assets",
            "voice_bindings",
        ];
        let empty_header = serde_json::json!({
            "extended_modules": true,
            "registry": registry_for(&voice_tables),
            "voice_packs": [],
            "voice_assets": [],
            "voice_pack_assets": [],
            "voice_bindings": [],
        });
        let empty =
            parse_extended(&db, &empty_header, SectionSource::Value(&empty_header)).unwrap();
        assert!(voice_tables
            .iter()
            .all(|table| empty.tables.contains_key(table)));
        import_parsed_with(
            &db,
            ParsedImport {
                extended: empty,
                ..Default::default()
            },
            &ImportOptions {
                allow_extended: true,
                ..Default::default()
            },
        )
        .unwrap();
        let remaining: i64 = db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM voice_packs", [], |row| row.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(remaining, 0, "显式空表必须清空现有语音数据");

        let incomplete = serde_json::json!({
            "extended_modules": true,
            "registry": registry_for(&["voice_packs"]),
        });
        let err = parse_extended(&db, &incomplete, SectionSource::Value(&incomplete)).unwrap_err();
        assert!(err.to_string().contains("voice_packs"));
    }
    use crate::agents::{ingest_core, AgentEvent, Transport};
    use rusqlite::OptionalExtension;

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn strip_volatile(v: serde_json::Value) -> serde_json::Value {
        let mut v = v;
        if let Some(obj) = v.as_object_mut() {
            obj.remove("exported_at");
        }
        v
    }

    fn seed_full(db: &Db) {
        // 任务 + 重复规则 + 已触发/未触发提醒 + 分类 + 通知
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO recurrence_rules (id, freq, interval, by_weekday, by_monthday, until, anchor, created_at)
                 VALUES ('rule-1','daily',1,'[]',NULL,NULL,'2026-10-20',?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, due_at, remind_at, advance_minutes, recurrence_rule_id, created_at, updated_at, completed_at)
                 VALUES ('task-1','验收任务','内容',1,'pending','工作','[\"a\",\"b\"]','2026-10-26T02:00:00+00:00','2026-10-26T01:30:00+00:00',30,'rule-1',?1,?1,NULL)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO task_reminders (id, task_id, remind_at, occurrence, kind, fired, fired_at)
                 VALUES ('rem-1','task-1','2026-10-26T01:30:00+00:00','2026-10-26T01:30:00+00:00','advance',0,NULL)",
                [],
            )?;
            c.execute(
                "INSERT INTO task_reminders (id, task_id, remind_at, occurrence, kind, fired, fired_at)
                 VALUES ('rem-2','task-1','2026-10-25T01:30:00+00:00','2026-10-25T01:30:00+00:00','due',1,'2026-10-25T01:30:00+00:00')",
                [],
            )?;
            c.execute(
                "INSERT INTO task_categories (id, name, color, sort_order, created_at) VALUES ('cat-1','工作','#6366f1',0,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO notification_history (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at)
                 VALUES ('n-1','reminder','任务提醒','body','task','task-1','2026-10-25T01:30:00+00:00',0,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, run_external_id, created_at)
                 VALUES ('link-1','task-1','codex','s-1','r-1',?1)",
                rusqlite::params![now],
            )?;
            // v3 导航配置：普通应用目标 + Agent 会话目标 + 两条任务关联 + 一条流水
            c.execute(
                "INSERT INTO navigation_targets
                   (id, display_name, target_type, app_key, exe_path, launch_args, working_dir,
                    app_user_model_id, url, path, agent_source_id, agent_session_id,
                    window_title_hint, icon, category, favorite, hidden, last_used_at,
                    use_count, created_at, updated_at)
                 VALUES ('nt-app','记事本','application','c:\\windows\\notepad.exe',
                    'C:\\Windows\\notepad.exe','--flag \"C:\\My Dir\"','','','','','','','',
                    '','dev',1,0,'2026-10-25T01:00:00+00:00',7,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO navigation_targets
                   (id, display_name, target_type, app_key, exe_path, launch_args, working_dir,
                    app_user_model_id, url, path, agent_source_id, agent_session_id,
                    window_title_hint, icon, category, favorite, hidden, last_used_at,
                    use_count, created_at, updated_at)
                 VALUES ('nt-agent','Codex 联调会话','agent_session','codex:s-1',
                    '','','','','','','codex','s-1','','','',0,0,NULL,0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO task_navigation_targets
                   (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
                 VALUES ('tnl-1','task-1','nt-app',0,1,'focus_or_launch',?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO task_navigation_targets
                   (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
                 VALUES ('tnl-2','task-1','nt-agent',1,0,'resume_session',?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO navigation_log
                   (id, target_id, target_name, requested_action, actual_action, success,
                    fallback_used, reason, verification_level, created_at)
                 VALUES ('nl-1','nt-app','记事本','open_app','open_app',1,0,'','process-spawned',?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        // Agent 数据经真实状态机写入
        let ingest = |ev: AgentEvent, t: Transport| {
            db.with_conn(|conn| {
                let tx = conn.unchecked_transaction()?;
                ingest_core(&tx, &ev, &now_iso(), t)?;
                tx.commit()?;
                Ok::<_, AppError>(())
            })
            .unwrap();
        };
        let mk = |session: &str, run: Option<&str>, state: &str| {
            let mut e = AgentEvent {
                source_id: "codex".into(),
                session_id: session.into(),
                run_id: run.map(|s| s.to_string()),
                state: state.into(),
                ..Default::default()
            };
            e.task_title = Some("联调任务".into());
            e.transport = Some("fake-client-claim".into());
            e
        };
        ingest(mk("s-1", Some("r-1"), "running"), Transport::Http);
        ingest(mk("s-1", Some("r-1"), "completed"), Transport::Http);
        // 自测事件（隔离验证）
        ingest(
            mk("taskdock-selftest-codex", None, "running"),
            Transport::Http,
        );
        db.set_setting("theme", serde_json::json!("dark")).unwrap();
    }

    #[test]
    fn export_import_export_roundtrip_is_consistent() {
        let db1 = memdb();
        seed_full(&db1);
        let v1 = strip_volatile(collect(&db1).unwrap());

        // 导入到已有数据的库（整体替换语义）
        let db2 = memdb();
        seed_light(&db2);
        import_value(&db2, &v1).unwrap();
        let v2 = strip_volatile(collect(&db2).unwrap());
        assert_eq!(v1, v2, "export → import → export 必须语义一致");

        // 原生类型绑定：fired/is_read 为 INTEGER，不是 TEXT 'true'
        let fired_type: String = db2
            .with_conn(|c| {
                c.query_row(
                    "SELECT typeof(fired) FROM task_reminders WHERE id = 'rem-1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(fired_type, "integer", "布尔必须绑定为 SQLite INTEGER");
        let fired_val: i64 = db2
            .with_conn(|c| {
                c.query_row(
                    "SELECT fired FROM task_reminders WHERE id = 'rem-2'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(fired_val, 1, "导入的 fired=1 保持触发语义");
        // 全表恢复
        for (table, expect) in [
            ("tasks", 1),
            ("recurrence_rules", 1),
            ("task_reminders", 2),
            ("task_agent_links", 1),
            ("task_categories", 1),
            ("agent_sources", 0), // upsert 合并：≥9 个预置来源
            ("agent_sessions", 2),
            ("agent_runs", 2),
            ("agent_events", 3),
            // v0.7 通知系统：seed 的真实通道 running 首跳也产生一条执行中通知
            ("notification_history", 3),
            ("navigation_targets", 2),
            ("task_navigation_targets", 2),
            ("navigation_log", 1),
        ] {
            if table == "agent_sources" {
                let n: i64 = db2
                    .with_conn(|c| {
                        c.query_row("SELECT COUNT(*) FROM agent_sources", [], |r| r.get(0))
                            .map_err(AppError::from)
                    })
                    .unwrap();
                assert!(n >= 9, "来源注册表应保留预置来源，实际 {}", n);
                continue;
            }
            let n: i64 = db2
                .with_conn(|c| {
                    c.query_row(&format!("SELECT COUNT(*) FROM {}", table), [], |r| r.get(0))
                        .map_err(AppError::from)
                })
                .unwrap();
            assert_eq!(n, expect, "{} 恢复数量不符", table);
        }
        // 设置恢复
        let theme = db2.get_setting("theme").unwrap().unwrap();
        assert_eq!(theme, serde_json::json!("dark"));
        // http_token 不随导出流转
        assert!(v1["settings"].get("http_token").is_none());

        // v3 关键断言：任务 ↔ 导航目标关联必须逐字段回来
        // （旧实现只导出任务与 Agent 数据，恢复后用户的工作区配置会静默消失）
        let links: Vec<(String, i64, i64, String)> = db2
            .with_conn(|c| {
                let mut stmt = c.prepare(
                    "SELECT target_id, display_order, is_default, launch_behavior
                     FROM task_navigation_targets WHERE task_id = 'task-1' ORDER BY display_order",
                )?;
                let rows =
                    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
                rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(
            links,
            vec![
                ("nt-app".to_string(), 0, 1, "focus_or_launch".to_string()),
                ("nt-agent".to_string(), 1, 0, "resume_session".to_string()),
            ],
            "导航关联的顺序/默认/行为必须原样恢复"
        );
        // Agent 会话目标的身份字段不能丢（丢了就点不动）
        let agent_target: (String, String, String) = db2
            .with_conn(|c| {
                c.query_row(
                    "SELECT target_type, agent_source_id, agent_session_id
                     FROM navigation_targets WHERE id = 'nt-agent'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(
            agent_target,
            ("agent_session".into(), "codex".into(), "s-1".into())
        );
        // 启动参数里的引号与空格必须逐字符保留（导出层不得做任何"清洗"）
        let args: String = db2
            .with_conn(|c| {
                c.query_row(
                    "SELECT launch_args FROM navigation_targets WHERE id = 'nt-app'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(args, "--flag \"C:\\My Dir\"");
        // 外键闸门：导入完成后全库无违规
        let violations: i64 = db2
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(violations, 0);
    }

    #[test]
    fn task_window_identity_and_fallback_survive_backup_restore() {
        let db = memdb();
        seed_full(&db);
        let w = crate::navigation::window_manager::WindowInfo {
            hwnd: 987654321,
            pid: 11,
            title: "文档 A".into(),
            class_name: "Class".into(),
            is_minimized: false,
            exe_path: Some("C:\\Windows\\notepad.exe".into()),
        };
        crate::navigation::target_resolver::set_task_window(&db, "tnl-1", Some(&w)).unwrap();
        crate::navigation::target_resolver::set_task_window_fallback(&db, "tnl-1", "focus_app")
            .unwrap();
        let exported = collect(&db).unwrap();
        assert_eq!(exported["version"], 5);
        assert!(!exported.to_string().contains("987654321"));
        let restored = memdb();
        import_value(&restored, &exported).unwrap();
        let (identity, fallback) =
            crate::navigation::target_resolver::task_window_config(&restored, "tnl-1", "nt-app")
                .unwrap();
        assert_eq!(identity.unwrap().title, "文档 A");
        assert_eq!(fallback, "focus_app");
        let mut invalid = exported.clone();
        invalid["task_navigation_targets"][0]["window_fallback"] = serde_json::json!("unknown");
        assert!(import_value(&restored, &invalid).is_err());
        assert_eq!(
            crate::navigation::target_resolver::task_window_config(&restored, "tnl-1", "nt-app")
                .unwrap()
                .1,
            "focus_app"
        );
    }

    /// 旧版（v2）备份没有导航三表：必须被接受，且不把现有导航配置当成"损坏"。
    #[test]
    fn import_v2_backup_without_navigation_keys_is_accepted() {
        let db = memdb();
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t-old','旧任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        // 模拟 v2 文件：完全没有 navigation_* 键
        let v2 = serde_json::json!({
            "app": "task-dock",
            "version": 2,
            "exported_at": now,
            "tasks": [{
                "id": "t-old", "title": "旧任务", "description": "", "priority": 2,
                "status": "pending", "category": "", "tags": "[]", "due_at": null,
                "remind_at": null, "advance_minutes": 0, "recurrence_rule_id": null,
                "created_at": now, "updated_at": now, "completed_at": null
            }],
            "recurrence_rules": [], "task_reminders": [], "task_agent_links": [],
            "task_categories": [], "agent_sources": [], "agent_instances": [],
            "agent_sessions": [], "agent_runs": [], "agent_events": [],
            "notification_history": [], "settings": {}
        });
        import_value(&db, &v2).expect("缺导航表的旧备份必须仍可导入");
        let n: i64 = db
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(n, 1, "旧备份的任务应正常恢复");
        let nav: i64 = db
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM navigation_targets", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(nav, 0, "缺表即视为空，不得凭空生成");
    }

    /// 导航目标类型非法（手工编辑 / 跨版本脏数据）：必须明确拒绝。
    #[test]
    fn import_rejects_illegal_navigation_target_type() {
        let db = memdb();
        let now = now_iso();
        let bad = serde_json::json!({
            "app": "task-dock", "version": 3, "exported_at": now,
            "tasks": [], "recurrence_rules": [], "task_reminders": [],
            "task_agent_links": [], "task_categories": [], "agent_sources": [],
            "agent_instances": [], "agent_sessions": [], "agent_runs": [],
            "agent_events": [], "notification_history": [],
            "navigation_targets": [{
                "id": "n1", "display_name": "坏目标", "target_type": "shell_command",
                "app_key": "x", "created_at": now, "updated_at": now
            }],
            "task_navigation_targets": [], "navigation_log": [], "settings": {}
        });
        let err = import_value(&db, &bad).unwrap_err();
        assert!(err.to_string().contains("目标类型非法"), "实际: {}", err);
    }

    /// 伪造引用 vs 历史失效引用，校验策略必须不同：
    /// - 会话 ID 不过白名单 / 身份为空 = 伪造，整体拒绝；
    /// - 身份合法但来源/会话已不存在 = 历史失效，接受并保留（恢复后显示失效）。
    #[test]
    fn import_rejects_forged_agent_target_but_accepts_stale_one() {
        let db = memdb();
        let now = now_iso();
        let mk = |session: &str| {
            serde_json::json!({
                "app": "task-dock", "version": 3, "exported_at": now,
                "tasks": [], "recurrence_rules": [], "task_reminders": [],
                "task_agent_links": [], "task_categories": [], "agent_sources": [],
                "agent_instances": [], "agent_sessions": [], "agent_runs": [],
                "agent_events": [], "notification_history": [],
                "navigation_targets": [{
                    "id": "n1", "display_name": "会话目标", "target_type": "agent_session",
                    "app_key": format!("codex:{session}"), "agent_source_id": "codex",
                    "agent_session_id": session, "created_at": now, "updated_at": now
                }],
                "task_navigation_targets": [], "navigation_log": [], "settings": {}
            })
        };
        // 伪造：会话 ID 含空格/特殊字符（过不了白名单）
        let err = import_value(&db, &mk("bad id;rm -rf")).unwrap_err();
        assert!(
            err.to_string().contains("非法"),
            "伪造会话 ID 必须拒绝: {}",
            err
        );
        // 伪造：身份为空
        let empty = serde_json::json!({
            "app": "task-dock", "version": 3, "exported_at": now,
            "tasks": [], "recurrence_rules": [], "task_reminders": [],
            "task_agent_links": [], "task_categories": [], "agent_sources": [],
            "agent_instances": [], "agent_sessions": [], "agent_runs": [],
            "agent_events": [], "notification_history": [],
            "navigation_targets": [{
                "id": "n1", "display_name": "空身份", "target_type": "agent_session",
                "app_key": "codex:", "agent_source_id": "", "agent_session_id": "",
                "created_at": now, "updated_at": now
            }],
            "task_navigation_targets": [], "navigation_log": [], "settings": {}
        });
        let err = import_value(&db, &empty).unwrap_err();
        assert!(
            err.to_string().contains("缺少来源或会话 ID"),
            "实际: {}",
            err
        );
        // 历史失效：身份合法但来源/会话不存在 → 接受，保留目标行
        let stale = mk("ghost-session");
        import_value(&db, &stale).unwrap();
        let kept: (String, String, String) = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT target_type, agent_source_id, agent_session_id FROM navigation_targets WHERE id = 'n1'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(
            kept,
            (
                "agent_session".into(),
                "codex".into(),
                "ghost-session".into()
            ),
            "历史失效目标必须保留"
        );
        let violations: i64 = db
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(violations, 0, "失效引用列无外键，不得产生外键违规");
    }

    /// 关联身份字段为空 = 伪造/损坏：拒绝（正常路径不可能产生空来源的关联）。
    #[test]
    fn import_rejects_link_with_empty_identity() {
        let db = memdb();
        let now = now_iso();
        let bad = serde_json::json!({
            "app": "task-dock", "version": 3, "exported_at": now,
            "tasks": [{
                "id": "t-1", "title": "任务", "description": "", "priority": 2,
                "status": "pending", "category": "", "tags": "[]", "due_at": null,
                "remind_at": null, "advance_minutes": 0, "recurrence_rule_id": null,
                "created_at": now, "updated_at": now, "completed_at": null
            }],
            "recurrence_rules": [], "task_reminders": [],
            "task_agent_links": [{
                "id": "l1", "task_id": "t-1", "source_id": "",
                "session_external_id": "", "run_external_id": null, "created_at": now
            }],
            "task_categories": [], "agent_sources": [],
            "agent_instances": [], "agent_sessions": [], "agent_runs": [],
            "agent_events": [], "notification_history": [],
            "navigation_targets": [], "task_navigation_targets": [], "navigation_log": [], "settings": {}
        });
        let err = import_value(&db, &bad).unwrap_err();
        assert!(
            err.to_string().contains("身份字段为空"),
            "空身份关联必须拒绝: {}",
            err
        );
    }

    /// 端到端回归（P1）：任务关联 Agent 会话 → 删除来源 → 备份 → 导入全新数据库。
    /// 任务、历史关联、导航目标与失效状态必须完整恢复，外键零违规。
    /// （修复前：导入严格校验会话存在性，整份备份恢复失败。）
    #[test]
    fn delete_source_backup_restore_roundtrip_preserves_tasks_and_marks_unavailable() {
        // ① 建任务 + 来源 + 会话 + 统一导航关联（两表同步）
        let db1 = memdb();
        let now = now_iso();
        db1.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('task-1','联调任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO agent_sources (id, display_name, kind, enabled, verified, homepage, note, config, created_at, updated_at)
                 VALUES ('myagent','自定义来源','manual',1,0,'','','{}',?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-1','myagent','ext-1','联调会话','running',?1,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let t = crate::navigation::target_resolver::save_target(
            &db1,
            &crate::navigation::target_resolver::TargetInput {
                target_type: "agent_session".into(),
                display_name: "".into(),
                agent_source_id: "myagent".into(),
                agent_session_id: "ext-1".into(),
                ..Default::default()
            },
        )
        .unwrap();
        crate::navigation::target_resolver::link_task(
            &db1,
            "task-1",
            &t.id,
            false,
            "resume_session",
        )
        .unwrap();
        assert_eq!(
            crate::navigation::target_resolver::task_targets(&db1, "task-1").unwrap()[0]
                .running_state,
            "agent",
            "删除前必须显示为可用"
        );

        // ② 删除来源（模拟 commands::agents::delete_source 的数据生命周期）
        db1.with_conn(|c| {
            c.execute("DELETE FROM agent_runs WHERE source_id = 'myagent'", [])?;
            c.execute("DELETE FROM agent_sessions WHERE source_id = 'myagent'", [])?;
            c.execute(
                "DELETE FROM agent_instances WHERE source_id = 'myagent'",
                [],
            )?;
            c.execute("DELETE FROM agent_sources WHERE id = 'myagent'", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        // ③ 备份 → 导入到全新数据库（新库只有预置来源，没有 myagent）
        let backup = collect(&db1).unwrap();
        let db2 = memdb();
        import_value(&db2, &backup).unwrap();

        // ④ 验证：任务恢复、关联数量一致、目标保留、状态如实失效
        let tasks: i64 = db2
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM tasks WHERE id = 'task-1'", [], |r| {
                    r.get(0)
                })
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(tasks, 1, "用户任务必须完整恢复");
        let links: i64 = db2
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(links, 1, "历史关联记录数量必须与备份一致");
        let nav_links: i64 = db2
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM task_navigation_targets WHERE task_id = 'task-1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(nav_links, 1, "统一导航关联必须完整恢复");
        let targets = crate::navigation::target_resolver::task_targets(&db2, "task-1").unwrap();
        assert_eq!(targets.len(), 1);
        assert_eq!(
            targets[0].running_state, "unavailable",
            "恢复后必须如实显示目标已失效"
        );
        // 外键闸门：全库零违规
        let violations: i64 = db2
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(violations, 0);
    }

    /// 备份/恢复后关联所有权一致：origin 字段必须随导出/导入原样保留，
    /// 否则恢复后解除导航关联会误删（或漏删）旧表记录。
    #[test]
    fn link_origin_survives_backup_restore() {
        let db1 = memdb();
        let now = now_iso();
        db1.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t1','T','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, run_external_id, created_at, origin)
                 VALUES ('l-auto','t1','codex','s-1',NULL,?1,'auto')",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, run_external_id, created_at, origin)
                 VALUES ('l-user','t1','codex','s-2',NULL,?1,'user')",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let backup = collect(&db1).unwrap();
        let db2 = memdb();
        import_value(&db2, &backup).unwrap();
        let origins: Vec<(String, String)> = db2
            .with_conn(|c| {
                let mut stmt = c.prepare("SELECT id, origin FROM task_agent_links ORDER BY id")?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
                rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(
            origins,
            vec![
                ("l-auto".to_string(), "auto".to_string()),
                ("l-user".to_string(), "user".to_string())
            ],
            "origin 必须随备份原样恢复"
        );
    }

    /// v12：Agent 数据的可信来源分类必须随备份/恢复原样保留；
    /// 旧备份缺少该字段时，导入后按与迁移相同的保守规则回填。
    #[test]
    fn agent_origin_survives_backup_restore_and_old_backup_is_backfilled() {
        let db1 = memdb();
        let now = now_iso();
        db1.with_conn(|c| {
            c.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at, origin)
                 VALUES ('bench-sess','bench','http-perf-t-session','','idle',?1,?1,'benchmark')",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, status, started_at, updated_at, origin)
                 VALUES ('bench-run','bench-sess','bench','http-perf-t-run','completed',?1,?1,'benchmark')",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO agent_events (id, source_id, session_external_id, run_external_id, state, received_at, origin)
                 VALUES ('bench-ev','bench','http-perf-t-session','http-perf-t-run','completed',?1,'benchmark')",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO notification_history (id, kind, title, ref_type, ref_id, occurrence, created_at, agent_origin)
                 VALUES ('bench-n','agent_done','完成','agent_run','bench-run','bench-run:completed',?1,'benchmark')",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let backup = collect(&db1).unwrap();
        let db2 = memdb();
        import_value(&db2, &backup).unwrap();
        let origins = |db: &Db| -> (String, String, String, String) {
            db.with_conn(|c| {
                Ok((
                    c.query_row(
                        "SELECT origin FROM agent_sessions WHERE id='bench-sess'",
                        [],
                        |r| r.get(0),
                    )?,
                    c.query_row(
                        "SELECT origin FROM agent_runs WHERE id='bench-run'",
                        [],
                        |r| r.get(0),
                    )?,
                    c.query_row(
                        "SELECT origin FROM agent_events WHERE id='bench-ev'",
                        [],
                        |r| r.get(0),
                    )?,
                    c.query_row(
                        "SELECT agent_origin FROM notification_history WHERE id='bench-n'",
                        [],
                        |r| r.get(0),
                    )?,
                ))
            })
            .unwrap()
        };
        assert_eq!(
            origins(&db2),
            (
                "benchmark".into(),
                "benchmark".into(),
                "benchmark".into(),
                "benchmark".into()
            )
        );

        // 模拟旧备份：去掉 v12 字段后导入，回填规则应恢复可证明的分类
        let mut old = backup.clone();
        for key in [
            "agent_instances",
            "agent_sessions",
            "agent_runs",
            "agent_events",
        ] {
            for row in old[key].as_array_mut().unwrap() {
                row.as_object_mut().unwrap().remove("origin");
            }
        }
        for row in old["notification_history"].as_array_mut().unwrap() {
            row.as_object_mut().unwrap().remove("agent_origin");
        }
        for row in old["agent_sources"].as_array_mut().unwrap() {
            row.as_object_mut().unwrap().remove("category");
        }
        let db3 = memdb();
        import_value(&db3, &old).unwrap();
        assert_eq!(
            origins(&db3),
            (
                "benchmark".into(),
                "benchmark".into(),
                "benchmark".into(),
                "benchmark".into()
            ),
            "旧备份导入后必须按保守规则回填可证明的测试来源"
        );
    }

    /// 目标路径不可写（父路径是普通文件）：必须返回可读错误，不得 panic。
    #[test]
    fn export_to_unwritable_path_returns_error_not_panic() {
        let dir = std::env::temp_dir().join(format!("td-perm-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let blocker = dir.join("blocker");
        std::fs::write(&blocker, b"not a directory").unwrap();
        // 父路径是文件 → 必然无法创建/写入
        let target = blocker.join("out.json");
        let db = memdb();
        let pretty = serde_json::to_string_pretty(&collect(&db).unwrap()).unwrap();
        let err = write_json_atomic(&target, &pretty).unwrap_err();
        assert!(!err.to_string().is_empty(), "不可写路径必须返回明确错误");
        // 原文件未被破坏
        assert_eq!(std::fs::read(&blocker).unwrap(), b"not a directory");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 损坏的 JSON（截断/非对象）：解析层直接拒绝，不触碰数据库。
    #[test]
    fn corrupted_json_payload_is_rejected() {
        let db = memdb();
        // 完全不是 JSON
        assert!(serde_json::from_str::<serde_json::Value>("{ broken").is_err());
        // 是 JSON 但不是对象
        let arr = serde_json::json!([1, 2, 3]);
        let err = parse_and_validate(&db, &arr).unwrap_err();
        assert!(err.to_string().contains("不是 Task Dock"), "实际: {}", err);
        // 版本号越界
        let v999 = serde_json::json!({ "app": "task-dock", "version": 999 });
        assert!(parse_and_validate(&db, &v999).is_err());
    }

    /// 导航关联指向不存在的目标：整次导入必须回滚，原库不动。
    #[test]
    fn import_rejects_dangling_navigation_links_and_rolls_back() {
        let db = memdb();
        seed_light(&db);
        let before: i64 = db
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        let now = now_iso();
        let bad = serde_json::json!({
            "app": "task-dock",
            "version": 3,
            "exported_at": now,
            "tasks": [], "recurrence_rules": [], "task_reminders": [],
            "task_agent_links": [], "task_categories": [], "agent_sources": [],
            "agent_instances": [], "agent_sessions": [], "agent_runs": [],
            "agent_events": [], "notification_history": [],
            "navigation_targets": [],
            "task_navigation_targets": [{
                "id": "bad-link", "task_id": "no-task", "target_id": "no-target",
                "display_order": 0, "is_default": false, "launch_behavior": "default",
                "created_at": now
            }],
            "navigation_log": [], "settings": {}
        });
        let err = import_value(&db, &bad).unwrap_err();
        assert!(
            err.to_string().contains("不存在的任务"),
            "必须明确报出引用错误，实际: {}",
            err
        );
        let after: i64 = db
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(before, after, "校验失败不得删改原库数据");
    }

    fn seed_light(db: &Db) {
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('old-task','旧任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    #[test]
    fn import_v1_with_orphan_runs_synthesizes_sessions() {
        // P0 缺陷现场：v0.3 导出的 v1 文件含 agent_runs 但无 agent_sessions
        let db = memdb();
        seed_light(&db);
        let v1 = serde_json::json!({
            "app": "task-dock",
            "version": 1,
            "tasks": [{
                "id": "t1", "title": "旧任务", "description": "", "priority": 2, "status": "pending",
                "category": "", "tags": "[]", "due_at": null, "remind_at": null, "advance_minutes": 0,
                "recurrence_rule_id": null, "created_at": "2026-10-20T10:00:00+00:00",
                "updated_at": "2026-10-20T10:00:00+00:00", "completed_at": null
            }],
            "recurrence_rules": [],
            "task_reminders": [],
            "task_agent_links": [],
            "task_categories": [],
            "agent_runs": [{
                "id": "run-x", "session_id": "sess-x", "source_id": "codex", "external_run_id": "rx",
                "task_title": "历史轮次", "status": "completed",
                "started_at": "2026-10-21T10:00:00+00:00", "updated_at": "2026-10-21T11:00:00+00:00",
                "ended_at": "2026-10-21T11:00:00+00:00", "pending_items": "[]", "meta": "{}"
            }],
            "notification_history": [],
            "settings": {}
        });
        import_value(&db, &v1).unwrap();
        let n: i64 = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM agent_runs WHERE id = 'run-x'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(n, 1, "孤儿 run 必须成功恢复（不再外键报错）");
        let sess: String = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT external_id FROM agent_sessions WHERE id = 'sess-x'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert!(sess.starts_with("recovered-"), "应合成占位会话");
    }

    #[test]
    fn import_v2_missing_sessions_is_rejected_and_original_preserved() {
        let db = memdb();
        seed_light(&db);
        let v2 = serde_json::json!({
            "app": "task-dock",
            "version": 2,
            "tasks": [],
            "recurrence_rules": [],
            "task_reminders": [],
            "task_agent_links": [],
            "task_categories": [],
            "agent_sources": [],
            "agent_instances": [],
            "agent_sessions": [],
            "agent_runs": [{
                "id": "run-x", "session_id": "ghost", "source_id": "codex", "external_run_id": null,
                "task_title": "", "status": "running",
                "started_at": "2026-10-21T10:00:00+00:00", "updated_at": "2026-10-21T11:00:00+00:00",
                "ended_at": null, "pending_items": "[]", "meta": "{}"
            }],
            "agent_events": [],
            "notification_history": [],
            "settings": {}
        });
        let err = import_value(&db, &v2).unwrap_err();
        assert!(
            err.to_string().contains("agent_sessions"),
            "v2 文件引用缺失会话应报明确错误: {}",
            err
        );
        // 原库数据保留
        let n: i64 = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM tasks WHERE id = 'old-task'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(n, 1, "导入失败必须保留原数据库");
    }

    #[test]
    fn import_rejects_wrong_types_and_missing_fields() {
        let db = memdb();
        // fired 是字符串（旧 Value 绑定缺陷现场）
        let bad_bool = serde_json::json!({
            "app": "task-dock", "version": 2,
            "tasks": [], "recurrence_rules": [],
            "task_reminders": [{
                "id": "r", "task_id": "t", "remind_at": "x", "occurrence": "x",
                "kind": "due", "fired": "yes", "fired_at": null
            }],
            "task_agent_links": [], "task_categories": [],
            "agent_sources": [], "agent_instances": [], "agent_sessions": [],
            "agent_runs": [], "agent_events": [], "notification_history": [],
            "settings": {}
        });
        let err = import_value(&db, &bad_bool).unwrap_err();
        assert!(
            err.to_string().contains("task_reminders"),
            "类型错误应指明表名: {}",
            err
        );
        // 缺必需字段
        let missing = serde_json::json!({
            "app": "task-dock", "version": 2,
            "tasks": [{ "id": "t1", "title": "缺字段" }],
            "recurrence_rules": [], "task_reminders": [], "task_agent_links": [],
            "task_categories": [], "agent_sources": [], "agent_instances": [],
            "agent_sessions": [], "agent_runs": [], "agent_events": [],
            "notification_history": [], "settings": {}
        });
        assert!(import_value(&db, &missing).is_err(), "必需字段缺失必须拒绝");
        // 版本不合法
        let bad_ver = serde_json::json!({ "app": "task-dock", "version": 99 });
        assert!(import_value(&db, &bad_ver).is_err());
        // 非 Task Dock 文件
        let not_ours = serde_json::json!({ "app": "other", "version": 1 });
        assert!(import_value(&db, &not_ours).is_err());
    }

    #[test]
    fn import_rejects_dangling_references() {
        let db = memdb();
        let dangling_reminder = serde_json::json!({
            "app": "task-dock", "version": 2,
            "tasks": [], "recurrence_rules": [],
            "task_reminders": [{
                "id": "r", "task_id": "ghost-task", "remind_at": "x", "occurrence": "x",
                "kind": "due", "fired": false, "fired_at": null
            }],
            "task_agent_links": [], "task_categories": [],
            "agent_sources": [], "agent_instances": [], "agent_sessions": [],
            "agent_runs": [], "agent_events": [], "notification_history": [],
            "settings": {}
        });
        let err = import_value(&db, &dangling_reminder).unwrap_err();
        assert!(
            err.to_string().contains("不存在的任务"),
            "引用完整性校验: {}",
            err
        );
    }

    #[test]
    fn import_preserves_local_http_token_and_registry() {
        let db = memdb();
        seed_full(&db);
        seed_voice_pack(&db);
        db.set_setting("tts_voice_route", serde_json::json!("custom"))
            .unwrap();
        let token_before: String = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT value FROM application_settings WHERE key = 'http_token'",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .map_err(AppError::from)
            })
            .unwrap()
            .expect("seed 后存在 token");
        let v = collect(&db).unwrap();
        for key in [
            "tts_voice_pack_enabled",
            "tts_voice_pack_id",
            "tts_voice_route",
        ] {
            assert!(v["settings"].get(key).is_none(), "旧 JSON 导出不包含 {key}");
        }
        import_value(&db, &v).unwrap();
        let token_after: String = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT value FROM application_settings WHERE key = 'http_token'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(token_before, token_after, "导入不得覆盖本机 http_token");
        let voice_pack_count: i64 = db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM voice_packs", [], |row| row.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(voice_pack_count, 1, "旧 JSON 导入保留本机语音包");
        assert_eq!(
            db.get_setting("tts_voice_pack_id").unwrap(),
            Some(serde_json::json!("00000000-0000-0000-0000-000000000003"))
        );
        assert_eq!(
            db.get_setting("tts_voice_pack_enabled").unwrap(),
            Some(serde_json::json!(true))
        );
        assert_eq!(
            db.get_setting("tts_voice_route").unwrap(),
            Some(serde_json::json!("custom"))
        );
    }

    /// 分块备份恢复：数据完整、归档提交到正式目录、恢复前自动生成完整恢复点、
    /// 恢复会话目录清理。恢复中断/回滚由 restore.rs 的状态机用例覆盖。
    #[test]
    fn bundle_restore_commits_archives_and_auto_backs_up() {
        let src = memdb();
        seed_full(&src);
        let data_dir = std::env::temp_dir().join(format!("td-restore-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data_dir).unwrap();
        let archive = data_dir.join("src-archive");
        std::fs::create_dir_all(&archive).unwrap();
        std::fs::write(archive.join("agent-events-seed.jsonl"), "{\"id\":1}\n").unwrap();
        let bundle = data_dir.join("full.json");
        crate::commands::backup::write_bundle(
            &src,
            crate::commands::backup::BackupSources {
                archive_dir: Some(&archive),
                clipboard_dir: Some(&data_dir.join("clipboard")),
                shelf_dir: Some(&data_dir.join("shelf")),
                data_dir: Some(&data_dir),
            },
            &bundle,
            BackupKind::Full,
        )
        .unwrap();

        let dst = memdb();
        seed_light(&dst);
        import_bundle_from(&data_dir, &dst, &bundle).unwrap();

        let tasks: i64 = dst
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM tasks WHERE id = 'task-1'", [], |r| {
                    r.get(0)
                })
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(tasks, 1, "恢复后的任务必须与备份一致");
        let restored = std::fs::read_to_string(
            crate::agents::retention::archive_dir(&data_dir).join("agent-events-seed.jsonl"),
        )
        .unwrap();
        assert_eq!(restored, "{\"id\":1}\n", "归档必须原样提交");
        let backups: Vec<_> = std::fs::read_dir(data_dir.join("backups"))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".json"))
            .collect();
        assert_eq!(backups.len(), 1, "恢复前必须生成完整恢复点");
        let meta = crate::commands::backup::bundle_meta(&backups[0].path()).unwrap();
        assert_eq!(meta["partial"], false, "恢复前恢复点必须是完整备份");
        assert!(
            backups[0]
                .file_name()
                .to_string_lossy()
                .starts_with("restore-pre-"),
            "恢复点文件名必须可识别"
        );
        assert!(
            !data_dir.join("restore").exists(),
            "恢复后恢复日志与会话暂存目录必须清理"
        );
        std::fs::remove_dir_all(&data_dir).ok();
    }
