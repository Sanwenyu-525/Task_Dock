//! 拖入诊断（安全、有界、默认关闭）。
//!
//! 目的：给「Windows 实机 OLE 验收」留下可复核的结构性事实——来源到底给了
//! 哪些格式、每个格式接受什么介质（TYMED）、HTML/URI 的形态、分类结论与
//! 稳定错误码。它回答的是「系统给了什么」，不回答「用户内容是什么」。
//!
//! 隐私边界（硬约束）：
//! - 不记录完整 URL（含 query/签名）、Cookie、图片字节、正文或本地绝对路径；
//! - URI 只留 scheme / host / 路径段数 / 末段扩展名；
//! - 格式名最多 64 条、每条最多 64 字符；HTML 只扫描前 4 KiB 找 `<img src>`；
//! - 默认不落盘：只有 `TASKDOCK_DRAG_OBSERVE=1` 时才写
//!   `<数据目录>/drag-observe.jsonl`，且单文件上限 2 MiB（超出则轮换重写）。
//!
//! 为什么不做成诊断中心事件：诊断中心的 metadata 有白名单（见
//! `diagnostics::privacy`），塞进这些结构性字段要么放宽白名单、要么被清洗掉；
//! 验收需要的是原始事实，独立 JSONL 更直接，也不会污染用户可见的诊断流。

use std::io::Write;
use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::dragdrop::classify::{Classification, DragFacts};

/// 单个格式 + 它接受的 TYMED 位掩码。
#[derive(Debug, Clone, Serialize)]
pub struct ObservedFormat {
    pub name: String,
    pub tymed: Vec<&'static str>,
}

/// 一次 Drop 的结构性观测（不含任何用户内容）。
#[derive(Debug, Clone, Default, Serialize)]
pub struct DragObservation {
    pub at: String,
    pub formats: Vec<ObservedFormat>,
    pub html_present: bool,
    pub html_has_img: bool,
    pub html_img_scheme: Option<String>,
    pub uri_scheme: Option<String>,
    pub uri_host: Option<String>,
    pub uri_path_segments: usize,
    pub uri_last_ext: Option<String>,
    pub text_chars: usize,
    pub file_descriptor_count: usize,
    pub has_ansi_file_descriptor: bool,
    pub has_png_bytes: bool,
    pub has_dib: bool,
    pub kind: &'static str,
    pub is_image: bool,
    pub is_file: bool,
    pub result_code: Option<&'static str>,
}

/// TYMED 位掩码 → 可读介质名（`windows` 的常量值，保持与 Win32 一致）。
pub fn medium_names(mask: u32) -> Vec<&'static str> {
    let mut out = Vec::new();
    for (bit, name) in [
        (0x1, "HGLOBAL"),
        (0x2, "FILE"),
        (0x4, "ISTREAM"),
        (0x8, "ISTORAGE"),
        (0x10, "GDI"),
        (0x20, "MFPICT"),
        (0x40, "ENHMF"),
    ] {
        if mask & bit != 0 {
            out.push(name);
        }
    }
    if out.is_empty() {
        out.push("UNKNOWN");
    }
    out
}

/// 从 HTML 里取 `<img src>` 的 scheme（只看前 4 KiB，不读正文）。
fn html_img_scheme(html: &str) -> (bool, Option<String>) {
    let head: String = html.chars().take(4096).collect();
    let lower = head.to_ascii_lowercase();
    let Some(img) = lower.find("<img") else {
        return (false, None);
    };
    let rest = &head[img..];
    let lower_rest = &lower[img..];
    let Some(src) = lower_rest.find("src=") else {
        return (true, None);
    };
    let value = rest[src + 4..].trim_start();
    let value = value
        .strip_prefix('"')
        .or_else(|| value.strip_prefix('\''))
        .unwrap_or(value);
    let end = value
        .find(['"', '\'', '>', ' ', '\t', '\n'])
        .unwrap_or(value.len());
    (true, scheme_of(&value[..end]))
}

