//! 会话门禁、加解密与 DTO 组装小工具（自 secure_vault/commands.rs 258–477 行拆分）。

use super::*;

// ── 小工具 ───────────────────────────────────────────────────

pub(super) fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// 返回 `(DEK, 会话世代)`。
///
/// 世代必须和 DEK 一起带出：`require_unlocked` 只证明「调用这一刻」是解锁状态，
/// 解密/写剪贴板都可能在其后发生，返回明文前要用同一世代复核（见 `still_current`）。
pub(super) fn require_unlocked(state: &VaultState) -> Result<(Zeroizing<[u8; 32]>, u64), VaultError> {
    let s = state.session.read();
    if s.runtime == RuntimeState::Recovery && s.dek.is_some() {
        let dek = s.dek_copy().ok_or_else(VaultError::locked)?;
        return Ok((dek, s.generation));
    }
    if s.runtime != RuntimeState::Unlocked {
        return Err(VaultError::locked());
    }
    let dek = s.dek_copy().ok_or_else(VaultError::locked)?;
    Ok((dek, s.generation))
}

pub(super) fn require_writable(state: &VaultState) -> Result<(Zeroizing<[u8; 32]>, u64), VaultError> {
    let s = state.session.read();
    if s.runtime == RuntimeState::Recovery {
        return Err(VaultError::recovery_readonly());
    }
    if s.runtime != RuntimeState::Unlocked {
        return Err(VaultError::locked());
    }
    let dek = s.dek_copy().ok_or_else(VaultError::locked)?;
    Ok((dek, s.generation))
}

/// 会话世代是否仍是 `generation` 且仍处解锁态。
///
/// 用于「已经拿到明文/准备写剪贴板」的最后一道复核：锁定发生在这之后，
/// 结果必须丢弃，而不是照常返回给前端。
pub(super) fn still_current(state: &VaultState, generation: u64) -> bool {
    let s = state.session.read();
    s.generation == generation && (s.is_unlocked() || s.runtime == RuntimeState::Recovery)
}

pub(super) fn session_salt(state: &VaultState) -> Result<[u8; 16], VaultError> {
    let s = state.session.read();
    if s.runtime != RuntimeState::Unlocked && s.runtime != RuntimeState::Recovery {
        return Err(VaultError::locked());
    }
    Ok(s.vault_salt)
}

pub(super) fn validate_master_password(password: &str) -> Result<(), VaultError> {
    let normalized = kdf::normalize_password(password);
    let len = normalized.chars().count();
    if !(8..=128).contains(&len) {
        return Err(VaultError::validation("主密码", "长度须在 8–128 字符之间"));
    }
    let first = normalized.chars().next().unwrap_or(' ');
    if normalized.chars().all(|c| c == first) {
        return Err(VaultError::validation("主密码", "不能全部为同一字符"));
    }
    let lower = normalized.to_ascii_lowercase();
    if lower == "password" || lower == "12345678" || lower == "qwertyui" {
        return Err(VaultError::validation("主密码", "过于常见"));
    }
    Ok(())
}

pub(super) fn validate_draft(draft: &RecordDraft) -> Result<(), VaultError> {
    let types = [
        "password", "api_key", "license", "recovery", "memo", "device", "ssh",
    ];
    if !types.contains(&draft.record_type.as_str()) {
        return Err(VaultError::validation("记录类型", "未知类型"));
    }
    let title = draft.title.trim();
    if title.is_empty() || title.chars().count() > 200 {
        return Err(VaultError::validation("标题", "须为 1–200 字符"));
    }
    if draft.note.chars().count() > 4000 {
        return Err(VaultError::validation("备注", "不能超过 4000 字符"));
    }
    if draft.tag_ids.len() > 20 {
        return Err(VaultError::validation("标签", "单条记录最多 20 个"));
    }
    validate_fields(&draft.fields)
}

pub(super) fn validate_fields(fields: &[SecretField]) -> Result<(), VaultError> {
    if fields.len() > 40 {
        return Err(VaultError::validation("字段", "单条记录最多 40 个字段"));
    }
    for f in fields {
        if f.label.trim().is_empty() || f.label.chars().count() > 80 {
            return Err(VaultError::validation("字段名", "须为 1–80 字符"));
        }
        if !["password", "text", "multiline", "date", "number"].contains(&f.kind.as_str()) {
            return Err(VaultError::validation("字段类型", "未知类型"));
        }
        if f.encoding != "utf8" && f.encoding != "base64" {
            return Err(VaultError::validation("字段编码", "只支持 utf8/base64"));
        }
        let limit = if f.encoding == "base64" {
            256 * 1024
        } else {
            64 * 1024
        };
        if f.value.len() > limit {
            return Err(VaultError::validation("字段值", "超出长度上限"));
        }
    }
    Ok(())
}

