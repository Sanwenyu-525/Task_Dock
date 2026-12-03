//! 生命周期：任务登记、启动、停止与监听。

use super::*;

pub(crate) struct RunningRest {
    port: u16,
    shutdown: Arc<Notify>,
    task: tauri::async_runtime::JoinHandle<()>,
    /// 监听任务结束计数：任务 future 被 drop（含 abort 未启动）时置位。
    finished: Arc<AtomicU64>,
}

/// 监听任务的生命周期标记：与监听 future 一同被持有，正常结束或被 abort
/// 都会在 future 被 drop 时递增计数，`stop()` 据此做有界等待。
pub(crate) struct TaskDone(Arc<AtomicU64>);

impl Drop for TaskDone {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

// ── 统一任务登记表 ──────────────────────────────────────────────
//
// 停止监听只结束 accept 循环；`tokio::spawn` 出来的**请求处理任务**仍在后台跑
// （孤儿任务），它们还会继续改业务数据、继续持有数据库连接。
// 因此 REST 把「连接任务」与「迟到完成的后台任务」都登记进同一张表，
// `stop()` 才能证明「没有活跃请求任务」之后才释放端口、清状态。

/// 任务登记表：登记所有 REST 后台任务，统计活跃数并支持统一取消。
pub(crate) struct TaskRegistry {
    inner: Mutex<RegistryInner>,
}

pub(crate) struct RegistryInner {
    /// 尚未结束的任务数
    live: usize,
    /// 各任务的取消句柄（已结束的会被剔除）
    cancels: Vec<tokio::task::AbortHandle>,
    /// 置位后不再登记新任务：`stop()` 的第一步（停止接受新连接）
    closed: bool,
}

/// 进程级任务登记表。
pub(crate) fn task_registry() -> &'static Arc<TaskRegistry> {
    static REG: OnceLock<Arc<TaskRegistry>> = OnceLock::new();
    REG.get_or_init(|| {
        Arc::new(TaskRegistry {
            inner: Mutex::new(RegistryInner {
                live: 0,
                cancels: Vec::new(),
                closed: false,
            }),
        })
    })
}

impl TaskRegistry {
    /// 锁中毒时也要能继续（登记表只是计数器，poison 不该让 REST 整体失效）。
    fn with_inner<R>(&self, f: impl FnOnce(&mut RegistryInner) -> R) -> R {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut guard)
    }

    /// 登记一个新任务；`None` 表示已停止接收新任务。
    fn register(self: &Arc<Self>) -> Option<TaskGuard> {
        let accepted = self.with_inner(|inner| {
            if inner.closed {
                false
            } else {
                inner.live += 1;
                true
            }
        });
        if accepted {
            Some(TaskGuard {
                registry: Arc::clone(self),
            })
        } else {
            None
        }
    }

    /// 登记任务的取消句柄。
    fn attach(&self, abort: tokio::task::AbortHandle) {
        self.with_inner(|inner| {
            inner.cancels.retain(|h| !h.is_finished());
            inner.cancels.push(abort);
        });
    }

    /// 活跃（尚未结束）任务数。
    fn live_count(&self) -> usize {
        self.with_inner(|inner| inner.live)
    }

    /// 停止登记新任务：`stop()` 的第一步。
    fn close(&self) {
        self.with_inner(|inner| inner.closed = true);
    }

    /// 重新开放登记（`start()` 时调用）。
    fn open(&self) {
        self.with_inner(|inner| inner.closed = false);
    }

    /// 有界等待活跃任务结束。`true` = 已全部结束。
    fn drain(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            if self.live_count() == 0 {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// 取消全部仍在运行的任务。
    fn cancel_all(&self) {
        let handles: Vec<tokio::task::AbortHandle> = self.with_inner(|inner| {
            inner.cancels.retain(|h| !h.is_finished());
            std::mem::take(&mut inner.cancels)
        });
        for handle in handles {
            handle.abort();
        }
    }
}

/// 任务守卫：任务结束（正常结束 / 被取消）时自动从登记表注销。
pub(crate) struct TaskGuard {
    registry: Arc<TaskRegistry>,
}

impl Drop for TaskGuard {
    fn drop(&mut self) {
        self.registry.with_inner(|inner| {
            inner.live = inner.live.saturating_sub(1);
            inner.cancels.retain(|h| !h.is_finished());
        });
    }
}

/// 启动一个被登记表管理的任务。`None` 表示登记已关闭（正在停止）。
///
/// 只能在 tokio 运行时上下文里调用（连接任务与后台任务都在其中）。
pub(crate) fn spawn_tracked<F>(future: F) -> Option<tokio::task::JoinHandle<F::Output>>
where
    F: std::future::Future + Send + 'static,
    F::Output: Send + 'static,
{
    let registry = task_registry();
    let guard = registry.register()?;
    let handle = tokio::spawn(async move {
        let _guard = guard;
        future.await
    });
    registry.attach(handle.abort_handle());
    Some(handle)
}

/// 活跃 REST 后台任务数（测试可观测）：登记表里尚未结束的任务数。
pub(crate) fn active_task_count() -> usize {
    task_registry().live_count()
}

#[derive(Clone, Debug)]
pub(crate) struct RuntimeState {
    pub(crate) status: RestRuntimeStatus,
    pub(crate) bound_port: Option<u16>,
    pub(crate) last_error: Option<String>,
    pub(crate) started_at: Option<String>,
}

/// 进程内生命周期闸门：`start / stop / apply` 全部在闸门内串行执行，
/// 避免「先查 slot 再 bind」被两个并发调用同时通过而各自绑定端口。
pub(crate) fn lifecycle_gate() -> &'static Mutex<()> {
    static GATE: OnceLock<Mutex<()>> = OnceLock::new();
    GATE.get_or_init(|| Mutex::new(()))
}

