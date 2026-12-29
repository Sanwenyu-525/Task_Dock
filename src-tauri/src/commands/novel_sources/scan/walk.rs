use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::error::{AppError, AppResult};

use super::super::types::{MAX_SOURCE_FILES, MAX_WALK_ENTRIES};
use super::{
    is_excluded, relative_path, system_time_ms, Counters, RootConfig, ScanCancellation, WalkedFile,
    MAX_SCAN_DURATION,
};
pub(super) fn walk(
    root_path: &Path,
    root: &RootConfig,
    cancel: &ScanCancellation<'_>,
    started: Instant,
    counters: &mut Counters,
    out: &mut Vec<WalkedFile>,
    read_directory: &dyn Fn(&Path) -> std::io::Result<fs::ReadDir>,
) -> AppResult<()> {
    let mut stack: Vec<(PathBuf, usize)> = vec![(root_path.to_path_buf(), 0)];
    let mut entries_seen = 0usize;

    while let Some((dir, depth)) = stack.pop() {
        cancel.checkpoint()?;
        if started.elapsed() > MAX_SCAN_DURATION {
            counters.budget_exceeded = true;
            break;
        }
        let read_dir = match read_directory(&dir) {
            Ok(read_dir) => read_dir,
            Err(error) => {
                if depth == 0 {
                    return Err(AppError::Validation(format!(
                        "source_root_permission: 无法读取来源目录（{error}）"
                    )));
                }
                counters.walk_incomplete = true;
                counters.files_skipped += 1;
                continue;
            }
        };
        for entry in read_dir {
            entries_seen += 1;
            if entries_seen > MAX_WALK_ENTRIES {
                counters.budget_exceeded = true;
                return Ok(());
            }
            if out.len() >= MAX_SOURCE_FILES {
                counters.budget_exceeded = true;
                return Ok(());
            }
            cancel.checkpoint()?;
            if started.elapsed() > MAX_SCAN_DURATION {
                counters.budget_exceeded = true;
                return Ok(());
            }
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => {
                    counters.walk_incomplete = true;
                    counters.files_skipped += 1;
                    continue;
                }
            };
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(_) => {
                    counters.walk_incomplete = true;
                    counters.files_skipped += 1;
                    continue;
                }
            };
            if file_type.is_symlink() {
                counters.files_skipped += 1;
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !root.include_hidden && name.starts_with('.') {
                counters.files_skipped += 1;
                continue;
            }
            let path = entry.path();
            let relative = relative_path(root_path, &path);
            if is_excluded(&root.exclude_patterns, &name, &relative) {
                counters.files_skipped += 1;
                continue;
            }
            let metadata = match fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(_) => {
                    counters.walk_incomplete = true;
                    counters.files_failed += 1;
                    continue;
                }
            };
            if crate::shelf::is_reparse_point(&metadata) {
                counters.files_skipped += 1;
                continue;
            }
            if file_type.is_dir() {
                if !root.recursive {
                    counters.files_skipped += 1;
                    continue;
                }
                if depth + 1 > root.max_depth as usize {
                    counters.files_skipped += 1;
                    continue;
                }
                stack.push((path, depth + 1));
                continue;
            }
            if !file_type.is_file() {
                counters.files_skipped += 1;
                continue;
            }
            let ext = path
                .extension()
                .map(|value| value.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if !root
                .include_extensions
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(&ext))
            {
                counters.files_skipped += 1;
                continue;
            }
            // The runner checks the actual guarded open object once and owns failure counting.
            let size_bytes = metadata.len();
            out.push(WalkedFile {
                absolute_path: path,
                relative_path: relative,
                file_name: name,
                ext,
                size_bytes,
                modified_ms: metadata.modified().ok().and_then(system_time_ms),
                file_identity: None,
            });
        }
    }
    Ok(())
}
