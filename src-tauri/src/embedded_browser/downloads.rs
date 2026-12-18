//! 内嵌浏览器下载记录与文件命名（纯函数 + 内存环形记录，可单测）。

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const MAX_DOWNLOADS: usize = 100;
const MAX_FILE_NAME_CHARS: usize = 120;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DownloadState {
    Requested,
    Finished,
    Failed,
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

/// 请求开始：登记一条 requested 记录并返回。
pub fn begin_record(
    records: &mut Vec<DownloadRecord>,
    next_id: &mut u64,
    url: &str,
    path: &Path,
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
    };
    push_record(records, record.clone());
    record
}

/// 下载结束：优先更新同一 URL 最近的 requested 记录；找不到时追加一条终态记录。
pub fn finish_record(
    records: &mut Vec<DownloadRecord>,
    next_id: &mut u64,
    url: &str,
    path: Option<&Path>,
    success: bool,
    now_ms: u64,
) -> DownloadRecord {
    let state = if success {
        DownloadState::Finished
    } else {
        DownloadState::Failed
    };
    if let Some(index) = records
        .iter()
        .rposition(|r| r.url == url && r.state == DownloadState::Requested)
    {
        let record = &mut records[index];
        record.state = state;
        record.finished_at = Some(now_ms);
        if let Some(path) = path {
            record.path = path.to_string_lossy().to_string();
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                record.file_name = sanitize_file_name(name);
            }
        }
        return record.clone();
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
        state,
        started_at: now_ms,
        finished_at: Some(now_ms),
    };
    push_record(records, record.clone());
    record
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
        let started = begin_record(&mut records, &mut next_id, "https://example.com/report.pdf", &path, 100);
        assert_eq!(started.state, DownloadState::Requested);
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
            begin_record(&mut records, &mut next_id, &format!("https://example.com/{i}"), &path, i as u64);
        }
        assert_eq!(records.len(), MAX_DOWNLOADS);
        assert_eq!(records[0].id, 16);
        assert_eq!(records.last().unwrap().id, (MAX_DOWNLOADS + 15) as u64);
    }
}