//! 手机 → 桌面远程动作通道（S4.1）：**白名单动作**的提交、执行与状态查询。
//!
//! 设计见 `docs/mobile/21-remote-actions.md`。本模块只负责：
//! - 把手机发来的 `{type,id,payload,idempotency_key}` 解析成白名单里的具体动作；
//! - 参数校验、幂等去重、按设备限流；
//! - 调用 [`ActionHost`]（生产 = Tauri 命令层，测试 = 假宿主）执行；
//! - 维护进程内动作表与状态机，供 `GET /v1/actions/{id}` 查询；
//! - 把受理/成功/失败/拒绝写进 `security_audit_log`。
//!
//! 明确不做：不接受命令行、脚本、任意 Tauri 命令名；不落库；不做推送。
//! 动作表只存内存，桌面重启即丢——重跑由用户重新点，不假装「还在跑」。

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::db::Db;
use crate::mobile_sync::audit_events::{
    self, AuditEvent, CATEGORY_ACTION, EVENT_REMOTE_ACTION_ACCEPTED, EVENT_REMOTE_ACTION_FAILED,
    EVENT_REMOTE_ACTION_REJECTED, EVENT_REMOTE_ACTION_SUCCEEDED, RESULT_DENIED, RESULT_FAILED,
    RESULT_OK,
};
use crate::mobile_sync::MobileDevice;

mod host;

pub use host::*;

// ── 稳定契约（只增不改）────────────────────────────────────────────

/// 运行一个工作流。`id` = 工作流 ID。
pub const ACTION_WORKFLOW_RUN: &str = "workflow.run";
/// 取消正在运行的工作流。`id` = 工作流 ID。
pub const ACTION_WORKFLOW_CANCEL: &str = "workflow.cancel";
/// 进入一个场景工作区。`id` = 场景 ID。
pub const ACTION_SCENARIO_LAUNCH: &str = "scenario.launch";
/// 往桌面剪贴板历史里追加一段文本。`payload.text`。
pub const ACTION_CLIPBOARD_PUSH: &str = "clipboard.push";

pub const STATUS_RUNNING: &str = "running";
pub const STATUS_SUCCEEDED: &str = "succeeded";
pub const STATUS_FAILED: &str = "failed";
pub const STATUS_REJECTED: &str = "rejected";

/// 错误码：类型不在白名单。
pub const ERR_NOT_ALLOWED: &str = "action_not_allowed";
/// 错误码：`id` / `payload` 形状不对。
pub const ERR_INVALID_PAYLOAD: &str = "action_invalid_payload";
/// 错误码：`clipboard.push` 文本过长。
pub const ERR_PAYLOAD_TOO_LARGE: &str = "action_payload_too_large";
/// 错误码：幂等键格式不对。
pub const ERR_INVALID_IDEMPOTENCY_KEY: &str = "action_invalid_idempotency_key";
/// 错误码：限流。
pub const ERR_RATE_LIMITED: &str = "action_rate_limited";
/// 错误码：桌面端动作宿主未就绪（未接线 / 应用正在退出）。
pub const ERR_UNAVAILABLE: &str = "action_unavailable";

/// 动作表上限：够手机轮询最近几次操作，又不会长期吃内存。
const MAX_ACTIONS: usize = 64;
/// 动作记录有效期：过期后查询返回 not_found。
const ACTION_TTL: Duration = Duration::from_secs(30 * 60);
/// 幂等窗口：同键在此窗口内重复提交只执行一次。
const IDEMPOTENCY_TTL: Duration = Duration::from_secs(10 * 60);
/// 幂等表上限。
const MAX_IDEMPOTENCY: usize = 128;
/// 每设备滑动窗口内允许的提交次数。
const RATE_LIMIT: usize = 20;
/// 限流窗口。
const RATE_WINDOW: Duration = Duration::from_secs(60);
/// 目标 ID 长度上限（工作流 ID / 场景 ID 都是 UUID，128 已很宽）。
const MAX_TARGET_CHARS: usize = 128;
/// `clipboard.push` 文本长度上限（按字符，不是字节）。
const MAX_PUSH_CHARS: usize = 100_000;
/// 幂等键长度范围。
const MIN_KEY_CHARS: usize = 8;
const MAX_KEY_CHARS: usize = 64;

