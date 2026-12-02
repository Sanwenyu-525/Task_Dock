//! 数据库初始化：种子设置、剪贴板默认值与连接参数。
//!
//! 所有初始化写入都在调用方事务或显式事务内完成，失败不留下半套配置。

use std::path::Path;

use rusqlite::{Connection, TransactionBehavior};

use super::clipboard::{
    CLIPBOARD_ORIGIN_EXISTING, CLIPBOARD_ORIGIN_FRESH, CLIPBOARD_ORIGIN_KEY,
    CLIPBOARD_ORIGIN_LEGACY_PAUSED, CLIPBOARD_ORIGIN_MISSING, CLIPBOARD_SETTING_KEYS,
};
use super::repair::read_all_settings_raw;
use super::Settings;
use crate::error::AppResult;
/// 事务内写入设置：缺失时插入，已存在时覆盖。
pub(super) fn put_setting(
    conn: &Connection,
    key: &str,
    value: &serde_json::Value,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        rusqlite::params![key, serde_json::to_string(value)?, now],
    )?;
    Ok(())
}

/// 事务内写入设置：已存在时不覆盖（初始化专用）。
pub(super) fn insert_setting_if_absent(
    conn: &Connection,
    key: &str,
    value: &serde_json::Value,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT OR IGNORE INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
        rusqlite::params![key, serde_json::to_string(value)?, now],
    )?;
    Ok(())
}

/// 剪贴板配置的初始化策略。
///
/// - 已有来源标记：配置已初始化，绝不补齐缺失键；
/// - 全新库（user_version=0）：写入产品默认值但**默认不采集**（`clipboard_enabled=false`），
///   来源 `fresh_default`，等待首次隐私授权；
/// - 无剪贴板模块的旧库（0<version<7）：写入默认值但强制暂停，来源
///   `legacy_upgrade_paused`，等待用户确认后显式恢复；
/// - v7+ 已初始化库却没有任何剪贴板键：只记录 `missing`，保持缺失并
///   fail-closed，等待用户显式修复，不得按默认值自动开启；
/// - 只有部分键：记录 `existing`，不补齐，缺失键由读取路径 fail-closed。
///
/// 整个初始化在一个事务内完成，失败不留下半套配置。
pub(super) fn seed_clipboard_config(conn: &Connection, prior_version: i64) -> AppResult<()> {
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let marker: i64 = tx.query_row(
        "SELECT COUNT(*) FROM application_settings WHERE key = ?1",
        rusqlite::params![CLIPBOARD_ORIGIN_KEY],
        |r| r.get(0),
    )?;
    if marker > 0 {
        return Ok(());
    }
    let now = crate::agents::now_iso();
    let mut present = 0usize;
    for key in CLIPBOARD_SETTING_KEYS {
        let exists: i64 = tx.query_row(
            "SELECT COUNT(*) FROM application_settings WHERE key = ?1",
            rusqlite::params![key],
            |r| r.get(0),
        )?;
        if exists > 0 {
            present += 1;
        }
    }
    let origin = if present > 0 {
        CLIPBOARD_ORIGIN_EXISTING
    } else if prior_version == 0 {
        write_clipboard_defaults(&tx, false, false, &now)?;
        CLIPBOARD_ORIGIN_FRESH
    } else if prior_version < 7 {
        write_clipboard_defaults(&tx, true, true, &now)?;
        CLIPBOARD_ORIGIN_LEGACY_PAUSED
    } else {
        CLIPBOARD_ORIGIN_MISSING
    };
    put_setting(&tx, CLIPBOARD_ORIGIN_KEY, &serde_json::json!(origin), &now)?;
    tx.commit()?;
    Ok(())
}

/// 授权记录的初始化：只写一次，缺失键按来源推导「待确认」状态。
///
/// 与设置初始化分开：`clipboard_config_origin` 只说明配置来源，
/// 授权记录说明「用户是否被告知并同意」。升级用户即使已经有关闭/开启偏好，
/// 也必须先经过一次确认；确认前不改写任何既有设置（不删历史、不改采集偏好）。
pub(super) fn seed_clipboard_consent(conn: &Connection) -> AppResult<()> {
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM application_settings WHERE key = ?1",
        rusqlite::params![crate::clipboard::consent::CONSENT_KEY],
        |r| r.get(0),
    )?;
    if exists > 0 {
        // 已存在（含损坏记录）：不覆盖，由读取路径 fail-closed 等用户重新决定。
        return Ok(());
    }
    let raw = read_all_settings_raw(conn)?;
    let origin = raw
        .get(CLIPBOARD_ORIGIN_KEY)
        .and_then(|s| serde_json::from_str::<String>(s).ok());
    let mut settings = Settings::default();
    if settings.reload_clipboard_raw(&raw).is_some() {
        // 配置本身不可靠时也仍要写入待确认记录，让界面能展示「未授权」而不是空白。
        tracing::warn!("剪贴板配置不可靠，授权记录按待确认写入");
    }
    let record = crate::clipboard::consent::pending_record(&settings, origin.as_deref(), None);
    insert_setting_if_absent(
        conn,
        crate::clipboard::consent::CONSENT_KEY,
        &serde_json::to_value(&record)?,
        &crate::agents::now_iso(),
    )?;
    Ok(())
}

pub(super) fn write_clipboard_defaults(
    conn: &Connection,
    enabled: bool,
    paused: bool,
    now: &str,
) -> AppResult<()> {
    for key in CLIPBOARD_SETTING_KEYS {
        let Some(mut value) = Settings::clipboard_setting_default(key) else {
            continue;
        };
        if *key == "clipboard_paused" {
            value = serde_json::json!(paused);
        }
        if *key == "clipboard_enabled" {
            value = serde_json::json!(enabled);
        }
        insert_setting_if_absent(conn, key, &value, now)?;
    }
    Ok(())
}

pub(super) fn configure_writer(conn: &Connection) -> AppResult<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(())
}

pub(super) fn open_reader(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "query_only", true)?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(conn)
}
