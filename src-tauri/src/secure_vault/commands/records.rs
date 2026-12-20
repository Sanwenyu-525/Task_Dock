//! 记录列表、详情与增删改（自 secure_vault/commands.rs 945–1323 行拆分）。

use super::*;

// ── 记录 ─────────────────────────────────────────────────────

#[tauri::command]
pub fn vault_record_list(
    state: State<'_, Arc<VaultState>>,
    record_type: Option<String>,
    category_id: Option<String>,
    tag_id: Option<String>,
    favorite_only: Option<bool>,
    query: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<Vec<RecordListItem>, VaultError> {
    let _ = require_unlocked(state.inner())?;
    let s = state.session.read();
    let q = query.unwrap_or_default().to_lowercase();
    let mut rows: Vec<RecordListItem> = s
        .index
        .rows
        .iter()
        .filter(|m| {
            if let Some(t) = &record_type {
                if t != "all" && &m.record_type != t {
                    return false;
                }
            }
            if let Some(c) = &category_id {
                if c != "all" && &m.category_id != c {
                    return false;
                }
            }
            if let Some(t) = &tag_id {
                if !m.tag_ids.contains(t) {
                    return false;
                }
            }
            if favorite_only.unwrap_or(false) && !m.favorite {
                return false;
            }
            if !q.is_empty() {
                let cat = s
                    .index
                    .category_names
                    .get(&m.category_id)
                    .cloned()
                    .unwrap_or_default();
                let tags: String = m
                    .tag_ids
                    .iter()
                    .filter_map(|t| s.index.tag_names.get(t))
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(" ");
                let hay = format!(
                    "{} {} {} {} {} {} {}",
                    m.title, m.username, m.email, m.url, m.platform, cat, m.note
                ) + &tags;
                if !hay.to_lowercase().contains(&q) {
                    return false;
                }
            }
            true
        })
        .map(|m| build_item(m, &s.index, s.index.usage.get(&m.id)))
        .collect();
    rows.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let off = offset.unwrap_or(0) as usize;
    let lim = limit.unwrap_or(50).clamp(1, 200) as usize;
    Ok(rows.into_iter().skip(off).take(lim).collect())
}

#[tauri::command]
pub fn vault_record_get(
    state: State<'_, Arc<VaultState>>,
    id: String,
    reveal: Option<Vec<String>>,
) -> Result<RecordDetailDto, VaultError> {
    let (dek, generation) = require_unlocked(state.inner())?;
    let salt = session_salt(state.inner())?;
    let rec = state
        .with_store(|s| s.get_record(&id))?
        .ok_or_else(VaultError::not_found)?;
    if rec.tombstone != 0 {
        return Err(VaultError::not_found());
    }
    let meta = decrypt_meta(&dek, &salt, &rec)?;
    let secret = decrypt_secret(&dek, &salt, &rec)?;
    // 解密发生在锁之外，期间可能已经锁定：返回明文前必须复核世代，
    // 否则「检查通过 → 解密 → 锁定 → 返回明文」会把明文送到已锁定的界面。
    if !still_current(state.inner(), generation) {
        return Err(VaultError::locked());
    }
    let reveal = reveal.unwrap_or_default();
    let index = state.session.read().index.clone_shallow();
    let last_used = index.usage.get(&id).cloned();
    let fields = secret
        .fields
        .into_iter()
        .map(|f| {
            let shown = reveal.contains(&f.id);
            RecordFieldView {
                id: f.id,
                label: f.label,
                kind: f.kind,
                revealed: shown,
                // 未揭示字段不进入 DTO：`Zeroizing<String>` 在这里 drop 时清零，
                // 不会把整条记录的明文留在堆上等 GC。
                value: if shown {
                    f.value.to_string()
                } else {
                    String::new()
                },
            }
        })
        .collect();
    let item = build_item(&meta, &index, last_used.as_ref());
    let _ = mark_used_inner(state.inner(), &id);
    Ok(RecordDetailDto {
        id: item.id,
        rev: rec.rev,
        record_type: item.record_type,
        title: item.title,
        username: item.username,
        email: item.email,
        url: item.url,
        platform: item.platform,
        category_id: item.category_id,
        category_name: item.category_name,
        tag_ids: item.tag_ids,
        tag_names: item.tag_names,
        favorite: item.favorite,
        note: meta.note,
        created_at: meta.created_at,
        updated_at: meta.updated_at,
        last_used_at: last_used,
        fields,
    })
}

#[tauri::command]
pub async fn vault_record_create(
    state: State<'_, Arc<VaultState>>,
    draft: RecordDraft,
) -> Result<IdRevDto, VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    validate_draft(&draft)?;
    let id = uuid::Uuid::new_v4().to_string();
    let rev = state.with_store(|s| s.next_rev())?;
    let now = now_iso();
    let meta = RecordMeta {
        id: id.clone(),
        rev,
        field_count: draft.fields.len(),
        record_type: draft.record_type,
        title: draft.title.trim().to_string(),
        username: draft.username,
        email: draft.email,
        url: draft.url,
        platform: draft.platform,
        category_id: draft.category_id,
        tag_ids: draft.tag_ids,
        favorite: draft.favorite,
        note: draft.note,
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    let secret = RecordSecret {
        version: 1,
        fields: draft.fields,
    };
    let stored = make_stored(id.clone(), rev, 1, &dek, &salt, &meta, &secret, 0)?;
    state.with_store(|s| s.write_record(&stored, rev + 1, &dek, &salt))?;
    {
        let mut s = state.session.write();
        if s.is_unlocked() {
            s.index.insert(meta);
        }
    }
    state.with_store(|s| s.audit("record_create", "ok", None, Some(1)))?;
    Ok(IdRevDto { id, rev })
}

#[tauri::command]
pub async fn vault_record_update(
    state: State<'_, Arc<VaultState>>,
    id: String,
    expected_rev: i64,
    patch: RecordPatch,
) -> Result<IdRevDto, VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let rec = state
        .with_store(|s| s.get_record(&id))?
        .ok_or_else(VaultError::not_found)?;
    if rec.rev != expected_rev {
        return Err(VaultError::conflict(expected_rev, rec.rev));
    }
    let mut meta = decrypt_meta(&dek, &salt, &rec)?;
    let secret = decrypt_secret(&dek, &salt, &rec)?;
    if let Some(v) = patch.title {
        meta.title = v.trim().to_string();
    }
    if let Some(v) = patch.username {
        meta.username = v;
    }
    if let Some(v) = patch.email {
        meta.email = v;
    }
    if let Some(v) = patch.url {
        meta.url = v;
    }
    if let Some(v) = patch.platform {
        meta.platform = v;
    }
    if let Some(v) = patch.category_id {
        meta.category_id = v;
    }
    if let Some(v) = patch.tag_ids {
        meta.tag_ids = v;
    }
    if let Some(v) = patch.favorite {
        meta.favorite = v;
    }
    if let Some(v) = patch.note {
        meta.note = v;
    }
    let fields = patch.fields.unwrap_or(secret.fields);
    validate_fields(&fields)?;
    if meta.title.is_empty() || meta.title.chars().count() > 200 {
        return Err(VaultError::validation("标题", "须为 1–200 字符"));
    }
    if meta.note.chars().count() > 4000 {
        return Err(VaultError::validation("备注", "不能超过 4000 字符"));
    }
    let rev = state.with_store(|s| s.next_rev())?;
    meta.rev = rev;
    meta.field_count = fields.len();
    meta.updated_at = now_iso();
    let secret = RecordSecret { version: 1, fields };
    let stored = make_stored(
        id.clone(),
        rev,
        1,
        &dek,
        &salt,
        &meta,
        &secret,
        rec.tombstone,
    )?;
    state.with_store(|s| s.write_record(&stored, rev + 1, &dek, &salt))?;
    {
        let mut s = state.session.write();
        if s.is_unlocked() && rec.tombstone == 0 {
            s.index.insert(meta);
        }
    }
    Ok(IdRevDto { id, rev })
}

