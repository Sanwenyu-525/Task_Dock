//! 剪贴板事件队列与消息窗口监听。

use super::read::{read_clipboard_for_event, to_wide, READ_BUSY_REASON};
use super::*;

// ── 消息专用窗口监听 ────────────────────────────────────

#[derive(Clone)]
pub struct RawEvent {
    sequence: u32,
    /// 事件产生时的历史清空代数：清空之前的事件不得在清空之后入库。
    epoch: u64,
    seen: Instant,
    /// 剪贴板被其他程序短暂独占导致读取失败后的重排次数（有界，防热循环）。
    retries: u32,
}

pub struct EventHub {
    queue: Arc<BoundedQueue<RawEvent>>,
    epoch: Arc<AtomicU64>,
}

pub static EVENT_QUEUE: Mutex<Option<EventHub>> = Mutex::new(None);

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_CLIPBOARDUPDATE => {
            // 消息线程只做一件事：记录序列号与当前清空代数并放入有界队列。
            // 图片解码、PNG 编码、SQLite 写入都在后台线程完成。
            let seq = GetClipboardSequenceNumber();
            if let Ok(guard) = EVENT_QUEUE.lock() {
                if let Some(hub) = guard.as_ref() {
                    let epoch = hub.epoch.load(Ordering::SeqCst);
                    MONITOR_COUNTERS
                        .observed_events
                        .fetch_add(1, Ordering::Relaxed);
                    let (outcome, dropped) = hub.queue.push_counting(
                        RawEvent {
                            sequence: seq,
                            epoch,
                            seen: Instant::now(),
                            retries: 0,
                        },
                        1,
                    );
                    match outcome {
                        PushOutcome::Pushed => MonitorCounters::bump_peak(
                            &MONITOR_COUNTERS.peak_event_queue,
                            hub.queue.len(),
                        ),
                        PushOutcome::DroppedOldest => {
                            MONITOR_COUNTERS
                                .dropped_events
                                .fetch_add(dropped as u64, Ordering::Relaxed);
                            MonitorCounters::bump_peak(
                                &MONITOR_COUNTERS.peak_event_queue,
                                hub.queue.len(),
                            );
                        }
                        _ => {}
                    }
                }
            } else {
                // 监听实例尚未就绪（应用启动 / 看门狗重启间隙）：事件无法路由，
                // 如实计数供诊断。这段窗口内用户复制的内容无法补偿——监听线程
                // 死亡到重启之间没有事件会产生，此处计数是「盲区丢失」的唯一证据。
                MONITOR_COUNTERS
                    .unobserved_events
                    .fetch_add(1, Ordering::Relaxed);
            }
            0
        }
        WM_CLOSE => {
            RemoveClipboardFormatListener(hwnd);
            DestroyWindow(hwnd);
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

pub struct ClipboardMonitor {
    hwnd: isize,
    event_q: Arc<BoundedQueue<RawEvent>>,
    content_q: Arc<BoundedQueue<QueuedCapture>>,
    /// 监听线程的取消事件（manual-reset）：启动超时时置位，线程从可等待的
    /// 消息循环退出并自行摘掉监听，避免 JoinHandle 被丢弃后线程继续挂着。
    /// 存 isize 而不是 HANDLE，保持 ClipboardMonitor 可 Send。
    cancel: isize,
    thread: Option<std::thread::JoinHandle<()>>,
    capture: Option<std::thread::JoinHandle<()>>,
    worker: Option<std::thread::JoinHandle<()>>,
    /// `stop()` 已完整收尾；Drop 据此避免重复 CloseHandle（双重关闭）。
    stopped: bool,
    /// `begin_stop()` 已摘除全局事件槽：后续 finish/Drop 不能再次 reset_queue，
    /// 否则会误摘「暂停后立刻恢复」创建的新实例槽位。
    begun: bool,
}

impl ClipboardMonitor {
    pub fn start(sink: Arc<CaptureSink>) -> AppResult<Self> {
        let event_q = Arc::new(BoundedQueue::new(EVENT_QUEUE_CAPACITY, usize::MAX));
        {
            let mut guard = EVENT_QUEUE.lock().unwrap_or_else(|e| e.into_inner());
            if guard.is_some() {
                return Err(AppError::Validation("剪贴板监听已在运行".into()));
            }
            *guard = Some(EventHub {
                queue: event_q.clone(),
                epoch: sink.capture_epoch.clone(),
            });
        }
        let (ready_tx, ready_rx) = mpsc::channel::<Result<isize, String>>();
        // manual-reset 取消事件：启动超时时调用方置位即可让线程退出，
        // 不依赖调用方知道 HWND，也不会把仍在监听的线程留成孤儿。
        let cancel = unsafe { CreateEventW(null(), 1, 0, null()) };
        if cancel.is_null() {
            reset_queue();
            return Err(AppError::Validation("创建剪贴板监听取消事件失败".into()));
        }
        // 句柄本身不是 Send，按整数传给线程，避免 `*mut c_void` 进闭包。
        let cancel_thread = cancel as isize;
        let thread = match std::thread::Builder::new()
            .name("clipboard-monitor".into())
            .spawn(move || unsafe { run_message_loop(ready_tx, cancel_thread as HANDLE) })
        {
            Ok(h) => h,
            Err(e) => {
                unsafe {
                    CloseHandle(cancel);
                }
                reset_queue();
                return Err(AppError::Io(e));
            }
        };
        let hwnd = match ready_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(h)) => h,
            Ok(Err(e)) => {
                let _ = thread.join();
                unsafe {
                    CloseHandle(cancel);
                }
                reset_queue();
                return Err(AppError::Validation(format!("剪贴板监听启动失败: {e}")));
            }
            Err(_) => {
                unsafe {
                    SetEvent(cancel);
                }
                let _ = thread.join();
                unsafe {
                    CloseHandle(cancel);
                }
                reset_queue();
                return Err(AppError::Validation("剪贴板监听启动超时".into()));
            }
        };
        let content_q = Arc::new(BoundedQueue::new(
            CONTENT_QUEUE_CAPACITY,
            CONTENT_QUEUE_MAX_BYTES,
        ));
        let capture = match spawn_capture_thread(event_q.clone(), content_q.clone(), sink.clone()) {
            Ok(h) => h,
            Err(e) => {
                reset_queue();
                unsafe {
                    PostMessageW(hwnd as HWND, WM_CLOSE, 0, 0);
                }
                let _ = thread.join();
                unsafe {
                    CloseHandle(cancel);
                }
                return Err(AppError::Io(e));
            }
        };
        let worker = match spawn_process_thread(content_q.clone(), sink) {
            Ok(h) => h,
            Err(e) => {
                content_q.close();
                reset_queue();
                unsafe {
                    PostMessageW(hwnd as HWND, WM_CLOSE, 0, 0);
                }
                let _ = thread.join();
                let _ = capture.join();
                unsafe {
                    CloseHandle(cancel);
                }
                return Err(AppError::Io(e));
            }
        };
        Ok(Self {
            hwnd,
            event_q,
            content_q,
            cancel: cancel as isize,
            thread: Some(thread),
            capture: Some(capture),
            worker: Some(worker),
            stopped: false,
            begun: false,
        })
    }

    /// 三个线程是否都还活着。监听线程可能因窗口/消息循环异常退出，
    /// 看门狗据此重新拉起；不能只看 `monitor.is_some()`。
    pub fn is_alive(&self) -> bool {
        self.thread.as_ref().is_some_and(|t| !t.is_finished())
            && self.capture.as_ref().is_some_and(|t| !t.is_finished())
            && self.worker.as_ref().is_some_and(|t| !t.is_finished())
    }

    /// 同步触发停止（不 join）：关闭事件队列、摘除全局事件槽、通知消息循环退出。
    ///
    /// 摘除槽位必须在调用方线程同步完成：否则「暂停 → 立刻恢复」会因
    /// EVENT_QUEUE 仍被旧实例占着而启动失败（表现为恢复后监听未运行）。
    /// 三个工作线程由 `finish_stop()`（或 Drop 兜底）回收。
    pub fn begin_stop(&mut self) {
        if self.begun {
            return;
        }
        self.begun = true;
        self.event_q.close();
        reset_queue();
        unsafe {
            PostMessageW(self.hwnd as HWND, WM_CLOSE, 0, 0);
        }
    }

    /// 回收三个线程并释放句柄；可安全地在 `begin_stop()` 之后异步调用。
    pub fn finish_stop(mut self) {
        self.begin_stop();
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        unsafe {
            CloseHandle(self.cancel as HANDLE);
        }
        if let Some(c) = self.capture.take() {
            let _ = c.join();
        }
        self.content_q.close();
        if let Some(w) = self.worker.take() {
            let _ = w.join();
        }
        self.stopped = true;
    }

    pub fn stop(self) {
        self.finish_stop();
    }

    fn finish_in_place(&mut self) {
        if !self.begun {
            self.begin_stop();
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        unsafe {
            CloseHandle(self.cancel as HANDLE);
        }
        if let Some(c) = self.capture.take() {
            let _ = c.join();
        }
        self.content_q.close();
        if let Some(w) = self.worker.take() {
            let _ = w.join();
        }
        self.stopped = true;
    }
}

