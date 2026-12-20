//! 分类与标签（自 secure_vault/commands.rs 1324–1594 行拆分）。

use super::*;

// ── 分类与标签 ───────────────────────────────────────────────

#[tauri::command]
pub fn vault_category_list(
    state: State<'_, Arc<VaultState>>,
) -> Result<Vec<CategoryDto>, VaultError> {
    let _ = require_unlocked(state.inner())?;
    let s = state.session.read();
    let rows = state.with_store(|st| st.load_categories())?;
    let mut out = Vec::new();
    for row in rows {
        if let Some(name) = s.index.category_names.get(&row.id) {
            out.push(CategoryDto {
                id: row.id,
                name: name.clone(),
                sort_order: row.sort_order,
            });
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn vault_category_create(
    state: State<'_, Arc<VaultState>>,
    name: String,
) -> Result<CategoryDto, VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() || trimmed.chars().count() > 40 {
        return Err(VaultError::validation("分类名称", "须为 1–40 字符"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let sort_order = state.with_store(|s| s.load_categories())?.len() as i64;
    let rk = kdf::derive_record_key(&dek, &salt, &id, "category", 1)?;
    let aad = format!("tdcat|{id}|v1");
    let sealed = aead::seal(&rk, trimmed.as_bytes(), &aad)?;
    let row = StoredName {
        id: id.clone(),
        sort_order,
        nonce: sealed.nonce,
        ciphertext: sealed.ciphertext,
        dek_ver: 1,
    };
    state.with_store(|s| s.put_category(&row))?;
    {
        let mut s = state.session.write();
        s.index.category_names.insert(id.clone(), trimmed.clone());
    }
    Ok(CategoryDto {
        id,
        name: trimmed,
        sort_order,
    })
}

#[tauri::command]
pub async fn vault_category_rename(
    state: State<'_, Arc<VaultState>>,
    id: String,
    name: String,
) -> Result<(), VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() || trimmed.chars().count() > 40 {
        return Err(VaultError::validation("分类名称", "须为 1–40 字符"));
    }
    let rows = state.with_store(|s| s.load_categories())?;
    let mut row = rows
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(VaultError::not_found)?;
    let rk = kdf::derive_record_key(&dek, &salt, &id, "category", row.dek_ver)?;
    let aad = format!("tdcat|{id}|v{}", row.dek_ver);
    let sealed = aead::seal(&rk, trimmed.as_bytes(), &aad)?;
    row.nonce = sealed.nonce;
    row.ciphertext = sealed.ciphertext;
    state.with_store(|s| s.put_category(&row))?;
    state
        .session
        .write()
        .index
        .category_names
        .insert(id, trimmed);
    Ok(())
}

#[tauri::command]
pub async fn vault_category_delete(
    state: State<'_, Arc<VaultState>>,
    id: String,
    confirm_affected: Option<bool>,
) -> Result<DeleteCategoryDto, VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let affected: Vec<String> = {
        let s = state.session.read();
        s.index
            .rows
            .iter()
            .filter(|m| m.category_id == id)
            .map(|m| m.id.clone())
            .collect()
    };
    if !affected.is_empty() && !confirm_affected.unwrap_or(false) {
        return Err(VaultError::validation(
            "删除分类",
            "仍有记录引用该分类，需要二次确认",
        ));
    }
    for rid in &affected {
        let rec = state
            .with_store(|s| s.get_record(rid))?
            .ok_or_else(VaultError::not_found)?;
        let mut meta = decrypt_meta(&dek, &salt, &rec)?;
        meta.category_id.clear();
        let rev = state.with_store(|s| s.next_rev())?;
        meta.rev = rev;
        let stored = make_stored(
            rid.clone(),
            rev,
            rec.dek_ver,
            &dek,
            &salt,
            &meta,
            &decrypt_secret(&dek, &salt, &rec)?,
            rec.tombstone,
        )?;
        state.with_store(|s| s.write_record(&stored, rev + 1, &dek, &salt))?;
        state.session.write().index.insert(meta);
    }
    state.with_store(|s| s.delete_category(&id))?;
    state.session.write().index.category_names.remove(&id);
    Ok(DeleteCategoryDto {
        affected_records: affected.len(),
    })
}

#[tauri::command]
pub fn vault_tag_list(state: State<'_, Arc<VaultState>>) -> Result<Vec<CategoryDto>, VaultError> {
    let _ = require_unlocked(state.inner())?;
    let s = state.session.read();
    let rows = state.with_store(|st| st.load_tags())?;
    let mut out = Vec::new();
    for row in rows {
        if let Some(name) = s.index.tag_names.get(&row.id) {
            out.push(CategoryDto {
                id: row.id,
                name: name.clone(),
                sort_order: 0,
            });
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn vault_tag_create(
    state: State<'_, Arc<VaultState>>,
    name: String,
) -> Result<CategoryDto, VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() || trimmed.chars().count() > 24 {
        return Err(VaultError::validation("标签名称", "须为 1–24 字符"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let rk = kdf::derive_record_key(&dek, &salt, &id, "tag", 1)?;
    let aad = format!("tdtag|{id}|v1");
    let sealed = aead::seal(&rk, trimmed.as_bytes(), &aad)?;
    let row = StoredName {
        id: id.clone(),
        sort_order: 0,
        nonce: sealed.nonce,
        ciphertext: sealed.ciphertext,
        dek_ver: 1,
    };
    state.with_store(|s| s.put_tag(&row))?;
    state
        .session
        .write()
        .index
        .tag_names
        .insert(id.clone(), trimmed.clone());
    Ok(CategoryDto {
        id,
        name: trimmed,
        sort_order: 0,
    })
}

#[tauri::command]
pub async fn vault_tag_rename(
    state: State<'_, Arc<VaultState>>,
    id: String,
    name: String,
) -> Result<(), VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() || trimmed.chars().count() > 24 {
        return Err(VaultError::validation("标签名称", "须为 1–24 字符"));
    }
    let rows = state.with_store(|s| s.load_tags())?;
    let mut row = rows
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(VaultError::not_found)?;
    let rk = kdf::derive_record_key(&dek, &salt, &id, "tag", row.dek_ver)?;
    let aad = format!("tdtag|{id}|v{}", row.dek_ver);
    let sealed = aead::seal(&rk, trimmed.as_bytes(), &aad)?;
    row.nonce = sealed.nonce;
    row.ciphertext = sealed.ciphertext;
    state.with_store(|s| s.put_tag(&row))?;
    state.session.write().index.tag_names.insert(id, trimmed);
    Ok(())
}

#[tauri::command]
pub async fn vault_tag_delete(
    state: State<'_, Arc<VaultState>>,
    id: String,
) -> Result<DeleteCategoryDto, VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let affected: Vec<String> = {
        let s = state.session.read();
        s.index
            .rows
            .iter()
            .filter(|m| m.tag_ids.contains(&id))
            .map(|m| m.id.clone())
            .collect()
    };
    for rid in &affected {
        let rec = state
            .with_store(|s| s.get_record(rid))?
            .ok_or_else(VaultError::not_found)?;
        let mut meta = decrypt_meta(&dek, &salt, &rec)?;
        meta.tag_ids.retain(|t| t != &id);
        let rev = state.with_store(|s| s.next_rev())?;
        meta.rev = rev;
        let stored = make_stored(
            rid.clone(),
            rev,
            rec.dek_ver,
            &dek,
            &salt,
            &meta,
            &decrypt_secret(&dek, &salt, &rec)?,
            rec.tombstone,
        )?;
        state.with_store(|s| s.write_record(&stored, rev + 1, &dek, &salt))?;
        state.session.write().index.insert(meta);
    }
    state.with_store(|s| s.delete_tag(&id))?;
    state.session.write().index.tag_names.remove(&id);
    Ok(DeleteCategoryDto {
        affected_records: affected.len(),
    })
}

