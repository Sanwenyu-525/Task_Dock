//! 备份判定、归档/资产提交与恢复前归一化。

use super::*;

pub fn is_bundle(path: &Path) -> AppResult<bool> {
    sniff_bundle_header(BufReader::new(File::open(path)?), MAX_LINE_BYTES)
}

fn sniff_bundle_header(reader: impl BufRead, limit: usize) -> AppResult<bool> {
    let mut first = Vec::new();
    reader
        .take(limit as u64 + 1)
        .read_until(b'\n', &mut first)?;
    if first.len() > limit {
        // 标准分块头交给正式读取器报告超限，旧版单行 JSON 保持原导入入口。
        let prefix = first.trim_ascii_start();
        return Ok(prefix.starts_with(br#"{"record":"header""#));
    }
    let first = std::str::from_utf8(&first)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(first.trim_end()) {
        return Ok(v.get("format").and_then(|x| x.as_str()) == Some(BUNDLE_FORMAT));
    }
    Ok(false)
}

#[cfg(test)]
#[test]
fn format_probe_bounds_first_line_and_preserves_legacy_routing() {
    let header = format!("{{\"format\":\"{BUNDLE_FORMAT}\"}}\n");
    assert!(sniff_bundle_header(header.as_bytes(), header.len()).unwrap());
    assert!(!sniff_bundle_header(b"".as_slice(), 8).unwrap());
    let mut legacy = std::io::Cursor::new(b"{\"tasks\":[1,2,3,4]}".as_slice());
    assert!(!sniff_bundle_header(&mut legacy, 8).unwrap());
    assert_eq!(legacy.position(), 9);
    assert!(
        sniff_bundle_header(br#"{"record":"header","extra":"too long"}"#.as_slice(), 20).unwrap()
    );
}

/// 把校验过的归档从暂存目录提交到正式归档目录（逐个原子替换）。
pub fn commit_archives(staged: &[StagedArchive], target_dir: &Path) -> AppResult<usize> {
    std::fs::create_dir_all(target_dir)?;
    let mut moved = 0usize;
    for archive in staged {
        let dest = target_dir.join(&archive.name);
        commit_file(&archive.path, &dest)?;
        moved += 1;
    }
    Ok(moved)
}

/// 把校验过的剪贴板资产从暂存目录提交到剪贴板根目录（逐个原子替换）。
pub fn commit_assets(staged: &[StagedAsset], target_root: &Path) -> AppResult<usize> {
    let mut moved = 0usize;
    for asset in staged {
        safe_asset_rel(&asset.rel)?;
        let dest = target_root.join(&asset.rel);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        commit_file(&asset.path, &dest)?;
        moved += 1;
    }
    Ok(moved)
}

/// 旧明文/本机 CEK 备份导入时的归一化结果：只含数量，不含正文。
#[derive(Debug, Default, Clone, Copy)]
pub struct ClipboardNormalizeReport {
    /// 已处理的剪贴板条目行数；字段值是否原本就是明文不影响计数。
    pub rows: usize,
    /// 已重写为 CEK 容器的剪贴板图片资产数。
    pub assets: usize,
    /// 本机是否开启剪贴板历史加密并实际执行了重加密。
    pub encrypted: bool,
}

/// 把备份里的剪贴板正文/图片归一到本机静态加密形态（恢复提交前调用）。
///
/// 本机开关开启时：正文/HTML 按条目 AAD 重新加密，图片重写为 CEK 容器并更新暂存记录的
/// 大小与 SHA-256，保证计划/日志校验的是最终落盘字节；备份里的旧容密文先按本机 CEK
/// 解密（跨机无密钥时 fail-closed，明确提示需重新生成可移植备份）。开关关闭时保持原样。
pub fn normalize_clipboard_for_restore(
    db: &Db,
    read: &mut ReadBackup,
) -> AppResult<ClipboardNormalizeReport> {
    let settings = crate::db::Settings::load(db)?;
    if !settings.clipboard_encrypt_history {
        return Ok(ClipboardNormalizeReport::default());
    }
    let key = secure::cek(db)?;
    let mut report = ClipboardNormalizeReport {
        encrypted: true,
        ..ClipboardNormalizeReport::default()
    };

    let items_path = read.rows_dir.join("clipboard_items.jsonl");
    if items_path.exists() {
        let tmp = read.rows_dir.join(".clipboard_items.normalized.jsonl");
        {
            let file = File::open(&items_path)?;
            let reader = BufReader::new(file);
            let mut out = BufWriter::new(File::create(&tmp)?);
            for line in reader.lines() {
                let line = line?;
                if line.trim().is_empty() {
                    continue;
                }
                let mut row: serde_json::Value = serde_json::from_str(&line)
                    .map_err(|e| AppError::Validation(format!("剪贴板条目暂存行损坏: {}", e)))?;
                report.rows += 1;
                let id = row
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                for field in [
                    "text",
                    "html",
                    "preview",
                    "title",
                    "source_app",
                    "source_title",
                    "file_paths",
                ] {
                    let stored = row
                        .get(field)
                        .and_then(|v| v.as_str())
                        .unwrap_or_default()
                        .to_string();
                    let aad = secure::item_field_aad(&id, field);
                    let plain = if secure::is_encrypted_field(&stored) {
                        secure::decrypt_field(&key, &aad, &stored).map_err(|e| {
                            AppError::Validation(format!(
                                "备份中剪贴板条目 {} 的 {} 使用其他设备的密钥加密，无法恢复：{}",
                                id, field, e
                            ))
                        })?
                    } else {
                        stored
                    };
                    row[field] =
                        serde_json::Value::String(secure::encrypt_field(&key, &aad, &plain)?);
                }
                serde_json::to_writer(&mut out, &row).map_err(|e| {
                    AppError::Validation(format!("剪贴板条目暂存行写回失败: {}", e))
                })?;
                out.write_all(b"\n")?;
            }
            out.flush()?;
        }
        std::fs::remove_file(&items_path)?;
        std::fs::rename(&tmp, &items_path)?;
    }

    // 资产行给出 path → (item_id, role)，用于按 AAD 重加密暂存图片。
    let mut by_rel: HashMap<String, (String, String)> = HashMap::new();
    for_each_spilled_row(&read.rows_dir, "clipboard_assets", |_, row| {
        let path = row.get("path").and_then(|v| v.as_str()).unwrap_or_default();
        let item_id = row
            .get("item_id")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let role = row.get("role").and_then(|v| v.as_str()).unwrap_or_default();
        if !path.is_empty() && !item_id.is_empty() && !role.is_empty() {
            by_rel.insert(path.to_string(), (item_id.to_string(), role.to_string()));
        }
        Ok(())
    })?;

    for asset in &mut read.assets {
        if asset.path.as_os_str().is_empty()
            || asset.rel.starts_with("shelf/")
            || asset.rel.starts_with("voice/")
            || asset.rel.starts_with("collab/")
        {
            continue;
        }
        let Some((item_id, role)) = by_rel.get(&asset.rel) else {
            continue;
        };
        let stored = std::fs::read(&asset.path)?;
        let aad = secure::item_asset_aad(item_id, role);
        let plain = secure::decrypt_blob_if_encrypted(&aad, &stored).map_err(|e| {
            AppError::Validation(format!(
                "备份中剪贴板图片 {} 无法解密（可能来自其他设备）：{}",
                asset.rel, e
            ))
        })?;
        let cipher = secure::encrypt_bytes(&key, &aad, &plain)?;
        std::fs::write(&asset.path, &cipher)?;
        let mut hasher = Sha256::new();
        hasher.update(&cipher);
        asset.size = cipher.len() as u64;
        asset.sha256 = sha_hex(hasher);
        report.assets += 1;
    }
    Ok(report)
}

/// 把单个文件复制到目标（恢复前把将被覆盖的资产/归档留底）。
pub(crate) fn preserve_file(src: &Path, dest: &Path) -> AppResult<()> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::copy(src, dest)?;
    Ok(())
}
