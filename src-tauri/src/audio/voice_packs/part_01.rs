use super::*;

pub fn asset_gate_read() -> RwLockReadGuard<'static, ()> {
    ASSET_GATE.read().unwrap_or_else(|e| e.into_inner())
}

pub fn asset_gate_write() -> RwLockWriteGuard<'static, ()> {
    ASSET_GATE.write().unwrap_or_else(|e| e.into_inner())
}

pub fn is_voice_table(table: &str) -> bool {
    VOICE_TABLES.contains(&table)
}

pub fn valid_event_kind(kind: &str) -> bool {
    EVENT_KINDS.contains(&kind)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAssetView {
    pub id: String,
    pub display_name: String,
    pub media_type: String,
    pub duration_ms: u64,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceBindingView {
    pub event_kind: String,
    pub asset_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoicePackView {
    pub id: String,
    pub name: String,
    pub storage_bytes: u64,
    pub assets: Vec<VoiceAssetView>,
    pub bindings: Vec<VoiceBindingView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAssetImportResult {
    pub ok: bool,
    pub code: String,
    pub asset: Option<VoiceAssetView>,
    pub duration_warning: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceClip {
    pub asset_id: String,
    pub media_type: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceDeleteResult {
    pub deleted: bool,
    pub cleanup_pending: bool,
    pub cleanup_warning: Option<String>,
    pub removed_assets: u64,
    pub freed_bytes: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct CleanupReport {
    pub removed_files: u64,
    pub freed_bytes: u64,
    pub pending: bool,
}

#[derive(Debug)]
pub(crate) struct DecodedAudio {
    pub(crate) media_type: &'static str,
    pub(crate) duration_ms: u64,
}

pub(crate) fn media_type_for_extension(extension: &str) -> Option<&'static str> {
    match extension.to_ascii_lowercase().as_str() {
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        _ => None,
    }
}

pub(crate) fn extension_for_media_type(media_type: &str) -> Option<&'static str> {
    match media_type {
        "audio/mpeg" => Some("mp3"),
        "audio/wav" => Some("wav"),
        _ => None,
    }
}

pub fn voice_asset_rel(sha256: &str, media_type: &str) -> AppResult<String> {
    if sha256.len() != 64
        || !sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(AppError::Validation("语音资源 SHA-256 格式非法".into()));
    }
    let extension = extension_for_media_type(media_type)
        .ok_or_else(|| AppError::Validation("语音资源格式不受支持".into()))?;
    Ok(format!("voice/{sha256}.{extension}"))
}

pub(crate) fn file_path(root: &Path, sha256: &str, media_type: &str) -> AppResult<PathBuf> {
    let rel = voice_asset_rel(sha256, media_type)?;
    Ok(root.join(rel.strip_prefix("voice/").expect("固定前缀")))
}

pub(crate) fn ensure_root(root: &Path) -> AppResult<()> {
    // 检查完整路径解析结果，避免 audio 父级是 junction/symlink 并把托管内容
    // 重定向到 app_data_dir 之外。调用方传入约定的 app_data/audio/voice-packs。
    if root.file_name().and_then(|name| name.to_str()) != Some("voice-packs")
        || root
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            != Some("audio")
    {
        return Err(AppError::Validation("语音资源目录层级非法".into()));
    }
    let app_data = root
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| AppError::Validation("语音资源目录层级非法".into()))?;
    let canonical_app_data = fs::canonicalize(app_data)?;
    let expected_audio = canonical_app_data.join("audio");
    let audio = app_data.join("audio");
    match fs::symlink_metadata(&audio) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink()
                || !metadata.is_dir()
                || fs::canonicalize(&audio)? != expected_audio
            {
                return Err(AppError::Validation("语音资源父目录不可用".into()));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => fs::create_dir(&audio)?,
        Err(error) => return Err(error.into()),
    }
    let expected = expected_audio.join("voice-packs");
    match fs::symlink_metadata(root) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(AppError::Validation("语音资源目录不可用".into()));
            }
            if fs::canonicalize(root)? != expected {
                return Err(AppError::Validation(
                    "语音资源目录解析后超出应用数据目录".into(),
                ));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => fs::create_dir(root)?,
        Err(error) => return Err(error.into()),
    }
    if fs::canonicalize(root)? != expected {
        return Err(AppError::Validation(
            "语音资源目录解析后超出应用数据目录".into(),
        ));
    }
    Ok(())
}

pub(crate) fn is_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(crate) fn validate_pack_name(name: &str) -> AppResult<String> {
    let normalized = name.trim();
    if normalized.is_empty() {
        return Err(AppError::Validation("语音包名称不能为空".into()));
    }
    if normalized.chars().count() > 80 || normalized.chars().any(char::is_control) {
        return Err(AppError::Validation(
            "语音包名称无效或超过 80 个字符".into(),
        ));
    }
    Ok(normalized.to_string())
}

pub(crate) fn safe_display_name(path: &Path) -> String {
    let name = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("语音片段");
    let normalized: String = name.chars().filter(|c| !c.is_control()).take(120).collect();
    if normalized.is_empty() {
        "语音片段".into()
    } else {
        normalized
    }
}

pub fn pack_exists(db: &Db, pack_id: &str) -> AppResult<bool> {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM voice_packs WHERE id = ?1)",
            [pack_id],
            |row| row.get::<_, bool>(0),
        )?)
    })
}

