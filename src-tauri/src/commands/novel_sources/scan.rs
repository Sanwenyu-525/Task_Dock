//! 有界目录扫描：walk、严格解码哈希、去重、状态机、取消与预算。
//!
//! 约束（Phase 0 冻结）：
//! - 不跟随符号链接；隐藏目录默认跳过；深度、文件数、总字节与时长都有硬上限；
//! - 只读取扩展名白名单内的文件；单文件超过 5 MiB 标 `too_large`，不读入内存；
//! - 文件的 `content_hash` 是「解码后文本」的 SHA-256，同一文本四种编码哈希一致；
//! - 扫描不建章、不改正文；缺失/移动只打标；移动且新旧路径唯一时只把溯源迁到新路径。

use std::cell::Cell;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rusqlite::params;

use super::scan_lifecycle::{ensure_scan_running_in_conn, run_scan_blocking, ScanAuthorization};
use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

const MAX_SCAN_DURATION: Duration = Duration::from_secs(60);
const FLUSH_EVERY: usize = 200;

#[derive(Debug, Clone)]
pub struct RootConfig {
    pub id: String,
    pub project_id: String,
    pub folder_path: String,
    pub recursive: bool,
    pub max_depth: i64,
    pub include_hidden: bool,
    pub include_extensions: Vec<String>,
    pub exclude_patterns: Vec<String>,
    pub enabled: bool,
}

#[derive(Debug, Clone)]
struct WalkedFile {
    absolute_path: PathBuf,
    relative_path: String,
    file_name: String,
    ext: String,
    size_bytes: u64,
    modified_ms: Option<i64>,
    file_identity: Option<String>,
}

#[derive(Debug, Clone)]
struct ExistingFile {
    id: String,
    relative_path: String,
    size_bytes: i64,
    modified_ms: Option<i64>,
    content_hash: Option<String>,
    parse_status: String,
    file_identity: Option<String>,
    candidate_kind: Option<String>,
    candidate_reason: String,
}

#[derive(Debug, Clone)]
pub(super) struct PendingRow {
    pub file: WalkedFile,
    pub previous: Option<ExistingFile>,
    pub parse_status: String,
    pub content_hash: Option<String>,
    pub error_code: Option<String>,
    pub candidate_kind: Option<String>,
    pub candidate_reason: String,
}

#[derive(Debug, Default)]
struct Counters {
    files_seen: i64,
    files_skipped: i64,
    files_failed: i64,
    files_new: i64,
    files_changed: i64,
    files_unchanged: i64,
    files_missing: i64,
    files_duplicate: i64,
    bytes_read: i64,
    budget_exceeded: bool,
    // A directory enumeration error invalidates negative file-presence evidence.
    walk_incomplete: bool,
}

pub fn run_scan_worker(
    db: Arc<Db>,
    project_id: String,
    root_id: String,
    scan_id: String,
    cancel: Arc<AtomicBool>,
) {
    if let Err(error) = run_scan_blocking(&db, &project_id, &root_id, &scan_id, &cancel) {
        tracing::warn!(%scan_id, %error, "来源扫描未能完成状态收敛");
    }
    super::scan_registry::remove(&scan_id);
}

pub(super) fn run_claimed_scan(
    db: &Db,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
    cancel: &AtomicBool,
    authorize: ScanAuthorization<'_>,
) -> AppResult<()> {
    run_claimed_scan_with_dir_reader(
        db,
        project_id,
        root_id,
        scan_id,
        cancel,
        authorize,
        &|path| fs::read_dir(path),
    )
}

