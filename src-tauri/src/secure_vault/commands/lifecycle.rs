//! 状态与生命周期：创建、解锁（自 secure_vault/commands.rs 478–723 行拆分）。

use super::*;

// ── 状态与生命周期 ───────────────────────────────────────────

#[tauri::command]
pub fn vault_status(state: State<'_, Arc<VaultState>>) -> Result<VaultStatusDto, VaultError> {
    let s = state.session.read();
    Ok(VaultStatusDto {
        state: s.runtime,
        has_vault: state.has_vault(),
        unlocked: s.is_unlocked(),
        recovery_mode: s.runtime == RuntimeState::Recovery,
        record_count: if s.is_unlocked() || s.runtime == RuntimeState::Recovery {
            Some(s.index.rows.len())
        } else {
            None
        },
        lock: if s.is_unlocked() || s.runtime == RuntimeState::Recovery {
            Some(s.lock_settings.clone())
        } else {
            None
        },
        startup_error: state.startup_error.lock().clone(),
        last_lock_reason: s.last_lock_reason.map(|r| r.code().to_string()),
    })
}

#[tauri::command]
pub async fn vault_create(
    state: State<'_, Arc<VaultState>>,
    master_password: String,
) -> Result<CreateVaultDto, VaultError> {
    let _gate = state.unlock_gate.lock().await;
    if state.has_vault() {
        return Err(VaultError::already_exists());
    }
    validate_master_password(&master_password)?;

    let vault_id = uuid::Uuid::new_v4().to_string();
    let vault_salt: [u8; 16] = random_array()?;
    let kdf_salt: [u8; 16] = random_array()?;
    let dek: Zeroizing<[u8; 32]> = Zeroizing::new(random_array()?);
    let recovery_bytes: [u8; 20] = random_array()?;
    let params = Argon2Params::baseline();

    let master_kek = kdf::derive_master_kek(&master_password, &kdf_salt, &params)?;
    let recovery_kek = kdf::derive_recovery_kek(&recovery_bytes)?;

    let master_wrap = envelope::wrap_dek(&master_kek, &dek, &vault_id, "master")?;
    let recovery_wrap = envelope::wrap_dek(&recovery_kek, &dek, &vault_id, "recovery")?;
    let created_at = now_iso();

    let master_env = Envelope {
        format: crate::secure_vault::crypto::ENVELOPE_FORMAT.to_string(),
        version: crate::secure_vault::crypto::ENVELOPE_VERSION,
        vault_id: vault_id.clone(),
        slot: "master".to_string(),
        kdf: KdfInfo {
            alg: "argon2id".to_string(),
            lib_version: Some(19),
            m_cost_kib: Some(params.m_cost_kib),
            t_cost: Some(params.t_cost),
            p_cost: Some(params.p_cost),
            salt_b64: secret_bytes::b64_encode(&kdf_salt),
        },
        wrap: master_wrap,
        dek_ver: 1,
        created_at: created_at.clone(),
        updated_at: created_at.clone(),
    };
    let recovery_env = Envelope {
        format: crate::secure_vault::crypto::ENVELOPE_FORMAT.to_string(),
        version: crate::secure_vault::crypto::ENVELOPE_VERSION,
        vault_id: vault_id.clone(),
        slot: "recovery".to_string(),
        kdf: KdfInfo {
            alg: "hkdf-sha256".to_string(),
            lib_version: None,
            m_cost_kib: None,
            t_cost: None,
            p_cost: None,
            salt_b64: String::new(),
        },
        wrap: recovery_wrap,
        dek_ver: 1,
        created_at: created_at.clone(),
        updated_at: created_at.clone(),
    };

    let store = VaultStore::open(&state.store_path())?;
    crate::secure_vault::store::bootstrap(
        &store,
        &Bootstrap {
            vault_id: vault_id.clone(),
            vault_salt_b64: secret_bytes::b64_encode(&vault_salt),
            argon2: params,
            dek_ver: 1,
            master_envelope: master_env.to_json()?,
            recovery_envelope: recovery_env.to_json()?,
            created_at: created_at.clone(),
        },
        &dek,
    )?;
    save_lock_settings(&store, &dek, &vault_salt, 1, &LockSettings::default())?;
    store.audit("vault_create", "ok", None, None)?;
    state.insert_store(store);

    {
        let mut s = state.session.write();
        s.runtime = RuntimeState::Unlocked;
        s.dek = Some(Zeroizing::new(*dek));
        s.dek_ver = 1;
        s.vault_id = vault_id.clone();
        s.vault_salt = vault_salt;
        s.index = VaultIndex::default();
        s.lock_settings = LockSettings::default();
        s.last_activity = Instant::now();
        s.last_lock_reason = None;
    }
    write_crash_marker(state.inner(), &vault_id);

    let recovery_code = secret_bytes::encode_recovery(&recovery_bytes);
    let groups = secret_bytes::recovery_groups(&recovery_code);
    Ok(CreateVaultDto {
        vault_id,
        recovery_code,
        recovery_groups: groups,
        kdf: master_env.kdf,
        created_at,
        unlocked: true,
    })
}

