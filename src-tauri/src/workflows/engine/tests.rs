//! 引擎测试：用假执行器 / 假事件出口驱动 [`run_engine`]，覆盖顺序、失败策略、
//! 暂停 / 取消、停用步骤、桌面互斥、槽互斥与 panic 隔离。不依赖 AppHandle。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::*;
use crate::db::Db;
use crate::desktop_ops::{DesktopCoordinator, StepWait};
use crate::error::AppError;
use crate::workflows::store;
use crate::workflows::{OnError, StepInput, StepParams, WorkflowInput};

// ── 测试基建 ────────────────────────────────────────────────

fn temp_db(tag: &str) -> Db {
    let dir = std::env::temp_dir().join(format!("td-wf-eng-{}-{}", tag, uuid::Uuid::new_v4()));
    Db::open(&dir.join("t.db")).expect("打开测试库失败")
}

#[derive(Clone, Default)]
struct FakeSink {
    events: Arc<Mutex<Vec<serde_json::Value>>>,
}

impl FakeSink {
    fn count(&self) -> usize {
        self.events.lock().unwrap().len()
    }
}

impl RunEventSink for FakeSink {
    fn emit(&self, payload: serde_json::Value) {
        self.events.lock().unwrap().push(payload);
    }
}

type Outcome = Result<serde_json::Value, String>;

/// 假执行器：记录调用序；按「第 N 次调用」脚本化失败 / panic（同类型多步骤可分别控制），
/// 并可在执行时注入动作（取消 / 暂停）。脚本读取不在 panic 传播路径上持锁，避免毒化。
struct FakeExecutor {
    calls: Arc<Mutex<Vec<String>>>,
    fail_calls: Mutex<std::collections::HashSet<usize>>,
    fail_reason: Mutex<String>,
    panic_calls: Mutex<std::collections::HashSet<usize>>,
    /// 第 n 次调用（1 起）返回自定义成功值（如带 outcome 的场景回执）。
    value_calls: Mutex<std::collections::HashMap<usize, serde_json::Value>>,
    hooks: Mutex<std::collections::HashMap<String, Box<dyn Fn(&StepExecContext<'_>) + Send>>>,
}

impl FakeExecutor {
    fn new() -> Self {
        Self {
            calls: Arc::new(Mutex::new(Vec::new())),
            fail_calls: Mutex::new(std::collections::HashSet::new()),
            fail_reason: Mutex::new("模拟失败".to_string()),
            panic_calls: Mutex::new(std::collections::HashSet::new()),
            value_calls: Mutex::new(std::collections::HashMap::new()),
            hooks: Mutex::new(std::collections::HashMap::new()),
        }
    }

    /// 调用记录句柄（执行器被移动后仍可断言）。
    fn calls_handle(&self) -> Arc<Mutex<Vec<String>>> {
        self.calls.clone()
    }

    /// 第 n 次调用（1 起）返回失败。
    fn fail_nth(mut self, n: usize, reason: &str) -> Self {
        self.fail_calls.lock().unwrap().insert(n);
        *self.fail_reason.lock().unwrap() = reason.to_string();
        self
    }

    /// 第 n 次调用（1 起）模拟 panic。
    fn panic_nth(mut self, n: usize) -> Self {
        self.panic_calls.lock().unwrap().insert(n);
        self
    }

    /// 第 n 次调用（1 起）返回自定义成功值。
    fn value_nth(self, n: usize, v: serde_json::Value) -> Self {
        self.value_calls.lock().unwrap().insert(n, v);
        self
    }

    fn hook(mut self, step_type: &str, f: impl Fn(&StepExecContext<'_>) + Send + 'static) -> Self {
        self.hooks
            .lock()
            .unwrap()
            .insert(step_type.to_string(), Box::new(f));
        self
    }
}

impl StepExecutor for FakeExecutor {
    fn execute(&self, ctx: &StepExecContext<'_>) -> Outcome {
        let call_no = {
            let mut calls = self.calls.lock().unwrap_or_else(|e| e.into_inner());
            calls.push(ctx.step.step_type.clone());
            calls.len()
        };
        if let Some(hook) = self
            .hooks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&ctx.step.step_type)
        {
            hook(ctx);
        }
        if self
            .panic_calls
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(&call_no)
        {
            panic!("模拟执行器 panic");
        }
        if let Some(v) = self
            .value_calls
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&call_no)
        {
            return Ok(v.clone());
        }
        if self
            .fail_calls
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(&call_no)
        {
            return Err(self
                .fail_reason
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone());
        }
        Ok(serde_json::json!({"summary": format!("{} 完成", ctx.step.step_type)}))
    }
}

fn task_step(title: &str) -> StepInput {
    StepInput {
        id: uuid::Uuid::new_v4().to_string(),
        step_type: "create_task".into(),
        params: StepParams {
            title: title.into(),
            ..Default::default()
        },
        enabled: true,
        on_error: "stop".into(),
    }
}

