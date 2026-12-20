//! 设置、密码、剪贴板与审计备份（自 secure_vault/commands.rs 1595–1844 行拆分）。

use super::*;

// ── 设置 / 密码 / 剪贴板 ─────────────────────────────────────

#[tauri::command]
pub fn vault_settings_get(state: State<'_, Arc<VaultState>>) -> Result<LockSettings, VaultError> {
    let _ = require_unlocked(state.inner())?;
    Ok(state.session.read().lock_settings.clone())
}

#[tauri::command]
pub fn vault_settings_set(
    state: State<'_, Arc<VaultState>>,
    settings: LockSettings,
) -> Result<(), VaultError> {
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    settings.validate()?;
    let store_settings = state.with_store(|s| {
        save_lock_settings(s, &dek, &salt, 1, &settings)?;
        s.audit("settings_update", "ok", None, None)
    });
    store_settings?;
    state.session.write().lock_settings = settings;
    Ok(())
}

#[tauri::command]
pub fn vault_generate_password(
    options: password_gen::GenerateOptions,
) -> Result<password_gen::GeneratedDto, VaultError> {
    password_gen::generate(&options)
}

#[tauri::command]
pub fn vault_evaluate_password_strength(
    password: String,
) -> Result<password_gen::StrengthDto, VaultError> {
    Ok(password_gen::evaluate(&password))
}

#[tauri::command]
pub fn vault_copy_secret(
    state: State<'_, Arc<VaultState>>,
    record_id: String,
    field_id: String,
    clear_after_secs: Option<u16>,
) -> Result<CopyReceiptDto, VaultError> {
    let (dek, generation) = require_unlocked(state.inner())?;
    let salt = session_salt(state.inner())?;
    let rec = state
        .with_store(|s| s.get_record(&record_id))?
        .ok_or_else(VaultError::not_found)?;
    let secret = decrypt_secret(&dek, &salt, &rec)?;
    let mut field = secret
        .fields
        .into_iter()
        .find(|f| f.id == field_id)
        .ok_or_else(VaultError::not_found)?;

    let rt =
        clipboard_runtime(&state.app).ok_or_else(|| VaultError::io("clipboard:unavailable"))?;
    // 移动而不是复制：明文只有一份，写完后显式清零。
    let text = std::mem::take(&mut *field.value);
    let digest = sha256(text.as_bytes());
    let mut payload = ClipboardPayload::Text { text, html: None };
    platform::write_payload_notifying(&payload, &rt.self_write)
        .map_err(|e| VaultError::io(format!("clipboard:{e}")))?;

    let secs = clear_after_secs
        .map(|v| v as u64)
        .unwrap_or_else(|| state.session.read().lock_settings.clipboard_clear_secs)
        .clamp(5, 300);
    let token = uuid::Uuid::new_v4().to_string();
    let pending = PendingCopy {
        token: token.clone(),
        record_id: record_id.clone(),
        field_id,
        digest,
        expires: Instant::now() + Duration::from_secs(secs),
        clear_after_secs: secs,
    };
    // 登记票据与世代复核必须在同一把写锁内：否则「复核通过 → 锁定 → 登记」会把
    // 票据写进已经清空的会话，锁定流程再也看不到它（密码就留在剪贴板上）。
    let registered = {
        let mut s = state.session.write();
        if s.generation == generation && s.is_unlocked() {
            s.pending_copy = Some(pending);
            true
        } else {
            false
        }
    };
    if let ClipboardPayload::Text { text, .. } = &mut payload {
        text.zeroize();
    }
    if !registered {
        // 锁定/会话切换发生在解密与写入之间：剪贴板里已经有明文，立刻按指纹清掉。
        // 清不掉（被其他程序占用）时如实返回错误，不谎称复制成功。
        use crate::clipboard::platform::{try_scrub_text_if_digest, ScrubOutcome};
        let cleared = matches!(
            try_scrub_text_if_digest(&digest, &rt.self_write),
            ScrubOutcome::Cleared | ScrubOutcome::NothingToClear | ScrubOutcome::ContentChanged
        );
        if !cleared {
            let ticket = crate::secure_vault::session::ScrubTicket {
                digest,
                deadline: Instant::now() + crate::secure_vault::SCRUB_BUDGET,
                attempts: 0,
            };
            *state.scrub.lock() = Some(ticket.clone());
            // 与锁定路径共用同一套退避重试：票据必须有人继续处理，
            // 否则「清不掉就丢掉票据」等于把明文留在剪贴板上。
            crate::secure_vault::VaultState::spawn_scrub_retry(state.inner().clone(), ticket);
        }
        return Err(VaultError::locked());
    }
    let _ = mark_used_inner(state.inner(), &record_id);

    let st = state.inner().clone();
    let token_clone = token.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(secs)).await;
        let _ = clear_clipboard_if_unchanged(&st, &token_clone);
    });
    Ok(CopyReceiptDto {
        cleared_after_secs: secs,
        token,
    })
}

