use super::*;

/// 复制任务（无链路标识的兼容入口，供普通文件操作重试使用）。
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
    submit_copy(
        app,
        paths,
        target_dir,
        conflict,
        operation_id,
        trace_id,
        decisions,
        false,
    )
}

/// 仅工作篮需要在逐项完成时采集撤销凭据。
pub(crate) fn start_transfer_copy(
    app: &AppHandle,
    paths: Vec<String>,
    target_dir: String,
    conflict: String,
    operation_id: Option<String>,
) -> AppResult<JobSnapshot> {
    submit_copy(
        app,
        paths,
        target_dir,
        conflict,
        operation_id,
        None,
        None,
        true,
    )
}

fn submit_copy(
    app: &AppHandle,
    paths: Vec<String>,
    target_dir: String,
    conflict: String,
    operation_id: Option<String>,
    trace_id: Option<String>,
    decisions: Option<Vec<crate::file_workspace::TransferDecision>>,
    transfer: bool,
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
    let decisions = decisions
        .as_deref()
        .map(|d| crate::file_workspace::TransferDecisions::new(&paths, d))
        .transpose()?;
    if decisions.is_some() && policy != crate::file_workspace::Conflict::Rename {
        return Err(AppError::Validation("逐项冲突以保留两者为默认策略".into()));
    }
    let retry_plan = queue_retry_plan(
        RetryPlan::Copy {
            target_dir: target_dir.clone(),
            conflict,
        },
        transfer,
        decisions.as_ref(),
    );
    let requires_review = retry_plan.is_none();
    submit_with_retry(
        app,
        JobSpec {
            kind: "copy",
            total: paths.len(),
            message: None,
            cancelable: true,
        },
        retry_plan,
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
                &|entry| {
                    if transfer && policy != crate::file_workspace::Conflict::Overwrite {
                        worker.record_created_file(entry);
                    }
                    transfer_progress(app, worker, entry, &last_emit);
                },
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