fn nav_step(db: &Db, target_type: &str, step_type: &str) -> StepInput {
    let id = format!("tgt-{}-{}", target_type, uuid::Uuid::new_v4().simple());
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO navigation_targets (id, display_name, target_type, created_at, updated_at)
             VALUES (?1, ?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
            rusqlite::params![id, target_type],
        )
        .map_err(AppError::from)
    })
    .unwrap();
    StepInput {
        id: uuid::Uuid::new_v4().to_string(),
        step_type: step_type.into(),
        params: StepParams {
            target_id: id,
            ..Default::default()
        },
        enabled: true,
        on_error: "stop".into(),
    }
}

/// 建工作流 + 步骤，返回 (workflow_id, 有序 step rows)。
fn setup(db: &Db, name: &str, steps: Vec<StepInput>) -> (String, Vec<WorkflowStepRow>) {
    let wf = store::create_workflow(
        db,
        WorkflowInput {
            name: name.into(),
            description: String::new(),
            steps,
        },
    )
    .unwrap();
    let rows = store::list_steps(db, &wf.id).unwrap();
    (wf.id, rows)
}

fn wait_for(timeout: Duration, pred: impl Fn() -> bool) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    while std::time::Instant::now() < deadline {
        if pred() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    pred()
}

fn run_status(db: &Db, run_id: &str) -> String {
    store::get_run(db, run_id).unwrap().run.status
}

fn run_steps(db: &Db, run_id: &str) -> Vec<crate::workflows::WorkflowRunStepRow> {
    store::get_run(db, run_id).unwrap().steps
}

// ── 顺序与终态 ──────────────────────────────────────────────

#[test]
fn executes_in_order_and_completes() {
    let db = Arc::new(temp_db("order"));
    let (wf_id, steps) = setup(
        &db,
        "w",
        vec![task_step("a"), task_step("b"), task_step("c")],
    );
    let run = store::create_run(&db, &wf_id, "w", &steps).unwrap();
    let executor = Box::new(FakeExecutor::new());
    let sink = FakeSink::default();
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(sink.clone()),
        executor,
        run.run_id.clone(),
        wf_id.clone(),
        steps,
        Arc::new(RunControl::new()),
    );
    assert_eq!(run_status(&db, &run.run_id), "completed");
    let rs = run_steps(&db, &run.run_id);
    assert!(rs.iter().all(|s| s.status == "succeeded"));
    assert!(rs
        .iter()
        .all(|s| s.finished_at.is_some() && s.started_at.is_some()));
    assert!(
        rs.iter().all(|s| !s.operation_id.is_empty()),
        "操作 ID 必须在副作用前落库"
    );
    let run_row = store::get_run(&db, &run.run_id).unwrap().run;
    assert_eq!(run_row.completed_steps, 3);
    assert_eq!(run_row.total_steps, 3);
    assert!(run_row.finished_at.is_some());
    assert!(
        sink.count() >= 4,
        "至少：开始 + 每步 + 收尾，实际 {}",
        sink.count()
    );
}

#[test]
fn failure_with_stop_policy_cancels_rest() {
    let db = Arc::new(temp_db("stop"));
    let (wf_id, steps) = setup(
        &db,
        "w",
        vec![task_step("a"), task_step("b"), task_step("c")],
    );
    let run = store::create_run(&db, &wf_id, "w", &steps).unwrap();
    let executor = Box::new(FakeExecutor::new().fail_nth(2, "任务标题非法"));
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run.run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    // 第一步成功后第二步失败（stop）→ 第三步 cancelled
    let rs = run_steps(&db, &run.run_id);
    assert_eq!(rs[0].status, "succeeded");
    assert_eq!(rs[1].status, "failed");
    assert_eq!(rs[1].detail, "任务标题非法");
    assert_eq!(rs[2].status, "cancelled");
    assert_eq!(run_status(&db, &run.run_id), "failed");
    let run_row = store::get_run(&db, &run.run_id).unwrap().run;
    assert_eq!(run_row.error.as_deref(), Some("任务标题非法"));
}

#[test]
fn failure_with_continue_policy_finishes_run() {
    let db = Arc::new(temp_db("continue"));
    let (wf_id, mut steps) = setup(
        &db,
        "w",
        vec![task_step("a"), task_step("b"), task_step("c")],
    );
    steps[1].on_error = OnError::Continue.as_str().to_string();
    let run = store::create_run(&db, &wf_id, "w", &steps).unwrap();
    let executor = Box::new(FakeExecutor::new().fail_nth(2, "失败步骤"));
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run.run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run.run_id);
    assert_eq!(rs[0].status, "succeeded");
    assert_eq!(rs[1].status, "failed");
    assert_eq!(rs[2].status, "succeeded", "continue 策略应继续执行后续步骤");
    assert_eq!(
        run_status(&db, &run.run_id),
        "completed",
        "失败继续后整体视为完成（失败明细在步骤回执里）"
    );
    assert_eq!(
        store::get_run(&db, &run.run_id)
            .unwrap()
            .run
            .completed_steps,
        3
    );
}

