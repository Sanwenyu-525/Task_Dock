//! 剪贴板持久化：asset_read 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 资产读取（缩略图/大图 data URL）──────────────────────────

pub(crate) fn asset_rel(db: &Db, item_id: &str, role: &str) -> AppResult<Option<String>> {
    db.with_conn(|conn| {
        Ok(conn
            .query_row(
                "SELECT path FROM clipboard_assets WHERE item_id = ?1 AND role = ?2",
                params![item_id, role],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
    })
}

/// 资产记录中的字节数（不读文件本体）：用于读取前做预算闸门。
pub(crate) fn asset_byte_size(db: &Db, item_id: &str, role: &str) -> AppResult<Option<i64>> {
    db.with_conn(|conn| {
        Ok(conn
            .query_row(
                "SELECT byte_size FROM clipboard_assets WHERE item_id = ?1 AND role = ?2",
                params![item_id, role],
                |r| r.get::<_, i64>(0),
            )
            .optional()?)
    })
}

pub(crate) fn png_data_url(bytes: &[u8]) -> String {
    use base64::Engine as _;
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

/// 资产读取的细分失败原因：供复制/粘贴解析区分「没记录」「没文件」「解密失败」。
#[derive(Debug)]
pub(crate) enum AssetReadError {
    /// clipboard_assets 无该 item/role 记录。
    MissingRecord,
    /// 记录存在但文件不存在。
    MissingFile,
    /// 文件存在但读取失败（权限/占用等）。
    ReadFailed,
    /// 解密/密钥/密文校验失败（保留原始 AppError，供上层按 category 映射）。
    Decrypt(AppError),
}

/// 读取资产并透明解密，保留失败原因。
///
/// 只在本 crate 的解析层使用；旧 `read_asset_plain` 的「读不到返回 None」语义保持不变，
/// 避免影响历史调用方。成功返回 `Zeroizing`，明文只在本调用栈内存在。
pub(crate) fn read_asset_plain_detailed(
    db: &Db,
    root: &Path,
    item_id: &str,
    role: &str,
) -> AppResult<Result<Zeroizing<Vec<u8>>, AssetReadError>> {
    let Some(rel) = asset_rel(db, item_id, role)? else {
        return Ok(Err(AssetReadError::MissingRecord));
    };
    let abs = asset_abs(root, &rel)?;
    let stored = match std::fs::read(&abs) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Err(AssetReadError::MissingFile));
        }
        Err(_) => return Ok(Err(AssetReadError::ReadFailed)),
    };
    match secure::decrypt_blob_if_encrypted(&secure::item_asset_aad(item_id, role), &stored) {
        Ok(plain) => Ok(Ok(plain)),
        Err(e) => Ok(Err(AssetReadError::Decrypt(e))),
    }
}

/// 读取资产并透明解密：兼容迁移前的明文 PNG 与容器密文。
///
/// 返回 `Zeroizing`，明文只在本调用栈内存在；缺密钥时 fail-closed（不返回密文）。
/// 缺记录/缺文件/读文件失败返回 `None`（历史调用方的既有语义）；解密错误继续向上返回。
pub(crate) fn read_asset_plain(
    db: &Db,
    root: &Path,
    item_id: &str,
    role: &str,
) -> AppResult<Option<Zeroizing<Vec<u8>>>> {
    match read_asset_plain_detailed(db, root, item_id, role)? {
        Ok(plain) => Ok(Some(plain)),
        Err(AssetReadError::MissingRecord)
        | Err(AssetReadError::MissingFile)
        | Err(AssetReadError::ReadFailed) => Ok(None),
        Err(AssetReadError::Decrypt(e)) => Err(e),
    }
}

pub(crate) fn data_url(
    db: &Db,
    root: &Path,
    item_id: &str,
    role: &str,
    max_bytes: usize,
) -> AppResult<Option<String>> {
    let Some(plain) = read_asset_plain(db, root, item_id, role)? else {
        return Ok(None);
    };
    // 上限按解密后明文长度判定，避免密文头让边界判断偏移。
    if plain.len() > max_bytes {
        return Err(AppError::Validation("图片过大，无法内联预览".into()));
    }
    Ok(Some(png_data_url(&plain)))
}

pub fn thumb_data_url(db: &Db, root: &Path, item_id: &str) -> AppResult<Option<String>> {
    data_url(db, root, item_id, "thumb", 4 * 1024 * 1024)
}