fn run_claimed_scan_with_dir_reader(
    db: &Db,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
    cancel: &AtomicBool,
    authorize: ScanAuthorization<'_>,
    read_directory: &dyn Fn(&Path) -> std::io::Result<fs::ReadDir>,
) -> AppResult<()> {
    let result = scan_inner(
        db,
        project_id,
        root_id,
        scan_id,
        cancel,
        authorize,
        read_directory,
    );
    let status = match result {
        Ok(()) => "succeeded",
        Err(ref error) if is_cancel(error) => "cancelled",
        Err(ref error) if error_code(error) == "source_walk_incomplete" => "partial",
        Err(_) => "failed",
    };
    db.with_transaction(|conn| {
        let current: String = conn.query_row(
            "SELECT status FROM novel_source_scan_runs WHERE id = ?1",
            params![scan_id],
            |row| row.get(0),
        )?;
        if current != "running" {
            return Ok(());
        }
        let budget: i64 = conn.query_row(
            "SELECT budget_exceeded FROM novel_source_scan_runs WHERE id = ?1",
            params![scan_id],
            |row| row.get(0),
        )?;
        if let Err(error) = &result {
            if error_code(error) == "source_root_permission" {
                conn.execute(
                    "UPDATE novel_source_root_settings
                     SET status = 'permission_denied', updated_at = ?2 WHERE id = ?1",
                    params![root_id, now_iso()],
                )?;
            }
        }
        let final_status = if status == "succeeded" && budget == 1 {
            "partial"
        } else {
            status
        };
        match result {
            Ok(()) => conn.execute(
                "UPDATE novel_source_scan_runs
                 SET status = ?2, finished_at = ?3
                 WHERE id = ?1",
                params![scan_id, final_status, now_iso()],
            )?,
            Err(e) => conn.execute(
                "UPDATE novel_source_scan_runs
                 SET status = ?2, finished_at = ?3, error_code = ?4, error_message = ?5
                 WHERE id = ?1",
                params![
                    scan_id,
                    final_status,
                    now_iso(),
                    error_code(&e),
                    e.to_string()
                ],
            )?,
        };
        Ok(())
    })
}

struct ScanCancellation<'a> {
    db: &'a Db,
    project_id: &'a str,
    root_id: &'a str,
    scan_id: &'a str,
    flag: &'a AtomicBool,
    authorize: ScanAuthorization<'a>,
    checks: Cell<usize>,
    last_read: Cell<Instant>,
}

impl<'a> ScanCancellation<'a> {
    fn new(
        db: &'a Db,
        project_id: &'a str,
        root_id: &'a str,
        scan_id: &'a str,
        flag: &'a AtomicBool,
        authorize: ScanAuthorization<'a>,
    ) -> Self {
        Self {
            db,
            project_id,
            root_id,
            scan_id,
            flag,
            authorize,
            checks: Cell::new(0),
            last_read: Cell::new(Instant::now()),
        }
    }

    fn check_now(&self) -> AppResult<()> {
        self.db.with_read(|conn| self.check_in_conn(conn))?;
        self.checks.set(0);
        self.last_read.set(Instant::now());
        Ok(())
    }

    fn check_in_conn(&self, conn: &rusqlite::Connection) -> AppResult<()> {
        check_cancel(self.flag)?;
        ensure_scan_running_in_conn(conn, self.project_id, self.root_id, self.scan_id)?;
        (self.authorize)(conn)
    }

    fn checkpoint(&self) -> AppResult<()> {
        check_cancel(self.flag)?;
        let checks = self.checks.get() + 1;
        self.checks.set(checks);
        if checks >= 32 || self.last_read.get().elapsed() >= Duration::from_millis(100) {
            self.check_now()?;
        }
        Ok(())
    }
}

fn is_cancel(error: &AppError) -> bool {
    matches!(error, AppError::Validation(message) if message.starts_with("scan_cancelled"))
}

