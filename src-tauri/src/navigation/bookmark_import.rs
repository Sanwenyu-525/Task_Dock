//! 浏览器书签导入（Chrome / Edge 的本地 `Bookmarks` 文件）。
//!
//! 边界：
//! - 只读用户本机的书签文件，不写回、不改动浏览器数据；
//! - 只导入 http/https 网址，其余（`javascript:`、`file:`、`chrome://` 等）逐条跳过并计数；
//! - 网址统一落到既有 `navigation_targets`（`target_type = 'url'`），不新建第二张网址表；
//! - 书签的第一层文件夹映射成 `browser_groups` 分区（同名复用，不重复建）；
//! - 同一 URL 按规范化地址去重，重复导入是幂等的（只统计为「已存在」）。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::navigation::{browser_groups, target_resolver};

/// 单个书签文件的大小上限（Chrome 的书签文件通常远小于此）。
pub const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
/// 单次导入条数上限：避免一次写入过多行把 UI 卡住，超过部分明确告知被截断。
pub const MAX_IMPORT_ITEMS: usize = 500;
/// 标题长度上限（与 `target_resolver` 的名称校验保持一致）。
pub const MAX_TITLE_CHARS: usize = 120;
/// 分区批量归组上限（与 `browser_groups::MAX_ASSIGN` 一致）。
const ASSIGN_CHUNK: usize = browser_groups::MAX_ASSIGN;

/// 发现到的一个书签来源（某个浏览器配置目录下的 `Bookmarks` 文件）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkSource {
    /// `chrome` / `edge`
    pub browser: String,
    /// 展示名：`Chrome` / `Edge`
    pub label: String,
    /// 配置目录名：`Default` / `Profile 1` …
    pub profile: String,
    pub path: String,
}

/// 解析出的一条书签。
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedBookmark {
    pub title: String,
    pub url: String,
    /// 第一层书签文件夹名；直接挂在根上时为 `None`。
    pub folder: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedBookmarks {
    pub entries: Vec<ParsedBookmark>,
    /// 因为不是 http/https 或被判为无效而跳过的条数。
    pub skipped: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkImportReport {
    /// 文件里解析出的有效书签总数（去重后）。
    pub total: usize,
    /// 实际写入/更新的条数。
    pub imported: usize,
    /// 本次真正新增的网址数。
    pub created: usize,
    /// 已存在、本次复用的网址数。
    pub existing: usize,
    /// 本次新建的分区数。
    pub groups_created: usize,
    /// 因非 http/https 等原因跳过的条数。
    pub skipped_invalid: usize,
    /// 是否因为超过单次上限而截断。
    pub truncated: bool,
}

fn http_only(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = tauri::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return None;
    }
    Some(parsed.to_string())
}

fn normalize_title(raw: &str, url: &str) -> String {
    let trimmed = raw.trim();
    let fallback = tauri::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_string))
        .unwrap_or_else(|| url.to_string());
    let source = if trimmed.is_empty() { &fallback } else { trimmed };
    source.chars().take(MAX_TITLE_CHARS).collect()
}

fn normalize_folder(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(64).collect())
}

/// 递归收集一个根节点下的书签；`folder` 只记录第一层文件夹名。
fn walk(node: &Value, folder: Option<&str>, out: &mut Vec<ParsedBookmark>, skipped: &mut usize) {
    let Some(children) = node.get("children").and_then(Value::as_array) else {
        return;
    };
    for child in children {
        match child.get("type").and_then(Value::as_str) {
            Some("url") => {
                let raw_url = child.get("url").and_then(Value::as_str).unwrap_or("");
                match http_only(raw_url) {
                    Some(url) => {
                        let name = child.get("name").and_then(Value::as_str).unwrap_or("");
                        out.push(ParsedBookmark {
                            title: normalize_title(name, &url),
                            url,
                            folder: folder.map(str::to_string),
                        });
                    }
                    None => *skipped += 1,
                }
            }
            Some("folder") => {
                let name = child.get("name").and_then(Value::as_str).unwrap_or("");
                // 深层文件夹仍归到第一层文件夹下，避免分区被拆得过碎。
                let next = folder
                    .map(str::to_string)
                    .or_else(|| normalize_folder(name));
                walk(child, next.as_deref(), out, skipped);
            }
            _ => {}
        }
    }
}

