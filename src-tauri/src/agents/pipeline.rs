//! 有界事件接入管线。
//!
//! 所有高频入口（HTTP / 文件投递 / 插件桥接）先经过本管线，再由单一消费者
//! 以「一个事务一批」写入 SQLite：
//! - 有界队列（按事件数计容量，默认 1024）+ 信号量背压；
//! - 批处理（默认 ≤100 事件）与合并窗口（默认 250ms，可配置 100~500ms）；
//! - 仅对同一 Agent/实例/会话/轮次/通道的重复 running 事件做合并；
//!   waiting/failed/completed/disconnected/idle 等关键状态永不合并、永不静默丢弃；
//! - 队列满时：非关键事件进入内存合并缓冲（按轮次键覆盖）或显式采样计数；
//!   关键事件返回可重试错误（`AppError::Overloaded`），绝不伪装成功；
//! - 单批次写失败时按作业回退（每个作业独立事务），隔离坏事件、保留单作业原子性；
//! - 提交后副作用（通知/广播/托盘）每批只执行一次；
//! - 显式生命周期：start / shutdown（排空队列与合并缓冲后退出）；
//! - 轻量指标：队列深度、吞吐、合并/采样数、拒绝数、接入与写库延迟分位。

pub(crate) use std::collections::HashMap;
pub(crate) use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
pub(crate) use std::sync::{Arc, Mutex};
pub(crate) use std::time::{Duration, Instant};

pub(crate) use serde::Serialize;
pub(crate) use tokio::sync::{mpsc, oneshot, OwnedSemaphorePermit, Semaphore};

use super::{
    next_ingest_seq, validate_event, AgentEvent, AgentHub, AgentState, IngestOutcome, Transport,
};
pub(crate) use super::{now_iso, spool};
pub(crate) use crate::db::Settings;
pub(crate) use crate::error::{AppError, AppResult};

pub const DEFAULT_QUEUE_CAPACITY: usize = 1024;
pub const DEFAULT_BATCH_SIZE: usize = 100;
pub const DEFAULT_COALESCE_MS: u64 = 250;
const MAX_MERGE_BUFFER: usize = 4096;

/// 批量写入目标（AgentHub 的数据库实现 / 测试用假实现）。
pub trait IngestSink: Send + Sync + 'static {
    fn commit_events(&self, items: &[(AgentEvent, Transport)]) -> AppResult<Vec<IngestOutcome>>;
    fn after_batch(&self, events: &[AgentEvent], outcomes: &[IngestOutcome]);
}

impl IngestSink for AgentHub {
    fn commit_events(&self, items: &[(AgentEvent, Transport)]) -> AppResult<Vec<IngestOutcome>> {
        AgentHub::commit_events(self, items)
    }
    fn after_batch(&self, events: &[AgentEvent], outcomes: &[IngestOutcome]) {
        AgentHub::after_batch(self, events, outcomes)
    }
}

#[derive(Debug, Clone)]
pub struct PipelineConfig {
    /// 队列容量（事件数）
    pub queue_capacity: usize,
    /// 单事务最大事件数
    pub batch_size: usize,
    /// 合并窗口：首批到达后最多等待多久凑批
    pub coalesce_window: Duration,
    /// 关键事件等待信号量/入队的上限
    pub enqueue_timeout: Duration,
    /// 等待提交确认的上限（HTTP 请求等待已提交）
    pub ack_timeout: Duration,
    /// 合并缓冲最多保留的不同轮次键数量
    pub merge_buffer_capacity: usize,
    /// 退出排空总时限（超过后把未写入事件原子暂存到磁盘，不取消正在进行的写入）
    pub shutdown_timeout: Duration,
    /// 超时后写暂存文件的额外时限（应用退出最多等待 shutdown_timeout + spool_timeout）
    pub spool_timeout: Duration,
    /// 事件暂存目录；None 表示不落盘（测试/无数据目录场景）
    pub spool_dir: Option<std::path::PathBuf>,
    /// 是否采样延迟分位（关闭后仅保留计数器）
    pub diagnostics: bool,
}