#[test]
fn disabled_steps_are_skipped() {
    let db = Arc::new(temp_db("skip"));
    let (wf_id, mut steps) = setup(&db, "w", vec![task_step("a"), task_step("b")]);
    steps[0].enabled = false;
    let run = store::create_run(&db, &wf_id, "w", &steps).unwrap();
    let executor = Box::new(FakeExecutor::new());
    let calls = executor.calls_handle();
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run.run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    assert_eq!(run_status(&db, &run.run_id), "completed");
    let rs = run_steps(&db, &run.run_id);
    assert_eq!(rs[0].status, "skipped");
    assert_eq!(rs[0].detail, "步骤已停用");
    assert_eq!(rs[1].status, "succeeded");
    assert_eq!(calls.lock().unwrap().len(), 1, "停用步骤不得执行");
}

// ── 暂停 / 取消 ─────────────────────────────────────────────

#[test]
fn pause_blocks_until_resume_then_finishes() {
    let db = Arc::new(temp_db("pause"));
    let (wf_id, steps) = setup(&db, "w", vec![task_step("a"), task_step("b")]);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    let control = Arc::new(RunControl::new());
    let control2 = control.clone();
    // 第一步执行时请求暂停：引擎应在安全边界（下一步开始前）停下
    let executor =
        Box::new(FakeExecutor::new().hook("create_task", move |_ctx| control2.set_paused(true)));
    let handle = std::thread::spawn({
        let db = db.clone();
        let run_id = run_id.clone();
        let wf_id = wf_id.clone();
        let control = control.clone();
        move || {
            run_engine(
                &DesktopCoordinator::new(),
                Duration::from_millis(120),
                db,
                Box::new(FakeSink::default()),
                executor,
                run_id,
                wf_id,
                steps,
                control,
            );
        }
    });
    assert!(
        wait_for(Duration::from_secs(5), || run_status(&db, &run_id)
            == "paused"),
        "引擎应在安全边界进入 paused"
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "succeeded");
    assert_eq!(rs[1].status, "pending", "暂停期间不得推进后续步骤");
    // 恢复 → 跑完
    control.set_paused(false);
    assert!(
        wait_for(Duration::from_secs(5), || run_status(&db, &run_id)
            == "completed"),
        "恢复后应完成"
    );
    handle.join().unwrap();
    assert_eq!(run_steps(&db, &run_id)[1].status, "succeeded");
}

#[test]
fn cancel_prevents_subsequent_steps() {
    let db = Arc::new(temp_db("cancel"));
    let (wf_id, steps) = setup(
        &db,
        "w",
        vec![task_step("a"), task_step("b"), task_step("c")],
    );
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    let control = Arc::new(RunControl::new());
    let control2 = control.clone();
    // 已有一步成功后，在下一步执行中请求取消：该步不可中断（如实完成），后续不得开始
    let executor = Box::new(FakeExecutor::new().hook("create_task", move |ctx| {
        let done = ctx
            .db
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM workflow_run_steps WHERE status = 'succeeded'",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(AppError::from)
            })
            .unwrap_or(0);
        if done >= 1 {
            control2.cancel();
        }
    }));
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run_id.clone(),
        wf_id,
        steps,
        control,
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "succeeded");
    assert_eq!(rs[1].status, "succeeded", "取消时已在执行的步骤如实完成");
    assert_eq!(rs[2].status, "cancelled", "后续步骤不得开始");
    assert_eq!(
        run_status(&db, &run_id),
        "cancelled",
        "用户取消 → cancelled"
    );
}

#[test]
fn cancelled_long_running_step_is_recorded_as_cancelled() {
    let db = Arc::new(temp_db("cancel-current-step"));
    let (wf_id, steps) = setup(&db, "w", vec![task_step("a")]);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    let control = Arc::new(RunControl::new());
    let control2 = control.clone();
    let executor = Box::new(
        FakeExecutor::new()
            .hook("create_task", move |_| control2.cancel())
            .fail_nth(1, "场景进入已取消"),
    );
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run_id.clone(),
        wf_id,
        steps,
        control,
    );
    assert_eq!(run_steps(&db, &run_id)[0].status, "cancelled");
    assert_eq!(run_status(&db, &run_id), "cancelled");
}

// ── 桌面互斥 ────────────────────────────────────────────────

#[test]
fn desktop_wait_reports_busy_on_timeout() {
    let control = Arc::new(RunControl::new());
    let desktop = DesktopCoordinator::new();
    let _busy = desktop.begin_scene("scene-busy").unwrap(); // 注入：桌面始终繁忙
    let result = desktop.begin_step_wait(
        "run-x",
        "open_app",
        control.cancel_flag(),
        Duration::from_millis(60),
    );
    assert!(matches!(result, StepWait::Busy(_)));
}

#[test]
fn desktop_wait_is_cancellable() {
    let control = Arc::new(RunControl::new());
    let desktop = Arc::new(DesktopCoordinator::new());
    let _busy = desktop.begin_scene("scene-busy").unwrap(); // 永远繁忙
    let handle = std::thread::spawn({
        let control = control.clone();
        let desktop = desktop.clone();
        move || {
            desktop.begin_step_wait(
                "run-x",
                "open_app",
                control.cancel_flag(),
                Duration::from_secs(30),
            )
        }
    });
    std::thread::sleep(Duration::from_millis(50));
    control.cancel();
    let result = handle.join().unwrap();
    assert!(
        matches!(result, StepWait::Cancelled),
        "取消位必须立即打断等待"
    );
}

