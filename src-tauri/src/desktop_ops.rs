//! 桌面操作协调器（DesktopOperationCoordinator）：会抢夺桌面焦点的操作的
//! 进程内**唯一互斥权威**（2026-11-29 起，取代工作流引擎轮询恢复状态、
//! 场景槽与恢复槽各自为政的分散协调）。
//!
//! 参与者：工作流桌面步骤（open_app / open_url / open_path / enter_scene /
//! restore_workspace）、场景进入（直接进入与工作流步骤）、工作现场恢复。
//! **不参与者**：`create_task` 等不抢焦点的操作永不申请槽（不受桌面操作阻塞）；
//! 工作流「同时最多一个运行」由 engine 的 `ACTIVE` 槽独立约束，与本协调器正交。
//!
//! 嵌套与重入（调用链固定：工作流桌面步骤 → 场景进入 → 现场恢复）：
//! - 只有**当前最内层条目的持有线程**发起、且申请类型是合法子层时允许嵌套（压栈），
//!   因此工作流进入场景、场景内恢复现场不会重复获取自己已持有的锁（不死锁）；
//! - 同层重复申请（场景进入中再进场景、工作流步骤内再嵌工作流步骤）按冲突拒绝；
//! - 条目带唯一令牌，释放按令牌匹配；恢复 guard 随恢复闭包跨线程释放，迟到清理不清新槽。
//!
//! 冲突策略：
//! - 工作流桌面步骤：占用时**有界等待**（轮询申请，随时可被取消位打断），超时该步骤失败；
//! - 场景进入：占用时**立即拒绝**（可重试 Conflict），不排队、不取消、不驱逐在途进入；
//! - 恢复 vs 恢复：**替换**——转发取消给旧恢复并等待其退出（由调用方提供取消转发）；
//! - 恢复 vs 场景进入 / 工作流步骤：**立即拒绝**（恢复不抢占其他桌面操作）；
//! - 释放：guard RAII，正常 / 取消 / 失败 / panic（unwind）都生效。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::ThreadId;
use std::time::{Duration, Instant};

/// 工作流桌面步骤等待桌面空闲的上限（与原恢复轮询等待一致）。
pub const STEP_WAIT_TIMEOUT: Duration = Duration::from_secs(30);
/// 桌面协调轮询间隔。
const POLL: Duration = Duration::from_millis(150);

/// 一项桌面操作的身份。
#[derive(Debug, Clone)]
pub enum DesktopOp {
    /// 工作流的单个桌面步骤。
    WorkflowStep { run_id: String, label: String },
    /// 场景进入（直接进入或工作流步骤进入）。
    SceneEnter { scenario_id: String },
    /// 工作现场恢复。
    WorkspaceRestore {
        operation_id: String,
        snapshot_id: String,
    },
}

impl DesktopOp {
    /// 给错误文案与诊断日志的占用方描述。
    pub fn describe(&self) -> String {
        match self {
            DesktopOp::WorkflowStep { run_id, label } => {
                format!("工作流步骤（{label}，run {run_id}）")
            }
            DesktopOp::SceneEnter { scenario_id } => format!("场景进入（{scenario_id}）"),
            DesktopOp::WorkspaceRestore {
                operation_id,
                snapshot_id,
            } => {
                format!("工作现场恢复（{snapshot_id}，op {operation_id}）")
            }
        }
    }
}

/// 允许的嵌套父子关系（调用链：工作流桌面步骤 → 场景进入 → 现场恢复）。
fn allows_child(parent: &DesktopOp, child: &DesktopOp) -> bool {
    matches!(
        (parent, child),
        (DesktopOp::WorkflowStep { .. }, DesktopOp::SceneEnter { .. })
            | (
                DesktopOp::WorkflowStep { .. },
                DesktopOp::WorkspaceRestore { .. }
            )
            | (
                DesktopOp::SceneEnter { .. },
                DesktopOp::WorkspaceRestore { .. }
            )
    )
}

