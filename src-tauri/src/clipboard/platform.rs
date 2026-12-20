//! Windows 剪贴板读写与监听（唯一触碰 Win32 剪贴板的模块）。
//!
//! 监听使用 `AddClipboardFormatListener` + 消息专用窗口；读取只识别
//! 文本 / HTML / PNG / DIB / 文件列表，无法安全解析的格式不记录。
//! 本进程的所有写入（单项复制、整组复制、逐项粘贴、粘贴后恢复）都在
//! 进程级访问锁内完成并登记最终序列号，监听侧据此跳过自身写入事件。

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::engine;
use super::image;
use super::store;
use super::{
    CapturedContent, CapturedImage, MAX_FILE_COUNT, MAX_HTML_BYTES, MAX_IMAGE_BYTES, MAX_TEXT_BYTES,
};
use crate::db::{ClipboardConfigError, Db, Settings};
use crate::error::{AppError, AppResult};

/// 监听数据汇：去重/设置检查/落库/广播都在这里，监听线程只负责读取。
pub struct CaptureSink {
    pub db: Arc<Db>,
    pub root: PathBuf,
    pub app: AppHandle,
    pub self_write: Arc<AtomicU32>,
    /// 历史清空代数：事件在产生时记录代数，旧代数的内容不得在清空后回写。
    pub capture_epoch: Arc<AtomicU64>,
    /// 清空历史时刻的剪贴板序列号（0 = 从未清空）：事件序列号不晚于它，
    /// 说明内容来自清空之前；即使事件在清空后才派发、盖的是新代数，
    /// 也必须在采集侧丢弃，否则旧内容会复活。
    pub clear_seq: Arc<AtomicU32>,
    /// 清空与入库的临界区：清空期间不允许入库线程写资产。
    pub capture_gate: Arc<Mutex<()>>,
}

/// 内容队列条目：带上采集代数与**读取时刻**的序列号，工作线程在清空后据此丢弃旧内容。
///
/// 序列号是内容先后的权威证据（读取发生在清空之前则必然不晚于清空水位）；
/// 代数只用于序列号不可用时的兜底，单独使用会误杀「清空指令推进水位的极小
/// 窗口内盖章派发的清空后新复制」。
pub(crate) struct QueuedCapture {
    pub epoch: u64,
    pub sequence: u32,
    pub content: CapturedContent,
}

#[derive(Debug)]
pub enum ClipboardRead {
    /// 采集到的内容，以及**读取那一刻**观察到的剪贴板序列号。
    ///
    /// 序列号随内容一起返回，采集线程才能把水位推进到「真正读到的状态」：
    /// 同一份剪贴板状态只记一次，随后的同内容事件不会把 copy_count 顶上去。
    Content {
        sequence: u32,
        content: Box<CapturedContent>,
    },
    Skip(&'static str),
    /// 剪贴板当前没有可采集的内容（为空，或只有无法识别的格式）。
    Empty(&'static str),
}

// ── 有界队列与诊断计数（监听链路不允无限积压）──────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PushOutcome {
    Pushed,
    /// 容量或字节上限已满，丢弃最旧的一条后写入
    DroppedOldest,
    /// 单条超过字节上限，拒绝入队
    RejectedTooLarge,
    Closed,
}

pub(crate) struct BoundedQueue<T> {
    state: Mutex<QueueState<T>>,
    cv: Condvar,
    capacity: usize,
    max_bytes: usize,
    closed: AtomicBool,
}

struct QueueState<T> {
    items: VecDeque<(T, usize)>,
    bytes: usize,
}

impl<T> BoundedQueue<T> {
    pub(crate) fn new(capacity: usize, max_bytes: usize) -> Self {
        Self {
            state: Mutex::new(QueueState {
                items: VecDeque::new(),
                bytes: 0,
            }),
            cv: Condvar::new(),
            capacity: capacity.max(1),
            max_bytes: max_bytes.max(1),
            closed: AtomicBool::new(false),
        }
    }

    /// 非阻塞入队：满时丢弃最旧的若干条，保证最新事件一定能进入队列。
    /// 生产路径统一用 [`Self::push_counting`] 以便统计淘汰条数；这里保留给测试。
    #[cfg(test)]
    pub(crate) fn push(&self, item: T, weight: usize) -> PushOutcome {
        self.push_counting(item, weight).0
    }

    /// 与 [`Self::push`] 相同，但返回本次为腾空间淘汰的条数。
    ///
    /// 字节预算紧张时一次 push 可能连丢多条，诊断计数必须按实际条数累加，
    /// 否则 `dropped_contents`/`dropped_events` 会低报丢失量。
    pub(crate) fn push_counting(&self, item: T, weight: usize) -> (PushOutcome, usize) {
        if self.closed.load(Ordering::SeqCst) {
            return (PushOutcome::Closed, 0);
        }
        if weight > self.max_bytes {
            return (PushOutcome::RejectedTooLarge, 0);
        }
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut dropped = 0usize;
        while st.items.len() >= self.capacity
            || (st.bytes.saturating_add(weight) > self.max_bytes && !st.items.is_empty())
        {
            let Some((_, w)) = st.items.pop_front() else {
                break;
            };
            st.bytes = st.bytes.saturating_sub(w);
            dropped += 1;
        }
        st.items.push_back((item, weight));
        st.bytes = st.bytes.saturating_add(weight);
        self.cv.notify_one();
        let outcome = if dropped > 0 {
            PushOutcome::DroppedOldest
        } else {
            PushOutcome::Pushed
        };
        (outcome, dropped)
    }

    pub(crate) fn pop(&self) -> Option<T> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if self.closed.load(Ordering::SeqCst) {
                return None;
            }
            if let Some((item, weight)) = st.items.pop_front() {
                st.bytes = st.bytes.saturating_sub(weight);
                return Some(item);
            }
            st = self.cv.wait(st).unwrap_or_else(|e| e.into_inner());
        }
    }

    pub(crate) fn try_pop(&self) -> Option<T> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let (item, weight) = st.items.pop_front()?;
        st.bytes = st.bytes.saturating_sub(weight);
        Some(item)
    }

    pub(crate) fn len(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .items
            .len()
    }

    pub(crate) fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.cv.notify_all();
    }
}