pub fn list_voice_packs(db: &Db, root: &Path) -> AppResult<Vec<VoicePackView>> {
    let _gate = asset_gate_write();
    ensure_root(root)?;
    let _ = cleanup_orphaned_files_report(db, root);
    db.with_read(|conn| {
        let mut pack_stmt = conn.prepare("SELECT id, name FROM voice_packs ORDER BY name COLLATE NOCASE, id")?;
        let packs = pack_stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut output = Vec::with_capacity(packs.len());
        for (id, name) in packs {
            let mut assets_stmt = conn.prepare(
                "SELECT a.id, p.display_name, a.media_type, a.duration_ms, a.size_bytes
                 FROM voice_pack_assets p JOIN voice_assets a ON a.id = p.asset_id
                 WHERE p.pack_id = ?1 ORDER BY p.display_name COLLATE NOCASE, a.id",
            )?;
            let assets = assets_stmt
                .query_map([&id], |row| {
                    Ok(VoiceAssetView {
                        id: row.get(0)?,
                        display_name: row.get(1)?,
                        media_type: row.get(2)?,
                        duration_ms: row.get::<_, i64>(3)?.max(0) as u64,
                        size_bytes: row.get::<_, i64>(4)?.max(0) as u64,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let storage_bytes = assets.iter().map(|asset| asset.size_bytes).sum();
            let mut bindings_stmt = conn.prepare(
                "SELECT event_kind, asset_id FROM voice_bindings WHERE pack_id = ?1 ORDER BY event_kind",
            )?;
            let bindings = bindings_stmt
                .query_map([&id], |row| {
                    Ok(VoiceBindingView {
                        event_kind: row.get(0)?,
                        asset_id: row.get(1)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            output.push(VoicePackView {
                id,
                name,
                storage_bytes,
                assets,
                bindings,
            });
        }
        Ok(output)
    })
}

pub fn create_voice_pack(db: &Db, name: &str) -> AppResult<String> {
    let _gate = asset_gate_write();
    let name = validate_pack_name(name)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO voice_packs (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
            params![id, name, now],
        )?;
        Ok(())
    })?;
    Ok(id)
}

pub fn rename_voice_pack(db: &Db, pack_id: &str, name: &str) -> AppResult<()> {
    let _gate = asset_gate_write();
    let name = validate_pack_name(name)?;
    let now = chrono::Utc::now().to_rfc3339();
    db.with_transaction(|conn| {
        let updated = conn.execute(
            "UPDATE voice_packs SET name = ?2, updated_at = ?3 WHERE id = ?1",
            params![pack_id, name, now],
        )?;
        if updated == 0 {
            return Err(AppError::NotFound("语音包不存在".into()));
        }
        Ok(())
    })
}

pub fn delete_voice_pack(db: &Db, root: &Path, pack_id: &str) -> AppResult<VoiceDeleteResult> {
    delete_voice_pack_with_cleanup(db, root, pack_id, cleanup_orphaned_files_report)
}

pub(crate) fn delete_voice_pack_with_cleanup(
    db: &Db,
    root: &Path,
    pack_id: &str,
    cleanup: fn(&Db, &Path) -> CleanupReport,
) -> AppResult<VoiceDeleteResult> {
    let _gate = asset_gate_write();
    ensure_root(root)?;
    let asset_ids = db.with_read(|conn| {
        let mut stmt = conn.prepare("SELECT asset_id FROM voice_pack_assets WHERE pack_id = ?1")?;
        let rows = stmt.query_map([pack_id], |row| row.get::<_, String>(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })?;
    let removed_assets = db.with_transaction(|conn| {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM voice_packs WHERE id = ?1)",
            [pack_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound("语音包不存在".into()));
        }
        conn.execute("DELETE FROM voice_packs WHERE id = ?1", [pack_id])?;
        let active_id = setting_string(conn, "tts_voice_pack_id");
        if active_id.as_deref() == Some(pack_id) {
            set_setting_tx(conn, "tts_voice_pack_id", &serde_json::json!(""))?;
            set_setting_tx(conn, "tts_voice_pack_enabled", &serde_json::json!(false))?;
            set_setting_tx(conn, "tts_voice_route", &serde_json::json!("auto"))?;
        }
        let mut removed: u64 = 0;
        for asset_id in &asset_ids {
            let n = conn.execute(
                "DELETE FROM voice_assets WHERE id = ?1
                 AND NOT EXISTS (SELECT 1 FROM voice_pack_assets WHERE asset_id = ?1)",
                [asset_id],
            )?;
            removed = removed.saturating_add(n as u64);
        }
        Ok::<u64, AppError>(removed)
    })?;
    let report = cleanup(db, root);
    Ok(VoiceDeleteResult {
        deleted: true,
        cleanup_pending: report.pending,
        cleanup_warning: if report.pending {
            Some("cleanup_pending".to_string())
        } else {
            None
        },
        removed_assets,
        freed_bytes: report.freed_bytes,
    })
}

pub fn remove_voice_asset(
    db: &Db,
    root: &Path,
    pack_id: &str,
    asset_id: &str,
) -> AppResult<VoiceDeleteResult> {
    remove_voice_asset_with_cleanup(db, root, pack_id, asset_id, cleanup_orphaned_files_report)
}

pub(crate) fn remove_voice_asset_with_cleanup(
    db: &Db,
    root: &Path,
    pack_id: &str,
    asset_id: &str,
    cleanup: fn(&Db, &Path) -> CleanupReport,
) -> AppResult<VoiceDeleteResult> {
    let _gate = asset_gate_write();
    ensure_root(root)?;
    let removed_assets = db.with_transaction(|conn| {
        let bound: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM voice_bindings WHERE pack_id = ?1 AND asset_id = ?2)",
            params![pack_id, asset_id],
            |row| row.get(0),
        )?;
        if bound {
            return Err(AppError::Conflict(
                "该音频仍绑定到通知事件，请先清除绑定".into(),
            ));
        }
        let removed = conn.execute(
            "DELETE FROM voice_pack_assets WHERE pack_id = ?1 AND asset_id = ?2",
            params![pack_id, asset_id],
        )?;
        if removed == 0 {
            return Err(AppError::NotFound("语音包中的音频不存在".into()));
        }
        let n = conn.execute(
            "DELETE FROM voice_assets WHERE id = ?1
             AND NOT EXISTS (SELECT 1 FROM voice_pack_assets WHERE asset_id = ?1)",
            [asset_id],
        )?;
        Ok::<u64, AppError>(n as u64)
    })?;
    let report = cleanup(db, root);
    Ok(VoiceDeleteResult {
        deleted: true,
        cleanup_pending: report.pending,
        cleanup_warning: if report.pending {
            Some("cleanup_pending".to_string())
        } else {
            None
        },
        removed_assets,
        freed_bytes: report.freed_bytes,
    })
}

pub fn set_voice_binding(
    db: &Db,
    pack_id: &str,
    event_kind: &str,
    asset_id: Option<&str>,
) -> AppResult<()> {
    let _gate = asset_gate_write();
    if !valid_event_kind(event_kind) {
        return Err(AppError::Validation("通知事件类型不受支持".into()));
    }
    db.with_transaction(|conn| {
        let pack_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM voice_packs WHERE id = ?1)",
            [pack_id],
            |row| row.get(0),
        )?;
        if !pack_exists {
            return Err(AppError::NotFound("语音包不存在".into()));
        }
        if let Some(asset_id) = asset_id {
            let associated: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM voice_pack_assets WHERE pack_id = ?1 AND asset_id = ?2)",
                params![pack_id, asset_id],
                |row| row.get(0),
            )?;
            if !associated {
                return Err(AppError::Validation("音频不属于该语音包".into()));
            }
            conn.execute(
                "INSERT INTO voice_bindings (pack_id, event_kind, asset_id) VALUES (?1, ?2, ?3)
                 ON CONFLICT(pack_id, event_kind) DO UPDATE SET asset_id = excluded.asset_id",
                params![pack_id, event_kind, asset_id],
            )?;
        } else {
            conn.execute(
                "DELETE FROM voice_bindings WHERE pack_id = ?1 AND event_kind = ?2",
                params![pack_id, event_kind],
            )?;
        }
        Ok(())
    })
}

