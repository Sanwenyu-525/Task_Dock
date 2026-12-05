//! 把「图片链接」保存到暂存架文件夹条目指向的真实目录。
//!
//! 为什么需要：浏览器拖 `<img>` 时经常只提供 HTML/URL，CDN 地址还可能没有
//! 扩展名（例如 ChatGPT 网页端生成图 `files.oaiusercontent.com/file-…`）。
//! 这类内容没有本地文件可复制。用户把图片拖到**暂存架根**时，下载后作为受管
//! 原图加入；拖到**文件夹卡片**时，复制进该真实目录。两者都是显式落点，不能
//! 在普通 URL 链接上隐式触发下载。
//!
//! 边界（fail closed）：
//! - 只接受 http/https 绝对 URL，且不允许 URL 内嵌账号密码；
//! - 目标目录先按 `normalize_target_dir` 校验（存在、是目录、不在暂存架内部），
//!   校验失败时不发任何网络请求；
//! - 20s 超时 / 最多 5 次重定向 / 单图 32 MiB 上限（下载底座见 `url_download`）；
//! - 只接受**魔数校验通过**的图片（PNG/JPEG/GIF/WebP/BMP/ICO/TIFF/AVIF/HEIC/HEIF）：
//!   不信任 Content-Type，也不把登录页/错误页当成图片保存；
//! - **SVG 默认拒绝**：SVG 是带脚本/外链能力的 XML，只检查 `<svg` 远不足以证明
//!   安全（`<foreignObject>`、`xlink:href`、内联事件都能绕过）；需要 SVG 时应在
//!   后续单独设计净化流程，本任务不提供「看起来像 SVG 就存下来」；
//! - 字节先落临时目录，再复用 `fsops::drop_paths`（同名自动重命名、路径占用
//!   校验与投递日志都沿用既有实现），无论成败都删除临时目录；
//! - 错误文案不拼接 URL：CDN 的签名参数不能进 Toast 或日志。

use std::path::Path;

use percent_encoding::percent_decode_str;

use crate::db::Db;
use crate::dragdrop::text::{filename_from_disposition, filename_hint};
use crate::error::{AppError, AppResult};
use crate::shelf::fsops::{self, DropReport};
use crate::shelf::url_download::{self, NAME_MAX_CHARS};

/// 单图上限：与常见聊天工具生成图对齐，避免把超大文件读进内存。
const MAX_BYTES: u64 = 32 * 1024 * 1024;
/// 图片边长/总像素上限：与智能剪贴板同一口径，防止解码炸弹。
const MAX_IMAGE_EDGE: u32 = 4096;
const MAX_IMAGE_PIXELS: u64 = 16_777_216;
/// 请求 `Accept`：按浏览器常见顺序声明图片类型（故意不含 SVG）。
const ACCEPT: &str = "image/avif,image/webp,image/apng,image/*,*/*;q=0.8";

/// 只允许 http/https 的绝对 URL；凭证不允许出现在 URL 里。
pub fn validate_image_url(raw: &str) -> AppResult<reqwest::Url> {
    url_download::validate_http_url(raw, "图片")
}

/// 看起来是 SVG（文本型 XML）吗？只用于给用户准确错误，不表示可保存。
///
/// 判定：开头 4 KiB 内出现 `<svg` 且不是 HTML 页面。真正的安全判定不是这个
/// 函数——`save_url_image` 对 SVG 一律拒绝。
fn looks_like_svg(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(4096)];
    let text = String::from_utf8_lossy(head).to_ascii_lowercase();
    !text.contains("<!doctype html") && !text.contains("<html") && text.contains("<svg")
}

/// 魔数嗅探：只认常见位图图片，返回值即落盘扩展名。
///
/// 不能用 Content-Type 代替：不少 CDN 返回 `application/octet-stream`，
/// 而登录页/错误页反而可能自称 `image/*`。
pub fn sniff_image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.starts_with(b"BM") {
        return Some("bmp");
    }
    if bytes.len() >= 22 && bytes.starts_with(&[0, 0, 1, 0]) && (bytes[4] != 0 || bytes[5] != 0) {
        return Some("ico");
    }
    if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        return Some("tif");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Some("avif");
        }
        if brand == b"heic" || brand == b"heix" || brand == b"hevc" || brand == b"hevx" {
            return Some("heic");
        }
        if brand == b"mif1" || brand == b"msf1" {
            return Some("heif");
        }
    }
    None
}