pub(crate) const EVENT_QUEUE_CAPACITY: usize = 64;
pub(crate) const CONTENT_QUEUE_CAPACITY: usize = 8;
/// 采集队列（未入库内容）的字节上限：8 条大图也不至于无限占用内存。
pub(crate) const CONTENT_QUEUE_MAX_BYTES: usize = 128 * 1024 * 1024;
/// 剪贴板被其他程序占用时事件重排的上限（每次重排 open_clipboard 内部还会
/// 重试约 120ms）：总等待有界，超限才放弃并计入 read_failed。
pub(crate) const MAX_READ_BUSY_RETRIES: u32 = 3;
/// 读空后的复核次数与等待：Win32 写入方常按 EmptyClipboard→SetClipboardData 两步
/// 提交，两步之间存在一个可被监听线程读到的空窗口（实测外部复制偶发
/// `observed=1 / captured=0 / empty_events=1`，而数百毫秒后剪贴板里确有 PNG）。
/// 空读只做一次有界复核，复核仍空才计入 `empty_events`，避免把已落地的复制永久丢弃，
/// 也不改变「空剪贴板」的判定语义。
pub(crate) const MAX_EMPTY_RECHECK: u32 = 1;
pub(crate) const EMPTY_RECHECK_DELAY_MS: u64 = 120;

struct MonitorCounters {
    observed_events: AtomicU64,
    /// WM_CLIPBOARDUPDATE 到达但监听实例尚未就绪（启动/看门狗重启间隙），
    /// 事件无法路由：这段盲区里的复制无法补偿，只能计数供诊断对账。
    unobserved_events: AtomicU64,
    /// 积压事件被合并进最新事件的条数：含被更新事件覆盖的、以及乱序丢弃的旧事件。
    merged_events: AtomicU64,
    captured: AtomicU64,
    recorded: AtomicU64,
    duplicates: AtomicU64,
    skipped: AtomicU64,
    /// 打开剪贴板重试后仍失败（被其他程序独占）的事件数。
    /// 与 `skipped`（配置拒绝/超限/自写等策略性跳过）分开，便于定位「读过但读不到」。
    read_failed: AtomicU64,
    /// 监听线程被看门狗检测到已退出并重新拉起的次数。
    monitor_restarts: AtomicU64,
    /// 序列号不晚于已采集水位：同一份剪贴板状态已经记过，不再重复入库。
    superseded_events: AtomicU64,
    /// 本进程自己的写入（复制/粘贴/恢复）产生的事件。
    self_write_events: AtomicU64,
    /// 事件到达但剪贴板里没有可采集的内容（为空或格式无法识别）。
    empty_events: AtomicU64,
    /// 清空前产生、清空后才处理的事件：不得回写历史（参与事件对账）。
    cleared_stale_events: AtomicU64,
    /// 清空前已入队、清空后才轮到处理的内容：不得回写历史。
    cleared_stale_contents: AtomicU64,
    dropped_events: AtomicU64,
    dropped_contents: AtomicU64,
    failed: AtomicU64,
    peak_event_queue: AtomicU64,
    peak_content_queue: AtomicU64,
    max_capture_latency_ms: AtomicU64,
    max_process_latency_ms: AtomicU64,
}

impl MonitorCounters {
    const fn new() -> Self {
        Self {
            observed_events: AtomicU64::new(0),
            unobserved_events: AtomicU64::new(0),
            merged_events: AtomicU64::new(0),
            captured: AtomicU64::new(0),
            recorded: AtomicU64::new(0),
            duplicates: AtomicU64::new(0),
            skipped: AtomicU64::new(0),
            read_failed: AtomicU64::new(0),
            monitor_restarts: AtomicU64::new(0),
            superseded_events: AtomicU64::new(0),
            self_write_events: AtomicU64::new(0),
            empty_events: AtomicU64::new(0),
            cleared_stale_events: AtomicU64::new(0),
            cleared_stale_contents: AtomicU64::new(0),
            dropped_events: AtomicU64::new(0),
            dropped_contents: AtomicU64::new(0),
            failed: AtomicU64::new(0),
            peak_event_queue: AtomicU64::new(0),
            peak_content_queue: AtomicU64::new(0),
            max_capture_latency_ms: AtomicU64::new(0),
            max_process_latency_ms: AtomicU64::new(0),
        }
    }

    fn bump_peak(counter: &AtomicU64, value: usize) {
        counter.fetch_max(value as u64, Ordering::Relaxed);
    }
}

static MONITOR_COUNTERS: MonitorCounters = MonitorCounters::new();

#[derive(Debug, Clone, Serialize)]
pub struct MonitorStats {
    pub observed_events: u64,
    pub unobserved_events: u64,
    pub merged_events: u64,
    pub captured: u64,
    pub recorded: u64,
    pub duplicates: u64,
    pub skipped: u64,
    pub read_failed: u64,
    pub monitor_restarts: u64,
    pub superseded_events: u64,
    pub self_write_events: u64,
    pub empty_events: u64,
    pub cleared_stale_events: u64,
    pub cleared_stale_contents: u64,
    pub dropped_events: u64,
    pub dropped_contents: u64,
    pub failed: u64,
    pub peak_event_queue: u64,
    pub peak_content_queue: u64,
    pub max_capture_latency_ms: u64,
    pub max_process_latency_ms: u64,
    pub event_queue_capacity: u64,
    pub content_queue_capacity: u64,
    pub content_queue_max_bytes: u64,
}

/// 监听链路诊断快照：只含计数，不含任何剪贴板内容。
pub fn monitor_stats() -> MonitorStats {
    let c = &MONITOR_COUNTERS;
    MonitorStats {
        observed_events: c.observed_events.load(Ordering::Relaxed),
        unobserved_events: c.unobserved_events.load(Ordering::Relaxed),
        merged_events: c.merged_events.load(Ordering::Relaxed),
        captured: c.captured.load(Ordering::Relaxed),
        recorded: c.recorded.load(Ordering::Relaxed),
        duplicates: c.duplicates.load(Ordering::Relaxed),
        skipped: c.skipped.load(Ordering::Relaxed),
        read_failed: c.read_failed.load(Ordering::Relaxed),
        monitor_restarts: c.monitor_restarts.load(Ordering::Relaxed),
        superseded_events: c.superseded_events.load(Ordering::Relaxed),
        self_write_events: c.self_write_events.load(Ordering::Relaxed),
        empty_events: c.empty_events.load(Ordering::Relaxed),
        cleared_stale_events: c.cleared_stale_events.load(Ordering::Relaxed),
        cleared_stale_contents: c.cleared_stale_contents.load(Ordering::Relaxed),
        dropped_events: c.dropped_events.load(Ordering::Relaxed),
        dropped_contents: c.dropped_contents.load(Ordering::Relaxed),
        failed: c.failed.load(Ordering::Relaxed),
        peak_event_queue: c.peak_event_queue.load(Ordering::Relaxed),
        peak_content_queue: c.peak_content_queue.load(Ordering::Relaxed),
        max_capture_latency_ms: c.max_capture_latency_ms.load(Ordering::Relaxed),
        max_process_latency_ms: c.max_process_latency_ms.load(Ordering::Relaxed),
        event_queue_capacity: EVENT_QUEUE_CAPACITY as u64,
        content_queue_capacity: CONTENT_QUEUE_CAPACITY as u64,
        content_queue_max_bytes: CONTENT_QUEUE_MAX_BYTES as u64,
    }
}