/// scheme 归类：只保留类别，不保留地址本身。
fn scheme_of(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    for scheme in ["https://", "http://", "blob:", "data:", "file:", "ftp://"] {
        if lower.starts_with(scheme) {
            return Some(scheme.trim_end_matches("://").trim_end_matches(':').to_string());
        }
    }
    if trimmed.is_empty() {
        return None;
    }
    Some("other".into())
}

/// 解析 URI 的结构性事实：scheme / host / 路径段数 / 末段扩展名。
fn uri_facts(raw: &str) -> (Option<String>, Option<String>, usize, Option<String>) {
    let first = raw.lines().map(str::trim).find(|l| !l.is_empty());
    let Some(line) = first else {
        return (None, None, 0, None);
    };
    let scheme = scheme_of(line);
    if scheme.as_deref() != Some("http") && scheme.as_deref() != Some("https") {
        return (scheme, None, 0, None);
    }
    let after = line.splitn(2, "://").nth(1).unwrap_or("");
    let (host_part, path_part) = after.split_once('/').unwrap_or((after, ""));
    let host = host_part.split('@').next_back().unwrap_or(host_part);
    let host = host.split(':').next().unwrap_or(host).trim();
    let path = path_part.split(['?', '#']).next().unwrap_or("");
    let segments = path.split('/').filter(|s| !s.is_empty()).count();
    let ext = path
        .rsplit('/')
        .next()
        .and_then(|last| last.rsplit_once('.'))
        .map(|(_, e)| e.to_ascii_lowercase())
        .filter(|e| e.len() <= 8 && !e.contains('/'));
    let host = (!host.is_empty()).then(|| host.to_string());
    (scheme, host, segments, ext)
}

fn kind_label(class: &Classification) -> (&'static str, bool, bool) {
    match class {
        Classification::LocalFiles { .. } => ("local-files", false, false),
        Classification::VirtualFiles { .. } => ("virtual-files", false, false),
        Classification::Image(_) => ("image", true, false),
        Classification::Url {
            is_image, is_file, ..
        } => ("url", *is_image, *is_file),
        Classification::Html { .. } => ("html", false, false),
        Classification::Text(_) => ("text", false, false),
        Classification::Mixed { .. } => ("mixed", false, false),
        Classification::Unsupported { .. } => ("unsupported", false, false),
    }
}

/// 构造这次 Drop 的观测（不做 IO，调用方可决定是否落盘）。
pub fn build(
    facts: &DragFacts,
    class: &Classification,
    mediums: Vec<(String, u32)>,
    at: String,
) -> DragObservation {
    let (kind, is_image, is_file) = kind_label(class);
    let (html_has_img, html_img_scheme) = facts
        .html
        .as_deref()
        .map(html_img_scheme)
        .unwrap_or((false, None));
    let (uri_scheme, uri_host, uri_path_segments, uri_last_ext) =
        uri_facts(facts.url.as_deref().unwrap_or_default());
    DragObservation {
        at,
        formats: mediums
            .into_iter()
            .take(64)
            .map(|(name, mask)| ObservedFormat {
                name: name.chars().take(64).collect(),
                tymed: medium_names(mask),
            })
            .collect(),
        html_present: facts.html.is_some(),
        html_has_img,
        html_img_scheme,
        uri_scheme,
        uri_host,
        uri_path_segments,
        uri_last_ext,
        text_chars: facts
            .text
            .as_deref()
            .map(|t| t.chars().count())
            .unwrap_or(0),
        file_descriptor_count: facts.file_descriptor_count,
        has_ansi_file_descriptor: facts.has_ansi_file_descriptor,
        has_png_bytes: facts.has_png_bytes,
        has_dib: facts.has_dib,
        kind,
        is_image,
        is_file,
        result_code: match class {
            Classification::Unsupported { code, .. } => Some(*code),
            _ => None,
        },
    }
}

/// 是否开启结构性观测（只认精确值 `1`，避免误把任意非空值当成开启）。
pub fn enabled() -> bool {
    std::env::var("TASKDOCK_DRAG_OBSERVE").map(|v| v == "1").unwrap_or(false)
}

fn data_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("TASK_DOCK_DATA_DIR") {
        if !dir.is_empty() {
            return Some(PathBuf::from(dir));
        }
    }
    app.path().app_data_dir().ok()
}