#[test]
fn desktop_free_when_no_restore_running() {
    // 测试环境中工作现场恢复未运行 → 真实 restore_status 返回 Free → 步骤正常执行
    let db = Arc::new(temp_db("free"));
    let (wf_id, steps) = setup(
        &db,
        "w",
        vec![nav_step(&db, "url", "open_url"), task_step("t")],
    );
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(FakeExecutor::new()),
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "succeeded", "无恢复运行时桌面空闲 → 正常执行");
    assert_eq!(run_status(&db, &run_id), "completed");
}

// ── 全局槽（双击运行幂等）──────────────────────────────────

/// 进程内全局槽是真实单例：两个用例必须串行，否则并行测试互相看到对方的槽。
static SLOT_TEST_LOCK: Mutex<()> = Mutex::new(());

#[test]
fn slot_is_exclusive_and_stale_release_ignores_newcomer() {
    let _serial = SLOT_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let control = Arc::new(RunControl::new());
    {
        let mut slot = active_slot().lock().unwrap_or_else(|e| e.into_inner());
        *slot = Some(ActiveRun {
            run_id: "run-1".into(),
            workflow_id: "wf-1".into(),
            control: control.clone(),
        });
    }
    assert!(active_run().is_some());
    // 迟到的清理不得释放新槽
    release_active("run-old");
    assert!(active_run().is_some(), "旧 run_id 不得释放新槽");
    // 本人释放
    release_active("run-1");
    assert!(active_run().is_none());
}

#[test]
fn slot_guard_releases_on_panic() {
    let _serial = SLOT_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // 引擎线程无论正常结束、取消、失败还是 panic，槽 guard 都必须释放（RAII）
    let handle = std::thread::spawn(|| {
        let _slot = ActiveSlotGuard {
            run_id: "run-panic".into(),
        };
        panic!("模拟引擎线程异常退出");
    });
    assert!(handle.join().is_err(), "线程应带 panic 退出");
    assert!(active_run().is_none(), "panic 后 guard drop 必须释放槽");
}

// ── panic 隔离 ──────────────────────────────────────────────

#[test]
fn executor_panic_isolated_as_step_failure() {
    let db = Arc::new(temp_db("panic"));
    let (wf_id, mut steps) = setup(&db, "w", vec![task_step("boom"), task_step("ok")]);
    steps[0].on_error = OnError::Continue.as_str().to_string();
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(FakeExecutor::new().panic_nth(1)),
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "failed");
    assert!(rs[0].detail.contains("执行器异常退出"), "{}", rs[0].detail);
    assert_eq!(rs[1].status, "succeeded", "后续步骤继续");
    assert_eq!(run_status(&db, &run_id), "completed");
}

// ── 回执链路 ────────────────────────────────────────────────

#[test]
fn create_task_step_writes_receipt_and_operation_id() {
    let db = Arc::new(temp_db("task-op"));
    let (wf_id, steps) = setup(&db, "w", vec![task_step("来自工作流的任务")]);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(FakeExecutor::new()),
        run_id.clone(),
        wf_id,
        steps.clone(),
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "succeeded");
    let result: serde_json::Value = serde_json::from_str(rs[0].result.as_deref().unwrap()).unwrap();
    assert_eq!(result["summary"], "create_task 完成");
    // 假执行器不真建任务；真建任务由 LiveExecutor 覆盖（需 AppHandle，真机验收）。
    // 这里验证回执与 operation_id 链路完整：
    assert!(!rs[0].operation_id.is_empty());
    assert_eq!(steps.len(), 1);
}

#[test]
fn run_control_wait_is_cancel_aware() {
    let control = Arc::new(RunControl::new());
    control.set_paused(true);
    let c2 = control.clone();
    let handle = std::thread::spawn(move || {
        c2.wait_while_paused();
    });
    std::thread::sleep(Duration::from_millis(50));
    control.cancel();
    handle.join().unwrap();
}

// ── 场景回执 outcome 判定（enter_scene 逐项明细，2026-11-08） ─────────

fn scene_receipt_value(outcome: &str) -> serde_json::Value {
    serde_json::json!({
        "summary": format!("场景「晨间」已部分完成（outcome={outcome}）"),
        "scene_id": "sid",
        "scene_name": "晨间",
        "total": 3,
        "processed": 2,
        "cancelled": outcome == "cancelled",
        "timed_out": false,
        "outcome": outcome,
        "items": [
            {"index": 1, "kind": "app", "label": "记事本", "status": "ok", "detail": null},
            {"index": 2, "kind": "folder", "label": "C:\\不存在", "status": "failed", "detail": "目录不存在"}
        ],
    })
}