/// 记录一次看门狗重启，供诊断核对（只在真正重新拉起监听时调用）。
pub fn note_monitor_restart() {
    MONITOR_COUNTERS
        .monitor_restarts
        .fetch_add(1, Ordering::Relaxed);
}

fn estimate_content_bytes(c: &CapturedContent) -> usize {
    c.text.len()
        + c.html.len()
        + c.preview.len()
        + c.source_app.len()
        + c.source_title.len()
        + c.file_paths.iter().map(|p| p.len()).sum::<usize>()
        + c.image
            .as_ref()
            .map(|i| i.png.len() + i.rgba.len())
            .unwrap_or(0)
}

/// 入队记账：整条内容超过队列字节预算时，先释放解码像素再记账。
///
/// 队列里同时驻留 `png` 与 `rgba`，而 `rgba` 是像素数 ×4——只按 `png` 记账会让
/// 名义 128MB 的预算在连续几张 4K 截图后实际驻留数百 MB。超大条目（拼接屏、
/// 超高分辨率图）仍要入库，所以让它带着 `png` 入队，由工作线程重新解码一次；
/// 这样峰值受预算约束，代价只落在本来就罕见的一次额外解码上。
fn queue_weight_for(content: &mut CapturedContent) -> usize {
    let weight = estimate_content_bytes(content);
    if weight <= CONTENT_QUEUE_MAX_BYTES {
        return weight;
    }
    if let Some(image) = content.image.as_mut() {
        image.rgba = Vec::new();
    }
    estimate_content_bytes(content)
}

/// 入库结果：供监听线程更新诊断计数。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessOutcome {
    Recorded { created: bool },
    Skipped,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CaptureDecision {
    Accept,
    Skip(&'static str),
}

/// 采集过滤策略（纯函数，便于验证暂停、排除名单、来源未知与敏感策略）。
fn filter_capture(content: &mut CapturedContent, settings: &Settings) -> CaptureDecision {
    if !settings.clipboard_enabled || settings.clipboard_paused {
        return CaptureDecision::Skip("监听已暂停");
    }
    // 来源应用只是采集时的前台推断，不能当作绝对证据。
    let source_unknown =
        content.source_app.trim().is_empty() || content.source_app.eq_ignore_ascii_case("unknown");
    // 不再按「前台推断 == 本进程」跳过：采集读取是异步的，截图工具（如
    // Snipaste）复制后立即关闭覆盖层，前台切回 Task Dock，外部图片会被
    // 误判成自身复制而丢弃。本进程写入的识别只依赖自写序列号水位
    // （classify_event / read_clipboard_for_event），所有 Rust 写入路径
    // 都会在访问锁内登记水位；WebView 内用户主动的复制不属于回流，
    // 与系统剪贴板历史同样入库。
    if excluded(&settings.clipboard_exclude_apps, &content.source_app) {
        return CaptureDecision::Skip("来源应用在排除名单");
    }
    match content.kind.as_str() {
        super::KIND_IMAGE if !settings.clipboard_capture_images => {
            return CaptureDecision::Skip("未开启图片采集")
        }
        super::KIND_FILES if !settings.clipboard_capture_files => {
            return CaptureDecision::Skip("未开启文件采集")
        }
        super::KIND_HTML if !settings.clipboard_capture_html => {
            if content.text.trim().is_empty() {
                return CaptureDecision::Skip("未开启富文本采集且无纯文本");
            }
            content.kind = super::KIND_TEXT.into();
            content.html.clear();
        }
        _ => {}
    }
    if settings.clipboard_sensitive_filter {
        let hay = format!("{}\n{}", content.text, content.html);
        if engine::sensitive_reason(&hay).is_some() {
            return CaptureDecision::Skip("命中高置信敏感特征");
        }
        // 来源未知时采用更保守的高风险字段策略：无法确认是否来自密码管理器，
        // 宁可少记录，也不把疑似凭据落库。该项策略不做绝对保证。
        if source_unknown && engine::conservative_sensitive_reason(&hay).is_some() {
            return CaptureDecision::Skip("来源未知且命中保守敏感模式");
        }
    }
    CaptureDecision::Accept
}

fn process_catching_panic(f: impl FnOnce() -> ProcessOutcome) -> ProcessOutcome {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(outcome) => outcome,
        Err(_) => ProcessOutcome::Failed,
    }
}

/// 配置异常日志限频：最多每 60 秒记录一次，避免损坏配置导致无限日志。
fn log_config_error(error: &ClipboardConfigError) {
    static LAST_LOG_SECS: AtomicU64 = AtomicU64::new(0);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let last = LAST_LOG_SECS.load(Ordering::Relaxed);
    if now.saturating_sub(last) < 60
        || LAST_LOG_SECS
            .compare_exchange(last, now, Ordering::SeqCst, Ordering::Relaxed)
            .is_err()
    {
        return;
    }
    tracing::warn!("剪贴板配置不可靠，自动记录已暂停：{}", error.message());
}

/// 一次 capture 的指标收尾：无论成败记一次耗时，失败额外记一次失败。
/// 与 diagnostics §26.3 的计次契约一致（失败率分母包含失败调用）。
fn record_capture_metrics<T>(result: &AppResult<T>, started: Instant) {
    crate::diagnostics::metrics::record_duration_async("clipboard", "capture", started);
    if let Err(e) = result {
        crate::diagnostics::metrics::record_failure("clipboard", "capture", e);
    }
}