/// 落盘（仅 `TASKDOCK_DRAG_OBSERVE=1`）。失败静默：诊断不能影响拖放本身。
pub fn record(app: &AppHandle, observation: &DragObservation) {
    let enabled = std::env::var("TASKDOCK_DRAG_OBSERVE").map(|v| v == "1").unwrap_or(false);
    if !enabled {
        return;
    }
    let Some(dir) = data_dir(app) else {
        return;
    };
    let path = dir.join("drag-observe.jsonl");
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > 2 * 1024 * 1024 {
            // 轮换：只保留本次会话的新记录，不让诊断文件无限增长。
            let _ = std::fs::remove_file(&path);
        }
    }
    let Ok(line) = serde_json::to_string(observation) else {
        return;
    };
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(file, "{line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dragdrop::classify::ImageSource;
    use crate::dragdrop::codes;

    fn facts() -> DragFacts {
        DragFacts::default()
    }

    #[test]
    fn 观测只保留结构不保留地址与正文() {
        let mut f = facts();
        f.html = Some(
            r#"<img src="https://files.oaiusercontent.com/file-abc?se=2026&amp;sig=secret">正文"#
                .into(),
        );
        f.url = Some(
            "https://files.oaiusercontent.com/file-abc123?se=2026-01-01&sig=secret\nhttps://other/x"
                .into(),
        );
        f.text = Some("一段不该落盘的正文".into());
        let class = Classification::Url {
            url: "https://files.oaiusercontent.com/file-abc123?se=2026-01-01&sig=secret".into(),
            is_image: true,
            is_file: false,
        };
        let obs = build(
            &f,
            &class,
            vec![("HTML Format".into(), 0x1), ("PNG".into(), 0x1 | 0x4)],
            "2026-11-25T10:00:00+08:00".into(),
        );
        let json = serde_json::to_string(&obs).unwrap();
        assert!(!json.contains("sig=secret"), "签名查询串不得进入观测");
        assert!(!json.contains("正文"), "正文不得进入观测");
        assert!(!json.contains("file-abc123"), "文件路径段不得进入观测");
        assert_eq!(obs.uri_scheme.as_deref(), Some("https"));
        assert_eq!(obs.uri_host.as_deref(), Some("files.oaiusercontent.com"));
        assert_eq!(obs.uri_path_segments, 1);
        assert_eq!(obs.uri_last_ext, None);
        assert!(obs.html_has_img);
        assert_eq!(obs.html_img_scheme.as_deref(), Some("https"));
        assert_eq!(obs.text_chars, 9);
        assert_eq!(obs.formats[1].tymed, vec!["HGLOBAL", "ISTREAM"]);
        assert_eq!(obs.kind, "url");
        assert!(obs.is_image);
    }

    #[test]
    fn 观测记录分类错误码而不记录说明() {
        let class = Classification::Unsupported {
            reason: "包含敏感内容".into(),
            code: codes::DRAG_FORMAT_UNSUPPORTED,
        };
        let obs = build(&facts(), &class, Vec::new(), "t".into());
        assert_eq!(obs.kind, "unsupported");
        assert_eq!(obs.result_code, Some(codes::DRAG_FORMAT_UNSUPPORTED));
        let json = serde_json::to_string(&obs).unwrap();
        assert!(!json.contains("敏感"), "错误说明可能含来源内容，不落盘");
    }

    #[test]
    fn 介质位掩码可读化() {
        assert_eq!(medium_names(0x1), vec!["HGLOBAL"]);
        assert_eq!(medium_names(0x4 | 0x2), vec!["FILE", "ISTREAM"]);
        assert_eq!(medium_names(0), vec!["UNKNOWN"]);
    }

    #[test]
    fn 非_http_scheme_不解析主机() {
        assert_eq!(
            uri_facts("blob:https://chat.example/9f1"),
            (Some("blob".into()), None, 0, None)
        );
    }

    #[test]
    fn 图片分类标记图片但不标记文件() {
        let obs = build(&facts(), &Classification::Image(ImageSource::Png), Vec::new(), "t".into());
        assert_eq!(obs.kind, "image");
        assert!(obs.is_image);
        assert!(!obs.is_file);
    }
}
