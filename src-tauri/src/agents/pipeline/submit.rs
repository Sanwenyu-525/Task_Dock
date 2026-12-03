//! 提交、快路径与等待入队。

use super::*;

impl IngestPipeline {
    pub async fn flush(&self) -> AppResult<()> {
        let (tx, rx) = oneshot::channel();
        let job = Job {
            events: Vec::new(),
            ack: Some(tx),
            enqueued: Instant::now(),
            _permits: None,
            shutdown: None,
            wake: false,
        };
        self.tx
            .send(job)
            .await
            .map_err(|_| AppError::Unavailable("接入管线已关闭".into()))?;
        match tokio::time::timeout(self.shared.config.ack_timeout, rx).await {
            Ok(Ok(Ok(_))) => Ok(()),
            Ok(Ok(Err(e))) => Err(e),
            Ok(Err(_)) => Err(AppError::Unavailable("接入管线已关闭".into())),
            Err(_) => Err(AppError::Overloaded("等待落库超时".into())),
        }
    }

    /// 提交事件。
    /// - `wait=true`：等待事务提交后返回（关键状态/批量/需要确认的调用方）。
    /// - `wait=false`：running 等非关键事件可快速入队；队列满时进入合并缓冲。
    pub async fn submit(
        &self,
        events: Vec<AgentEvent>,
        transport: Transport,
        submitter: &'static str,
        wait: bool,
    ) -> AppResult<SubmitReceipt> {
        // 按一次提交请求聚合（不逐条事件打点）；失败路径记耗时 + 失败计数（§26.3）。
        let started = Instant::now();
        let result = self.submit_inner(events, transport, submitter, wait).await;
        match &result {
            Ok(_) => crate::diagnostics::metrics::record_duration_async("agent", "submit", started),
            Err(e) => {
                crate::diagnostics::metrics::record_duration_async("agent", "submit", started);
                crate::diagnostics::metrics::record_failure("agent", "submit", e);
            }
        }
        result
    }

    pub(crate) async fn submit_inner(
        &self,
        mut events: Vec<AgentEvent>,
        transport: Transport,
        _submitter: &'static str,
        wait: bool,
    ) -> AppResult<SubmitReceipt> {
        if events.is_empty() {
            return Err(AppError::Validation("事件列表为空".into()));
        }
        let _submit_guard = self
            .begin_submit()
            .ok_or_else(|| AppError::Unavailable("接入管线已关闭".into()))?;
        // 服务端受理序号：在入口、任何等待之前分配，跨队列/合并缓冲/通道保持因果顺序。
        for ev in events.iter_mut() {
            if ev.ingest_seq.is_none() {
                ev.ingest_seq = Some(next_ingest_seq());
            }
        }
        let mut critical = false;
        for ev in &events {
            let state = validate_event(ev)?;
            if is_critical(state) {
                critical = true;
            }
        }
        let mergeable = !critical && events.len() == 1;

        if mergeable && !wait {
            if let Some(receipt) = self.try_fast_enqueue(&events, transport) {
                return Ok(receipt);
            }
            return Ok(self.merge_or_sample(events, transport));
        }

        self.enqueue_waited(events, transport, wait).await
    }

    pub(crate) fn try_fast_enqueue(
        &self,
        events: &[AgentEvent],
        transport: Transport,
    ) -> Option<SubmitReceipt> {
        let permit = self.shared.sem.clone().try_acquire_owned().ok()?;
        let job = Job {
            events: events.iter().cloned().map(|e| (e, transport)).collect(),
            ack: None,
            enqueued: Instant::now(),
            _permits: Some(permit),
            shutdown: None,
            wake: false,
        };
        match self.tx.try_send(job) {
            Ok(()) => {
                self.shared
                    .counters
                    .submissions
                    .fetch_add(1, Ordering::Relaxed);
                self.shared
                    .counters
                    .events_received
                    .fetch_add(events.len() as u64, Ordering::Relaxed);
                self.shared
                    .counters
                    .queue_jobs
                    .fetch_add(1, Ordering::Relaxed);
                Some(SubmitReceipt {
                    accepted: events.len(),
                    ..Default::default()
                })
            }
            Err(_) => None,
        }
    }