impl CaptureSink {
    /// 设置过滤 + 入库；只允许在工作线程调用，日志绝不包含正文。
    pub fn process(&self, mut content: CapturedContent) -> ProcessOutcome {
        let config = Settings::load_clipboard(&self.db);
        if !config.capture_allowed() {
            if let Some(error) = config.error.as_ref() {
                log_config_error(error);
            }
            return ProcessOutcome::Skipped;
        }
        // 授权范围二次校验（纵深防御）：设置开关已与 consent 范围同步，但即便
        // 有人绕过设置页把 `clipboard_capture_images` 写回 true，未获图片授权时
        // 也不得把图片入库。日志只记录类型，不记录内容。
        if !config.kind_allowed(&content.kind) {
            tracing::debug!("剪贴板跳过：{} 不在已授权采集范围内", content.kind);
            return ProcessOutcome::Skipped;
        }
        if let CaptureDecision::Skip(reason) = filter_capture(&mut content, &config.settings) {
            tracing::debug!("剪贴板跳过：{}", reason);
            return ProcessOutcome::Skipped;
        }
        let started = Instant::now();
        let result = store::record_capture(&self.db, &self.root, &content, &config.settings);
        // 一次调用无论成败记一次耗时；失败额外记一次失败（§26.3）。
        record_capture_metrics(&result, started);
        match result {
            Ok(out) => {
                tracing::debug!(
                    "剪贴板记录：kind={} size={} created={} grouped={}",
                    out.item.kind,
                    out.item.byte_size,
                    out.created,
                    out.group_id.is_some()
                );
                let _ = self.app.emit(
                    "clipboard-changed",
                    serde_json::json!({
                        "kind": out.item.kind,
                        "created": out.created,
                        "grouped": out.group_id.is_some(),
                    }),
                );
                ProcessOutcome::Recorded {
                    created: out.created,
                }
            }
            Err(e) => {
                tracing::warn!("剪贴板入库失败（内容未记录）: {}", e);
                ProcessOutcome::Failed
            }
        }
    }
}

fn excluded(list: &str, app: &str) -> bool {
    fn exe_key(value: &str) -> String {
        value
            .trim()
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase()
    }
    let app = exe_key(app);
    if app.is_empty() {
        return false;
    }
    list.split([',', ';', '\n', '\r'])
        .map(exe_key)
        .filter(|s| !s.is_empty())
        .any(|s| s == app)
}

// ── 写入载荷 ────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum ClipboardPayload {
    Text {
        text: String,
        /// HTML 片段（非完整文档；写入时自动加 CF_HTML 头）
        html: Option<String>,
    },
    Image {
        png: Vec<u8>,
        rgba: Option<Vec<u8>>,
        width: u32,
        height: u32,
    },
    Files {
        paths: Vec<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct TargetWindow {
    pub hwnd: isize,
    pub pid: u32,
    pub title: String,
    pub exe_path: String,
}

/// 粘贴前快照的读取结果类别。
///
/// 「剪贴板为空」「当前读不到」「格式不支持/读取不完整」是三种不同事实，
/// 不能都当成「用户/其他程序接管」：前两者没有可保护的内容，后者只能证明
/// 无法验证，而不是内容已经变了。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapshotState {
    /// 已读到可完整比较的载荷。
    Captured,
    /// 剪贴板上没有任何本应用能识别的内容格式。
    Empty,
    /// 存在内容格式，但无法完整读取或无法重建（例如损坏的图片、超大文本、
    /// 只含未知格式）。
    Unsupported,
    /// 当前打不开剪贴板，连快照都取不到。
    Unreadable,
}

#[derive(Debug)]
pub struct Snapshot {
    pub sequence: u32,
    pub payload: Option<ClipboardPayload>,
    pub state: SnapshotState,
}

/// 写入型真机测试的启动探测（只读，不属于生产粘贴链路）。
///
/// `snapshot` 为 `None` 表示剪贴板当前打不开，既取不到快照也无法证明可恢复；
/// `unsupported_formats` 非空表示剪贴板上存在 `ClipboardPayload` 无法无损重建的
/// 格式（RTF、Office 私有格式、第三方自定义格式、元文件等）；
/// `reconstruction` 判断这份格式集合能否由**读取到的单个载荷**重建（复合格式、
/// HTML-only、路径失效、枚举失败都在这里拒绝）。
/// 以上任一情况都必须拒绝启动写入型测试——测试工具只能重建
/// CF_UNICODETEXT / HTML Format / PNG / CF_DIB / CF_HDROP 及其系统合成格式。
#[derive(Debug)]
pub struct SnapshotProbe {
    pub snapshot: Option<Snapshot>,
    pub unsupported_formats: Vec<String>,
    /// 整份快照能否由读取到的载荷安全重建。
    ///
    /// 「每个格式都在白名单里」不等于「能重建整份内容」：剪贴板可能同时含多个
    /// 独立内容表示（如文本 + PNG），而 `ClipboardPayload` 只能按 `classify()`
    /// 优先级保留一种，其余会在恢复时永久丢失；HTML-only 能读出载荷，却过不了
    /// 写入层「纯文本非空」的必需格式约束。`Err` 中的原因可直接展示给使用者。
    pub reconstruction: Result<(), String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestoreOutcome {
    /// 没有可恢复内容（原剪贴板为空或格式不支持）
    NoSnapshot,
    Restored,
    /// 期间其他程序写入了剪贴板，拒绝覆盖
    KeepUserCopy,
}

/// 写入守卫：决定本次是否允许执行 `EmptyClipboard`。
///
/// 内容守卫优先于序列号守卫：Windows 会在 `CloseClipboard` 之后继续为
/// 合成/延迟渲染格式递增序列号，序列号不能单独证明剪贴板归属。
#[derive(Debug, Clone, Copy)]
pub enum WriteGuard<'a> {
    /// 只允许在剪贴板内容仍等于该载荷时写入（自己的上一次写入或初始快照）。
    Content(&'a ClipboardPayload),
    /// 初始剪贴板没有可比较内容：仅当序列号未变化时写入。
    Sequence(u32),
    /// 用户主动复制：无条件覆盖。
    Unconditional,
}

/// 带守卫校验的写入结果。
#[derive(Debug, Clone, PartialEq)]
pub enum WriteOutcome {
    /// 写入成功，返回 CloseClipboard 之后读取的最终序列号
    /// （锁内读到的值可能因合成格式的延迟渲染而偏小）。
    Written {
        /// CloseClipboard 之后读取的最终序列号。
        seq: u32,
        /// 剪贴板上实际存在的形态：辅助格式写入失败时已剔除对应字段。
        /// 后续内容比对、自写登记必须以它为准——拿「原本想写的形态」去比，
        /// 会把自己少写的一个格式误判成用户接管，逐项粘贴会无故中止。
        effective: ClipboardPayload,
        /// 未能写入的辅助格式名（用户可见提示用）。
        degraded: Vec<String>,
    },
    /// 守卫拒绝：剪贴板内容已可靠判定为不同，或序列号已变化；
    /// 本次没有执行 EmptyClipboard。
    SequenceChanged,
    /// 守卫无法可靠验证当前剪贴板内容（图片格式读不到/解码失败等），
    /// 本次没有执行 EmptyClipboard，也不能据此断言内容已被改写。
    Unverifiable,
}

/// 「按内容指纹清除」的结果（保险箱锁定清理专用）。
///
/// 与 `WriteOutcome` 分开：这里只有「文本指纹仍是我们写的那份」才允许清空，
/// 且必须区分「可重试的忙」与「已判定为用户新内容」，否则锁定流程会误清或误报。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrubOutcome {
    /// 指纹一致，已清空并写回空文本。
    Cleared,
    /// 剪贴板已空或没有文本格式：无需清除，等同完成。
    NothingToClear,
    /// 文本已不是我们写入的那份（用户或其他程序接管）：**不清除**。
    ContentChanged,
    /// 访问锁或系统剪贴板被占用：可重试。
    Busy,
    /// 读取/写入失败：不可重试，按失败记录。
    Unavailable,
}

