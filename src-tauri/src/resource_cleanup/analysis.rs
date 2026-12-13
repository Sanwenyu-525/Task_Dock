//! 只读磁盘空间分析：给定一个目录，统计直接子目录占用与最大的文件。
//!
//! 边界：
//! - **只读**：只读取目录项元数据（名称、大小、类型），不打开文件内容、不写入、不删除；
//! - 不跟随符号链接 / reparse point（junction），避免把目录外的数据算进来或形成环；
//! - 条目/深度有硬上限；8 秒为协作预算，无法抢占单次系统 IO，超限显示已扫描部分；
//! - 无法读取的目录计入 `skipped_errors`，链接计入 `skipped_links`，不静默当成 0；
//! - 只接受本地盘符路径（`C:\...`）；网络/UNC 路径暂不支持，避免长时间阻塞。

use std::cmp::Reverse;
use std::collections::{BinaryHeap, VecDeque};
use std::fs::ReadDir;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{analysis_local_path::ensure_local_root, analysis_protection::ScanScope};
use crate::error::{AppError, AppResult};

/// 单次分析最多检查的文件系统条目数。
const MAX_ENTRIES: usize = 240_000;
/// 单次分析时间预算；超时停止并标记不完整。
const TIME_BUDGET: Duration = Duration::from_secs(8);
/// 最大递归深度（防御异常深的目录链）。
const MAX_DEPTH: usize = 40;
/// 每个分支一轮最多执行的目录遍历步骤。
const BRANCH_BATCH: usize = 16;
/// 每个分支最多持有一个 ReadDir；限制同时打开的目录句柄。
const MAX_ACTIVE_BRANCHES: usize = 64;
/// 返回的直接子目录数量上限。
const MAX_FOLDERS: usize = 40;
/// 返回的最大文件数量上限。
const MAX_FILES: usize = 30;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskScanFolder {
    pub name: String,
    pub path: String,
    /// 未扫描（达到上限）时为 None：界面显示「未扫描」，不能当成 0 B。
    pub bytes: Option<u64>,
    pub files: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskScanFile {
    pub name: String,
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskScanReport {
    /// 实际扫描的目录（去除末尾分隔符，保留盘符根）。
    pub path: String,
    /// 上一级目录；盘符根为 null。
    pub parent: Option<String>,
    pub sampled_at: String,
    pub total_bytes: u64,
    pub total_files: u64,
    /// 扫描中发现的子目录数（不含扫描根和链接）。
    pub total_dirs: u64,
    /// 扫描根下直接存放的文件（如 pagefile.sys），不计入 `folders`。
    pub root_files_bytes: u64,
    pub root_files: u64,
    /// 跳过且未跟随的符号链接 / reparse point 数量。
    pub skipped_links: u64,
    /// 无法读取的目录/项数量（权限、IO 错误）。
    pub skipped_errors: u64,
    /// 达到条目/时间/深度上限：结果为已扫描部分。
    pub truncated: bool,
    /// 用户取消时保留已统计部分，不宣称完整。
    pub cancelled: bool,
    /// 排除的应用数据目录或其内部项；不包含这些树的名称、文件数和规模。
    pub excluded_protected: u64,
    pub elapsed_ms: u64,
    /// 直接子目录，按占用降序。
    pub folders: Vec<DiskScanFolder>,
    /// 最大的文件，按大小降序。
    pub files: Vec<DiskScanFile>,
}

struct Walk {
    started: Instant,
    entries_left: usize,
    budget: Duration,
    max_depth: usize,
    truncated: bool,
    skipped_links: u64,
    skipped_errors: u64,
    total_bytes: u64,
    total_files: u64,
    total_dirs: u64,
    root_files_bytes: u64,
    root_files: u64,
    largest: BinaryHeap<Reverse<(u64, PathBuf)>>,
    cancel: Option<Arc<AtomicBool>>,
    scope: ScanScope,
    excluded_protected: u64,
}

impl Walk {
    fn out_of_budget(&self) -> bool {
        self.entries_left == 0 || self.started.elapsed() >= self.budget || self.cancelled()
    }

    fn cancelled(&self) -> bool {
        self.cancel
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
    }

    fn remember_file(&mut self, size: u64, path: &Path) {
        if self.largest.len() < MAX_FILES {
            self.largest.push(Reverse((size, path.to_path_buf())));
        } else if let Some(Reverse((smallest, _))) = self.largest.peek() {
            if size > *smallest {
                self.largest.pop();
                self.largest.push(Reverse((size, path.to_path_buf())));
            }
        }
    }
}

/// 分析一个本地目录。只读；失败时返回可展示的错误。
pub fn scan(path: &Path) -> AppResult<DiskScanReport> {
    scan_with_limits(path, MAX_ENTRIES, TIME_BUDGET, MAX_DEPTH)
}

pub(super) fn scan_cancellable(
    path: &Path,
    cancel: Arc<AtomicBool>,
    protected: &[PathBuf],
) -> AppResult<DiskScanReport> {
    scan_controlled(
        path,
        MAX_ENTRIES,
        TIME_BUDGET,
        MAX_DEPTH,
        Some(cancel),
        protected,
    )
}

fn scan_with_limits(
    path: &Path,
    max_entries: usize,
    budget: Duration,
    max_depth: usize,
) -> AppResult<DiskScanReport> {
    scan_controlled(path, max_entries, budget, max_depth, None, &[])
}

fn scan_controlled(
    path: &Path,
    max_entries: usize,
    budget: Duration,
    max_depth: usize,
    cancel: Option<Arc<AtomicBool>>,
    protected: &[PathBuf],
) -> AppResult<DiskScanReport> {
    let started = Instant::now();
    let normalized = normalize_path(path)?;
    let root = Path::new(&normalized);
    ensure_local_root(root)?;
    let scope = ScanScope::new(root, protected)?;
    let metadata = std::fs::symlink_metadata(root)
        .map_err(|_| AppError::NotFound("目录不存在或不可读取".into()))?;
    if !metadata.is_dir() || crate::shelf::is_reparse_point(&metadata) {
        return Err(AppError::Validation("只能分析普通目录".into()));
    }

    let mut walk = Walk {
        started,
        entries_left: max_entries,
        budget,
        max_depth,
        truncated: false,
        skipped_links: 0,
        skipped_errors: 0,
        total_bytes: 0,
        total_files: 0,
        total_dirs: 0,
        root_files_bytes: 0,
        root_files: 0,
        largest: BinaryHeap::new(),
        cancel,
        scope,
        excluded_protected: 0,
    };

    // 先列出根的直接子目录，保证空目录也能显示。
    let mut branches = VecDeque::new();
    match std::fs::read_dir(root) {
        Ok(read_dir) => {
            for item in read_dir {
                if walk.out_of_budget() {
                    walk.truncated = true;
                    break;
                }
                walk.entries_left -= 1;
                let Ok(item) = item else {
                    walk.skipped_errors = walk.skipped_errors.saturating_add(1);
                    continue;
                };
                let child = item.path();
                if walk.scope.excludes(&child) {
                    walk.excluded_protected += 1;
                    continue;
                }
                let Ok(child_meta) = std::fs::symlink_metadata(&child) else {
                    walk.skipped_errors = walk.skipped_errors.saturating_add(1);
                    continue;
                };
                if child_meta.file_type().is_symlink()
                    || crate::shelf::is_reparse_point(&child_meta)
                {
                    walk.skipped_links = walk.skipped_links.saturating_add(1);
                    continue;
                }
                if child_meta.is_dir() {
                    walk.total_dirs = walk.total_dirs.saturating_add(1);
                    branches.push_back(Branch {
                        folder: DiskScanFolder {
                            name: item.file_name().to_string_lossy().into_owned(),
                            path: child.to_string_lossy().into_owned(),
                            bytes: None,
                            files: None,
                        },
                        pending: VecDeque::from([(child, 1)]),
                        current: None,
                    });
                } else if child_meta.is_file() {
                    let size = child_meta.len();
                    walk.total_bytes = walk.total_bytes.saturating_add(size);
                    walk.total_files = walk.total_files.saturating_add(1);
                    walk.root_files_bytes = walk.root_files_bytes.saturating_add(size);
                    walk.root_files = walk.root_files.saturating_add(1);
                    walk.remember_file(size, &child);
                }
            }
        }
        Err(_) => {
            return Err(AppError::Unavailable("目录不可读取".into()));
        }
    }

    let mut folders = Vec::with_capacity(branches.len());
    let mut active: VecDeque<_> = branches
        .drain(..branches.len().min(MAX_ACTIVE_BRANCHES))
        .collect();
    while !walk.out_of_budget() {
        let Some(mut branch) = active.pop_front() else {
            break;
        };
        if branch.advance(&mut walk) {
            active.push_back(branch);
        } else {
            folders.push(branch.folder);
            if let Some(next) = branches.pop_front() {
                active.push_back(next);
            }
        }
    }
    if !active.is_empty() || !branches.is_empty() {
        walk.truncated = true;
        folders.extend(active.into_iter().map(|branch| branch.folder));
        folders.extend(branches.into_iter().map(|branch| branch.folder));
    }

    // 已扫描的按占用降序；未扫描的排在最后，避免被误读为 0 B 的「空目录」。
    folders.sort_by(|left, right| match (left.bytes, right.bytes) {
        (Some(a), Some(b)) => b
            .cmp(&a)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase())),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => left.name.to_lowercase().cmp(&right.name.to_lowercase()),
    });
    folders.truncate(MAX_FOLDERS);

    let mut files: Vec<DiskScanFile> = walk
        .largest
        .drain()
        .map(|Reverse((bytes, path))| DiskScanFile {
            name: path
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| path.to_string_lossy().to_string()),
            path: path.to_string_lossy().to_string(),
            bytes,
        })
        .collect();
    files.sort_by(|left, right| right.bytes.cmp(&left.bytes));

    Ok(DiskScanReport {
        path: normalized.clone(),
        parent: parent_display(root),
        sampled_at: chrono::Utc::now().to_rfc3339(),
        total_bytes: walk.total_bytes,
        total_files: walk.total_files,
        total_dirs: walk.total_dirs,
        root_files_bytes: walk.root_files_bytes,
        root_files: walk.root_files,
        skipped_links: walk.skipped_links,
        skipped_errors: walk.skipped_errors,
        truncated: walk.truncated,
        cancelled: walk.cancelled(),
        excluded_protected: walk.excluded_protected,
        elapsed_ms: started.elapsed().as_millis() as u64,
        folders,
        files,
    })
}