pub fn resolve_voice_clip(db: &Db, root: &Path, event_kind: &str) -> AppResult<Option<VoiceClip>> {
    let _gate = asset_gate_read();
    if !valid_event_kind(event_kind) {
        return Err(AppError::Validation("通知事件类型不受支持".into()));
    }
    ensure_root(root)?;
    db.with_read(|conn| {
        let enabled = setting_bool(conn, "tts_voice_pack_enabled").unwrap_or(false);
        if !enabled {
            return Ok(None);
        }
        let Some(pack_id) = setting_string(conn, "tts_voice_pack_id").filter(|id| !id.is_empty())
        else {
            return Ok(None);
        };
        let mut events = vec![event_kind];
        if event_kind == "agent_done_multiple" {
            events.push("agent_done");
        }
        for kind in events {
            let result = conn.query_row(
                "SELECT a.id, a.sha256, a.media_type, a.duration_ms, a.size_bytes
                 FROM voice_bindings b
                 JOIN voice_pack_assets p ON p.pack_id = b.pack_id AND p.asset_id = b.asset_id
                 JOIN voice_assets a ON a.id = b.asset_id
                 WHERE b.pack_id = ?1 AND b.event_kind = ?2",
                params![pack_id, kind],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                },
            );
            let (asset_id, sha256, media_type, duration_ms, size_bytes) = match result {
                Ok(row) => row,
                Err(rusqlite::Error::QueryReturnedNoRows) => continue,
                Err(error) => return Err(error.into()),
            };
            let path = file_path(root, &sha256, &media_type)?;
            let Ok(metadata) = fs::symlink_metadata(path) else {
                continue;
            };
            if !metadata.is_file()
                || metadata.file_type().is_symlink()
                || metadata.len() != size_bytes.max(0) as u64
            {
                continue;
            }
            return Ok(Some(VoiceClip {
                asset_id,
                media_type,
                duration_ms: duration_ms.max(0) as u64,
            }));
        }
        Ok(None)
    })
}

