//! 内嵌浏览器下载记录与文件命名（纯函数 + 内存环形记录，可单测）。
//!
//! 记录通过设置键 `browser_downloads` 持久化（[`BrowserDownloads`]）；下载中的进度只在内存
//! 更新并节流推送，不逐 tick 写盘；上次退出时仍在进行中的记录在下次加载时归一化为失败
//! （`interruptReason = "appRestarted"`）。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MAX_DOWNLOADS: usize = 100;
pub const DOWNLOADS_SETTING_KEY: &str = "browser_downloads";
pub const DOWNLOADS_VERSION: u32 = 1;
/// 进度事件（`browser://downloads-changed`）的最小推送间隔（毫秒）。
pub const PROGRESS_EMIT_INTERVAL_MS: u64 = 200;
/// 用户主动取消下载时的中断原因类别。
pub const INTERRUPT_USER_CANCELED: &str = "userCanceled";
/// 上次退出时仍未结束的下载，重启后归一化为该原因类别。
pub const INTERRUPT_APP_RESTARTED: &str = "appRestarted";
const MAX_FILE_NAME_CHARS: usize = 120;
const MAX_URL_CHARS: usize = 2048;
const MAX_PATH_CHARS: usize = 1024;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DownloadState {
    Requested,
    Finished,
    Failed,
    Canceled,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRecord {
    pub id: u64,
    pub url: String,
    pub file_name: String,
    pub path: String,
    pub state: DownloadState,
    pub started_at: u64,
    pub finished_at: Option<u64>,
    #[serde(default)]
    pub received_bytes: u64,
    #[serde(default)]
    pub total_bytes: u64,
    #[serde(default)]
    pub interrupt_reason: Option<String>,
}

/// 持久化结构（设置键 `browser_downloads` 的值）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDownloads {
    #[serde(default = "default_downloads_version")]
    pub version: u32,
    #[serde(default)]
    pub records: Vec<DownloadRecord>,
}

fn default_downloads_version() -> u32 {
    DOWNLOADS_VERSION
}

impl Default for BrowserDownloads {
    fn default() -> Self {
        Self::empty()
    }
}

impl BrowserDownloads {
    pub fn empty() -> Self {
        Self {
            version: DOWNLOADS_VERSION,
            records: Vec::new(),
        }
    }
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_reserved_windows_name(stem: &str) -> bool {
    let upper = stem.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit())
}

/// 清理下载文件名：替换 Windows 非法字符、去掉首尾空格与结尾点、处理保留名与长度。
pub fn sanitize_file_name(raw: &str) -> String {
    let replaced: String = raw
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = replaced.trim().trim_end_matches(['.', ' ']);
    let mut name = if trimmed.is_empty() {
        "download".to_string()
    } else {
        trimmed.to_string()
    };
    if name.chars().count() > MAX_FILE_NAME_CHARS {
        let path = Path::new(&name);
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.chars().take(20).collect::<String>()))
            .unwrap_or_default();
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("download");
        let keep = MAX_FILE_NAME_CHARS.saturating_sub(ext.chars().count()).max(1);
        let truncated: String = stem.chars().take(keep).collect();
        name = format!("{truncated}{ext}");
    }
    let stem = Path::new(&name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&name);
    if is_reserved_windows_name(stem) {
        format!("_{name}")
    } else {
        name
    }
}