fn run_with_first_value(outcome: &str, on_error: &str) -> (Arc<Db>, String, Vec<WorkflowStepRow>) {
    let db = Arc::new(temp_db("scene-outcome"));
    let (wf_id, mut steps) = setup(&db, "w", vec![task_step("a"), task_step("b")]);
    steps[0].on_error = on_error.to_string();
    let run = store::create_run(&db, &wf_id, "w", &steps).unwrap();
    let executor = Box::new(FakeExecutor::new().value_nth(1, scene_receipt_value(outcome)));
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run.run_id.clone(),
        wf_id.clone(),
        steps.clone(),
        Arc::new(RunControl::new()),
    );
    (db, run.run_id, steps)
}

#[test]
fn scene_outcome_partial_fails_step_but_keeps_receipt() {
    let (db, run_id, _) = run_with_first_value("partial", "stop");
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "failed", "partial 回执按失败落库");
    assert_eq!(rs[0].detail, "场景「晨间」已部分完成（outcome=partial）");
    let result: serde_json::Value = serde_json::from_str(rs[0].result.as_deref().unwrap()).unwrap();
    assert_eq!(result["outcome"], "partial", "失败也必须保留逐项回执");
    assert_eq!(result["items"].as_array().unwrap().len(), 2);
    assert_eq!(rs[1].status, "cancelled", "stop 策略取消后续步骤");
    assert_eq!(run_status(&db, &run_id), "failed");
}

#[test]
fn scene_outcome_partial_with_continue_keeps_running() {
    let (db, run_id, _) = run_with_first_value("partial", "continue");
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "failed");
    assert!(rs[0].result.is_some(), "continue 下回执同样保留");
    assert_eq!(rs[1].status, "succeeded", "continue 策略继续执行后续步骤");
    assert_eq!(run_status(&db, &run_id), "completed");
}

#[test]
fn scene_outcome_cancelled_stops_run_and_keeps_receipt() {
    let (db, run_id, _) = run_with_first_value("cancelled", "continue");
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "cancelled");
    assert_eq!(rs[0].detail, "场景「晨间」已部分完成（outcome=cancelled）");
    let result: serde_json::Value = serde_json::from_str(rs[0].result.as_deref().unwrap()).unwrap();
    assert_eq!(result["outcome"], "cancelled", "取消回执保留已处理项");
    assert_eq!(rs[1].status, "cancelled");
    assert_eq!(run_status(&db, &run_id), "cancelled");
}

#[test]
fn scene_receipt_without_outcome_uses_legacy_success_branch() {
    // 无 outcome 字段的回执（旧执行器/其他步骤类型）完全走原成功分支。
    let db = Arc::new(temp_db("scene-legacy"));
    let (wf_id, steps) = setup(&db, "w", vec![task_step("a")]);
    let run = store::create_run(&db, &wf_id, "w", &steps).unwrap();
    let executor = Box::new(
        FakeExecutor::new().value_nth(
            1,
            serde_json::json!({"summary": "旧结构", "items": [{"index": 1, "kind": "app", "status": "ok"}]}),
        ),
    );
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run.run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run.run_id);
    assert_eq!(rs[0].status, "succeeded");
    assert_eq!(rs[0].detail, "旧结构");
    assert_eq!(run_status(&db, &run.run_id), "completed");
}

// ── 桌面操作协调：6 类跨模块并发（2026-11-29）───────────────
// 协调器单元测试另见 desktop_ops::tests；本节验证引擎与协调器的跨模块集成。

/// 1. 场景进入期间启动工作流：工作流桌面步骤有界等待 → 超时失败；非桌面步骤照常执行。
#[test]
fn scene_enter_blocks_workflow_desktop_step() {
    let db = Arc::new(temp_db("coord-scene-busy"));
    let (wf_id, steps) = setup(
        &db,
        "w",
        vec![task_step("先建任务"), nav_step(&db, "url", "open_url")],
    );
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    let desktop = DesktopCoordinator::new();
    // 模拟一个在途的场景进入（持有协调槽，永不退出）
    let _scene = desktop.begin_scene("scene-in-flight").unwrap();
    run_engine(
        &desktop,
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(FakeExecutor::new()),
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "succeeded", "非桌面步骤不受桌面互斥影响");
    assert_eq!(rs[1].status, "failed", "桌面步骤在场景进入期间必须失败");
    assert!(
        rs[1].detail.contains("场景进入"),
        "失败原因必须指明占用方: {}",
        rs[1].detail
    );
    assert_eq!(
        run_status(&db, &run_id),
        "failed",
        "on_error=stop → 运行失败"
    );
    assert!(
        desktop.holder().is_some(),
        "模拟的场景进入仍持有槽（未被引擎驱逐）"
    );
}

