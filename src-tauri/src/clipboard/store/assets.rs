//! 剪贴板持久化：assets 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) fn safe_rel(rel: &str) -> AppResult<&Path> {
    let p = Path::new(rel);
    if p.is_absolute() {
        return Err(AppError::Validation("资产路径不得为绝对路径".into()));
    }
    for c in p.components() {
        match c {
            Component::Normal(_) => {}
            _ => return Err(AppError::Validation("资产路径包含非法片段".into())),
        }
    }
    Ok(p)
}

pub fn asset_abs(root: &Path, rel: &str) -> AppResult<PathBuf> {
    Ok(root.join(safe_rel(rel)?))
}

pub(crate) struct AssetFile {
    pub(crate) id: String,
    pub(crate) role: &'static str,
    pub(crate) rel: String,
    pub(crate) size: i64,
    pub(crate) width: Option<i64>,
    pub(crate) height: Option<i64>,
}

pub(crate) fn write_assets(
    root: &Path,
    item_id: &str,
    img: &crate::clipboard::CapturedImage,
    cipher: Option<&[u8; 32]>,
) -> AppResult<Vec<AssetFile>> {
    let dir_img = root.join("images");
    let dir_thumb = root.join("thumbs");
    std::fs::create_dir_all(&dir_img)?;
    std::fs::create_dir_all(&dir_thumb)?;
    // 超大条目为守住内存预算不携带解码像素；像素缺失或与尺寸不符时按 png 重新解码，
    // 保证缩略图与入库原图来自同一份像素。
    let need = img.width as usize * img.height as usize * 4;
    let decoded;
    let (rgba, width, height) = if img.rgba.len() < need {
        let (r, w, h) = image::decode_png_rgba(&img.png)?;
        decoded = (r, w, h);
        (&decoded.0, decoded.1, decoded.2)
    } else {
        (&img.rgba, img.width, img.height)
    };
    let (thumb_rgba, tw, th) = image::thumbnail(rgba, width, height);
    let thumb_png = image::encode_png(&thumb_rgba, tw, th)?;

    // 资产静态加密（ADR-0012 批次 2）：开启后原图/缩略图以容器密文落盘，
    // 文件名与 `clipboard_assets.path` 布局不变，读取侧按魔数识别并解密。
    let (stored_img, stored_thumb) = match cipher {
        Some(cek) => (
            secure::encrypt_bytes(cek, &secure::item_asset_aad(item_id, "image"), &img.png)?,
            secure::encrypt_bytes(cek, &secure::item_asset_aad(item_id, "thumb"), &thumb_png)?,
        ),
        None => (img.png.clone(), thumb_png.clone()),
    };

    let rel_img = format!("images/{item_id}.png");
    let rel_thumb = format!("thumbs/{item_id}.png");
    let abs_img = root.join(&rel_img);
    let abs_thumb = root.join(&rel_thumb);
    let write = |path: &Path, bytes: &[u8]| -> AppResult<()> {
        let tmp = path.with_extension("png.tmp");
        std::fs::write(&tmp, bytes)?;
        std::fs::rename(&tmp, path).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })?;
        Ok(())
    };
    if let Err(e) = write(&abs_img, &stored_img).and_then(|_| write(&abs_thumb, &stored_thumb)) {
        let _ = std::fs::remove_file(&abs_img);
        let _ = std::fs::remove_file(&abs_thumb);
        return Err(e);
    }
    Ok(vec![
        AssetFile {
            id: uuid::Uuid::new_v4().to_string(),
            role: "image",
            rel: rel_img,
            // 记录实际落盘字节，容量统计与磁盘事实一致（密文比明文多 28 字节头）。
            size: stored_img.len() as i64,
            width: Some(img.width as i64),
            height: Some(img.height as i64),
        },
        AssetFile {
            id: uuid::Uuid::new_v4().to_string(),
            role: "thumb",
            rel: rel_thumb,
            size: stored_thumb.len() as i64,
            width: Some(tw as i64),
            height: Some(th as i64),
        },
    ])
}

pub(crate) fn trim_utf8(mut s: String, max: usize) -> String {
    if s.len() <= max {
        return s;
    }
    let mut cut = max;
    while cut > 0 && !s.is_char_boundary(cut) {
        cut -= 1;
    }
    s.truncate(cut);
    s.push('…');
    s
}

pub(crate) fn normalize(payload: &CapturedContent) -> CapturedContent {
    let mut p = payload.clone();
    p.text = trim_utf8(p.text, MAX_TEXT_BYTES);
    // 采集侧只做长度截断，不改写 HTML 原文。
    // 预览安全由渲染层白名单保证（HtmlReader 不渲染主动内容、不发起任何资源请求），
    // 复制要还原用户原本复制到的格式；采集时的一次性正则清洗既不是可靠的安全边界，
    // 又会把原文改坏（Word/浏览器富文本的 <style> 块会被整段删除）。
    p.html = trim_utf8(p.html, MAX_HTML_BYTES);
    // 摘要只需要「可读文本视图」：用净化副本派生，避免 script/style 正文混进预览。
    let plain_html = engine::sanitize_html(&p.html);
    p.preview = engine::make_preview(
        &p.kind,
        &p.text,
        &plain_html,
        &p.file_paths,
        p.image.as_ref().map(|i| i.width),
        p.image.as_ref().map(|i| i.height),
    );
    p.byte_size = match p.kind.as_str() {
        KIND_IMAGE => p.image.as_ref().map(|i| i.png.len() as i64).unwrap_or(0),
        KIND_FILES => {
            let mut total: u64 = 0;
            for f in &p.file_paths {
                if let Ok(m) = std::fs::metadata(f) {
                    if m.is_file() {
                        total = total.saturating_add(m.len());
                    }
                }
            }
            total.min(i64::MAX as u64) as i64
        }
        _ => (p.text.len() + p.html.len()) as i64,
    };
    p
}

/// 应用名是否是可用于覆盖旧值的“已识别来源”。
/// 空串与 `unknown` 都表示没有识别到，不能覆盖可信来源。
pub(crate) fn source_app_is_known(app: &str) -> bool {
    let app = app.trim();
    !app.is_empty() && !app.eq_ignore_ascii_case("unknown")
}