impl Default for PipelineConfig {
    fn default() -> Self {
        Self {
            queue_capacity: DEFAULT_QUEUE_CAPACITY,
            batch_size: DEFAULT_BATCH_SIZE,
            coalesce_window: Duration::from_millis(DEFAULT_COALESCE_MS),
            enqueue_timeout: Duration::from_millis(1500),
            ack_timeout: Duration::from_secs(15),
            merge_buffer_capacity: MAX_MERGE_BUFFER,
            shutdown_timeout: Duration::from_secs(10),
            spool_timeout: Duration::from_secs(5),
            spool_dir: None,
            diagnostics: true,
        }
    }
}

impl PipelineConfig {
    pub fn from_settings(settings: &Settings) -> Self {
        Self {
            queue_capacity: settings.ingest_queue_capacity.clamp(16, 65_536),
            batch_size: settings.ingest_batch_size.clamp(1, 1000),
            coalesce_window: Duration::from_millis(settings.ingest_coalesce_ms.clamp(100, 500)),
            enqueue_timeout: Duration::from_millis(1500),
            ack_timeout: Duration::from_secs(15),
            merge_buffer_capacity: MAX_MERGE_BUFFER,
            shutdown_timeout: Duration::from_secs(10),
            spool_timeout: Duration::from_secs(5),
            spool_dir: None,
            diagnostics: settings.perf_diagnostics_enabled,
        }
    }

    fn channel_capacity(&self) -> usize {
        self.queue_capacity.clamp(16, 4096)
    }
}

// 生命周期：RUNNING → QUIESCING（停收新提交）→ DRAINING（排空通道与合并缓冲）→ STOPPED。
pub const PHASE_RUNNING: u8 = 0;
pub const PHASE_QUIESCING: u8 = 1;
pub const PHASE_DRAINING: u8 = 2;
pub const PHASE_STOPPED: u8 = 3;

pub fn phase_name(phase: u8) -> &'static str {
    match phase {
        PHASE_QUIESCING => "quiescing",
        PHASE_DRAINING => "draining",
        PHASE_STOPPED => "stopped",
        _ => "running",
    }
}

/// 退出排空结果：显式报告完成了多少、还剩多少、是否超时，以及恢复方式。
#[derive(Debug, Clone, Serialize)]
pub struct ShutdownReport {
    pub lifecycle: String,
    /// 第二次及以后调用（管线已停止）
    pub already_stopped: bool,
    pub timed_out: bool,
    pub elapsed_ms: u64,
    /// 关闭开始时通道内待处理事件数（信号量占用）
    pub queued_events_at_start: usize,
    /// 关闭开始时合并缓冲事件数
    pub merge_events_at_start: usize,
    /// 本次关闭排空期间写入的事件数
    pub drained_events: u64,
    /// 本次管线生命周期内累计写入事件数
    pub events_processed: u64,
    /// 返回时仍未写入的事件数（排队 + 合并缓冲 + 正在写的批次）
    pub unfinished_events: usize,
    /// 本次退出期间原子暂存到磁盘、等待重启重放的事件数
    pub spooled_events: usize,
    /// 报告时磁盘上待重放的暂存文件总数（含运行期回退失败暂存）
    pub spool_files: usize,
    /// 暂存失败的事件数（既未落库也未暂存，必须由调用方重试）
    pub unsaved_events: usize,
    pub spool_error: Option<String>,
    pub recovery: String,
}

#[derive(Debug, Clone, Default)]
pub struct SubmitReceipt {
    pub accepted: usize,
    pub merged: bool,
    pub sampled: bool,
    pub outcomes: Option<Vec<IngestOutcome>>,
}

type Ack = oneshot::Sender<AppResult<Vec<IngestOutcome>>>;

