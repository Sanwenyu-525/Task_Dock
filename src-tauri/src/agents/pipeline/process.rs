//! 批处理与失败回退。

use super::*;

impl IngestPipeline {
    /// 写入一批事件。返回是否成功提交（false 时已按作业回退，缓冲事件已写回）。
    pub(crate) async fn process(
        &self,
        jobs: Vec<Job>,
        buffered: Vec<(AgentEvent, Transport)>,
    ) -> bool {
        if jobs.is_empty() && buffered.is_empty() {
            return true;
        }
        let job_lens: Vec<usize> = jobs.iter().map(|j| j.events.len()).collect();
        let mut raw: Vec<(u64, Option<usize>, AgentEvent, Transport)> =
            Vec::with_capacity(job_lens.iter().sum::<usize>() + buffered.len());
        for (ji, job) in jobs.iter().enumerate() {
            for (ev, transport) in &job.events {
                raw.push((ev.ingest_seq.unwrap_or(0), Some(ji), ev.clone(), *transport));
            }
        }
        for (ev, transport) in &buffered {
            raw.push((ev.ingest_seq.unwrap_or(0), None, ev.clone(), *transport));
        }
        // 稳定排序：主队列与合并缓冲共用同一因果顺序（受理序号在入口分配）。
        raw.sort_by_key(|(seq, _, _, _)| *seq);

        let mut items: Vec<(AgentEvent, Transport)> = Vec::with_capacity(raw.len());
        let mut item_jobs: Vec<Vec<usize>> = Vec::with_capacity(raw.len());
        // 同一轮次键的连续 running 进度合并；关键状态出现即形成屏障，之后的进度不得与其合并。
        let mut running_slot: HashMap<String, usize> = HashMap::new();
        let mut coalesced: u64 = 0;
        for (_, ji, ev, transport) in raw {
            let state = AgentState::parse(&ev.state);
            let key = coalesce_key(&ev, transport);
            let single_running =
                state == Some(AgentState::Running) && ji.map(|i| job_lens[i] == 1).unwrap_or(true);
            if single_running {
                if let Some(&idx) = running_slot.get(&key) {
                    items[idx] = (ev, transport);
                    if let Some(ji) = ji {
                        item_jobs[idx].push(ji);
                    }
                    coalesced += 1;
                    continue;
                }
            }
            let idx = items.len();
            items.push((ev, transport));
            item_jobs.push(ji.map(|i| vec![i]).unwrap_or_default());
            if single_running {
                running_slot.insert(key, idx);
            } else {
                running_slot.remove(&key);
            }
        }

        if items.is_empty() {
            for job in jobs {
                if let Some(ack) = job.ack {
                    let _ = ack.send(Ok(Vec::new()));
                }
            }
            return true;
        }

        let batch_len = items.len();
        self.shared.counters.batches.fetch_add(1, Ordering::Relaxed);
        self.shared
            .counters
            .last_batch_size
            .store(batch_len, Ordering::Relaxed);
        self.shared
            .counters
            .events_merged
            .fetch_add(coalesced, Ordering::Relaxed);
        self.shared
            .counters
            .max_batch_size
            .fetch_max(batch_len, Ordering::Relaxed);
        self.shared.counters.queue_jobs.fetch_sub(
            jobs.iter().filter(|j| !j.events.is_empty()).count(),
            Ordering::Relaxed,
        );

        let sink = self.shared.sink.clone();
        let items_for_db = items.clone();
        // spawn_blocking 无取消语义：必须等真实写入结束，不能超时后当作已取消。
        self.shared
            .in_flight_events
            .fetch_add(batch_len, Ordering::AcqRel);
        let _inflight = InFlightGuard {
            shared: &self.shared,
            events: batch_len,
        };
        let join = tokio::task::spawn_blocking(move || {
            let db_started = Instant::now();
            let result = sink.commit_events(&items_for_db);
            let db_elapsed = db_started.elapsed();
            if let Ok(outcomes) = &result {
                let events: Vec<AgentEvent> = items_for_db.iter().map(|(e, _)| e.clone()).collect();
                sink.after_batch(&events, outcomes);
            }
            (result, db_elapsed)
        })
        .await;
        let (result, db_elapsed) = match join {
            Ok(v) => v,
            Err(e) => (
                Err(AppError::Agent(format!("写入任务异常: {}", e))),
                Duration::ZERO,
            ),
        };
        {
            let mut m = self
                .shared
                .metrics
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if self.shared.config.diagnostics {
                m.db_write.push(db_elapsed.as_micros() as u64);
                for job in &jobs {
                    if !job.events.is_empty() {
                        m.ingest.push(job.enqueued.elapsed().as_micros() as u64);
                    }
                }
            }
            m.last_flush_at = Some(super::now_iso());
        }

        match result {
            Ok(outcomes) => {
                self.shared
                    .counters
                    .events_processed
                    .fetch_add(batch_len as u64, Ordering::Relaxed);
                for (ji, job) in jobs.into_iter().enumerate() {
                    if let Some(ack) = job.ack {
                        let outs: Vec<IngestOutcome> = item_jobs
                            .iter()
                            .enumerate()
                            .filter(|(_, owners)| owners.contains(&ji))
                            .filter_map(|(i, _)| outcomes.get(i).cloned())
                            .collect();
                        let _ = ack.send(Ok(outs));
                    }
                }
                true
            }
            Err(e) => {
                self.shared
                    .counters
                    .commit_failures
                    .fetch_add(1, Ordering::Relaxed);
                let (saved, failed) = self.fallback_jobs(jobs).await;
                self.shared
                    .counters
                    .events_processed
                    .fetch_add(saved as u64, Ordering::Relaxed);
                // 回退仍失败的事件：能落盘就暂存，下次启动幂等重放；否则如实计入未保存。
                if !failed.is_empty() {
                    self.spool_events(failed, "fallback").await;
                }
                // 合并缓冲事件（非关键）写回缓冲，下一轮重试；超出容量则显式采样
                if !buffered.is_empty() {
                    let mut map = self.shared.merge.lock().unwrap_or_else(|e| e.into_inner());
                    for (ev, tr) in buffered {
                        if map.len() >= self.shared.config.merge_buffer_capacity {
                            self.shared
                                .counters
                                .events_sampled
                                .fetch_add(1, Ordering::Relaxed);
                            continue;
                        }
                        map.insert(coalesce_key(&ev, tr), (ev, tr));
                    }
                    drop(map);
                    self.wake_consumer();
                }
                tracing::warn!("批量写入失败，已按作业回退: {}", e);
                false
            }
        }
    }