/// 2. 工作流运行期间直接进场景：桌面步骤持有协调槽时，其他线程的场景进入被立即拒绝。
#[test]
fn workflow_desktop_step_blocks_direct_scene_enter() {
    let db = Arc::new(temp_db("coord-wf-holds"));
    let (wf_id, steps) = setup(&db, "w", vec![nav_step(&db, "url", "open_url")]);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    let desktop = Arc::new(DesktopCoordinator::new());
    // 第一步执行期间长阻塞（模拟导航抢焦点），期间从另一线程尝试直接进入场景
    let release = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let release2 = release.clone();
    let executor = Box::new(FakeExecutor::new().hook("open_url", move |_ctx| {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !release2.load(std::sync::atomic::Ordering::Acquire)
            && std::time::Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(10));
        }
    }));
    let handle = std::thread::spawn({
        let db = db.clone();
        let desktop = desktop.clone();
        let run_id = run_id.clone();
        move || {
            run_engine(
                &desktop,
                Duration::from_millis(120),
                db,
                Box::new(FakeSink::default()),
                executor,
                run_id,
                wf_id,
                steps,
                Arc::new(RunControl::new()),
            );
        }
    });
    assert!(
        wait_for(Duration::from_secs(2), || desktop
            .holder()
            .is_some_and(|h| h.contains("工作流步骤"))),
        "引擎桌面步骤应先持有协调槽"
    );
    let busy = desktop.begin_scene("scene-direct").unwrap_err();
    assert!(
        busy.holder.contains("工作流步骤"),
        "工作流桌面步骤运行期间直接进场景必须被拒绝: {}",
        busy.holder
    );
    release.store(true, std::sync::atomic::Ordering::Release);
    handle.join().unwrap();
    assert_eq!(run_status(&db, &run_id), "completed");
}