pub(crate) struct Job {
    events: Vec<(AgentEvent, Transport)>,
    ack: Option<Ack>,
    enqueued: Instant,
    _permits: Option<OwnedSemaphorePermit>,
    shutdown: Option<oneshot::Sender<()>>,
    wake: bool,
}

impl Job {
    fn wake() -> Self {
        Self {
            events: Vec::new(),
            ack: None,
            enqueued: Instant::now(),
            _permits: None,
            shutdown: None,
            wake: true,
        }
    }
    fn shutdown(done: oneshot::Sender<()>) -> Self {
        Self {
            events: Vec::new(),
            ack: None,
            enqueued: Instant::now(),
            _permits: None,
            shutdown: Some(done),
            wake: false,
        }
    }
}

#[derive(Default)]
struct Counters {
    submissions: AtomicU64,
    events_received: AtomicU64,
    events_processed: AtomicU64,
    events_merged: AtomicU64,
    events_sampled: AtomicU64,
    overload_rejects: AtomicU64,
    commit_failures: AtomicU64,
    fallback_jobs: AtomicU64,
    batches: AtomicU64,
    last_batch_size: AtomicUsize,
    max_batch_size: AtomicUsize,
    queue_jobs: AtomicUsize,
    events_spooled: AtomicU64,
    spool_failures: AtomicU64,
    events_unsaved: AtomicU64,
}

struct LatencySampler {
    cap: usize,
    values: Vec<u64>,
    next: usize,
}

impl LatencySampler {
    fn new(cap: usize) -> Self {
        Self {
            cap,
            values: Vec::with_capacity(cap),
            next: 0,
        }
    }
    fn push(&mut self, micros: u64) {
        if self.cap == 0 {
            return;
        }
        if self.values.len() < self.cap {
            self.values.push(micros);
        } else {
            self.values[self.next] = micros;
            self.next = (self.next + 1) % self.cap;
        }
    }
    fn percentiles(&self) -> Percentiles {
        if self.values.is_empty() {
            return Percentiles::default();
        }
        let mut v = self.values.clone();
        v.sort_unstable();
        let at = |q: f64| -> f64 {
            let idx = ((v.len() as f64 - 1.0) * q).round() as usize;
            (v[idx] as f64) / 1000.0
        };
        Percentiles {
            p50_ms: round2(at(0.50)),
            p95_ms: round2(at(0.95)),
            p99_ms: round2(at(0.99)),
            max_ms: round2((*v.last().unwrap() as f64) / 1000.0),
            samples: v.len(),
        }
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Percentiles {
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub max_ms: f64,
    pub samples: usize,
}

struct Metrics {
    ingest: LatencySampler,
    db_write: LatencySampler,
    last_flush_at: Option<String>,
}

struct Shared {
    sink: Arc<dyn IngestSink>,
    config: PipelineConfig,
    sem: Arc<Semaphore>,
    closed: AtomicBool,
    phase: AtomicU8,
    active_submits: AtomicUsize,
    in_flight_events: AtomicUsize,
    wake_pending: AtomicBool,
    consumer_alive: AtomicBool,
    merge: Mutex<HashMap<String, (AgentEvent, Transport)>>,
    counters: Counters,
    metrics: Mutex<Metrics>,
    started_at: Instant,
    shutdown_notify: tokio::sync::Notify,
    shutdown_report: Mutex<Option<ShutdownReport>>,
    shutdown_started: Mutex<Option<Instant>>,
    /// 退出排空硬时限：消费者超过它即把剩余事件原子暂存到磁盘并停止。
    drain_deadline: Mutex<Option<Instant>>,
    spool: Option<super::spool::Spool>,
    spool_error: Mutex<Option<String>>,
    /// 消费者是否因排空超时而触发了磁盘暂存。
    spool_triggered: AtomicBool,
    /// 关闭流程开始时各计数基线，用于本次退出的增量报告。
    shutdown_baseline: Mutex<Option<(u64, u64, u64)>>,
}

/// 在途提交守卫：关闭时等待所有已进入的生产者退出，避免「刚检查完关闭标志又被丢事件」。
pub(crate) struct SubmitGuard<'a> {
    shared: &'a Shared,
}

impl Drop for SubmitGuard<'_> {
    fn drop(&mut self) {
        if self.shared.active_submits.fetch_sub(1, Ordering::AcqRel) == 1 {
            self.shared.shutdown_notify.notify_waiters();
        }
    }
}