#[tauri::command]
pub fn vault_clipboard_clear_now(
    state: State<'_, Arc<VaultState>>,
) -> Result<ClearResultDto, VaultError> {
    let token = state
        .session
        .read()
        .pending_copy
        .as_ref()
        .map(|p| p.token.clone());
    if let Some(t) = token {
        return clear_clipboard_if_unchanged(state.inner(), &t);
    }
    // 已锁定：`pending_copy` 随会话清空，但锁定清理票据可能还在预算内重试。
    // 用户此时点「立即清除」应当立刻再试一次，而不是直接回答 nothing_pending。
    let ticket = state.scrub.lock().clone();
    if let Some(ticket) = ticket {
        let rt =
            clipboard_runtime(&state.app).ok_or_else(|| VaultError::io("clipboard:unavailable"))?;
        use crate::clipboard::platform::{try_scrub_text_if_digest, ScrubOutcome};
        let outcome = try_scrub_text_if_digest(&ticket.digest, &rt.self_write);
        if outcome != ScrubOutcome::Busy {
            *state.scrub.lock() = None;
        }
        return Ok(match outcome {
            ScrubOutcome::Cleared => ClearResultDto {
                cleared: true,
                reason: "cleared".to_string(),
            },
            ScrubOutcome::NothingToClear => ClearResultDto {
                cleared: true,
                reason: "already_empty".to_string(),
            },
            ScrubOutcome::ContentChanged => ClearResultDto {
                cleared: false,
                reason: "changed_by_user".to_string(),
            },
            ScrubOutcome::Busy => ClearResultDto {
                cleared: false,
                reason: "unavailable".to_string(),
            },
            ScrubOutcome::Unavailable => ClearResultDto {
                cleared: false,
                reason: "write_failed".to_string(),
            },
        });
    }
    Ok(ClearResultDto {
        cleared: false,
        reason: "nothing_pending".to_string(),
    })
}

// ── 审计 / 备份 ──────────────────────────────────────────────

#[tauri::command]
pub fn vault_audit_list(
    state: State<'_, Arc<VaultState>>,
) -> Result<Vec<AuditEventDto>, VaultError> {
    let rows = state.with_store(|s| s.load_audit(200))?;
    Ok(rows
        .into_iter()
        .map(|r| AuditEventDto {
            id: r.id,
            at: r.at,
            event: r.event,
            outcome: r.outcome,
            reason_code: r.reason_code,
            count: r.count,
        })
        .collect())
}

#[tauri::command]
pub async fn vault_export_backup(
    state: State<'_, Arc<VaultState>>,
    path: String,
    passphrase: String,
    include_settings: Option<bool>,
    overwrite: Option<bool>,
) -> Result<BackupSummaryDto, VaultError> {
    crate::secure_vault::backup::export_backup(
        state.inner(),
        &path,
        &passphrase,
        include_settings.unwrap_or(true),
        overwrite.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub fn vault_backup_inspect(path: String) -> Result<BackupInspectDto, VaultError> {
    let header = crate::secure_vault::backup::inspect(&path)?;
    Ok(BackupInspectDto {
        path,
        version: header.version,
        vault_id: header.vault_id,
        created_at: header.created_at,
        mode: header.mode,
        record_count: header.record_count,
        payload_len: header.payload_len,
    })
}

#[tauri::command]
pub async fn vault_backup_import(
    state: State<'_, Arc<VaultState>>,
    path: String,
    passphrase: String,
    new_master_password: String,
) -> Result<ImportResultDto, VaultError> {
    crate::secure_vault::backup::import_backup(
        state.inner(),
        &path,
        &passphrase,
        &new_master_password,
    )
    .await
}

