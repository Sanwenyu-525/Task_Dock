//! 备份/恢复测试：共享夹具见 `common` 与 `scale`，用例按分片组织。

use super::*;
use crate::agents::now_iso;
use crate::commands::restore::{restore_bundle, RestoreOptions, RestoreState};
use rusqlite::params;
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

mod common;
mod scale;
pub(crate) use common::*;
pub(crate) use scale::*;

mod part_01;
mod part_02;
mod part_03;
mod part_04;
mod part_05;
mod part_06;
    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("td-backup-{}-{}", tag, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 导出清理策略不能随旧备份写回：否则恢复后可能自动删除本机导出包，
    /// 或把保留窗口改短。仅锁常量清单，导入路径统一在此清单处跳过。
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


    fn spilled_count(db: &Db) -> i64 {
        db.with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap()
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
