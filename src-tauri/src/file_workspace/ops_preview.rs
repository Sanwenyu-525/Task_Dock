//! 文本/二进制预览、哈希与批量重命名。

use super::*;

pub fn read_text_preview(path: &Path, max_bytes: usize) -> AppResult<FsTextPreview> {
    use std::io::Read as _;
    let meta = fs::metadata(path).map_err(|e| AppError::NotFound(format!("文件不可读: {e}")))?;
    if !meta.is_file() {
        return Err(AppError::Validation("仅支持预览单个文件".into()));
    }
    let cap = max_bytes.clamp(16 * 1024, 2 * 1024 * 1024);
    let mut file = fs::File::open(path).map_err(|e| AppError::Io(e))?;
    let mut buffer = Vec::with_capacity(cap + 1);
    file.by_ref()
        .take((cap + 1) as u64)
        .read_to_end(&mut buffer)
        .map_err(|e| AppError::Io(e))?;
    let truncated = buffer.len() > cap;
    if truncated {
        buffer.truncate(cap);
    }
    let (content, encoding) = decode_text_preview(&buffer, truncated)?;
    Ok(FsTextPreview {
        path: path.to_string_lossy().into_owned(),
        size: meta.len(),
        truncated,
        encoding,
        content,
    })
}

fn decode_utf16_preview(units: &[u16], truncated: bool) -> String {
    // 读取上限可能切断合法代理对；只省略截断边界上的高代理项。
    let units = if truncated
        && units
            .last()
            .is_some_and(|unit| (0xD800..=0xDBFF).contains(unit))
    {
        &units[..units.len() - 1]
    } else {
        units
    };
    String::from_utf16_lossy(units)
}

// 跳过内部损坏字节，只裁去 UTF-8 在预览边界留下的不完整字符。
fn trim_incomplete_utf8_tail(bytes: &[u8]) -> &[u8] {
    let mut offset = 0;
    while let Err(error) = std::str::from_utf8(&bytes[offset..]) {
        offset += error.valid_up_to();
        match error.error_len() {
            Some(len) => offset += len,
            None => return &bytes[..offset],
        }
    }
    bytes
}

/// 文本解码：BOM 优先（UTF-8 / UTF-16 LE / UTF-16 BE），其余按 UTF-8 校验。
/// 无 BOM 且含 NUL 的按二进制拒绝——不把未知二进制造假成文本。
pub(crate) fn decode_text_preview(
    buffer: &[u8],
    truncated: bool,
) -> AppResult<(String, String)> {
    if let Some(body) = buffer.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        let body = if truncated {
            trim_incomplete_utf8_tail(body)
        } else {
            body
        };
        return Ok((
            String::from_utf8_lossy(body).into_owned(),
            "UTF-8 BOM".into(),
        ));
    }
    if let Some(body) = buffer.strip_prefix(&[0xFF, 0xFE]) {
        let units: Vec<u16> = body
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        return Ok((decode_utf16_preview(&units, truncated), "UTF-16 LE".into()));
    }
    if let Some(body) = buffer.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = body
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
            .collect();
        return Ok((decode_utf16_preview(&units, truncated), "UTF-16 BE".into()));
    }
    if buffer.contains(&0) {
        return Err(AppError::Validation("二进制文件不支持文本预览".into()));
    }
    match std::str::from_utf8(buffer) {
        Ok(text) => Ok((text.to_string(), "UTF-8".into())),
        // 截断恰好切在多字节字符中间：只裁掉不完整尾巴，不把整份文件标成乱码。
        Err(err) if truncated && err.error_len().is_none() => {
            let valid = &buffer[..err.valid_up_to()];
            Ok((String::from_utf8_lossy(valid).into_owned(), "UTF-8".into()))
        }
        Err(_) => Ok((
            String::from_utf8_lossy(buffer).into_owned(),
            "UTF-8 (lossy)".into(),
        )),
    }
}

#[cfg(test)]
mod preview_text_tests {
    use super::decode_text_preview;

    #[test]
    fn utf8_incomplete_tail_is_only_discarded_for_a_truncated_preview() {
        let bytes = b"prefix\xe4\xb8";
        assert_eq!(
            decode_text_preview(bytes, true).unwrap(),
            ("prefix".to_owned(), "UTF-8".to_owned()),
        );
        assert_eq!(
            decode_text_preview(bytes, false).unwrap(),
            ("prefix\u{fffd}".to_owned(), "UTF-8 (lossy)".to_owned()),
        );
    }
}