/// 顶层子树的扫描进度。只保留一个打开的目录，后续目录仅保存路径。
struct Branch {
    folder: DiskScanFolder,
    pending: VecDeque<(PathBuf, usize)>,
    current: Option<(ReadDir, usize)>,
}

impl Branch {
    /// 返回是否还有未遍历的目录或条目。
    fn advance(&mut self, walk: &mut Walk) -> bool {
        for _ in 0..BRANCH_BATCH {
            if walk.out_of_budget() {
                break;
            }
            let Some((entries, depth)) = self.current.as_mut() else {
                let Some((dir, depth)) = self.pending.pop_front() else {
                    return false;
                };
                if depth > walk.max_depth {
                    walk.truncated = true;
                    continue;
                }
                if walk.scope.excludes_current_dir(&dir) {
                    walk.excluded_protected += 1;
                    continue;
                }
                // 排队期间目录可能已被替换，打开前重新检查链接属性。
                let Ok(metadata) = std::fs::symlink_metadata(&dir) else {
                    walk.skipped_errors = walk.skipped_errors.saturating_add(1);
                    continue;
                };
                if metadata.file_type().is_symlink() || crate::shelf::is_reparse_point(&metadata) {
                    walk.skipped_links = walk.skipped_links.saturating_add(1);
                    continue;
                }
                match std::fs::read_dir(dir) {
                    Ok(entries) => {
                        self.folder.bytes.get_or_insert(0);
                        self.folder.files.get_or_insert(0);
                        self.current = Some((entries, depth));
                    }
                    Err(_) => walk.skipped_errors = walk.skipped_errors.saturating_add(1),
                }
                continue;
            };
            let Some(item) = entries.next() else {
                self.current = None;
                continue;
            };
            walk.entries_left -= 1;
            let Ok(item) = item else {
                walk.skipped_errors = walk.skipped_errors.saturating_add(1);
                continue;
            };
            let path = item.path();
            if walk.scope.excludes(&path) {
                walk.excluded_protected += 1;
                continue;
            }
            let Ok(metadata) = std::fs::symlink_metadata(&path) else {
                walk.skipped_errors = walk.skipped_errors.saturating_add(1);
                continue;
            };
            if metadata.file_type().is_symlink() || crate::shelf::is_reparse_point(&metadata) {
                walk.skipped_links = walk.skipped_links.saturating_add(1);
                continue;
            }
            if metadata.is_dir() {
                walk.total_dirs = walk.total_dirs.saturating_add(1);
                self.pending.push_back((path, *depth + 1));
            } else if metadata.is_file() {
                let size = metadata.len();
                let bytes = self.folder.bytes.get_or_insert(0);
                *bytes = bytes.saturating_add(size);
                let files = self.folder.files.get_or_insert(0);
                *files = files.saturating_add(1);
                walk.total_bytes = walk.total_bytes.saturating_add(size);
                walk.total_files = walk.total_files.saturating_add(1);
                walk.remember_file(size, &path);
            }
        }
        self.current.is_some() || !self.pending.is_empty()
    }
}

/// 去除末尾分隔符（盘符根保留 `C:\`），拒绝空路径与非本地盘符。
fn normalize_path(path: &Path) -> AppResult<String> {
    let raw = path.to_string_lossy().trim().to_string();
    if raw.is_empty() {
        return Err(AppError::Validation("目录路径为空".into()));
    }
    #[cfg(windows)]
    {
        let bytes = raw.as_bytes();
        let drive_only = bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
        if !drive_only
            && (bytes.len() < 3
                || !bytes[0].is_ascii_alphabetic()
                || bytes[1] != b':'
                || !matches!(bytes[2], b'\\' | b'/'))
        {
            return Err(AppError::Validation(
                "暂只支持本地磁盘目录（如 C:\\ 或 D:\\文件夹）".into(),
            ));
        }
    }
    let trimmed = raw.trim_end_matches(['\\', '/']);
    // `C:` → `C:\`；`C:\Users\` → `C:\Users`
    if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        return Ok(format!("{trimmed}\\"));
    }
    if trimmed.is_empty() {
        return Ok(raw);
    }
    Ok(trimmed.to_string())
}

fn parent_display(root: &Path) -> Option<String> {
    root.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(|parent| parent.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests;