/// 在目录下生成不冲突的下载路径：重名时追加 ` (n)` 后缀（不覆盖已有文件）。
pub fn unique_download_path(dir: &Path, file_name: &str) -> PathBuf {
    let name = sanitize_file_name(file_name);
    let first = dir.join(&name);
    if !first.exists() {
        return first;
    }
    let path = Path::new(&name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("download");
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    for i in 1..10_000u32 {
        let candidate = dir.join(format!("{stem} ({i}){ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}{ext}", now_millis()))
}

fn push_record(records: &mut Vec<DownloadRecord>, record: DownloadRecord) {
    records.push(record);
    if records.len() > MAX_DOWNLOADS {
        let overflow = records.len() - MAX_DOWNLOADS;
        records.drain(0..overflow);
    }
}

/// 请求开始：登记一条 requested 记录并返回（`total_bytes` 为 0 表示总量未知）。
pub fn begin_record(
    records: &mut Vec<DownloadRecord>,
    next_id: &mut u64,
    url: &str,
    path: &Path,
    total_bytes: u64,
    now_ms: u64,
) -> DownloadRecord {
    *next_id = next_id.saturating_add(1);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .map(sanitize_file_name)
        .unwrap_or_else(|| "download".to_string());
    let record = DownloadRecord {
        id: *next_id,
        url: url.to_string(),
        file_name,
        path: path.to_string_lossy().to_string(),
        state: DownloadState::Requested,
        started_at: now_ms,
        finished_at: None,
        received_bytes: 0,
        total_bytes,
        interrupt_reason: None,
    };
    push_record(records, record.clone());
    record
}

/// 复用同 URL + 目标路径的进行中记录：WebView2 对部分可自动恢复的中断会自动重试并再次触发
/// `DownloadStarting`，且沿用同一目标路径；此时不新建重复记录，而是更新总字节（>0 时）并
/// 清零已接收字节。命中返回记录克隆，未命中返回 None（调用方应新建记录）。
pub fn reuse_requested_record(
    records: &mut [DownloadRecord],
    url: &str,
    path: &str,
    total_bytes: u64,
) -> Option<DownloadRecord> {
    let record = records
        .iter_mut()
        .rev()
        .find(|r| r.state == DownloadState::Requested && r.url == url && r.path == path)?;
    if total_bytes > 0 {
        record.total_bytes = total_bytes;
    }
    record.received_bytes = 0;
    Some(record.clone())
}

/// 下载进度更新：按 id 只更新进行中的记录；总量未知（0）时不覆盖已知总量。
pub fn update_progress(
    records: &mut [DownloadRecord],
    id: u64,
    received: u64,
    total: u64,
) -> Option<DownloadRecord> {
    let record = records.iter_mut().rev().find(|r| r.id == id)?;
    if record.state != DownloadState::Requested {
        return None;
    }
    if total > 0 {
        record.total_bytes = total;
    }
    let mut received = received;
    if record.total_bytes > 0 && received > record.total_bytes {
        received = record.total_bytes;
    }
    record.received_bytes = received;
    Some(record.clone())
}

/// 下载结束（按 id）：成功 → finished 并对齐字节数；中断 → userCanceled 记为 canceled，
/// 其余记 failed 并写入归类后的 `interruptReason`。已完成/已失败的记录保持不变。
pub fn finish_record_by_id(
    records: &mut Vec<DownloadRecord>,
    id: u64,
    success: bool,
    interrupt_reason: Option<&str>,
    final_path: Option<&Path>,
    now_ms: u64,
) -> Option<DownloadRecord> {
    let record = records.iter_mut().rev().find(|r| r.id == id)?;
    if record.state != DownloadState::Requested {
        return Some(record.clone());
    }
    if success {
        record.state = DownloadState::Finished;
        if record.total_bytes == 0 {
            record.total_bytes = record.received_bytes;
        }
        if record.total_bytes > 0 {
            record.received_bytes = record.total_bytes;
        }
        record.interrupt_reason = None;
        if let Some(path) = final_path {
            record.path = path.to_string_lossy().to_string();
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                record.file_name = sanitize_file_name(name);
            }
        }
    } else if interrupt_reason == Some(INTERRUPT_USER_CANCELED) {
        record.state = DownloadState::Canceled;
        record.interrupt_reason = Some(INTERRUPT_USER_CANCELED.to_string());
    } else {
        record.state = DownloadState::Failed;
        record.interrupt_reason = Some(interrupt_reason.unwrap_or("other").to_string());
    }
    record.finished_at = Some(now_ms);
    Some(record.clone())
}

/// 下载结束（旧入口：按 URL 匹配最近的 requested 记录，找不到时追加一条终态记录）。
/// 新代码请用 [`finish_record_by_id`]；此函数保留作兜底与兼容旧测试。
pub fn finish_record(
    records: &mut Vec<DownloadRecord>,
    next_id: &mut u64,
    url: &str,
    path: Option<&Path>,
    success: bool,
    now_ms: u64,
) -> DownloadRecord {
    let reason = if success { None } else { Some("other") };
    if let Some(index) = records
        .iter()
        .rposition(|r| r.url == url && r.state == DownloadState::Requested)
    {
        let id = records[index].id;
        if let Some(record) =
            finish_record_by_id(records, id, success, reason, path, now_ms)
        {
            return record;
        }
    }
    *next_id = next_id.saturating_add(1);
    let file_name = path
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .map(sanitize_file_name)
        .unwrap_or_else(|| "download".to_string());
    let record = DownloadRecord {
        id: *next_id,
        url: url.to_string(),
        file_name,
        path: path
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        state: if success {
            DownloadState::Finished
        } else {
            DownloadState::Failed
        },
        started_at: now_ms,
        finished_at: Some(now_ms),
        received_bytes: 0,
        total_bytes: 0,
        interrupt_reason: if success { None } else { Some("other".to_string()) },
    };
    push_record(records, record.clone());
    record
}

/// 把 `COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON` 的原始枚举值归并为稳定的类别字符串。
///
/// 数值与 WebView2 SDK 定义一致：FILE_* 1–11、NETWORK_* 12–16、SERVER_* 17–25、
/// USER_CANCELED 26、USER_SHUTDOWN 27、USER_PAUSED 28、DOWNLOAD_PROCESS_CRASHED 29。
pub fn classify_interrupt_reason(raw: i32) -> &'static str {
    match raw {
        26 => INTERRUPT_USER_CANCELED,
        12..=16 => "network",
        17..=25 => "server",
        8 => "policy",
        1..=7 | 9..=11 => "file",
        _ => "other",
    }
}

