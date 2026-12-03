//! 运行指标快照。

use super::*;

impl IngestPipeline {
    pub fn stats(&self) -> PipelineStats {
        let c = &self.shared.counters;
        let m = self
            .shared
            .metrics
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        PipelineStats {
            running: self.shared.consumer_alive.load(Ordering::Acquire),
            lifecycle: phase_name(self.phase()).to_string(),
            submissions: c.submissions.load(Ordering::Relaxed),
            events_received: c.events_received.load(Ordering::Relaxed),
            events_processed: c.events_processed.load(Ordering::Relaxed),
            events_merged: c.events_merged.load(Ordering::Relaxed),
            events_sampled: c.events_sampled.load(Ordering::Relaxed),
            overload_rejects: c.overload_rejects.load(Ordering::Relaxed),
            commit_failures: c.commit_failures.load(Ordering::Relaxed),
            fallback_jobs: c.fallback_jobs.load(Ordering::Relaxed),
            events_spooled: c.events_spooled.load(Ordering::Relaxed),
            spool_failures: c.spool_failures.load(Ordering::Relaxed),
            events_unsaved: c.events_unsaved.load(Ordering::Relaxed),
            spool_pending_files: self
                .shared
                .spool
                .as_ref()
                .map(|s| s.pending_files_count())
                .unwrap_or(0),
            batches: c.batches.load(Ordering::Relaxed),
            queue_capacity: self.shared.config.queue_capacity,
            queue_depth_events: self
                .shared
                .config
                .queue_capacity
                .saturating_sub(self.shared.sem.available_permits()),
            queue_depth_jobs: c.queue_jobs.load(Ordering::Relaxed),
            merge_buffer: self.shared.merge_len(),
            last_batch_size: c.last_batch_size.load(Ordering::Relaxed),
            max_batch_size: c.max_batch_size.load(Ordering::Relaxed),
            coalesce_ms: self.shared.config.coalesce_window.as_millis() as u64,
            ingest_latency: m.ingest.percentiles(),
            db_write_latency: m.db_write.percentiles(),
            last_flush_at: m.last_flush_at.clone(),
            uptime_secs: self.shared.started_at.elapsed().as_secs(),
        }
    }
}