/// 在写批次计数：批次结束（含消费者被取消）都会归还，供退出报告统计未完成事件。
struct InFlightGuard<'a> {
    shared: &'a Shared,
    events: usize,
}

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        self.shared
            .in_flight_events
            .fetch_sub(self.events, Ordering::AcqRel);
    }
}

impl Shared {
    fn has_merged(&self) -> bool {
        self.merge.lock().map(|m| !m.is_empty()).unwrap_or(false)
    }
    fn merge_len(&self) -> usize {
        self.merge.lock().map(|m| m.len()).unwrap_or(0)
    }
    fn take_merged(&self, max: usize) -> Vec<(AgentEvent, Transport)> {
        if max == 0 {
            return Vec::new();
        }
        let mut map = match self.merge.lock() {
            Ok(m) => m,
            Err(e) => e.into_inner(),
        };
        // HashMap 迭代顺序不确定：按受理序号排序，保证批次内因果顺序稳定。
        let mut keys: Vec<(String, u64)> = map
            .iter()
            .map(|(k, (e, _))| (k.clone(), e.ingest_seq.unwrap_or(0)))
            .collect();
        keys.sort_by_key(|(_, seq)| *seq);
        let mut out = Vec::with_capacity(keys.len().min(max));
        for (k, _) in keys.into_iter().take(max) {
            if let Some(v) = map.remove(&k) {
                out.push(v);
            }
        }
        out
    }
}

pub struct IngestPipeline {
    tx: mpsc::Sender<Job>,
    rx: Mutex<Option<mpsc::Receiver<Job>>>,
    shared: Arc<Shared>,
    handle: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    /// 唯一消费者是否仍在运行（生命周期探针，不参与控制）。
    running: Arc<std::sync::atomic::AtomicBool>,
    shutdown_lock: tokio::sync::Mutex<()>,
}

/// 事件是否属于不可合并的关键状态。
fn is_critical(state: AgentState) -> bool {
    state != AgentState::Running
}

fn coalesce_key(ev: &AgentEvent, transport: Transport) -> String {
    format!(
        "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
        ev.source_id,
        ev.instance_id.as_deref().unwrap_or(""),
        ev.session_id,
        ev.run_id.as_deref().unwrap_or(""),
        transport.as_str()
    )
}

mod lifecycle;
mod process;
mod run;
mod stats;
mod submit;

#[derive(Debug, Clone, Serialize)]
pub struct PipelineStats {
    pub running: bool,
    /// running | quiescing | draining | stopped
    pub lifecycle: String,
    pub submissions: u64,
    pub events_received: u64,
    pub events_processed: u64,
    pub events_merged: u64,
    pub events_sampled: u64,
    pub overload_rejects: u64,
    pub commit_failures: u64,
    pub fallback_jobs: u64,
    /// 已原子暂存到磁盘、等待重放的事件数
    pub events_spooled: u64,
    pub spool_failures: u64,
    /// 既未落库也未暂存的事件数（调用方必须重试）
    pub events_unsaved: u64,
    pub spool_pending_files: usize,
    pub batches: u64,
    pub queue_capacity: usize,
    pub queue_depth_events: usize,
    pub queue_depth_jobs: usize,
    pub merge_buffer: usize,
    pub last_batch_size: usize,
    pub max_batch_size: usize,
    pub coalesce_ms: u64,
    pub ingest_latency: Percentiles,
    pub db_write_latency: Percentiles,
    pub last_flush_at: Option<String>,
    pub uptime_secs: u64,
}

#[cfg(test)]
mod tests;