pub(crate) fn lock_lifecycle() -> AppResult<std::sync::MutexGuard<'static, ()>> {
    lifecycle_gate()
        .lock()
        .map_err(|_| AppError::Unavailable("REST 生命周期锁不可用".into()))
}

pub(crate) fn slot() -> &'static Mutex<Option<RunningRest>> {
    static SLOT: OnceLock<Mutex<Option<RunningRest>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

pub(crate) fn runtime() -> &'static Mutex<RuntimeState> {
    static RUNTIME: OnceLock<Mutex<RuntimeState>> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        Mutex::new(RuntimeState {
            status: RestRuntimeStatus::Stopped,
            bound_port: None,
            last_error: None,
            started_at: None,
        })
    })
}

pub(crate) fn update_runtime(f: impl FnOnce(&mut RuntimeState)) {
    if let Ok(mut guard) = runtime().lock() {
        f(&mut guard);
    }
}

pub(crate) fn mark_failed(message: String) {
    update_runtime(|rt| {
        rt.status = RestRuntimeStatus::Failed;
        rt.bound_port = None;
        rt.started_at = None;
        rt.last_error = Some(message);
    });
}

pub(crate) fn counters() -> &'static (AtomicU64, AtomicU64) {
    static COUNTERS: OnceLock<(AtomicU64, AtomicU64)> = OnceLock::new();
    COUNTERS.get_or_init(|| (AtomicU64::new(0), AtomicU64::new(0)))
}

pub(crate) fn runtime_snapshot() -> RuntimeState {
    runtime()
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or(RuntimeState {
            status: RestRuntimeStatus::Failed,
            bound_port: None,
            last_error: Some("REST 运行时状态锁不可用".into()),
            started_at: None,
        })
}

pub fn status(db: &Db) -> RestStatus {
    let settings = Settings::load(db).ok();
    let enabled = settings
        .as_ref()
        .map(|s| s.agent_api_enabled)
        .unwrap_or(false);
    let configured_port = settings.map(|s| s.agent_api_port).unwrap_or(47911);
    let runtime = runtime_snapshot();
    // 真实监听必须以「持有任务句柄 + 状态为 listening」同时成立。
    let listening = runtime.status == RestRuntimeStatus::Listening
        && runtime.bound_port.is_some()
        && slot().lock().map(|g| g.is_some()).unwrap_or(false);
    let port = if listening {
        runtime.bound_port.unwrap_or(configured_port)
    } else {
        configured_port
    };
    RestStatus {
        enabled,
        running: listening,
        state: if listening {
            RestRuntimeStatus::Listening
        } else {
            runtime.status
        },
        port,
        // 配置端口只反映设置值，绝不把历史运行端口「补」进来。
        configured_port,
        bound_port: if listening { runtime.bound_port } else { None },
        base_url: format!("http://127.0.0.1:{port}{BASE_PATH}"),
        openapi_url: format!("http://127.0.0.1:{port}{BASE_PATH}/openapi.json"),
        last_error: runtime.last_error,
        started_at: if listening { runtime.started_at } else { None },
        request_count: counters().0.load(Ordering::Relaxed),
        rejected_count: counters().1.load(Ordering::Relaxed),
        remote_allowed: false,
    }
}

