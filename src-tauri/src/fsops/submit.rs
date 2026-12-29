//! 任务提交、进度与诊断。

use super::*;

/// 可安全重试的任务计划：只保存重建任务所需的最小参数，不复制文件/不持有句柄。
///
/// 仅复制/移动支持按失败项重试；删除/恢复/清空无法从逐项报告可靠重建（尤其是
/// 已进入回收站或批处理未记录路径的项目），因此不提供 retry，拒绝伪造能力。
#[derive(Clone, Debug)]
pub enum RetryPlan {
    Copy {
        target_dir: String,
        conflict: String,
    },
    Move {
        target_dir: String,
        conflict: String,
    },
    Delete {
        permanent: bool,
    },
}

/// 移动部分完成时目标可能已落盘，不能从源重放；其它操作保留原有失败项重试语义。
/// 返回去重后的 source 路径；调用方仍需走任务入口的完整校验。
pub fn retry_paths_from_report(
    report: &crate::file_workspace::FsOpReport,
    plan: &RetryPlan,
) -> Vec<String> {
    // 与下方去重使用同一键；partial 优先于同源的 failed 回执。
    let mut seen: std::collections::HashSet<String> = if matches!(plan, RetryPlan::Move { .. }) {
        report
            .entries
            .iter()
            .filter(|entry| entry.status == "partial")
            .map(|entry| entry.source.to_lowercase())
            .collect()
    } else {
        std::collections::HashSet::new()
    };
    let mut paths = Vec::new();
    for entry in &report.entries {
        if entry.status != "failed" && entry.status != "partial" {
            continue;
        }
        if seen.insert(entry.source.to_lowercase()) {
            paths.push(entry.source.clone());
        }
    }
    paths
}

/// 任务构造参数。
pub struct JobSpec {
    pub(crate) kind: &'static str,
    pub(crate) total: usize,
    pub(crate) message: Option<String>,
    /// 执行期间是否允许在安全边界取消。
    pub(crate) cancelable: bool,
}

pub fn new_handle(spec: JobSpec) -> JobHandle {
    JobHandle {
        inner: Arc::new(JobInner {
            report: Mutex::new(None),
            archive_result: Mutex::new(None),
            delete_proofs: Mutex::new(Vec::new()),
            snapshot: Mutex::new(JobSnapshot {
                id: uuid::Uuid::new_v4().to_string(),
                kind: spec.kind.to_string(),
                status: "pending".into(),
                total: spec.total,
                done: 0,
                ok: 0,
                failed: 0,
                partial: 0,
                skipped: 0,
                phase: "queued".into(),
                cancelable: true,
                cancel_requested: false,
                started_ms: chrono::Utc::now().timestamp_millis(),
                finished_ms: 0,
                failures: Vec::new(),
                message: spec.message,
                index_pending: 0,
                bytes_done: 0,
                bytes_total: 0,
                retry_requires_review: None,
                can_undo_delete: None,
            }),
            cancel: AtomicBool::new(false),
            executing_cancelable: spec.cancelable,
            paused: Mutex::new(false),
            pause_signal: Condvar::new(),
            created_files: Mutex::new(HashMap::new()),
            unattached_batch: std::sync::OnceLock::new(),
            retry_plan: Mutex::new(None),
            retry_dispatch: Mutex::new(Default::default()),
            finished: Mutex::new(false),
            finished_signal: Condvar::new(),
        }),
    }
}

pub fn emit_progress(app: &AppHandle, handle: &JobHandle) {
    let snapshot = handle.snapshot();
    let _ = app.emit(JOB_EVENT, snapshot);
}

pub fn record_result(handle: &JobHandle, entry: JobEntryResult) {
    handle.update(|s| {
        match entry.status.as_str() {
            "ok" => s.ok += 1,
            "skipped" => s.skipped += 1,
            "partial" => s.partial += 1,
            _ => s.failed += 1,
        }
        s.done += 1;
        if entry.status != "ok" && s.failures.len() < MAX_FAILURES {
            s.failures.push(entry);
        }
    });
}