/// 白名单动作类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionKind {
    WorkflowRun,
    WorkflowCancel,
    ScenarioLaunch,
    ClipboardPush,
}

impl ActionKind {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            ACTION_WORKFLOW_RUN => Some(ActionKind::WorkflowRun),
            ACTION_WORKFLOW_CANCEL => Some(ActionKind::WorkflowCancel),
            ACTION_SCENARIO_LAUNCH => Some(ActionKind::ScenarioLaunch),
            ACTION_CLIPBOARD_PUSH => Some(ActionKind::ClipboardPush),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ActionKind::WorkflowRun => ACTION_WORKFLOW_RUN,
            ActionKind::WorkflowCancel => ACTION_WORKFLOW_CANCEL,
            ActionKind::ScenarioLaunch => ACTION_SCENARIO_LAUNCH,
            ActionKind::ClipboardPush => ACTION_CLIPBOARD_PUSH,
        }
    }

    /// 是否要求 `id` 指向一个已有对象。
    fn needs_target(self) -> bool {
        !matches!(self, ActionKind::ClipboardPush)
    }
}

/// 解析并校验通过的一次动作请求。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActionRequest {
    pub kind: ActionKind,
    /// 目标对象 ID；`clipboard.push` 为空串。
    pub target: String,
    /// `clipboard.push` 的文本；其它动作为 None。
    pub text: Option<String>,
    pub idempotency_key: Option<String>,
}

/// 拒绝原因：`(HTTP 状态, 稳定错误码, 人话说明)`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reject {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
}

impl Reject {
    fn bad(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: 400,
            code,
            message: message.into(),
        }
    }

    fn unavailable() -> Self {
        Self {
            status: 503,
            code: ERR_UNAVAILABLE,
            message: "桌面端暂时无法执行动作（手机接入未就绪）".into(),
        }
    }
}

/// 校验目标 ID：非空、长度受限、不含控制字符。
fn valid_target(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed.chars().count() <= MAX_TARGET_CHARS
        && !trimmed.chars().any(|c| c.is_control())
}