/// 单次格式写入的结果。
///
/// `effective` 是剪贴板上实际存在的形态（辅助格式失败时已剔除对应字段），
/// `degraded` 记录没能写入的辅助格式，供界面如实提示「部分格式写入失败」。
#[derive(Debug, Clone, PartialEq)]
pub struct FormatWrite {
    pub effective: ClipboardPayload,
    pub degraded: Vec<String>,
}

/// 只读内容比对结果。
///
/// 「读不到」与「内容不同」必须区分：剪贴板被其他程序短暂占用时，
/// 既不能据此宣布用户接管（会误停正常粘贴），也不能据此发送按键（无法确认内容）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClipboardMatch {
    /// 当前内容与本进程写入的载荷一致。
    Same,
    /// 剪贴板可读，但内容已经变化（用户或第三方程序写入）。
    Different,
    /// 无法打开/读取剪贴板，不能判断内容是否变化。
    Unavailable,
}

/// 守卫判定（与平台无关，便于单元测试）。
pub(crate) fn guard_allows(
    guard: &WriteGuard<'_>,
    actual_sequence: u32,
    content_matches: bool,
) -> bool {
    match guard {
        WriteGuard::Unconditional => true,
        WriteGuard::Content(_) => content_matches,
        WriteGuard::Sequence(expected) => *expected == actual_sequence,
    }
}

/// 32 位剪贴板序列号的回绕安全比较：`candidate` 是否严格晚于 `reference`。
#[inline]
pub(crate) fn sequence_after(candidate: u32, reference: u32) -> bool {
    (candidate.wrapping_sub(reference) as i32) > 0
}

/// 事件序列号是否已被本进程的写入覆盖（自写本身或其重复/延迟通知）。
///
/// 序列号是 32 位计数器，按回绕差比较：`self_write` 当时及其之前的重复通知
/// 视为自写；用户随后复制的新内容严格更晚，必须放行。
#[inline]
pub(crate) fn is_own_write_sequence(event_sequence: u32, self_write: u32) -> bool {
    !sequence_after(event_sequence, self_write)
}

/// 采集事件的处置结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EventDisposition {
    /// 继续读取剪贴板。
    Read,
    /// 序列号不晚于已采集水位：同一份剪贴板状态已经记过，不再重复入库。
    Superseded,
    /// 本进程自己的写入（复制/粘贴/恢复）产生的事件。
    SelfWrite,
}

/// 判定一个剪贴板事件是否还值得读取。
///
/// `last_captured` 是**已经读到的内容**对应的序列号，而不是事件序列号：
/// 事件序列号取自消息处理时刻，可能比真正读到的内容更晚或更早；
/// 用读取时的水位才能保证「同一份剪贴板状态只记一次」。
///
/// 自写判定放在覆盖判定之前：自写通知既可能被水位覆盖，也可能是
/// 更早的重复通知，先判自写才能把「本进程自己写的」与「用户重复复制」
/// 在计数器里分开归因。
fn classify_event(event_sequence: u32, last_captured: u32, self_write: u32) -> EventDisposition {
    if is_own_write_sequence(event_sequence, self_write) {
        return EventDisposition::SelfWrite;
    }
    if !sequence_after(event_sequence, last_captured) {
        return EventDisposition::Superseded;
    }
    EventDisposition::Read
}

/// 采集代数门：清空历史之前排队的事件与内容一律作废。
///
/// 两条队列都可能留着「清空前已排队、清空后才被取出」的采集项。内容本身没变，
/// 但用户已经明确清空历史，放行就会把旧内容重新写回库里。代数只增不减，
/// 因此不相等即代表它属于清空前。
pub(crate) fn epoch_is_stale(event_epoch: u64, current_epoch: u64) -> bool {
    event_epoch != current_epoch
}

/// 清空水位判定：事件序列号不晚于清空时刻的序列号，即来自清空前的旧内容。
///
/// 代数只在消息派发时盖章，清空前入队、清空后才处理的事件会拿到新代数；
/// 序列号才是内容先后的证据。`clear_sequence == 0` 表示从未清空过历史，
/// 此时任何事件都不因此丢弃（序列号 0 只在剪贴板从未被写过时出现）。
pub(crate) fn clear_supersedes(event_sequence: u32, clear_sequence: u32) -> bool {
    clear_sequence != 0 && !sequence_after(event_sequence, clear_sequence)
}

/// 采集代数门与清空水位的合并判定（纯函数，供事件层与内容层共用）。
///
/// 仅当「属于旧代数 **且** 序列号不晚于清空水位」时才丢弃。清空指令先记
/// 序列号水位、再推进代数，两步之间盖章派发的清空后新复制带着旧代数，
/// 但其序列号必然严格晚于清空水位——序列号是内容先后的权威证据，必须放行。
/// 若只看代数，用户「清空后立即复制」的那一次会偶发丢失（复现「复制了却
/// 没出现」）。
///
/// `clear_sequence == 0` 表示从未清空过历史：正常情况下与「旧代数」不会同时
/// 出现（水位与代数在同一点位设置），为保守起见维持旧语义，旧代数一律丢弃。
pub(crate) fn cleared_stale_gate(
    event_epoch: u64,
    current_epoch: u64,
    event_sequence: u32,
    clear_sequence: u32,
) -> bool {
    if !epoch_is_stale(event_epoch, current_epoch) {
        return false;
    }
    if clear_sequence == 0 {
        return true;
    }
    clear_supersedes(event_sequence, clear_sequence)
}