/// 一条 `FsEntryReport` → 任务条目结果（只保留展示名，不落完整路径）。
pub fn entry_of(entry: &crate::file_workspace::FsEntryReport) -> JobEntryResult {
    JobEntryResult {
        label: label_of(&entry.source),
        status: entry.status.to_string(),
        code: entry.code.clone().unwrap_or_else(|| "OK".into()),
        message: entry.reason.clone(),
    }
}

pub fn record_transfer_report(
    handle: &JobHandle,
    result: AppResult<crate::file_workspace::FsOpReport>,
    paths: &[String],
    operation_id: Option<&str>,
) {
    use crate::file_workspace::{FsEntryReport, FsOpReport};
    let report = result.unwrap_or_else(|error| FsOpReport {
        operation_id: operation_id
            .map(str::to_owned)
            .unwrap_or_else(|| handle.snapshot().id),
        attempted: paths.len(),
        ok: 0,
        failed: paths.len(),
        skipped: 0,
        partial: 0,
        entries: paths
            .iter()
            .map(|path| FsEntryReport {
                source: path.clone(),
                target: None,
                status: "failed",
                reason: Some(error.to_string()),
                code: Some(error.code().to_string()),
                stage: Some("prepare".into()),
            })
            .collect(),
    });
    // 流式回调已经登记的前缀不重复计数；预检失败和旧调用仍从第一项登记。
    let recorded = handle.snapshot().done;
    for entry in report.entries.iter().skip(recorded) {
        record_result(handle, entry_of(entry));
    }
    *handle
        .inner
        .report
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(report);
}

pub fn finish(handle: &JobHandle, cancelled: bool) {
    handle.update(|s| {
        s.phase = "done".into();
        s.finished_ms = chrono::Utc::now().timestamp_millis();
        s.status = if cancelled {
            "cancelled".into()
        } else if s.done < s.total {
            // 没有跑完全部条目却自称完成，是虚假成功：如实标记部分完成。
            s.message
                .get_or_insert_with(|| format!("仅处理 {}/{} 项，其余未执行", s.done, s.total));
            "partial".into()
        } else if s.failed > 0 && s.ok == 0 && s.partial == 0 {
            "failed".into()
        } else if s.failed > 0 || s.skipped > 0 || s.partial > 0 {
            "partial".into()
        } else {
            "completed".into()
        };
        s.cancelable = false;
    });
}

