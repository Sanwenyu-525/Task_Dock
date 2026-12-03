//! 粘贴管理器与工作线程。

use super::*;

pub(crate) struct Active {
    pub(crate) job_id: String,
    pub(crate) cancel: Arc<AtomicBool>,
}

/// 粘贴工作线程句柄。`tid` 用于识别「这个句柄是不是我自己的」，
/// 线程结束时据此把自己的槽位清空。
pub(crate) struct Worker {
    tid: std::thread::ThreadId,
    handle: JoinHandle<()>,
}

/// 可等待的工作线程槽：登记句柄 → 线程结束自清理 → 停止时按时限等待。
///
/// 退出流程必须能等到粘贴线程真正结束，否则进程被杀会留下「永远运行中」
/// 的任务和被残留粘贴内容覆盖的用户剪贴板。
#[derive(Clone)]
pub(crate) struct WorkerSlot {
    inner: Arc<Mutex<Option<Worker>>>,
}

impl WorkerSlot {
    pub(crate) fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(None)),
        }
    }

    pub(crate) fn register(&self, tid: std::thread::ThreadId, handle: JoinHandle<()>) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(Worker { tid, handle });
    }

    /// 线程体结束时调用：只清理属于自己的槽位。
    pub(crate) fn clear(&self, tid: std::thread::ThreadId) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.as_ref().map(|w| w.tid == tid).unwrap_or(false) {
            *guard = None;
        }
    }

    pub(crate) fn running(&self) -> bool {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }

    /// 等待线程结束并回收句柄。返回 false 表示超时（线程仍在运行）。
    pub(crate) fn wait(&self, timeout: Duration) -> bool {
        let worker = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.take()
        };
        let Some(worker) = worker else {
            return true;
        };
        let deadline = Instant::now() + timeout;
        while !worker.handle.is_finished() {
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = worker.handle.join();
        true
    }
}

/// 粘贴管理器：同一时刻只允许一个活动队列，避免两个线程互相抢剪贴板。
pub struct PasteManager {
    db: Arc<Db>,
    root: PathBuf,
    app: AppHandle,
    self_write: Arc<AtomicU32>,
    active: Arc<Mutex<Option<Active>>>,
    worker: WorkerSlot,
}

#[derive(Debug, Clone, Serialize)]
pub struct PasteStartReport {
    pub job_id: String,
    pub target: TargetWindow,
    pub total: i64,
    pub interval_ms: u64,
    /// 每类内容的间隔，供 UI 如实展示
    pub intervals: PasteTiming,
}

/// 校验目标窗口（存在、PID 身份、非本应用、权限允许），供 UI 预检、跳转与启动共用。
///
/// `expected_pid` 是用户选中窗口时记录的进程号。HWND 会被系统复用，只比对句柄
/// 可能把按键发到另一个进程；传入时必须与当前句柄的真实 PID 完全一致。
pub fn precheck_target(target_hwnd: isize, expected_pid: Option<u32>) -> AppResult<TargetWindow> {
    let target = platform::window_target(target_hwnd)
        .ok_or_else(|| AppError::Validation("目标窗口不存在或已关闭".into()))?;
    if let Some(pid) = expected_pid {
        if pid != target.pid {
            return Err(AppError::Validation(
                "目标窗口已关闭或句柄被其他窗口复用，请刷新窗口列表后重新选择".into(),
            ));
        }
    }
    if target.pid == std::process::id() {
        return Err(AppError::Validation("不能把本应用作为粘贴目标".into()));
    }
    if platform::target_is_elevated(target.pid) && !platform::current_is_elevated() {
        return Err(AppError::Validation(
            "目标应用以管理员权限运行，本应用无法向其发送粘贴按键；请以管理员身份重启 Task Dock 后重试"
                .into(),
        ));
    }
    Ok(target)
}

impl PasteManager {
    pub fn new(db: Arc<Db>, root: PathBuf, app: AppHandle, self_write: Arc<AtomicU32>) -> Self {
        Self {
            db,
            root,
            app,
            self_write,
            active: Arc::new(Mutex::new(None)),
            worker: WorkerSlot::new(),
        }
    }

    pub fn active_job(&self) -> Option<String> {
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map(|a| a.job_id.clone())
    }

    pub fn is_active(&self) -> bool {
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }

    pub fn precheck(
        &self,
        target_hwnd: isize,
        expected_pid: Option<u32>,
    ) -> AppResult<TargetWindow> {
        precheck_target(target_hwnd, expected_pid)
    }

    /// 启动整组粘贴。`item_ids` 必须按分组展示顺序传入。
    pub fn start(
        &self,
        group_id: &str,
        target_hwnd: isize,
        expected_pid: Option<u32>,
        item_ids: &[String],
    ) -> AppResult<PasteStartReport> {
        if item_ids.is_empty() {
            return Err(AppError::Validation("没有可粘贴的内容".into()));
        }
        let target = self.precheck(target_hwnd, expected_pid)?;
        self.begin(group_id, target, item_ids.to_vec(), None)
    }

    /// 继续未完成的粘贴任务：只重发 `remaining_items`，累计 sent/total 保持不变。
    pub fn resume(
        &self,
        job_id: &str,
        target_hwnd: isize,
        expected_pid: Option<u32>,
    ) -> AppResult<PasteStartReport> {
        // 续跑前先把「发送阶段崩溃」的条目收敛成 uncertain：它们可能已经送达，
        // 既不能当待处理项自动重发，也不能从剩余队列里悄悄留在原地。
        store::reconcile_dispatching_items(&self.db, job_id)?;
        let mut job = store::get_paste_job(&self.db, job_id)?;
        let uncertain = job.uncertain_items.clone();
        job.remaining_items.retain(|id| !uncertain.contains(id));
        if job.remaining_items.is_empty() {
            return Err(AppError::Validation(
                "该任务没有剩余项目（不确定项需逐项确认后手动重发）".into(),
            ));
        }
        let target = self.precheck(target_hwnd, expected_pid)?;
        self.begin(
            &job.group_id,
            target,
            job.remaining_items.clone(),
            Some((job_id.to_string(), job.total, job.sent)),
        )
    }