#[derive(Debug)]
struct Entry {
    token: u64,
    op: DesktopOp,
    thread: ThreadId,
    /// 场景进入的取消位（进入时创建；其他类型为 None）。
    cancel: Option<Arc<AtomicBool>>,
}

#[derive(Debug, Clone)]
pub struct DesktopBusy {
    /// 当前占用方描述（可用于错误文案）。
    pub holder: String,
    /// 当前占用方操作（需要结构化判定时使用，如「占用的也是场景进入」）。
    pub holder_op: Option<DesktopOp>,
}

/// 工作流桌面步骤等待结果。
#[derive(Debug)]
pub enum StepWait {
    Acquired(DesktopGuard),
    Cancelled,
    Busy(String),
}

#[derive(Debug)]
struct Inner {
    entries: Mutex<Vec<Entry>>,
    released: Condvar,
}

/// 可克隆（Arc 共享）；guard 持 Arc，可随恢复闭包跨线程释放。
#[derive(Clone)]
pub struct DesktopCoordinator {
    inner: Arc<Inner>,
}

impl Default for DesktopCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

static GLOBAL: OnceLock<DesktopCoordinator> = OnceLock::new();

/// 进程内全局协调器：engine / scenario / workspace 三处共用同一实例。
pub fn global() -> &'static DesktopCoordinator {
    GLOBAL.get_or_init(|| DesktopCoordinator {
        inner: Arc::new(Inner {
            entries: Mutex::new(Vec::new()),
            released: Condvar::new(),
        }),
    })
}

