//! ZIP 归档作业复用统一文件队列；完整路径结果只供按需 IPC 查询。

use super::*;
use crate::file_workspace::archive::{self, FsArchiveResult};

pub fn start_compress(
    app: &AppHandle,
    paths: Vec<String>,
    protected: Vec<PathBuf>,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    let paths = prepare_compress_paths(&paths)?;
    let source = paths[0].to_string_lossy().into_owned();
    submit_archive(app, "compress", source, operation_id, move |cancelled| {
        archive::compress_paths(&paths, &protected, cancelled)
    })
}

pub fn start_extract(
    app: &AppHandle,
    path: String,
    target_parent: Option<String>,
    expected_version: String,
    protected: Vec<PathBuf>,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    validate_archive_version(&expected_version)?;
    let path = crate::file_workspace::validate_abs_path(&path)?;
    let source = path.to_string_lossy().into_owned();
    let target_parent = target_parent
        .as_deref()
        .map(crate::file_workspace::validate_abs_path)
        .transpose()?;
    submit_archive(app, "extract", source, operation_id, move |cancelled| {
        archive::extract_zip(
            &path,
            target_parent.as_deref(),
            &protected,
            &expected_version,
            cancelled,
        )
    })
}

fn validate_archive_version(version: &str) -> AppResult<()> {
    if version.trim().is_empty() || version.len() > 160 {
        return Err(AppError::Validation(
            "ZIP 源版本标记无效，请重新预览".into(),
        ));
    }
    Ok(())
}

/// 入队前只做既有词法检查；存在性、重解析点及受保护目录检查留在线程池。
fn prepare_compress_paths(paths: &[String]) -> AppResult<Vec<PathBuf>> {
    if paths.is_empty() || paths.len() > crate::file_workspace::MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单次压缩请选择 1 至 {} 个项目",
            crate::file_workspace::MAX_OP_PATHS
        )));
    }
    paths
        .iter()
        .map(|path| crate::file_workspace::validate_abs_path(path))
        .collect()
}

fn submit_archive(
    app: &AppHandle,
    kind: &'static str,
    source: String,
    operation_id: Option<String>,
    work: impl FnOnce(&dyn Fn() -> bool) -> AppResult<FsArchiveResult> + Send + 'static,
) -> AppResult<JobSnapshot> {
    submit(
        app,
        JobSpec {
            kind,
            // 一个完整归档是原子作业；引擎未提供逐条进度，不伪造字节进度。
            total: 1,
            message: None,
            cancelable: true,
        },
        move |app, worker| {
            let started = std::time::Instant::now();
            let cancellation_observed = std::cell::Cell::new(false);
            let result = work(&|| {
                let stopped = worker.should_stop();
                if stopped {
                    cancellation_observed.set(true);
                }
                stopped
            });
            record_archive_outcome(
                worker,
                result,
                cancellation_observed.get(),
                &source,
                operation_id.as_deref(),
            );
            emit_progress(app, worker);
            emit_job_diagnostic(kind, operation_id.as_deref(), None, worker, started);
        },
    )
}

fn record_archive_outcome(
    worker: &JobHandle,
    result: AppResult<FsArchiveResult>,
    cancellation_observed: bool,
    source: &str,
    operation_id: Option<&str>,
) {
    use crate::file_workspace::{FsEntryReport, FsOpReport};

    // 只有引擎观察到取消并返回 Conflict 才是取消；暂存清理失败为 Io，必须保留失败态。
    let cancelled = cancellation_observed && matches!(&result, Err(AppError::Conflict(_)));
    let entry = match result {
        Ok(result) => {
            let target = result.path.clone();
            *worker
                .inner
                .archive_result
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(result);
            // Ok 已表示产物发布成功。发布后才到达的取消请求不得把成功改写为取消。
            Some(FsEntryReport {
                source: source.into(),
                target: Some(target),
                status: "ok",
                reason: None,
                code: None,
                stage: Some("archive".into()),
            })
        }
        Err(_) if cancelled => None,
        Err(error) => Some(FsEntryReport {
            source: source.into(),
            target: None,
            status: "failed",
            reason: Some(error.to_string()),
            code: Some(error.code().to_owned()),
            stage: Some("archive".into()),
        }),
    };
    if let Some(entry) = &entry {
        record_result(
            worker,
            JobEntryResult {
                label: std::path::Path::new(source)
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "归档项目".into()),
                status: entry.status.into(),
                code: entry.code.clone().unwrap_or_else(|| "OK".into()),
                // 原因可能包含完整路径，只放进按需报告，不进入广播快照。
                message: entry
                    .reason
                    .as_ref()
                    .map(|_| "归档操作失败，请查看结果详情".into()),
            },
        );
    }
    let snapshot = worker.snapshot();
    *worker
        .inner
        .report
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(FsOpReport {
        operation_id: operation_id.unwrap_or(&snapshot.id).into(),
        attempted: snapshot.done,
        ok: snapshot.ok,
        failed: snapshot.failed,
        skipped: snapshot.skipped,
        partial: snapshot.partial,
        entries: entry.into_iter().collect(),
    });
    finish(worker, cancelled);
}

#[cfg(test)]
#[path = "archive_tests.rs"]
mod tests;
