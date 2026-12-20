//! 状态与生命周期：锁定、改密与恢复密钥（自 secure_vault/commands.rs 724–944 行拆分）。

use super::*;

#[tauri::command]
pub fn vault_lock(
    state: State<'_, Arc<VaultState>>,
    reason: Option<String>,
) -> Result<(), VaultError> {
    let reason = match reason.as_deref() {
        Some("idle") => LockReason::Idle,
        Some("background") => LockReason::Background,
        Some("system_lock") => LockReason::SystemLock,
        Some("sleep") => LockReason::Sleep,
        Some("window_hidden") => LockReason::WindowHidden,
        _ => LockReason::Manual,
    };
    state.lock(reason);
    Ok(())
}

#[tauri::command]
pub fn vault_touch(state: State<'_, Arc<VaultState>>) -> Result<(), VaultError> {
    state.note_activity();
    Ok(())
}

#[tauri::command]
pub fn vault_app_background(
    state: State<'_, Arc<VaultState>>,
    background: bool,
) -> Result<(), VaultError> {
    state.on_background(background);
    Ok(())
}

#[tauri::command]
pub async fn vault_change_master_password(
    state: State<'_, Arc<VaultState>>,
    current: String,
    new_password: String,
) -> Result<(), VaultError> {
    let _gate = state.unlock_gate.lock().await;
    let (dek, _) = require_unlocked(state.inner())?;
    validate_master_password(&new_password)?;
    let old_env = state
        .with_store(|s| s.get_envelope("master"))?
        .ok_or_else(VaultError::not_found)?;
    let parsed = Envelope::from_json(&old_env.envelope_json)?;
    let salt = parsed.salt()?;
    let params = parsed.argon2_params()?;
    let password = current.clone();
    let old_kek = tauri::async_runtime::spawn_blocking(move || {
        kdf::derive_master_kek(&password, &salt, &params)
    })
    .await
    .map_err(|_| VaultError::internal("join"))??;
    if envelope::unwrap_dek(&old_kek, &parsed.wrap, &parsed.vault_id, "master").is_err() {
        return Err(VaultError::bad_password());
    }

    let new_salt: [u8; 16] = random_array()?;
    let new_params = Argon2Params::baseline();
    let new_password_copy = new_password.clone();
    let new_kek = tauri::async_runtime::spawn_blocking(move || {
        kdf::derive_master_kek(&new_password_copy, &new_salt, &new_params)
    })
    .await
    .map_err(|_| VaultError::internal("join"))??;
    let wrap = envelope::wrap_dek(&new_kek, &dek, &parsed.vault_id, "master")?;
    let now = now_iso();
    let new_env = Envelope {
        format: crate::secure_vault::crypto::ENVELOPE_FORMAT.to_string(),
        version: crate::secure_vault::crypto::ENVELOPE_VERSION,
        vault_id: parsed.vault_id.clone(),
        slot: "master".to_string(),
        kdf: KdfInfo {
            alg: "argon2id".to_string(),
            lib_version: Some(19),
            m_cost_kib: Some(new_params.m_cost_kib),
            t_cost: Some(new_params.t_cost),
            p_cost: Some(new_params.p_cost),
            salt_b64: secret_bytes::b64_encode(&new_salt),
        },
        wrap,
        dek_ver: parsed.dek_ver,
        created_at: parsed.created_at.clone(),
        updated_at: now.clone(),
    };
    state.with_store(|s| {
        s.put_envelope("master", &new_env.to_json()?, parsed.dek_ver, &now)?;
        s.set_meta("master_reforged_at", &now)?;
        s.audit("change_master_password", "ok", None, None)
    })?;
    Ok(())
}