fn be16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_be_bytes([
        *bytes.get(offset)?,
        *bytes.get(offset + 1)?,
    ]))
}

fn be32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_be_bytes([
        *bytes.get(offset)?,
        *bytes.get(offset + 1)?,
        *bytes.get(offset + 2)?,
        *bytes.get(offset + 3)?,
    ]))
}

fn le16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes([
        *bytes.get(offset)?,
        *bytes.get(offset + 1)?,
    ]))
}

/// JPEG 尺寸：扫描 SOF 段，不解码整张图。
fn jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut i = 2usize;
    while i + 4 <= bytes.len() {
        if bytes[i] != 0xFF {
            i += 1;
            continue;
        }
        let marker = bytes[i + 1];
        // 无参数的填充/重启标记。
        if marker == 0x01 || (0xD0..=0xD9).contains(&marker) {
            i += 2;
            continue;
        }
        let len = be16(bytes, i + 2)? as usize;
        if len < 2 || i + 2 + len > bytes.len() {
            return None;
        }
        if matches!(
            marker,
            0xC0 | 0xC1
                | 0xC2
                | 0xC3
                | 0xC5
                | 0xC6
                | 0xC7
                | 0xC9
                | 0xCA
                | 0xCB
                | 0xCD
                | 0xCE
                | 0xCF
        ) {
            let h = be16(bytes, i + 5)? as u32;
            let w = be16(bytes, i + 7)? as u32;
            return (w > 0 && h > 0).then_some((w, h));
        }
        i += 2 + len;
    }
    None
}

/// WebP 尺寸：支持 VP8X / VP8 / VP8L 三种头。
fn webp_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 30 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return None;
    }
    match &bytes[12..16] {
        b"VP8X" => {
            let w = 1 + u32::from_le_bytes([bytes[24], bytes[25], bytes[26], 0]);
            let h = 1 + u32::from_le_bytes([bytes[27], bytes[28], bytes[29], 0]);
            Some((w, h))
        }
        b"VP8 " => {
            if bytes.len() < 30 || &bytes[23..26] != &[0x9D, 0x01, 0x2A] {
                return None;
            }
            let w = u32::from(le16(bytes, 26)? & 0x3FFF);
            let h = u32::from(le16(bytes, 28)? & 0x3FFF);
            Some((w, h))
        }
        b"VP8L" => {
            if bytes.len() < 25 || bytes[20] != 0x2F {
                return None;
            }
            let b0 = u32::from(bytes[21]);
            let b1 = u32::from(bytes[22]);
            let b2 = u32::from(bytes[23]);
            let b3 = u32::from(bytes[24]);
            let w = 1 + (b0 | ((b1 & 0x3F) << 8));
            let h = 1 + (((b1 >> 6) | (b2 << 2) | ((b3 & 0x0F) << 10)) & 0x3FFF);
            Some((w, h))
        }
        _ => None,
    }
}

/// BMP 尺寸（支持 12 字节 CORE 头与 40+ 字节 INFO 头）。
fn bmp_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(b"BM") || bytes.len() < 26 {
        return None;
    }
    let header = le32(bytes, 14)?;
    match header {
        12 => Some((u32::from(le16(bytes, 18)?), u32::from(le16(bytes, 20)?))),
        _ if header >= 40 => {
            let w = le32(bytes, 18)? as i32;
            let h = le32(bytes, 22)? as i32;
            (w > 0 && h != 0).then_some((w as u32, h.unsigned_abs()))
        }
        _ => None,
    }
}

fn le32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *bytes.get(offset)?,
        *bytes.get(offset + 1)?,
        *bytes.get(offset + 2)?,
        *bytes.get(offset + 3)?,
    ]))
}

/// ICO 尺寸：取目录里最大的一个（0 表示 256）。
fn ico_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 6 || &bytes[0..4] != &[0, 0, 1, 0] {
        return None;
    }
    let count = u32::from(le16(bytes, 4)?) as usize;
    if count == 0 || bytes.len() < 6 + count * 16 {
        return None;
    }
    let mut max_w = 0u32;
    let mut max_h = 0u32;
    for i in 0..count {
        let off = 6 + i * 16;
        let w = u32::from(*bytes.get(off)?);
        let h = u32::from(*bytes.get(off + 1)?);
        max_w = max_w.max(if w == 0 { 256 } else { w });
        max_h = max_h.max(if h == 0 { 256 } else { h });
    }
    Some((max_w, max_h))
}