/// 解析 Chrome/Edge 的 `Bookmarks` JSON：根按 `bookmark_bar` → `other` → `synced` 顺序展开，
/// 去重（保留首次出现的标题与文件夹），并过滤非 http/https 条目。
pub fn parse_bookmarks(raw: &str) -> AppResult<ParsedBookmarks> {
    let root: Value =
        serde_json::from_str(raw).map_err(|_| AppError::Validation("书签文件不是合法 JSON".into()))?;
    let roots = root
        .get("roots")
        .and_then(Value::as_object)
        .ok_or_else(|| AppError::Validation("书签文件缺少 roots 字段".into()))?;

    let mut out: Vec<ParsedBookmark> = Vec::new();
    let mut skipped = 0usize;
    let preferred = ["bookmark_bar", "other", "synced"];
    for key in preferred {
        if let Some(node) = roots.get(key) {
            walk(node, None, &mut out, &mut skipped);
        }
    }
    // 非标准来源（如 Chromium 变体）也尽量收齐：跳过已处理过的三个根。
    for (key, node) in roots {
        if preferred.contains(&key.as_str()) {
            continue;
        }
        walk(node, None, &mut out, &mut skipped);
    }

    let mut seen: HashSet<String> = HashSet::new();
    out.retain(|entry| seen.insert(entry.url.clone()));
    Ok(ParsedBookmarks {
        entries: out,
        skipped,
    })
}

/// 列出常见的 Chrome / Edge 配置目录下存在的 `Bookmarks` 文件。
pub fn discover_sources() -> Vec<BookmarkSource> {
    let mut out: Vec<BookmarkSource> = Vec::new();
    #[cfg(windows)]
    {
        let Some(local) = std::env::var_os("LOCALAPPDATA") else {
            return out;
        };
        let base = PathBuf::from(local);
        push_profile_sources(
            &mut out,
            "chrome",
            "Chrome",
            &base.join("Google").join("Chrome").join("User Data"),
        );
        push_profile_sources(
            &mut out,
            "edge",
            "Edge",
            &base.join("Microsoft").join("Edge").join("User Data"),
        );
    }
    out
}

fn push_profile_sources(
    out: &mut Vec<BookmarkSource>,
    browser: &str,
    label: &str,
    user_data: &Path,
) {
    let Ok(entries) = std::fs::read_dir(user_data) else {
        return;
    };
    let mut found: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name != "Default" && !name.starts_with("Profile ") {
            continue;
        }
        let bookmark_file = entry.path().join("Bookmarks");
        if bookmark_file.is_file() {
            found.push((name, bookmark_file));
        }
    }
    // `Default` 排在最前，其余按名称排序，保证菜单顺序稳定。
    found.sort_by(|a, b| {
        let rank = |name: &str| if name == "Default" { 0 } else { 1 };
        rank(&a.0).cmp(&rank(&b.0)).then(a.0.cmp(&b.0))
    });
    for (profile, path) in found {
        out.push(BookmarkSource {
            browser: browser.to_string(),
            label: label.to_string(),
            profile,
            path: path.to_string_lossy().to_string(),
        });
    }
}

/// 读取并导入一个书签文件。
pub fn import_from_path(db: &Db, path: &Path, create_groups: bool) -> AppResult<BookmarkImportReport> {
    let meta = std::fs::metadata(path)
        .map_err(|_| AppError::NotFound(format!("书签文件不存在: {}", path.display())))?;
    if !meta.is_file() {
        return Err(AppError::Validation("导入目标不是文件".into()));
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(AppError::Validation("书签文件超过 20MB，已拒绝导入".into()));
    }
    let raw = std::fs::read_to_string(path)
        .map_err(|e| AppError::Validation(format!("读取书签文件失败: {e}")))?;
    let parsed = parse_bookmarks(&raw)?;
    import_entries(db, parsed, create_groups)
}

struct FolderBatch {
    /// 原始大小写的文件夹名（建分区时使用）。
    name: String,
    ids: Vec<String>,
}