/// 工作台预览图：最长边 640px，按需从原图生成并落盘缓存。
///
/// 为什么不直接用原图：列表卡片一次可见 10–20 张，原图 data URL 单条可达数十 MB，
/// 会同时压垮 IPC 与前端内存。为什么不直接放大 192px 缩略图：2× DPI 下 300px 宽
/// 显示会明显发虚。
///
/// - 缓存文件放 `thumbs/<id>-preview-640.png`，**不写 `clipboard_assets`**：
///   预览是纯派生缓存，缺失可重建，不参与引用计数，也不会让数据库迁移发生变化；
///   条目删除时由 `remove_preview_caches` 立即清理，孤儿扫描只作为崩溃兜底。
/// - 源图缺失、解码失败或超过 1600 万像素时回退缩略图，保证 UI 永远有可用图像，
///   不因预览失败把卡片变成空白。
/// - 写盘用唯一临时名 + rename，并发请求最多重复计算一次，不会读到半截文件。
/// - **加密开启（`require_encryption=true`）时缓存必须加密**：密钥不可用或加密失败
///   只返回内存预览、不写盘（并删除可能存在的旧明文缓存），绝不降级为明文缓存。
///   失败以稳定诊断码 `CLIPBOARD_PREVIEW_CACHE_PLAINTEXT_BLOCKED` 上报，便于排查。
pub fn preview_data_url(
    db: &Db,
    root: &Path,
    item_id: &str,
    require_encryption: bool,
) -> AppResult<Option<String>> {
    let Some(rel) = asset_rel(db, item_id, "image")? else {
        return thumb_data_url(db, root, item_id);
    };
    let abs = asset_abs(root, &rel)?;
    if !abs.is_file() {
        return thumb_data_url(db, root, item_id);
    }
    let cache_rel = format!("thumbs/{item_id}-preview-{PREVIEW_MAX_EDGE}.png");
    let cache_abs = match asset_abs(root, &cache_rel) {
        Ok(path) => path,
        Err(_) => return thumb_data_url(db, root, item_id),
    };
    if let Ok(meta) = std::fs::metadata(&cache_abs) {
        let len = meta.len() as usize;
        // 密文缓存比明文多 28 字节头，上限留出余量后按解密结果再校验。
        if len > 0 && len <= PREVIEW_MAX_BYTES + 64 {
            if let Ok(stored) = std::fs::read(&cache_abs) {
                // 加密开启后仍存在的明文缓存视为过期派生数据：立即删除并重建，
                // 不能把明文图继续当作有效缓存服务。
                if require_encryption && !secure::is_encrypted_blob(&stored) {
                    let _ = std::fs::remove_file(&cache_abs);
                } else if let Ok(plain) = secure::decrypt_blob_if_encrypted(
                    &secure::item_asset_aad(item_id, PREVIEW_CACHE_ROLE),
                    &stored,
                ) {
                    if !plain.is_empty() && plain.len() <= PREVIEW_MAX_BYTES {
                        return Ok(Some(png_data_url(&plain)));
                    }
                }
            }
        }
    }
    let bytes = match read_asset_plain(db, root, item_id, "image") {
        Ok(Some(bytes)) => bytes,
        _ => return thumb_data_url(db, root, item_id),
    };
    let (rgba, width, height) = match image::decode_png_rgba(&bytes) {
        Ok(value) => value,
        Err(_) => return thumb_data_url(db, root, item_id),
    };
    if (width as u64) * (height as u64) > PREVIEW_MAX_SOURCE_PIXELS {
        return thumb_data_url(db, root, item_id);
    }
    let (preview_rgba, pw, ph) = image::resize_to_max_edge(&rgba, width, height, PREVIEW_MAX_EDGE);
    let png = image::encode_png(&preview_rgba, pw, ph)?;
    if png.len() <= PREVIEW_MAX_BYTES {
        let aad = secure::item_asset_aad(item_id, PREVIEW_CACHE_ROLE);
        let cache_bytes = if require_encryption {
            match secure::require_encrypted_blob(&aad, &png) {
                Ok(bytes) => Some(bytes),
                Err(e) => {
                    // 加密开启时绝不写明文：只返回内存预览，交给孤儿扫描/下次访问重试。
                    tracing::warn!(
                        code = "CLIPBOARD_PREVIEW_CACHE_PLAINTEXT_BLOCKED",
                        item = %item_id,
                        "预览缓存加密失败，已跳过磁盘缓存: {e}"
                    );
                    crate::diagnostics::event(
                        crate::diagnostics::DiagLevel::Warn,
                        "clipboard",
                        "preview_cache",
                        "encrypt_skipped",
                    )
                    .error_code("CLIPBOARD_PREVIEW_CACHE_PLAINTEXT_BLOCKED")
                    .message("预览缓存加密失败，已跳过磁盘缓存（未写入明文）")
                    .emit();
                    let _ = std::fs::remove_file(&cache_abs);
                    None
                }
            }
        } else {
            Some(png.clone())
        };
        if let Some(cache_bytes) = cache_bytes {
            if let Some(parent) = cache_abs.parent() {
                let _ = std::fs::create_dir_all(parent);
                let tmp = parent.join(format!(
                    "{item_id}-preview-{PREVIEW_MAX_EDGE}.{}.tmp",
                    uuid::Uuid::new_v4()
                ));
                let ok = std::fs::write(&tmp, &cache_bytes).is_ok()
                    && std::fs::rename(&tmp, &cache_abs).is_ok();
                if !ok {
                    let _ = std::fs::remove_file(&tmp);
                }
            }
        }
    }
    Ok(Some(png_data_url(&png)))
}

