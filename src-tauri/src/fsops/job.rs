//! 任务句柄、快照与注册表。

use super::*;

pub fn is_terminal(status: &str) -> bool {
    matches!(status, "completed" | "partial" | "failed" | "cancelled")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobEntryResult {
    /// 展示名（不写完整路径，避免诊断/事件载荷泄露用户目录）。
    pub label: String,
    /// ok | failed | skipped | partial
    pub status: String,
    pub code: String,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobSnapshot {
    pub id: String,
    /// copy | move | rename | delete | delete_permanent | restore | purge | empty | compress | extract
    pub kind: String,
    /// pending | running | paused | cancelling | completed | partial | failed | cancelled
    pub status: String,
    pub total: usize,
    pub done: usize,
    pub ok: usize,
    pub failed: usize,
    /// 内容已落地但源未删除等「部分完成」条数。
    pub partial: usize,
    pub skipped: usize,
    /// queued | executing | verifying | done
    pub phase: String,
    pub cancelable: bool,
    pub cancel_requested: bool,
    /// 任务创建时间（含排队）。
    pub started_ms: i64,
    pub finished_ms: i64,
    /// 失败/跳过明细（有界）。
    pub failures: Vec<JobEntryResult>,
    pub message: Option<String>,
    /// 系统操作成功但索引写入失败的条数（已标记该卷需要重新对账）。
    pub index_pending: usize,
    /// 已处理字节数（只有需要读内容的阶段才有意义：哈希、复制；其余恒为 0）。
    ///
    /// 与 `done/total`（条目数）正交：大文件哈希时条目数长时间不变，只有字节数在动。
    pub bytes_done: u64,
    /// 本轮字节总量；0 表示本任务不提供字节进度。
    pub bytes_total: u64,
    /// Mixed conflict decisions require a fresh confirmation, not queue retry.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_requires_review: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_undo_delete: Option<bool>,
}

/// 原任务的重试派发归属。计划与逐项报告保持只读历史；派发回执单独锁定。
#[derive(Default)]
pub(crate) enum RetryDispatch {
    #[default]
    Available,
    Submitting,
    Dispatched(String),
}

pub(crate) enum RetryClaim<'a> {
    Submit(RetryPermit<'a>),
    Submitting,
    Dispatched(String),
}

/// 仅成功入队和明确未入队才能改变 Submitting；未知/中断时故意不释放，以免重复执行。
pub(crate) struct RetryPermit<'a> {
    state: &'a Mutex<RetryDispatch>,
}

impl RetryPermit<'_> {
    pub(crate) fn dispatched(self, child_id: String) {
        *self.state.lock().unwrap_or_else(|e| e.into_inner()) =
            RetryDispatch::Dispatched(child_id);
    }

    pub(crate) fn rejected_before_enqueue(self) {
        *self.state.lock().unwrap_or_else(|e| e.into_inner()) = RetryDispatch::Available;
    }
}

pub struct JobInner {
    pub(crate) snapshot: Mutex<JobSnapshot>,
    /// 完整路径只供按需 IPC 查询，不放入广播事件；最多 500 项，随任务历史淘汰。
    pub(crate) report: Mutex<Option<crate::file_workspace::FsOpReport>>,
    /// 完整归档产物仅供按需查询，不进入任务快照广播，随任务历史淘汰。
    pub(crate) archive_result: Mutex<Option<crate::file_workspace::archive::FsArchiveResult>>,
    pub(crate) delete_proofs: Mutex<Vec<super::undo_delete::DeleteProof>>,
    pub(crate) cancel: AtomicBool,
    pub(crate) executing_cancelable: bool,
    /// 运行中任务的协作式暂停标志；worker 在条目/批次边界等待恢复。
    pub(crate) paused: Mutex<bool>,
    pub(crate) pause_signal: Condvar,
    /// 仅工作篮的新文件回执，随作业历史释放，不放入快照或事件。
    pub(crate) created_files: Mutex<HashMap<String, String>>,
    /// 工作篮回填作业 ID 失败时保留进程内归属，直到注册表淘汰该终态作业。
    pub(crate) unattached_batch: std::sync::OnceLock<String>,
    /// 失败项重试计划；终态后仍保留，直到任务被注册表淘汰。
    pub(crate) retry_plan: Mutex<Option<RetryPlan>>,
    /// 与旧任务绑定的原子重试派发护栏；进程内只有一个被接受的子任务。
    pub(crate) retry_dispatch: Mutex<RetryDispatch>,
    /// 终态通知：让同步等待方（资源清理面板）不必轮询。
    pub(crate) finished: Mutex<bool>,
    pub(crate) finished_signal: Condvar,
}

#[derive(Clone)]
pub struct JobHandle {
    pub(crate) inner: Arc<JobInner>,
}

