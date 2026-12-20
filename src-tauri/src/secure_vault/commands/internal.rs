//! 内部实现（记录视图、设置与索引加载）（自 secure_vault/commands.rs 1845–2152 行拆分）。

use super::*;

// ── 内部实现 ─────────────────────────────────────────────────

pub(crate) fn clipboard_runtime(app: &AppHandle) -> Option<Arc<ClipboardRuntime>> {
    app.try_state::<Arc<ClipboardRuntime>>()
        .map(|s| s.inner().clone())
}

pub(super) fn cooldown_remaining(state: &VaultState) -> Result<Option<i64>, VaultError> {
    let until = state
        .with_store(|s| s.get_meta("lockout_until"))?
        .unwrap_or_default();
    if until.is_empty() {
        return Ok(None);
    }
    let parsed = chrono::DateTime::parse_from_rfc3339(&until)
        .map_err(|_| VaultError::internal("lockout:parse"))?;
    let remain = parsed.timestamp() - chrono::Utc::now().timestamp();
    Ok(if remain > 0 { Some(remain) } else { None })
}

pub(super) fn record_failure(state: &VaultState) -> Result<(), VaultError> {
    let count = state
        .with_store(|s| s.get_meta("fail_count"))?
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(0)
        + 1;
    let cooldown = match count {
        0..=2 => 0,
        3 => 5,
        4 => 30,
        5 => 120,
        _ => 300,
    };
    let until = if cooldown > 0 {
        (chrono::Utc::now() + chrono::Duration::seconds(cooldown)).to_rfc3339()
    } else {
        String::new()
    };
    state.with_store(|s| {
        s.set_meta("fail_count", &count.to_string())?;
        s.set_meta("lockout_until", &until)?;
        s.audit("unlock", "failed", Some("wrong_credential"), None)
    })
}

pub(super) fn reset_failure(state: &VaultState) -> Result<(), VaultError> {
    state.with_store(|s| {
        s.set_meta("fail_count", "0")?;
        s.set_meta("lockout_until", "")
    })
}

pub(crate) fn save_settings_public(
    store: &VaultStore,
    dek: &[u8; 32],
    salt: &[u8; 16],
    dek_ver: u32,
    settings: &LockSettings,
) -> Result<(), VaultError> {
    save_lock_settings(store, dek, salt, dek_ver, settings)
}

pub(super) fn save_lock_settings(
    store: &VaultStore,
    dek: &[u8; 32],
    salt: &[u8; 16],
    dek_ver: u32,
    settings: &LockSettings,
) -> Result<(), VaultError> {
    let values = [
        ("auto_lock_idle_secs", serde_json::json!(settings.idle_secs)),
        (
            "auto_lock_background_secs",
            serde_json::json!(settings.background_secs),
        ),
        (
            "clipboard_clear_secs",
            serde_json::json!(settings.clipboard_clear_secs),
        ),
        ("reveal_secs", serde_json::json!(settings.reveal_secs)),
    ];
    for (key, value) in values {
        let rk = kdf::derive_record_key(dek, salt, key, "setting", dek_ver)?;
        let aad = format!("tdset|{key}|v{dek_ver}");
        let sealed = aead::seal(&rk, value.to_string().as_bytes(), &aad)?;
        store.put_setting(key, &sealed.nonce, &sealed.ciphertext, dek_ver)?;
    }
    Ok(())
}

fn load_settings(
    store: &VaultStore,
    dek: &[u8; 32],
    salt: &[u8; 16],
    _dek_ver: u32,
) -> Result<LockSettings, VaultError> {
    let mut out = LockSettings::default();
    for row in store.load_settings()? {
        let rk = kdf::derive_record_key(dek, salt, &row.key, "setting", row.dek_ver)?;
        let aad = format!("tdset|{}|v{}", row.key, row.dek_ver);
        let plain = match aead::open(&rk, &row.nonce, &row.ciphertext, &aad) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let value: serde_json::Value = match serde_json::from_slice(&plain) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let num = value.as_u64().unwrap_or(0);
        match row.key.as_str() {
            "auto_lock_idle_secs" => out.idle_secs = num,
            "auto_lock_background_secs" => out.background_secs = num,
            "clipboard_clear_secs" => out.clipboard_clear_secs = num,
            "reveal_secs" => out.reveal_secs = num,
            _ => {}
        }
    }
    if out.clipboard_clear_secs == 0 {
        out.clipboard_clear_secs = 30;
    }
    if out.reveal_secs == 0 {
        out.reveal_secs = 30;
    }
    Ok(out)
}

