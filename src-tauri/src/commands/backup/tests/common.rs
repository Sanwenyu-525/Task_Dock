//! 备份测试共享夹具：最小库、临时目录、读取与种子数据。

use super::*;

    pub(crate) fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    pub(crate) fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("td-backup-{}-{}", tag, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 导出清理策略不能随旧备份写回：否则恢复后可能自动删除本机导出包，
    /// 或把保留窗口改短。仅锁常量清单，导入路径统一在此清单处跳过。
    #[test]
    pub(crate) fn export_cleanup_settings_are_local_privacy() {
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
    pub(crate) fn consent_and_recovery_markers_are_local_privacy() {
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

    pub(crate) fn seed_minimal(db: &Db) {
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

    pub(crate) fn write_then_read(db: &Db, kind: BackupKind) -> (PathBuf, ReadBackup, PathBuf) {
        let dir = temp_dir("roundtrip");
        let target = dir.join("backup.json");
        write_bundle(db, BackupSources::default(), &target, kind).unwrap();
        let staging = dir.join("staging");
        let read = read_bundle(&target, &staging).unwrap();
        (target, read, dir)
    }

    pub(crate) fn spilled_rows(read: &ReadBackup, table: &str) -> Vec<serde_json::Value> {
        let mut rows = Vec::new();
        for_each_spilled_row(&read.rows_dir, table, |_, row| {
            rows.push(row);
            Ok(())
        })
        .unwrap();
        rows
    }

    pub(crate) fn import_read(db: &Db, read: &ReadBackup) -> AppResult<()> {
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


    pub(crate) fn spilled_count(db: &Db) -> i64 {
        db.with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap()
    }


    pub(crate) fn rewrite_lines(src: &Path, dst: &Path, mutate: impl Fn(&mut Vec<serde_json::Value>)) {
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


    pub(crate) fn seed_clipboard(db: &Db, root: &Path) {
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