    /// 单批事务失败时的回退：每个作业独立事务，隔离坏事件，保留单作业原子性。
    /// 返回（回退成功写入的事件数，仍失败的事件）：失败事件交调用方落盘暂存。
    pub(crate) async fn fallback_jobs(
        &self,
        jobs: Vec<Job>,
    ) -> (usize, Vec<(AgentEvent, Transport)>) {
        let mut saved = 0usize;
        let mut failed: Vec<(AgentEvent, Transport)> = Vec::new();
        for job in jobs {
            if job.events.is_empty() {
                if let Some(ack) = job.ack {
                    let _ = ack.send(Ok(Vec::new()));
                }
                continue;
            }
            self.shared
                .counters
                .fallback_jobs
                .fetch_add(1, Ordering::Relaxed);
            let sink = self.shared.sink.clone();
            let evs = job.events.clone();
            let evs_len = evs.len();
            let result = tokio::task::spawn_blocking(move || {
                let r = sink.commit_events(&evs);
                if let Ok(outs) = &r {
                    let events: Vec<AgentEvent> = evs.iter().map(|(e, _)| e.clone()).collect();
                    sink.after_batch(&events, outs);
                }
                r
            })
            .await;
            match result {
                Ok(Ok(outs)) => {
                    saved += evs_len;
                    if let Some(ack) = job.ack {
                        let _ = ack.send(Ok(outs));
                    }
                }
                Ok(Err(e)) => {
                    self.shared
                        .counters
                        .commit_failures
                        .fetch_add(1, Ordering::Relaxed);
                    if let Some(ack) = job.ack {
                        let _ = ack.send(Err(e));
                    }
                    failed.extend(job.events);
                }
                Err(e) => {
                    self.shared
                        .counters
                        .commit_failures
                        .fetch_add(1, Ordering::Relaxed);
                    if let Some(ack) = job.ack {
                        let _ = ack.send(Err(AppError::Agent(format!("写入任务异常: {}", e))));
                    }
                    failed.extend(job.events);
                }
            }
        }
        (saved, failed)
    }
}
