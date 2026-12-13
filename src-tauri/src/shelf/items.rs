//! 行映射、条目查询与添加。

use super::*;

// ── 行映射与基础查询 ────────────────────────────────────────

pub const ITEM_COLS: &str = "id, kind, display_name, source_kind, storage_mode, original_path, \
managed_path, byte_size, file_ext, favorite, pinned, exists_state, group_id, scene_id, origin, note, \
expire_at, created_at, updated_at";

pub fn item_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ShelfItem> {
    Ok(ShelfItem {
        id: row.get(0)?,
        kind: row.get(1)?,
        display_name: row.get(2)?,
        source_kind: row.get(3)?,
        storage_mode: row.get(4)?,
        original_path: row.get(5)?,
        managed_path: row.get(6)?,
        content: None,
        byte_size: row.get(7)?,
        file_ext: row.get(8)?,
        favorite: row.get::<_, i64>(9)? != 0,
        pinned: row.get::<_, i64>(10)? != 0,
        exists_state: row.get(11)?,
        group_id: row.get(12)?,
        scene_id: row.get(13)?,
        origin: row.get(14)?,
        note: row.get(15)?,
        expire_at: row.get(16)?,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
    })
}

pub fn get_item(db: &Db, id: &str) -> AppResult<ShelfItem> {
    // 单条读取带 content（link=URL / text=正文）；列表查询不带（大文本不进前端内存）
    let sql = format!("SELECT {ITEM_COLS}, content FROM shelf_items WHERE id = ?1");
    db.with_read(|conn| {
        conn.query_row(&sql, params![id], |row| {
            let mut item = item_from_row(row)?;
            item.content = row.get(19)?;
            Ok(item)
        })
        .map_err(|_| AppError::NotFound(format!("暂存条目不存在: {id}")))
    })
}

/// 对外暴露的单条读取（复制路径/文件、命令层复用）。
pub fn item(db: &Db, id: &str) -> AppResult<ShelfItem> {
    get_item(db, id)
}

pub fn insert_item(conn: &Connection, item: &ShelfItem) -> AppResult<()> {
    conn.execute(
        "INSERT INTO shelf_items
           (id, kind, display_name, source_kind, storage_mode, original_path, managed_path,
            content, byte_size, file_ext, favorite, pinned, exists_state, group_id, scene_id,
            origin, note, expire_at, created_at, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)",
        params![
            item.id,
            item.kind,
            item.display_name,
            item.source_kind,
            item.storage_mode,
            item.original_path,
            item.managed_path,
            item.content,
            item.byte_size,
            item.file_ext,
            item.favorite as i64,
            item.pinned as i64,
            item.exists_state,
            item.group_id,
            item.scene_id,
            item.origin,
            item.note,
            item.expire_at,
            item.created_at,
            item.updated_at,
        ],
    )?;
    Ok(())
}

pub fn resolve_group_id(db: &Db, group_id: Option<&str>) -> AppResult<Option<String>> {
    match group_id {
        None => Ok(Some("shelf-default".into())),
        Some("none") => Ok(None),
        Some(id) => {
            let exists: i64 = db.with_read(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM shelf_groups WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })?;
            if exists == 0 {
                return Err(AppError::Validation(format!("分组不存在: {id}")));
            }
            Ok(Some(id.to_string()))
        }
    }
}

// ── 缩略图 ──────────────────────────────────────────────────

/// PNG 缩略图生成（复用剪贴板 image 模块的区域平均缩放）。
/// 非 PNG 源暂不生成缩略图（不为此引入图像解码依赖），UI 显示类型图标。
pub fn make_thumb_png(png_bytes: &[u8]) -> Option<Vec<u8>> {
    let (rgba, w, h) = crate::clipboard::image::decode_png_rgba(png_bytes).ok()?;
    let (t_rgba, tw, th) = crate::clipboard::image::thumbnail(&rgba, w, h);
    crate::clipboard::image::encode_png(&t_rgba, tw, th).ok()
}

/// 写缩略图（thumbs/{item_id}.png）。失败不阻断添加：缩略图是可再生装饰。
pub fn write_thumb(root: &Path, item_id: &str, png: &[u8]) {
    let dir = root.join("thumbs");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let abs = dir.join(format!("{item_id}.png"));
    let tmp = abs.with_extension("png.part");
    if std::fs::write(&tmp, png).is_ok() {
        let _ = std::fs::rename(&tmp, &abs);
    }
    let _ = std::fs::remove_file(&tmp);
}