    fn begin(
        &self,
        group_id: &str,
        target: TargetWindow,
        item_ids: Vec<String>,
        resume: Option<(String, i64, i64)>,
    ) -> AppResult<PasteStartReport> {
        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_some() {
            return Err(AppError::Validation(
                "已有粘贴任务进行中，请先取消或等待完成".into(),
            ));
        }
        let settings = Settings::load_clipboard(&self.db).settings;
        let timing = PasteTiming::from_settings(&settings);

        let (job_id, total, sent) = match &resume {
            Some((id, total, sent)) => {
                store::reset_paste_job(&self.db, id, *sent, &item_ids)?;
                // 历史任务可能没有逐项记录：按当前剩余顺序补登，已有行不动。
                store::seed_paste_items(&self.db, id, &item_ids, *total - item_ids.len() as i64)?;
                (id.clone(), *total, *sent)
            }
            None => {
                let id = store::create_paste_job(
                    &self.db,
                    group_id,
                    &target.title,
                    &target.exe_path,
                    &item_ids,
                )?;
                store::seed_paste_items(&self.db, &id, &item_ids, 0)?;
                (id, item_ids.len() as i64, 0)
            }
        };

        let cancel = Arc::new(AtomicBool::new(false));
        *guard = Some(Active {
            job_id: job_id.clone(),
            cancel: cancel.clone(),
        });
        drop(guard);

        let report = PasteStartReport {
            job_id: job_id.clone(),
            target: target.clone(),
            total,
            interval_ms: timing.text_ms,
            intervals: timing,
        };

        let db = self.db.clone();
        let root = self.root.clone();
        let app = self.app.clone();
        let self_write = self.self_write.clone();
        let active = self.active.clone();
        let worker_slot = self.worker.clone();
        let job_for_thread = job_id.clone();
        let plan = PastePlan {
            target,
            item_ids: item_ids.clone(),
            total,
            sent_start: sent,
            timing,
        };
        // 握手：工作线程先等父线程登记句柄再开工，
        // 否则「线程刚起来就退出」与「父线程刚要登记」会交错，
        // 退出流程可能漏掉一个仍在运行的粘贴线程。
        let (go_tx, go_rx) = mpsc::sync_channel::<()>(0);
        let spawned = std::thread::Builder::new()
            .name("clipboard-paste".into())
            .spawn(move || {
                if go_rx.recv().is_err() {
                    // 父线程没能登记句柄（启动失败），直接退出，不做任何写剪贴板的动作。
                    return;
                }
                let tid = std::thread::current().id();
                let fail_db = db.clone();
                let fail_app = app.clone();
                let fail_active = active.clone();
                let fail_job = job_for_thread.clone();
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
                    run_job(
                        db,
                        root,
                        app,
                        self_write,
                        active,
                        job_for_thread,
                        plan,
                        cancel,
                    );
                }));
                if result.is_err() {
                    // 线程 panic 绝不能把任务永远留在「运行中」：如实标记失败并释放互斥。
                    tracing::error!("粘贴线程异常终止，任务 {fail_job} 标记为失败");
                    let (sent, remaining) = store::get_paste_job(&fail_db, &fail_job)
                        .map(|j| (j.sent, j.remaining_items))
                        .unwrap_or((0, Vec::new()));
                    let message = "粘贴线程异常终止（内部错误）；已发送项数与目标接收情况未知";
                    if let Err(e) = store::finish_paste_job(
                        &fail_db,
                        &fail_job,
                        "failed",
                        sent,
                        &remaining,
                        &[],
                        message,
                        false,
                    ) {
                        tracing::error!("线程 panic 后仍无法保存任务状态 {fail_job}: {e}");
                    }
                    if let Ok(mut guard) = fail_active.lock() {
                        if guard
                            .as_ref()
                            .map(|a| a.job_id == fail_job)
                            .unwrap_or(false)
                        {
                            *guard = None;
                        }
                    }
                    let _ = fail_app.emit(
                        "clipboard-paste",
                        serde_json::json!({
                            "jobId": fail_job,
                            "status": "failed",
                            "sent": sent,
                            "total": sent + remaining.len() as i64,
                            "pending": remaining.len(),
                            "message": message,
                        }),
                    );
                }
                // 线程收尾：清掉自己的句柄槽，避免留下已结束线程的句柄。
                worker_slot.clear(tid);
            });
        match spawned {
            Ok(handle) => {
                self.worker.register(handle.thread().id(), handle);
                // 登记完成后才放行工作线程。
                let _ = go_tx.send(());
            }
            Err(e) => {
                let mut guard = self.active.lock().unwrap_or_else(|x| x.into_inner());
                if guard.as_ref().map(|a| a.job_id == job_id).unwrap_or(false) {
                    *guard = None;
                }
                if let Err(finish_err) = store::finish_paste_job(
                    &self.db,
                    &job_id,
                    "failed",
                    sent,
                    &item_ids,
                    &[],
                    "无法创建粘贴线程，任务未开始",
                    false,
                ) {
                    tracing::error!("创建线程失败后仍无法保存任务状态 {job_id}: {finish_err}");
                }
                return Err(AppError::Io(e));
            }
        }
        Ok(report)
    }

    pub fn cancel(&self, job_id: &str) -> AppResult<()> {
        let guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_ref() {
            Some(a) if a.job_id == job_id => {
                a.cancel.store(true, Ordering::SeqCst);
                Ok(())
            }
            Some(_) => Err(AppError::Validation("该任务不是当前活动任务".into())),
            None => Err(AppError::NotFound("没有正在进行的粘贴任务".into())),
        }
    }

    pub fn cancel_all(&self) {
        if let Some(a) = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            a.cancel.store(true, Ordering::SeqCst);
        }
    }

    /// 是否有正在运行（或刚结束尚未登记清理）的粘贴工作线程。
    pub fn worker_running(&self) -> bool {
        self.worker.running()
    }

    /// 停止粘贴工作线程：取消当前任务，并在时限内等待线程真正收尾。
    ///
    /// 退出流程必须走这里：线程若在应用退出时仍在写剪贴板，
    /// 会留下「任务永远运行中」和「用户剪贴板被残留内容覆盖」两个问题。
    /// 返回 true 表示线程已在时限内结束。
    pub fn stop(&self, timeout: Duration) -> bool {
        self.cancel_all();
        let stopped = self.worker.wait(timeout);
        if !stopped {
            tracing::warn!(
                "粘贴工作线程未在 {}ms 内结束，放弃等待（进程退出时由系统回收）",
                timeout.as_millis()
            );
        }
        stopped
    }
}
