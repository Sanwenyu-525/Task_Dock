//! 删除、复制、移动与重命名。

use super::*;

/// 删除任务：普通文件路径（进入回收站或永久删除）。复用文件工作区实现。
pub fn start_delete(
    app: &AppHandle,
    paths: Vec<String>,
    permanent: bool,
    protected: Vec<PathBuf>,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    if paths.is_empty() {
        return Err(AppError::Validation("没有要删除的项目".into()));
    }
    let kind = if permanent {
        "delete_permanent"
    } else {
        "delete"
    };
    submit_with_retry(
        app,
        JobSpec {
            kind,
            total: paths.len(),
            message: None,
            cancelable: true,
        },
        Some(RetryPlan::Delete { permanent }),
        move |app, worker| {
            let started = std::time::Instant::now();
            let mut cancelled = false;
            let mut entries = Vec::new();
            for chunk in paths.chunks(DELETE_BATCH) {
                if worker.should_stop() {
                    cancelled = true;
                    break;
                }
                match crate::file_workspace::delete_paths(
                    chunk,
                    permanent,
                    operation_id.clone(),
                    &protected,
                ) {
                    Ok(report) => {
                        for entry in &report.entries {
                            entries.push(entry.clone());
                            record_result(worker, entry_of(entry));
                        }
                    }
                    Err(e) => {
                        for path in chunk {
                            let entry = crate::file_workspace::FsEntryReport {
                                source: path.clone(),
                                target: None,
                                status: "failed",
                                reason: Some(e.to_string()),
                                code: Some(e.code().to_string()),
                                stage: Some("recycle".into()),
                            };
                            entries.push(entry.clone());
                            record_result(
                                worker,
                                JobEntryResult {
                                    label: label_of(path),
                                    status: "failed".into(),
                                    code: e.code().to_string(),
                                    message: Some(e.to_string()),
                                },
                            );
                        }
                    }
                }
                emit_progress(app, worker);
            }
            let snapshot = worker.snapshot();
            *worker
                .inner
                .report
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(crate::file_workspace::FsOpReport {
                operation_id: operation_id.clone().unwrap_or_else(|| snapshot.id.clone()),
                attempted: entries.len(),
                ok: snapshot.ok,
                failed: snapshot.failed,
                skipped: snapshot.skipped,
                partial: snapshot.partial,
                entries,
            });
            finish(worker, cancelled);
            emit_progress(app, worker);
            // 普通删除已进入系统回收站：回收站索引是派生缓存，必须由删除方标记失效，
            // 否则资源面板会继续用删除前的条目数（最长 10 分钟，见 recycle_plan_from_stats）。
            // 一次任务只请求一次，卷去重与「扫描中补扫」由 recycle 层保证。
            // 永久删除不产生回收站条目，不标记。
            if !permanent && worker.snapshot().ok > 0 {
                if let Some(service) = app.try_state::<Arc<crate::recycle::RecycleService>>() {
                    let marked = crate::recycle::note_deleted_paths(app, service.inner(), &paths);
                    if marked > 0 {
                        tracing::debug!("删除完成，已标记 {marked} 个卷的回收站索引待对账");
                    }
                }
            }
            emit_job_diagnostic("delete", operation_id.as_deref(), None, worker, started);
        },
    )
}

