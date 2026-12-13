//! 原子写入与批量写入任务。

use super::*;

/// 工作篮写入任务的一条：文本或「复制已有文件」到固定目标路径。
///
/// 目标路径由上层（`transfer::execute`）用
/// [`crate::file_workspace::resolve_write_target`] 校验目录、清洗名称、按冲突策略解析，
/// 这里只做落盘与逐条结果，不重复冲突命名逻辑。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteEntry {
    /// 工作篮条目 id（写入结果按此回写状态，不用文件名做键）。
    pub item_id: String,
    /// 展示名（事件/报告中不出现完整路径）。
    pub label: String,
    /// 绝对目标路径（含文件名）。
    pub target: String,
    /// 文本内容（`text` 与 `copyFrom` 二选一）。
    #[serde(default)]
    pub text: Option<String>,
    /// 复制源（图片缓存或用户文件）。
    #[serde(default)]
    pub copy_from: Option<String>,
    /// 目标已存在时是否覆盖（`false` 时如实报告 skipped，不静默改名）。
    #[serde(default)]
    pub overwrite: bool,
    /// 该条是否为「合并文本」等无法逐条撤销的写入（仅用于报告文案）。
    #[serde(default)]
    pub merged: bool,
}

pub fn write_error_code(error: &std::io::Error) -> &'static str {
    match error.kind() {
        std::io::ErrorKind::NotFound => "FS_OP_SOURCE_MISSING",
        std::io::ErrorKind::PermissionDenied => "FS_OP_ACCESS_DENIED",
        std::io::ErrorKind::AlreadyExists => "FS_OP_CONFLICT",
        _ => match error.raw_os_error() {
            Some(32) | Some(33) => "FS_OP_FILE_BUSY",
            Some(112) => "FS_OP_IO",
            _ => "FS_OP_IO",
        },
    }
}

/// 原子替换：同目录临时文件写透后再替换目标。
///
/// - 临时文件与目标同目录 → 同卷，`MoveFileExW(REPLACE_EXISTING)` 才是原子替换；
/// - 先 `sync_all`，磁盘满/写入中断只会留下临时文件，不会截断旧文件；
/// - 替换失败保留原文件（绝不像旧实现那样先 `remove_file` 再 rename）；
/// - 任何失败都清理临时文件，不留 `.tdpart-*` 残留。
pub fn replace_with_temp(temp: &std::path::Path, target: &std::path::Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING};
        let from: Vec<u16> = temp.as_os_str().encode_wide().chain([0]).collect();
        let to: Vec<u16> = target.as_os_str().encode_wide().chain([0]).collect();
        unsafe {
            MoveFileExW(
                PCWSTR(from.as_ptr()),
                PCWSTR(to.as_ptr()),
                MOVEFILE_REPLACE_EXISTING,
            )
        }
        .map_err(|e| std::io::Error::other(format!("替换目标文件失败: {e}")))
    }
    #[cfg(not(windows))]
    {
        std::fs::rename(temp, target)
    }
}

/// 写透后再按冲突策略原子提交，避免预检后出现的同名文件被覆盖。
pub fn write_atomic(
    target: &std::path::Path,
    text: Option<&str>,
    copy_from: Option<&std::path::Path>,
    overwrite: bool,
) -> std::io::Result<()> {
    use std::io::Write;

    let parent = target
        .parent()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "目标没有父目录"))?;
    let base = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "write".into());
    let temp = parent.join(format!(".{base}.tdpart-{}", uuid::Uuid::new_v4()));

    let result = (|| -> std::io::Result<()> {
        if let Some(body) = text {
            let mut file = std::fs::File::create(&temp)?;
            file.write_all(body.as_bytes())?;
            file.sync_all()?;
        } else if let Some(source) = copy_from {
            std::fs::copy(source, &temp)?;
            // FlushFileBuffers 需要写句柄：只读打开会返回 ERROR_ACCESS_DENIED。
            std::fs::OpenOptions::new()
                .write(true)
                .open(&temp)?
                .sync_all()?;
            // 拷贝完整性校验：大小不一致视为失败，绝不替换目标。
            let expected = std::fs::metadata(source)?.len();
            let actual = std::fs::metadata(&temp)?.len();
            if expected != actual {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("临时文件大小不一致（{actual}/{expected}）"),
                ));
            }
        } else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "没有可写入的内容",
            ));
        }
        if overwrite {
            replace_with_temp(&temp, target)
        } else {
            crate::file_workspace::commit_file(&temp, target, crate::file_workspace::Conflict::Skip)
        }
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