pub fn voice_asset_path(db: &Db, root: &Path, asset_id: &str) -> AppResult<String> {
    let _gate = asset_gate_read();
    let (sha256, media_type) = db.with_read(|conn| {
        conn.query_row(
            "SELECT sha256, media_type FROM voice_assets WHERE id = ?1",
            [asset_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .map_err(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => AppError::NotFound("语音资源不存在".into()),
            other => AppError::Db(other),
        })
    })?;
    ensure_root(root)?;
    let root = fs::canonicalize(root)?;
    let path = file_path(&root, &sha256, &media_type)?;
    let metadata =
        fs::symlink_metadata(&path).map_err(|_| AppError::NotFound("语音资源文件缺失".into()))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(AppError::Validation("语音资源文件不可用".into()));
    }
    let canonical = fs::canonicalize(&path)?;
    if canonical.parent() != Some(root.as_path()) {
        return Err(AppError::Validation("语音资源路径越界".into()));
    }
    Ok(canonical.to_string_lossy().into_owned())
}

pub fn import_voice_asset(
    db: &Db,
    root: &Path,
    pack_id: &str,
    source: &Path,
) -> VoiceAssetImportResult {
    let _gate = asset_gate_write();
    match import_voice_asset_inner(db, root, pack_id, source) {
        Ok((asset, duration_warning)) => VoiceAssetImportResult {
            ok: true,
            code: "ok".into(),
            asset: Some(asset),
            duration_warning,
        },
        Err(code) => VoiceAssetImportResult {
            ok: false,
            code,
            asset: None,
            duration_warning: false,
        },
    }
}