fn error_code(error: &AppError) -> &'static str {
    match error {
        AppError::Forbidden(_) => "source_access_revoked",
        AppError::Validation(message) if message.starts_with("scan_cancelled") => "cancelled",
        AppError::Validation(message) if message.starts_with("source_root_missing") => {
            "source_root_missing"
        }
        AppError::Validation(message) if message.starts_with("source_root_permission") => {
            "source_root_permission"
        }
        AppError::Validation(message) if message.starts_with("source_walk_incomplete") => {
            "source_walk_incomplete"
        }
        AppError::Validation(message) if message.starts_with("scan_budget") => "budget_exceeded",
        _ => "scan_failed",
    }
}
fn check_cancel(cancel: &AtomicBool) -> AppResult<()> {
    if cancel.load(Ordering::Relaxed) {
        Err(AppError::Validation("scan_cancelled".into()))
    } else {
        Ok(())
    }
}

fn error_code_for_read(error: &AppError) -> String {
    match error {
        AppError::Validation(message) if message.starts_with("source_encoding_invalid") => {
            "source_encoding_invalid".into()
        }
        AppError::Validation(message) if message.starts_with("source_binary_nul") => {
            "source_binary_nul".into()
        }
        _ => "source_unreadable".into(),
    }
}

fn system_time_ms(time: std::time::SystemTime) -> Option<i64> {
    time.duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_millis() as i64)
}

mod persist;
mod runner;
mod walk;

#[cfg(test)]
mod lifecycle_tests;

use self::runner::scan_inner;

pub fn relative_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .map(|value| {
            value
                .components()
                .map(|component| component.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_else(|_| path.to_string_lossy().replace('\\', "/"))
}

pub fn is_excluded(patterns: &[String], file_name: &str, relative_path: &str) -> bool {
    patterns.iter().any(|pattern| {
        let pattern = pattern.trim();
        if pattern.is_empty() {
            return false;
        }
        if pattern.contains('/') {
            glob_match(pattern, relative_path)
        } else {
            glob_match(pattern, file_name) || glob_match(pattern, relative_path)
        }
    })
}

/// 简化 glob：`*` 任意串、`?` 单字符；大小写不敏感（Windows 语义）。
fn glob_match(pattern: &str, text: &str) -> bool {
    let pattern: Vec<char> = pattern.to_lowercase().chars().collect();
    let text: Vec<char> = text.to_lowercase().chars().collect();
    let (mut p, mut t) = (0usize, 0usize);
    let mut star: Option<usize> = None;
    let mut star_text = 0usize;
    while t < text.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == text[t]) {
            p += 1;
            t += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some(p);
            star_text = t;
            p += 1;
        } else if let Some(star_pos) = star {
            p = star_pos + 1;
            star_text += 1;
            t = star_text;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == '*' {
        p += 1;
    }
    p == pattern.len()
}

pub fn normalize_root_path(raw: &str) -> AppResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("来源目录不能为空".into()));
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(AppError::Validation("来源目录必须是绝对路径".into()));
    }
    let canonical = fs::canonicalize(&path).map_err(|_| {
        AppError::Validation("source_root_missing: 来源目录不存在或不可访问".into())
    })?;
    if !canonical.is_dir() {
        return Err(AppError::Validation("来源目录不是文件夹".into()));
    }
    if canonical.parent().is_none() {
        return Err(AppError::Validation(
            "不能把文件系统根目录登记为来源".into(),
        ));
    }
    Ok(canonical)
}

pub fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    text.strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| text.strip_prefix(r"\\?\").map(str::to_string))
        .unwrap_or(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glob_supports_star_and_question() {
        assert!(glob_match("*.txt", "a.txt"));
        assert!(glob_match("第?章*.md", "第1章 雪夜.md"));
        assert!(glob_match("draft/*.txt", "draft/a.txt"));
        assert!(!glob_match("*.txt", "a.md"));
    }

    #[test]
    fn excluded_checks_name_and_path() {
        assert!(is_excluded(&["*.tmp".into()], "a.tmp", "a.tmp"));
        assert!(is_excluded(&["draft/*".into()], "a.txt", "draft/a.txt"));
        assert!(!is_excluded(&["*.tmp".into()], "a.txt", "draft/a.txt"));
    }
}