/// 校验幂等键：8–64 位 `[A-Za-z0-9_-]`。
pub fn valid_idempotency_key(raw: &str) -> bool {
    let len = raw.chars().count();
    (MIN_KEY_CHARS..=MAX_KEY_CHARS).contains(&len)
        && raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// payload 只允许空对象（`workflow.*` / `scenario.launch`）。
fn payload_is_empty(payload: Option<&Value>) -> bool {
    match payload {
        None | Some(Value::Null) => true,
        Some(Value::Object(map)) => map.is_empty(),
        _ => false,
    }
}

/// 解析请求体（纯函数，可单测）。字段缺失与类型错误都归到稳定错误码。
pub fn parse_request(body: &Value) -> Result<ActionRequest, Reject> {
    let object = body
        .as_object()
        .ok_or_else(|| Reject::bad(ERR_INVALID_PAYLOAD, "请求体必须是 JSON 对象"))?;
    let kind_raw = object
        .get("type")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| Reject::bad(ERR_INVALID_PAYLOAD, "缺少动作类型 type"))?;
    // 大小写变体一律拒绝：白名单不容忍「差不多的写法」。
    let kind = ActionKind::parse(kind_raw)
        .ok_or_else(|| Reject::bad(ERR_NOT_ALLOWED, format!("不支持的动作类型：{kind_raw}")))?;

    let id_raw = object.get("id").and_then(Value::as_str).unwrap_or("");
    let target = id_raw.trim().to_string();
    if kind.needs_target() {
        if !valid_target(id_raw) {
            return Err(Reject::bad(
                ERR_INVALID_PAYLOAD,
                "id 必须是非空、不超过 128 字符且不含控制字符的对象 ID",
            ));
        }
    } else if !target.is_empty() {
        return Err(Reject::bad(
            ERR_INVALID_PAYLOAD,
            "clipboard.push 不接受 id，文本请放在 payload.text",
        ));
    }

    let payload = object.get("payload");
    let text = match kind {
        ActionKind::ClipboardPush => {
            let raw = payload
                .and_then(|p| p.get("text"))
                .and_then(Value::as_str)
                .ok_or_else(|| Reject::bad(ERR_INVALID_PAYLOAD, "payload.text 必须是字符串"))?;
            let chars = raw.chars().count();
            if chars == 0 {
                return Err(Reject::bad(ERR_INVALID_PAYLOAD, "payload.text 不能为空"));
            }
            if chars > MAX_PUSH_CHARS {
                return Err(Reject::bad(
                    ERR_PAYLOAD_TOO_LARGE,
                    format!("payload.text 超过 {MAX_PUSH_CHARS} 字符上限"),
                ));
            }
            // 文本原样保留（含换行与首尾空格），只做长度校验。
            Some(raw.to_string())
        }
        _ => {
            if !payload_is_empty(payload) {
                return Err(Reject::bad(
                    ERR_INVALID_PAYLOAD,
                    "该动作不接受 payload 字段",
                ));
            }
            None
        }
    };

    let idempotency_key = match object.get("idempotency_key") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let raw = value.as_str().ok_or_else(|| {
                Reject::bad(ERR_INVALID_IDEMPOTENCY_KEY, "idempotency_key 必须是字符串")
            })?;
            if !valid_idempotency_key(raw) {
                return Err(Reject::bad(
                    ERR_INVALID_IDEMPOTENCY_KEY,
                    "idempotency_key 必须是 8–64 位字母/数字/下划线/连字符",
                ));
            }
            Some(raw.to_string())
        }
    };

    Ok(ActionRequest {
        kind,
        target,
        text,
        idempotency_key,
    })
}

/// 动作记录（对外形状）。`device_id` 只用于跨设备隔离，不序列化给手机。
#[derive(Debug, Clone, Serialize)]
pub struct ActionRecord {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    #[serde(skip)]
    pub device_id: String,
    #[serde(skip)]
    created: Instant,
}

/// 提交结果：`deduplicated` 表示命中了幂等键，复用了旧记录。
#[derive(Debug, Clone, Serialize)]
pub struct SubmitOutcome {
    pub action: ActionRecord,
    pub deduplicated: bool,
}

/// 执行结果（宿主返回）。
#[derive(Debug, Clone)]
pub enum ExecutionOutcome {
    Succeeded(Value),
    Failed { code: String, reason: String },
}

struct IdempotencyEntry {
    key: String,
    action_id: String,
    at: Instant,
}

#[derive(Default)]
struct Inner {
    host: Option<Arc<dyn ActionHost>>,
    /// 动作表：旧 → 新，按写入顺序淘汰。
    actions: Vec<ActionRecord>,
    idempotency: Vec<IdempotencyEntry>,
    /// 每设备提交时间戳（滑动窗口）。
    rate: HashMap<String, VecDeque<Instant>>,
}

/// 远程动作状态：HTTP 路由（提交/查询）与执行线程共享同一实例。
#[derive(Clone, Default)]
pub struct RemoteActions {
    inner: Arc<Mutex<Inner>>,
}

impl RemoteActions {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 绑定动作宿主（生产 = AppHandle 实现）。未绑定时的提交一律 503。
    pub fn attach_host(&self, host: Arc<dyn ActionHost>) {
        self.lock().host = Some(host);
    }

    /// 是否已接线（诊断与测试用）。
    pub fn has_host(&self) -> bool {
        self.lock().host.is_some()
    }