/// 规范化持久化下载记录：丢弃无效/重复 id、截断超长字段、对齐已完成记录的字节数、
/// 限制条数上限。
pub fn normalize_downloads(raw: BrowserDownloads) -> BrowserDownloads {
    let mut seen: HashSet<u64> = HashSet::new();
    let mut records: Vec<DownloadRecord> = Vec::new();
    for mut record in raw.records {
        if records.len() >= MAX_DOWNLOADS {
            break;
        }
        if record.id == 0 || !seen.insert(record.id) {
            continue;
        }
        record.url = record.url.trim().chars().take(MAX_URL_CHARS).collect();
        if record.url.is_empty() {
            continue;
        }
        record.path = record.path.chars().take(MAX_PATH_CHARS).collect();
        record.file_name = sanitize_file_name(record.file_name.trim());
        if record.total_bytes > 0 && record.received_bytes > record.total_bytes {
            record.received_bytes = record.total_bytes;
        }
        if record.state == DownloadState::Finished {
            if record.total_bytes == 0 {
                record.total_bytes = record.received_bytes;
            }
            if record.total_bytes > 0 {
                record.received_bytes = record.total_bytes;
            }
        }
        records.push(record);
    }
    BrowserDownloads {
        version: DOWNLOADS_VERSION,
        records,
    }
}

