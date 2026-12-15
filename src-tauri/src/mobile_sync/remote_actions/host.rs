//! 远程动作的**执行宿主**：把白名单动作翻译成桌面已有的命令层调用。
//!
//! 生产实现 [`AppActionHost`] 持 `AppHandle`；测试用 [`RecordingHost`] 记录调用，
//! 这样「参数校验 / 幂等 / 限流 / 状态机 / 审计」都能在没有窗口的环境里验证，
//! 不需要 MockRuntime 去伪造真实工作流引擎。

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::db::Db;
use crate::error::AppResult;
use crate::mobile_sync::remote_actions::{ActionKind, ExecutionOutcome};

/// 动作宿主：每种动作一个方法，返回 `result` 或 `(错误码, 人话原因)`。
pub trait ActionHost: Send + Sync {
    fn run_workflow(&self, db: &Arc<Db>, workflow_id: &str) -> Result<Value, (String, String)>;
    fn cancel_workflow(&self, workflow_id: &str) -> Result<Value, (String, String)>;
    fn launch_scenario(&self, db: &Arc<Db>, scenario_id: &str) -> Result<Value, (String, String)>;
    fn push_clipboard(&self, db: &Arc<Db>, text: &str) -> Result<Value, (String, String)>;

    /// 分发到具体方法；新增动作类型时只改这里 + 白名单。
    fn execute(
        &self,
        kind: ActionKind,
        db: &Arc<Db>,
        target: &str,
        text: Option<&str>,
    ) -> ExecutionOutcome {
        let result = match kind {
            ActionKind::WorkflowRun => self.run_workflow(db, target),
            ActionKind::WorkflowCancel => self.cancel_workflow(target),
            ActionKind::ScenarioLaunch => self.launch_scenario(db, target),
            ActionKind::ClipboardPush => self.push_clipboard(db, text.unwrap_or_default()),
        };
        match result {
            Ok(value) => ExecutionOutcome::Succeeded(value),
            Err((code, reason)) => ExecutionOutcome::Failed { code, reason },
        }
    }
}

/// 生产宿主：直接调既有命令层函数（与 UI 点按钮走同一条路径）。
pub struct AppActionHost {
    app: tauri::AppHandle,
}

impl AppActionHost {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

/// 把桌面端错误压成稳定错误码 + 可读原因（不带宽路径与内部细节）。
fn map_error(error: crate::error::AppError) -> (String, String) {
    let code = match error {
        crate::error::AppError::NotFound(_) => "action_target_not_found",
        crate::error::AppError::Conflict(_) => "action_conflict",
        crate::error::AppError::Validation(_) => "action_rejected_by_host",
        _ => "action_failed",
    };
    (code.to_string(), error.to_string())
}

impl ActionHost for AppActionHost {
    fn run_workflow(&self, db: &Arc<Db>, workflow_id: &str) -> Result<Value, (String, String)> {
        crate::workflows::engine::start_run(db.clone(), self.app.clone(), workflow_id)
            .map(|run_id| json!({ "run_id": run_id }))
            .map_err(map_error)
    }

    fn cancel_workflow(&self, workflow_id: &str) -> Result<Value, (String, String)> {
        crate::workflows::engine::cancel_run(workflow_id)
            .map(|view| json!({ "run_id": view.run_id, "cancel_requested": view.cancel_requested }))
            .map_err(map_error)
    }

    fn launch_scenario(&self, db: &Arc<Db>, scenario_id: &str) -> Result<Value, (String, String)> {
        crate::commands::scenario::enter(db, &self.app, scenario_id)
            .map(|result| serde_json::to_value(result).unwrap_or_else(|_| json!({})))
            .map_err(map_error)
    }

    fn push_clipboard(&self, db: &Arc<Db>, text: &str) -> Result<Value, (String, String)> {
        let settings = crate::db::Settings::load(db).unwrap_or_default();
        let root = crate::transfer::execute::clipboard_root(&self.app);
        let payload = crate::clipboard::CapturedContent {
            kind: "text".to_string(),
            text: text.to_string(),
            html: String::new(),
            preview: String::new(),
            file_paths: Vec::new(),
            image: None,
            source_app: "手机".to_string(),
            source_title: "远程动作".to_string(),
            source_kind: crate::clipboard::SOURCE_UNKNOWN.to_string(),
            byte_size: 0,
        };
        let outcome = crate::clipboard::store::record_capture(db, &root, &payload, &settings)
            .map_err(map_error)?;
        Ok(json!({
            "item_id": outcome.item.id,
            "created": outcome.created,
        }))
    }
}

/// 测试宿主：记录调用，返回预设结果。生产代码不引用。
pub struct RecordingHost {
    calls: Mutex<Vec<(String, String, Option<String>)>>,
    counter: AtomicUsize,
    fail_with: Option<(String, String)>,
}

impl RecordingHost {
    pub fn new() -> Self {
        Self {
            calls: Mutex::new(Vec::new()),
            counter: AtomicUsize::new(0),
            fail_with: None,
        }
    }

    /// 让所有动作失败（验证状态机与审计的失败分支）。
    pub fn failing(code: &str, reason: &str) -> Self {
        Self {
            calls: Mutex::new(Vec::new()),
            counter: AtomicUsize::new(0),
            fail_with: Some((code.to_string(), reason.to_string())),
        }
    }

    /// 已记录的调用：`(动作类型, 目标, 文本)`。
    pub fn calls(&self) -> Vec<(String, String, Option<String>)> {
        self.calls.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// 记录一次调用并返回序号。
    fn record(&self, kind: &str, target: &str, text: Option<&str>) -> usize {
        let index = self.counter.fetch_add(1, Ordering::SeqCst);
        self.calls
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((kind.to_string(), target.to_string(), text.map(str::to_string)));
        index
    }

    /// 按预设结果作答：失败时**原样**返回错误的码与原因（不经过 AppError 映射）。
    fn answer(&self, index: usize) -> Result<Value, (String, String)> {
        match &self.fail_with {
            Some((code, reason)) => Err((code.clone(), reason.clone())),
            None => Ok(json!({ "seq": index })),
        }
    }
}

impl Default for RecordingHost {
    fn default() -> Self {
        Self::new()
    }
}

impl ActionHost for RecordingHost {
    fn run_workflow(&self, _db: &Arc<Db>, workflow_id: &str) -> Result<Value, (String, String)> {
        let index = self.record("workflow.run", workflow_id, None);
        self.answer(index)
    }

    fn cancel_workflow(&self, workflow_id: &str) -> Result<Value, (String, String)> {
        let index = self.record("workflow.cancel", workflow_id, None);
        self.answer(index)
    }

    fn launch_scenario(&self, _db: &Arc<Db>, scenario_id: &str) -> Result<Value, (String, String)> {
        let index = self.record("scenario.launch", scenario_id, None);
        self.answer(index)
    }

    fn push_clipboard(&self, _db: &Arc<Db>, text: &str) -> Result<Value, (String, String)> {
        let index = self.record("clipboard.push", "", Some(text));
        self.answer(index)
    }
}