pub fn write_one(
    entry: &WriteEntry,
    cancelled: &dyn Fn() -> bool,
) -> crate::file_workspace::FsEntryReport {
    use crate::file_workspace::FsEntryReport;
    let mut report = FsEntryReport {
        source: entry.item_id.clone(),
        target: Some(entry.target.clone()),
        status: "failed",
        reason: None,
        code: None,
        stage: Some("prepare".into()),
    };
    if cancelled() {
        report.reason = Some("已取消，未执行".into());
        report.code = Some("FS_OP_CANCELLED".into());
        report.status = "skipped";
        return report;
    }
    let target = std::path::Path::new(&entry.target);
    let Some(parent) = target.parent() else {
        report.reason = Some("目标路径没有父目录".into());
        report.code = Some("FS_OP_VALIDATION".into());
        return report;
    };
    if !parent.is_dir() {
        report.reason = Some("目标目录不存在或不可访问".into());
        report.code = Some("FS_OP_TARGET_MISSING".into());
        return report;
    }
    if target.file_name().is_none() {
        report.reason = Some("目标缺少文件名".into());
        report.code = Some("FS_OP_VALIDATION".into());
        return report;
    }
    if target.exists() {
        if !entry.overwrite {
            report.status = "skipped";
            report.reason = Some("目标已存在，按跳过策略未覆盖".into());
            report.code = Some("FS_OP_CONFLICT".into());
            return report;
        }
        if target.is_dir() {
            report.reason = Some("目标已存在且是目录，不能用文件覆盖".into());
            report.code = Some("FS_OP_CONFLICT".into());
            return report;
        }
        // 覆盖前先清只读属性：Windows 下只读文件无法直接截断写。
        if let Ok(meta) = std::fs::metadata(target) {
            let mut perms = meta.permissions();
            if perms.readonly() {
                #[allow(clippy::permissions_set_readonly_false)]
                perms.set_readonly(false);
                let _ = std::fs::set_permissions(target, perms);
            }
        }
    }
    report.stage = Some("write".into());
    let source_path = entry.copy_from.as_deref().map(std::path::Path::new);
    if let Some(source) = source_path {
        if !source.is_file() {
            report.reason = Some("来源文件不存在".into());
            report.code = Some("FS_OP_SOURCE_MISSING".into());
            return report;
        }
    }
    // 文本与图片复制都走「同目录临时文件 + 写透 + 原子替换」：
    // 覆盖过程中不会出现截断的旧文件，替换失败也保留原文件。
    let result = write_atomic(target, entry.text.as_deref(), source_path, entry.overwrite);
    match result {
        Ok(_) => {
            report.status = "ok";
            report.code = Some("OK".into());
            report.reason = None;
            report.stage = None;
        }
        Err(e) => {
            report.code = Some(write_error_code(&e).into());
            report.reason = Some(format!("写入失败: {e}"));
        }
    }
    report
}

/// 工作篮写入任务：逐条独立落盘，条目间可取消，部分成功如实报告。
pub fn start_write(
    app: &AppHandle,
    entries: Vec<WriteEntry>,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    if entries.is_empty() {
        return Err(AppError::Validation("没有要写入的内容".into()));
    }
    if entries.len() > crate::file_workspace::MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单批最多 {} 项",
            crate::file_workspace::MAX_OP_PATHS
        )));
    }
    submit(
        app,
        JobSpec {
            kind: "write",
            total: entries.len(),
            message: None,
            cancelable: true,
        },
        move |app, worker| {
            let started = std::time::Instant::now();
            let mut report = crate::file_workspace::FsOpReport {
                operation_id: operation_id.clone().unwrap_or_else(|| worker.snapshot().id),
                attempted: entries.len(),
                ok: 0,
                failed: 0,
                skipped: 0,
                partial: 0,
                entries: Vec::new(),
            };
            let last_emit = std::cell::Cell::new(std::time::Instant::now());
            for entry in &entries {
                if worker.should_stop() {
                    let skipped = crate::file_workspace::FsEntryReport {
                        source: entry.item_id.clone(),
                        target: Some(entry.target.clone()),
                        status: "skipped",
                        reason: Some("已取消，未执行".into()),
                        code: Some("FS_OP_CANCELLED".into()),
                        stage: Some("prepare".into()),
                    };
                    report.skipped += 1;
                    report.entries.push(skipped.clone());
                    record_result(worker, entry_of(&skipped));
                    continue;
                }
                let result = write_one(entry, &|| worker.should_stop());
                if !entry.overwrite {
                    worker.record_created_file(&result);
                }
                match result.status {
                    "ok" => report.ok += 1,
                    "skipped" => report.skipped += 1,
                    _ => report.failed += 1,
                }
                record_result(worker, entry_of(&result));
                report.entries.push(result);
                if last_emit.get().elapsed() >= std::time::Duration::from_millis(100) {
                    emit_progress(app, worker);
                    last_emit.set(std::time::Instant::now());
                }
            }
            *worker
                .inner
                .report
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(report);
            finish(worker, worker.cancel_requested());
            emit_progress(app, worker);
            emit_job_diagnostic("write", operation_id.as_deref(), None, worker, started);
        },
    )
}

#[cfg(test)]
pub fn write_one_for_test(entry: &WriteEntry) -> crate::file_workspace::FsEntryReport {
    write_one(entry, &|| false)
}