pub fn label_of(path: &str) -> String {
    std::path::Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

/// 任务终态聚合诊断的纯构造：只记计数/耗时与链路标识，不写路径或文件名。
/// `trace_id` 由 worker 闭包按值捕获显式传入（跨线程不依赖 thread_local）。
pub fn build_job_diagnostic(
    kind: &str,
    operation_id: Option<&str>,
    trace_id: Option<&str>,
    handle: &JobHandle,
    started: std::time::Instant,
) -> crate::diagnostics::DiagnosticEvent {
    let snapshot = handle.snapshot();
    let level = if snapshot.status == "failed" || snapshot.status == "partial" {
        crate::diagnostics::DiagLevel::Warn
    } else {
        crate::diagnostics::DiagLevel::Info
    };
    let status = match snapshot.status.as_str() {
        "completed" => crate::diagnostics::DiagStatus::Success,
        "cancelled" => crate::diagnostics::DiagStatus::Cancelled,
        _ => crate::diagnostics::DiagStatus::Failed,
    };
    let mut builder = crate::diagnostics::event(level, "file", kind, "job_completed")
        .status(status)
        .duration_ms(started.elapsed().as_millis() as u64)
        .metadata("total", serde_json::json!(snapshot.total))
        .metadata("ok", serde_json::json!(snapshot.ok))
        .metadata("failed", serde_json::json!(snapshot.failed))
        .metadata("partial", serde_json::json!(snapshot.partial))
        .metadata("skipped", serde_json::json!(snapshot.skipped));
    if let Some(id) = operation_id {
        builder = builder.operation(id);
    }
    if let Some(trace) = trace_id {
        builder = builder.trace(trace);
    }
    builder.build()
}

/// 任务终态写一条聚合诊断（只记计数/耗时，不写路径或文件名）。
pub fn emit_job_diagnostic(
    kind: &str,
    operation_id: Option<&str>,
    trace_id: Option<&str>,
    handle: &JobHandle,
    started: std::time::Instant,
) {
    crate::diagnostics::emit(build_job_diagnostic(
        kind,
        operation_id,
        trace_id,
        handle,
        started,
    ));
}

/// 重试接收结果仅由本地调度器明确答复区分，不能从 IPC 超时推断未入队。
pub enum RetrySubmission {
    Registered(JobSnapshot),
    RejectedBeforeEnqueue(AppError),
    OutcomeUnknown(AppError),
}

/// 一条失败历史只能派发一条重试子任务；重复请求读取同一子任务，而非重放旧报告。
/// 这里不持有 registry/任务快照锁执行 submit：只在 claim/receipt 边界短暂锁定归属。
pub fn dispatch_retry_once(
    registry: &JobRegistry,
    job_id: &str,
    submit: impl FnOnce(RetryPlan, Vec<String>) -> RetrySubmission,
) -> AppResult<JobSnapshot> {
    use super::job::RetryClaim;
    let handle = registry
        .get(job_id)
        .ok_or_else(|| AppError::NotFound("任务不存在或已过期".into()))?;
    let snapshot = handle.snapshot();
    if snapshot.status != "failed" && snapshot.status != "partial" {
        return Err(AppError::Validation("只有失败或部分完成的任务可以重试失败项".into()));
    }
    let permit = match handle.claim_retry_dispatch() {
        RetryClaim::Submit(permit) => permit,
        RetryClaim::Submitting => {
            return Err(AppError::Conflict("该任务重试已在提交中或结果未确认，请先查看任务队列".into()));
        }
        RetryClaim::Dispatched(child_id) => {
            return registry.get(&child_id).map(|child| child.snapshot()).ok_or_else(|| {
                AppError::Conflict("该任务的重试已派发，子任务记录已过期；不能重复提交旧失败项".into())
            });
        }
    };
    let prepared = (|| -> AppResult<(RetryPlan, Vec<String>)> {
        let plan = handle
            .retry_plan()
            .ok_or_else(|| AppError::Validation("该任务类型不支持重试失败项".into()))?;
        let report = handle
            .report()
            .ok_or_else(|| AppError::Validation("任务逐项结果不可读取，无法确定失败项".into()))?;
        let paths = retry_paths_from_report(&report, &plan);
        if paths.is_empty() {
            if matches!(&plan, RetryPlan::Move { .. }) && report.partial > 0 {
                return Err(AppError::Validation("部分完成的移动不能直接重试，请先检查源路径和目标副本".into()));
            }
            return Err(AppError::Validation("没有失败项可重试".into()));
        }
        Ok((plan, paths))
    })();
    let (plan, paths) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => {
            permit.rejected_before_enqueue();
            return Err(error);
        }
    };
    match submit(plan, paths) {
        RetrySubmission::Registered(child) => {
            permit.dispatched(child.id.clone());
            Ok(child)
        }
        RetrySubmission::RejectedBeforeEnqueue(error) => {
            permit.rejected_before_enqueue();
            Err(error)
        }
        // 包含未知实际副作用的失败不能清除 claim；被中断/恐慌展开同样保守地保留 Submitting。
        RetrySubmission::OutcomeUnknown(error) => Err(error),
    }
}

#[cfg(test)]
mod retry_dispatch_tests {
    use super::*;
    use crate::file_workspace::{FsEntryReport, FsOpReport};

    fn entry(path: &str, status: &'static str) -> FsEntryReport {
        FsEntryReport {
            source: path.into(), target: None, status,
            reason: None, code: None, stage: None,
        }
    }

    fn seed(registry: &JobRegistry, plan: RetryPlan, entries: Vec<FsEntryReport>) -> JobSnapshot {
        let handle = new_handle(JobSpec { kind: "copy", total: entries.len(), message: None, cancelable: true });
        handle.set_retry_plan(Some(plan));
        let ok = entries.iter().filter(|e| e.status == "ok").count();
        let partial = entries.iter().filter(|e| e.status == "partial").count();
        let failed = entries.iter().filter(|e| e.status == "failed").count();
        let skipped = entries.iter().filter(|e| e.status == "skipped").count();
        *handle.inner.report.lock().unwrap_or_else(|e| e.into_inner()) = Some(FsOpReport {
            operation_id: "fixture-original-operation".into(), attempted: entries.len(),
            ok, failed, skipped, partial, entries: entries.clone(),
        });
        handle.update(|s| {
            s.done = entries.len(); s.ok = ok; s.failed = failed; s.skipped = skipped; s.partial = partial;
            s.status = (if partial > 0 || ok > 0 { "partial" } else { "failed" }).into();
            s.phase = "done".into();
        });
        registry.insert(handle.clone());
        handle.snapshot()
    }

