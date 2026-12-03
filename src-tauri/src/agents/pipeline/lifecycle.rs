//! 生命周期：创建、启动、统计与关闭。

use super::*;

impl IngestPipeline {
    pub fn new(sink: Arc<dyn IngestSink>, config: PipelineConfig) -> Arc<Self> {
        let (tx, rx) = mpsc::channel(config.channel_capacity());
        let spool = config
            .spool_dir
            .as_ref()
            .map(|d| super::spool::Spool::new(d.clone()));
        let shared = Arc::new(Shared {
            sink,
            sem: Arc::new(Semaphore::new(config.queue_capacity)),
            config,
            closed: AtomicBool::new(false),
            phase: AtomicU8::new(PHASE_RUNNING),
            active_submits: AtomicUsize::new(0),
            in_flight_events: AtomicUsize::new(0),
            wake_pending: AtomicBool::new(false),
            consumer_alive: AtomicBool::new(false),
            merge: Mutex::new(HashMap::new()),
            counters: Counters::default(),
            metrics: Mutex::new(Metrics {
                ingest: LatencySampler::new(2048),
                db_write: LatencySampler::new(1024),
                last_flush_at: None,
            }),
            started_at: Instant::now(),
            shutdown_notify: tokio::sync::Notify::new(),
            shutdown_report: Mutex::new(None),
            shutdown_started: Mutex::new(None),
            drain_deadline: Mutex::new(None),
            spool,
            spool_error: Mutex::new(None),
            spool_triggered: AtomicBool::new(false),
            shutdown_baseline: Mutex::new(None),
        });
        Arc::new(Self {
            tx,
            rx: Mutex::new(Some(rx)),
            shared,
            handle: Mutex::new(None),
            running: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            shutdown_lock: tokio::sync::Mutex::new(()),
        })
    }

    pub fn config(&self) -> &PipelineConfig {
        &self.shared.config
    }

    /// 消费者线程是否仍在运行（生命周期探针；不是事件队列是否非空）。
    pub fn is_running(&self) -> bool {
        self.running.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// 启动唯一消费者（幂等：重复调用直接返回）。
    pub fn start(self: &Arc<Self>) {
        let mut guard = self.rx.lock().unwrap_or_else(|e| e.into_inner());
        let Some(mut rx) = guard.take() else {
            return;
        };
        drop(guard);
        let this = self.clone();
        let running = self.running.clone();
        running.store(true, std::sync::atomic::Ordering::SeqCst);
        let handle = tauri::async_runtime::spawn(async move {
            struct RunningGuard(Arc<std::sync::atomic::AtomicBool>);
            impl Drop for RunningGuard {
                fn drop(&mut self) {
                    self.0.store(false, std::sync::atomic::Ordering::SeqCst);
                }
            }
            let _guard = RunningGuard(running);
            this.run(&mut rx).await;
        });
        *self.handle.lock().unwrap_or_else(|e| e.into_inner()) = Some(handle);
    }

    #[cfg(test)]
    pub(crate) fn start_tokio(self: &Arc<Self>) {
        let mut guard = self.rx.lock().unwrap_or_else(|e| e.into_inner());
        let Some(mut rx) = guard.take() else {
            return;
        };
        drop(guard);
        let this = self.clone();
        tokio::spawn(async move {
            this.run(&mut rx).await;
        });
    }

    pub fn phase(&self) -> u8 {
        self.shared.phase.load(Ordering::Acquire)
    }

    pub(crate) fn begin_submit(&self) -> Option<SubmitGuard<'_>> {
        // 先计数再复核关闭标志：关闭流程看到 0 时，不存在已越过检查的在途提交。
        self.shared.active_submits.fetch_add(1, Ordering::AcqRel);
        if self.shared.closed.load(Ordering::Acquire) {
            if self.shared.active_submits.fetch_sub(1, Ordering::AcqRel) == 1 {
                self.shared.shutdown_notify.notify_waiters();
            }
            return None;
        }
        Some(SubmitGuard {
            shared: &self.shared,
        })
    }

    pub(crate) fn queued_events(&self) -> usize {
        self.shared
            .config
            .queue_capacity
            .saturating_sub(self.shared.sem.available_permits())
    }