/// 按设置应用启停（设置保存、启动恢复时调用）。
/// - 关闭 → stopped；
/// - 开启且未运行 → start；
/// - 开启且端口变化 → 先停旧监听，再绑新端口；
/// - 绑定失败 → 返回明确错误，同时把真实状态置为 failed（配置保持原样）。
pub fn apply(db: Arc<Db>) -> AppResult<RestStatus> {
    let _gate = lock_lifecycle()?;
    let settings = Settings::load(&db)?;
    let desired = settings.agent_api_port;
    let running = slot().lock().map(|g| g.is_some()).unwrap_or(true);
    if !settings.agent_api_enabled {
        if running {
            stop_locked()?;
        } else {
            update_runtime(|rt| {
                rt.status = RestRuntimeStatus::Stopped;
                rt.bound_port = None;
                rt.started_at = None;
            });
        }
        return Ok(status(&db));
    }
    if running {
        if runtime_snapshot().bound_port == Some(desired) {
            return Ok(status(&db));
        }
        stop_locked()?;
    }
    start_locked(&db, desired)
}

/// 启动：整个「检查 slot → bind → spawn → 登记 slot」都在生命周期闸门内完成。
/// 重复 start 同一端口直接返回当前状态；不同端口返回 Conflict。
pub fn start(db: Arc<Db>, port: u16) -> AppResult<RestStatus> {
    let _gate = lock_lifecycle()?;
    start_locked(&db, port)
}

pub(crate) fn start_locked(db: &Arc<Db>, port: u16) -> AppResult<RestStatus> {
    if port == 0 {
        return Err(AppError::Validation("REST 端口不能为 0".into()));
    }
    let occupied = match slot().lock() {
        Ok(guard) => guard.is_some(),
        Err(_) => return Err(AppError::Unavailable("REST 监听锁不可用".into())),
    };
    if occupied {
        let bound = runtime_snapshot().bound_port;
        if bound == Some(port) {
            return Ok(status(db));
        }
        return Err(AppError::Conflict(format!(
            "REST 已在端口 {} 监听；请先停止再切换端口",
            bound.unwrap_or(0)
        )));
    }
    let listener = match std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)) {
        Ok(listener) => listener,
        Err(err) => {
            mark_failed(format!("端口 {port} 绑定失败: {err}"));
            return Err(AppError::Unavailable(format!(
                "Agent REST 端口 {port} 绑定失败: {err}"
            )));
        }
    };
    if let Err(err) = listener.set_nonblocking(true) {
        mark_failed(format!("设置监听非阻塞失败: {err}"));
        return Err(AppError::Unavailable(format!("设置监听非阻塞失败: {err}")));
    }
    update_runtime(|rt| {
        rt.status = RestRuntimeStatus::Starting;
        rt.bound_port = None;
        rt.last_error = None;
        rt.started_at = None;
    });
    let shutdown = Arc::new(Notify::new());
    let finished = Arc::new(AtomicU64::new(0));
    // 新一轮监听开始：重新开放任务登记（上一轮 stop() 关过）。
    task_registry().open();
    let state = Arc::new(RestState {
        db: db.clone(),
        port,
        shutdown: shutdown.clone(),
        rate: Mutex::new(RateState {
            window: Instant::now(),
            count: 0,
        }),
    });
    // 结束标记在 future 构造时就被捕获：即使任务从未被轮询就被 abort，
    // 只要 future 被 drop 计数也会 +1，`stop()` 不会误判超时。
    let done = TaskDone(finished.clone());
    let task = tauri::async_runtime::spawn(async move {
        let _done = done;
        run_listener(listener, state).await;
    });
    {
        let mut guard = match slot().lock() {
            Ok(guard) => guard,
            Err(_) => {
                // 登记失败必须回收已启动的监听，不能留下无主 socket。
                task.abort();
                mark_failed("REST 监听锁不可用，已回收监听任务".into());
                return Err(AppError::Unavailable("REST 监听锁不可用".into()));
            }
        };
        *guard = Some(RunningRest {
            port,
            shutdown,
            task,
            finished: finished.clone(),
        });
    }
    if finished.load(Ordering::SeqCst) > 0 {
        // 任务在登记前已退出（句柄转换失败等）：不谎报 Listening。
        if let Ok(mut guard) = slot().lock() {
            let _ = guard.take();
        }
        mark_failed("监听任务启动后立即退出".into());
        return Err(AppError::Unavailable("Agent REST 监听任务启动失败".into()));
    }
    update_runtime(|rt| {
        rt.status = RestRuntimeStatus::Listening;
        rt.bound_port = Some(port);
        rt.last_error = None;
        rt.started_at = Some(crate::agents::now_iso());
    });
    tracing::info!("Agent REST 监听 127.0.0.1:{port}{BASE_PATH}");
    Ok(status(db))
}

