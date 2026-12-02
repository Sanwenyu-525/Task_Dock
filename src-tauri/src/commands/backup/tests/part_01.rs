//! 备份测试分片 01/06。

use super::*;

    #[test]
    fn export_cleanup_settings_are_local_privacy() {
        for key in [
            "clipboard_export_retention_days",
            "clipboard_export_auto_purge",
        ] {
            assert!(
                LOCAL_PRIVACY_SETTINGS.contains(&key),
                "{key} 必须保留本机当前值，不得随备份恢复写回"
            );
        }
    }

    /// 授权记录与恢复材料标记必须留在本机：别的机器/用户的「已同意」「已生成备份」
    /// 不能在本机静默生效，否则恢复旧备份会绕过知情同意。
    #[test]
    fn consent_and_recovery_markers_are_local_privacy() {
        for key in [
            "clipboard_consent",
            "clipboard_capture_images",
            "clipboard_capture_files",
            "clipboard_capture_html",
            "clipboard_backup_recovery_issued_at",
            "clipboard_crypto_recovery_risk_ack_at",
        ] {
            assert!(
                LOCAL_PRIVACY_SETTINGS.contains(&key),
                "{key} 必须保留本机当前值，不得随备份恢复写回"
            );
        }
    }

    fn seed_minimal(db: &Db) {
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) VALUES ('t1','任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO notification_history (id,kind,title,body,ref_type,ref_id,occurrence,is_read,created_at) VALUES ('n1','task_due','提醒','',NULL,NULL,NULL,0,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    }

    fn write_then_read(db: &Db, kind: BackupKind) -> (PathBuf, ReadBackup, PathBuf) {
        let dir = temp_dir("roundtrip");
        let target = dir.join("backup.json");
        write_bundle(db, BackupSources::default(), &target, kind).unwrap();
        let staging = dir.join("staging");
        let read = read_bundle(&target, &staging).unwrap();
        (target, read, dir)
    }

    fn spilled_rows(read: &ReadBackup, table: &str) -> Vec<serde_json::Value> {
        let mut rows = Vec::new();
        for_each_spilled_row(&read.rows_dir, table, |_, row| {
            rows.push(row);
            Ok(())
        })
        .unwrap();
        rows
    }

    fn import_read(db: &Db, read: &ReadBackup) -> AppResult<()> {
        let parsed = data::validate_bundle(db, &read.data, &read.rows_dir)?;
        data::import_parsed_with(
            db,
            parsed,
            &data::ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
    }

    #[test]
    fn backup_excludes_device_local_shelf_file_ops() {
        let db = memdb();
        seed_minimal(&db);
        let other_device = temp_dir("other-device-path");
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO shelf_file_ops (id,item_id,op,phase,source,target,created_at) \
                 VALUES ('op1','item-x','move','copied',?1,?2,?3)",
                rusqlite::params![
                    other_device.join("源.txt").to_string_lossy(),
                    other_device.join("目标.txt").to_string_lossy(),
                    now_iso()
                ],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

        let (_, read, dir) = write_then_read(&db, BackupKind::Full);
        assert_eq!(
            spilled_rows(&read, "shelf_file_ops").len(),
            0,
            "设备本地瞬时操作日志不得进入备份"
        );
        assert_eq!(read.counts["shelf_file_ops"], 0);

        // 恢复旧/新备份都不得把未完成操作日志搬进新设备。
        let dest = memdb();
        seed_minimal(&dest);
        import_read(&dest, &read).unwrap();
        let n: i64 = dest
            .with_read(|c| {
                c.query_row("SELECT COUNT(*) FROM shelf_file_ops", [], |r| r.get(0))
                    .map_err(crate::error::AppError::from)
            })
            .unwrap();
        assert_eq!(n, 0, "恢复后不得保留他机路径的操作日志");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn bundle_roundtrip_restores_rows_and_integrity() {
        let db = memdb();
        seed_minimal(&db);
        let (_, read, dir) = write_then_read(&db, BackupKind::Full);
        assert_eq!(spilled_rows(&read, "tasks").len(), 1);
        assert_eq!(spilled_rows(&read, "notification_history").len(), 1);
        assert_eq!(read.counts["archives"], 0);
        assert_eq!(read.kind, "full");
        assert!(!read.partial);
        std::fs::remove_dir_all(dir).ok();
    }

    /// v64 三张表（能力授权/笔记归属/工作区根目录）必须进入备份并在恢复后保持一致。
    /// 之前只建表未登记，恢复后授权静默消失，用户不会收到任何提示。
    #[test]
    fn mcp_v64_authorization_tables_survive_backup_restore() {
        let db = memdb();
        seed_minimal(&db);
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO mcp_agents (id, agent_id, display_name, token_hash, scope, created_at, updated_at)
                 VALUES ('agent-row-1', 'agent-1', '测试 Agent', 'hash', 'project_rw', ?1, ?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO mcp_agent_capabilities (id, agent_row_id, capability, resource_id, created_at)
                 VALUES ('cap-1', 'agent-row-1', 'tasks.write', '', ?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO mcp_note_ownership (note_id, agent_row_id, created_at)
                 VALUES ('note-owned-1', 'agent-row-1', ?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO mcp_workspace_roots (id, agent_row_id, root_path, created_at)
                 VALUES ('root-1', 'agent-row-1', 'D:\\Work\\(shared)', ?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            assert_eq!(
                spilled_rows(&read, "mcp_agent_capabilities").len(),
                1,
                "{kind:?} 备份缺少能力授权"
            );
            assert_eq!(
                spilled_rows(&read, "mcp_note_ownership").len(),
                1,
                "{kind:?} 备份缺少笔记归属"
            );
            assert_eq!(
                spilled_rows(&read, "mcp_workspace_roots").len(),
                1,
                "{kind:?} 备份缺少工作区根目录"
            );

            let dst = memdb();
            seed_minimal(&dst);
            import_read(&dst, &read).unwrap();
            dst.with_read(|c| {
                let caps: i64 = c.query_row(
                    "SELECT COUNT(*) FROM mcp_agent_capabilities WHERE agent_row_id = 'agent-row-1'",
                    [],
                    |r| r.get(0),
                )?;
                let notes: i64 = c.query_row(
                    "SELECT COUNT(*) FROM mcp_note_ownership WHERE note_id = 'note-owned-1'",
                    [],
                    |r| r.get(0),
                )?;
                let root: String = c.query_row(
                    "SELECT root_path FROM mcp_workspace_roots WHERE id = 'root-1'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(caps, 1, "{kind:?} 恢复后能力授权丢失");
                assert_eq!(notes, 1, "{kind:?} 恢复后笔记归属丢失");
                assert_eq!(root, "D:\\Work\\(shared)", "{kind:?} 恢复后工作区路径改变");
                Ok::<_, crate::error::AppError>(())
            })
            .unwrap();
            std::fs::remove_dir_all(dir).ok();
        }
    }

    /// 用户配置（快捷键/语言/微件）作为可选 header.config 打包：
    /// - 完整与快速备份都包含；
    /// - 旧备份（没有 config 字段）读取为「无配置」，不报错；
    /// - 损坏的 config 只跳过该部分并给出 warning，不拒绝整个备份。
    #[test]
    fn optional_user_config_is_packaged_and_old_bundles_stay_compatible() {
        use crate::hotkeys::model::{find_def, HotkeyBinding, HotkeyConfigFile, CONFIG_VERSION};
        use crate::user_preferences;

        let dir = temp_dir("user-config");
        let db = memdb();
        seed_minimal(&db);
        let widgets = user_preferences::normalize_widgets(&serde_json::json!([
            {"type":"today-tasks","enabled":true,"config":{"maxItems":8}},
            {"type":"unknown-widget","enabled":true}
        ]))
        .0;
        user_preferences::write_preferences(
            &dir,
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
        std::fs::write(
            dir.join("hotkeys.json"),
            serde_json::to_string_pretty(&hotkeys).unwrap(),
        )
        .unwrap();

        let target = dir.join("with-config.json");
        let written = write_bundle(
            &db,
            BackupSources {
                data_dir: Some(&dir),
                ..Default::default()
            },
            &target,
            BackupKind::Quick,
        )
        .unwrap();
        assert!(written.config_included);
        assert_eq!(
            bundle_meta(&target).unwrap()["config_included"],
            true,
            "列表/恢复确认必须能从备份头判断是否携带用户配置"
        );
        let read = read_bundle(&target, &dir.join("staging")).unwrap();
        let config = read.config.expect("config 必须随备份携带");
        assert_eq!(config.locale.as_deref(), Some("en-US"));
        assert_eq!(config.widgets.as_ref().unwrap().len(), 6);
        assert!(config.widgets.as_ref().unwrap()[0].enabled);
        assert_eq!(
            config.app_grid_order.as_deref(),
            Some(&["__taskdock_app_add__".to_string(), "app-b".to_string()][..])
        );
        assert_eq!(
            config.hotkeys.as_ref().unwrap().bindings[0].accelerator,
            "Ctrl+Shift+K"
        );

        // 旧式备份（不传 data_dir）没有 config 字段，读取为 None 且不产生错误。
        let plain = dir.join("without-config.json");
        let written =
            write_bundle(&db, BackupSources::default(), &plain, BackupKind::Full).unwrap();
        assert!(!written.config_included);
        assert_eq!(
            bundle_meta(&plain).unwrap()["config_included"],
            false,
            "旧式无配置备份必须标记为未携带配置"
        );
        let read = read_bundle(&plain, &dir.join("staging-plain")).unwrap();
        assert!(read.config.is_none());
        assert!(read.warnings.is_empty());

        // 配置损坏：只跳过配置，备份其余部分仍可读取。
        let broken = dir.join("broken-config.json");
        rewrite_lines(&target, &broken, |lines| {
            lines[0]["config"] = serde_json::json!("not-an-object");
        });
        let read = read_bundle(&broken, &dir.join("staging-broken")).unwrap();
        assert!(read.config.is_none());
        assert!(read.warnings.iter().any(|w| w.contains("用户配置不是对象")));
        std::fs::remove_dir_all(dir).ok();
    }

    /// 规划中心（v0.7）：项目/功能/步骤/里程碑/历史必须进入完整与快速备份，
    /// 恢复后逐行还原（快速备份对规划数据不截断）。
    #[test]
    fn planning_tables_roundtrip_in_full_and_quick_backup() {
        let db = memdb();
        let p = crate::commands::planning::create_project_impl(
            &db,
            crate::commands::planning::ProjectInput {
                name: "备份验证项目".into(),
                description: "描述".into(),
                status: Some("in_progress".into()),
                target_date: Some("2026-12-31".into()),
            },
        )
        .unwrap();
        let m = crate::commands::planning::create_milestone_impl(
            &db,
            p.id.clone(),
            crate::commands::planning::MilestoneInput {
                name: "v0.1".into(),
                description: String::new(),
                target_date: None,
            },
        )
        .unwrap();
        let f = crate::commands::planning::create_feature_impl(
            &db,
            p.id.clone(),
            crate::commands::planning::FeatureInput {
                title: "备份功能".into(),
                description: String::new(),
                acceptance_criteria: String::new(),
                status: None,
                priority: None,
                milestone_id: Some(m.id.clone()),
                target_date: None,
            },
        )
        .unwrap();
        crate::commands::planning::add_step_impl(&db, f.id.clone(), "步骤一".into(), None).unwrap();
        crate::commands::planning::add_note_impl(&db, p.id.clone(), None, "开发日志".into())
            .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            for table in [
                "planning_projects",
                "planning_milestones",
                "planning_features",
                "planning_feature_steps",
                "planning_activity",
            ] {
                assert!(
                    !spilled_rows(&read, table).is_empty(),
                    "{:?} 备份缺少规划表 {} 数据",
                    kind,
                    table
                );
            }
            // 恢复到全新库：规划数据逐行还原
            let dst = memdb();
            import_read(&dst, &read).unwrap();
            let restored = crate::commands::planning::list_projects_impl(&dst, None).unwrap();
            assert_eq!(restored.len(), 1, "{:?} 备份恢复后项目丢失", kind);
            assert_eq!(restored[0].name, "备份验证项目");
            assert_eq!(restored[0].stats.feature_total, 1);
            let feats = crate::commands::planning::list_features_impl(&dst, restored[0].id.clone())
                .unwrap();
            assert_eq!(feats[0].step_total, 1);
            let acts = crate::commands::planning::activity_page_impl(
                &dst,
                restored[0].id.clone(),
                None,
                None,
                None,
            )
            .unwrap();
            assert!(acts.items.len() >= 2, "{:?} 备份恢复后历史丢失", kind);
            std::fs::remove_dir_all(dir).ok();
        }
    }

    /// 小说项目（v57 / 创作工作台 A 阶段）：`novel` 不得被备份过滤。
    #[test]
    fn backend_round2_workspace_resources_roundtrip_full_and_quick() {
        use crate::commands::{project_workspace as projects, workspace_resources as resources};
        let db = memdb();
        let project = projects::workspace_project_save_impl(&db, None, "resources".into(), "general".into(), None, None, None).unwrap();
        let link = resources::save_impl(&db, &project.id, "artifact", "C:\\resource-backup-fixture\\output.txt", "output", "reference only").unwrap();
        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            assert_eq!(spilled_rows(&read, "workspace_resource_links").len(), 1);
            let restored = memdb();
            import_read(&restored, &read).unwrap();
            let page = resources::list_impl(&restored, &project.id, None, 0, 50).unwrap();
            assert_eq!(page.total, 1);
            assert_eq!(page.links[0].id, link.id);
            assert_eq!(page.links[0].target, link.target);
            assert_eq!(page.links[0].note, "reference only");
            assert!(dir.starts_with(std::env::temp_dir()));
            std::fs::remove_dir_all(dir).unwrap();
        }
    }
