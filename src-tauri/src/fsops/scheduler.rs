//! 有界任务队列与调度器。

use super::*;

/// 一次任务的执行体。由固定 worker 线程调度，闭包内不得再创建线程。
pub type JobWork = Box<dyn FnOnce(&AppHandle, &JobHandle) + Send + 'static>;

pub struct QueuedJob {
    handle: JobHandle,
    work: JobWork,
}

/// 固定 worker 池：任务排队执行，全局高 IO 并发受 [`MAX_CONCURRENT_HEAVY`] 约束。
pub struct Scheduler {
    app: AppHandle,
    queue: Mutex<VecDeque<QueuedJob>>,
    signal: Condvar,
}

impl Scheduler {
    pub fn new(app: AppHandle) -> Arc<Self> {
        let scheduler = Arc::new(Self {
            app,
            queue: Mutex::new(VecDeque::new()),
            signal: Condvar::new(),
        });
        for index in 0..MAX_CONCURRENT_HEAVY {
            let weak = Arc::downgrade(&scheduler);
            let spawned = std::thread::Builder::new()
                .name(format!("fsops-worker-{index}"))
                .spawn(move || loop {
                    let Some(scheduler) = weak.upgrade() else {
                        return;
                    };
                    let job = {
                        let mut queue = scheduler.queue.lock().unwrap_or_else(|e| e.into_inner());
                        while queue.is_empty() {
                            queue = scheduler
                                .signal
                                .wait(queue)
                                .unwrap_or_else(|e| e.into_inner());
                        }
                        queue.pop_front()
                    };
                    let Some(job) = job else { return };
                    if !job
                        .handle
                        .begin_running(job.handle.inner.executing_cancelable)
                    {
                        // 排队期间被取消：不执行任何磁盘动作。
                        job.handle.update(|s| {
                            s.status = "cancelled".into();
                            s.phase = "done".into();
                            s.cancelable = false;
                            s.finished_ms = chrono::Utc::now().timestamp_millis();
                        });
                        emit_progress(&scheduler.app, &job.handle);
                        continue;
                    }
                    emit_progress(&scheduler.app, &job.handle);
                    // 执行体 panic 不得带走 worker 线程（否则后续任务永久排队）：
                    // 捕获后如实收尾为失败；占用声明由 ClaimsGuard 在栈展开时释放。
                    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        (job.work)(&scheduler.app, &job.handle);
                    }))
                    .is_err();
                    if panicked {
                        if !job.handle.is_terminal() {
                            job.handle.update(|s| {
                                s.status = "failed".into();
                                s.phase = "done".into();
                                s.cancelable = false;
                                s.finished_ms = chrono::Utc::now().timestamp_millis();
                                s.message = Some("任务执行体异常中止".into());
                            });
                        }
                        emit_progress(&scheduler.app, &job.handle);
                    } else if !job.handle.is_terminal() {
                        // 执行体异常返回（不应发生）：如实收尾为失败，不伪装成功。
                        job.handle.update(|s| {
                            s.status = "failed".into();
                            s.phase = "done".into();
                            s.cancelable = false;
                            s.finished_ms = chrono::Utc::now().timestamp_millis();
                            s.message = Some("任务执行体异常结束".into());
                        });
                        emit_progress(&scheduler.app, &job.handle);
                    }
                });
            if let Err(e) = spawned {
                crate::diagnostics::event(
                    crate::diagnostics::DiagLevel::Error,
                    "file",
                    "scheduler",
                    "worker_spawn_failed",
                )
                .status(crate::diagnostics::DiagStatus::Failed)
                .metadata("worker", serde_json::json!(index))
                .metadata("error", serde_json::json!(e.to_string()))
                .emit();
            }
        }
        scheduler
    }

    pub(crate) fn enqueue(&self, handle: JobHandle, work: JobWork) -> AppResult<()> {
        let mut queue = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        if queue.len() >= MAX_PENDING {
            return Err(AppError::Validation(format!(
                "文件操作任务过多（排队上限 {MAX_PENDING}），请等待已有任务完成"
            )));
        }
        queue.push_back(QueuedJob { handle, work });
        self.signal.notify_one();
        Ok(())
    }
}