// ── 添加 ────────────────────────────────────────────────────

pub fn validate_add_name(name: &str) -> AppResult<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("名称不能为空".into()));
    }
    if trimmed.chars().count() > 200 {
        return Err(AppError::Validation("名称超过 200 字符".into()));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation("名称含非法控制字符".into()));
    }
    Ok(trimmed.to_string())
}

/// 引用模式：保存规范化原路径，不复制文件；删除记录不删原文件。
/// PNG 原图尽力生成缩略图（存 shelf/thumbs，由暂存架拥有），失败静默。
pub fn add_reference(
    db: &Db,
    root: &Path,
    raw_path: &str,
    source_kind: &str,
    group_id: Option<&str>,
) -> AppResult<ShelfItem> {
    let path = require_existing_path(raw_path)?;
    let meta = std::fs::metadata(&path)
        .map_err(|e| AppError::Validation(format!("无法读取文件信息: {}", e)))?;
    let (kind, byte_size, ext) = if meta.is_dir() {
        (KIND_FOLDER, 0i64, None)
    } else {
        let e = ext_of(&path);
        let k = e.as_deref().map(is_image_ext).unwrap_or(false);
        (
            if k { KIND_IMAGE } else { KIND_FILE },
            meta.len().min(i64::MAX as u64) as i64,
            e,
        )
    };
    let display_name = validate_add_name(
        &path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string()),
    )?;
    let item = ShelfItem {
        id: uuid::Uuid::new_v4().to_string(),
        kind: kind.into(),
        display_name,
        source_kind: source_kind.into(),
        storage_mode: MODE_REFERENCE.into(),
        original_path: Some(path.to_string_lossy().to_string()),
        managed_path: None,
        content: None,
        byte_size,
        file_ext: ext,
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
    // 引用模式的 PNG 原图尽力生成缩略图；失败不阻断（UI 显示类型图标）
    if kind == KIND_IMAGE && item.file_ext.as_deref() == Some("png") {
        if let Ok(bytes) = std::fs::read(&path) {
            if bytes.len() <= 64 * 1024 * 1024 {
                if let Some(thumb) = make_thumb_png(&bytes) {
                    write_thumb(root, &item.id, &thumb);
                }
            }
        }
    }
    Ok(item)
}

/// 托管模式：流式复制到 shelf 目录（.part 临时文件 + 原子改名）。
/// 文件夹不支持托管（仅引用）；配额与磁盘空间不足直接报错。
pub fn add_managed(
    db: &Db,
    root: &Path,
    raw_path: &str,
    source_kind: &str,
    group_id: Option<&str>,
) -> AppResult<ShelfItem> {
    let src = require_existing_path(raw_path)?;
    let original = src.to_string_lossy().to_string();
    add_managed_inner(
        db,
        root,
        None,
        &src,
        Some(original),
        None,
        source_kind,
        group_id,
        None,
    )
}

/// 托管一份**没有真实来源路径**的独立副本（虚拟文件、拖入图片字节）。
///
/// 与 [`add_managed`] 共用全部配额/磁盘余量/流式复制/原子改名/缩略图逻辑，
/// 唯一区别是 `original_path` 固定为 `None`：暂存临时路径绝不能写成原始路径，
/// 否则来源应用退出后再按 `original_path` 去找会得到一条「失效」条目。
pub fn add_managed_from(
    db: &Db,
    root: &Path,
    src: &Path,
    display_name: Option<&str>,
    source_kind: &str,
    group_id: Option<&str>,
) -> AppResult<ShelfItem> {
    add_managed_inner(
        db,
        root,
        None,
        src,
        None,
        display_name,
        source_kind,
        group_id,
        None,
    )
}

/// 以调用方指定的条目 ID 导入托管副本（幂等重试用）。
///
/// 手机互传的「导入暂存架」必须保证：同一条传输记录最多对应一个 ShelfItem。
/// 调用方用传输记录 ID 派生稳定条目 ID，重试时先查该 ID 是否已存在；不存在才
/// 再次复制。除此之外与 [`add_managed_from`] 完全一致（配额/磁盘余量/原子改名）。
pub fn add_managed_from_with_id(
    db: &Db,
    root: &Path,
    item_id: &str,
    src: &Path,
    display_name: Option<&str>,
    source_kind: &str,
    group_id: Option<&str>,
    origin: Option<&str>,
) -> AppResult<ShelfItem> {
    let trimmed = item_id.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 128 {
        return Err(AppError::Validation("暂存条目 ID 不合法".into()));
    }
    add_managed_inner(
        db,
        root,
        Some(trimmed),
        src,
        None,
        display_name,
        source_kind,
        group_id,
        origin,
    )
}