#[tauri::command]
pub async fn vault_recover_set_password(
    state: State<'_, Arc<VaultState>>,
    new_password: String,
) -> Result<(), VaultError> {
    let _gate = state.unlock_gate.lock().await;
    let (dek, vault_id, dek_ver) = {
        let s = state.session.read();
        if s.runtime != RuntimeState::Recovery {
            return Err(VaultError::recovery_readonly());
        }
        (
            s.dek_copy().ok_or_else(VaultError::locked)?,
            s.vault_id.clone(),
            s.dek_ver,
        )
    };
    validate_master_password(&new_password)?;
    let new_salt: [u8; 16] = random_array()?;
    let params = Argon2Params::baseline();
    let password = new_password.clone();
    let kek = tauri::async_runtime::spawn_blocking(move || {
        kdf::derive_master_kek(&password, &new_salt, &params)
    })
    .await
    .map_err(|_| VaultError::internal("join"))??;
    let wrap = envelope::wrap_dek(&kek, &dek, &vault_id, "master")?;
    let now = now_iso();
    let env = Envelope {
        format: crate::secure_vault::crypto::ENVELOPE_FORMAT.to_string(),
        version: crate::secure_vault::crypto::ENVELOPE_VERSION,
        vault_id,
        slot: "master".to_string(),
        kdf: KdfInfo {
            alg: "argon2id".to_string(),
            lib_version: Some(19),
            m_cost_kib: Some(params.m_cost_kib),
            t_cost: Some(params.t_cost),
            p_cost: Some(params.p_cost),
            salt_b64: secret_bytes::b64_encode(&new_salt),
        },
        wrap,
        dek_ver,
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    state.with_store(|s| {
        s.put_envelope("master", &env.to_json()?, dek_ver, &now)?;
        s.audit("recover_set_password", "ok", None, None)
    })?;
    {
        let mut s = state.session.write();
        s.runtime = RuntimeState::Unlocked;
        s.last_activity = Instant::now();
    }
    Ok(())
}

#[tauri::command]
pub fn vault_regenerate_recovery_key(
    state: State<'_, Arc<VaultState>>,
) -> Result<Vec<String>, VaultError> {
    let (dek, vault_id, dek_ver) = {
        let s = state.session.read();
        if !s.is_unlocked() {
            return Err(VaultError::locked());
        }
        (
            s.dek_copy().ok_or_else(VaultError::locked)?,
            s.vault_id.clone(),
            s.dek_ver,
        )
    };
    let bytes: [u8; 20] = random_array()?;
    let kek = kdf::derive_recovery_kek(&bytes)?;
    let wrap = envelope::wrap_dek(&kek, &dek, &vault_id, "recovery")?;
    let now = now_iso();
    let env = Envelope {
        format: crate::secure_vault::crypto::ENVELOPE_FORMAT.to_string(),
        version: crate::secure_vault::crypto::ENVELOPE_VERSION,
        vault_id,
        slot: "recovery".to_string(),
        kdf: KdfInfo {
            alg: "hkdf-sha256".to_string(),
            lib_version: None,
            m_cost_kib: None,
            t_cost: None,
            p_cost: None,
            salt_b64: String::new(),
        },
        wrap,
        dek_ver,
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    state.with_store(|s| {
        s.put_envelope("recovery", &env.to_json()?, dek_ver, &now)?;
        s.audit("regenerate_recovery", "ok", None, None)
    })?;
    let code = secret_bytes::encode_recovery(&bytes);
    Ok(secret_bytes::recovery_groups(&code))
}

#[tauri::command]
pub fn vault_delete(state: State<'_, Arc<VaultState>>, confirm: String) -> Result<(), VaultError> {
    if confirm != DELETE_CONFIRM {
        return Err(VaultError::validation(
            "确认文本",
            "必须逐字输入 DELETE VAULT",
        ));
    }
    let (dek, _) = require_unlocked(state.inner())?;
    drop(dek);
    {
        let mut s = state.session.write();
        s.clear(LockReason::Manual);
        s.runtime = RuntimeState::NoVault;
        s.last_lock_reason = None;
    }
    *state.store.lock() = None;
    let path = state.store_path();
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(path.with_extension("db-wal"));
    let _ = std::fs::remove_file(path.with_extension("db-shm"));
    remove_crash_marker(state.inner());
    Ok(())
}