impl Drop for ClipboardMonitor {
    /// 兜底收尾：异步回收线程创建失败等场景下，实例会在这里被丢弃。
    /// 绝不能只丢 JoinHandle 而不关监听/句柄，否则会留下仍在监听的孤儿线程。
    fn drop(&mut self) {
        if self.stopped {
            return;
        }
        self.finish_in_place();
    }
}

pub fn reset_queue() -> Option<EventHub> {
    EVENT_QUEUE.lock().unwrap_or_else(|e| e.into_inner()).take()
}

pub fn spawn_capture_thread(
    event_q: Arc<BoundedQueue<RawEvent>>,
    content_q: Arc<BoundedQueue<QueuedCapture>>,
    sink: Arc<CaptureSink>,
) -> std::io::Result<std::thread::JoinHandle<()>> {
    std::thread::Builder::new()
        .name("clipboard-capture".into())
        .spawn(move || {
            // 启动时已有的剪贴板不算新复制（self_write 已置为当前序列号）
            let mut last = sink.self_write.load(Ordering::SeqCst);
            while let Some(mut ev) = event_q.pop() {
                // 队列中积压的旧事件直接合并：Windows 剪贴板不是可回放的历史，
                // 只保证读取最新状态，绝不伪造中间版本。
                while let Some(next) = event_q.try_pop() {
                    // 积压事件不逐条回放：被更新的覆盖，乱序的旧事件直接丢弃。
                    // 两者都算「合并」并统一计数，避免整批静默丢失。
                    MONITOR_COUNTERS
                        .merged_events
                        .fetch_add(1, Ordering::Relaxed);
                    if sequence_after(next.sequence, ev.sequence) {
                        ev = next;
                    }
                }
                // 事件发生在历史清空之前：剪贴板内容本身没变，但用户已经
                // 明确清空历史，旧事件不得在清空之后把内容重新写回。
                // 序列号晚于清空水位的事件是清空后的新复制（清空先记水位、
                // 再推进代数，两步之间派发的事件带旧代数），不能因旧代数误杀。
                if cleared_stale_gate(
                    ev.epoch,
                    sink.capture_epoch.load(Ordering::SeqCst),
                    ev.sequence,
                    sink.clear_seq.load(Ordering::SeqCst),
                ) {
                    MONITOR_COUNTERS
                        .cleared_stale_events
                        .fetch_add(1, Ordering::Relaxed);
                    tracing::debug!("剪贴板事件属于清空前的采集代数，已丢弃");
                    continue;
                }
                // 代数门只认「派发时刻」：清空前入队、清空后才派发的事件会拿到
                // 新代数。序列号不晚于清空水位，说明内容仍是清空前的，必须拦下。
                if clear_supersedes(ev.sequence, sink.clear_seq.load(Ordering::SeqCst)) {
                    MONITOR_COUNTERS
                        .cleared_stale_events
                        .fetch_add(1, Ordering::Relaxed);
                    tracing::debug!("剪贴板事件早于清空水位，已丢弃");
                    continue;
                }
                match classify_event(ev.sequence, last, sink.self_write.load(Ordering::SeqCst)) {
                    EventDisposition::Superseded => {
                        MONITOR_COUNTERS
                            .superseded_events
                            .fetch_add(1, Ordering::Relaxed);
                        tracing::debug!(
                            "剪贴板事件已覆盖：序列 {} 不晚于已采集水位 {}",
                            ev.sequence,
                            last
                        );
                        continue;
                    }
                    EventDisposition::SelfWrite => {
                        MONITOR_COUNTERS
                            .self_write_events
                            .fetch_add(1, Ordering::Relaxed);
                        continue;
                    }
                    EventDisposition::Read => {}
                }
                // fail-closed：授权记录缺失/损坏（未授权）与设置键损坏/类型错误/
                // 越界、数据库读取失败都停止本次采集——在读取剪贴板正文之前判断，
                // 未授权时不会把任何正文读进内存。授权状态由后端强制执行，
                // 前端开关不能作为安全边界。
                let config = Settings::load_clipboard(&sink.db);
                if !config.capture_allowed() {
                    if let Some(error) = config.error.as_ref() {
                        log_config_error(error);
                    }
                    MONITOR_COUNTERS.skipped.fetch_add(1, Ordering::Relaxed);
                    continue;
                }
                match read_clipboard_for_event(false, ev.sequence, &sink.self_write) {
                    ClipboardRead::Content { sequence, content } => {
                        // 水位推进到「真正读到的状态」的序列号：同一份剪贴板
                        // 状态只记一次，随后的同内容事件不会重复入库。
                        last = sequence;
                        MONITOR_COUNTERS.captured.fetch_add(1, Ordering::Relaxed);
                        let latency = ev.seen.elapsed().as_millis() as u64;
                        MONITOR_COUNTERS
                            .max_capture_latency_ms
                            .fetch_max(latency, Ordering::Relaxed);
                        let mut content = *content;
                        let weight = queue_weight_for(&mut content);
                        let (outcome, dropped) = content_q.push_counting(
                            QueuedCapture {
                                epoch: ev.epoch,
                                sequence,
                                content,
                            },
                            weight,
                        );
                        match outcome {
                            PushOutcome::Pushed => MonitorCounters::bump_peak(
                                &MONITOR_COUNTERS.peak_content_queue,
                                content_q.len(),
                            ),
                            PushOutcome::DroppedOldest => {
                                MONITOR_COUNTERS
                                    .dropped_contents
                                    .fetch_add(dropped as u64, Ordering::Relaxed);
                                MonitorCounters::bump_peak(
                                    &MONITOR_COUNTERS.peak_content_queue,
                                    content_q.len(),
                                );
                            }
                            PushOutcome::RejectedTooLarge => {
                                MONITOR_COUNTERS
                                    .dropped_contents
                                    .fetch_add(1, Ordering::Relaxed);
                            }
                            PushOutcome::Closed => break,
                        }
                    }
                    ClipboardRead::Skip(reason) => {
                        // 「读过但剪贴板被占用」不是策略性跳过，单独计数，
                        // 否则诊断里无法区分「配置不让记」和「想记但读不到」。
                        if reason == READ_BUSY_REASON {
                            // open_clipboard 内部已重试约 120ms 仍占用：有界重排
                            // （默认再试 3 次）等对方松开，避免 Office 延迟渲染、
                            // 剪贴板管理器等短暂独占让这一次复制永久丢失。
                            // 重排事件与新事件共用合并逻辑：期间来了新复制会
                            // 合并成最新一条，保最新语义不变；队列已关则退出。
                            if ev.retries < MAX_READ_BUSY_RETRIES {
                                let mut retried = ev;
                                retried.retries += 1;
                                let attempt = retried.retries;
                                let (outcome, _) = event_q.push_counting(retried, 1);
                                if outcome == PushOutcome::Closed {
                                    break;
                                }
                                tracing::debug!(
                                    "剪贴板读取被占用，事件已重排（第 {} 次）",
                                    attempt
                                );
                                continue;
                            }
                            MONITOR_COUNTERS.read_failed.fetch_add(1, Ordering::Relaxed);
                        } else {
                            MONITOR_COUNTERS.skipped.fetch_add(1, Ordering::Relaxed);
                        }
                        tracing::debug!("剪贴板跳过：{}", reason);
                    }
                    ClipboardRead::Empty(reason) => {
                        // 复核窗口内的空读：先等待写入方完成 SetClipboardData 再读一次。
                        // 有界（至多 MAX_EMPTY_RECHECK 次），复核次数与重排都走同一事件队列，
                        // 若期间来了新复制会按既有合并逻辑收敛到最新事件。
                        if ev.retries < MAX_EMPTY_RECHECK {
                            let retry_no = ev.retries + 1;
                            let mut retried = ev;
                            retried.retries = retry_no;
                            std::thread::sleep(Duration::from_millis(EMPTY_RECHECK_DELAY_MS));
                            let (outcome, _) = event_q.push_counting(retried, 1);
                            if outcome == PushOutcome::Closed {
                                break;
                            }
                            tracing::debug!("剪贴板读空，等待写入完成后复核（第 {} 次）", retry_no);
                            continue;
                        }
                        MONITOR_COUNTERS
                            .empty_events
                            .fetch_add(1, Ordering::Relaxed);
                        tracing::debug!("剪贴板丢弃：{}", reason);
                    }
                }
            }
        })
}