/// TIFF 尺寸（读取第一个 IFD 的 ImageWidth/ImageLength 标签）。
fn tiff_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let le = bytes.starts_with(b"II*\0");
    if !le && !bytes.starts_with(b"MM\0*") {
        return None;
    }
    let read16 = |off: usize| -> Option<u16> {
        let raw = [*bytes.get(off)?, *bytes.get(off + 1)?];
        Some(if le {
            u16::from_le_bytes(raw)
        } else {
            u16::from_be_bytes(raw)
        })
    };
    let read32 = |off: usize| -> Option<u32> {
        let raw = [
            *bytes.get(off)?,
            *bytes.get(off + 1)?,
            *bytes.get(off + 2)?,
            *bytes.get(off + 3)?,
        ];
        Some(if le {
            u32::from_le_bytes(raw)
        } else {
            u32::from_be_bytes(raw)
        })
    };
    let ifd = read32(4)? as usize;
    let count = read16(ifd)? as usize;
    let mut width = None;
    let mut height = None;
    for i in 0..count {
        let entry = ifd + 2 + i * 12;
        let tag = read16(entry)?;
        let kind = read16(entry + 2)?;
        let n = read32(entry + 4)?;
        if n != 1 {
            continue;
        }
        let value = match kind {
            3 => u32::from(read16(entry + 8)?),
            4 => read32(entry + 8)?,
            _ => continue,
        };
        match tag {
            256 => width = Some(value),
            257 => height = Some(value),
            _ => {}
        }
    }
    Some((width?, height?))
}

/// 从图片字节读取真实尺寸，并做边长/总像素上限检查。
///
/// PNG 额外走一遍项目现有的完整解码（验证数据完整性并防止伪造尺寸头）；
/// 其它格式只做有界头部解析。AVIF/HEIC 结构复杂且项目没有对应解码器，
/// 下载侧明确拒绝，避免「只凭魔数就相信尺寸」。
fn image_dimensions(ext: &str, bytes: &[u8]) -> Result<(u32, u32), &'static str> {
    let dims = match ext {
        "png" => {
            let (w, h) = crate::clipboard::image::png_dimensions(bytes)
                .map_err(|_| "图片数据损坏或不是有效 PNG")?;
            if !within_limits(w, h) {
                return Err("图片尺寸超过上限（最多 4096×4096、1600 万像素）");
            }
            // 真实解码一遍：尺寸头可以伪造，解码失败就不能落盘。
            crate::clipboard::image::decode_png_rgba(bytes)
                .map_err(|_| "图片数据损坏，无法解码")?;
            (w, h)
        }
        "jpg" => jpeg_dimensions(bytes).ok_or("无法读取 JPEG 尺寸（文件可能已损坏）")?,
        "gif" => {
            let w = u32::from(le16(bytes, 6).ok_or("GIF 头部不完整")?);
            let h = u32::from(le16(bytes, 8).ok_or("GIF 头部不完整")?);
            (w, h)
        }
        "webp" => webp_dimensions(bytes).ok_or("无法读取 WebP 尺寸（文件可能已损坏）")?,
        "bmp" => bmp_dimensions(bytes).ok_or("无法读取 BMP 尺寸（文件可能已损坏）")?,
        "ico" => ico_dimensions(bytes).ok_or("无法读取 ICO 尺寸（文件可能已损坏）")?,
        "tif" => tiff_dimensions(bytes).ok_or("无法读取 TIFF 尺寸（文件可能已损坏）")?,
        "avif" | "heic" | "heif" => return Err("该图片格式暂不支持安全尺寸校验，已拒绝保存"),
        _ => return Err("不支持的图片格式"),
    };
    if dims.0 == 0 || dims.1 == 0 || !within_limits(dims.0, dims.1) {
        return Err("图片尺寸超过上限（最多 4096×4096、1600 万像素）");
    }
    Ok(dims)
}

fn within_limits(w: u32, h: u32) -> bool {
    w <= MAX_IMAGE_EDGE && h <= MAX_IMAGE_EDGE && u64::from(w) * u64::from(h) <= MAX_IMAGE_PIXELS
}

