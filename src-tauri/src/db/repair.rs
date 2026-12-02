//! 剪贴板配置的显式修复：备份原值、事务内重写、提交前校验。
//!
//! 修复必须由用户显式触发；`resume=false` 只修不恢复采集。

use std::collections::HashMap;

use rusqlite::{Connection, TransactionBehavior};

use super::bootstrap::put_setting;
use super::clipboard::{ClipboardConfig, ClipboardConfigErrorKind};
use super::{Db, Settings};
use crate::error::{AppError, AppResult};

impl Settings {
    /// 用户显式修复损坏的剪贴板配置。
    ///
    /// 整个「读取 → 备份 → 修复 → 校验」在一写事务内完成：监听线程读取设置
    /// 走同一写连接，事务提交前只能看到修复前的 fail-closed 状态，提交后
    /// 才能看到完整的合法状态；中途失败整体回滚。
    ///
    /// - `resume=false`：只修复，强制暂停，绝不自动恢复采集；
    /// - `resume=true`：仅由用户显式触发，全部键修复并校验通过后才恢复。
    pub fn repair_clipboard(db: &Db, resume: bool) -> AppResult<ClipboardConfig> {
        db.with_conn(|conn| Self::repair_clipboard_tx(conn, resume))?;
        Ok(Self::load_clipboard(db))
    }

    fn repair_clipboard_tx(conn: &Connection, resume: bool) -> AppResult<()> {
        let tx = match rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate) {
            Ok(tx) => tx,
            // 数据库不可用：不写任何东西，由调用方重新读取并 fail-closed。
            Err(_) => return Ok(()),
        };
        let raw = match read_all_settings_raw(&tx) {
            Ok(raw) => raw,
            Err(_) => return Ok(()),
        };
        repair_hook(RepairPhase::AfterRead)?;
        let config = Self::clipboard_config_from_raw(&raw);
        let now = crate::agents::now_iso();

        let Some(error) = config.error.as_ref() else {
            if !resume {
                // 配置本身健康且用户只要「仅修复」：不写库，避免无意义变更。
                return Ok(());
            }
            put_setting(&tx, "clipboard_enabled", &serde_json::json!(true), &now)?;
            put_setting(&tx, "clipboard_paused", &serde_json::json!(false), &now)?;
            verify_clipboard_repair(&tx, true)?;
            repair_hook(RepairPhase::BeforeCommit)?;
            tx.commit()?;
            return Ok(());
        };
        if error.kind == ClipboardConfigErrorKind::Consent {
            // 授权缺失/损坏不是「设置损坏」：修复命令不得代替用户的知情同意。
            // 保留原记录（供审计），由授权流程重新写入 Granted/Declined。
            tracing::warn!("剪贴板授权记录需用户重新确认，配置修复不做替代授权");
            return Ok(());
        }

        // 原始值备份（缺失键记 null），保留损坏原因与来源，绝不静默删除。
        let mut backup = match raw
            .get("clipboard_config_corrupt_backup")
            .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
            .and_then(|v| v.as_object().cloned())
        {
            Some(obj) => obj,
            None => {
                let mut obj = serde_json::Map::new();
                if let Some(prev) = raw.get("clipboard_config_corrupt_backup") {
                    obj.insert(
                        "_replaced_backup_raw".into(),
                        serde_json::Value::String(prev.clone()),
                    );
                }
                obj
            }
        };
        for key in &error.keys {
            backup.insert(
                key.clone(),
                match raw.get(key) {
                    Some(raw_value) => serde_json::Value::String(raw_value.clone()),
                    None => serde_json::Value::Null,
                },
            );
        }
        backup.insert(
            "_last_repair".into(),
            serde_json::json!({
                "kind": error.kind,
                "keys": error.keys,
                "origin": config.origin,
                "at": now,
                "resume": resume,
            }),
        );
        put_setting(
            &tx,
            "clipboard_config_corrupt_backup",
            &serde_json::Value::Object(backup),
            &now,
        )?;
        repair_hook(RepairPhase::AfterBackup)?;

        for key in &error.keys {
            let value = match (resume, key.as_str()) {
                // 无法解析/缺失的开关：仅修复时按最保守值落盘；
                // 显式恢复是唯一允许写 true 的路径。
                (true, "clipboard_enabled") => serde_json::json!(true),
                (false, "clipboard_enabled") => serde_json::json!(false),
                (_, "clipboard_paused") => serde_json::json!(!resume),
                _ => match Self::clipboard_setting_default(key) {
                    Some(v) => v,
                    None => continue,
                },
            };
            put_setting(&tx, key, &value, &now)?;
        }
        // 最终启停状态单独落定：即使开关键没坏，「仅修复」也必须保持暂停。
        if resume {
            put_setting(&tx, "clipboard_enabled", &serde_json::json!(true), &now)?;
            put_setting(&tx, "clipboard_paused", &serde_json::json!(false), &now)?;
        } else {
            put_setting(&tx, "clipboard_paused", &serde_json::json!(true), &now)?;
        }
        repair_hook(RepairPhase::AfterWrites)?;
        verify_clipboard_repair(&tx, resume)?;
        repair_hook(RepairPhase::BeforeCommit)?;
        tx.commit()?;
        Ok(())
    }
}

/// 修复事务内的校验：所有设置键可解析，且采集状态恰好等于用户选择。
///
/// 只校验设置层：授权记录由 `consent` 流程单独维护，修复不能授权，
/// 也不能把「未授权」当成修复失败。
fn verify_clipboard_repair(conn: &Connection, resume: bool) -> AppResult<()> {
    let raw = read_all_settings_raw(conn)?;
    let mut settings = Settings::default();
    if settings.reload_clipboard_raw(&raw).is_some() {
        return Err(AppError::Validation("剪贴板配置修复校验失败".into()));
    }
    let state_ok = if resume {
        settings.clipboard_enabled && !settings.clipboard_paused
    } else {
        settings.clipboard_paused
    };
    if !state_ok {
        return Err(AppError::Validation("剪贴板配置修复校验失败".into()));
    }
    Ok(())
}

pub(super) fn read_all_settings_raw(conn: &Connection) -> AppResult<HashMap<String, String>> {
    let mut stmt = conn.prepare("SELECT key, value FROM application_settings")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut out = HashMap::new();
    for row in rows {
        let (key, value) = row?;
        out.insert(key, value);
    }
    Ok(out)
}

/// 修复事务的测试检查点（生产构建为空实现，无运行时开销）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RepairPhase {
    AfterRead,
    AfterBackup,
    AfterWrites,
    BeforeCommit,
}

#[cfg(test)]
pub(super) type RepairHook = std::sync::Arc<dyn Fn(RepairPhase) -> AppResult<()>>;

#[cfg(test)]
thread_local! {
    static REPAIR_HOOK: std::cell::RefCell<Option<RepairHook>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(super) fn set_repair_hook(hook: Option<RepairHook>) {
    REPAIR_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(test)]
fn repair_hook(phase: RepairPhase) -> AppResult<()> {
    let hook = REPAIR_HOOK.with(|slot| slot.borrow().clone());
    match hook {
        Some(hook) => hook(phase),
        None => Ok(()),
    }
}

#[cfg(not(test))]
fn repair_hook(_phase: RepairPhase) -> AppResult<()> {
    Ok(())
}
