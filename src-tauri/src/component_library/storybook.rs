//! 用户已有 Storybook 的只读接入。
//!
//! 安全边界：
//! - 只接受 loopback（localhost / 127.0.0.1 / [::1]）；
//! - 不跟随重定向，5 秒超时，响应体上限 4 MiB；
//! - 只解析 `index.json` 的 Story 元数据，不执行任何脚本；
//! - Story 在独立 `WebviewWindow` 中打开，窗口 label 不在 capabilities 清单，
//!   因此没有主窗口的 Tauri 权限。

use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::error::{AppError, AppResult};

const INDEX_MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_STORIES: usize = 10_000;
const PREVIEW_LABEL: &str = "component-storybook-preview";
const PREVIEW_TITLE: &str = "Task Dock · Storybook 预览";

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorybookStory {
    pub id: String,
    pub title: String,
    pub name: String,
    pub import_path: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StorybookIndexResult {
    pub base_url: String,
    pub story_count: usize,
    pub stories: Vec<StorybookStory>,
}

#[derive(Debug, Deserialize)]
struct RawIndex {
    #[serde(default)]
    entries: HashMap<String, RawEntry>,
}

#[derive(Debug, Deserialize)]
struct RawEntry {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default, rename = "importPath")]
    import_path: Option<String>,
    #[serde(default, rename = "type")]
    kind: Option<String>,
}

/// 校验并规范化用户输入的 Storybook Base URL。
pub(crate) fn parse_storybook_base(raw: &str) -> Result<reqwest::Url, AppError> {
    let text = raw.trim();
    if text.is_empty() {
        return Err(AppError::Validation("Storybook 地址不能为空".into()));
    }
    if text.len() > 2048 {
        return Err(AppError::Validation("Storybook 地址过长".into()));
    }
    if text.split('/').any(|segment| segment == "..") {
        return Err(AppError::Validation("地址路径不能包含 ..".into()));
    }
    let mut url = reqwest::Url::parse(text)
        .map_err(|_| AppError::Validation("Storybook 地址不是合法 URL".into()))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::Validation("只允许 http/https 地址".into()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::Validation("地址不能包含用户名或密码".into()));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(AppError::Validation("地址不能包含查询参数或片段".into()));
    }
    let host = url.host_str().unwrap_or_default();
    let loopback = matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]");
    if !loopback {
        return Err(AppError::Validation(
            "只允许本机 Storybook（localhost / 127.0.0.1 / [::1]）".into(),
        ));
    }
    if url.path().contains("..") {
        return Err(AppError::Validation("地址路径不能包含 ..".into()));
    }
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    Ok(url)
}

fn index_url(base: &reqwest::Url) -> AppResult<reqwest::Url> {
    base.join("index.json")
        .map_err(|_| AppError::Validation("无法拼接 index.json 地址".into()))
}

fn probe_blocking(raw: &str) -> AppResult<StorybookIndexResult> {
    let base = parse_storybook_base(raw)?;
    let base_text = base.as_str().trim_end_matches('/').to_string();
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| AppError::Unavailable(format!("HTTP 客户端初始化失败：{error}")))?;

    let response = client
        .get(index_url(&base)?)
        .send()
        .map_err(|error| AppError::Unavailable(format!("无法连接 Storybook：{error}")))?;
    if !response.status().is_success() {
        return Err(AppError::Unavailable(format!(
            "Storybook 返回 HTTP {}",
            response.status().as_u16()
        )));
    }
    if let Some(length) = response.content_length() {
        if length as usize > INDEX_MAX_BYTES {
            return Err(AppError::Validation(
                "index.json 超过 4 MiB，已拒绝读取".into(),
            ));
        }
    }
    let bytes = response
        .bytes()
        .map_err(|error| AppError::Unavailable(format!("读取 index.json 失败：{error}")))?;
    if bytes.len() > INDEX_MAX_BYTES {
        return Err(AppError::Validation(
            "index.json 超过 4 MiB，已拒绝读取".into(),
        ));
    }
    let index: RawIndex = serde_json::from_slice(&bytes).map_err(|error| {
        AppError::Validation(format!("index.json 不是合法的 Storybook v2 索引：{error}"))
    })?;

    let mut stories: Vec<StorybookStory> = index
        .entries
        .into_iter()
        .filter_map(|(id, entry)| {
            let kind = entry.kind.unwrap_or_default();
            if kind != "story" {
                return None;
            }
            if id.trim().is_empty() {
                return None;
            }
            Some(StorybookStory {
                id,
                title: entry.title.unwrap_or_default(),
                name: entry.name.unwrap_or_default(),
                import_path: entry.import_path.unwrap_or_default(),
            })
        })
        .collect();
    stories.sort_by(|a, b| {
        a.title
            .to_lowercase()
            .cmp(&b.title.to_lowercase())
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then(a.id.cmp(&b.id))
    });
    stories.truncate(MAX_STORIES);
    if stories.is_empty() {
        return Err(AppError::NotFound(
            "已连接 Storybook，但 index.json 中没有 Story".into(),
        ));
    }
    Ok(StorybookIndexResult {
        base_url: base_text,
        story_count: stories.len(),
        stories,
    })
}

fn validate_story_id(story_id: &str) -> AppResult<()> {
    if story_id.is_empty() || story_id.len() > 256 {
        return Err(AppError::Validation("Story ID 长度非法".into()));
    }
    if !story_id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    {
        return Err(AppError::Validation(
            "Story ID 只能包含字母、数字、-、_、.".into(),
        ));
    }
    Ok(())
}