/// 去掉已知图片扩展名（不区分大小写），扩展名以实际字节为准。
fn strip_image_ext(name: &str) -> &str {
    let lower = name.to_ascii_lowercase();
    for ext in [
        "png", "jpg", "jpeg", "jpe", "jfif", "gif", "webp", "bmp", "ico", "tif", "tiff", "heic",
        "heif", "avif", "svg",
    ] {
        if lower.ends_with(&format!(".{ext}")) {
            return &name[..name.len() - ext.len() - 1];
        }
    }
    name
}

/// 由 URL 路径段生成安全文件名；扩展名一律取实际字节嗅探结果。
///
/// 只保留最后一段、替换 Windows 非法字符、去掉结尾点/空格，避免路径穿越
/// （`..`、分隔符都被消解为普通字符/下划线）。
pub fn file_name_for(raw_segment: Option<&str>, ext: &str) -> String {
    let raw = raw_segment
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("image");
    let stem = strip_image_ext(raw);
    let cleaned = url_download::sanitize_component(stem, NAME_MAX_CHARS);
    let stem = if cleaned.is_empty() {
        "image"
    } else {
        &cleaned
    };
    format!("{stem}.{ext}")
}

/// 由响应头 / 签名 URL / 最终 URL 末段选文件名，扩展名一律以真实字节为准。
///
/// 优先级：`Content-Disposition` > `rscd`/`response-content-disposition` >
/// 最终 URL 路径末段。所有来源都只提供**主干提示**，仍要经过 Windows
/// 安全清洗；不使用原始 URL 的 query 拼接文件名。
fn image_file_name(
    disposition: Option<&str>,
    final_url: &reqwest::Url,
    original_url: &reqwest::Url,
    ext: &str,
) -> String {
    let header = disposition.and_then(filename_from_disposition);
    let hint = header
        .or_else(|| filename_hint(final_url.as_str()))
        .or_else(|| filename_hint(original_url.as_str()));
    let fallback = final_url
        .path_segments()
        .and_then(|mut s| s.next_back())
        .filter(|s| !s.trim().is_empty())
        .map(|s| percent_decode_str(s).decode_utf8_lossy().to_string());
    let raw = hint.or(fallback);
    file_name_for(raw.as_deref(), ext)
}

/// 下载并校验图片，返回（真实字节、清洗后的文件名）。
///
/// 只做网络与内容安全边界；落盘目标由调用方决定：文件夹条目走
/// [`save_url_image`]，暂存架根走 [`add_url_image`]。
fn fetch_url_image(raw_url: &str) -> AppResult<(Vec<u8>, String)> {
    let url = validate_image_url(raw_url)?;
    let fetched = url_download::get(&url, ACCEPT, MAX_BYTES, "图片")?;
    // SVG 是带脚本/外链能力的 XML：只检查 `<svg` 不能证明安全，默认拒绝。
    // 必须在魔数之前判，才能给出「SVG 默认不保存」而不是笼统的「不是图片」。
    if looks_like_svg(&fetched.bytes) {
        return Err(AppError::Validation(
            "SVG 图片默认不允许保存（可能内嵌脚本或外部资源）".into(),
        ));
    }
    let ext = sniff_image_ext(&fetched.bytes).ok_or_else(|| {
        AppError::Validation("图片地址返回的不是可识别的图片（可能是登录页或错误页）".into())
    })?;
    // 魔数只证明「像什么」，解码/尺寸校验才证明「能不能安全保存」。
    image_dimensions(ext, &fetched.bytes).map_err(|reason| AppError::Validation(reason.into()))?;
    let name = image_file_name(
        fetched.content_disposition.as_deref(),
        &fetched.final_url,
        &url,
        ext,
    );
    Ok((fetched.bytes, name))
}

/// 把 `raw_url` 指向的图片保存进 `folder_path`。默认复制语义 + 同名自动重命名。
pub fn save_url_image(
    db: &Db,
    root: &Path,
    folder_path: &str,
    raw_url: &str,
) -> AppResult<DropReport> {
    // 先校验落点：目录不可用时不发网络请求，也不产生无主临时文件。
    let dir = fsops::normalize_target_dir(folder_path, root)?;
    let (bytes, name) = fetch_url_image(raw_url)?;
    url_download::commit_bytes(db, root, &dir, &name, &bytes, "img")
}

