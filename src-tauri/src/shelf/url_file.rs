//! 把「明确指向文件的网页链接」保存到真实目录。
//!
//! 场景：从浏览器拖一个 `…/report.pdf`、`…/pkg.zip` 到文件夹卡片 / 文件窗格。
//! 浏览器只给 URL，没有本地文件；用户显式把它拖进目录就是「下载这个文件」。
//!
//! 与图片下载（`url_image`）的区别：
//! - 不做魔数嗅探：文档/压缩包/音视频格式太杂，嗅探不可靠；
//! - 但必须**明确是文件**：URL 后缀或 `Content-Disposition` 给出的文件名要落在
//!   `dragdrop::text::is_download_ext` 清单里（html/php 等网页后缀不在清单内）；
//! - 源站返回 HTML（登录页/错误页/跳转页）一律拒绝，避免把网页存成 .pdf；
//! - 单文件 128 MiB 上限（下载底座见 `url_download`）。

use std::path::Path;

use percent_encoding::percent_decode_str;

use crate::db::Db;
use crate::dragdrop::text::{filename_from_disposition, is_download_ext};
use crate::error::{AppError, AppResult};
use crate::shelf::fsops::{self, DropReport};
use crate::shelf::url_download::{self, NAME_MAX_CHARS};

/// 单文件上限：文档/压缩包比图片大，但仍要有界，避免把小盘写满。
const MAX_BYTES: u64 = 128 * 1024 * 1024;
const ACCEPT: &str = "*/*";

/// 把 `raw_url` 指向的文件保存进 `folder_path`。复制语义 + 同名自动重命名。
pub fn save_url_file(
    db: &Db,
    root: &Path,
    folder_path: &str,
    raw_url: &str,
) -> AppResult<DropReport> {
    // 先校验落点：目录不可用时不发网络请求，也不产生无主临时文件。
    let dir = fsops::normalize_target_dir(folder_path, root)?;
    let url = url_download::validate_http_url(raw_url, "文件")?;
    let fetched = url_download::get(&url, ACCEPT, MAX_BYTES, "文件")?;

    // 源站返回网页：登录页、错误页、短链跳转页都会走到这里。存下来只会得到
    // 一个后缀骗人的坏文件，直接失败并说明原因。
    if looks_like_html_page(fetched.content_type.as_deref(), &fetched.bytes) {
        return Err(AppError::Validation(
            "该地址返回的是网页而不是文件（可能需要登录，或链接已失效）".into(),
        ));
    }

    let from_header = fetched
        .content_disposition
        .as_deref()
        .and_then(disposition_file_name);
    let from_url = url_segment(&fetched.final_url);
    // Content-Disposition 更权威（带原始文件名）；但它可能只是一个没有扩展名的
    // 展示名，此时退回 URL 末段。
    let name = match from_header.as_deref().and_then(build_file_name) {
        Some(name) => name,
        None => from_url
            .as_deref()
            .and_then(build_file_name)
            .ok_or_else(|| {
                AppError::Validation(
                    "无法确认下载文件的类型（地址里没有可识别的文件扩展名）".into(),
                )
            })?,
    };
    url_download::commit_bytes(db, root, &dir, &name, &fetched.bytes, "file")
}

/// 只看响应头与开头若干字节，判断「这是一张网页」。
fn looks_like_html_page(content_type: Option<&str>, bytes: &[u8]) -> bool {
    if let Some(ct) = content_type {
        let ct = ct.trim().to_ascii_lowercase();
        if ct.starts_with("text/html") || ct.starts_with("application/xhtml") {
            return true;
        }
    }
    let head = &bytes[..bytes.len().min(512)];
    let text = String::from_utf8_lossy(head);
    let text = text.trim_start().to_ascii_lowercase();
    text.starts_with("<!doctype html") || text.starts_with("<html")
}