/// 原始字节只读预览：单次读取上限内字节并 base64 返回；不缓存、不落盘。
pub fn read_binary_preview(path: &Path, max_bytes: usize) -> AppResult<FsBinaryPreview> {
    use std::io::Read as _;
    let meta = fs::metadata(path).map_err(|e| AppError::NotFound(format!("文件不可读: {e}")))?;
    if !meta.is_file() {
        return Err(AppError::Validation("仅支持预览单个文件".into()));
    }
    let cap = max_bytes.clamp(64 * 1024, 64 * 1024 * 1024);
    // 预留容量不超过真实文件大小，避免为小文件按上限分配。
    let reserve = usize::try_from(meta.len()).unwrap_or(cap).min(cap) + 1;
    let mut file = fs::File::open(path).map_err(|e| AppError::Io(e))?;
    let mut buffer = Vec::with_capacity(reserve);
    file.by_ref()
        .take((cap + 1) as u64)
        .read_to_end(&mut buffer)
        .map_err(|e| AppError::Io(e))?;
    let truncated = buffer.len() > cap;
    if truncated {
        buffer.truncate(cap);
    }
    Ok(FsBinaryPreview {
        path: path.to_string_lossy().into_owned(),
        size: meta.len(),
        truncated,
        mime: preview::mime_for_path(path).to_string(),
        base64: base64::engine::general_purpose::STANDARD.encode(&buffer),
    })
}

/// 批量 SHA-256（兼容入口：无进度、不可取消）。
pub fn hash_files(paths: &[String], protected: &[PathBuf]) -> Vec<FsHashEntry> {
    hash_files_detailed(paths, protected, &mut |_| {}, &|| false)
        .into_iter()
        .map(|item| item.entry)
        .collect()
}

/// 批量 SHA-256 + 身份快照 + 进度 + 取消。
///
/// 与旧实现的区别（都是为了闭合「哈希 → 删除」之间的替换窗口）：
/// - 先 `File::open`，再从**同一句柄**取身份与大小（不再按路径二次 stat）；
/// - 返回每个文件的 `FileIdentity`，供删除前复核；
/// - 每 4MB / 200ms 回调节流一次，大文件不再「看起来卡死」；
/// - `cancel()` 在文件边界与每 4MB 检查，取消后已算出的条目保留（调用方不会再删除）。
pub fn hash_files_detailed(
    paths: &[String],
    protected: &[PathBuf],
    progress: &mut dyn FnMut(HashProgress),
    cancel: &dyn Fn() -> bool,
) -> Vec<HashedFile> {
    use sha2::{Digest, Sha256};
    use std::io::Read;

    /// 进度回调的节流阈值：按字节或时间，二者先到先发。
    const EMIT_BYTES: u64 = 4 * 1024 * 1024;
    const EMIT_INTERVAL: std::time::Duration = std::time::Duration::from_millis(200);

    let total = paths.len().min(MAX_OP_PATHS);
    // 预先统计总字节用于进度分母：最多 500 次 stat，相对于哈希本身可忽略。
    // 读不到的条目按 0 计，不影响正确性，只影响进度百分比。
    let bytes_total: u64 = paths
        .iter()
        .take(total)
        .filter_map(|raw| fs::metadata(raw).ok())
        .map(|meta| meta.len())
        .sum();

    let mut out = Vec::with_capacity(total);
    let mut bytes_done: u64 = 0;
    for (index, raw) in paths.iter().take(total).enumerate() {
        if cancel() {
            break;
        }
        let push_error = |out: &mut Vec<HashedFile>, size: Option<u64>, error: String| {
            out.push(HashedFile {
                entry: FsHashEntry {
                    path: raw.clone(),
                    size,
                    hash: None,
                    error: Some(error),
                },
                identity: None,
            });
        };
        let path = match validate_abs_path(raw) {
            Ok(path) => path,
            Err(e) => {
                push_error(&mut out, None, e.to_string());
                progress(HashProgress {
                    index: index + 1,
                    total,
                    bytes_done,
                    bytes_total,
                });
                continue;
            }
        };
        if let Err(e) = ensure_not_protected(&path, protected) {
            push_error(&mut out, None, e.to_string());
            progress(HashProgress {
                index: index + 1,
                total,
                bytes_done,
                bytes_total,
            });
            continue;
        }
        let mut file = match fs::File::open(&path) {
            Ok(file) => file,
            Err(e) => {
                push_error(&mut out, None, format!("打开文件失败: {e}"));
                progress(HashProgress {
                    index: index + 1,
                    total,
                    bytes_done,
                    bytes_total,
                });
                continue;
            }
        };
        // 身份与大小都来自这个句柄；后续读取也用同一个句柄。
        let identity = identity::identity_of_handle(&file).ok();
        let meta = match file.metadata() {
            Ok(meta) => meta,
            Err(e) => {
                push_error(&mut out, None, format!("读取属性失败: {e}"));
                progress(HashProgress {
                    index: index + 1,
                    total,
                    bytes_done,
                    bytes_total,
                });
                continue;
            }
        };
        if !meta.is_file() {
            push_error(&mut out, Some(meta.len()), "仅支持对文件计算哈希".into());
            progress(HashProgress {
                index: index + 1,
                total,
                bytes_done,
                bytes_total,
            });
            continue;
        }

        let mut hasher = Sha256::new();
        let mut buffer = [0u8; 64 * 1024];
        let mut error = None;
        let mut cancelled = false;
        let mut last_emit_bytes = bytes_done;
        let mut last_emit_at = std::time::Instant::now();
        loop {
            match file.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => {
                    hasher.update(&buffer[..n]);
                    bytes_done = bytes_done.saturating_add(n as u64);
                    if cancel() {
                        cancelled = true;
                        break;
                    }
                    if bytes_done - last_emit_bytes >= EMIT_BYTES
                        || last_emit_at.elapsed() >= EMIT_INTERVAL
                    {
                        last_emit_bytes = bytes_done;
                        last_emit_at = std::time::Instant::now();
                        progress(HashProgress {
                            index,
                            total,
                            bytes_done,
                            bytes_total,
                        });
                    }
                }
                Err(e) => {
                    error = Some(format!("读取失败: {e}"));
                    break;
                }
            }
        }
        if cancelled {
            // 取消不算失败也不产出哈希：调用方据此中止整批，不删除任何东西。
            break;
        }
        out.push(HashedFile {
            entry: FsHashEntry {
                path: raw.clone(),
                size: Some(meta.len()),
                hash: if error.is_some() {
                    None
                } else {
                    Some(format!("{:x}", hasher.finalize()))
                },
                error,
            },
            identity,
        });
        progress(HashProgress {
            index: index + 1,
            total,
            bytes_done,
            bytes_total,
        });
    }
    out
}

