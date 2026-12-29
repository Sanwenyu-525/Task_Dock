//! 在一致的数据库读快照中输出备份与受管资产。

use super::*;

pub(super) fn write_bundle_snapshot(
    db: &Db, sources: BackupSources<'_>, target: &Path, kind: BackupKind,
    clipboard_passphrase: Option<&str>, with_recovery: bool, rollback_session: Option<&Path>,
) -> AppResult<(BackupWriteResult, Option<String>)> {
    let clipboard_dir = sources
        .clipboard_dir
        .map(|root| prepare_backup_source_root(sources.data_dir, root, "clipboard"))
        .transpose()?;
    let shelf_dir = sources
        .shelf_dir
        .map(|root| prepare_backup_source_root(sources.data_dir, root, "shelf"))
        .transpose()?;
    let archive_dir = if kind.is_full() {
        sources
            .archive_dir
            .map(|root| prepare_backup_source_root(sources.data_dir, root, "archive"))
            .transpose()?
    } else {
        None
    };
    let voice_pack_dir = sources
        .data_dir
        .map(|data_dir| data_dir.join("audio").join("voice-packs"));
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)?;
    let tmp = parent.join(format!(
        ".{}.tmp-{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("backup"),
        &uuid::Uuid::new_v4().to_string()[..8]
    ));
    let mut writer = BundleWriter::create(&tmp)?;
    // 用户配置在 header 内以可选 `config` 字段携带：旧版本读取器会忽略
    // header 未知字段，不会像未知 record 那样整体拒绝备份（双向兼容）。
    let collected = match sources.data_dir {
        Some(dir) => crate::user_preferences::collect_export_config(dir),
        None => crate::user_preferences::CollectedConfig::default(),
    };
    let config_included = collected.config.is_some();
    let config_value = match collected.config.as_ref() {
        Some(config) => Some(serde_json::to_value(config)?),
        None => None,
    };
    let mut warnings = collected.warnings;
    // 信封在进入读事务前创建：Argon2id 派生不必占着数据库读锁。
    let sealed_clipboard = match clipboard_passphrase {
        Some(pass) => Some(backup_crypto::create(Some(pass), with_recovery)?),
        None => None,
    };
    let result = db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let totals = table_counts(&tx)?;
            if let Some(session) = rollback_session {
                device_tables::save_rollback_tables(&tx, session)?;
            }
            let event_limit = if kind.is_full() { -1 } else { QUICK_EVENT_LIMIT };
            let notif_limit = if kind.is_full() {
                -1
            } else {
                QUICK_NOTIFICATION_LIMIT
            };
            let nav_limit = if kind.is_full() {
                -1
            } else {
                QUICK_NAV_LOG_LIMIT
            };
            let mut partial_reasons: Vec<String> = Vec::new();
            let mut truncated_tables: Vec<&'static str> = Vec::new();
            let partial = kind == BackupKind::Quick;
            if partial {
                partial_reasons.push(
                    "快速备份：事件/通知/导航流水与剪贴板历史按上限截断（running/waiting 事件全量保留），且不包含事件归档；文件暂存架条目与托管副本全量包含".into(),
                );
                for (table, limit) in [
                    ("agent_events", QUICK_EVENT_LIMIT),
                    ("notification_history", QUICK_NOTIFICATION_LIMIT),
                    ("navigation_log", QUICK_NAV_LOG_LIMIT),
                    ("clipboard_items", QUICK_CLIPBOARD_ITEM_LIMIT),
                    ("clipboard_paste_jobs", QUICK_CLIPBOARD_PASTE_LIMIT),
                    ("clipboard_paste_items", QUICK_CLIPBOARD_PASTE_LIMIT),
                ] {
                    let total = *totals.get(table).unwrap_or(&0);
                    if total > limit {
                        truncated_tables.push(table);
                        partial_reasons.push(format!(
                            "{} 共 {} 条，仅导出最近 {} 条",
                            table, total, limit
                        ));
                    }
                }
            }
            let capabilities = capability_assets::prepare_capability_assets_for_snapshot(
                &tx, sources.data_dir, kind, rollback_session.is_some(),
            )?;
            let partial = partial || capabilities.incomplete_snapshot;
            partial_reasons.extend(capabilities.warnings.iter().cloned());
            warnings.extend(capabilities.warnings.iter().cloned());
            let exported_at = chrono::Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
            let mut header = serde_json::json!({
                "record": "header",
                "app": "task-dock",
                "format": BUNDLE_FORMAT,
                "bundle_version": BUNDLE_VERSION,
                "manifest_version": MANIFEST_VERSION,
                "capability_assets_version": 1,
                "local_recovery_snapshot": capabilities.incomplete_snapshot,
                "capability_assets_manifest": &capabilities.manifest,
                "extended_modules": true,
                "export_version": data::EXPORT_VERSION,
                "backup_kind": kind.as_str(),
                "partial": partial,
                "partial_reasons": partial_reasons,
                "exported_at": exported_at,
                "totals": totals,
                "truncated_tables": truncated_tables,
                "registry": BACKUP_TABLES,
                "excluded_settings": EXCLUDED_SETTINGS,
                "device_specific_settings": DEVICE_SPECIFIC_SETTINGS,
                // 列表/检查界面据此提示「此备份是否含用户配置」；
                // config 本体是可选字段，缺失即旧备份语义。
                "config_included": config_included,
                // true 表示剪贴板段已加密：恢复必须提供备份口令。
                "clipboard_sealed": sealed_clipboard.is_some(),
                // true 表示信封同时带恢复密钥槽位（口令丢失时可用密钥恢复）。
                "clipboard_recovery_slot": sealed_clipboard
                    .as_ref()
                    .map(|created| created.envelope.has_recovery())
                    .unwrap_or(false),
                // true 表示剪贴板图片资产也已按 BEK 加密（恢复时自动解密）。
                "clipboard_assets_sealed": sealed_clipboard.is_some(),
            });
            if let Some(config) = config_value.clone() {
                if let Some(obj) = header.as_object_mut() {
                    obj.insert("config".to_string(), config);
                }
            }
            writer.line(&header)?;

            write_small_sections(&mut writer, &tx)?;
            let events = write_events(&mut writer, &tx, event_limit)?;
            let notifications = write_notifications(&mut writer, &tx, notif_limit)?;
            let nav_logs = write_nav_logs(&mut writer, &tx, nav_limit)?;
            let settings = write_settings(&mut writer, &tx)?;

            let mut counts: BTreeMap<String, i64> = BTreeMap::new();
            for rule in BACKUP_TABLES {
                if rule.table == "application_settings" {
                    counts.insert(rule.table.to_string(), settings as i64);
                } else if is_extended_table(rule.table) {
                    // 扩展表稍后统一写入
                } else {
                    counts.insert(rule.table.to_string(), count(&tx, rule.table)?);
                }
            }
            counts.insert("agent_events".into(), events as i64);
            counts.insert("notification_history".into(), notifications as i64);
            counts.insert("navigation_log".into(), nav_logs as i64);

            let mut sealed_tables: Vec<SealedClipboardTable> = Vec::new();
            for table in EXTENDED_TABLES {
                // 加密剪贴板段开启时，剪贴板类表合并进单条密封记录，不再逐表写 section。
                let is_clipboard_class = table_rule(table)
                    .map(|rule| rule.class == "clipboard")
                    .unwrap_or(false);
                if sealed_clipboard.is_some() && is_clipboard_class {
                    let rows = if is_local_transient_table(table) {
                        Vec::new()
                    } else {
                        collect_table_rows(&tx, table, kind)?
                    };
                    counts.insert((*table).to_string(), rows.len() as i64);
                    sealed_tables.push(SealedClipboardTable {
                        table: (*table).to_string(),
                        rows,
                    });
                    continue;
                }
                if is_local_transient_table(table) {
                    // 即使为空也写 section 以保持新格式的「空表/缺表」区分，但不写任何本机路径。
                    writer.line(&Section {
                        record: "section",
                        table,
                        rows: &[] as &[serde_json::Value],
                    })?;
                    counts.insert((*table).to_string(), 0);
                    continue;
                }
                let n = write_generic_table(&mut writer, &tx, table, kind)?;
                counts.insert((*table).to_string(), n as i64);
            }

            if let Some(created) = sealed_clipboard.as_ref() {
                // 密封包要能换机恢复：正文/HTML 在封入 BEK 前必须先解掉本机 CEK。
                // 解不开（密钥缺失）时直接失败，绝不把不可移植的密文写进备份。
                for entry in &mut sealed_tables {
                    if entry.table == "clipboard_items" {
                        for row in &mut entry.rows {
                            plaintext_item_fields(row)?;
                        }
                    }
                }
                // 明文行只在内存里聚合，落盘前整体 AEAD 加密；AAD 绑定备份 ID 与段名。
                let payload = serde_json::to_vec(&SealedClipboardPayload {
                    tables: sealed_tables,
                })?;
                let aad = backup_crypto::section_aad(
                    &created.envelope.backup_id,
                    backup_crypto::SECTION_CLIPBOARD,
                );
                let sealed_payload = backup_crypto::seal_section(&created.bek, &aad, &payload)?;
                writer.line(&ClipboardSealedRecord {
                    record: CLIPBOARD_SEALED_RECORD,
                    envelope: &created.envelope,
                    payload: &sealed_payload,
                })?;
            }

            // 图片资产：完整备份必须包含所有被引用的原图/缩略图；
            // 快速备份只打包被导出条目引用的资产，绝不恢复出无文件的剪贴板行。
            let mut assets = 0usize;
            let mut asset_bytes = 0u64;
            let mut asset_rows: Vec<(String, String, String)> = Vec::new();
            {
                let sql = if kind.is_full() {
                    "SELECT item_id, role, path FROM clipboard_assets ORDER BY path".to_string()
                } else {
                    format!(
                        "SELECT item_id, role, path FROM clipboard_assets WHERE item_id IN ({}) ORDER BY path",
                        quick_item_sql()
                    )
                };
                let mut stmt = tx.prepare(&sql)?;
                let rows = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })?;
                for row in rows {
                    asset_rows.push(row?);
                }
            }
            if let Some(root) = clipboard_dir.as_deref() {
                for (item_id, role, rel) in &asset_rows {
                    // 剪贴板段加密时，图片字节也必须在 BEK 下，且必须是可移植明文：
                    // 本机 CEK 容器先解出 PNG，再按 BEK 分块密封。
                    let written = match sealed_clipboard.as_ref() {
                        Some(created) => {
                            safe_asset_rel(rel)?;
                            let abs = checked_managed_source(root, rel)?;
                            let stored = std::fs::read(&abs).map_err(|e| {
                                AppError::Validation(format!(
                                    "剪贴板资产缺失或不可读（{}）：{}",
                                    rel, e
                                ))
                            })?;
                            let aad = secure::item_asset_aad(item_id, role);
                            let plain = secure::decrypt_blob_if_encrypted(&aad, &stored)
                                .map_err(|e| {
                                    AppError::Validation(format!(
                                        "剪贴板资产 {} 无法解密为可移植备份: {}",
                                        rel, e
                                    ))
                                })?;
                            write_asset_sealed(
                                &mut writer,
                                rel,
                                &plain,
                                &created.bek,
                                &created.envelope.backup_id,
                            )
                        }
                        None => write_asset(&mut writer, root, rel),
                    };
                    match written {
                        Ok(size) => {
                            assets += 1;
                            asset_bytes += size;
                        }
                        Err(e) => {
                            return Err(AppError::Validation(format!(
                                "剪贴板资产缺失或不可读（{}）：{}",
                                rel, e
                            )));
                        }
                    }
                }
            } else if !asset_rows.is_empty() {
                return Err(AppError::Validation(format!(
                    "备份缺少剪贴板资产目录，无法打包 {} 个图片文件",
                    asset_rows.len()
                )));
            }
            counts.insert("assets".into(), assets as i64);
            counts.insert("asset_bytes".into(), asset_bytes as i64);

            // 协作中心可视化资产（v85）：文档 JSON 只引用资产 ID，
            // 原图必须随备份打包，否则恢复后所有图片/标注/原型图片全部失效。
            // 完整与快速备份都要带：元数据行两种备份都全量导出，文件不能缺席。
            let mut collab_assets = 0usize;
            let mut collab_asset_bytes = 0u64;
            {
                let mut rows: Vec<(String, String)> = Vec::new();
                {
                    let mut stmt = tx.prepare(
                        "SELECT id, path FROM collab_visual_assets ORDER BY project_id, path",
                    )?;
                    let mapped = stmt.query_map([], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })?;
                    for row in mapped {
                        rows.push(row?);
                    }
                }
                if !rows.is_empty() {
                    let root = sources
                        .data_dir
                        .map(|d| d.join("collab-assets"))
                        .ok_or_else(|| {
                            AppError::Validation(format!(
                                "备份缺少协作资产目录，无法打包 {} 个可视化图片",
                                rows.len()
                            ))
                        })?;
                    let root = prepare_backup_source_root(sources.data_dir, &root, "collab-assets")?;
                    let canon_root = root.canonicalize().map_err(|_| {
                        AppError::Validation("协作资产目录不存在，无法打包图片".to_string())
                    })?;
                    let mut seen: BTreeSet<String> = BTreeSet::new();
                    for (id, path) in rows {
                        let canon = Path::new(&path).canonicalize().map_err(|_| {
                            AppError::Validation(format!(
                                "协作资产文件缺失或不可读（{id}）；完整备份不允许遗漏资产"
                            ))
                        })?;
                        let rel = canon.strip_prefix(&canon_root).map_err(|_| {
                            AppError::Validation(format!(
                                "协作资产路径超出受控目录（{id}），拒绝打包"
                            ))
                        })?;
                        let comps: Vec<String> = rel
                            .components()
                            .map(|c| c.as_os_str().to_string_lossy().to_string())
                            .collect();
                        if comps.len() != 2
                            || comps
                                .iter()
                                .any(|c| c.is_empty() || c == "." || c == "..")
                        {
                            return Err(AppError::Validation(format!(
                                "协作资产路径结构非法（{id}）"
                            )));
                        }
                        let record = format!("collab/{}/{}", comps[0], comps[1]);
                        if !seen.insert(record.clone()) {
                            continue;
                        }
                        let rel = format!("{}/{}", comps[0], comps[1]);
                        let size = write_asset_unchecked(
                            &mut writer, &canon_root, &rel, &record,
                        )?;
                        collab_assets += 1;
                        collab_asset_bytes += size;
                    }
                }
            }
            counts.insert("collab_assets".into(), collab_assets as i64);
            counts.insert("collab_asset_bytes".into(), collab_asset_bytes as i64);

            // 文件暂存架托管副本（v0.8）：元数据快速/完整备份都全量；
            // 托管文件与缩略图同样全量打包，绝不恢复出「有记录无文件」的失效托管条目。
            // 占用受 shelf_max_storage_mb 配额约束，不会无限膨胀。
            let mut shelf_count = 0usize;
            let mut shelf_bytes_total = 0u64;
            let mut shelf_managed_rels: Vec<String> = Vec::new();
            {
                let mut stmt = tx.prepare(
                    "SELECT managed_path FROM shelf_items \
                     WHERE storage_mode = 'managed' AND managed_path IS NOT NULL \
                     ORDER BY managed_path",
                )?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                for row in rows {
                    shelf_managed_rels.push(row?);
                }
            }
            let mut shelf_thumb_rels: Vec<String> = Vec::new();
            {
                let mut stmt =
                    tx.prepare("SELECT id FROM shelf_items WHERE kind = 'image' ORDER BY id")?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                for row in rows {
                    shelf_thumb_rels.push(format!("thumbs/{}.png", row?));
                }
            }
            if let Some(root) = shelf_dir.as_deref() {
                for rel in &shelf_managed_rels {
                    safe_shelf_rel(rel)?;
                    let record = format!("shelf/{rel}");
                    match write_asset_unchecked(&mut writer, root, rel, &record) {
                        Ok(size) => {
                            shelf_count += 1;
                            shelf_bytes_total += size;
                        }
                        Err(e) => {
                            return Err(AppError::Validation(format!(
                                "暂存架托管文件缺失或不可读（{}）：{}",
                                rel, e
                            )));
                        }
                    }
                }
                // 缩略图是可再生装饰：存在才打包，缺失不阻断备份
                for rel in &shelf_thumb_rels {
                    safe_shelf_rel(rel)?;
                    if !root.join(rel).exists() {
                        continue;
                    }
                    let record = format!("shelf/{rel}");
                    let size = write_asset_unchecked(&mut writer, root, rel, &record)?;
                    shelf_count += 1;
                    shelf_bytes_total += size;
                }
            } else if !shelf_managed_rels.is_empty() {
                return Err(AppError::Validation(format!(
                    "备份缺少暂存架托管目录，无法打包 {} 个托管文件",
                    shelf_managed_rels.len()
                )));
            }
            counts.insert("shelf_assets".into(), shelf_count as i64);
            counts.insert("shelf_asset_bytes".into(), shelf_bytes_total as i64);

            // 用户语音资源不受 quick/full 区分影响；表行与所有去重后的托管音频必须一起备份。
            let mut voice_assets: Vec<(String, String, u64, String)> = Vec::new();
            {
                let mut stmt = tx.prepare(
                    "SELECT sha256, media_type, size_bytes, id FROM voice_assets ORDER BY sha256",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?.max(0) as u64,
                        r.get::<_, String>(3)?,
                    ))
                })?;
                for row in rows {
                    voice_assets.push(row?);
                }
            }
            let mut voice_bytes = 0u64;
            if !voice_assets.is_empty() {
                let root = voice_pack_dir.as_deref().ok_or_else(|| {
                    AppError::Validation(format!(
                        "备份缺少语音资源目录，无法打包 {} 个音频文件",
                        voice_assets.len()
                    ))
                })?;
                for (sha, media_type, size, _id) in &voice_assets {
                    let rel = crate::audio::voice_packs::voice_asset_rel(sha, media_type)?;
                    match write_voice_asset(&mut writer, root, &rel, *size, sha) {
                        Ok(actual) => voice_bytes += actual,
                        Err(e) => {
                            return Err(AppError::Validation(format!(
                                "语音资产缺失或不可读（{}）：{}",
                                rel, e
                            )));
                        }
                    }
                }
            }
            counts.insert("voice_assets".into(), voice_assets.len() as i64);
            counts.insert("voice_asset_bytes".into(), voice_bytes as i64);
            let (files, bytes) = capability_assets::write_capability_assets(&mut writer, &capabilities)?;
            counts.insert("capability_assets".into(), files as i64);
            counts.insert("capability_asset_bytes".into(), bytes as i64);
            // 各命名空间分开计数：暂存架/语音/协作资产有自己的键，读取端按类别核对。
            counts.insert("assets".into(), assets as i64);
            counts.insert("asset_bytes".into(), asset_bytes as i64);

            let mut archives = 0usize;
            let mut archive_bytes = 0u64;
            if kind.is_full() {
                if let Some(dir) = archive_dir.as_deref() {
                    for (name, _) in list_archive_files(dir)? {
                        archive_bytes += write_archive(&mut writer, dir, &name)?;
                        archives += 1;
                    }
                }
            }
            counts.insert("archives".into(), archives as i64);
            counts.insert("archive_bytes".into(), archive_bytes as i64);

            tx.commit()?;
            Ok((serde_json::to_value(&counts)?, partial))
    });
    let (counts, partial) = match result {
        Ok(v) => v,
        Err(e) => {
            writer.abort();
            return Err(e);
        }
    };
    let sha = sha_hex(writer.hasher.clone());
    let footer = serde_json::json!({
        "record": "integrity",
        "counts": counts,
    });
    let finished = writer.finish(&footer, &sha);
    let (bytes, sha256) = match finished {
        Ok(v) => v,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
    };
    if let Err(e) = commit_file(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    // 恢复密钥只在本次响应里展示一次：这里只记录「已生成」时间戳，
    // 绝不持久化密钥文本。写入失败不影响备份本身的有效性（只影响状态展示）。
    let recovery_code = sealed_clipboard.and_then(|created| created.recovery_code);
    if recovery_code.is_some() {
        if let Err(e) = crate::clipboard::secure::mark_recovery_issued(db) {
            tracing::warn!("记录恢复材料生成状态失败（不影响备份结果）: {e}");
        }
    }
    Ok((
        BackupWriteResult {
            path: target.to_path_buf(),
            kind: kind.as_str(),
            partial,
            bytes,
            sha256,
            counts,
            config_included,
            warnings,
        },
        recovery_code,
    ))
}