pub(crate) fn story_url(base: &reqwest::Url, story_id: &str) -> AppResult<reqwest::Url> {
    validate_story_id(story_id)?;
    let mut url = base
        .join("iframe.html")
        .map_err(|_| AppError::Validation("无法拼接 iframe.html 地址".into()))?;
    url.query_pairs_mut()
        .append_pair("id", story_id)
        .append_pair("viewMode", "story");
    Ok(url)
}

/// 读取用户 Storybook 的组件索引；只允许本机地址。
#[tauri::command]
pub async fn component_library_storybook_probe(
    base_url: String,
) -> AppResult<StorybookIndexResult> {
    tauri::async_runtime::spawn_blocking(move || probe_blocking(&base_url))
        .await
        .map_err(|error| AppError::Unavailable(format!("Storybook 探测任务失败：{error}")))?
}

/// 在独立预览窗口打开 Story；窗口不继承主窗口 Tauri 权限。
#[tauri::command]
pub fn component_library_storybook_open(
    app: AppHandle,
    base_url: String,
    story_id: String,
    title: Option<String>,
) -> AppResult<()> {
    let base = parse_storybook_base(&base_url)?;
    let url = story_url(&base, &story_id)?;
    let preview_url = tauri::Url::parse(url.as_str())
        .map_err(|_| AppError::Validation("无法构造预览窗口地址".into()))?;

    if let Some(existing) = app.get_webview_window(PREVIEW_LABEL) {
        existing.close().map_err(|error| AppError::Tauri(error))?;
    }

    let window_title = title
        .filter(|value| !value.trim().is_empty())
        .map(|value| format!("{PREVIEW_TITLE} · {}", value.trim()))
        .unwrap_or_else(|| PREVIEW_TITLE.to_string());

    let window = WebviewWindowBuilder::new(&app, PREVIEW_LABEL, WebviewUrl::External(preview_url))
        .title(window_title)
        .inner_size(1100.0, 760.0)
        .min_inner_size(640.0, 480.0)
        .resizable(true)
        .build()?;
    window.set_focus().map_err(|error| AppError::Tauri(error))?;
    Ok(())
}

/// 断开预览：关闭独立窗口；前端同时清除本机连接配置。
#[tauri::command]
pub fn component_library_storybook_close(app: AppHandle) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(PREVIEW_LABEL) {
        window.close().map_err(|error| AppError::Tauri(error))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn accepts_loopback_urls_and_normalizes_trailing_slash() {
        for input in [
            "http://localhost:6006",
            "http://127.0.0.1:6006/storybook",
            "http://[::1]:6006",
        ] {
            let url = parse_storybook_base(input).expect(input);
            assert!(url.path().ends_with('/'), "{url}");
        }
    }

    #[test]
    fn rejects_public_file_and_credential_urls() {
        for input in [
            "https://storybook.example.com",
            "file:///C:/storybook/index.json",
            "http://user:pass@localhost:6006",
            "http://localhost:6006?x=1",
            "http://localhost:6006#frag",
        ] {
            assert!(parse_storybook_base(input).is_err(), "{input}");
        }
    }

    #[test]
    fn rejects_path_traversal_and_bad_story_ids() {
        assert!(parse_storybook_base("http://localhost:6006/../secret").is_err());
        assert!(story_url(
            &parse_storybook_base("http://localhost:6006").unwrap(),
            "button--primary"
        )
        .is_ok());
        assert!(story_url(
            &parse_storybook_base("http://localhost:6006").unwrap(),
            "../escape"
        )
        .is_err());
    }

    #[test]
    fn builds_iframe_url_with_encoded_story_id() {
        let base = parse_storybook_base("http://localhost:6006").unwrap();
        let url = story_url(&base, "button--primary").unwrap();
        assert_eq!(url.path(), "/iframe.html");
        let pairs: HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(pairs.get("id").map(String::as_str), Some("button--primary"));
        assert_eq!(pairs.get("viewMode").map(String::as_str), Some("story"));
    }

    #[test]
    fn parses_real_index_shape_and_filters_docs() {
        let raw = r#"{
          "v": 3,
          "entries": {
            "button--primary": {"type":"story","title":"Button","name":"Primary","importPath":"./Button.stories.tsx"},
            "button--docs": {"type":"docs","title":"Button","name":"Docs","importPath":"./Button.mdx"},
            "input--default": {"type":"story","title":"Input","name":"Default","importPath":"./Input.stories.tsx"}
          }
        }"#;
        let index: RawIndex = serde_json::from_str(raw).unwrap();
        assert_eq!(index.entries.len(), 3);
        let stories: Vec<_> = index
            .entries
            .into_iter()
            .filter(|(_, entry)| entry.kind.as_deref() == Some("story"))
            .collect();
        assert_eq!(stories.len(), 2);
    }

    fn serve_once(body: &'static str) -> (u16, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 1024];
            let _ = stream.read(&mut buffer);
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(response.as_bytes()).unwrap();
        });
        (port, handle)
    }

    #[test]
    fn probes_local_index_over_http() {
        let (port, server) = serve_once(
            r#"{"entries":{"button--primary":{"type":"story","title":"Button","name":"Primary","importPath":"./Button.stories.tsx"},"button--docs":{"type":"docs","title":"Button","name":"Docs","importPath":"./Button.mdx"}}}"#,
        );
        let result = probe_blocking(&format!("http://127.0.0.1:{port}/")).expect("probe");
        assert_eq!(result.story_count, 1);
        assert_eq!(result.stories[0].id, "button--primary");
        assert_eq!(result.stories[0].title, "Button");
        server.join().unwrap();
    }

    #[test]
    fn malformed_index_returns_validation_error() {
        let (port, server) = serve_once("not-json");
        let error = probe_blocking(&format!("http://127.0.0.1:{port}/")).expect_err("must reject");
        assert!(matches!(error, AppError::Validation(_)));
        server.join().unwrap();
    }
}