pub fn spawn_process_thread(
    content_q: Arc<BoundedQueue<QueuedCapture>>,
    sink: Arc<CaptureSink>,
) -> std::io::Result<std::thread::JoinHandle<()>> {
    std::thread::Builder::new()
        .name("clipboard-worker".into())
        .spawn(move || {
            while let Some(queued) = content_q.pop() {
                // 清空与入库必须互斥：拿到临界区后重新核对代数，
                // 避免「核对了旧代数 → 清空删库 → 才写入」把旧内容复活。
                // 与事件层同一合并判定：读取发生在清空之前的内容，其序列号
                // 必然不晚于清空水位；清空后新复制（旧代数极小窗口内盖章）
                // 靠序列号放行，不再被旧代数误杀。
                let _gate = sink.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
                if cleared_stale_gate(
                    queued.epoch,
                    sink.capture_epoch.load(Ordering::SeqCst),
                    queued.sequence,
                    sink.clear_seq.load(Ordering::SeqCst),
                ) {
                    MONITOR_COUNTERS
                        .cleared_stale_contents
                        .fetch_add(1, Ordering::Relaxed);
                    tracing::debug!("剪贴板排队内容属于清空前的采集代数，已丢弃");
                    continue;
                }
                let started = Instant::now();
                match process_catching_panic(|| sink.process(queued.content)) {
                    ProcessOutcome::Recorded { created } => {
                        MONITOR_COUNTERS.recorded.fetch_add(1, Ordering::Relaxed);
                        if !created {
                            MONITOR_COUNTERS.duplicates.fetch_add(1, Ordering::Relaxed);
                        }
                    }
                    ProcessOutcome::Skipped => {
                        MONITOR_COUNTERS.skipped.fetch_add(1, Ordering::Relaxed);
                    }
                    ProcessOutcome::Failed => {
                        MONITOR_COUNTERS.failed.fetch_add(1, Ordering::Relaxed);
                    }
                }
                let latency = started.elapsed().as_millis() as u64;
                MONITOR_COUNTERS
                    .max_process_latency_ms
                    .fetch_max(latency, Ordering::Relaxed);
            }
        })
}