/// 批量重命名：任一非法名称/重复目标/已存在目标都不会被静默覆盖。
///
/// 不做事务性全量回滚：逐项真实执行并返回 ok/failed/skipped，失败项保留原因。
/// 目标与其他待重命名项互换属于冲突（不临时改名的两阶段方案），避免半途名称丢失。
pub fn batch_rename(
    items: &[BatchRenameItem],
    protected: &[PathBuf],
    operation_id: Option<String>,
) -> FsOpReport {
    batch_rename_with_progress(items, protected, operation_id, &|| false, &|_| {})
}

pub fn batch_rename_with_progress(
    items: &[BatchRenameItem],
    protected: &[PathBuf],
    operation_id: Option<String>,
    cancelled: &dyn Fn() -> bool,
    progress: &dyn Fn(&FsEntryReport),
) -> FsOpReport {
    let mut report = FsOpReport::empty().with_operation(operation_id);
    if items.len() > MAX_OP_PATHS {
        report.push(FsEntryReport {
            source: String::new(),
            target: None,
            status: "failed",
            reason: Some(format!("批量重命名超过 {MAX_OP_PATHS} 项上限")),
            code: Some("validation".into()),
            stage: Some("prepare".into()),
        });
        return report;
    }

    struct Prepared {
        index: usize,
        source: PathBuf,
        target: PathBuf,
        failure: Option<AppError>,
        unchanged: bool,
    }

    let mut prepared: Vec<Prepared> = Vec::with_capacity(items.len());
    let mut target_keys: std::collections::HashMap<String, Vec<usize>> =
        std::collections::HashMap::new();
    for (index, item) in items.iter().enumerate() {
        let source = match validate_abs_path(&item.path) {
            Ok(path) => path,
            Err(e) => {
                prepared.push(Prepared {
                    index,
                    source: PathBuf::new(),
                    target: PathBuf::new(),
                    failure: Some(e),
                    unchanged: false,
                });
                continue;
            }
        };
        if let Err(e) = ensure_not_protected(&source, protected) {
            prepared.push(Prepared {
                index,
                source,
                target: PathBuf::new(),
                failure: Some(e),
                unchanged: false,
            });
            continue;
        }
        let name = match sanitize_name(&item.new_name) {
            Ok(name) => name,
            Err(e) => {
                prepared.push(Prepared {
                    index,
                    source,
                    target: PathBuf::new(),
                    failure: Some(e),
                    unchanged: false,
                });
                continue;
            }
        };
        let parent = match source.parent() {
            Some(parent) => parent.to_path_buf(),
            None => {
                prepared.push(Prepared {
                    index,
                    source,
                    target: PathBuf::new(),
                    failure: Some(AppError::Validation("路径没有父目录".into())),
                    unchanged: false,
                });
                continue;
            }
        };
        let target = parent.join(&name);
        // 大小写-only 改名是合法操作；只有“完全相同的名称”才是 skipped。
        // path_key 仍用于重复目标/源集合比较（Windows 文件系统大小写不敏感）。
        let unchanged = source.file_name() == target.file_name();
        if !unchanged {
            target_keys
                .entry(path_key(&target))
                .or_default()
                .push(index);
        }
        prepared.push(Prepared {
            index,
            source,
            target,
            failure: None,
            unchanged,
        });
    }

    // 重复目标必须在执行前整体判失败，避免“第一项成功、第二项冲突”的假部分成功。
    let mut duplicate_targets: std::collections::HashSet<usize> = std::collections::HashSet::new();
    for indexes in target_keys.values().filter(|indexes| indexes.len() > 1) {
        duplicate_targets.extend(indexes.iter().copied());
    }
    let source_keys: std::collections::HashSet<String> = prepared
        .iter()
        .filter(|item| item.failure.is_none())
        .map(|item| path_key(&item.source))
        .collect();

    let mut notified = 0;
    for item in prepared {
        for entry in &report.entries[notified..] {
            progress(entry);
        }
        notified = report.entries.len();
        if cancelled() {
            break;
        }
        if let Some(failure) = item.failure {
            report.push(FsEntryReport {
                source: items[item.index].path.clone(),
                target: None,
                status: "failed",
                reason: Some(failure.to_string()),
                code: Some(failure.code().to_string()),
                stage: Some("prepare".into()),
            });
            continue;
        }
        if duplicate_targets.contains(&item.index) {
            report.push(FsEntryReport {
                source: item.source.to_string_lossy().into_owned(),
                target: Some(item.target.to_string_lossy().into_owned()),
                status: "failed",
                reason: Some("批量内存在重复目标名称，已拒绝整组执行".into()),
                code: Some("conflict".into()),
                stage: Some("prepare".into()),
            });
            continue;
        }
        if item.unchanged {
            report.push(FsEntryReport {
                source: item.source.to_string_lossy().into_owned(),
                target: Some(item.target.to_string_lossy().into_owned()),
                status: "skipped",
                reason: Some("名称未变化".into()),
                code: None,
                stage: None,
            });
            continue;
        }
        if item.target.exists() && path_key(&item.source) != path_key(&item.target) {
            // 目标若是本批另一个源，同样视为冲突：直接改名会破坏该源，暂不支持互换。
            let reason = if source_keys.contains(&path_key(&item.target)) {
                "目标名称与本批其他源文件互换；请分步重命名".to_string()
            } else {
                format!("目标已存在同名条目: {}", item.target.to_string_lossy())
            };
            report.push(FsEntryReport {
                source: item.source.to_string_lossy().into_owned(),
                target: Some(item.target.to_string_lossy().into_owned()),
                status: "failed",
                reason: Some(reason),
                code: Some("conflict".into()),
                stage: Some("prepare".into()),
            });
            continue;
        }
        match rename(&item.source, &items[item.index].new_name) {
            Ok(target) => report.push(FsEntryReport {
                source: item.source.to_string_lossy().into_owned(),
                target: Some(target.to_string_lossy().into_owned()),
                status: "ok",
                reason: None,
                code: None,
                stage: None,
            }),
            Err(e) => report.push(FsEntryReport {
                source: item.source.to_string_lossy().into_owned(),
                target: Some(item.target.to_string_lossy().into_owned()),
                status: "failed",
                reason: Some(e.to_string()),
                code: Some(e.code().to_string()),
                stage: Some("rename".into()),
            }),
        }
    }
    for entry in &report.entries[notified..] {
        progress(entry);
    }
    report
}