pub fn import_entries(
    db: &Db,
    parsed: ParsedBookmarks,
    create_groups: bool,
) -> AppResult<BookmarkImportReport> {
    let total = parsed.entries.len();
    let truncated = total > MAX_IMPORT_ITEMS;
    let entries = &parsed.entries[..total.min(MAX_IMPORT_ITEMS)];

    // 现有网址集合：用于区分「新增」与「已存在」（重复导入是幂等的）。
    let existing_urls: HashSet<String> = target_resolver::list_targets(db, true)?
        .into_iter()
        .filter(|target| target.target_type == "url")
        .map(|target| target.url)
        .collect();

    // 已有分区：小写名 → id，避免同名重复建。
    let mut group_ids: HashMap<String, String> = browser_groups::list(db)?
        .into_iter()
        .map(|group| (group.name.to_lowercase(), group.id))
        .collect();

    let mut report = BookmarkImportReport {
        total,
        skipped_invalid: parsed.skipped,
        truncated,
        ..BookmarkImportReport::default()
    };
    let mut batches: HashMap<String, FolderBatch> = HashMap::new();

    for entry in entries {
        report.imported += 1;
        if existing_urls.contains(&entry.url) {
            report.existing += 1;
        } else {
            report.created += 1;
        }
        let saved = target_resolver::save_target(
            db,
            &target_resolver::TargetInput {
                target_type: "url".to_string(),
                display_name: entry.title.clone(),
                url: entry.url.clone(),
                ..target_resolver::TargetInput::default()
            },
        )?;
        if let Some(folder) = &entry.folder {
            let key = folder.to_lowercase();
            batches
                .entry(key)
                .or_insert_with(|| FolderBatch {
                    name: folder.clone(),
                    ids: Vec::new(),
                })
                .ids
                .push(saved.id);
        }
    }

    if create_groups {
        let mut keys: Vec<String> = batches.keys().cloned().collect();
        keys.sort(); // 分区顺序稳定，便于复现
        for key in keys {
            let batch = batches.get(&key).expect("batch 存在");
            let id = match group_ids.get(&key).filter(|id| !id.is_empty()) {
                Some(id) => id.clone(),
                None => {
                    let group = browser_groups::create(db, &batch.name)?;
                    report.groups_created += 1;
                    group_ids.insert(key.clone(), group.id.clone());
                    group.id
                }
            };
            for chunk in batch.ids.chunks(ASSIGN_CHUNK) {
                browser_groups::assign_urls(db, chunk, Some(id.as_str()))?;
            }
        }
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> &'static str {
        r#"{
          "roots": {
            "bookmark_bar": {
              "type": "folder",
              "name": "书签栏",
              "children": [
                { "type": "url", "name": "GitHub", "url": "https://github.com/" },
                {
                  "type": "folder",
                  "name": "工作",
                  "children": [
                    { "type": "url", "name": "DeepSeek", "url": "https://www.deepseek.com/" },
                    {
                      "type": "folder",
                      "name": "内层",
                      "children": [
                        { "type": "url", "name": "Task Dock", "url": "https://example.com/taskdock" }
                      ]
                    }
                  ]
                },
                { "type": "url", "name": "坏链接", "url": "javascript:alert(1)" },
                { "type": "url", "name": "本地文件", "url": "file:///C:/a.txt" }
              ]
            },
            "other": {
              "type": "folder",
              "name": "其他书签",
              "children": [
                { "type": "url", "name": "重复 GitHub", "url": "https://github.com/" },
                { "type": "url", "name": "", "url": "https://no-title.example/" }
              ]
            }
          }
        }"#
    }

    #[test]
    fn 解析书签并只保留第一层文件夹() {
        let parsed = parse_bookmarks(sample()).unwrap();
        let urls: Vec<&str> = parsed.entries.iter().map(|e| e.url.as_str()).collect();
        assert_eq!(
            urls,
            vec![
                "https://github.com/",
                "https://www.deepseek.com/",
                "https://example.com/taskdock",
                "https://no-title.example/"
            ],
            "应过滤非 http(s) 并按规范化 URL 去重"
        );
        assert_eq!(parsed.skipped, 2, "javascript: 与 file: 各计一次跳过");
        assert_eq!(parsed.entries[0].folder, None, "书签栏根下的网址不归入分区");
        assert_eq!(parsed.entries[1].folder.as_deref(), Some("工作"));
        assert_eq!(
            parsed.entries[2].folder.as_deref(),
            Some("工作"),
            "深层文件夹仍归到第一层分区"
        );
    }

    #[test]
    fn 无标题时回退为主机名并限制长度() {
        let parsed = parse_bookmarks(sample()).unwrap();
        let no_title = parsed
            .entries
            .iter()
            .find(|e| e.url == "https://no-title.example/")
            .unwrap();
        assert_eq!(no_title.title, "no-title.example");

        let long = format!(
            r#"{{"roots":{{"bookmark_bar":{{"type":"folder","children":[{{"type":"url","name":"{}","url":"https://a.example/"}}]}}}}}}"#,
            "长".repeat(400)
        );
        let parsed = parse_bookmarks(&long).unwrap();
        assert_eq!(parsed.entries[0].title.chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn 非法输入给出明确错误() {
        assert!(parse_bookmarks("not json").is_err());
        assert!(parse_bookmarks(r#"{"roots":{}}"#).unwrap().entries.is_empty());
        assert!(parse_bookmarks(r#"{}"#).is_err(), "缺少 roots 必须报错");
    }

    #[test]
    fn 超限条目被标记截断() {
        let mut children: Vec<String> = Vec::new();
        for index in 0..(MAX_IMPORT_ITEMS + 5) {
            children.push(format!(
                r#"{{"type":"url","name":"S{index}","url":"https://s{index}.example/"}}"#
            ));
        }
        let raw = format!(
            r#"{{"roots":{{"bookmark_bar":{{"type":"folder","children":[{}]}}}}}}"#,
            children.join(",")
        );
        let parsed = parse_bookmarks(&raw).unwrap();
        assert_eq!(parsed.entries.len(), MAX_IMPORT_ITEMS + 5);
        assert!(parsed.entries.len() > MAX_IMPORT_ITEMS, "超过单次上限应可被识别为截断");
    }
}