/// URL 末段（百分号解码后）；空段/仅 `/` 视为没有文件名。
fn url_segment(url: &reqwest::Url) -> Option<String> {
    let raw = url.path_segments().and_then(|mut s| s.next_back())?;
    if raw.trim().is_empty() {
        return None;
    }
    Some(
        percent_decode_str(raw)
            .decode_utf8_lossy()
            .trim()
            .to_string(),
    )
}

/// 从 `Content-Disposition` 取文件名（优先 RFC 5987 的 `filename*`）。
///
/// 实现已收敛到 `dragdrop::text`：分类层解析签名 URL 的 `rscd` 时用的是同一套
/// 语义，避免「识别用一份规则、落盘用另一份规则」。
fn disposition_file_name(header: &str) -> Option<String> {
    filename_from_disposition(header)
}

/// 组装安全文件名：扩展名必须在下载清单内，主干交给公共清洗（防路径穿越）。
fn build_file_name(raw: &str) -> Option<String> {
    let base = url_download::basename(raw);
    let (stem, ext) = base.rsplit_once('.')?;
    if ext.len() > 8 || !is_download_ext(ext) {
        return None;
    }
    let ext = ext.to_ascii_lowercase();
    let stem = url_download::sanitize_component(stem, NAME_MAX_CHARS);
    let stem = if stem.is_empty() { "download" } else { &stem };
    Some(format!("{stem}.{ext}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// 一次性本地 HTTP 服务：验证真实请求 → 落盘链路（不依赖外网）。
    fn serve(
        body: Vec<u8>,
        status: &'static str,
        content_type: &'static str,
        extra: &'static str,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: {content_type}\r\n{extra}Connection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });
        format!("http://{addr}/file-abc123")
    }

    /// 带真实路径的本地服务：文件名由 path 决定，便于验证「按 URL 末段命名」。
    fn serve_path(
        path: &'static str,
        body: Vec<u8>,
        content_type: &'static str,
        extra: &'static str,
    ) -> String {
        serve_status(path, "200 OK", body, content_type, extra)
    }

    fn serve_status(
        path: &'static str,
        status: &'static str,
        body: Vec<u8>,
        content_type: &'static str,
        extra: &'static str,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: {content_type}\r\n{extra}Connection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });
        format!("http://{addr}{path}")
    }

    fn pdf_bytes() -> Vec<u8> {
        let mut v = b"%PDF-1.7\n".to_vec();
        v.extend_from_slice(&[0u8; 64]);
        v
    }

    struct Temp(std::path::PathBuf);
    impl Temp {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("td-url-file-{}", uuid::Uuid::new_v4()));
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
    fn 按_url_末段命名并写入目标目录() {
        let tmp = Temp::new();
        let out = tmp.dir("out");
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();
        let body = pdf_bytes();

        let url = serve_path("/docs/季度报告.pdf", body.clone(), "application/pdf", "");
        let report = save_url_file(&db, &root, &out.to_string_lossy(), &url).unwrap();
        assert_eq!(report.success, 1, "{:?}", report.entries);

        let saved = out.join("季度报告.pdf");
        assert_eq!(std::fs::read(&saved).unwrap(), body, "落盘内容必须与源一致");
        assert_eq!(report.target_path, out.to_string_lossy());

        // 再存一次：不覆盖，按投递语义生成 (1)。
        let url2 = serve_path("/docs/季度报告.pdf", body.clone(), "application/pdf", "");
        let report = save_url_file(&db, &root, &out.to_string_lossy(), &url2).unwrap();
        assert_eq!(report.success, 1, "{:?}", report.entries);
        assert_eq!(std::fs::read(&saved).unwrap(), body);
        assert_eq!(std::fs::read(out.join("季度报告 (1).pdf")).unwrap(), body);
    }

    #[test]
    fn 优先使用_content_disposition_的文件名() {
        let tmp = Temp::new();
        let out = tmp.dir("out");
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();
        let body = b"PK\x03\x04zip".to_vec();

        // RFC 5987：服务端给的是中文名，URL 末段只是 download/12345。
        let url = serve_path(
            "/download/12345",
            body.clone(),
            "application/zip",
            "Content-Disposition: attachment; filename*=UTF-8''%E8%B5%84%E6%96%99.zip\r\n",
        );
        let report = save_url_file(&db, &root, &out.to_string_lossy(), &url).unwrap();
        assert_eq!(report.success, 1, "{:?}", report.entries);
        assert_eq!(std::fs::read(out.join("资料.zip")).unwrap(), body);

        // 普通 filename="..."：引号与路径分隔符都要被消解，不能写出目录。
        let url = serve_path(
            "/download/999",
            body.clone(),
            "application/zip",
            "Content-Disposition: attachment; filename=\"..\\\\..\\\\evil.zip\"\r\n",
        );
        let report = save_url_file(&db, &root, &out.to_string_lossy(), &url).unwrap();
        assert_eq!(report.success, 1, "{:?}", report.entries);
        assert!(
            out.join("evil.zip").exists(),
            "只取文件名末段，绝不写到上级目录"
        );
    }

    #[test]
    fn 网页响应与非文件后缀都不落盘() {
        let tmp = Temp::new();
        let out = tmp.dir("out");
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();

        // 登录页：即便链接后缀是 .pdf，也不能把 HTML 存成 PDF。
        let login = serve_path(
            "/report.pdf",
            b"<!DOCTYPE html><html>login</html>".to_vec(),
            "text/html",
            "",
        );
        let err = save_url_file(&db, &root, &out.to_string_lossy(), &login).unwrap_err();
        assert!(err.to_string().contains("网页而不是文件"), "{err}");

        // 404。
        let missing = serve_status("/a.zip", "404 Not Found", Vec::new(), "text/plain", "");
        let err = save_url_file(&db, &root, &out.to_string_lossy(), &missing).unwrap_err();
        assert!(err.to_string().contains("HTTP"), "{err}");

        // 动态地址没有文件后缀，也不给 Content-Disposition：明确拒绝而不是猜。
        let dynamic = serve_path(
            "/download?id=1",
            b"data".to_vec(),
            "application/octet-stream",
            "",
        );
        let err = save_url_file(&db, &root, &out.to_string_lossy(), &dynamic).unwrap_err();
        assert!(err.to_string().contains("文件扩展名"), "{err}");

        assert!(
            out.read_dir().unwrap().next().is_none(),
            "失败时不得留下任何文件"
        );
    }

    #[test]
    fn 目标目录不可用时不发网络请求() {
        let tmp = Temp::new();
        let root = tmp.dir("shelf");
        let db = Db::open_in_memory().unwrap();
        let missing = tmp.0.join("gone");
        let err = save_url_file(
            &db,
            &root,
            &missing.to_string_lossy(),
            "http://127.0.0.1:1/never.pdf",
        )
        .unwrap_err();
        assert!(!err.to_string().contains("网络"), "{err}");
    }

    #[test]
    fn 文件名解析只认清单内的扩展名() {
        assert_eq!(build_file_name("report.PDF").as_deref(), Some("report.pdf"));
        assert_eq!(
            build_file_name("C:\\Users\\me\\报告.docx").as_deref(),
            Some("报告.docx")
        );
        assert_eq!(
            build_file_name("archive.tar.gz").as_deref(),
            Some("archive.tar.gz")
        );
        assert_eq!(build_file_name("page.html"), None);
        assert_eq!(build_file_name("download.php?id=1"), None);
        assert_eq!(build_file_name("no-ext"), None);
        // 超长主干被截断，扩展名必须保留。
        let long = format!("{}.pdf", "a".repeat(200));
        let name = build_file_name(&long).unwrap();
        assert_eq!(name.chars().count(), NAME_MAX_CHARS + 4);
        assert!(name.ends_with(".pdf"));
    }
}