/// 登记自写水位：正常前进；序列号回绕时回退到新水位。
///
/// 只前进会把水位永久钉在回绕前的最大值，导致之后所有用户复制都被误判为
/// 自写而不再记录。明显属于过去的旧通知（回绕差为负且距离很近）不回退。
pub(crate) fn note_self_write_watermark(self_write: &AtomicU32, sequence: u32) {
    let mut current = self_write.load(Ordering::SeqCst);
    loop {
        // 序列号回绕后新值在数值上更小，但按回绕差仍是「更晚」，必须更新；
        // 明显过去的旧通知按回绕差为负，保持现有水位。
        let next = if sequence_after(sequence, current) {
            sequence
        } else {
            current
        };
        if next == current {
            return;
        }
        match self_write.compare_exchange(current, next, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => return,
            Err(value) => current = value,
        }
    }
}

/// 恢复写入结束后的统一收尾：成功也只返回结果，**不登记自写水位**。
///
/// 恢复写回的是粘贴开始时的用户剪贴板内容，不是本进程的新内容。若把
/// `final_seq` 记成自写水位，恢复通知本身（以及队列合并后仅剩的最新事件）
/// 会被判成 SelfWrite 跳过；用户那次复制一旦还没被采集，内容就永久丢失。
/// 放行后的同内容记录会走 store 的重复路径，只抬计数、不新建行。
fn finish_restore(written: AppResult<()>) -> AppResult<RestoreOutcome> {
    written.map(|_| RestoreOutcome::Restored)
}

/// 当前剪贴板内容是否仍等于本进程写入的载荷。
///
/// Windows 会在 `CloseClipboard` 之后继续为合成/延迟渲染格式递增序列号，
/// 因此「序列号变化」不等于「用户换了内容」。粘贴前必须用内容比较兜底，
/// 既不能误停正常粘贴，也不能把用户后来复制的内容当成自己的。
///
/// 返回 `None` 表示**无法验证**：只允许出现在图片内容上（没有可解码的 PNG，
/// 也没有可解码的 DIB/DIBV5）。无法验证既不能当成 Same（会覆盖用户内容），
/// 也不能当成 Different（会把「读不到」误报成用户接管）。
pub(crate) fn payload_matches_read(
    expected: &ClipboardPayload,
    text: Option<&str>,
    html: Option<&str>,
    png: Option<&[u8]>,
    dib: Option<&[u8]>,
    files: &[String],
) -> Option<bool> {
    match expected {
        ClipboardPayload::Text {
            text: expected_text,
            html: expected_html,
        } => {
            // 长度为 0 的 CF_HTML 片段不代表富文本。若按「有 HTML」判定，
            // 本进程写入的纯文本会被当成用户已换成富文本：逐项粘贴误停、
            // 自写抑制失效并重复入库。期望侧与实际侧都按不存在处理。
            let html = html.filter(|h| !h.is_empty());
            let expected_html = expected_html.as_ref().filter(|h| !h.is_empty());
            if !expected_text.is_empty() && text != Some(expected_text.as_str()) {
                return Some(false);
            }
            match expected_html {
                Some(expected_html) => Some(html == Some(expected_html.as_str())),
                // 纯文本写入不应带 HTML；若出现 HTML，说明剪贴板已是别处的内容
                None => Some(html.is_none()),
            }
        }
        ClipboardPayload::Image {
            png: expected_png,
            rgba,
            width,
            height,
        } => {
            if expected_png.is_empty() {
                return Some(false);
            }
            // PNG 原始字节完全一致 → 直接判 Same，不做解码。
            if png == Some(expected_png.as_slice()) {
                return Some(true);
            }
            // 完全没有任何图片格式、却存在文本/HTML/文件：这是可靠的不同内容，
            // 不能因为「图片读不到」而报告成无法验证、放过用户的接管。
            let has_other_content = text.is_some_and(|t| !t.is_empty())
                || html.is_some_and(|h| !h.is_empty())
                || !files.is_empty();
            if png.is_none() && dib.is_none() && has_other_content {
                return Some(false);
            }
            // Windows 会用同源 CF_DIB 合成/替换「PNG」容器：容器字节变了不代表图片内容变了。
            // 只比容器字节会把本进程自己写入的图片误判成「用户已接管」，
            // 逐项粘贴会中途停、自写抑制会失效并重复入库，必须回退到像素判定。
            //
            // 剪贴板只有 CF_DIB/CF_DIBV5（Snipping Tool、Snipaste、旧式应用、
            // 第三方剪贴板管理器）时根本没有 PNG 容器：此时只能用 DIB 像素比较，
            // 否则「没有 PNG」会被误判成「内容已变化」，第 1 项就写不进来。
            let expected_pixels =
                expected_image_pixels(expected_png, rgba.as_ref(), *width, *height);
            let actual_pixels = actual_image_pixels(png, dib);
            match (expected_pixels, actual_pixels) {
                (Some((expected_rgba, expected_size)), Some((actual_rgba, actual_size))) => {
                    Some(actual_size == expected_size && actual_rgba == expected_rgba)
                }
                // 任一侧无法可靠解码：只能如实返回「无法验证」。
                _ => None,
            }
        }
        ClipboardPayload::Files { paths } => Some(
            paths.len() == files.len()
                && paths
                    .iter()
                    .zip(files)
                    .all(|(a, b)| a.eq_ignore_ascii_case(b)),
        ),
    }
}

/// 期望侧图片像素：优先使用随载荷缓存的 RGBA（尺寸元数据缺失或长度不符时
/// 退回解码 PNG）。两侧都按同一条 Alpha 归一规则处理。
fn expected_image_pixels(
    png: &[u8],
    rgba: Option<&Vec<u8>>,
    width: u32,
    height: u32,
) -> Option<(Vec<u8>, (u32, u32))> {
    if let Some(cached) = rgba.filter(|r| !r.is_empty()) {
        if width > 0 && height > 0 && cached.len() == width as usize * height as usize * 4 {
            let mut pixels = cached.clone();
            image::canonicalize_unused_alpha(&mut pixels);
            return Some((pixels, (width, height)));
        }
    }
    let (mut pixels, w, h) = image::decode_png_rgba(png).ok()?;
    image::canonicalize_unused_alpha(&mut pixels);
    Some((pixels, (w, h)))
}

