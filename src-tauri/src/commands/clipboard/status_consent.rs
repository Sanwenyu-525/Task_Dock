//! 状态、采集同意与加密状态（自 commands/clipboard.rs 1288–1572 行拆分）。

use super::*;

/// 采集状态机（与前端 `ClipboardMonitorState` 对齐）。未授权是独立根因态，
/// 不复用「已暂停」或「已停用」，也不允许显示为「监听中」。
fn capture_state(config: &crate::db::ClipboardConfig, monitoring: bool) -> &'static str {
    if !config.consent_granted() {
        "unauthorized"
    } else if config.error.is_some() {
        "config_error"
    } else if !config.settings.clipboard_enabled {
        "disabled"
    } else if config.settings.clipboard_paused {
        "paused"
    } else if monitoring {
        "active"
    } else {
        "not_running"
    }
}

fn consent_status_json(config: &crate::db::ClipboardConfig) -> serde_json::Value {
    use crate::clipboard::consent::{ConsentScopes, CONSENT_VERSION};
    match config.consent.as_ref() {
        Some(record) => serde_json::json!({
            "state": record.state.as_str(),
            "version": record.version,
            "requiredVersion": CONSENT_VERSION,
            "scopes": record.scopes,
            "decidedAt": record.decided_at,
            "source": record.source,
            "needsDecision": record.state.needs_decision(),
            "upgradeReview": record.state == crate::clipboard::consent::ConsentState::PendingUpgrade,
            "prior": record.prior,
        }),
        // 记录缺失/损坏：明确是「未授权」，不是「授权已通过」。
        None => serde_json::json!({
            "state": "invalid",
            "version": 0,
            "requiredVersion": CONSENT_VERSION,
            "scopes": ConsentScopes::default(),
            "decidedAt": null,
            "source": config.origin,
            "needsDecision": true,
            "upgradeReview": false,
            "prior": null,
        }),
    }
}

fn clipboard_status_value(rt: &Arc<ClipboardRuntime>) -> serde_json::Value {
    let config = Settings::load_clipboard(&rt.db);
    let monitoring = rt.monitoring();
    serde_json::json!({
        // 配置异常时对外如实报告「未启用 / 已暂停」，避免界面显示“监听中”。
        "enabled": config.error.is_none() && config.settings.clipboard_enabled,
        "paused": config.error.is_some() || config.settings.clipboard_paused,
        "monitoring": monitoring,
        // 维护线程（看门狗 + 过期清理）是否仍在运行：暂停后据此区分
        // 「已暂停」与「仍在收尾」，前端不得只凭 paused 文案冒充已释放资源。
        "maintenance": rt.maintenance_running(),
        // 采集实例是否正在异步回收（暂停不再阻塞 UI；回收完成前不算 paused）。
        "draining": rt.capture_draining(),
        "configError": config.error,
        "configOrigin": config.origin,
        "captureAllowed": config.capture_allowed(),
        // 未授权（含授权记录缺失/损坏）：采集被后端强制停止，粘贴与历史仍可用。
        "unauthorized": !config.consent_granted(),
        "captureState": capture_state(&config, monitoring),
        "consent": consent_status_json(&config),
        "activeJob": rt.paste.active_job(),
        "platform": std::env::consts::OS,
        "monitor": platform::monitor_stats(),
    })
}

#[tauri::command]
pub fn clipboard_status(state: State<'_, Arc<ClipboardRuntime>>) -> serde_json::Value {
    clipboard_status_value(runtime(&state))
}

/// 写入设置：事务内 UPSERT（授权决策与范围、启停必须原子生效）。
fn put_setting_tx(
    conn: &rusqlite::Connection,
    key: &str,
    value: serde_json::Value,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        rusqlite::params![key, serde_json::to_string(&value)?, now],
    )?;
    Ok(())
}

