//! 自动扫描调度：首扫、目录变化防抖、连续变化合并上限与冲突延迟重试。

use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use crate::db::Db;

use super::{process_root, watch, SessionControl};

pub(super) const DEBOUNCE_WINDOW: Duration = Duration::from_millis(1500);
pub(super) const MAX_COALESCE_WINDOW: Duration = Duration::from_secs(5);
pub(super) const CONFLICT_RETRY_DELAY: Duration = Duration::from_secs(2);
const LOOP_IDLE_WAIT: Duration = Duration::from_secs(1);

#[derive(Debug)]
pub(super) struct RootState {
    pending: bool,
    immediate: bool,
    burst_start: Instant,
    last_event: Instant,
    retry_at: Option<Instant>,
}

impl RootState {
    pub(super) fn initial(now: Instant) -> Self {
        Self {
            pending: true,
            immediate: true,
            burst_start: now,
            last_event: now,
            retry_at: None,
        }
    }

    pub(super) fn mark_event(&mut self, now: Instant) {
        if !self.pending {
            self.burst_start = now;
            self.pending = true;
        }
        self.immediate = false;
        self.last_event = now;
        self.retry_at = None;
    }

    pub(super) fn due_at(&self) -> Option<Instant> {
        if !self.pending {
            return None;
        }
        if self.immediate {
            return Some(self.burst_start);
        }
        let base = (self.last_event + DEBOUNCE_WINDOW).min(self.burst_start + MAX_COALESCE_WINDOW);
        Some(self.retry_at.map_or(base, |retry| retry.max(base)))
    }

    pub(super) fn reset_after_scan(&mut self) {
        self.pending = false;
        self.immediate = false;
        self.retry_at = None;
    }

    pub(super) fn defer_conflict(&mut self, now: Instant) {
        self.pending = true;
        self.immediate = false;
        self.retry_at = Some(now + CONFLICT_RETRY_DELAY);
    }
}

pub(super) fn run_loop(
    db: Arc<Db>,
    project_id: String,
    roots: Vec<watch::WatchSpec>,
    tx: Sender<String>,
    rx: Receiver<String>,
    control: Arc<SessionControl>,
    app: Option<AppHandle>,
) {
    let now = Instant::now();
    let mut states: HashMap<String, RootState> = roots
        .iter()
        .map(|spec| (spec.root_id.clone(), RootState::initial(now)))
        .collect();
    for spec in &roots {
        if !watch::spawn(spec.clone(), tx.clone(), Arc::clone(&control.cancel)) {
            tracing::warn!(root_id = %spec.root_id, "自动扫描目录监听启动失败，退回打开时增量扫描");
        }
    }
    while !control.cancel.load(Ordering::SeqCst) {
        drain_events(&rx, &mut states);
        let now = Instant::now();
        if let Some(root_id) = next_due_root(&states, now) {
            let keep_going = match states.get_mut(&root_id) {
                Some(state) => {
                    process_root(&db, &project_id, &root_id, state, &control, app.as_ref())
                }
                None => true,
            };
            if !keep_going {
                break;
            }
            continue;
        }
        let wait = next_wait(&states, now);
        match rx.recv_timeout(wait) {
            Ok(root_id) => {
                if let Some(state) = states.get_mut(&root_id) {
                    state.mark_event(Instant::now());
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => std::thread::sleep(Duration::from_millis(200)),
        }
    }
}

fn drain_events(rx: &Receiver<String>, states: &mut HashMap<String, RootState>) {
    let now = Instant::now();
    while let Ok(root_id) = rx.try_recv() {
        if let Some(state) = states.get_mut(&root_id) {
            state.mark_event(now);
        }
    }
}

fn next_due_root(states: &HashMap<String, RootState>, now: Instant) -> Option<String> {
    states
        .iter()
        .filter_map(|(root_id, state)| {
            state
                .due_at()
                .filter(|due| *due <= now)
                .map(|due| (due, root_id.clone()))
        })
        .min()
        .map(|(_, root_id)| root_id)
}

fn next_wait(states: &HashMap<String, RootState>, now: Instant) -> Duration {
    let due = states.values().filter_map(RootState::due_at).min();
    match due {
        Some(due) if due > now => (due - now).min(LOOP_IDLE_WAIT),
        Some(_) => Duration::ZERO,
        None => LOOP_IDLE_WAIT,
    }
}