pub unsafe fn run_message_loop(ready: mpsc::Sender<Result<isize, String>>, cancel: HANDLE) {
    let hinstance = GetModuleHandleW(null());
    if hinstance.is_null() {
        let _ = ready.send(Err("GetModuleHandleW 失败".into()));
        return;
    }
    let class_name = to_wide("TaskDockClipboardMonitor");
    let wc = WNDCLASSW {
        style: 0,
        lpfnWndProc: Some(wnd_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: hinstance,
        hIcon: null_mut(),
        hCursor: null_mut(),
        hbrBackground: null_mut(),
        lpszMenuName: null(),
        lpszClassName: class_name.as_ptr(),
    };
    RegisterClassW(&wc);
    let hwnd = CreateWindowExW(
        0,
        class_name.as_ptr(),
        class_name.as_ptr(),
        0,
        0,
        0,
        0,
        0,
        HWND_MESSAGE,
        null_mut(),
        hinstance,
        null(),
    );
    if hwnd.is_null() {
        let _ = ready.send(Err("创建消息窗口失败".into()));
        return;
    }
    if AddClipboardFormatListener(hwnd) == 0 {
        DestroyWindow(hwnd);
        let _ = ready.send(Err("AddClipboardFormatListener 失败".into()));
        return;
    }
    let _ = ready.send(Ok(hwnd as isize));
    let mut msg: MSG = zeroed();
    loop {
        // 可等待的消息循环：取消事件一置位就能退出并摘掉监听。
        // 不用裸 GetMessageW，否则启动超时后线程会永远挂在这里。
        let wait =
            MsgWaitForMultipleObjectsEx(1, &cancel, INFINITE, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        if wait == WAIT_OBJECT_0 {
            RemoveClipboardFormatListener(hwnd);
            DestroyWindow(hwnd);
            break;
        }
        if wait != WAIT_OBJECT_0 + 1 {
            break;
        }
        let r = GetMessageW(&mut msg, null_mut(), 0, 0);
        if r <= 0 {
            break;
        }
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
}