/// 条目是否仍存在（手机互传按稳定 ID 判断是否已导入，不读取条目内容）。
pub fn item_exists(db: &Db, id: &str) -> AppResult<bool> {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT 1 FROM shelf_items WHERE id = ?1",
            params![id],
            |_| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
        .map_err(AppError::from)
    })
}

pub fn add_managed_inner(
    db: &Db,
    root: &Path,
    item_id: Option<&str>,
    src: &Path,
    original_path: Option<String>,
    display_override: Option<&str>,
    source_kind: &str,
    group_id: Option<&str>,
    origin: Option<&str>,
) -> AppResult<ShelfItem> {
    let meta = std::fs::metadata(src)
        .map_err(|e| AppError::Validation(format!("无法读取文件信息: {}", e)))?;
    if meta.is_dir() {
        return Err(AppError::Validation(
            "文件夹仅支持引用模式（不复制目录内容）".into(),
        ));
    }
    let size = meta.len();
    if size > MAX_MANAGED_FILE_BYTES {
        return Err(AppError::Validation(
            "文件超过 2GB 托管上限，请改用引用模式".into(),
        ));
    }
    // 配额：现有托管字节 + 新文件 ≤ quota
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
    if (current as u64).saturating_add(size) > quota_bytes {
        return Err(AppError::Validation(format!(
            "超出托管配额（{} MB）：当前已用 {} MB，本文件 {} MB。可在清理设置中调整配额或改用引用模式",
            settings.shelf_max_storage_mb,
            current / 1024 / 1024,
            size / 1024 / 1024
        )));
    }
    if let Some(free) = disk_free_bytes(root) {
        if free < size.saturating_add(DISK_FREE_MARGIN) {
            return Err(AppError::Validation(
                "磁盘空间不足：剩余空间低于文件大小 + 128MB 安全余量".into(),
            ));
        }
    }

    let ext = ext_of(src);
    let kind = if ext.as_deref().map(is_image_ext).unwrap_or(false) {
        KIND_IMAGE
    } else {
        KIND_FILE
    };
    let raw_display = display_override
        .map(|s| s.to_string())
        .or_else(|| src.file_name().map(|n| n.to_string_lossy().to_string()))
        .unwrap_or_else(|| "未命名".into());
    let display_name = validate_add_name(&raw_display)?;

    let id = item_id
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let sub = if kind == KIND_IMAGE {
        "images"
    } else {
        "files"
    };
    let file_name = match &ext {
        Some(e) => format!("{id}.{e}"),
        None => id.clone(),
    };
    let rel = format!("{sub}/{file_name}");
    let resolved_group_id = resolve_group_id(db, group_id)?;
    let dest = root.join(&rel);
    std::fs::create_dir_all(root.join(sub))?;

    // 流式复制：写 {uuid}.{ext}.part → 校验长度 → 原子改名。
    // 中断只留下 .part（启动与清理时回收），绝不产生被误当完整的半份文件。
    let tmp = root.join(format!("{rel}.part"));
    let mut reader = BufReader::with_capacity(COPY_CHUNK, std::fs::File::open(src)?);
    let staged = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)?;
    let mut written: u64 = 0;
    let copy = (move || -> AppResult<()> {
        let mut writer = BufWriter::with_capacity(COPY_CHUNK, staged);
        let mut buf = vec![0u8; COPY_CHUNK];
        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n])?;
            written += n as u64;
        }
        writer.flush()?;
        writer.get_ref().sync_all()?;
        drop(writer);
        if written != size {
            return Err(AppError::Validation(format!(
                "复制不完整：期望 {size} 字节，实际 {written} 字节"
            )));
        }
        Ok(())
    })();
    if let Err(e) = copy.and_then(|()| fsops::rename_no_replace(&tmp, &dest).map_err(AppError::from)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }

    let item = ShelfItem {
        id: id.clone(),
        kind: kind.into(),
        display_name,
        source_kind: source_kind.into(),
        storage_mode: MODE_MANAGED.into(),
        original_path,
        managed_path: Some(rel),
        content: None,
        byte_size: size.min(i64::MAX as u64) as i64,
        file_ext: ext,
        favorite: false,
        pinned: false,
        exists_state: "ok".into(),
        group_id: resolved_group_id,
        scene_id: None,
        origin: origin.map(str::to_string),
        note: String::new(),
        expire_at: None,
        created_at: now_iso(),
        updated_at: now_iso(),
    };
    if let Err(error) = db.with_conn(|conn| insert_item(conn, &item)) {
        if let Err(cleanup_error) = std::fs::remove_file(&dest) {
            if cleanup_error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(item_id = %id, %cleanup_error, "托管条目入库失败后无法清理副本");
            }
        }
        return Err(error);
    }
    // PNG 托管副本生成缩略图；失败不阻断
    if kind == KIND_IMAGE && item.file_ext.as_deref() == Some("png") {
        if let Ok(bytes) = std::fs::read(&dest) {
            if let Some(thumb) = make_thumb_png(&bytes) {
                write_thumb(root, &item.id, &thumb);
            }
        }
    }
    Ok(item)
}