impl DesktopCoordinator {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Inner {
                entries: Mutex::new(Vec::new()),
                released: Condvar::new(),
            }),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<Entry>> {
        self.inner.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 快速申请（嵌套判定 + 冲突拒绝）。成功返回令牌。
    /// `cancel` 在**同一临界区**随条目入槽：避免「已入槽但取消位尚未注册」的窗口
    /// 让并发的取消请求返回 false 而丢失。
    fn try_begin(
        &self,
        op: DesktopOp,
        cancel: Option<Arc<AtomicBool>>,
    ) -> Result<u64, DesktopBusy> {
        let mut entries = self.lock();
        if let Some(last) = entries.last() {
            let same_thread = last.thread == std::thread::current().id();
            if !(same_thread && allows_child(&last.op, &op)) {
                return Err(DesktopBusy {
                    holder: last.op.describe(),
                    holder_op: Some(last.op.clone()),
                });
            }
        }
        let token = next_token();
        entries.push(Entry {
            token,
            op,
            thread: std::thread::current().id(),
            cancel,
        });
        Ok(token)
    }

    /// 场景进入：冲突立即拒绝；工作流步骤线程内为合法嵌套。
    /// 返回 guard 与本场景进入的取消位。
    pub fn begin_scene(
        &self,
        scenario_id: &str,
    ) -> Result<(DesktopGuard, Arc<AtomicBool>), DesktopBusy> {
        let cancel = Arc::new(AtomicBool::new(false));
        let token = self.try_begin(
            DesktopOp::SceneEnter {
                scenario_id: scenario_id.to_string(),
            },
            Some(cancel.clone()),
        )?;
        Ok((
            DesktopGuard {
                inner: self.inner.clone(),
                token,
            },
            cancel,
        ))
    }

    /// 工作流桌面步骤：占用时轮询等待（可取消，有界），超时返回 Busy。
    pub fn begin_step_wait(
        &self,
        run_id: &str,
        label: &str,
        cancel: &AtomicBool,
        timeout: Duration,
    ) -> StepWait {
        let op = || DesktopOp::WorkflowStep {
            run_id: run_id.to_string(),
            label: label.to_string(),
        };
        let deadline = Instant::now() + timeout;
        loop {
            match self.try_begin(op(), None) {
                Ok(token) => {
                    return StepWait::Acquired(DesktopGuard {
                        inner: self.inner.clone(),
                        token,
                    })
                }
                Err(busy) => {
                    if cancel.load(Ordering::Acquire) {
                        return StepWait::Cancelled;
                    }
                    if Instant::now() >= deadline {
                        return StepWait::Busy(busy.holder);
                    }
                    std::thread::sleep(POLL);
                }
            }
        }
    }

    /// 工作现场恢复：同类型在途时转发取消并等待替换（≤`wait`）；其他类型占用
    /// 立即拒绝；合法嵌套线程内直接进入。`cancel_previous` 收到旧恢复的 operation_id。
    pub fn begin_restore(
        &self,
        operation_id: &str,
        snapshot_id: &str,
        wait: Duration,
        cancel_previous: impl Fn(&str),
    ) -> Result<DesktopGuard, DesktopBusy> {
        let deadline = Instant::now() + wait;
        loop {
            match self.try_begin(
                DesktopOp::WorkspaceRestore {
                    operation_id: operation_id.to_string(),
                    snapshot_id: snapshot_id.to_string(),
                },
                None,
            ) {
                Ok(token) => {
                    return Ok(DesktopGuard {
                        inner: self.inner.clone(),
                        token,
                    })
                }
                Err(busy) => {
                    let root = {
                        let entries = self.lock();
                        entries.first().map(|e| match &e.op {
                            DesktopOp::WorkspaceRestore { operation_id, .. } => {
                                Some(operation_id.clone())
                            }
                            _ => None,
                        })
                    };
                    match root.flatten() {
                        // 根条目也是恢复：按「替换」转发取消并等待其退出（保留旧门禁语义）。
                        Some(old_op) if Instant::now() < deadline => {
                            cancel_previous(&old_op);
                            std::thread::sleep(Duration::from_millis(50));
                        }
                        _ => return Err(busy),
                    }
                }
            }
        }
    }

    /// 请求取消指定场景的在途进入（含工作流步骤内的进入条目）；幂等，未在途返回 false。
    pub fn request_scene_cancel(&self, scenario_id: &str) -> bool {
        let entries = self.lock();
        let target = entries.iter().rev().find(
            |e| matches!(&e.op, DesktopOp::SceneEnter { scenario_id: id } if id == scenario_id),
        );
        match target {
            Some(entry) => {
                if let Some(cancel) = &entry.cancel {
                    cancel.store(true, Ordering::Release);
                    true
                } else {
                    false
                }
            }
            None => false,
        }
    }

    /// 指定场景当前是否有在途进入（含嵌套）。
    pub fn scene_in_flight(&self, scenario_id: &str) -> bool {
        let entries = self.lock();
        entries.iter().any(
            |e| matches!(&e.op, DesktopOp::SceneEnter { scenario_id: id } if id == scenario_id),
        )
    }

    /// 最内层的场景进入 id（None = 没有任何场景在途；工作流 / 恢复占用不算）。
    pub fn topmost_scene(&self) -> Option<String> {
        let entries = self.lock();
        entries.iter().rev().find_map(|e| match &e.op {
            DesktopOp::SceneEnter { scenario_id } => Some(scenario_id.clone()),
            _ => None,
        })
    }

    /// 有界等待指定场景的进入退出（删除守卫用）；true = 此刻该场景已无在途进入。
    pub fn wait_scene_exit(&self, scenario_id: &str, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            if !self.scene_in_flight(scenario_id) {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            // 条目退出不会唤醒本等待者（轮询足够：删除守卫预算仅 2s）。
            std::thread::sleep(Duration::from_millis(30));
        }
    }

    /// 当前占用方描述（None = 空闲）；诊断与测试用。
    pub fn holder(&self) -> Option<String> {
        let entries = self.lock();
        entries.last().map(|e| e.op.describe())
    }

    /// 释放令牌：按令牌从条目栈移除（guard 可能跨线程 drop，严格 LIFO 不可保证，
    /// 按令牌移除保持正确性）；栈清空时唤醒等待者。
    fn release(&self, token: u64) {
        let mut entries = self.lock();
        if let Some(pos) = entries.iter().position(|e| e.token == token) {
            entries.remove(pos);
            if entries.is_empty() {
                self.inner.released.notify_all();
            }
        }
    }
}

