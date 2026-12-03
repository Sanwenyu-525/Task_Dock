//! 消费循环与暂存。

use super::*;

impl IngestPipeline {
    pub(crate) async fn run(self: Arc<Self>, rx: &mut mpsc::Receiver<Job>) {
        self.shared.consumer_alive.store(true, Ordering::Release);
        let mut pending_shutdown: Option<oneshot::Sender<()>> = None;
        loop {
            // 关闭期间主循环同样受退出硬时限约束：已开始的数据库事务不打断，
            // 但写完当前批次后不再领取新作业，转入「暂存未处理事件」。
            let first = if self.shared.spool.is_some() && self.shared.closed.load(Ordering::Acquire)
            {
                let wait = self
                    .shared
                    .drain_deadline
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .map(|d| d.saturating_duration_since(Instant::now()))
                    .unwrap_or(Duration::from_secs(1));
                if wait.is_zero() {
                    break;
                }
                tokio::select! {
                    j = rx.recv() => match j {
                        Some(j) => j,
                        None => break,
                    },
                    _ = tokio::time::sleep(wait) => break,
                }
            } else {
                match rx.recv().await {
                    Some(j) => j,
                    None => break,
                }
            };
            if let Some(done) = first.shutdown {
                pending_shutdown = Some(done);
                break;
            }
            if first.wake {
                self.shared.wake_pending.store(false, Ordering::Release);
                // 唤醒：已就绪的主队列作业与合并缓冲合并成同一批，
                // 由 process 按受理序号排序后写入，避免「先清 merge 再读主队列」。
                let mut jobs = Vec::new();
                let mut total = 0usize;
                while total < self.shared.config.batch_size {
                    match rx.try_recv() {
                        Ok(j) => {
                            if let Some(done) = j.shutdown {
                                pending_shutdown = Some(done);
                                break;
                            }
                            if j.wake {
                                self.shared.wake_pending.store(false, Ordering::Release);
                                continue;
                            }
                            total += j.events.len();
                            jobs.push(j);
                        }
                        Err(_) => break,
                    }
                }
                let remaining = self.shared.config.batch_size.saturating_sub(total);
                let buffered = self.shared.take_merged(remaining);
                self.process(jobs, buffered).await;
                if pending_shutdown.is_some() {
                    break;
                }
                if rx.is_empty() && self.shared.has_merged() {
                    self.drain_merged(usize::MAX).await;
                }
                continue;
            }

            let mut jobs = vec![first];
            let mut total: usize = jobs[0].events.len();
            let deadline = Instant::now() + self.shared.config.coalesce_window;
            while total < self.shared.config.batch_size {
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                match tokio::time::timeout(deadline - now, rx.recv()).await {
                    Ok(Some(j)) => {
                        if let Some(done) = j.shutdown {
                            pending_shutdown = Some(done);
                            break;
                        }
                        if j.wake {
                            self.shared.wake_pending.store(false, Ordering::Release);
                            continue;
                        }
                        total += j.events.len();
                        jobs.push(j);
                    }
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
            let remaining = self.shared.config.batch_size.saturating_sub(total);
            let buffered = self.shared.take_merged(remaining);
            self.process(jobs, buffered).await;

            if pending_shutdown.is_some() {
                break;
            }
            if rx.is_empty() && self.shared.has_merged() {
                self.drain_merged(usize::MAX).await;
            }
        }

        // 退出排空：先处理通道中已受理但未消费的作业（停止接收后不再有新提交），
        // 再按批次排空合并缓冲；超过硬时限或写入失败时，把剩余事件原子暂存到磁盘。
        loop {
            if self.shared.spool.is_some() && self.drain_deadline_reached() {
                self.spool_pending(rx, &mut pending_shutdown).await;
                break;
            }
            let mut jobs = Vec::new();
            let mut total = 0usize;
            while let Ok(j) = rx.try_recv() {
                if let Some(done) = j.shutdown {
                    pending_shutdown = Some(done);
                    continue;
                }
                if j.wake {
                    continue;
                }
                total += j.events.len();
                jobs.push(j);
                if total >= self.shared.config.batch_size {
                    break;
                }
            }
            if jobs.is_empty() {
                break;
            }
            let remaining = self.shared.config.batch_size.saturating_sub(total);
            let buffered = self.shared.take_merged(remaining);
            if !self.process(jobs, buffered).await {
                if self.shared.spool.is_some() {
                    self.spool_pending(rx, &mut pending_shutdown).await;
                }
                break;
            }
        }
        if !(self.shared.spool.is_some() && self.drain_deadline_reached()) {
            self.drain_merged(usize::MAX).await;
        }
        if self.shared.spool.is_some() && self.drain_deadline_reached() {
            self.spool_pending(rx, &mut pending_shutdown).await;
        }

        self.shared.phase.store(PHASE_STOPPED, Ordering::SeqCst);
        self.shared.consumer_alive.store(false, Ordering::Release);
        {
            let mut guard = self
                .shared
                .shutdown_report
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(report) = guard.as_mut() {
                report.lifecycle = "stopped".into();
                report.unfinished_events = self.unfinished_events();
                let (spooled, unsaved) = self.shutdown_deltas();
                report.spooled_events = spooled;
                report.unsaved_events = unsaved;
                report.timed_out = self.shared.spool_triggered.load(Ordering::SeqCst);
                report.recovery = self.recovery_text(report.unfinished_events, spooled, unsaved);
                report.elapsed_ms = self
                    .shared
                    .shutdown_started
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .map(|t| t.elapsed().as_millis() as u64)
                    .unwrap_or(report.elapsed_ms);
            }
        }
        self.shared.shutdown_notify.notify_waiters();
        if let Some(done) = pending_shutdown {
            let _ = done.send(());
        }
    }

    pub(crate) fn drain_deadline_reached(&self) -> bool {
        self.shared
            .drain_deadline
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .map(|d| Instant::now() >= d)
            .unwrap_or(false)
    }

    pub(crate) fn recovery_text(
        &self,
        unfinished: usize,
        spooled: usize,
        unsaved: usize,
    ) -> String {
        if unsaved > 0 {
            format!(
                "{} 条事件既未写入也未暂存：调用方必须按幂等键重试；已提交批次由 SQLite 事务保证完整",
                unsaved
            )
        } else if spooled > 0 {
            format!(
                "退出超时：{} 条已受理事件已原子暂存到 {:?}，下次启动自动幂等重放",
                spooled,
                self.shared.spool.as_ref().map(|s| s.dir())
            )
        } else if unfinished == 0 {
            "全部已受理事件均已写入（关键事件提交均收到确认）".to_string()
        } else {
            "仍有事件未写入：调用方应按幂等键重试；重启后遗留 running 轮次由 recover_after_restart 归位"
                .to_string()
        }
    }

    /// 把通道与合并缓冲中的剩余事件原子暂存到磁盘；等待确认的提交收到可重试错误。
    /// 返回实际暂存的事件数；暂存失败时返回 0 并把数量记入 unsaved。
    pub(crate) async fn spool_pending(
        &self,
        rx: &mut mpsc::Receiver<Job>,
        pending_shutdown: &mut Option<oneshot::Sender<()>>,
    ) -> usize {
        let mut items: Vec<(AgentEvent, Transport)> = Vec::new();
        let mut acks: Vec<Ack> = Vec::new();
        while let Ok(j) = rx.try_recv() {
            if let Some(done) = j.shutdown {
                *pending_shutdown = Some(done);
                continue;
            }
            if j.wake {
                continue;
            }
            if let Some(ack) = j.ack {
                acks.push(ack);
            }
            items.extend(j.events);
        }
        items.extend(self.shared.take_merged(usize::MAX));
        self.shared.spool_triggered.store(true, Ordering::SeqCst);
        let total = items.len();
        let spooled = self.spool_events(items, "shutdown").await;
        let err = if total > 0 && spooled == 0 {
            AppError::Unavailable("服务正在退出：部分事件未写入，请按幂等键重试".into())
        } else if total > 0 {
            AppError::Unavailable("服务正在退出：事件已原子暂存，重启后自动重放".into())
        } else {
            AppError::Unavailable("服务正在退出".into())
        };
        for ack in acks {
            let _ = ack.send(Err(err.duplicate()));
        }
        spooled
    }

    /// 写盘本身不持有任何管线锁；失败只报告，绝不把未落盘事件谎报为已保存。
    pub(crate) async fn spool_events(
        &self,
        items: Vec<(AgentEvent, Transport)>,
        tag: &'static str,
    ) -> usize {
        let n = items.len();
        if n == 0 {
            return 0;
        }
        let Some(spool) = self.shared.spool.clone() else {
            self.shared
                .counters
                .events_unsaved
                .fetch_add(n as u64, Ordering::Relaxed);
            return 0;
        };
        let result = tokio::task::spawn_blocking(move || spool.write_batches(&items, tag)).await;
        match result {
            Ok(Ok(paths)) => {
                self.shared
                    .counters
                    .events_spooled
                    .fetch_add(n as u64, Ordering::Relaxed);
                tracing::warn!(
                    "退出/写失败：{} 条事件已原子暂存到 {} 个文件",
                    n,
                    paths.len()
                );
                n
            }
            Ok(Err(e)) => {
                self.shared
                    .counters
                    .spool_failures
                    .fetch_add(1, Ordering::Relaxed);
                self.shared
                    .counters
                    .events_unsaved
                    .fetch_add(n as u64, Ordering::Relaxed);
                tracing::error!("事件暂存失败（{} 条未保存）: {}", n, e);
                *self
                    .shared
                    .spool_error
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
                0
            }
            Err(e) => {
                self.shared
                    .counters
                    .spool_failures
                    .fetch_add(1, Ordering::Relaxed);
                self.shared
                    .counters
                    .events_unsaved
                    .fetch_add(n as u64, Ordering::Relaxed);
                let msg = format!("事件暂存任务异常: {}", e);
                tracing::error!("{}（{} 条未保存）", msg, n);
                *self
                    .shared
                    .spool_error
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = Some(msg);
                0
            }
        }
    }

    /// 反复处理合并缓冲直到清空；写入失败时停下（事件已写回缓冲，不静默丢弃）。
    /// 返回实际成功处理的批次数量。
    pub(crate) async fn drain_merged(&self, max_batches: usize) -> usize {
        let mut batches = 0usize;
        while batches < max_batches && self.shared.has_merged() {
            if self.shared.spool.is_some() && self.drain_deadline_reached() {
                break;
            }
            let batch = self.shared.take_merged(self.shared.config.batch_size);
            if batch.is_empty() {
                break;
            }
            if !self.process(Vec::new(), batch).await {
                break;
            }
            batches += 1;
        }
        batches
    }
}