    /// 非关键事件在队列满时进入按轮次键的合并缓冲；缓冲也满则显式采样。
    pub(crate) fn merge_or_sample(
        &self,
        events: Vec<AgentEvent>,
        transport: Transport,
    ) -> SubmitReceipt {
        let ev = &events[0];
        let key = coalesce_key(ev, transport);
        let mut map = self.shared.merge.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = map.get_mut(&key) {
            *slot = (ev.clone(), transport);
            self.shared
                .counters
                .events_merged
                .fetch_add(1, Ordering::Relaxed);
            self.shared
                .counters
                .events_received
                .fetch_add(1, Ordering::Relaxed);
            drop(map);
            self.wake_consumer();
            return SubmitReceipt {
                accepted: 0,
                merged: true,
                ..Default::default()
            };
        }
        if map.len() >= self.shared.config.merge_buffer_capacity {
            self.shared
                .counters
                .events_sampled
                .fetch_add(1, Ordering::Relaxed);
            self.shared
                .counters
                .events_received
                .fetch_add(1, Ordering::Relaxed);
            return SubmitReceipt {
                accepted: 0,
                sampled: true,
                ..Default::default()
            };
        }
        map.insert(key, (ev.clone(), transport));
        drop(map);
        self.shared
            .counters
            .events_received
            .fetch_add(1, Ordering::Relaxed);
        self.wake_consumer();
        SubmitReceipt {
            accepted: 0,
            merged: true,
            ..Default::default()
        }
    }

    pub(crate) fn wake_consumer(&self) {
        if self.shared.closed.load(Ordering::Acquire) {
            return;
        }
        if !self.shared.wake_pending.swap(true, Ordering::AcqRel)
            && self.tx.try_send(Job::wake()).is_err()
        {
            self.shared.wake_pending.store(false, Ordering::Release);
        }
    }

    pub(crate) async fn enqueue_waited(
        &self,
        events: Vec<AgentEvent>,
        transport: Transport,
        wait: bool,
    ) -> AppResult<SubmitReceipt> {
        let n = events.len();
        if n > self.shared.config.queue_capacity {
            self.shared
                .counters
                .overload_rejects
                .fetch_add(1, Ordering::Relaxed);
            return Err(AppError::Overloaded(format!(
                "单次提交 {} 条超过队列容量 {}",
                n, self.shared.config.queue_capacity
            )));
        }
        let permits = match tokio::time::timeout(
            self.shared.config.enqueue_timeout,
            self.shared.sem.clone().acquire_many_owned(n as u32),
        )
        .await
        {
            Ok(Ok(p)) => p,
            Ok(Err(_)) => {
                return Err(AppError::Unavailable("接入管线已关闭".into()));
            }
            Err(_) => {
                self.shared
                    .counters
                    .overload_rejects
                    .fetch_add(1, Ordering::Relaxed);
                return Err(AppError::Overloaded("接入队列已满，请重试".into()));
            }
        };
        let (ack_tx, ack_rx) = oneshot::channel();
        let job = Job {
            events: events.iter().cloned().map(|e| (e, transport)).collect(),
            ack: wait.then_some(ack_tx),
            enqueued: Instant::now(),
            _permits: Some(permits),
            shutdown: None,
            wake: false,
        };
        match tokio::time::timeout(self.shared.config.enqueue_timeout, self.tx.send(job)).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => return Err(AppError::Unavailable("接入管线已关闭".into())),
            Err(_) => {
                self.shared
                    .counters
                    .overload_rejects
                    .fetch_add(1, Ordering::Relaxed);
                return Err(AppError::Overloaded("接入队列拥塞，请重试".into()));
            }
        }
        self.shared
            .counters
            .submissions
            .fetch_add(1, Ordering::Relaxed);
        self.shared
            .counters
            .events_received
            .fetch_add(n as u64, Ordering::Relaxed);
        self.shared
            .counters
            .queue_jobs
            .fetch_add(1, Ordering::Relaxed);
        if !wait {
            return Ok(SubmitReceipt {
                accepted: n,
                ..Default::default()
            });
        }
        match tokio::time::timeout(self.shared.config.ack_timeout, ack_rx).await {
            Ok(Ok(Ok(outs))) => Ok(SubmitReceipt {
                accepted: n,
                outcomes: Some(outs),
                ..Default::default()
            }),
            Ok(Ok(Err(e))) => Err(e),
            Ok(Err(_)) => Err(AppError::Unavailable("接入管线已关闭".into())),
            Err(_) => {
                // 提交可能已在后台完成；调用方按幂等键重试是安全的
                Err(AppError::Overloaded("等待写入超时，请重试".into()))
            }
        }
    }
}
