//! Agent 接入流水线单元测试

use super::*;
use crate::agents::EventOrigin;
use std::sync::atomic::AtomicBool;

struct FakeSink {
    events: Mutex<Vec<AgentEvent>>,
    fail_next_multi: AtomicBool,
    commits: AtomicUsize,
}

impl FakeSink {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            events: Mutex::new(Vec::new()),
            fail_next_multi: AtomicBool::new(false),
            commits: AtomicUsize::new(0),
        })
    }
}

impl IngestSink for FakeSink {
    fn commit_events(&self, items: &[(AgentEvent, Transport)]) -> AppResult<Vec<IngestOutcome>> {
        if items.len() > 1 && self.fail_next_multi.swap(false, Ordering::SeqCst) {
            return Err(AppError::Agent("模拟批量失败".into()));
        }
        self.commits.fetch_add(1, Ordering::Relaxed);
        let mut guard = self.events.lock().unwrap();
        guard.extend(items.iter().map(|(e, _)| e.clone()));
        Ok(items
            .iter()
            .enumerate()
            .map(|(i, (e, _))| IngestOutcome {
                run_row_id: format!("run-{}", i),
                session_row_id: format!("sess-{}", e.session_id),
                state: AgentState::parse(&e.state).unwrap_or(AgentState::Running),
                prev_state: None,
                deduplicated: false,
                late: false,
                backfill: false,
                notification: None,
                origin: EventOrigin::Real,
            })
            .collect())
    }
    fn after_batch(&self, _events: &[AgentEvent], _outcomes: &[IngestOutcome]) {}
}

fn ev(session: &str, run: &str, state: &str) -> AgentEvent {
    AgentEvent {
        source_id: "bridge".into(),
        session_id: session.into(),
        run_id: Some(run.into()),
        state: state.into(),
        ..Default::default()
    }
}

fn config() -> PipelineConfig {
    PipelineConfig {
        queue_capacity: 1024,
        batch_size: 100,
        coalesce_window: Duration::from_millis(150),
        enqueue_timeout: Duration::from_millis(200),
        ack_timeout: Duration::from_secs(3),
        merge_buffer_capacity: 8,
        shutdown_timeout: Duration::from_secs(3),
        spool_timeout: Duration::from_secs(5),
        spool_dir: None,
        diagnostics: true,
    }
}

// ── P0-01 顺序屏障 ────────────────────────────────────────

fn seq_ev(session: &str, run: &str, state: &str, seq: u64) -> AgentEvent {
    let mut e = ev(session, run, state);
    e.ingest_seq = Some(seq);
    e
}

fn job_of(events: Vec<(AgentEvent, Transport)>) -> Job {
    Job {
        events,
        ack: None,
        enqueued: Instant::now(),
        _permits: None,
        shutdown: None,
        wake: false,
    }
}

fn recorded_seqs(sink: &FakeSink) -> Vec<u64> {
    sink.events
        .lock()
        .unwrap()
        .iter()
        .map(|e| e.ingest_seq.unwrap_or(0))
        .collect()
}

fn temp_spool_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "td-pipeline-spool-{}-{}",
        tag,
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// 持续失败：主批量与逐作业回退都失败，用于验证「能落盘就暂存，不能就如实计未保存」。
struct FailingSink;

impl IngestSink for FailingSink {
    fn commit_events(&self, _items: &[(AgentEvent, Transport)]) -> AppResult<Vec<IngestOutcome>> {
        Err(AppError::Agent("模拟数据库持续失败".into()))
    }
    fn after_batch(&self, _events: &[AgentEvent], _outcomes: &[IngestOutcome]) {}
}

struct SlowSink {
    events: Mutex<Vec<AgentEvent>>,
    delay: Duration,
}

impl SlowSink {
    fn new(delay: Duration) -> Arc<Self> {
        Arc::new(Self {
            events: Mutex::new(Vec::new()),
            delay,
        })
    }
}

impl IngestSink for SlowSink {
    fn commit_events(&self, items: &[(AgentEvent, Transport)]) -> AppResult<Vec<IngestOutcome>> {
        std::thread::sleep(self.delay);
        self.events
            .lock()
            .unwrap()
            .extend(items.iter().map(|(e, _)| e.clone()));
        Ok(items
            .iter()
            .enumerate()
            .map(|(i, (e, _))| IngestOutcome {
                run_row_id: format!("run-{}", i),
                session_row_id: format!("sess-{}", e.session_id),
                state: AgentState::parse(&e.state).unwrap_or(AgentState::Running),
                prev_state: None,
                deduplicated: false,
                late: false,
                backfill: false,
                notification: None,
                origin: EventOrigin::Real,
            })
            .collect())
    }
    fn after_batch(&self, _events: &[AgentEvent], _outcomes: &[IngestOutcome]) {}
}

mod part_01;
mod part_02;