fn next_token() -> u64 {
    use std::sync::atomic::AtomicU64;
    static TOKEN: AtomicU64 = AtomicU64::new(1);
    TOKEN.fetch_add(1, Ordering::Relaxed)
}

/// 持槽 guard：drop 按令牌释放；正常 / 取消 / 失败 / panic（unwind）都生效。
#[derive(Debug)]
pub struct DesktopGuard {
    inner: Arc<Inner>,
    token: u64,
}

impl Drop for DesktopGuard {
    fn drop(&mut self) {
        let coordinator = DesktopCoordinator {
            inner: self.inner.clone(),
        };
        coordinator.release(self.token);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn step(run: &str) -> DesktopOp {
        DesktopOp::WorkflowStep {
            run_id: run.into(),
            label: "open_app".into(),
        }
    }

    #[test]
    fn free_slot_admits_any_kind_and_guard_releases() {
        let c = DesktopCoordinator::new();
        let g = c.begin_scene("s1").unwrap();
        assert!(c.holder().is_some());
        drop(g);
        assert_eq!(c.holder(), None);
        let _g = c
            .begin_restore("op1", "snap", Duration::from_millis(10), |_| {})
            .unwrap();
        assert!(c.holder().unwrap().starts_with("工作现场恢复"));
    }

    #[test]
    fn same_kind_and_sibling_conflicts_across_threads() {
        let c = Arc::new(DesktopCoordinator::new());
        let _g = c.begin_scene("s1").unwrap();
        // 同层重复：场景进入中再进场景 → 拒绝
        assert!(c.begin_scene("s2").is_err());
        // 合法子层：场景进入线程内嵌套恢复 → 允许
        let _nested = c
            .begin_restore("op-nested", "snap", Duration::from_millis(10), |_| {})
            .unwrap();
        // 工作流步骤不是任何条目的子层，跨线程申请 → 冲突
        let c2 = c.clone();
        let waiter = std::thread::spawn(move || {
            c2.begin_step_wait(
                "r1",
                "open_app",
                &AtomicBool::new(false),
                Duration::from_millis(80),
            )
        });
        match waiter.join().unwrap() {
            StepWait::Busy(_) => {}
            other => panic!("跨线程申请必须冲突: {other:?}"),
        }
    }

    #[test]
    fn step_wait_waits_then_busy_and_cancels_early() {
        let c = Arc::new(DesktopCoordinator::new());
        let _g = c.begin_scene("s1").unwrap();
        let c2 = c.clone();
        // 等待超时 → Busy
        let started = Instant::now();
        match c2.begin_step_wait(
            "r1",
            "open_app",
            &AtomicBool::new(false),
            Duration::from_millis(120),
        ) {
            StepWait::Busy(holder) => assert!(holder.contains("场景进入")),
            other => panic!("应超时 Busy: {other:?}"),
        }
        assert!(started.elapsed() >= Duration::from_millis(100));
        // 取消位立即打断等待
        let cancel = AtomicBool::new(true);
        let c3 = c.clone();
        match c3.begin_step_wait("r1", "open_app", &cancel, Duration::from_secs(5)) {
            StepWait::Cancelled => {}
            other => panic!("取消位应立即打断: {other:?}"),
        }
    }

    #[test]
    fn step_wait_acquires_after_release() {
        let c = Arc::new(DesktopCoordinator::new());
        let g = c.begin_scene("s1").unwrap();
        let c2 = c.clone();
        let waiter = std::thread::spawn(move || {
            c2.begin_step_wait(
                "r1",
                "open_path",
                &AtomicBool::new(false),
                Duration::from_secs(2),
            )
        });
        std::thread::sleep(Duration::from_millis(100));
        drop(g);
        match waiter.join().unwrap() {
            StepWait::Acquired(guard) => drop(guard),
            other => panic!("释放后应能申请: {other:?}"),
        }
        assert_eq!(c.holder(), None);
    }

    #[test]
    fn nested_chain_workflow_scene_restore_does_not_deadlock() {
        // 模拟工作流线程：步骤 → 场景进入 → 恢复 全链嵌套，各层同线程。
        let c = DesktopCoordinator::new();
        let step_guard = match c.begin_step_wait(
            "r1",
            "enter_scene",
            &AtomicBool::new(false),
            Duration::from_secs(1),
        ) {
            StepWait::Acquired(g) => g,
            other => panic!("{other:?}"),
        };
        let (scene_guard, _cancel) = c.begin_scene("s1").unwrap();
        let restore_guard = c
            .begin_restore("op-1", "snap", Duration::from_millis(10), |_| {})
            .unwrap();
        // 释放顺序按真实调用链：恢复（可能跨线程）→ 场景 → 步骤。
        drop(restore_guard);
        drop(scene_guard);
        drop(step_guard);
        assert_eq!(c.holder(), None, "全部释放后槽必须空闲");
    }

    #[test]
    fn restore_replaces_previous_restore_and_rejects_other_kinds() {
        let c = Arc::new(DesktopCoordinator::new());
        let cancelled = Arc::new(AtomicBool::new(false));
        let cancelled2 = cancelled.clone();
        let g = c
            .begin_restore("op-1", "snap-a", Duration::from_millis(10), move |op| {
                assert_eq!(op, "op-1");
                cancelled2.store(true, Ordering::Release);
            })
            .unwrap();
        // 不同快照的新恢复：经调用方转发取消 + 等待旧退出。
        let c2 = c.clone();
        let cancelled_fwd = cancelled.clone();
        let waiter = std::thread::spawn(move || {
            c2.begin_restore("op-2", "snap-b", Duration::from_secs(2), move |op| {
                assert_eq!(op, "op-1");
                cancelled_fwd.store(true, Ordering::Release);
            })
        });
        std::thread::sleep(Duration::from_millis(80));
        assert!(cancelled.load(Ordering::Acquire), "新恢复必须先取消旧恢复");
        drop(g);
        assert!(waiter.join().unwrap().is_ok());

        // 场景进入占用时，其他线程的恢复立即拒绝（恢复不抢占其他桌面操作）。
        let (scene_guard, _) = c.begin_scene("s2").unwrap();
        let c3 = c.clone();
        let err = std::thread::spawn(move || {
            c3.begin_restore("op-3", "snap-c", Duration::from_millis(60), |_| {})
        })
        .join()
        .unwrap()
        .unwrap_err();
        assert!(err.holder.contains("场景进入"));
        drop(scene_guard);
    }

    #[test]
    fn guard_released_after_panic_unwind() {
        let c = DesktopCoordinator::new();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = c.begin_scene("s1").unwrap();
            panic!("模拟 panic");
        }));
        assert!(result.is_err());
        assert_eq!(c.holder(), None, "panic unwind 必须释放槽");
    }

    #[test]
    fn scene_cancel_and_wait_exit_target_the_right_scene() {
        let c = DesktopCoordinator::new();
        assert!(!c.request_scene_cancel("s1"), "空闲时取消返回 false");
        let (g, cancel) = c.begin_scene("s1").unwrap();
        assert!(!c.request_scene_cancel("s2"), "不得误伤其他场景");
        assert!(c.request_scene_cancel("s1"));
        assert!(cancel.load(Ordering::Acquire));
        assert!(
            !c.wait_scene_exit("s1", Duration::from_millis(60)),
            "在途期间等待超时"
        );
        drop(g);
        assert!(
            c.wait_scene_exit("s1", Duration::from_millis(200)),
            "退出后等待成功"
        );
    }
}