/// 把单条持久化 JSON 值修补成可解析的 [`DownloadRecord`]：未知状态归一化为 failed、
/// 非法数值/缺失字段回退默认值；缺 id 或空 URL 时返回 None（跳过该条）。
fn patch_record_value(item: &Value) -> Option<Value> {
    let obj = item.as_object()?;
    let mut obj = obj.clone();
    let id = obj.get("id").and_then(|v| v.as_u64()).filter(|v| *v > 0)?;
    obj.insert("id".to_string(), Value::from(id));

    let url: String = obj
        .get("url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(MAX_URL_CHARS)
        .collect();
    if url.is_empty() {
        return None;
    }
    obj.insert("url".to_string(), Value::from(url));

    let state_ok = matches!(
        obj.get("state").and_then(|v| v.as_str()),
        Some("requested" | "finished" | "failed" | "canceled")
    );
    if !state_ok {
        obj.insert("state".to_string(), Value::from("failed"));
        obj.insert("interruptReason".to_string(), Value::from("other"));
    }
    let reason = obj
        .get("interruptReason")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    obj.insert(
        "interruptReason".to_string(),
        match reason {
            Some(reason) => Value::from(reason),
            None => Value::Null,
        },
    );

    let total_bytes = obj.get("totalBytes").and_then(|v| v.as_u64()).unwrap_or(0);
    let mut received_bytes = obj
        .get("receivedBytes")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    if total_bytes > 0 && received_bytes > total_bytes {
        received_bytes = total_bytes;
    }
    obj.insert("totalBytes".to_string(), Value::from(total_bytes));
    obj.insert("receivedBytes".to_string(), Value::from(received_bytes));

    let path: String = obj
        .get("path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(MAX_PATH_CHARS)
        .collect();
    obj.insert("path".to_string(), Value::from(path.clone()));
    let raw_name = obj
        .get("fileName")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let base_name = if raw_name.is_empty() {
        Path::new(&path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("download")
            .to_string()
    } else {
        raw_name
    };
    obj.insert(
        "fileName".to_string(),
        Value::from(sanitize_file_name(&base_name)),
    );

    let started_at = obj.get("startedAt").and_then(|v| v.as_u64()).unwrap_or(0);
    obj.insert("startedAt".to_string(), Value::from(started_at));
    match obj.get("finishedAt").and_then(|v| v.as_u64()) {
        Some(value) => obj.insert("finishedAt".to_string(), Value::from(value)),
        None => obj.insert("finishedAt".to_string(), Value::Null),
    };
    Some(Value::Object(obj))
}

/// 从设置值解析持久化下载记录；缺失、损坏或格式不对时回退为空列表。
pub fn downloads_from_value(raw: Option<Value>) -> BrowserDownloads {
    let Some(value) = raw else {
        return BrowserDownloads::empty();
    };
    let Some(items) = value.get("records").and_then(|v| v.as_array()) else {
        return BrowserDownloads::empty();
    };
    let mut records: Vec<DownloadRecord> = Vec::new();
    for item in items {
        if records.len() >= MAX_DOWNLOADS {
            break;
        }
        let Some(patched) = patch_record_value(item) else {
            continue;
        };
        if let Ok(record) = serde_json::from_value::<DownloadRecord>(patched) {
            records.push(record);
        }
    }
    normalize_downloads(BrowserDownloads {
        version: DOWNLOADS_VERSION,
        records,
    })
}

/// 序列化为设置值（失败时返回空列表结构，不阻断调用方）。
pub fn downloads_to_value(downloads: &BrowserDownloads) -> Value {
    serde_json::to_value(downloads).unwrap_or_else(|_| {
        serde_json::json!({
            "version": DOWNLOADS_VERSION,
            "records": [],
        })
    })
}

/// 重启加载时归一化：把上次退出时仍在进行中的记录改为 failed + `appRestarted`，
/// 并返回下次 [`begin_record`] 使用的 `next_id` 起点（已有最大 id；空列表为 0）。
pub fn normalize_on_load(records: &mut [DownloadRecord], now_ms: u64) -> u64 {
    for record in records.iter_mut() {
        if record.state == DownloadState::Requested {
            record.state = DownloadState::Failed;
            record.interrupt_reason = Some(INTERRUPT_APP_RESTARTED.to_string());
            record.finished_at = Some(now_ms);
        }
    }
    records.iter().map(|record| record.id).max().unwrap_or(0)
}

/// 清除已结束的记录，只保留仍在进行中的下载（保证完成事件能对上）。
pub fn remove_terminal_records(records: &mut Vec<DownloadRecord>) {
    records.retain(|record| record.state == DownloadState::Requested);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static TEST_DIR_SEQ: AtomicU32 = AtomicU32::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "taskdock-browser-dl-{}-{}-{}",
            tag,
            std::process::id(),
            seq
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn sanitizes_illegal_characters_and_empty_names() {
        assert_eq!(sanitize_file_name("a<b>c:d\"e/f\\g|h?i*j.txt"), "a_b_c_d_e_f_g_h_i_j.txt");
        assert_eq!(sanitize_file_name("   "), "download");
        assert_eq!(sanitize_file_name("report.pdf... "), "report.pdf");
        assert_eq!(sanitize_file_name("CON.txt"), "_CON.txt");
    }

    #[test]
    fn truncates_long_file_names_keeping_extension() {
        let long = format!("{}.pdf", "a".repeat(300));
        let cleaned = sanitize_file_name(&long);
        assert!(cleaned.chars().count() <= MAX_FILE_NAME_CHARS);
        assert!(cleaned.ends_with(".pdf"));
    }

    #[test]
    fn unique_path_appends_counter_without_overwriting() {
        let dir = temp_dir("unique");
        let first = unique_download_path(&dir, "file.txt");
        assert_eq!(first, dir.join("file.txt"));
        std::fs::write(&first, "x").unwrap();

        let second = unique_download_path(&dir, "file.txt");
        assert_eq!(second, dir.join("file (1).txt"));
        std::fs::write(&second, "x").unwrap();

        let third = unique_download_path(&dir, "file.txt");
        assert_eq!(third, dir.join("file (2).txt"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn records_transition_from_requested_to_finished() {
        let mut records = Vec::new();
        let mut next_id = 0;
        let path = PathBuf::from(r"C:\Users\test\Downloads\report.pdf");
        let started = begin_record(
            &mut records,
            &mut next_id,
            "https://example.com/report.pdf",
            &path,
            1024,
            100,
        );
        assert_eq!(started.state, DownloadState::Requested);
        assert_eq!(started.total_bytes, 1024);
        assert_eq!(started.received_bytes, 0);
        assert_eq!(started.file_name, "report.pdf");

        let finished = finish_record(
            &mut records,
            &mut next_id,
            "https://example.com/report.pdf",
            Some(&path),
            true,
            200,
        );
        assert_eq!(finished.id, started.id);
        assert_eq!(finished.state, DownloadState::Finished);
        assert_eq!(finished.finished_at, Some(200));
        assert_eq!(records.len(), 1);
    }

    #[test]
    fn reuses_requested_record_for_same_url_and_path() {
        let mut records = Vec::new();
        let mut next_id = 0;
        let path = PathBuf::from(r"C:\Users\test\Downloads\retry.bin");
        let url = "https://example.com/retry.bin";
        let first = begin_record(&mut records, &mut next_id, url, &path, 500, 10);
        update_progress(&mut records, first.id, 128, 500);
        let path_str = path.to_string_lossy().to_string();

        let reused = reuse_requested_record(&mut records, url, &path_str, 512).expect("应复用进行中记录");
        assert_eq!(reused.id, first.id);
        assert_eq!(reused.received_bytes, 0);
        assert_eq!(reused.total_bytes, 512);
        assert_eq!(records.len(), 1);

        // 终态记录、不同 URL 或不同目标路径都不复用。
        finish_record_by_id(&mut records, first.id, false, Some("server"), None, 20);
        assert!(reuse_requested_record(&mut records, url, &path_str, 512).is_none());
        let second = begin_record(&mut records, &mut next_id, url, &path, 500, 30);
        assert!(reuse_requested_record(&mut records, "https://example.com/other", &path_str, 500).is_none());
        let other_path = r"C:\Users\test\Downloads\other.bin";
        assert!(reuse_requested_record(&mut records, url, other_path, 500).is_none());
        assert_eq!(second.id, first.id + 1);
        assert_eq!(records.len(), 2);
    }

    #[test]
    fn finish_without_request_appends_terminal_record() {
        let mut records = Vec::new();
        let mut next_id = 0;
        let record = finish_record(&mut records, &mut next_id, "https://example.com/a", None, false, 5);
        assert_eq!(record.state, DownloadState::Failed);
        assert_eq!(records.len(), 1);
    }

    #[test]
    fn record_list_is_capped_as_ring() {
        let mut records = Vec::new();
        let mut next_id = 0;
        for i in 0..(MAX_DOWNLOADS + 15) {
            let path = PathBuf::from(format!(r"C:\Downloads\f{i}.bin"));
            begin_record(
                &mut records,
                &mut next_id,
                &format!("https://example.com/{i}"),
                &path,
                0,
                i as u64,
            );
        }
        assert_eq!(records.len(), MAX_DOWNLOADS);
        assert_eq!(records[0].id, 16);
        assert_eq!(records.last().unwrap().id, (MAX_DOWNLOADS + 15) as u64);
    }

    #[test]
    fn progress_updates_only_matching_active_record() {
        let mut records = Vec::new();
        let mut next_id = 0;
        let path = PathBuf::from(r"C:\Downloads\same.bin");
        let first = begin_record(&mut records, &mut next_id, "https://example.com/a.bin", &path, 1000, 1);
        let second = begin_record(&mut records, &mut next_id, "https://example.com/a.bin", &path, 0, 2);

        let updated = update_progress(&mut records, first.id, 250, 1000).expect("updated");
        assert_eq!(updated.received_bytes, 250);
        assert_eq!(updated.total_bytes, 1000);
        assert_eq!(records[1].received_bytes, 0);
        assert_eq!(records[1].total_bytes, 0);

        // 总量未知（0）不清掉已记录的总量；收到字节超过总量时夹取。
        let updated = update_progress(&mut records, first.id, 2000, 0).expect("updated");
        assert_eq!(updated.received_bytes, 1000);
        assert_eq!(updated.total_bytes, 1000);

        // 总量稍后变已知。
        let updated = update_progress(&mut records, second.id, 300, 600).expect("updated");
        assert_eq!(updated.received_bytes, 300);
        assert_eq!(updated.total_bytes, 600);

        // 已结束记录忽略进度。
        finish_record_by_id(&mut records, first.id, true, None, None, 10);
        assert!(update_progress(&mut records, first.id, 10, 1000).is_none());
        assert_eq!(second.id, first.id + 1);
    }

    #[test]
    fn finish_by_id_distinguishes_canceled_and_failed_reasons() {
        let mut records = Vec::new();
        let mut next_id = 0;
        let url = "https://example.com/file.bin";
        let path = PathBuf::from(r"C:\Downloads\file.bin");
        let a = begin_record(&mut records, &mut next_id, url, &path, 500, 1);
        let b = begin_record(&mut records, &mut next_id, url, &path, 500, 2);
        let c = begin_record(&mut records, &mut next_id, url, &path, 500, 3);

        update_progress(&mut records, a.id, 500, 500);
        let done = finish_record_by_id(&mut records, a.id, true, None, Some(&path), 10).unwrap();
        assert_eq!(done.state, DownloadState::Finished);
        assert_eq!(done.received_bytes, 500);
        assert_eq!(done.interrupt_reason, None);

        let canceled = finish_record_by_id(
            &mut records,
            b.id,
            false,
            Some(INTERRUPT_USER_CANCELED),
            None,
            11,
        )
        .unwrap();
        assert_eq!(canceled.state, DownloadState::Canceled);
        assert_eq!(canceled.interrupt_reason.as_deref(), Some(INTERRUPT_USER_CANCELED));

        let failed = finish_record_by_id(&mut records, c.id, false, Some("network"), None, 12).unwrap();
        assert_eq!(failed.state, DownloadState::Failed);
        assert_eq!(failed.interrupt_reason.as_deref(), Some("network"));
    }

    #[test]
    fn finish_by_id_with_unknown_total_fills_total_from_received() {
        let mut records = Vec::new();
        let mut next_id = 0;
        let path = PathBuf::from(r"C:\Downloads\chunked.bin");
        let record = begin_record(&mut records, &mut next_id, "https://example.com/chunked", &path, 0, 1);
        update_progress(&mut records, record.id, 321, 0);
        let done = finish_record_by_id(&mut records, record.id, true, None, None, 2).unwrap();
        assert_eq!(done.state, DownloadState::Finished);
        assert_eq!(done.total_bytes, 321);
        assert_eq!(done.received_bytes, 321);
    }

    #[test]
    fn classify_interrupt_reason_maps_categories() {
        assert_eq!(classify_interrupt_reason(26), "userCanceled");
        for raw in 12..=16 {
            assert_eq!(classify_interrupt_reason(raw), "network", "raw={raw}");
        }
        for raw in [1, 2, 3, 4, 5, 6, 7, 9, 10, 11] {
            assert_eq!(classify_interrupt_reason(raw), "file", "raw={raw}");
        }
        assert_eq!(classify_interrupt_reason(8), "policy");
        for raw in 17..=25 {
            assert_eq!(classify_interrupt_reason(raw), "server", "raw={raw}");
        }
        for raw in [0, 27, 28, 29, -1, 999] {
            assert_eq!(classify_interrupt_reason(raw), "other", "raw={raw}");
        }
    }

    #[test]
    fn persisted_downloads_roundtrip_with_new_fields() {
        let mut records = Vec::new();
        let mut next_id = 0;
        let path = PathBuf::from(r"C:\Users\test\Downloads\big.iso");
        let a = begin_record(&mut records, &mut next_id, "https://example.com/big.iso", &path, 4096, 100);
        update_progress(&mut records, a.id, 2048, 4096);
        let b = begin_record(&mut records, &mut next_id, "https://example.com/two.bin", &path, 0, 101);
        finish_record_by_id(&mut records, b.id, false, Some("server"), None, 200);

        let stored = BrowserDownloads {
            version: DOWNLOADS_VERSION,
            records: records.clone(),
        };
        let value = downloads_to_value(&stored);
        assert_eq!(value["version"], DOWNLOADS_VERSION);
        assert_eq!(value["records"][0]["receivedBytes"], 2048);
        assert_eq!(value["records"][0]["totalBytes"], 4096);
        assert_eq!(value["records"][1]["state"], "failed");
        assert_eq!(value["records"][1]["interruptReason"], "server");

        let loaded = downloads_from_value(Some(value));
        assert_eq!(loaded, stored);
    }

    #[test]
    fn downloads_from_value_tolerates_bad_entries() {
        assert_eq!(downloads_from_value(None), BrowserDownloads::empty());
        assert_eq!(downloads_from_value(Some(serde_json::json!("garbage"))), BrowserDownloads::empty());
        assert_eq!(downloads_from_value(Some(serde_json::json!({"records": "no"}))), BrowserDownloads::empty());

        let value = serde_json::json!({
            "version": 99,
            "records": [
                { "id": 3, "url": "https://example.com/good.bin", "fileName": "../bad:name?.txt", "path": "C:\\Downloads\\good.bin", "state": "finished", "startedAt": 10, "finishedAt": 20, "receivedBytes": 800, "totalBytes": 500 },
                { "id": 3, "url": "https://example.com/dup.bin", "fileName": "dup.bin", "path": "C:\\Downloads\\dup.bin", "state": "requested", "startedAt": 11, "finishedAt": null },
                { "id": 4, "url": "", "state": "failed" },
                { "id": 5, "url": "https://example.com/weird.bin", "fileName": "", "path": "C:\\Downloads\\weird.bin", "state": "paused", "startedAt": "bad", "receivedBytes": -5, "totalBytes": "loud" },
                "not-an-object",
                { "id": 6, "url": "https://example.com/missing-state.bin", "path": "C:\\Downloads\\x.bin" }
            ]
        });
        let loaded = downloads_from_value(Some(value));
        assert_eq!(loaded.version, DOWNLOADS_VERSION);
        assert_eq!(loaded.records.len(), 3);

        let good = &loaded.records[0];
        assert_eq!(good.id, 3);
        assert_eq!(good.state, DownloadState::Finished);
        assert_eq!(good.received_bytes, 500);
        assert_eq!(good.total_bytes, 500);
        assert!(!good.file_name.contains(':') && !good.file_name.contains('?'));

        let weird = &loaded.records[1];
        assert_eq!(weird.id, 5);
        assert_eq!(weird.state, DownloadState::Failed);
        assert_eq!(weird.interrupt_reason.as_deref(), Some("other"));
        assert_eq!(weird.file_name, "weird.bin");
        assert_eq!(weird.received_bytes, 0);
        assert_eq!(weird.total_bytes, 0);
        assert_eq!(weird.started_at, 0);

        let missing = &loaded.records[2];
        assert_eq!(missing.id, 6);
        assert_eq!(missing.state, DownloadState::Failed);
        assert_eq!(missing.interrupt_reason.as_deref(), Some("other"));
    }

    #[test]
    fn normalize_on_load_marks_interrupted_and_returns_next_id_base() {
        let mut records = Vec::new();
        let mut next_id = 0;
        let path = PathBuf::from(r"C:\Downloads\a.bin");
        let done = begin_record(&mut records, &mut next_id, "https://example.com/a.bin", &path, 100, 1);
        finish_record_by_id(&mut records, done.id, true, None, None, 2);
        let active = begin_record(&mut records, &mut next_id, "https://example.com/b.bin", &path, 500, 3);

        let base = normalize_on_load(&mut records, 999);
        assert_eq!(base, active.id);
        assert_eq!(records[0].state, DownloadState::Finished);
        assert_eq!(records[1].state, DownloadState::Failed);
        assert_eq!(records[1].interrupt_reason.as_deref(), Some(INTERRUPT_APP_RESTARTED));
        assert_eq!(records[1].finished_at, Some(999));

        let mut fresh = Vec::new();
        let mut next = base;
        let next_record = begin_record(&mut fresh, &mut next, "https://example.com/c.bin", &path, 0, 1000);
        assert_eq!(next_record.id, active.id + 1);

        let mut empty: Vec<DownloadRecord> = Vec::new();
        assert_eq!(normalize_on_load(&mut empty, 1), 0);
    }

    #[test]
    fn remove_terminal_records_keeps_only_in_progress() {
        let mut records = Vec::new();
        let mut next_id = 0;
        let path = PathBuf::from(r"C:\Downloads\a.bin");
        let a = begin_record(&mut records, &mut next_id, "https://example.com/a.bin", &path, 0, 1);
        let b = begin_record(&mut records, &mut next_id, "https://example.com/b.bin", &path, 0, 2);
        let c = begin_record(&mut records, &mut next_id, "https://example.com/c.bin", &path, 0, 3);
        finish_record_by_id(&mut records, a.id, true, None, None, 4);
        finish_record_by_id(&mut records, c.id, false, Some(INTERRUPT_USER_CANCELED), None, 5);

        remove_terminal_records(&mut records);
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].id, b.id);
        assert_eq!(records[0].state, DownloadState::Requested);
    }
}