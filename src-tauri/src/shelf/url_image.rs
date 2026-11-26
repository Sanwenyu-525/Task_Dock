//! 把「图片链接」保存到暂存架文件夹条目指向的真实目录。
//!
//! 为什么需要：浏览器拖 `<img>` 时经常只提供 HTML/URL，CDN 地址还可能没有
//! 扩展名（例如 ChatGPT 网页端生成图 `files.oaiusercontent.com/file-…`）。
//! 这类内容没有本地文件可复制，只有在用户**显式**把图片拖到文件夹卡片时，
//! 才按 URL 取回字节并落盘；拖进暂存架仍按既有规则保存为链接（不隐式下载）。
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

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::shelf::fsops::{self, DropReport};
use crate::shelf::url_download::{self, NAME_MAX_CHARS};

/// 单图上限：与常见聊天工具生成图对齐，避免把超大文件读进内存。
const MAX_BYTES: u64 = 32 * 1024 * 1024;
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
    let stem = if cleaned.is_empty() { "image" } else { &cleaned };
    format!("{stem}.{ext}")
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

    let segment = url.path_segments().and_then(|mut s| s.next_back());
    let name = file_name_for(segment, ext);
    url_download::commit_bytes(db, root, &dir, &name, &fetched.bytes, "img")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use uuid::Uuid;
    use std::net::TcpListener;

    fn tiny_png() -> Vec<u8> {
        // 只需要魔数前缀，本模块不做解码。
        let mut v = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        v.extend_from_slice(&[0, 0, 0, 13]);
        v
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
        assert_eq!(
            file_name_for(Some("file-abc123"), "png"),
            "file-abc123.png"
        );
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