pub(super) fn load_index(
    state: &VaultState,
    dek: &[u8; 32],
    salt: &[u8; 16],
    dek_ver: u32,
) -> Result<(VaultIndex, LockSettings), VaultError> {
    let (records, usage_rows, categories, tags) = state.with_store(|s| {
        Ok::<_, VaultError>((
            s.read_all_records()?,
            s.load_usage()?,
            s.load_categories()?,
            s.load_tags()?,
        ))
    })?;
    let mut index = VaultIndex::default();
    let mut rows = Vec::new();
    for rec in &records {
        if rec.tombstone != 0 {
            continue;
        }
        rows.push(decrypt_meta(dek, salt, rec)?);
    }
    let mut usage = HashMap::new();
    for row in &usage_rows {
        let rk = kdf::derive_record_key(dek, salt, &row.record_id, "usage", row.dek_ver)?;
        let aad = format!("tduse|{}|v{}", row.record_id, row.dek_ver);
        if let Ok(plain) = aead::open(&rk, &row.nonce, &row.ciphertext, &aad) {
            if let Ok(u) = serde_json::from_slice::<UsageData>(&plain) {
                usage.insert(row.record_id.clone(), u.last_used_at);
            }
        }
    }
    for row in &categories {
        let rk = kdf::derive_record_key(dek, salt, &row.id, "category", row.dek_ver)?;
        let aad = format!("tdcat|{}|v{}", row.id, row.dek_ver);
        if let Ok(plain) = aead::open(&rk, &row.nonce, &row.ciphertext, &aad) {
            if let Ok(name) = std::str::from_utf8(&plain) {
                index
                    .category_names
                    .insert(row.id.clone(), name.to_string());
            }
        }
    }
    for row in &tags {
        let rk = kdf::derive_record_key(dek, salt, &row.id, "tag", row.dek_ver)?;
        let aad = format!("tdtag|{}|v{}", row.id, row.dek_ver);
        if let Ok(plain) = aead::open(&rk, &row.nonce, &row.ciphertext, &aad) {
            if let Ok(name) = std::str::from_utf8(&plain) {
                index.tag_names.insert(row.id.clone(), name.to_string());
            }
        }
    }
    index.rebuild(rows);
    index.usage = usage;
    let settings = state.with_store(|s| load_settings(s, dek, salt, dek_ver))?;
    Ok((index, settings))
}

pub(super) fn mark_used_inner(state: &VaultState, id: &str) -> Result<(), VaultError> {
    let (dek, salt, dek_ver) = {
        let s = state.session.read();
        if !s.is_unlocked() {
            return Err(VaultError::locked());
        }
        (
            s.dek_copy().ok_or_else(VaultError::locked)?,
            s.vault_salt,
            s.dek_ver,
        )
    };
    let rec = state
        .with_store(|s| s.get_record(id))?
        .ok_or_else(VaultError::not_found)?;
    let now = now_iso();
    let rk = kdf::derive_record_key(&dek, &salt, id, "usage", dek_ver)?;
    let aad = format!("tduse|{id}|v{dek_ver}");
    let usage = UsageData {
        last_used_at: now.clone(),
        use_count: 1,
    };
    let sealed = aead::seal(&rk, serde_json::to_string(&usage)?.as_bytes(), &aad)?;
    state.with_store(|s| {
        s.put_usage(&StoredUsage {
            record_id: id.to_string(),
            nonce: sealed.nonce,
            ciphertext: sealed.ciphertext,
            alg_ver: ALG_VERSION,
            dek_ver,
        })
    })?;
    let _ = rec;
    if let Some(mut s) = state.session.try_write() {
        s.index.usage.insert(id.to_string(), now);
    }
    Ok(())
}

pub(super) fn clear_clipboard_if_unchanged(
    state: &VaultState,
    token: &str,
) -> Result<ClearResultDto, VaultError> {
    let pending = {
        let s = state.session.read();
        match s.pending_copy.as_ref() {
            Some(p) if p.token == token => p.clone(),
            _ => {
                return Ok(ClearResultDto {
                    cleared: false,
                    reason: "superseded".to_string(),
                })
            }
        }
    };
    let rt =
        clipboard_runtime(&state.app).ok_or_else(|| VaultError::io("clipboard:unavailable"))?;
    // 与锁定清理共用同一原语：一次打开内「读指纹 → 比对 → 清空」，
    // 不再先 read_clipboard 再 write_guarded（那是两次独立打开，中间存在窗口）。
    use crate::clipboard::platform::{try_scrub_text_if_digest, ScrubOutcome};
    let outcome = try_scrub_text_if_digest(&pending.digest, &rt.self_write);
    let result = match outcome {
        ScrubOutcome::Cleared => {
            let _ = state.with_store(|s| s.audit("clipboard_clear", "ok", None, None));
            ClearResultDto {
                cleared: true,
                reason: "cleared".to_string(),
            }
        }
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
    };
    // 只有「忙」保留票据等下一次机会；其余都是终态，票据必须清掉，
    // 否则前端会一直显示「已复制」而实际早已失效。
    if outcome != ScrubOutcome::Busy {
        let mut s = state.session.write();
        if s.pending_copy.as_ref().is_some_and(|p| p.token == token) {
            s.pending_copy = None;
        }
    }
    Ok(result)
}

pub(super) fn write_crash_marker(state: &VaultState, vault_id: &str) {
    let path = state.data_dir.join(crate::secure_vault::SESSION_MARKER);
    let body = serde_json::json!({
        "vaultId": vault_id,
        "pid": std::process::id(),
        "at": now_iso(),
    });
    let _ = std::fs::write(path, body.to_string());
}

pub(super) fn remove_crash_marker(state: &VaultState) {
    let _ = std::fs::remove_file(state.data_dir.join(crate::secure_vault::SESSION_MARKER));
}

impl VaultIndex {
    /// 浅拷贝（只用于组装 DTO，不复制 DEK）。
    pub(super) fn clone_shallow(&self) -> VaultIndex {
        VaultIndex {
            rows: self.rows.clone(),
            by_id: self.by_id.clone(),
            usage: self.usage.clone(),
            tag_names: self.tag_names.clone(),
            category_names: self.category_names.clone(),
        }
    }
}