pub(crate) fn import_voice_asset_inner(
    db: &Db,
    root: &Path,
    pack_id: &str,
    source: &Path,
) -> Result<(VoiceAssetView, bool), String> {
    ensure_root(root).map_err(|_| "storage_error".to_string())?;
    let source_meta = fs::symlink_metadata(source).map_err(|_| "source_unavailable".to_string())?;
    if source_meta.file_type().is_symlink() || !source_meta.is_file() {
        return Err("invalid_source".into());
    }
    if source_meta.len() == 0 || source_meta.len() > MAX_ASSET_BYTES {
        return Err("size_limit".into());
    }
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "unsupported_format".to_string())?;
    let expected_media_type =
        media_type_for_extension(extension).ok_or_else(|| "unsupported_format".to_string())?;
    let temp = root.join(format!(".import-{}.tmp", uuid::Uuid::new_v4()));
    let copied = copy_and_hash(source, &temp).map_err(|code| {
        let _ = fs::remove_file(&temp);
        code
    })?;
    if copied.0 == 0 || copied.0 > MAX_ASSET_BYTES {
        let _ = fs::remove_file(&temp);
        return Err("size_limit".into());
    }
    let decoded = match decode_audio(&temp, extension) {
        Ok(decoded) if decoded.media_type == expected_media_type => decoded,
        _ => {
            let _ = fs::remove_file(&temp);
            return Err("decode_failed".into());
        }
    };
    if decoded.duration_ms > MAX_ASSET_DURATION_MS {
        let _ = fs::remove_file(&temp);
        return Err("duration_limit".into());
    }
    let display_name = safe_display_name(source);
    let sha256 = copied.1;
    let target =
        file_path(root, &sha256, expected_media_type).map_err(|_| "storage_error".to_string())?;
    let duration_warning = decoded.duration_ms > LONG_ASSET_DURATION_MS;
    let mut installed_new_file = false;

    let result = db.with_transaction(|conn| {
        let pack_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM voice_packs WHERE id = ?1)",
            [pack_id],
            |row| row.get(0),
        )?;
        if !pack_exists {
            return Err(AppError::NotFound("语音包不存在".into()));
        }
        let existing_asset: Option<(String, String, i64, i64)> = conn
            .query_row(
                "SELECT id, media_type, duration_ms, size_bytes FROM voice_assets WHERE sha256 = ?1",
                [&sha256],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        let asset_id = existing_asset
            .as_ref()
            .map(|asset| asset.0.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        if let Some((_, media_type, duration_ms, size_bytes)) = existing_asset.as_ref() {
            if media_type != expected_media_type
                || *duration_ms != decoded.duration_ms as i64
                || *size_bytes != copied.0 as i64
            {
                return Err(AppError::Conflict("内容哈希与已保存的音频元数据不一致".into()));
            }
        }
        let already_in_pack: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM voice_pack_assets WHERE pack_id = ?1 AND asset_id = ?2)",
            params![pack_id, asset_id],
            |row| row.get(0),
        )?;
        if already_in_pack {
            let asset = asset_view_for_pack(conn, pack_id, &asset_id)?
                .ok_or_else(|| AppError::NotFound("语音资源不存在".into()))?;
            return Ok((asset, true));
        }
        let (asset_count, pack_bytes): (i64, i64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(a.size_bytes), 0)
             FROM voice_pack_assets p JOIN voice_assets a ON a.id = p.asset_id
             WHERE p.pack_id = ?1",
            [pack_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if asset_count >= MAX_PACK_ASSETS as i64 {
            return Err(AppError::Conflict("pack_asset_limit".into()));
        }
        if pack_bytes.max(0) as u64 + copied.0 > MAX_PACK_BYTES {
            return Err(AppError::Conflict("pack_storage_limit".into()));
        }

        if !target.exists() {
            fs::rename(&temp, &target).map_err(|_| AppError::Unavailable("asset_install_failed".into()))?;
            installed_new_file = true;
        } else {
            let metadata = fs::symlink_metadata(&target)
                .map_err(|_| AppError::Unavailable("asset_storage_unavailable".into()))?;
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err(AppError::Validation("asset_storage_unavailable".into()));
            }
            let (_, existing_sha) = hash_file(&target)
                .map_err(|_| AppError::Unavailable("asset_storage_unavailable".into()))?;
            if existing_sha != sha256 {
                return Err(AppError::Conflict("asset_storage_corrupt".into()));
            }
        }
        if existing_asset.is_none() {
            conn.execute(
                "INSERT INTO voice_assets (id, sha256, media_type, duration_ms, size_bytes, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![asset_id, sha256, expected_media_type, decoded.duration_ms as i64, copied.0 as i64, chrono::Utc::now().to_rfc3339()],
            )?;
        }
        conn.execute(
            "INSERT INTO voice_pack_assets (pack_id, asset_id, display_name, created_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![pack_id, asset_id, display_name, chrono::Utc::now().to_rfc3339()],
        )?;
        Ok((
            VoiceAssetView {
                id: asset_id,
                display_name,
                media_type: expected_media_type.into(),
                duration_ms: decoded.duration_ms,
                size_bytes: copied.0,
            },
            false,
        ))
    });

    let _ = fs::remove_file(&temp);
    match result {
        Ok((asset, already_in_pack)) => Ok((asset, duration_warning && !already_in_pack)),
        Err(error) => {
            if installed_new_file {
                let _ = fs::remove_file(&target);
            }
            let code = match error {
                AppError::NotFound(_) => "pack_not_found",
                AppError::Conflict(message) if message.contains("pack_asset_limit") => {
                    "pack_asset_limit"
                }
                AppError::Conflict(message) if message.contains("pack_storage_limit") => {
                    "pack_storage_limit"
                }
                AppError::Conflict(message) if message.contains("asset_storage_corrupt") => {
                    "asset_storage_corrupt"
                }
                AppError::Unavailable(message) if message.contains("asset_install_failed") => {
                    "asset_install_failed"
                }
                AppError::Unavailable(message) if message.contains("asset_storage_unavailable") => {
                    "asset_storage_unavailable"
                }
                AppError::Validation(message) if message.contains("asset_storage_unavailable") => {
                    "asset_storage_unavailable"
                }
                _ => "storage_error",
            };
            Err(code.to_string())
        }
    }
}