    fn plan() -> RetryPlan {
        RetryPlan::Copy { target_dir: r"C:\Fixture\target".into(), conflict: "rename".into() }
    }

    fn child(registry: &JobRegistry) -> JobSnapshot {
        let h = new_handle(JobSpec { kind: "copy", total: 1, message: None, cancelable: true });
        registry.insert(h.clone());
        h.snapshot()
    }

    #[test]
    fn retry_receipt_repeated_old_job_returns_same_child_and_keeps_original_report() {
        let registry = JobRegistry::new();
        let original = seed(&registry, plan(), vec![entry(r"C:\Fixture\a.txt", "failed")]);
        let first = dispatch_retry_once(&registry, &original.id, |_, _| RetrySubmission::Registered(child(&registry))).unwrap();
        let second = dispatch_retry_once(&registry, &original.id, |_, _| panic!("must not dispatch twice")).unwrap();
        assert_eq!(first.id, second.id);
        let old = registry.get(&original.id).unwrap();
        assert!(old.retry_plan().is_some());
        assert_eq!(old.report().unwrap().operation_id, "fixture-original-operation");
        assert_eq!(registry.snapshots().len(), 2);
    }

    #[test]
    fn retry_receipt_concurrent_claim_does_not_dispatch_second_child() {
        let registry = Arc::new(JobRegistry::new());
        let original = seed(&registry, plan(), vec![entry(r"C:\Fixture\a.txt", "failed")]);
        let entered = Arc::new(std::sync::Barrier::new(2));
        let release = Arc::new(std::sync::Barrier::new(2));
        let worker = {
            let registry = registry.clone();
            let id = original.id.clone(); let entered = entered.clone(); let release = release.clone();
            std::thread::spawn(move || dispatch_retry_once(&registry, &id, |_, _| {
                entered.wait(); release.wait();
                RetrySubmission::Registered(child(&registry))
            }))
        };
        entered.wait();
        let second = dispatch_retry_once(&registry, &original.id, |_, _| RetrySubmission::Registered(child(&registry)));
        release.wait();
        let first = worker.join().unwrap().unwrap();
        assert!(matches!(second, Err(AppError::Conflict(_))));
        assert_eq!(dispatch_retry_once(&registry, &original.id, |_, _| panic!("duplicate")).unwrap().id, first.id);
    }

    #[test]
    fn retry_receipt_definite_pre_enqueue_failure_releases_claim() {
        let registry = JobRegistry::new();
        let original = seed(&registry, plan(), vec![entry(r"C:\Fixture\a.txt", "failed")]);
        let first = dispatch_retry_once(&registry, &original.id, |_, _| RetrySubmission::RejectedBeforeEnqueue(AppError::Validation("queue full".into())));
        assert!(matches!(first, Err(AppError::Validation(_))));
        let accepted = dispatch_retry_once(&registry, &original.id, |_, _| RetrySubmission::Registered(child(&registry))).unwrap();
        assert_eq!(dispatch_retry_once(&registry, &original.id, |_, _| panic!("duplicate")).unwrap().id, accepted.id);
    }