/// 重复文件删除任务：先逐文件复核身份（哈希 + 卷/文件索引 + 大小 + 修改时间），
/// 再把通过复核的路径交给回收站。未通过复核的文件只跳过并报告，绝不默认删除。
///
/// 为什么进 fsops 而不是在命令里直接调用：进度、取消、逐项报告与其它文件操作
/// 共用同一套任务注册表（`fs_jobs` / `fs_job_cancel` / `fs_job_report`），
/// 避免出现「第二套队列 + 两套进度」。
pub fn start_delete_duplicates(
    app: &AppHandle,
    groups: Vec<crate::file_workspace::duplicates::DuplicateDeleteGroup>,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    let total = groups.iter().map(|group| group.delete_paths.len()).sum();
    if total == 0 {
        return Err(AppError::Validation("没有可删除的重复文件".into()));
    }
    submit(
        app,
        JobSpec {
            kind: "delete_duplicates",
            total,
            message: Some("正在校验文件身份…".into()),
            cancelable: true,
        },
        move |app, worker| {
            let started = std::time::Instant::now();
            let protected = protected_dirs(app);
            // 进度节流：哈希每 4MB/200ms 回调一次，这里再压到 150ms 一次事件，
            // 避免大文件哈希把 IPC 事件打满。
            let last_emit = std::cell::Cell::new(std::time::Instant::now());
            let plan = crate::file_workspace::duplicates::plan(
                &groups,
                &protected,
                &mut |progress| {
                    worker.update(|state| {
                        state.bytes_done = progress.bytes_done;
                        state.bytes_total = progress.bytes_total;
                    });
                    if last_emit.get().elapsed() >= std::time::Duration::from_millis(150) {
                        last_emit.set(std::time::Instant::now());
                        emit_progress(app, worker);
                    }
                },
                &|| worker.should_stop(),
            );

            let plan = match plan {
                Ok(plan) => plan,
                Err(error) => {
                    let cancelled = worker.cancel_requested();
                    let (status, code, message) = if cancelled {
                        (
                            "skipped",
                            "FS_OP_CANCELLED".to_string(),
                            "已取消，未执行".to_string(),
                        )
                    } else {
                        ("failed", error.code().to_string(), error.to_string())
                    };
                    for group in &groups {
                        for path in &group.delete_paths {
                            record_result(
                                worker,
                                JobEntryResult {
                                    label: label_of(path),
                                    status: status.into(),
                                    code: code.clone(),
                                    message: Some(message.clone()),
                                },
                            );
                        }
                    }
                    finish(worker, cancelled);
                    emit_progress(app, worker);
                    return;
                }
            };

            // 复核阶段的跳过项先入账：用户要能区分「没删」与「删失败」。
            for skip in &plan.skipped {
                record_result(
                    worker,
                    JobEntryResult {
                        label: label_of(&skip.path),
                        status: "skipped".into(),
                        code: skip.code.to_string(),
                        message: Some(skip.reason.clone()),
                    },
                );
            }
            worker.update(|state| {
                state.phase = "executing".into();
                state.message = Some("正在提交到回收站…".into());
            });
            emit_progress(app, worker);

            let report = crate::file_workspace::duplicates::delete_plan(
                plan,
                &protected,
                operation_id.clone(),
            );
            for entry in &report.entries {
                record_result(worker, entry_of(entry));
            }
            *worker
                .inner
                .report
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(report);
            finish(worker, worker.cancel_requested());
            emit_progress(app, worker);
            emit_job_diagnostic(
                "delete_duplicates",
                operation_id.as_deref(),
                None,
                worker,
                started,
            );
        },
    )
}

/// 复制任务（无链路标识的兼容入口，供工作篮等旧调用方使用）。
pub fn start_copy(
    app: &AppHandle,
    paths: Vec<String>,
    target_dir: String,
    conflict: String,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    start_copy_traced(app, paths, target_dir, conflict, operation_id, None, None)
}

/// 复制任务：整批一次调用（保持「父目录优先」语义），完成后逐条报告。
/// 复制在顶层条目之间可取消；当前文件/目录完成后才停止，避免留下半写文件。
/// `trace_id` 由命令层解析后按值捕获进 worker 闭包（跨线程显式传参，不读 thread_local）。
pub fn start_copy_traced(
    app: &AppHandle,
    paths: Vec<String>,
    target_dir: String,
    conflict: String,
    operation_id: Option<String>,
    trace_id: Option<String>,
    decisions: Option<Vec<crate::file_workspace::TransferDecision>>,
) -> AppResult<JobSnapshot> {
    if paths.is_empty() {
        return Err(AppError::Validation("没有要复制的项目".into()));
    }
    if paths.len() > crate::file_workspace::MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单批最多 {} 项",
            crate::file_workspace::MAX_OP_PATHS
        )));
    }
    let protected = protected_dirs(app);
    let policy = crate::file_workspace::parse_conflict(&conflict)?;
    let decisions = decisions.as_deref().map(|d| crate::file_workspace::TransferDecisions::new(&paths, d)).transpose()?;
    let requires_review = decisions.is_some();
    if requires_review && policy != crate::file_workspace::Conflict::Rename {
        return Err(AppError::Validation("逐项冲突以保留两者为默认策略".into()));
    }
    submit_with_retry(
        app,
        JobSpec {
            kind: "copy",
            total: paths.len(),
            message: None,
            cancelable: true,
        },
        (!requires_review).then_some(RetryPlan::Copy {
            target_dir: target_dir.clone(),
            conflict: conflict.clone(),
        }),
        move |app, worker| {
            if requires_review {
                worker.update(|state| state.retry_requires_review = Some(true));
            }
            let started = std::time::Instant::now();
            let last_emit = std::cell::Cell::new(std::time::Instant::now());
            let result = crate::file_workspace::copy_paths_with_decisions(
                &paths,
                std::path::Path::new(&target_dir),
                policy,
                operation_id.clone(),
                &protected,
                &|| worker.should_stop(),
                &|entry| transfer_progress(app, worker, entry, &last_emit),
                decisions.as_ref(),
            );
            record_transfer_report(worker, result, &paths, operation_id.as_deref());
            finish(worker, worker.cancel_requested());
            emit_progress(app, worker);
            emit_job_diagnostic(
                "copy",
                operation_id.as_deref(),
                trace_id.as_deref(),
                worker,
                started,
            );
        },
    )
}

/// 移动任务（无链路标识的兼容入口，供工作篮等旧调用方使用）。
pub fn start_move(
    app: &AppHandle,
    paths: Vec<String>,
    target_dir: String,
    conflict: String,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    start_move_traced(app, paths, target_dir, conflict, operation_id, None, None)
}

