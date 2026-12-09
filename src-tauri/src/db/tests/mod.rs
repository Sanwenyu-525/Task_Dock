//! SQLite 迁移、设置与剪贴板配置测试：按分片组织，共享夹具见本文件。

use super::repair::{set_repair_hook, RepairPhase};
use super::*;
use crate::error::AppError;
fn raw_setting(db: &Db, key: &str, raw: &str) {
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, '2026-10-29T00:00:00+00:00')
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![key, raw],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
}

/// 已授权（含全部范围）的测试前置：验证「配置健康时才可能采集」。
/// 只影响本用例库，不触碰生产默认值（生产默认是待确认且不采集）。
fn grant_full_consent(db: &Db) {
    let record = crate::clipboard::consent::ConsentRecord {
        version: crate::clipboard::consent::CONSENT_VERSION,
        state: crate::clipboard::consent::ConsentState::Granted,
        scopes: crate::clipboard::consent::ConsentScopes::full(),
        decided_at: Some("2026-11-28T00:00:00Z".into()),
        source: "test".into(),
        prior: None,
    };
    db.set_setting(
        crate::clipboard::consent::CONSENT_KEY,
        serde_json::to_value(record).unwrap(),
    )
    .unwrap();
}

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("td-{}-{}", tag, uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// 只执行迁移、不执行 seed 的文件库，用于模拟旧版本升级/配置丢失。
fn db_file_with_version(dir: &Path, migration_count: usize) -> std::path::PathBuf {
    let path = dir.join("t.db");
    {
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..migration_count]).unwrap();
    }
    path
}

fn wait_flag(flag: &std::sync::atomic::AtomicBool, timeout: std::time::Duration) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    while !flag.load(Ordering::SeqCst) {
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    true
}

fn sorted_raw(db: &Db) -> Vec<(String, String)> {
    let mut rows = db.all_settings_raw().unwrap();
    rows.sort();
    rows
}

// ── 音频提示（2026-11）──

/// 旧 `agent_alert_sound=false` 只映射等待/失败两类事件；新键存在后不再覆盖。
mod part_01;
mod part_02;
mod part_03;
mod part_04;
mod part_05;
mod part_06;
mod part_07;
mod knowledge_delete_jobs;
mod knowledge_pages;