#[tauri::command]
pub async fn vault_record_delete(
    state: State<'_, Arc<VaultState>>,
    id: String,
) -> Result<(), VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let rec = state
        .with_store(|s| s.get_record(&id))?
        .ok_or_else(VaultError::not_found)?;
    let rev = state.with_store(|s| s.next_rev())?;
    let mut stored = rec.clone();
    stored.rev = rev;
    stored.tombstone = 1;
    state.with_store(|s| s.write_record(&stored, rev + 1, &dek, &salt))?;
    {
        let mut s = state.session.write();
        s.index.remove(&id);
    }
    state.with_store(|s| s.audit("record_delete", "ok", None, Some(1)))?;
    Ok(())
}

#[tauri::command]
pub async fn vault_record_restore(
    state: State<'_, Arc<VaultState>>,
    id: String,
) -> Result<(), VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let rec = state
        .with_store(|s| s.get_record(&id))?
        .ok_or_else(VaultError::not_found)?;
    if rec.tombstone == 0 {
        return Ok(());
    }
    let meta = decrypt_meta(&dek, &salt, &rec)?;
    let rev = state.with_store(|s| s.next_rev())?;
    let mut stored = rec.clone();
    stored.rev = rev;
    stored.tombstone = 0;
    state.with_store(|s| s.write_record(&stored, rev + 1, &dek, &salt))?;
    {
        let mut s = state.session.write();
        if s.is_unlocked() {
            let mut meta = meta;
            meta.rev = rev;
            s.index.insert(meta);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn vault_record_toggle_favorite(
    state: State<'_, Arc<VaultState>>,
    id: String,
) -> Result<bool, VaultError> {
    let _gate = state.write_gate.lock().await;
    let (dek, _) = require_writable(state.inner())?;
    let salt = session_salt(state.inner())?;
    let rec = state
        .with_store(|s| s.get_record(&id))?
        .ok_or_else(VaultError::not_found)?;
    let mut meta = decrypt_meta(&dek, &salt, &rec)?;
    meta.favorite = !meta.favorite;
    let rev = state.with_store(|s| s.next_rev())?;
    meta.rev = rev;
    meta.updated_at = now_iso();
    let secret = decrypt_secret(&dek, &salt, &rec)?;
    let stored = make_stored(
        id.clone(),
        rev,
        rec.dek_ver,
        &dek,
        &salt,
        &meta,
        &secret,
        rec.tombstone,
    )?;
    state.with_store(|s| s.write_record(&stored, rev + 1, &dek, &salt))?;
    {
        let mut s = state.session.write();
        if s.is_unlocked() {
            s.index.insert(meta.clone());
        }
    }
    Ok(meta.favorite)
}

#[tauri::command]
pub fn vault_record_mark_used(
    state: State<'_, Arc<VaultState>>,
    id: String,
) -> Result<(), VaultError> {
    mark_used_inner(state.inner(), &id)
}

#[tauri::command]
pub fn vault_search_records(
    state: State<'_, Arc<VaultState>>,
    query: String,
) -> Result<Vec<RecordListItem>, VaultError> {
    vault_record_list(
        state,
        None,
        None,
        None,
        None,
        Some(query),
        Some(200),
        Some(0),
    )
}