/// 实际侧图片像素：优先解码 PNG 容器，失败/缺失时退回 CF_DIB / CF_DIBV5。
///
/// DIB 分支覆盖「只有 DIB」的剪贴板；`dib_to_rgba` 已按 Windows 语义把
/// 「Alpha 未使用」归为不透明，这里再做一次归一保持与 PNG 分支一致。
fn actual_image_pixels(png: Option<&[u8]>, dib: Option<&[u8]>) -> Option<(Vec<u8>, (u32, u32))> {
    if let Some(bytes) = png {
        if let Ok((mut pixels, w, h)) = image::decode_png_rgba(bytes) {
            // 32bpp CF_DIB 合成出的 PNG 容器 Alpha 字节全 0（通道未被使用），
            // 入库时已按不透明处理成 255。不归一就等于拿「Alpha=0 的容器」
            // 比「Alpha=255 的入库版本」，本进程刚写入的图片永远匹配不上自己的
            // 快照，逐项粘贴会在第 1 项就停成「剪贴板已被其他程序更新」。
            // 真实透明图（Alpha 并非全 0）不归一，仍与不透明图区分开。
            image::canonicalize_unused_alpha(&mut pixels);
            return Some((pixels, (w, h)));
        }
    }
    let (mut pixels, w, h) = image::dib_to_rgba(dib?)?;
    image::canonicalize_unused_alpha(&mut pixels);
    Some((pixels, (w, h)))
}

/// 内容不一致的诊断信息：只含格式名与字节数，绝不含正文、路径或图片内容。
pub(crate) fn payload_mismatch_detail(
    expected: &ClipboardPayload,
    text: Option<&str>,
    html: Option<&str>,
    png: Option<&[u8]>,
    dib: Option<&[u8]>,
    files: &[String],
) -> String {
    match expected {
        ClipboardPayload::Text {
            text: expected_text,
            html: expected_html,
        } => format!(
            "期望 text={}B html={:?}B；实际 text={:?}B html={:?}B",
            expected_text.len(),
            expected_html.as_ref().map(|h| h.len()),
            text.map(|t| t.len()),
            html.map(|h| h.len())
        ),
        ClipboardPayload::Image {
            png: expected_png, ..
        } => format!(
            "期望 png={}B；实际 png={:?}B dib={:?}B",
            expected_png.len(),
            png.map(|p| p.len()),
            dib.map(|d| d.len())
        ),
        ClipboardPayload::Files { paths } => {
            format!("期望 files={}；实际 files={}", paths.len(), files.len())
        }
    }
}

pub fn current_sequence() -> u32 {
    imp::read::current_sequence()
}

pub fn read_clipboard(ignore_markers: bool) -> ClipboardRead {
    imp::read::read_clipboard(ignore_markers)
}

/// 系统剪贴板里当前文件载荷的粘贴语义快照（只读）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileClipboardRead {
    pub sequence: u32,
    pub files: Vec<String>,
    /// `Preferred DropEffect` 为 DROPEFFECT_MOVE 时为 true（剪切），缺失或其它值按复制。
    pub cut: bool,
}

/// `Preferred DropEffect` 原始字节是否为剪切（DROPEFFECT_MOVE = 2，且不带 COPY 位）。
pub(crate) fn parse_file_drop_effect(bytes: Option<&[u8]>) -> bool {
    let Some(bytes) = bytes else {
        return false;
    };
    if bytes.len() < 4 {
        return false;
    }
    let effect = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    const DROPEFFECT_COPY: u32 = 1;
    const DROPEFFECT_MOVE: u32 = 2;
    (effect & DROPEFFECT_MOVE) != 0 && (effect & DROPEFFECT_COPY) == 0
}

/// 读取当前文件剪贴板（CF_HDROP）与剪切/复制语义；仅文件载荷返回 Some。
pub fn read_file_clipboard() -> Option<FileClipboardRead> {
    imp::read::read_file_clipboard()
}

/// 只读比较当前剪贴板内容，不写入；用于在发送按键前确认剪贴板仍是本项内容。
///
/// 必须区分「内容不同」与「读不到」：前者是用户接管，后者只是短暂占用。
pub fn clipboard_match(payload: &ClipboardPayload) -> ClipboardMatch {
    imp::write::clipboard_match(payload)
}

/// 无条件写入（用户主动复制）。仍走进程级写锁，避免与逐项粘贴互相覆盖。
pub fn write_payload(payload: &ClipboardPayload) -> AppResult<u32> {
    match write_guarded(payload, WriteGuard::Unconditional)? {
        WriteOutcome::Written { seq, .. } => Ok(seq),
        WriteOutcome::SequenceChanged => {
            Err(AppError::Validation("剪贴板状态已变化，写入已取消".into()))
        }
        WriteOutcome::Unverifiable => Err(AppError::Validation(
            "无法验证剪贴板当前内容，写入已取消".into(),
        )),
    }
}

/// 用户主动复制（单项/整组）的统一入口：写入与自写登记在同一把访问锁内完成。
///
/// 旧的「写入成功后再登记序列号」存在窗口：监听线程可能在登记前读取事件，
/// 把本进程的复制当成外部复制重复入库。
pub fn write_payload_notifying(
    payload: &ClipboardPayload,
    self_write: &AtomicU32,
) -> AppResult<u32> {
    match write_payload_notifying_detailed(payload, self_write)? {
        WriteOutcome::Written { seq, .. } => Ok(seq),
        WriteOutcome::SequenceChanged => {
            Err(AppError::Validation("剪贴板状态已变化，写入已取消".into()))
        }
        WriteOutcome::Unverifiable => Err(AppError::Validation(
            "无法验证剪贴板当前内容，写入已取消".into(),
        )),
    }
}

/// 复制整组需要读取 `effective/degraded`：HTML 辅助格式失败时不能报告成完整成功。
/// 旧的 `write_payload_notifying` 保持只返回序列号的签名，避免影响现有调用方。
pub fn write_payload_notifying_detailed(
    payload: &ClipboardPayload,
    self_write: &AtomicU32,
) -> AppResult<WriteOutcome> {
    write_guarded_notifying(payload, WriteGuard::Unconditional, self_write)
}