    pub(crate) fn unfinished_events(&self) -> usize {
        self.queued_events()
            + self.shared.merge_len()
            + self.shared.in_flight_events.load(Ordering::Acquire)
    }

    pub(crate) async fn wait_active_submits(&self, deadline: Instant) {
        while self.shared.active_submits.load(Ordering::Acquire) > 0 {
            let now = Instant::now();
            if now >= deadline {
                return;
            }
            let notified = self.shared.shutdown_notify.notified();
            if self.shared.active_submits.load(Ordering::Acquire) == 0 {
                return;
            }
            let _ = tokio::time::timeout(deadline - now, notified).await;
        }
    }

    pub(crate) async fn wait_for_stopped(&self, deadline: Instant) {
        loop {
            if self.phase() == PHASE_STOPPED {
                return;
            }
            let now = Instant::now();
            if now >= deadline {
                return;
            }
            let notified = self.shared.shutdown_notify.notified();
            if self.phase() == PHASE_STOPPED {
                return;
            }
            let _ = tokio::time::timeout(deadline - now, notified).await;
        }
    }

    pub(crate) fn build_report(
        &self,
        lifecycle: &str,
        already_stopped: bool,
        timed_out: bool,
        queued_at_start: usize,
        merge_at_start: usize,
        processed_at_start: u64,
    ) -> ShutdownReport {
        let processed = self
            .shared
            .counters
            .events_processed
            .load(Ordering::Relaxed);
        let elapsed_ms = self
            .shared
            .shutdown_started
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .map(|t| t.elapsed().as_millis() as u64)
            .unwrap_or(0);
        let unfinished = self.unfinished_events();
        let (spooled, unsaved) = self.shutdown_deltas();
        // 待重放暂存文件数：包含本次退出暂存和运行期回退失败暂存，供重启核对。
        let spool_files = self
            .shared
            .spool
            .as_ref()
            .map(|s| s.pending_files_count())
            .unwrap_or(0);
        let spool_error = self
            .shared
            .spool_error
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let recovery = self.recovery_text(unfinished, spooled, unsaved);
        ShutdownReport {
            lifecycle: lifecycle.to_string(),
            already_stopped,
            timed_out,
            elapsed_ms,
            queued_events_at_start: queued_at_start,
            merge_events_at_start: merge_at_start,
            drained_events: processed.saturating_sub(processed_at_start),
            events_processed: processed,
            unfinished_events: unfinished,
            spooled_events: spooled,
            spool_files,
            unsaved_events: unsaved,
            spool_error,
            recovery,
        }
    }

    /// 本次关闭期间的（暂存事件数，未暂存事件数）。
    pub(crate) fn shutdown_deltas(&self) -> (usize, usize) {
        let baseline = self
            .shared
            .shutdown_baseline
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .unwrap_or((0, 0, 0));
        let spooled = self
            .shared
            .counters
            .events_spooled
            .load(Ordering::Relaxed)
            .saturating_sub(baseline.1);
        let unsaved = self
            .shared
            .counters
            .events_unsaved
            .load(Ordering::Relaxed)
            .saturating_sub(baseline.2);
        (spooled as usize, unsaved as usize)
    }

    pub(crate) fn store_report(&self, report: &ShutdownReport) {
        *self
            .shared
            .shutdown_report
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(report.clone());
    }