pub(crate) fn asset_view_for_pack(
    conn: &Connection,
    pack_id: &str,
    asset_id: &str,
) -> AppResult<Option<VoiceAssetView>> {
    Ok(conn
        .query_row(
            "SELECT a.id, p.display_name, a.media_type, a.duration_ms, a.size_bytes
             FROM voice_pack_assets p JOIN voice_assets a ON a.id = p.asset_id
             WHERE p.pack_id = ?1 AND p.asset_id = ?2",
            params![pack_id, asset_id],
            |row| {
                Ok(VoiceAssetView {
                    id: row.get(0)?,
                    display_name: row.get(1)?,
                    media_type: row.get(2)?,
                    duration_ms: row.get::<_, i64>(3)?.max(0) as u64,
                    size_bytes: row.get::<_, i64>(4)?.max(0) as u64,
                })
            },
        )
        .optional()?)
}

pub(crate) fn copy_and_hash(source: &Path, target: &Path) -> Result<(u64, String), String> {
    let mut input = File::open(source).map_err(|_| "source_unavailable".to_string())?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map_err(|_| "storage_error".to_string())?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut buffer = vec![0; COPY_BUFFER_BYTES];
    loop {
        let count = input
            .read(&mut buffer)
            .map_err(|_| "source_unavailable".to_string())?;
        if count == 0 {
            break;
        }
        total = total.saturating_add(count as u64);
        if total > MAX_ASSET_BYTES {
            return Err("size_limit".into());
        }
        hasher.update(&buffer[..count]);
        output
            .write_all(&buffer[..count])
            .map_err(|_| "storage_error".to_string())?;
    }
    output.sync_all().map_err(|_| "storage_error".to_string())?;
    let digest = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok((total, digest))
}

pub(crate) fn hash_file(path: &Path) -> AppResult<(u64, String)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut buffer = vec![0; COPY_BUFFER_BYTES];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
        total = total.saturating_add(count as u64);
    }
    let digest = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok((total, digest))
}

pub(crate) fn has_expected_magic(path: &Path, extension: &str) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut head = vec![0; 64 * 1024];
    let Ok(count) = file.read(&mut head) else {
        return false;
    };
    head.truncate(count);
    match extension.to_ascii_lowercase().as_str() {
        "wav" => head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WAVE",
        "mp3" => {
            head.starts_with(b"ID3")
                || head
                    .windows(2)
                    .any(|bytes| bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0)
        }
        _ => false,
    }
}