    #[test]
    fn retry_receipt_unconfirmed_or_panicked_dispatch_never_releases_claim() {
        let registry = JobRegistry::new();
        let original = seed(&registry, plan(), vec![entry(r"C:\Fixture\a.txt", "failed")]);
        let unknown = dispatch_retry_once(&registry, &original.id, |_, _| RetrySubmission::OutcomeUnknown(AppError::Unavailable("unknown".into())));
        assert!(unknown.is_err());
        assert!(matches!(dispatch_retry_once(&registry, &original.id, |_, _| panic!("duplicate")), Err(AppError::Conflict(_))));
        let original2 = seed(&registry, plan(), vec![entry(r"C:\Fixture\b.txt", "failed")]);
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = dispatch_retry_once(&registry, &original2.id, |_, _| panic!("fake uncertain dispatch"));
        }));
        assert!(caught.is_err());
        assert!(matches!(dispatch_retry_once(&registry, &original2.id, |_, _| panic!("duplicate")), Err(AppError::Conflict(_))));
    }

    #[test]
    fn retry_receipt_missing_child_or_expired_original_never_replays() {
        let registry = JobRegistry::new();
        let original = seed(&registry, plan(), vec![entry(r"C:\Fixture\a.txt", "failed")]);
        // Model a child whose retained registry record is unavailable (never perform file operations).
        let missing = new_handle(JobSpec { kind: "copy", total: 1, message: None, cancelable: true }).snapshot();
        dispatch_retry_once(&registry, &original.id, |_, _| RetrySubmission::Registered(missing.clone())).unwrap();
        assert!(matches!(dispatch_retry_once(&registry, &original.id, |_, _| panic!("duplicate")), Err(AppError::Conflict(_))));
        let fresh_registry = JobRegistry::new();
        assert!(matches!(dispatch_retry_once(&fresh_registry, &original.id, |_, _| panic!("expired replay")), Err(AppError::NotFound(_))));
    }

    #[test]
    fn retry_receipt_new_child_failed_report_retries_independently_and_move_partial_stays_out() {
        let registry = JobRegistry::new();
        let original = seed(&registry, RetryPlan::Move { target_dir: r"C:\Fixture\target".into(), conflict: "rename".into() },
            vec![entry(r"C:\Fixture\part.txt", "partial"), entry(r"c:\fixture\PART.txt", "failed"), entry(r"C:\Fixture\failed.txt", "failed")]);
        let first = dispatch_retry_once(&registry, &original.id, |_, paths| {
            assert_eq!(paths, vec![r"C:\Fixture\failed.txt".to_string()]);
            RetrySubmission::Registered(seed(&registry, plan(), vec![entry(r"C:\Fixture\again.txt", "failed")]))
        }).unwrap();
        let second = dispatch_retry_once(&registry, &first.id, |_, paths| {
            assert_eq!(paths, vec![r"C:\Fixture\again.txt".to_string()]);
            RetrySubmission::Registered(child(&registry))
        }).unwrap();
        assert_ne!(first.id, second.id);
        assert_eq!(dispatch_retry_once(&registry, &original.id, |_, _| panic!("old replay")).unwrap().id, first.id);
    }
}

/// 统一提交：建任务 → 入注册表 → 入调度队列。入队失败时任务如实标失败。
pub fn submit(
    app: &AppHandle,
    spec: JobSpec,
    work: impl FnOnce(&AppHandle, &JobHandle) + Send + 'static,
) -> AppResult<JobSnapshot> {
    submit_with_retry(app, spec, None, work)
}

pub fn submit_with_retry(
    app: &AppHandle,
    spec: JobSpec,
    retry_plan: Option<RetryPlan>,
    work: impl FnOnce(&AppHandle, &JobHandle) + Send + 'static,
) -> AppResult<JobSnapshot> {
    let handle = new_handle(spec);
    handle.set_retry_plan(retry_plan);
    let registry = app.state::<Arc<JobRegistry>>().inner().clone();
    registry.insert(handle.clone());
    let scheduler = app.state::<Arc<Scheduler>>().inner().clone();
    if let Err(e) = scheduler.enqueue(handle.clone(), Box::new(work)) {
        handle.update(|s| {
            s.status = "failed".into();
            s.phase = "done".into();
            s.cancelable = false;
            s.finished_ms = chrono::Utc::now().timestamp_millis();
            s.message = Some(e.to_string());
        });
        return Err(e);
    }
    Ok(handle.snapshot())
}

pub fn protected_dirs(app: &AppHandle) -> Vec<PathBuf> {
    std::env::var_os("TASK_DOCK_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| app.path().app_data_dir().ok())
        .into_iter()
        .collect()
}

/// 供跨模块（工作篮）复用同一套受保护目录判定，不重复实现数据目录规则。
pub fn protected_dirs_pub(app: &AppHandle) -> Vec<PathBuf> {
    protected_dirs(app)
}
