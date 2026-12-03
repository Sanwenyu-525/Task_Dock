//! 占位符、剪贴板快照与自动清理等待。

use super::*;

// ── 工具 ────────────────────────────────────────────────────

pub fn placeholders(n: usize) -> String {
    vec!["?"; n].join(",")
}

/// 从剪贴板条目复制资产到暂存架（独立副本，与剪贴板生命周期解耦）。
/// 返回 (clipboard kind, 取到的内容)。
pub enum ClipboardSnapshot {
    Text { text: String },
    Url { url: String },
    ImagePng { png: Vec<u8> },
    Paths { paths: Vec<String> },
    Unsupported { reason: String },
}

pub fn snapshot_clipboard_item(
    db: &Db,
    clipboard_root: &Path,
    clipboard_item_id: &str,
) -> AppResult<ClipboardSnapshot> {
    let (kind, text, file_paths_json): (String, Option<String>, Option<String>) =
        db.with_read(|conn| {
            conn.query_row(
                "SELECT kind, text, file_paths FROM clipboard_items WHERE id = ?1",
                params![clipboard_item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|_| AppError::NotFound(format!("剪贴板条目不存在: {clipboard_item_id}")))
        })?;
    // 正文与 file_paths 已静态加密（ADR-0012）：解密失败必须整体失败，
    // 不能把密文当文本/路径写进暂存架快照。
    let text = text
        .map(|raw| {
            crate::clipboard::secure::decrypt_if_encrypted(
                &crate::clipboard::secure::item_field_aad(clipboard_item_id, "text"),
                &raw,
            )
        })
        .transpose()?;
    let file_paths_json = file_paths_json
        .map(|raw| {
            crate::clipboard::secure::decrypt_if_encrypted(
                &crate::clipboard::secure::item_field_aad(clipboard_item_id, "file_paths"),
                &raw,
            )
        })
        .transpose()?;
    match kind.as_str() {
        "url" => Ok(ClipboardSnapshot::Url {
            url: text.unwrap_or_default(),
        }),
        "text" => Ok(ClipboardSnapshot::Text {
            text: text.unwrap_or_default(),
        }),
        "html" => Ok(ClipboardSnapshot::Text {
            text: text.unwrap_or_default(),
        }),
        "image" => {
            let Some(png) =
                crate::clipboard::store::image_png(db, clipboard_root, clipboard_item_id)
            else {
                return Ok(ClipboardSnapshot::Unsupported {
                    reason: "剪贴板图片文件已被清理或无法解密".into(),
                });
            };
            Ok(ClipboardSnapshot::ImagePng { png })
        }
        "files" => {
            let paths: Vec<String> = file_paths_json
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            if paths.is_empty() {
                return Ok(ClipboardSnapshot::Unsupported {
                    reason: "文件列表为空".into(),
                });
            }
            Ok(ClipboardSnapshot::Paths { paths })
        }
        other => Ok(ClipboardSnapshot::Unsupported {
            reason: format!("不支持的剪贴板类型: {other}"),
        }),
    }
}

/// 把 PNG 字节落成托管图片副本（从剪贴板添加图片用）。
pub fn add_managed_png(
    db: &Db,
    root: &Path,
    png: &[u8],
    source_name: &str,
    source_kind: &str,
    group_id: Option<&str>,
) -> AppResult<ShelfItem> {
    if png.len() as u64 > MAX_MANAGED_FILE_BYTES {
        return Err(AppError::Validation("图片超过托管大小上限".into()));
    }
    let settings = Settings::load(db).unwrap_or_default();
    let quota_bytes = (settings.shelf_max_storage_mb as u64) * 1024 * 1024;
    let current: i64 = db.with_read(|conn| {
        conn.query_row(
            "SELECT COALESCE(SUM(byte_size),0) FROM shelf_items WHERE storage_mode = 'managed'",
            [],
            |r| r.get(0),
        )
        .map_err(AppError::from)
    })?;
    if (current as u64).saturating_add(png.len() as u64) > quota_bytes {
        return Err(AppError::Validation(
            "超出托管配额，请在清理设置中调整配额或清理旧条目".into(),
        ));
    }
    if let Some(free) = disk_free_bytes(root) {
        if free < png.len() as u64 + DISK_FREE_MARGIN {
            return Err(AppError::Validation("磁盘空间不足".into()));
        }
    }
    let display_name = validate_add_name(source_name)?;
    let id = uuid::Uuid::new_v4().to_string();
    let rel = format!("images/{id}.png");
    let dest = root.join(&rel);
    std::fs::create_dir_all(root.join("images"))?;
    let tmp = dest.with_extension("png.part");
    std::fs::write(&tmp, png)?;
    if let Err(e) = std::fs::rename(&tmp, &dest) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    let (width, height) = crate::clipboard::image::decode_png_rgba(png)
        .map(|(_, w, h)| (w as i64, h as i64))
        .unwrap_or((0, 0));
    let _ = (width, height); // 尺寸信息当前不入库；缩略图即时生成
    if let Some(thumb) = make_thumb_png(png) {
        write_thumb(root, &id, &thumb);
    }
    let item = ShelfItem {
        id,
        kind: KIND_IMAGE.into(),
        display_name,
        source_kind: source_kind.into(),
        storage_mode: MODE_MANAGED.into(),
        original_path: None,
        managed_path: Some(rel),
        content: None,
        byte_size: png.len() as i64,
        file_ext: Some("png".into()),
        favorite: false,
        pinned: false,
        exists_state: "ok".into(),
        group_id: resolve_group_id(db, group_id)?,
        scene_id: None,
        origin: None,
        note: String::new(),
        expire_at: None,
        created_at: now_iso(),
        updated_at: now_iso(),
    };
    db.with_conn(|conn| insert_item(conn, &item))?;
    Ok(item)
}

// ── 自动清理后台循环 ────────────────────────────────────────

/// 自动清理低频循环：默认关闭；用户启用后每 1 小时执行一次。
/// 挂载说明：调度器 scheduler.rs 属智能提醒模块（跨模块边界禁止修改），
/// 故由暂存架自带线程承载；频率极低（1h）、随进程退出回收、每次运行前
/// 重读设置（fail-closed：设置损坏时跳过本轮，绝不臆测配置继续清理）。
/// 可被关闭/暂停立即打断的等待；返回 true 表示线程应退出。
pub fn wait_for_cleanup_tick(stop: &Arc<(Mutex<bool>, Condvar)>, dur: std::time::Duration) -> bool {
    let (lock, cv) = &**stop;
    let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let (guard, _) = cv
        .wait_timeout_while(guard, dur, |stopped| !*stopped)
        .unwrap_or_else(|e| e.into_inner());
    *guard
}