    /// 优雅退出：停止接收 → 等待在途提交 → 排空通道与全部合并批次 → 返回显式报告。
    /// 超时只报告未完成数量，不取消正在进行的数据库写入（spawn_blocking 无取消语义）。
    /// 重复调用安全：第二次直接返回既有报告（already_stopped=true）。
    pub async fn shutdown(&self) -> ShutdownReport {
        let _lock = self.shutdown_lock.lock().await;
        let existing = self
            .shared
            .shutdown_report
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(existing) = existing {
            if existing.lifecycle == "stopped" || self.phase() == PHASE_STOPPED {
                let mut r = existing;
                r.already_stopped = true;
                r.unfinished_events = self.unfinished_events();
                return r;
            }
            // 上次排空超时但消费者仍可能收尾：有限等待后再给出最新状态
            let deadline = Instant::now()
                + self.shared.config.shutdown_timeout
                + self.shared.config.spool_timeout;
            self.wait_for_stopped(deadline).await;
            if self.phase() == PHASE_STOPPED {
                let mut r = existing;
                r.lifecycle = "stopped".into();
                r.timed_out = self.shared.spool_triggered.load(Ordering::SeqCst);
                r.unfinished_events = 0;
                r.already_stopped = true;
                let (spooled, unsaved) = self.shutdown_deltas();
                r.spooled_events = spooled;
                r.unsaved_events = unsaved;
                r.elapsed_ms = self
                    .shared
                    .shutdown_started
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .map(|t| t.elapsed().as_millis() as u64)
                    .unwrap_or(r.elapsed_ms);
                self.store_report(&r);
                return r;
            }
            let mut r = existing;
            r.unfinished_events = self.unfinished_events();
            let (spooled, unsaved) = self.shutdown_deltas();
            r.spooled_events = spooled;
            r.unsaved_events = unsaved;
            r.already_stopped = false;
            return r;
        }

        let started = Instant::now();
        *self
            .shared
            .shutdown_started
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(started);
        let deadline = started + self.shared.config.shutdown_timeout;
        let queued_at_start = self.queued_events();
        let merge_at_start = self.shared.merge_len();
        let processed_at_start = self
            .shared
            .counters
            .events_processed
            .load(Ordering::Relaxed);
        *self
            .shared
            .shutdown_baseline
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some((
            processed_at_start,
            self.shared.counters.events_spooled.load(Ordering::Relaxed),
            self.shared.counters.events_unsaved.load(Ordering::Relaxed),
        ));
        *self
            .shared
            .drain_deadline
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(deadline);
        let was_stopped = self.phase() == PHASE_STOPPED;

        if !was_stopped {
            // 1. QUIESCING：拒绝新提交，等待已进入的提交退出（有限等待，不卡 UI）
            self.shared.closed.store(true, Ordering::SeqCst);
            self.shared.phase.store(PHASE_QUIESCING, Ordering::SeqCst);
            self.shared.shutdown_notify.notify_waiters();
            self.wait_active_submits(deadline).await;

            // 2. DRAINING：消费者排空通道与全部合并批次，并等待当前数据库事务结束。
            // 即使已到时限也必须把 shutdown 作业送进通道，让消费者执行磁盘暂存。
            if self.phase() != PHASE_STOPPED {
                self.shared.phase.store(PHASE_DRAINING, Ordering::SeqCst);
                self.shared.shutdown_notify.notify_waiters();
                let (tx, rx) = oneshot::channel();
                let send_budget = deadline
                    .saturating_duration_since(Instant::now())
                    .max(Duration::from_millis(100));
                let send = tokio::time::timeout(send_budget, self.tx.send(Job::shutdown(tx))).await;
                if matches!(send, Ok(Ok(()))) {
                    // 配了暂存目录时，消费者超过时限后还要写暂存文件，最多再等 spool_timeout。
                    let hard = if self.shared.spool.is_some() {
                        deadline + self.shared.config.spool_timeout
                    } else {
                        deadline
                    };
                    let _ =
                        tokio::time::timeout(hard.saturating_duration_since(Instant::now()), rx)
                            .await;
                }
            }
        }

        // 有暂存目录时等待消费者完成「超时后暂存」，否则维持原有有限等待语义。
        let hard_deadline = if self.shared.spool.is_some() {
            deadline + self.shared.config.spool_timeout
        } else {
            deadline
        };
        self.wait_for_stopped(hard_deadline).await;
        let stopped = self.phase() == PHASE_STOPPED;
        let lifecycle = if stopped { "stopped" } else { "draining" };
        let timed_out = !stopped || self.shared.spool_triggered.load(Ordering::SeqCst);
        let report = self.build_report(
            lifecycle,
            was_stopped && stopped,
            timed_out,
            queued_at_start,
            merge_at_start,
            processed_at_start,
        );
        self.store_report(&report);
        report
    }
}