/// 640 预览缓存路径（与 `preview_data_url` 同一命名，避免两处漂移）。
pub(crate) fn preview_cache_path(root: &Path, item_id: &str) -> Option<PathBuf> {
    asset_abs(
        root,
        &format!("thumbs/{item_id}-preview-{PREVIEW_MAX_EDGE}.png"),
    )
    .ok()
}

/// 立即删除条目的 640 预览缓存，返回 `(删除成功数, 删除失败数)`。
///
/// 正常删除路径必须调用本函数：不能依赖 5 分钟维护任务里的孤儿扫描，
/// 否则删除后的缩略图仍会作为有效文件留在盘上。删除失败（占用/权限）如实
/// 计数，孤儿扫描在下一轮会再次尝试。
pub(crate) fn remove_preview_caches(root: &Path, ids: &[String]) -> (i64, i64) {
    let mut removed = 0i64;
    let mut failed = 0i64;
    let mut seen = HashSet::new();
    for id in ids {
        if !seen.insert(id) {
            continue;
        }
        let Some(path) = preview_cache_path(root, id) else {
            continue;
        };
        match std::fs::remove_file(&path) {
            Ok(()) => removed += 1,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                failed += 1;
                tracing::warn!(
                    item = %id,
                    "预览缓存删除失败（孤儿扫描将在下一轮重试）: {}",
                    e.kind()
                );
            }
        }
    }
    (removed, failed)
}

pub fn image_data_url(db: &Db, root: &Path, item_id: &str) -> AppResult<Option<String>> {
    data_url(db, root, item_id, "image", 40 * 1024 * 1024)
}

pub fn image_png(db: &Db, root: &Path, item_id: &str) -> Option<Vec<u8>> {
    read_asset_plain(db, root, item_id, "image")
        .ok()
        .flatten()
        .map(|bytes| bytes.to_vec())
}

/// 需要“明文文件路径”的消费方（OCR/另存/外发）专用：密文资产按需解密到
/// `transient/` 派生目录并返回该路径；明文资产直接返回原路径。
///
/// 这是过渡接口：明文缓存只服务于必须读文件的旧调用链，启动、删除、清空历史
/// 都会清理；后续批次应改为直接消费字节流，彻底取消明文落地。
pub fn image_abs_path(db: &Db, root: &Path, item_id: &str) -> Option<PathBuf> {
    let rel = asset_rel(db, item_id, "image").ok()??;
    materialize_plain_image(root, item_id, &rel)
}

/// 密文资产解密并落到 `transient/`；明文资产直接返回原路径。
pub(crate) fn materialize_plain_image(root: &Path, item_id: &str, rel: &str) -> Option<PathBuf> {
    let abs = asset_abs(root, &rel.to_owned()).ok()?;
    let stored = std::fs::read(&abs).ok()?;
    if !secure::is_encrypted_blob(&stored) {
        return Some(abs);
    }
    let plain =
        secure::decrypt_blob_if_encrypted(&secure::item_asset_aad(item_id, "image"), &stored)
            .ok()?;
    let dir = root.join("transient");
    std::fs::create_dir_all(&dir).ok()?;
    let target = dir.join(format!("{item_id}-image.png"));
    let tmp = dir.join(format!("{item_id}-image-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, plain.as_slice()).ok()?;
    std::fs::rename(&tmp, &target)
        .inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })
        .ok()?;
    Some(target)
}

/// 清理 `transient/` 派生明文缓存（启动/清空历史后调用）。
pub fn purge_transient_assets(root: &Path) -> usize {
    let dir = root.join("transient");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// 删除指定条目的派生明文缓存（不触碰其他条目）。
pub(crate) fn remove_transient_for(root: &Path, ids: &[String]) {
    let dir = root.join("transient");
    for id in ids {
        let _ = std::fs::remove_file(dir.join(format!("{id}-image.png")));
    }
}

/// 供工作篮仅持连接时读取剪贴板条目（不重复实现行映射）。
pub fn get_item_by_conn(conn: &Connection, item_id: &str) -> AppResult<ClipboardItem> {
    conn.query_row(
        &format!("SELECT {ITEM_FIELDS} FROM clipboard_items i WHERE i.id = ?1"),
        params![item_id],
        map_item,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("剪贴板条目不存在".into()))
}

/// 供工作篮规划/执行阶段解析图片缓存路径（连接 + 缓存根，不构造第二套存储）。
pub fn image_abs_path_by_conn(conn: &Connection, root: &Path, item_id: &str) -> Option<PathBuf> {
    let rel: Option<String> = conn
        .query_row(
            "SELECT path FROM clipboard_assets WHERE item_id = ?1 AND role = 'image'",
            params![item_id],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let rel = rel?;
    materialize_plain_image(root, item_id, &rel)
}

/// 条目内容哈希：OCR 结果缓存的第二重身份（与条目 id 组合），内容变化即失效。
/// 只返回哈希，不返回正文或像素。
pub fn content_hash(db: &Db, item_id: &str) -> AppResult<Option<String>> {
    db.with_conn(|conn| {
        Ok(conn
            .query_row(
                "SELECT content_hash FROM clipboard_items WHERE id = ?1",
                params![item_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
    })
}