#[tauri::command]
pub fn vault_create_confirm_recovery(
    state: State<'_, Arc<VaultState>>,
    ack: bool,
) -> Result<(), VaultError> {
    if !ack {
        return Err(VaultError::validation("恢复密钥确认", "必须先抄写并确认"));
    }
    state.with_store(|store| store.set_meta("recovery_ack", "1"))
}

#[tauri::command]
pub async fn vault_unlock(
    state: State<'_, Arc<VaultState>>,
    credential: UnlockCredential,
) -> Result<UnlockDto, VaultError> {
    let _gate = state.unlock_gate.lock().await;
    if !state.has_vault() {
        return Err(VaultError::not_found());
    }
    if state.session.read().is_unlocked() {
        return Ok(UnlockDto {
            state: RuntimeState::Unlocked,
            used_slot: "master".to_string(),
        });
    }
    let slot = match credential.kind.as_str() {
        "password" => "master",
        "recovery" => "recovery",
        _ => return Err(VaultError::validation("解锁方式", "未知方式")),
    };

    if let Some(until) = cooldown_remaining(state.inner())? {
        return Err(VaultError::cooldown(until));
    }

    let stored = state
        .with_store(|s| s.get_envelope(slot))?
        .ok_or_else(VaultError::not_found)?;
    let env = Envelope::from_json(&stored.envelope_json)?;

    let kek = if slot == "master" {
        let params = env.argon2_params()?;
        let salt = env.salt()?;
        let password = credential.value.clone();
        tauri::async_runtime::spawn_blocking(move || {
            kdf::derive_master_kek(&password, &salt, &params)
        })
        .await
        .map_err(|_| VaultError::internal("join"))??
    } else {
        let bytes = secret_bytes::parse_recovery(&credential.value)?;
        kdf::derive_recovery_kek(&bytes)?
    };

    let dek = match envelope::unwrap_dek(&kek, &env.wrap, &env.vault_id, slot) {
        Ok(d) => d,
        Err(_) => {
            record_failure(state.inner())?;
            return Err(if slot == "master" {
                VaultError::bad_password()
            } else {
                VaultError::bad_recovery_key()
            });
        }
    };

    let salt_b64 = state
        .with_store(|s| s.get_meta("vault_salt"))?
        .ok_or_else(VaultError::corrupt)?;
    let salt = decode_salt(&salt_b64)?;

    let expected = state
        .with_store(|s| s.get_meta("digest_hmac"))?
        .ok_or_else(VaultError::corrupt)?;
    let actual = crate::secure_vault::crypto::secret_bytes::b64_encode(
        &state.with_store(|s| s.digest_of(&dek, &salt))?,
    );
    if expected != actual {
        return Err(VaultError::corrupt());
    }

    let (index, settings) = load_index(state.inner(), &dek, &salt, env.dek_ver)?;
    reset_failure(state.inner())?;

    {
        let mut s = state.session.write();
        s.runtime = if slot == "recovery" {
            RuntimeState::Recovery
        } else {
            RuntimeState::Unlocked
        };
        s.dek = Some(Zeroizing::new(*dek));
        s.dek_ver = env.dek_ver;
        s.vault_id = env.vault_id.clone();
        s.vault_salt = salt;
        s.index = index;
        s.lock_settings = settings;
        s.last_activity = Instant::now();
        s.background_since = None;
        s.last_lock_reason = None;
    }
    let vault_id = env.vault_id.clone();
    write_crash_marker(state.inner(), &vault_id);
    let _ = state.with_store(|s| s.audit("unlock", "ok", Some(slot), None));
    Ok(UnlockDto {
        state: if slot == "recovery" {
            RuntimeState::Recovery
        } else {
            RuntimeState::Unlocked
        },
        used_slot: slot.to_string(),
    })
}