pub(super) fn encrypt_meta(
    dek: &[u8; 32],
    salt: &[u8; 16],
    id: &str,
    dek_ver: u32,
    meta: &RecordMeta,
) -> Result<([u8; 12], Vec<u8>), VaultError> {
    let rk = kdf::derive_record_key(dek, salt, id, "meta", dek_ver)?;
    let aad = record_aad(id, "meta", dek_ver, DATA_VERSION);
    let plaintext = Zeroizing::new(serde_json::to_vec(meta)?);
    let sealed = aead::seal(&rk, &plaintext, &aad)?;
    Ok((sealed.nonce, sealed.ciphertext))
}

pub(super) fn encrypt_secret(
    dek: &[u8; 32],
    salt: &[u8; 16],
    id: &str,
    dek_ver: u32,
    secret: &RecordSecret,
) -> Result<([u8; 12], Vec<u8>), VaultError> {
    let rk = kdf::derive_record_key(dek, salt, id, "secret", dek_ver)?;
    let aad = record_aad(id, "secret", dek_ver, DATA_VERSION);
    let plaintext = Zeroizing::new(serde_json::to_vec(secret)?);
    let sealed = aead::seal(&rk, &plaintext, &aad)?;
    Ok((sealed.nonce, sealed.ciphertext))
}

pub(super) fn decrypt_meta(
    dek: &[u8; 32],
    salt: &[u8; 16],
    rec: &StoredRecord,
) -> Result<RecordMeta, VaultError> {
    let rk = kdf::derive_record_key(dek, salt, &rec.id, "meta", rec.dek_ver)?;
    let aad = record_aad(&rec.id, "meta", rec.dek_ver, rec.data_ver);
    let plain = aead::open(&rk, &rec.meta_nonce, &rec.meta_ct, &aad)?;
    serde_json::from_slice(&plain).map_err(|_| VaultError::corrupt())
}

pub(super) fn decrypt_secret(
    dek: &[u8; 32],
    salt: &[u8; 16],
    rec: &StoredRecord,
) -> Result<RecordSecret, VaultError> {
    let rk = kdf::derive_record_key(dek, salt, &rec.id, "secret", rec.dek_ver)?;
    let aad = record_aad(&rec.id, "secret", rec.dek_ver, rec.data_ver);
    let plain = aead::open(&rk, &rec.secret_nonce, &rec.secret_ct, &aad)?;
    serde_json::from_slice(&plain).map_err(|_| VaultError::corrupt())
}

pub(super) fn make_stored(
    id: String,
    rev: i64,
    dek_ver: u32,
    dek: &[u8; 32],
    salt: &[u8; 16],
    meta: &RecordMeta,
    secret: &RecordSecret,
    tombstone: i64,
) -> Result<StoredRecord, VaultError> {
    let (meta_nonce, meta_ct) = encrypt_meta(dek, salt, &id, dek_ver, meta)?;
    let (secret_nonce, secret_ct) = encrypt_secret(dek, salt, &id, dek_ver, secret)?;
    Ok(StoredRecord {
        id,
        rev,
        dek_ver,
        alg_ver: ALG_VERSION,
        data_ver: DATA_VERSION,
        meta_nonce,
        meta_ct,
        secret_nonce,
        secret_ct,
        tombstone,
    })
}

pub(super) fn build_item(meta: &RecordMeta, index: &VaultIndex, last_used: Option<&String>) -> RecordListItem {
    RecordListItem {
        id: meta.id.clone(),
        rev: meta.rev,
        record_type: meta.record_type.clone(),
        title: meta.title.clone(),
        username: meta.username.clone(),
        email: meta.email.clone(),
        url: meta.url.clone(),
        platform: meta.platform.clone(),
        category_id: meta.category_id.clone(),
        category_name: index
            .category_names
            .get(&meta.category_id)
            .cloned()
            .unwrap_or_default(),
        tag_ids: meta.tag_ids.clone(),
        tag_names: meta
            .tag_ids
            .iter()
            .filter_map(|t| index.tag_names.get(t).cloned())
            .collect(),
        favorite: meta.favorite,
        updated_at: meta.updated_at.clone(),
        last_used_at: last_used.cloned(),
        field_count: meta.field_count,
    }
}