    /// 提交动作：校验 → 限流 → 幂等 → 落记录 → 异步执行。
    ///
    /// 返回 `Err(Reject)` 时**不会**创建动作记录，但会写一条 `REMOTE_ACTION_REJECTED` 审计
    /// （限流拒绝除外：那会把日志刷爆，只在响应里给 `Retry-After`）。
    pub fn submit(
        &self,
        db: &Arc<Db>,
        device: &MobileDevice,
        body: &Value,
    ) -> Result<SubmitOutcome, Reject> {
        // 限流先于解析：无效请求同样消耗额度，避免被当成免费 CPU。
        if let Some(retry_after) = self.check_rate(&device.id) {
            return Err(Reject {
                status: 429,
                code: ERR_RATE_LIMITED,
                message: format!("操作过于频繁，请 {retry_after} 秒后重试"),
            });
        }
        let request = match parse_request(body) {
            Ok(request) => request,
            Err(reject) => {
                self.audit_rejected(db, device, "-", reject.code);
                return Err(reject);
            }
        };
        let host = match self.lock().host.clone() {
            Some(host) => host,
            None => {
                self.audit_rejected(db, device, request.kind.as_str(), ERR_UNAVAILABLE);
                return Err(Reject::unavailable());
            }
        };

        // 幂等：同设备 + 同类型 + 同键在窗口内只执行一次。
        if let Some(key) = request.idempotency_key.clone() {
            if let Some(existing) = self.find_idempotent(&device.id, request.kind, &key) {
                if let Some(record) = self.status(&device.id, &existing) {
                    return Ok(SubmitOutcome {
                        action: record,
                        deduplicated: true,
                    });
                }
            }
        }

        let action_id = uuid::Uuid::new_v4().simple().to_string();
        let record = ActionRecord {
            id: action_id.clone(),
            kind: request.kind.as_str().to_string(),
            status: STATUS_RUNNING.to_string(),
            result: None,
            error: None,
            reason: None,
            created_at: crate::mobile_sync::now_iso(),
            finished_at: None,
            device_id: device.id.clone(),
            created: Instant::now(),
        };
        {
            let mut inner = self.lock();
            prune_locked(&mut inner);
            inner.actions.push(record.clone());
            if let Some(key) = request.idempotency_key.clone() {
                inner.idempotency.push(IdempotencyEntry {
                    key,
                    action_id: action_id.clone(),
                    at: Instant::now(),
                });
                if inner.idempotency.len() > MAX_IDEMPOTENCY {
                    inner.idempotency.remove(0);
                }
            }
            while inner.actions.len() > MAX_ACTIONS {
                inner.actions.remove(0);
            }
        }

        audit(
            db,
            AuditEvent {
                subject: Some(device.id.clone()),
                correlation_id: Some(action_id.clone()),
                ..AuditEvent::new(
                    CATEGORY_ACTION,
                    EVENT_REMOTE_ACTION_ACCEPTED,
                    request.kind.as_str(),
                    RESULT_OK,
                )
            },
            false,
        );

        // 执行放到阻塞线程池：工作流/场景都可能等窗口校验，不能占住 HTTP 任务。
        let actions = self.clone();
        let db_for_task = db.clone();
        let id_for_task = action_id.clone();
        let device_for_task = device.clone();
        let kind = request.kind;
        let target = request.target.clone();
        let text = request.text.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let outcome = host.execute(kind, &db_for_task, &target, text.as_deref());
            actions.finish(
                &db_for_task,
                &device_for_task,
                &id_for_task,
                kind,
                outcome,
            );
        });

        Ok(SubmitOutcome {
            action: record,
            deduplicated: false,
        })
    }

    /// 查询动作状态：只允许查本设备自己提交的动作（跨设备一律当作不存在）。
    pub fn status(&self, device_id: &str, action_id: &str) -> Option<ActionRecord> {
        let mut inner = self.lock();
        prune_locked(&mut inner);
        inner
            .actions
            .iter()
            .find(|record| record.id == action_id && record.device_id == device_id)
            .cloned()
    }

    /// 完成一次执行：更新状态并写审计。
    fn finish(
        &self,
        db: &Arc<Db>,
        device: &MobileDevice,
        action_id: &str,
        kind: ActionKind,
        outcome: ExecutionOutcome,
    ) {
        let (status, result, error, reason) = match &outcome {
            ExecutionOutcome::Succeeded(value) => {
                (STATUS_SUCCEEDED, Some(value.clone()), None, None)
            }
            ExecutionOutcome::Failed { code, reason } => (
                STATUS_FAILED,
                None,
                Some(code.clone()),
                Some(reason.clone()),
            ),
        };
        {
            let mut inner = self.lock();
            if let Some(record) = inner.actions.iter_mut().find(|r| r.id == action_id) {
                record.status = status.to_string();
                record.result = result;
                record.error = error;
                record.reason = reason;
                record.finished_at = Some(crate::mobile_sync::now_iso());
            }
        }
        let failed = status == STATUS_FAILED;
        audit(
            db,
            AuditEvent {
                subject: Some(device.id.clone()),
                correlation_id: Some(action_id.to_string()),
                reason_code: match &outcome {
                    ExecutionOutcome::Succeeded(_) => None,
                    ExecutionOutcome::Failed { code, .. } => Some(code.clone()),
                },
                ..AuditEvent::new(
                    CATEGORY_ACTION,
                    if failed {
                        EVENT_REMOTE_ACTION_FAILED
                    } else {
                        EVENT_REMOTE_ACTION_SUCCEEDED
                    },
                    kind.as_str(),
                    if failed { RESULT_FAILED } else { RESULT_OK },
                )
            },
            failed,
        );
    }

    /// 命中幂等键时返回已有动作 ID；同时清理过期条目。
    fn find_idempotent(&self, device_id: &str, kind: ActionKind, key: &str) -> Option<String> {
        let mut inner = self.lock();
        prune_locked(&mut inner);
        let now = Instant::now();
        // 键本身不带设备/类型，命中后再核对记录归属，避免跨设备串号。
        let candidate = inner
            .idempotency
            .iter()
            .rev()
            .find(|entry| entry.key == key && now.duration_since(entry.at) <= IDEMPOTENCY_TTL)?;
        let action_id = candidate.action_id.clone();
        drop(inner);
        let matched = self
            .status(device_id, &action_id)
            .filter(|record| record.kind == kind.as_str())?;
        Some(matched.id)
    }

    fn check_rate(&self, device_id: &str) -> Option<u64> {
        let mut inner = self.lock();
        let now = Instant::now();
        let window = inner.rate.entry(device_id.to_string()).or_default();
        while let Some(front) = window.front() {
            if now.duration_since(*front) > RATE_WINDOW {
                window.pop_front();
            } else {
                break;
            }
        }
        if window.len() >= RATE_LIMIT {
            let oldest = *window.front().unwrap_or(&now);
            let elapsed = now.duration_since(oldest);
            let remain = RATE_WINDOW.saturating_sub(elapsed).as_secs().max(1);
            return Some(remain);
        }
        window.push_back(now);
        None
    }

    fn audit_rejected(&self, db: &Arc<Db>, device: &MobileDevice, action: &str, code: &str) {
        audit(
            db,
            AuditEvent {
                subject: Some(device.id.clone()),
                reason_code: Some(code.to_string()),
                ..AuditEvent::new(
                    CATEGORY_ACTION,
                    EVENT_REMOTE_ACTION_REJECTED,
                    action,
                    RESULT_DENIED,
                )
            },
            false,
        );
    }
}

/// 清掉过期动作与幂等条目（调用方持锁）。
fn prune_locked(inner: &mut Inner) {
    let now = Instant::now();
    inner
        .actions
        .retain(|record| now.duration_since(record.created) <= ACTION_TTL);
    inner
        .idempotency
        .retain(|entry| now.duration_since(entry.at) <= IDEMPOTENCY_TTL);
}

/// 审计写入：失败只影响诊断，不改变动作结果（与 audit_events 的纪律一致）。
fn audit(db: &Arc<Db>, event: AuditEvent, high_risk: bool) {
    audit_events::record(db, event, high_risk);
}