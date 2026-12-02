//! 备份测试分片 04/06。

use super::*;

    #[test]
    fn backup_registry_covers_every_schema_table() {
        let db = memdb();
        let tables: Vec<String> = db
            .with_conn(|c| {
                let mut stmt = c.prepare(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
                )?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
            })
            .unwrap();
        let mut seen = HashSet::new();
        for table in &tables {
            let rule = table_rule(table).unwrap_or_else(|| {
                panic!(
                    "数据库表 {} 未在 BACKUP_TABLES 登记：新增用户数据表必须声明备份策略",
                    table
                )
            });
            assert!(seen.insert(rule.table), "备份注册表重复登记 {}", table);
            assert_eq!(
                is_extended_table(table),
                rule.extended,
                "{} 的 extended 标记与注册表不一致",
                table
            );
        }
        db.with_conn(|conn| {
            for &table in EXTENDED_TABLES {
                if !is_local_transient_table(table) {
                    let sql = generic_sql(table, BackupKind::Quick)?;
                    conn.prepare(&sql)?;
                }
            }
            Ok(())
        }).unwrap();
        for rule in BACKUP_TABLES {
            assert!(
                tables.iter().any(|t| t == rule.table),
                "备份注册表登记了不存在的表 {}",
                rule.table
            );
        }
    }

    fn seed_clipboard(db: &Db, root: &Path) {
        std::fs::create_dir_all(root.join("images")).unwrap();
        std::fs::create_dir_all(root.join("thumbs")).unwrap();
        let img = b"\x89PNG\r\n\x1a\nimage-bytes-12345";
        let thumb = b"\x89PNG\r\n\x1a\nthumb";
        std::fs::write(root.join("images/i1.png"), img).unwrap();
        std::fs::write(root.join("thumbs/i1.png"), thumb).unwrap();
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) VALUES ('t1','任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                 VALUES ('i1','image','','','','hash-1',?1,'','',10,10,'[]',0,0,1,?2,?2)",
                rusqlite::params![img.len() as i64, now],
            )?;
            c.execute(
                "INSERT INTO clipboard_assets (id,item_id,role,path,byte_size,width,height,created_at) VALUES ('a1','i1','image','images/i1.png',?1,10,10,?2)",
                rusqlite::params![img.len() as i64, now],
            )?;
            c.execute(
                "INSERT INTO clipboard_assets (id,item_id,role,path,byte_size,width,height,created_at) VALUES ('a2','i1','thumb','thumbs/i1.png',?1,10,10,?2)",
                rusqlite::params![thumb.len() as i64, now],
            )?;
            c.execute(
                "INSERT INTO clipboard_groups (id,name,mode,status,favorite,pinned,created_at,updated_at) VALUES ('g1','组','manual','collecting',0,0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_group_items (group_id,item_id,position,origin,added_at) VALUES ('g1','i1',0,'manual',?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_task_links (id,task_id,target_type,target_id,created_at) VALUES ('cl1','t1','item','i1',?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_paste_jobs (id,group_id,target_title,target_exe,status,total,sent,started_at,message,remaining_items,restored) VALUES ('pj1','g1','','','completed',1,1,?1,'','[]',0)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO workspace_snapshots (id,task_id,name,note,source,item_count,created_at,updated_at) VALUES ('w1','t1','现场','','manual',1,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO workspace_snapshot_items (id,snapshot_id,display_order,item_kind,display_name,app_key,exe_path,launch_args,working_dir,app_user_model_id,url,path,agent_source_id,agent_session_id,window_title_hint,window_class,window_title,restore_note,last_result,last_verification)
                 VALUES ('wi1','w1',0,'file','文件','','','','','','','C:/tmp/a.txt','','','','','','','','')",
                [],
            )?;
            c.execute(
                "INSERT INTO action_acks (event_id,acked_at) VALUES ('ev-1',?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_snapshot_links (id,snapshot_id,target_type,target_id,created_at) VALUES ('csl1','w1','item','i1',?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    }

    #[test]
    fn full_bundle_packages_and_restores_clipboard_assets_and_modules() {
        let dir = temp_dir("clipboard-full");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        let target = dir.join("full.json");
        let written = write_bundle(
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
        assert_eq!(written.counts["clipboard_items"], 1);
        assert_eq!(written.counts["assets"], 2);
        let read = read_bundle(&target, &dir.join("staging")).unwrap();
        assert_eq!(read.assets.len(), 2);
        assert!(read.extended);
        assert_eq!(spilled_rows(&read, "workspace_snapshots")[0]["id"], "w1");
        assert_eq!(spilled_rows(&read, "action_acks")[0]["event_id"], "ev-1");
        assert_eq!(
            spilled_rows(&read, "clipboard_group_items")[0]["item_id"],
            "i1"
        );
        let dst = memdb();
        import_read(&dst, &read).unwrap();
        let restored_root = dir.join("clipboard-restored");
        assert_eq!(commit_assets(&read.assets, &restored_root).unwrap(), 2);
        assert_eq!(
            std::fs::read(restored_root.join("images/i1.png")).unwrap(),
            b"\x89PNG\r\n\x1a\nimage-bytes-12345"
        );
        let count: i64 = dst
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(count, 1);
        let link_task: String = dst
            .with_conn(|c| {
                c.query_row(
                    "SELECT task_id FROM clipboard_task_links WHERE id='cl1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(link_task, "t1");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sealed_clipboard_bundle_requires_passphrase_and_roundtrips() {
        let dir = temp_dir("sealed-clipboard");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                 VALUES ('i2','text','SECRET-CLIP-BODY','','SECRET-PREVIEW','hash-2',16,'','',0,0,'[]',0,0,1,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok(())
        })
        .unwrap();
        let target = dir.join("sealed.json");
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

        // 落盘文件不含剪贴板正文/预览/哈希明文
        let raw = std::fs::read_to_string(&target).unwrap();
        assert!(!raw.contains("SECRET-CLIP-BODY"), "剪贴板正文不应明文落盘");
        assert!(!raw.contains("SECRET-PREVIEW"), "剪贴板预览不应明文落盘");
        assert!(!raw.contains("hash-2"), "剪贴板内容哈希不应明文落盘");
        let img_b64 = base64::engine::general_purpose::STANDARD
            .encode(b"\x89PNG\r\n\x1a\nimage-bytes-12345");
        let thumb_b64 =
            base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nthumb");
        assert!(!raw.contains(&img_b64), "剪贴板原图不应以明文 Base64 落盘");
        assert!(!raw.contains(&thumb_b64), "剪贴板缩略图不应以明文 Base64 落盘");
        assert_eq!(bundle_meta(&target).unwrap()["clipboard_sealed"], true);
        assert_eq!(
            bundle_meta(&target).unwrap()["clipboard_assets_sealed"],
            true
        );

        // 缺口令 → 明确要求口令；错误口令 → 解密失败
        let err = read_bundle(&target, &dir.join("no-secret")).unwrap_err();
        assert!(matches!(err, AppError::PermissionRequired(_)));
        assert!(read_bundle_with_secret(&target, &dir.join("wrong"), Some("wrong passphrase"))
            .is_err());

        let read = read_bundle_with_secret(
            &target,
            &dir.join("ok"),
            Some("correct horse battery"),
        )
        .unwrap();
        let rows = spilled_rows(&read, "clipboard_items");
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|r| r["text"] == "SECRET-CLIP-BODY"));
        // 资产分块在内存解密后按明文 SHA-256 校验暂存，恢复提交得到原始 PNG 字节
        assert_eq!(read.assets.len(), 2);
        let restored_root = dir.join("clipboard-restored");
        assert_eq!(commit_assets(&read.assets, &restored_root).unwrap(), 2);
        assert_eq!(
            std::fs::read(restored_root.join("images/i1.png")).unwrap(),
            b"\x89PNG\r\n\x1a\nimage-bytes-12345"
        );
        assert_eq!(
            std::fs::read(restored_root.join("thumbs/i1.png")).unwrap(),
            b"\x89PNG\r\n\x1a\nthumb"
        );
        let dst = memdb();
        import_read(&dst, &read).unwrap();
        let count: i64 = dst
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(count, 2);

        // 不传口令的备份仍是原明文分块格式，读取行为不变
        let plain = dir.join("plain.json");
        write_bundle(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &plain,
            BackupKind::Full,
        )
        .unwrap();
        assert_eq!(bundle_meta(&plain).unwrap()["clipboard_sealed"], false);
        assert_eq!(
            bundle_meta(&plain).unwrap()["clipboard_assets_sealed"],
            false
        );
        assert!(read_bundle(&plain, &dir.join("plain-read")).is_ok());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sealed_clipboard_bundle_recovery_slot_unlocks_without_passphrase() {
        let dir = temp_dir("sealed-recovery");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                 VALUES ('i2','text','RECOVERY-BODY','','RECOVERY-PREVIEW','hash-2',16,'','',0,0,'[]',0,0,1,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok(())
        })
        .unwrap();
        let target = dir.join("with-recovery.json");
        let (_written, recovery) = write_bundle_sealed_with_recovery(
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
        let recovery = recovery.expect("with_recovery 必须返回恢复密钥");
        assert!(!recovery.trim().is_empty());

        // 恢复密钥只存在于返回值，不写入备份文件
        let raw = std::fs::read_to_string(&target).unwrap();
        assert!(!raw.contains(&recovery), "恢复密钥不应落盘");
        assert!(!raw.contains("RECOVERY-BODY"), "剪贴板正文不应明文落盘");
        let meta = bundle_meta(&target).unwrap();
        assert_eq!(meta["clipboard_sealed"], true);
        assert_eq!(meta["clipboard_recovery_slot"], true);

        // 缺口令与密钥 → 明确要求二者之一
        let err = read_bundle_with_secrets(&target, &dir.join("none"), None, None).unwrap_err();
        assert!(matches!(err, AppError::PermissionRequired(_)));

        // 只有恢复密钥可用；错误密钥失败
        assert!(read_bundle_with_secrets(&target, &dir.join("wrong"), None, Some("BAD-KEY"))
            .is_err());
        let read =
            read_bundle_with_secrets(&target, &dir.join("recovered"), None, Some(&recovery))
                .unwrap();
        let rows = spilled_rows(&read, "clipboard_items");
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|r| r["text"] == "RECOVERY-BODY"));
        let dst = memdb();
        import_read(&dst, &read).unwrap();
        let count: i64 = dst
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(count, 2);

        // 口令通道同一备份仍然可用
        let read_pw = read_bundle_with_secrets(
            &target,
            &dir.join("by-pass"),
            Some("correct horse battery"),
            None,
        )
        .unwrap();
        assert_eq!(spilled_rows(&read_pw, "clipboard_items").len(), 2);

        // 未请求恢复密钥的 sealed 备份不产出 slot，且不能靠恢复密钥解锁
        let plain_sealed = dir.join("plain-sealed.json");
        write_bundle_sealed(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &plain_sealed,
            BackupKind::Full,
            "correct horse battery",
        )
        .unwrap();
        assert_eq!(bundle_meta(&plain_sealed).unwrap()["clipboard_recovery_slot"], false);
        assert!(read_bundle_with_secrets(&plain_sealed, &dir.join("no-rc"), None, Some(&recovery))
            .is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sealed_bundle_exports_portable_plaintext_from_encrypted_source() {
        let dir = temp_dir("sealed-portable");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        db.set_setting("clipboard_encrypt_history", serde_json::json!(true))
            .unwrap();
        let key = secure::cek(&db).unwrap();
        db.with_conn(|c| {
            let text =
                secure::encrypt_field(&key, &secure::item_field_aad("i1", "text"), "PORTABLE-BODY")
                    .unwrap();
            c.execute(
                "UPDATE clipboard_items SET text=?1, html=?2 WHERE id='i1'",
                rusqlite::params![
                    text,
                    secure::encrypt_field(&key, &secure::item_field_aad("i1", "html"), "")
                        .unwrap()
                ],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        // 原图按真实存储形态写成 CEK 容器
        let png = b"\x89PNG\r\n\x1a\nimage-bytes-12345";
        let container =
            secure::encrypt_bytes(&key, &secure::item_asset_aad("i1", "image"), png).unwrap();
        std::fs::write(root.join("images/i1.png"), &container).unwrap();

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
        let raw = std::fs::read_to_string(&target).unwrap();
        assert!(!raw.contains("tdcl1:"), "备份不应保留本机 CEK 字段密文");
        let container_b64 =
            base64::engine::general_purpose::STANDARD.encode(&container);
        assert!(
            !raw.contains(&container_b64),
            "备份不应保留本机图片容器密文"
        );
        let png_b64 = base64::engine::general_purpose::STANDARD.encode(png);
        assert!(!raw.contains(&png_b64), "图片字节必须封在 BEK 密文内");

        let read = read_bundle_with_secret(
            &target,
            &dir.join("portable-read"),
            Some("correct horse battery"),
        )
        .unwrap();
        let rows = spilled_rows(&read, "clipboard_items");
        assert_eq!(rows[0]["text"], "PORTABLE-BODY");
        assert_eq!(read.assets.len(), 2);
        assert_eq!(
            std::fs::read(&read.assets[0].path).unwrap(),
            b"\x89PNG\r\n\x1a\nimage-bytes-12345"
        );
        std::fs::remove_dir_all(dir).ok();
    }