/// 移动任务：同复制，整批一次调用。`trace_id` 语义同 [`start_copy_traced`]。
pub fn start_move_traced(
    app: &AppHandle,
    paths: Vec<String>,
    target_dir: String,
    conflict: String,
    operation_id: Option<String>,
    trace_id: Option<String>,
    decisions: Option<Vec<crate::file_workspace::TransferDecision>>,
) -> AppResult<JobSnapshot> {
    if paths.is_empty() {
        return Err(AppError::Validation("没有要移动的项目".into()));
    }
    if paths.len() > crate::file_workspace::MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单批最多 {} 项",
            crate::file_workspace::MAX_OP_PATHS
        )));
    }
    let protected = protected_dirs(app);
    let policy = crate::file_workspace::parse_conflict(&conflict)?;
    let decisions = decisions.as_deref().map(|d| crate::file_workspace::TransferDecisions::new(&paths, d)).transpose()?;
    let requires_review = decisions.is_some();
    if requires_review && policy != crate::file_workspace::Conflict::Rename {
        return Err(AppError::Validation("逐项冲突以保留两者为默认策略".into()));
    }
    submit_with_retry(
        app,
        JobSpec {
            kind: "move",
            total: paths.len(),
            message: None,
            cancelable: true,
        },
        (!requires_review).then_some(RetryPlan::Move {
            target_dir: target_dir.clone(),
            conflict: conflict.clone(),
        }),
        move |app, worker| {
            if requires_review {
                worker.update(|state| state.retry_requires_review = Some(true));
            }
            let started = std::time::Instant::now();
            let last_emit = std::cell::Cell::new(std::time::Instant::now());
            let result = crate::file_workspace::move_paths_with_decisions(
                &paths,
                std::path::Path::new(&target_dir),
                policy,
                operation_id.clone(),
                &protected,
                &|| worker.should_stop(),
                &|entry| transfer_progress(app, worker, entry, &last_emit),
                decisions.as_ref(),
            );
            record_transfer_report(worker, result, &paths, operation_id.as_deref());
            finish(worker, worker.cancel_requested());
            emit_progress(app, worker);
            emit_job_diagnostic(
                "move",
                operation_id.as_deref(),
                trace_id.as_deref(),
                worker,
                started,
            );
        },
    )
}

pub fn transfer_progress(
    app: &AppHandle,
    worker: &JobHandle,
    entry: &crate::file_workspace::FsEntryReport,
    last_emit: &std::cell::Cell<std::time::Instant>,
) {
    record_result(worker, entry_of(entry));
    if last_emit.get().elapsed() >= std::time::Duration::from_millis(100) {
        emit_progress(app, worker);
        last_emit.set(std::time::Instant::now());
    }
}

/// 批量重命名复用原有整批冲突预检，条目间可取消，结果按需读取。
pub fn start_rename(
    app: &AppHandle,
    items: Vec<crate::file_workspace::BatchRenameItem>,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    if items.is_empty() || items.len() > crate::file_workspace::MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "批量重命名需要 1–{} 项",
            crate::file_workspace::MAX_OP_PATHS
        )));
    }
    let protected = protected_dirs(app);
    submit(
        app,
        JobSpec {
            kind: "rename",
            total: items.len(),
            message: None,
            cancelable: true,
        },
        move |app, worker| {
            let started = std::time::Instant::now();
            let last_emit = std::cell::Cell::new(std::time::Instant::now());
            let report = crate::file_workspace::batch_rename_with_progress(
                &items,
                &protected,
                operation_id.clone(),
                &|| worker.should_stop(),
                &|entry| transfer_progress(app, worker, entry, &last_emit),
            );
            *worker
                .inner
                .report
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(report);
            finish(worker, worker.cancel_requested());
            emit_progress(app, worker);
            emit_job_diagnostic("rename", operation_id.as_deref(), None, worker, started);
        },
    )
}

/// 全部条目都在入队前被拒绝：仍返回可查询的任务快照，逐项如实反馈，
/// 而不是抛一个把范围缩小的错误让调用方误以为整批成功。
pub fn immediate_job(
    app: &AppHandle,
    kind: &'static str,
    total: usize,
    message: Option<String>,
    failures: Vec<JobEntryResult>,
) -> JobSnapshot {
    let handle = new_handle(JobSpec {
        kind,
        total,
        message,
        cancelable: true,
    });
    for entry in failures {
        record_result(&handle, entry);
    }
    finish(&handle, false);
    let registry = app.state::<Arc<JobRegistry>>().inner().clone();
    registry.insert(handle.clone());
    handle.snapshot()
}

pub fn unresolved_entry(item: &recycle_index::UnresolvedItem) -> JobEntryResult {
    JobEntryResult {
        label: item
            .id
            .split_once('|')
            .map(|(volume, key)| format!("{volume}|{key}"))
            .unwrap_or_else(|| item.id.clone()),
        status: "failed".into(),
        code: item.code.to_string(),
        message: Some(item.message.to_string()),
    }
}