/// 带守卫写入：守卫判定与写入都在持有进程写锁 + 剪贴板锁期间完成。
///
/// 这是剪贴板写入竞态的唯一安全边界：守卫拒绝时不会执行 EmptyClipboard，
/// 也就不会覆盖用户后来复制的内容；其他进程也无法在校验与写入之间插入。
pub fn write_guarded(payload: &ClipboardPayload, guard: WriteGuard<'_>) -> AppResult<WriteOutcome> {
    imp::write::write_guarded(payload, guard)
}

/// 粘贴队列写入：写入成功后在同一个剪贴板访问锁内登记自写序列号。
///
/// 必须与写入选原子化，否则采集线程可能恰好抢在登记之前打开剪贴板，
/// 让本进程在按键发送前后重复占用剪贴板；
/// 只允许在锁内读取 CloseClipboard 之后的序列号，锁外读取会偏小。
pub fn write_guarded_notifying(
    payload: &ClipboardPayload,
    guard: WriteGuard<'_>,
    self_write: &AtomicU32,
) -> AppResult<WriteOutcome> {
    imp::write::write_guarded_notifying(payload, guard, self_write)
}

/// 桌面层文件剪贴板写入：在既有 CF_HDROP 写入基础上，`cut` 为 true 时额外写
/// `Preferred DropEffect = DROPEFFECT_MOVE`。剪切标记属于必需格式：写失败即整体失败，
/// 由守卫写入逻辑恢复原剪贴板，绝不静默降级成复制。
pub fn write_files_guarded_notifying(
    payload: &ClipboardPayload,
    guard: WriteGuard<'_>,
    self_write: &AtomicU32,
    cut: bool,
) -> AppResult<WriteOutcome> {
    imp::write::write_files_guarded_notifying(payload, guard, self_write, cut)
}

/// 仅当剪贴板文本的 SHA-256 指纹等于 `digest` 时清空（非阻塞）。
///
/// 供保险箱锁定流程使用：锁定时会话里的清除令牌已被销毁，只剩内容指纹。
/// 三个约束缺一不可：
/// - **非阻塞**：绝不等待进程级访问锁（粘贴/采集可能长时间持有），忙就返回 `Busy` 由调用方退避重试；
/// - **同一次打开内判定并写入**：读指纹与 `EmptyClipboard` 之间不放开剪贴板，其他进程插不进来；
/// - **指纹不一致绝不清**：用户或别的程序在此期间复制的新内容必须原样保留。
pub fn try_scrub_text_if_digest(digest: &[u8; 32], self_write: &AtomicU32) -> ScrubOutcome {
    imp::write::try_scrub_text_if_digest(digest, self_write)
}

pub fn snapshot() -> Snapshot {
    imp::read::snapshot()
}

/// 快照 + 格式完整性探测：同一次剪贴板打开内完成格式枚举与读取，
/// 避免「先查格式、再快照」之间被其他程序改写而漏判。
///
/// 只供写入型真机验收判断能否安全启动，生产粘贴链路仍使用 `snapshot`。
pub fn snapshot_probe() -> SnapshotProbe {
    imp::read::snapshot_probe()
}

/// 只有剪贴板内容仍是本进程最后一次写入时才恢复，绝不覆盖用户后来复制的内容。
///
/// 以内容而不是序列号为准：Windows 会在 CloseClipboard 后继续为合成格式递增序列号，
/// 序列号相等/不等都不能单独证明剪贴板属于谁。恢复写入同样属于本进程自写，
/// 成功时在访问锁内登记最终序列号，监听线程不会把恢复当成新的外部复制。
pub fn restore_if_own_content(
    snapshot: &Snapshot,
    last_written: &ClipboardPayload,
    self_write: &AtomicU32,
) -> AppResult<RestoreOutcome> {
    let Some(payload) = snapshot.payload.as_ref() else {
        return Ok(RestoreOutcome::NoSnapshot);
    };
    imp::write::restore_if_own_content(payload, last_written, self_write)
}

pub fn send_ctrl_v() -> AppResult<()> {
    imp::write::send_ctrl_v()
}

pub fn foreground_target() -> Option<TargetWindow> {
    imp::window::foreground_target()
}

pub fn is_foreground(hwnd: isize) -> bool {
    imp::window::is_foreground(hwnd)
}

pub fn window_target(hwnd: isize) -> Option<TargetWindow> {
    imp::window::window_target(hwnd)
}

pub fn window_pid(hwnd: isize) -> Option<u32> {
    imp::write::window_pid(hwnd)
}

pub fn target_is_elevated(pid: u32) -> bool {
    imp::window::process_elevated(pid)
}

pub fn current_is_elevated() -> bool {
    imp::window::current_elevated()
}

/// 供 UI 选择粘贴目标：复用导航层的顶层窗口枚举。
pub fn visible_targets() -> Vec<TargetWindow> {
    let own = std::env::current_exe().ok();
    crate::navigation::window_manager::top_windows()
        .into_iter()
        .filter_map(|w| {
            let exe_path = w.exe_path?;
            if exe_path.is_empty() {
                return None;
            }
            if let Some(own) = own.as_ref() {
                if own.to_string_lossy().to_ascii_lowercase() == exe_path.to_ascii_lowercase() {
                    return None;
                }
            }
            Some(TargetWindow {
                hwnd: w.hwnd,
                pid: w.pid,
                title: w.title,
                exe_path,
            })
        })
        .collect()
}

pub fn png_from_item(db: &Db, root: &Path, item_id: &str) -> Option<Vec<u8>> {
    store::image_png(db, root, item_id)
}

// ── 监听器（Windows）────────────────────────────────────────

pub use imp::ClipboardMonitor;

/// 当前平台是否支持把文件对象（CF_HDROP）写入系统剪贴板。
///
/// 文件工作区的「复制到系统剪贴板」按它决定是否返回 `unsupported`；
/// 前端另按宿主平台隐藏入口，两层互不替代。
pub fn supports_file_export() -> bool {
    imp::SUPPORTS_FILE_EXPORT
}

#[cfg(windows)]
#[path = "platform/imp_windows/mod.rs"]
mod imp;

#[cfg(not(windows))]
#[path = "platform/imp_other.rs"]
mod imp;

#[cfg(test)]
mod tests;