/// 3. 工作流进入场景：步骤 → 场景进入 → 现场恢复全链嵌套（同线程重入），不重复获取已持有的锁。
#[test]
fn workflow_enter_scene_nested_reentry_does_not_deadlock() {
    let db = Arc::new(temp_db("coord-nested"));
    // 用 open_url 步骤承载嵌套链（FakeExecutor 不校验类型语义）
    let (wf_id, steps) = setup(&db, "w", vec![nav_step(&db, "url", "open_url")]);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    let desktop = Arc::new(DesktopCoordinator::new());
    let desktop2 = desktop.clone();
    let executor = Box::new(FakeExecutor::new().hook("open_url", move |_ctx| {
        // 模拟 enter_for_workflow 的嵌套：场景进入（重入）→ 现场恢复（再重入）
        let (scene_guard, _cancel) = desktop2.begin_scene("scene-nested").unwrap();
        let restore_guard = desktop2
            .begin_restore("op-nested", "snap", Duration::from_millis(10), |_| {})
            .unwrap();
        drop(restore_guard);
        drop(scene_guard);
        assert!(
            desktop2.holder().is_some(),
            "嵌套链释放后步骤本身的条目仍在栈中"
        );
    }));
    run_engine(
        &desktop,
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    assert_eq!(run_status(&db, &run_id), "completed", "重入链不得死锁");
    assert_eq!(desktop.holder(), None, "运行结束后协调槽必须空闲");
}

/// 4. 恢复期间其他桌面操作：恢复持有协调槽时，其他线程的桌面步骤等待后失败、场景进入被拒绝。
#[test]
fn restore_blocks_other_desktop_operations() {
    let db = Arc::new(temp_db("coord-restore-busy"));
    let (wf_id, steps) = setup(&db, "w", vec![nav_step(&db, "url", "open_url")]);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    let desktop = DesktopCoordinator::new();
    let _restore = desktop
        .begin_restore("op-in-flight", "snap", Duration::from_millis(10), |_| {})
        .unwrap();
    run_engine(
        &desktop,
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(FakeExecutor::new()),
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "failed", "恢复运行期间桌面步骤必须失败");
    assert!(
        rs[0].detail.contains("工作现场恢复"),
        "失败原因必须指明占用方: {}",
        rs[0].detail
    );
    // 场景进入同样被立即拒绝
    let busy = desktop.begin_scene("scene-x").unwrap_err();
    assert!(busy.holder.contains("工作现场恢复"));
}

/// 5. 取消与 panic 后释放：桌面步骤执行器 panic 后协调槽必须释放，后续桌面步骤可重新申请。
#[test]
fn coordinator_released_after_step_panic_and_cancel() {
    let db = Arc::new(temp_db("coord-panic"));
    let (wf_id, steps) = setup(
        &db,
        "w",
        vec![
            nav_step(&db, "url", "open_url"),
            nav_step(&db, "url", "open_url"),
        ],
    );
    // panic 的第一步设为 on_error=continue：panic 后不终止运行，
    // 后续桌面步骤重新申请协调槽（验证 panic 后槽已释放）。
    let mut first = steps[0].clone();
    first.on_error = "continue".into();
    let steps = vec![first, steps[1].clone()];
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    let desktop = DesktopCoordinator::new();
    run_engine(
        &desktop,
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(FakeExecutor::new().panic_nth(1)),
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "failed", "panic 步骤记失败");
    assert_eq!(
        rs[1].status, "succeeded",
        "panic 后协调槽已释放，后续桌面步骤正常执行"
    );
    assert_eq!(desktop.holder(), None, "运行结束后协调槽必须空闲");

    // 取消路径：桌面等待期间置取消位 → 步骤 cancelled，槽不被引擎占用
    let (wf_id2, steps2) = setup(&db, "w2", vec![nav_step(&db, "url", "open_url")]);
    let run_id2 = store::create_run(&db, &wf_id2, "w2", &steps2)
        .unwrap()
        .run_id;
    let desktop2 = DesktopCoordinator::new();
    let _busy = desktop2.begin_scene("scene-busy").unwrap();
    let control = Arc::new(RunControl::new());
    control.cancel();
    run_engine(
        &desktop2,
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(FakeExecutor::new()),
        run_id2.clone(),
        wf_id2,
        steps2,
        control,
    );
    // 取消边界先于桌面等待：步骤直接 cancelled，不申请协调槽
    assert_eq!(run_steps(&db, &run_id2)[0].status, "cancelled");
    assert_eq!(run_status(&db, &run_id2), "cancelled");
}
/// 6. 非桌面任务不受阻：桌面操作占用协调槽期间，create_task 步骤照常执行，运行正常完成。
#[test]
fn non_desktop_steps_unaffected_by_desktop_busy() {
    let db = Arc::new(temp_db("coord-non-desktop"));
    let (wf_id, steps) = setup(
        &db,
        "w",
        vec![task_step("a"), task_step("b"), task_step("c")],
    );
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    let desktop = DesktopCoordinator::new();
    let _scene = desktop.begin_scene("scene-in-flight").unwrap();
    run_engine(
        &desktop,
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(FakeExecutor::new()),
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert!(
        rs.iter().all(|s| s.status == "succeeded"),
        "create_task 不占协调槽，不受桌面操作阻塞"
    );
    assert_eq!(run_status(&db, &run_id), "completed");
    assert!(desktop.holder().is_some(), "模拟的场景进入不受影响");
}

// ── 持久化可靠性：SQLite 故障注入（2026-11-29）──────────────
// 用 BEFORE UPDATE 触发器 RAISE(ABORT) 注入真实 SQLite 写失败，验证四条写入路径：
// 1) 副作用前落库失败 → 不执行副作用；2) 回执写入失败 → 不标成功；
// 3) 进度冗余失败 → 记诊断不阻断当前步骤；4) finish_run 失败 → 保持 running 待恢复收敛。

const FAULT_STEPS: &str = "CREATE TRIGGER wf_fault_steps BEFORE UPDATE ON workflow_run_steps \
     BEGIN SELECT RAISE(ABORT, 'injected fault: workflow_run_steps'); END;";
const FAULT_RUNS: &str = "CREATE TRIGGER wf_fault_runs BEFORE UPDATE ON workflow_runs \
     BEGIN SELECT RAISE(ABORT, 'injected fault: workflow_runs'); END;";
/// 只让「写 finished_at」失败：同一回执里的 status 更新已先执行，用于验证整单回滚。
const FAULT_STEP_FINISHED: &str =
    "CREATE TRIGGER wf_fault_step_finished BEFORE UPDATE ON workflow_run_steps \
     WHEN NEW.finished_at IS NOT NULL \
     BEGIN SELECT RAISE(ABORT, 'injected fault: finished_at'); END;";

fn arm(db: &Db, sql: &str) {
    db.with_conn(|c| c.execute(sql, []).map_err(AppError::from))
        .unwrap();
}

/// 回执多字段写入单事务：后半个字段失败时，前面已执行的 status 更新必须整体回滚。
#[test]
fn store_receipt_update_rolls_back_partial_write() {
    let db = Arc::new(temp_db("store-receipt-atomic"));
    let (wf_id, steps) = setup(&db, "w", vec![task_step("a")]);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    arm(&db, FAULT_STEP_FINISHED);
    let result = store::update_run_step(
        &db,
        &run_id,
        &steps[0].id,
        &store::RunStepUpdate {
            status: Some("succeeded".into()),
            detail: Some("已完成".into()),
            result: None,
            started_at: None,
            finished_at: Some("2026-11-29T00:00:00Z".into()),
            operation_id: None,
        },
    );
    assert!(result.is_err(), "finished_at 写失败必须返回错误");
    let step = &run_steps(&db, &run_id)[0];
    assert_eq!(step.status, "pending", "status 不得半写为 succeeded");
    assert!(step.finished_at.is_none());
    assert!(step.detail.is_empty(), "detail 同事务回滚");
}

/// 路径 1：副作用前落库失败（步骤回执表写失败）→ 执行器绝不运行。
#[test]
fn fault_pre_persist_failure_blocks_side_effect() {
    let db = Arc::new(temp_db("fault-pre-persist"));
    let (wf_id, steps) = setup(&db, "w", vec![task_step("不该被创建")]);
    arm(&db, FAULT_STEPS); // 布防在 create_run（纯 INSERT）之后
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    // FakeExecutor.calls 记录执行器是否被调用（落库失败时必须为空）
    let executor = FakeExecutor::new();
    let calls = executor.calls_handle();
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(executor),
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(
        rs[0].status, "pending",
        "落库失败：步骤保持未开始（事务回滚）"
    );
    assert!(
        rs[0].operation_id.is_empty(),
        "落库失败不得留下 operation_id 审计假象"
    );
    assert_eq!(
        run_status(&db, &run_id),
        "failed",
        "on_error=stop → 运行失败"
    );
    let err = store::get_run(&db, &run_id).unwrap().run.error;
    assert!(
        err.as_deref().is_some_and(|e| e.contains("落库失败")),
        "运行 error 必须说明副作用被跳过: {err:?}"
    );
    assert!(calls.lock().unwrap().is_empty(), "执行器不得被调用");
}

/// 路径 1（continue 策略）：落库失败跳过该步骤但运行继续。
#[test]
fn fault_pre_persist_failure_with_continue_skips_step_and_finishes() {
    let db = Arc::new(temp_db("fault-pre-persist-cont"));
    let (wf_id, steps) = setup(&db, "w", vec![task_step("a"), task_step("b")]);
    // 两步均 on_error=continue：落库失败按失败记录后继续，不终止运行
    let steps = steps
        .into_iter()
        .map(|mut step| {
            step.on_error = "continue".into();
            step
        })
        .collect::<Vec<_>>();
    arm(&db, FAULT_STEPS);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        Box::new(FakeExecutor::new()),
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    assert_eq!(
        run_status(&db, &run_id),
        "completed",
        "continue 策略 → 运行完成"
    );
    let err = store::get_run(&db, &run_id).unwrap().run.error;
    assert!(
        err.as_deref().is_some_and(|e| e.contains("落库失败")),
        "完成态也要带「落库失败」备注，绝不静默: {err:?}"
    );
}

/// 路径 2：回执写入失败（执行中途布防）→ 步骤不得标成功，运行按失败收尾。
#[test]
fn fault_receipt_write_failure_never_reports_success() {
    let db = Arc::new(temp_db("fault-receipt"));
    let (wf_id, steps) = setup(&db, "w", vec![task_step("x")]);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    // 执行器运行时布防：mark_step_started 已成功（步骤 running），随后回执写入失败
    let executor = Box::new(FakeExecutor::new().hook("create_task", move |ctx| {
        arm(ctx.db, FAULT_STEPS);
    }));
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert_ne!(
        rs[0].status, "succeeded",
        "回执写入失败绝不能把未知结果标成功"
    );
    assert_eq!(
        rs[0].status, "running",
        "started 已落库、回执写失败 → 保持 running"
    );
    assert_eq!(
        run_status(&db, &run_id),
        "failed",
        "状态不可信 → 运行按失败收尾"
    );
    let err = store::get_run(&db, &run_id).unwrap().run.error;
    assert!(
        err.as_deref().is_some_and(|e| e.contains("回执写入失败")),
        "运行 error 必须记录回执丢失: {err:?}"
    );
}

/// 路径 3+4：进度冗余失败记诊断、当前步骤照常完成；后续副作用前落库失败不执行副作用；
/// finish_run 失败运行头保持 running（待 recover_stale_runs 收敛），绝不伪装完成。
#[test]
fn fault_progress_and_finish_failures_degrade_gracefully() {
    let db = Arc::new(temp_db("fault-progress-finish"));
    let (wf_id, steps) = setup(&db, "w", vec![task_step("a"), task_step("b")]);
    let run_id = store::create_run(&db, &wf_id, "w", &steps).unwrap().run_id;
    // 第一次执行时对 workflow_runs 布防：step1 的进度写与 step2 的副作用前落库、
    // 以及最终 finish_run 全部失败（同一条路径族），step1 回执（steps 表）不受影响。
    let executor = Box::new(FakeExecutor::new().hook("create_task", move |ctx| {
        arm(ctx.db, FAULT_RUNS);
    }));
    run_engine(
        &DesktopCoordinator::new(),
        Duration::from_millis(120),
        db.clone(),
        Box::new(FakeSink::default()),
        executor,
        run_id.clone(),
        wf_id,
        steps,
        Arc::new(RunControl::new()),
    );
    let rs = run_steps(&db, &run_id);
    assert_eq!(rs[0].status, "succeeded", "进度写失败不影响当前步骤完成");
    assert_eq!(
        rs[1].status, "failed",
        "step2 副作用前落库失败 → 按失败处理"
    );
    assert_eq!(
        run_status(&db, &run_id),
        "running",
        "finish_run 失败 → 运行头保持 running"
    );
    let run_row = store::get_run(&db, &run_id).unwrap().run;
    assert!(
        run_row.finished_at.is_none(),
        "finish_run 失败不得写入 finished_at"
    );
    // 撤除故障注入后，启动恢复可把该运行收敛为 interrupted（绝不自动重放副作用）
    db.with_conn(|c| {
        c.execute("DROP TRIGGER wf_fault_runs", [])
            .map_err(AppError::from)
    })
    .unwrap();
    let recovered = store::recover_stale_runs(&db).unwrap();
    assert_eq!(recovered, 1);
    assert_eq!(run_status(&db, &run_id), "interrupted");
}