/// 把图片 URL 下载后作为**受管原图**加入暂存架根。
///
/// 与 [`save_url_image`] 的区别：后者只把字节复制到用户指定目录，不新增暂存架
/// 条目；这里走 `shelf::add_managed`，生成独立副本、缩略图与数据库行。用于
/// 「直接从浏览器把图片拖进暂存架」——不能退化成一条链接，也不能依赖页面
/// 临时目录或预览 DIB。
pub fn add_url_image(
    db: &Db,
    root: &Path,
    raw_url: &str,
    group_id: Option<&str>,
) -> AppResult<crate::shelf::ShelfItem> {
    let (bytes, name) = fetch_url_image(raw_url)?;
    let temp = std::env::temp_dir().join(format!("taskdock-url-image-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp)?;
    let file = temp.join(&name);
    std::fs::write(&file, &bytes)?;
    let result = crate::shelf::add_managed(db, root, &file.to_string_lossy(), "url", group_id);
    let _ = std::fs::remove_dir_all(&temp);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use uuid::Uuid;

    fn tiny_png() -> Vec<u8> {
        // 真实可解码的 PNG：尺寸校验会走完整解码，不能再只造魔数前缀。
        crate::clipboard::image::encode_png(&[255, 0, 0, 255, 0, 255, 0, 255], 2, 1)
            .expect("encode png")
    }

    /// 一次性本地 HTTP 服务：验证真实请求 → 落盘链路（不依赖外网）。
    fn serve(body: Vec<u8>, status: &'static str, content_type: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: {content_type}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });
        format!("http://{addr}/file-abc123")
    }

    struct Temp(std::path::PathBuf);
    impl Temp {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("td-url-image-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn dir(&self, name: &str) -> std::path::PathBuf {
            let p = self.0.join(name);
            std::fs::create_dir_all(&p).unwrap();
            p
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn 只接受_http_https_且拒绝内嵌凭证() {
        assert!(validate_image_url("https://files.oaiusercontent.com/file-a?se=1").is_ok());
        assert!(validate_image_url("http://cdn.example/a.png").is_ok());
        assert!(validate_image_url("file:///C:/a.png").is_err());
        assert!(validate_image_url("data:image/png;base64,AAA").is_err());
        assert!(validate_image_url("javascript:alert(1)").is_err());
        assert!(validate_image_url("https://user:pw@cdn.example/a.png").is_err());
        assert!(validate_image_url("not a url").is_err());
    }

    #[test]
    fn 魔数嗅探只认真实图片() {
        assert_eq!(sniff_image_ext(&tiny_png()), Some("png"));
        assert_eq!(sniff_image_ext(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(sniff_image_ext(b"GIF89a......"), Some("gif"));
        assert_eq!(sniff_image_ext(b"RIFF1234WEBPVP8 "), Some("webp"));
        assert_eq!(sniff_image_ext(b"BM123456"), Some("bmp"));
        assert_eq!(sniff_image_ext(b"....ftypavif"), Some("avif"));
        // 其它图片格式：与前端图片类型清单保持一致。
        let mut ico = vec![0u8, 0, 1, 0, 1, 0];
        ico.extend_from_slice(&[16, 0, 16, 0, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(sniff_image_ext(&ico), Some("ico"));
        assert_eq!(sniff_image_ext(b"II*\0...."), Some("tif"));
        assert_eq!(sniff_image_ext(b"MM\0*......"), Some("tif"));
        assert_eq!(sniff_image_ext(b"....ftypheic"), Some("heic"));
        assert_eq!(sniff_image_ext(b"....ftypmif1"), Some("heif"));
        // SVG 默认不保存：即便内容确实是 SVG，也不能当成可落盘图片。
        assert_eq!(
            sniff_image_ext(
                br#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>"#
            ),
            None
        );
        assert!(looks_like_svg(
            br#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>"#
        ));
        // 登录页/错误页/空响应一律拒绝，不冒充图片；HTML 里内联的图标也不算 SVG 文件。
        assert_eq!(sniff_image_ext(b"<!DOCTYPE html><html></html>"), None);
        assert_eq!(
            sniff_image_ext(b"<html><body><svg width=10></svg></body></html>"),
            None
        );
        assert_eq!(sniff_image_ext(b""), None);
    }

    #[test]
    fn 拖到暂存架根时新增受管图片而不是链接() {
        let tmp = Temp::new();
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();
        let url = serve(tiny_png(), "200 OK", "image/png");
        let item = add_url_image(&db, &root, &url, None).unwrap();
        assert_eq!(item.kind, crate::shelf::KIND_IMAGE);
        assert_eq!(item.storage_mode, "managed");
        assert!(item.content.is_none(), "不能退化成链接");
        let managed = item.managed_path.expect("受管副本路径");
        let on_disk = root.join(&managed);
        assert!(on_disk.is_file(), "受管副本应真实落盘: {managed}");
        assert!(on_disk.metadata().unwrap().len() > 0);
        let persisted = crate::shelf::get_item(&db, &item.id).unwrap();
        assert_eq!(persisted.kind, crate::shelf::KIND_IMAGE);
    }

    #[test]
    fn 拖到暂存架根时可指定分区与显式未分组() {
        let tmp = Temp::new();
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();

        // "none" 是显式未分组：落库为 NULL，而不是回退默认分区。
        let url = serve(tiny_png(), "200 OK", "image/png");
        let item = add_url_image(&db, &root, &url, Some("none")).unwrap();
        let persisted = crate::shelf::get_item(&db, &item.id).unwrap();
        assert_eq!(persisted.group_id, None, "none 必须解析为未分组");

        // 真实分区 ID 原样写入；默认分区同样由调用方显式传入。
        let url = serve(tiny_png(), "200 OK", "image/png");
        let item = add_url_image(&db, &root, &url, Some("shelf-default")).unwrap();
        let persisted = crate::shelf::get_item(&db, &item.id).unwrap();
        assert_eq!(persisted.group_id.as_deref(), Some("shelf-default"));
    }

    #[test]
    fn svg_响应默认拒绝而不是落盘() {
        let tmp = Temp::new();
        let folder = tmp.dir("out");
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();
        let body = br#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#.to_vec();
        let url = serve(body, "200 OK", "image/svg+xml");
        let err = save_url_image(&db, &root, &folder.to_string_lossy(), &url).unwrap_err();
        assert!(err.to_string().contains("SVG"), "{err}");
        assert!(
            folder.read_dir().unwrap().next().is_none(),
            "拒绝时不得留下任何文件"
        );
    }

    #[test]
    fn 文件名取_url_末段_扩展名以实际字节为准() {
        assert_eq!(file_name_for(Some("file-abc123"), "png"), "file-abc123.png");
        // URL 后缀与真实格式不一致时，以嗅探结果为准。
        assert_eq!(file_name_for(Some("cover.jpg"), "png"), "cover.png");
        assert_eq!(file_name_for(Some("photo.tiff"), "tif"), "photo.tif");
        assert_eq!(file_name_for(Some("avatar.jfif"), "jpg"), "avatar.jpg");
        assert_eq!(file_name_for(Some("icon.svg"), "svg"), "icon.svg");
        // 非法字符与路径穿越被消解，不产生目录层级。
        assert_eq!(
            file_name_for(Some("../..\\evil:name?"), "png"),
            ".._.._evil_name_.png"
        );
        assert_eq!(file_name_for(Some("   "), "png"), "image.png");
        assert_eq!(file_name_for(None, "jpg"), "image.jpg");
        assert_eq!(file_name_for(Some("..."), "png"), "image.png");
        // 超长主干预截断，扩展名仍在。
        let long = "a".repeat(200);
        let name = file_name_for(Some(&long), "png");
        assert_eq!(name.chars().count(), NAME_MAX_CHARS + 4);
        assert!(name.ends_with(".png"));
    }

    #[test]
    fn 文件名优先级依次为响应头_rscd_最终_url() {
        let ext = "webp";
        let original = reqwest::Url::parse(
            "https://files.oaiusercontent.com/file-abc?rscd=attachment%3B%20filename%3D原始名.webp&sig=x",
        )
        .unwrap();
        // 1) Content-Disposition 最权威。
        assert_eq!(
            image_file_name(
                Some("attachment; filename*=UTF-8''%E8%A7%86%E5%9B%BE.png"),
                &original,
                &original,
                ext
            ),
            "视图.webp",
            "扩展名必须改用真实字节嗅探结果"
        );
        // 2) 没有响应头时用签名 URL 的 rscd。
        assert_eq!(
            image_file_name(None, &original, &original, ext),
            "原始名.webp"
        );
        // 3) 都没有时用最终 URL 路径末段。
        let final_url = reqwest::Url::parse("https://cdn.example/final/封面.jpg").unwrap();
        assert_eq!(
            image_file_name(None, &final_url, &final_url, ext),
            "封面.webp"
        );
    }

    #[test]
    fn 图片尺寸与像素上限在执行解码前拦截() {
        // 1×1 合法 PNG。
        let png = tiny_png();
        assert_eq!(image_dimensions("png", &png).unwrap(), (2, 1));
        // 伪造超大 PNG 头：只改 IHDR 宽高，解码前就应按尺寸拒绝。
        let mut huge = png.clone();
        huge[16..20].copy_from_slice(&4097u32.to_be_bytes());
        assert!(image_dimensions("png", &huge).is_err());
        // AVIF/HEIC 没���安全解码器，下载侧明确拒绝。
        assert!(image_dimensions("avif", b"\0\0\0\x1cftypavif").is_err());
        assert!(image_dimensions("heic", b"\0\0\0\x1cftypheic").is_err());
        // 常见格式的头部尺寸解析。
        assert_eq!(
            image_dimensions("gif", b"GIF89a\x10\0\x10\0\0\0\0").unwrap(),
            (16, 16)
        );
        let mut bmp = vec![0u8; 40];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
        bmp[18..22].copy_from_slice(&32i32.to_le_bytes());
        bmp[22..26].copy_from_slice(&(-32i32).to_le_bytes());
        assert_eq!(image_dimensions("bmp", &bmp).unwrap(), (32, 32));
    }

    fn serve_with_disposition(body: Vec<u8>, disposition: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nContent-Disposition: {disposition}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });
        format!("http://{addr}/file-abc123")
    }

    #[test]
    fn 保存优先使用响应头文件名且扩展名按真实字节() {
        let tmp = Temp::new();
        let folder = tmp.dir("out");
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();
        let url = serve_with_disposition(
            tiny_png(),
            // HTTP 头只能承载 ASCII；中文名按 RFC 5987 编码，服务端不会发送原始 UTF-8。
            "attachment; filename*=UTF-8''%E7%BD%91%E9%A1%B5%E5%90%8D.jpg",
        );
        let report = save_url_image(&db, &root, &folder.to_string_lossy(), &url).unwrap();
        assert_eq!(report.success, 1, "{:?}", report.entries);
        assert!(
            folder.join("网页名.png").exists(),
            "响应头文件名优先，扩展名必须由 PNG 字节纠正"
        );
    }

    #[test]
    fn 下载图片按实际字节落盘_同名自动重命名不覆盖() {
        let tmp = Temp::new();
        let folder = tmp.dir("out");
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();
        let png = tiny_png();

        let url = serve(png.clone(), "200 OK", "image/png");
        let report = save_url_image(&db, &root, &folder.to_string_lossy(), &url).unwrap();
        assert_eq!(report.success, 1, "{:?}", report.entries);
        let saved = folder.join("file-abc123.png");
        assert_eq!(std::fs::read(&saved).unwrap(), png);

        // 同一 URL 再保存一次：不覆盖已有文件，按投递语义生成 (1)。
        let url2 = serve(png.clone(), "200 OK", "image/png");
        let report = save_url_image(&db, &root, &folder.to_string_lossy(), &url2).unwrap();
        assert_eq!(report.success, 1, "{:?}", report.entries);
        assert_eq!(std::fs::read(&saved).unwrap(), png);
        assert_eq!(
            std::fs::read(folder.join("file-abc123 (1).png")).unwrap(),
            png
        );
    }

    #[test]
    fn 非图片响应与错误状态都不落盘() {
        let tmp = Temp::new();
        let folder = tmp.dir("out");
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();

        let login = serve(b"<html>login</html>".to_vec(), "200 OK", "text/html");
        let err = save_url_image(&db, &root, &folder.to_string_lossy(), &login).unwrap_err();
        assert!(err.to_string().contains("不是可识别的图片"), "{err}");

        let missing = serve(Vec::new(), "404 Not Found", "text/plain");
        let err = save_url_image(&db, &root, &folder.to_string_lossy(), &missing).unwrap_err();
        assert!(err.to_string().contains("HTTP 404"), "{err}");

        assert!(
            folder.read_dir().unwrap().next().is_none(),
            "失败时不得留下任何文件"
        );
    }

    #[test]
    fn 目标目录不可用时不发网络请求() {
        let tmp = Temp::new();
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();
        let missing_dir = tmp.0.join("gone");
        let err = save_url_image(
            &db,
            &root,
            &missing_dir.to_string_lossy(),
            "http://127.0.0.1:1/never.png",
        )
        .unwrap_err();
        // 目录校验在下载之前，错误应是「目标目录不可用」而不是网络失败。
        assert!(!err.to_string().contains("网络"), "{err}");
    }
}