/// 停止：停止接受新连接 → 有界 drain 活跃请求任务 → 取消剩余任务 → 清理状态。
///
/// 顺序不能变：先把任务登记关掉（新任务登记不进来），再结束 accept 循环，
/// 然后**等**已在跑的请求任务自己结束；等不到才取消它们。若反过来先取消，
/// 正在提交的业务写入会被硬生生打断，留下「业务写了一半」的状态。
pub fn stop() -> AppResult<()> {
    let _gate = lock_lifecycle()?;
    stop_locked()
}

pub(crate) fn stop_locked() -> AppResult<()> {
    let registry = task_registry();
    // 1) 停止接受新连接：关闭任务登记，任何新任务都登记不进来。
    registry.close();
    let handle = match slot().lock() {
        Ok(mut guard) => guard.take(),
        // slot 锁被 poison 也必须清空，否则会留下无人持有的监听。
        Err(poisoned) => {
            let mut guard = poisoned.into_inner();
            guard.take()
        }
    };
    let Some(handle) = handle else {
        // 没有在运行：仍然兜底取消残留任务，绝不留下孤儿。
        registry.cancel_all();
        update_runtime(|rt| {
            if rt.status != RestRuntimeStatus::Failed {
                rt.status = RestRuntimeStatus::Stopped;
            }
            rt.bound_port = None;
            rt.started_at = None;
        });
        return Ok(());
    };
    update_runtime(|rt| {
        rt.status = RestRuntimeStatus::Stopping;
        rt.bound_port = None;
        rt.started_at = None;
    });
    // 2) 结束 accept 循环（释放端口），但不动已在跑的请求任务。
    handle.shutdown.notify_waiters();
    handle.task.abort();
    // 判据是「任务结束计数」而不是「端口能否再绑」：后者会被 TIME_WAIT
    // 或其它进程占用误导。slot 在进入本函数时已清空。
    let listener_deadline = Instant::now() + STOP_TIMEOUT;
    while Instant::now() < listener_deadline && handle.finished.load(Ordering::SeqCst) == 0 {
        std::thread::sleep(Duration::from_millis(5));
    }
    let listener_timed_out = handle.finished.load(Ordering::SeqCst) == 0;
    // 3) 有界 drain：等待活跃请求任务（连接任务 + 迟到完成后台任务）自己结束。
    let drained = registry.drain(DRAIN_TIMEOUT);
    // 4) 超时 → 取消剩余任务，绝不让请求任务变成孤儿继续改业务数据。
    let cancelled = !drained;
    if cancelled {
        registry.cancel_all();
        registry.drain(CANCEL_SETTLE);
    }
    // 5) 清理状态。
    update_runtime(|rt| {
        rt.status = RestRuntimeStatus::Stopped;
        rt.bound_port = None;
        rt.started_at = None;
        if listener_timed_out {
            rt.last_error = Some("停止超时（2s）".into());
        } else if cancelled {
            rt.last_error = Some("已取消未在预算内结束的请求任务".into());
        }
    });
    if listener_timed_out {
        tracing::warn!("Agent REST 监听任务未在 2s 内结束，已释放 slot");
    }
    Ok(())
}

pub(crate) async fn run_listener(listener: std::net::TcpListener, state: Arc<RestState>) {
    let listener = match TcpListener::from_std(listener) {
        Ok(listener) => listener,
        Err(err) => {
            tracing::error!("Agent REST 监听句柄转换失败: {err}");
            update_runtime(|rt| {
                rt.status = RestRuntimeStatus::Failed;
                rt.last_error = Some(format!("监听句柄转换失败: {err}"));
                rt.bound_port = None;
            });
            return;
        }
    };
    loop {
        tokio::select! {
            _ = state.shutdown.notified() => break,
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                let io = TokioIo::new(stream);
                let state = state.clone();
                // 每个连接任务都登记进统一任务表：`stop()` 才能有界地等它结束，
                // 否则监听停了请求任务还在后台跑（孤儿任务）。
                let spawned = spawn_tracked(async move {
                    let service = service_fn(move |req| {
                        let state = state.clone();
                        async move { Ok::<_, Infallible>(handle(req, state).await) }
                    });
                    let _ = hyper::server::conn::http1::Builder::new()
                        .timer(hyper_util::rt::TokioTimer::new())
                        .serve_connection(io, service)
                        .await;
                });
                if spawned.is_none() {
                    // 正在停止：不再接受新连接，直接关掉这个 socket。
                    tracing::debug!("Agent REST 正在停止，拒绝新连接");
                    break;
                }
            }
        }
    }
}