impl JobHandle {
    pub(crate) fn record_created_file(&self, entry: &crate::file_workspace::FsEntryReport) {
        if entry.status != "ok" {
            return;
        }
        if let Some(path) = &entry.target {
            if let Some(identity) =
                crate::file_workspace::transfer_identity(std::path::Path::new(path))
            {
                self.inner
                    .created_files
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(path.clone(), identity);
            }
        }
    }

    pub(crate) fn created_file_identity(&self, path: &str) -> Option<String> {
        self.inner
            .created_files
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(path)
            .cloned()
    }

    pub fn report(&self) -> Option<crate::file_workspace::FsOpReport> {
        self.inner
            .report
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn archive_result(&self) -> Option<crate::file_workspace::archive::FsArchiveResult> {
        self.inner
            .archive_result
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn set_retry_plan(&self, plan: Option<RetryPlan>) {
        *self
            .inner
            .retry_plan
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = plan;
    }

    pub fn retry_plan(&self) -> Option<RetryPlan> {
        self.inner
            .retry_plan
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub(crate) fn claim_retry_dispatch(&self) -> RetryClaim<'_> {
        let mut state = self.inner.retry_dispatch.lock().unwrap_or_else(|e| e.into_inner());
        match &*state {
            RetryDispatch::Available => {
                *state = RetryDispatch::Submitting;
                RetryClaim::Submit(RetryPermit { state: &self.inner.retry_dispatch })
            }
            RetryDispatch::Submitting => RetryClaim::Submitting,
            RetryDispatch::Dispatched(id) => RetryClaim::Dispatched(id.clone()),
        }
    }

    pub fn snapshot(&self) -> JobSnapshot {
        self.inner
            .snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn is_terminal(&self) -> bool {
        is_terminal(&self.snapshot().status)
    }

    pub(crate) fn update(&self, f: impl FnOnce(&mut JobSnapshot)) {
        let mut guard = self
            .inner
            .snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let was_terminal = is_terminal(&guard.status);
        f(&mut guard);
        if !was_terminal && is_terminal(&guard.status) {
            // 终态只通知一次；等待方（资源清理）由此与任务状态严格同步。
            let mut finished = self
                .inner
                .finished
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *finished = true;
            self.inner.finished_signal.notify_all();
        }
    }

    /// 等待任务到达终态；超时返回 false（任务可能仍在执行，绝不伪装完成）。
    pub fn wait_terminal(&self, timeout: std::time::Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        let mut finished = self
            .inner
            .finished
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        loop {
            if *finished {
                return true;
            }
            let now = std::time::Instant::now();
            if now >= deadline {
                return false;
            }
            let (guard, _) = self
                .inner
                .finished_signal
                .wait_timeout(finished, deadline - now)
                .unwrap_or_else(|e| e.into_inner());
            finished = guard;
        }
    }

    /// 请求取消。返回是否发生了变化（已终态、或执行期不可安全取消时返回 false）。
    ///
    /// - `pending`：还没有动磁盘，直接终止；
    /// - `running` 且 `cancelable`：进入 `cancelling`，由任务在批次边界停止；
    /// - `running` 且不可取消：拒绝并返回 false，UI 不显示假取消。
    pub fn cancel(&self) -> bool {
        let mut effective = false;
        let mut wake_paused = false;
        self.update(|s| {
            if is_terminal(&s.status) {
                return;
            }
            if (s.status == "running" || s.status == "paused") && !s.cancelable {
                return;
            }
            let first = !self.inner.cancel.swap(true, Ordering::SeqCst);
            s.cancel_requested = true;
            if !first {
                effective = false;
                return;
            }
            effective = true;
            // 暂停中的 worker 阻塞在 pause_signal 上：取消必须同时解除暂停，
            // 否则会等用户手动「继续」才真正停下（假取消）。
            let mut paused = self.inner.paused.lock().unwrap_or_else(|e| e.into_inner());
            if *paused {
                *paused = false;
                wake_paused = true;
            }
            if s.status == "pending" {
                s.status = "cancelled".into();
                s.phase = "done".into();
                s.cancelable = false;
                s.finished_ms = chrono::Utc::now().timestamp_millis();
                if s.kind == "empty" {
                    s.message = Some("清空在排队时取消，未执行删除".into());
                }
            } else {
                s.status = "cancelling".into();
                if s.kind == "empty" {
                    s.message = Some("已请求取消清空，等待当前卷结果；已删除的项目无法恢复".into());
                }
            }
        });
        if wake_paused {
            self.inner.pause_signal.notify_all();
        }
        effective
    }

    pub fn cancel_requested(&self) -> bool {
        self.inner.cancel.load(Ordering::Relaxed)
    }

    /// 暂停运行中的任务。返回是否发生变化：pending/已终态/不可取消的任务拒绝。
    ///
    /// 暂停是协作式的：worker 在当前条目/批次边界进入等待，已开始的单个文件操作
    /// 不会被打断（与取消的边界一致）。`pending` 任务不消费 worker，因此不提供暂停。
    pub fn pause(&self) -> bool {
        let mut changed = false;
        self.update(|s| {
            // 清空由独立的 Windows 子进程执行；阻塞父进程轮询并不能暂停删除。
            if s.kind == "empty" {
                return;
            }
            if s.status != "running" || !s.cancelable || self.cancel_requested() {
                return;
            }
            let mut paused = self.inner.paused.lock().unwrap_or_else(|e| e.into_inner());
            if *paused {
                return;
            }
            *paused = true;
            s.status = "paused".into();
            s.phase = "paused".into();
            changed = true;
        });
        changed
    }

    /// 恢复暂停中的任务；取消已请求时不复活。
    pub fn resume(&self) -> bool {
        let mut changed = false;
        self.update(|s| {
            if s.status != "paused" || self.cancel_requested() {
                return;
            }
            let mut paused = self.inner.paused.lock().unwrap_or_else(|e| e.into_inner());
            if !*paused {
                return;
            }
            *paused = false;
            s.status = "running".into();
            s.phase = "executing".into();
            changed = true;
        });
        if changed {
            self.inner.pause_signal.notify_all();
        }
        changed
    }

    /// worker 的条目/批次边界检查：取消立即返回 true；暂停则阻塞到继续或取消。
    ///
    /// 所有长任务的取消回调都应使用本方法，而不是直接读 `cancel_requested()`，
    /// 否则暂停只能停在任务最外层，用户会看到「已暂停但进度还在走」。
    pub fn should_stop(&self) -> bool {
        loop {
            if self.cancel_requested() {
                return true;
            }
            let mut paused = self.inner.paused.lock().unwrap_or_else(|e| e.into_inner());
            if !*paused {
                return false;
            }
            let (guard, _) = self
                .inner
                .pause_signal
                .wait_timeout(paused, std::time::Duration::from_millis(250))
                .unwrap_or_else(|e| e.into_inner());
            paused = guard;
        }
    }

    pub(crate) fn begin_running(&self, cancelable: bool) -> bool {
        let mut started = false;
        self.update(|s| {
            // 与 cancel 使用同一把快照锁裁决，取消已成功的 pending 任务不得复活。
            if s.status != "pending" || self.cancel_requested() {
                return;
            }
            s.status = "running".into();
            s.phase = "executing".into();
            s.cancelable = cancelable;
            started = true;
        });
        started
    }
}

/// 任务注册表（应用级单例）。只保留最近 [`MAX_HISTORY`] 个**终态**任务；
/// **运行中/排队中的任务永不淘汰**——否则 UI 会拿不到进度、也无法取消。
#[derive(Default)]
pub struct JobRegistry {
    jobs: Mutex<HashMap<String, JobHandle>>,
    order: Mutex<Vec<String>>,
}

impl JobRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub(crate) fn insert(&self, handle: JobHandle) -> String {
        let id = handle.snapshot().id.clone();
        let mut jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        let mut order = self.order.lock().unwrap_or_else(|e| e.into_inner());
        jobs.insert(id.clone(), handle);
        order.push(id.clone());
        while order.len() > 1 {
            let terminal = jobs.values().filter(|handle| handle.is_terminal()).count();
            if terminal <= MAX_HISTORY {
                break;
            }
            // 从最旧开始找第一个终态任务；运行中的直接跳过，绝不删除。
            let Some(position) = order.iter().position(|candidate| {
                jobs.get(candidate)
                    .map(JobHandle::is_terminal)
                    .unwrap_or(true)
            }) else {
                break;
            };
            let victim = order.remove(position);
            jobs.remove(&victim);
        }
        id
    }

    pub(crate) fn unattached_jobs(&self, batch_id: &str) -> Vec<JobHandle> {
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter(|job| {
                job.inner
                    .unattached_batch
                    .get()
                    .is_some_and(|owner| owner == batch_id)
            })
            .cloned()
            .collect()
    }

    pub fn get(&self, id: &str) -> Option<JobHandle> {
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
    }

    /// 快照列表：按创建时间倒序（最新的在前），同一时间用 id 稳定排序。
    pub fn snapshots(&self) -> Vec<JobSnapshot> {
        let mut list: Vec<JobSnapshot> = self
            .jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(JobHandle::snapshot)
            .collect();
        list.sort_by(|a, b| {
            b.started_ms
                .cmp(&a.started_ms)
                .then_with(|| a.id.cmp(&b.id))
        });
        list
    }
}