pub fn add_link(db: &Db, raw_url: &str, group_id: Option<&str>) -> AppResult<ShelfItem> {
    // validate_url 只做校验（http/https、长度、非法字符），原文作为链接内容
    crate::navigation::validate_url(raw_url.trim())?;
    let url = raw_url.trim().to_string();
    if url.len() > MAX_URL_BYTES {
        return Err(AppError::Validation("链接超过 2048 字符上限".into()));
    }
    let display_name = validate_add_name(&short_link_name(&url))?;
    let item = ShelfItem {
        id: uuid::Uuid::new_v4().to_string(),
        kind: KIND_LINK.into(),
        display_name,
        source_kind: "url".into(),
        storage_mode: MODE_LINK.into(),
        original_path: None,
        managed_path: None,
        content: Some(url),
        byte_size: 0,
        file_ext: None,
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

/// 链接展示名：协议剥离后取到路径首段，过长截断。
pub fn short_link_name(url: &str) -> String {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url);
    let host_end = rest.find('/').map(|i| i + 1).unwrap_or(rest.len());
    let mut name: String = rest.chars().take(host_end.max(1)).collect();
    if host_end < rest.len() {
        let tail: String = rest[host_end..].trim_end_matches('/').to_string();
        if !tail.is_empty() {
            name.push_str(&tail);
        }
    }
    let mut out: String = name.chars().take(80).collect();
    if name.chars().count() > 80 {
        out.push('…');
    }
    out
}

pub fn add_text(
    db: &Db,
    text: &str,
    source_kind: &str,
    group_id: Option<&str>,
) -> AppResult<ShelfItem> {
    db.with_conn(|conn| add_text_in_conn(conn, text, source_kind, group_id))
}

/// 在调用方连接/事务内插入文本片段；供「收集箱投递」与普通添加共用校验。
pub fn add_text_in_conn(
    conn: &Connection,
    text: &str,
    source_kind: &str,
    group_id: Option<&str>,
) -> AppResult<ShelfItem> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("文本内容不能为空".into()));
    }
    if trimmed.len() > MAX_TEXT_BYTES {
        return Err(AppError::Validation(
            "文本超过 512KB 上限，请保存为文件后以引用方式添加".into(),
        ));
    }
    let first_line = trimmed.lines().next().unwrap_or("").trim();
    let mut display_name: String = first_line.chars().take(40).collect();
    if first_line.chars().count() > 40 {
        display_name.push('…');
    }
    let display_name = validate_add_name(&display_name)?;
    let resolved_group = match group_id {
        None => Some("shelf-default".to_string()),
        Some("none") => None,
        Some(id) => {
            let exists: i64 = conn.query_row(
                "SELECT COUNT(*) FROM shelf_groups WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )?;
            if exists == 0 {
                return Err(AppError::Validation(format!("分组不存在: {id}")));
            }
            Some(id.to_string())
        }
    };
    let item = ShelfItem {
        id: uuid::Uuid::new_v4().to_string(),
        kind: KIND_TEXT.into(),
        display_name,
        source_kind: source_kind.into(),
        storage_mode: MODE_REFERENCE.into(),
        original_path: None,
        managed_path: None,
        content: Some(trimmed.to_string()),
        byte_size: trimmed.len() as i64,
        file_ext: None,
        favorite: false,
        pinned: false,
        exists_state: "ok".into(),
        group_id: resolved_group,
        scene_id: None,
        origin: None,
        note: String::new(),
        expire_at: None,
        created_at: now_iso(),
        updated_at: now_iso(),
    };
    insert_item(conn, &item)?;
    Ok(item)
}