/// 隐私授权决策：`grant` / `decline` / `revoke` / `defer`。
///
/// 后端是唯一安全边界：本命令写入版本化授权记录并同步采集范围开关；
/// 未授权时无论设置页开关如何，监听都不会读取剪贴板正文或写入历史。
/// - `grant`：必须包含文本范围；`images/files/html` 由本次勾选决定。
///   - 全新/拒绝/撤回后授权：默认开启采集（`enable=false` 可只授权不启用）；
///   - 升级确认：沿用用户确认前的 enabled/paused 偏好，不静默改动其选择。
/// - `decline`/`revoke`：写入拒绝/撤回状态并关闭采集；**不删除任何历史**。
/// - `defer`（暂不开启）：保持待确认状态，只关闭采集，下次进入再引导。
#[tauri::command]
pub fn clipboard_consent_decide(
    state: State<'_, Arc<ClipboardRuntime>>,
    action: String,
    scopes: Option<crate::clipboard::consent::ConsentScopes>,
    enable: Option<bool>,
) -> AppResult<serde_json::Value> {
    use crate::clipboard::consent::{ConsentRecord, ConsentScopes, ConsentState, CONSENT_VERSION};

    let rt = Arc::clone(runtime(&state));
    let before = Settings::load_clipboard(&rt.db);
    let now = crate::agents::now_iso();
    let prior_record = before.consent.clone();
    let upgrade = prior_record
        .as_ref()
        .is_some_and(|r| r.state == ConsentState::PendingUpgrade);

    // 1) 目标状态与范围
    let (record, patch) = match action.as_str() {
        "grant" => {
            let chosen = scopes
                .or_else(|| prior_record.as_ref().map(|r| r.scopes))
                .unwrap_or_else(ConsentScopes::text_only);
            if !chosen.text {
                return Err(AppError::Validation(
                    "采集授权必须包含文本范围；图片/文件可在其基础上单独选择".into(),
                ));
            }
            if !chosen.any() {
                return Err(AppError::Validation("至少选择一个采集范围".into()));
            }
            let record = ConsentRecord {
                version: CONSENT_VERSION,
                state: ConsentState::Granted,
                scopes: chosen,
                decided_at: Some(now.clone()),
                source: "user".into(),
                prior: prior_record.as_ref().and_then(|r| r.prior),
            };
            // 升级确认：恢复确认前的采集偏好（含暂停），不把暂停改成采集。
            let (enabled, paused) = if upgrade {
                let prior = prior_record.as_ref().and_then(|r| r.prior);
                (
                    prior.map(|p| p.enabled).unwrap_or(true),
                    prior.map(|p| p.paused).unwrap_or(false),
                )
            } else {
                (enable.unwrap_or(true), false)
            };
            let patch = vec![
                ("clipboard_enabled", enabled),
                ("clipboard_paused", paused),
                ("clipboard_capture_images", chosen.images),
                ("clipboard_capture_files", chosen.files),
                ("clipboard_capture_html", chosen.html),
            ];
            (record, patch)
        }
        "decline" => {
            let record = ConsentRecord {
                version: CONSENT_VERSION,
                state: ConsentState::Declined,
                scopes: ConsentScopes::default(),
                decided_at: Some(now.clone()),
                source: "user".into(),
                prior: prior_record.as_ref().and_then(|r| r.prior),
            };
            (
                record,
                vec![("clipboard_enabled", false), ("clipboard_paused", false)],
            )
        }
        "revoke" => {
            let record = ConsentRecord {
                version: CONSENT_VERSION,
                state: ConsentState::Revoked,
                scopes: ConsentScopes::default(),
                decided_at: Some(now.clone()),
                source: "user".into(),
                prior: prior_record.as_ref().and_then(|r| r.prior),
            };
            (
                record,
                vec![("clipboard_enabled", false), ("clipboard_paused", false)],
            )
        }
        "defer" => {
            // 保持「待确认」，不伪造同意；只确保当前不采集。
            let mut record = prior_record.clone().unwrap_or_else(|| {
                crate::clipboard::consent::pending_record(
                    &before.settings,
                    before.origin.as_deref(),
                    None,
                )
            });
            if record.state.permits_capture() {
                // 已授权后选择「暂不开启」只是关闭模块，不改授权状态。
                record.state = ConsentState::Granted;
            }
            (
                record,
                vec![("clipboard_enabled", false), ("clipboard_paused", false)],
            )
        }
        other => {
            return Err(AppError::Validation(format!("未知的授权动作: {other}")));
        }
    };

    // 2) 原子写入：授权记录 + 采集范围 + 启停
    let record_for_write = record.clone();
    rt.db.with_transaction(|conn| {
        put_setting_tx(
            conn,
            crate::clipboard::consent::CONSENT_KEY,
            serde_json::to_value(&record_for_write)?,
            &now,
        )?;
        for (key, value) in &patch {
            put_setting_tx(conn, key, serde_json::json!(value), &now)?;
        }
        Ok(())
    })?;

    // 3) 运行时收敛 + 审计 + 事件（只记动作与范围，不含历史内容）
    let config = Settings::load_clipboard(&rt.db);
    rt.apply_config(
        config.capture_allowed(),
        config.settings.clipboard_enabled,
        config.settings.clipboard_paused,
    );
    tracing::info!(
        "剪贴板授权决策：action={} state={} scopes={}",
        action,
        record.state.as_str(),
        crate::clipboard::consent::describe(Some(&record))
    );
    let mut event = AuditEvent::new(
        CATEGORY_CLIPBOARD,
        crate::mobile_sync::audit_events::EVENT_CLIPBOARD_CONSENT_UPDATED,
        "consent",
        RESULT_OK,
    );
    event.reason_code = Some(format!(
        "action={action};state={};text={};images={};files={};html={}",
        record.state.as_str(),
        record.scopes.text,
        record.scopes.images,
        record.scopes.files,
        record.scopes.html
    ));
    security_audit::record(&rt.db, event, false);
    rt.emit_changed("consent");
    Ok(clipboard_status_value(&rt))
}

/// 加密状态自检（只读）：是否已有信封、能否被当前用户解封装、恢复材料是否已生成。
#[tauri::command]
pub fn clipboard_crypto_status(
    state: State<'_, Arc<ClipboardRuntime>>,
) -> AppResult<crate::clipboard::secure::CryptoSelfCheckReport> {
    crate::clipboard::secure::crypto_status(&runtime(&state).db)
}

/// 首次开启加密前的显式自检：创建/解封装信封并做一次往返校验。
/// 失败时前端必须保持开关关闭；后端也会在设置写入路径再校验一次。
#[tauri::command]
pub fn clipboard_crypto_self_check(
    state: State<'_, Arc<ClipboardRuntime>>,
) -> AppResult<crate::clipboard::secure::CryptoSelfCheckReport> {
    crate::clipboard::secure::self_check(&runtime(&state).db)
}

/// 确认「仅本机 DPAPI 保护、不做可迁移恢复材料」的风险（只记录确认时间）。
#[tauri::command]
pub fn clipboard_crypto_ack_no_recovery(
    state: State<'_, Arc<ClipboardRuntime>>,
) -> AppResult<crate::clipboard::secure::CryptoSelfCheckReport> {
    let db = &runtime(&state).db;
    crate::clipboard::secure::mark_recovery_risk_ack(db)?;
    crate::clipboard::secure::crypto_status(db)
}

