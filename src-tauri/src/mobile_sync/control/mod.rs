//! 手机被控 3B 控制会话状态：待认证会话、grant 单次消费、活动会话与指令序号。
//!
//! 协议与边界见 `docs/mobile/22-android-remote-control.md` §4–§6。
//! 手机端 `RemoteSessionGate` 是状态机的最终事实源；这里维护桌面侧镜像、grant 校验、
//! 发送通道，并负责断线 / 空闲 / 时长的兜底收尾。

pub mod protocol;

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rand::RngCore;
use serde::Serialize;
use tauri::Emitter;
use tokio::sync::mpsc;

use crate::mobile_sync::cast::CastEmitter;
use protocol::*;

/// 前端事件名：控制会话状态变化（等待认证 / 已授权 / 受控中 / 已结束）。
pub const EVENT_CONTROL_STATE: &str = "mobile-control-state";

/// 待认证会话有效期（与 22 号文档 §5 一致）。
pub const DEFAULT_REQUEST_TTL: Duration = Duration::from_secs(120);
/// 单会话最长时长。
pub const DEFAULT_MAX_SESSION: Duration = Duration::from_secs(15 * 60);
/// 连续无输入多久结束会话。
pub const DEFAULT_IDLE_LIMIT: Duration = Duration::from_secs(5 * 60);
/// 控制指令发送通道容量。
pub const CONTROL_CHANNEL_CAPACITY: usize = 64;

/// 共享状态：HTTP 路由（会话请求 / 换票 / 取消）、cast 监听（握手消费 grant / 写指令）与命令层共用。
#[derive(Clone)]
pub struct ControlState {
    inner: Arc<Mutex<ControlInner>>,
    request_ttl: Duration,
    max_session: Duration,
    idle_limit: Duration,
}

impl Default for ControlState {
    fn default() -> Self {
        Self::new()
    }
}

impl ControlState {
    pub fn new() -> Self {
        Self::with_limits(DEFAULT_REQUEST_TTL, DEFAULT_MAX_SESSION, DEFAULT_IDLE_LIMIT)
    }

    /// 测试用：可注入更短的时限，验证过期 / 空闲逻辑。
    pub fn with_limits(request_ttl: Duration, max_session: Duration, idle_limit: Duration) -> Self {
        Self {
            inner: Arc::new(Mutex::new(ControlInner::default())),
            request_ttl,
            max_session,
            idle_limit,
        }
    }

    fn lock(&self) -> MutexGuard<'_, ControlInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 绑定 Tauri AppHandle：把 `mobile-control-state` 推给前端。
    pub fn attach_app<R: tauri::Runtime>(&self, app: tauri::AppHandle<R>) {
        let emitter: CastEmitter = Arc::new(move |event: &str, payload: serde_json::Value| {
            if let Err(error) = app.emit(event, payload) {
                tracing::debug!("手机控制事件发送失败（{event}）: {error}");
            }
        });
        self.lock().app = Some(emitter);
    }

    fn emit(&self, snapshot: &ControlSnapshot) {
        let emitter = self.lock().app.clone();
        let Some(emitter) = emitter else {
            return;
        };
        match serde_json::to_value(snapshot) {
            Ok(value) => emitter(EVENT_CONTROL_STATE, value),
            Err(error) => tracing::debug!("手机控制事件序列化失败: {error}"),
        }
    }

    /// 当前状态快照（顺带清理已过期的待认证会话）。
    pub fn snapshot(&self) -> ControlSnapshot {
        let (snapshot, ended) = {
            let mut inner = self.lock();
            let ended = Self::prune_expired(&mut inner, Instant::now());
            (Self::current_snapshot(&inner), ended)
        };
        if let Some(ended) = ended.as_ref() {
            self.emit(ended);
        }
        snapshot
    }

    /// 是否已有待认证或活动会话（供 3A 投屏票据路由与 3B 请求路由互斥判断）。
    pub fn is_busy(&self) -> bool {
        let (busy, ended) = {
            let mut inner = self.lock();
            let ended = Self::prune_expired(&mut inner, Instant::now());
            (inner.active.is_some() || inner.pending.is_some(), ended)
        };
        if let Some(ended) = ended.as_ref() {
            self.emit(ended);
        }
        busy
    }

    /// `POST /v1/control/session/request`：校验身份签名并创建待认证会话。
    pub fn request_session(
        &self,
        device_id: &str,
        device_name: &str,
        body: SessionRequestBody,
    ) -> Result<RequestOutcome, ControlError> {
        let verified = verify_session_request(&body).map_err(|code| match code {
            "invalid_scopes" => ControlError::InvalidScopes,
            "invalid_nonce" => ControlError::InvalidNonce,
            "invalid_identity" => ControlError::InvalidIdentity,
            "invalid_signature" => ControlError::InvalidSignature,
            _ => ControlError::InvalidRequest,
        })?;

        let now = Instant::now();
        let now_unix_ms = now_ms();
        let session_id = random_hex(16);
        let expires_at_unix_ms = now_unix_ms + duration_ms(self.request_ttl);
        let (result, ended, live) = {
            let mut inner = self.lock();
            let ended = Self::prune_expired(&mut inner, now);
            if inner.active.is_some() || inner.pending.is_some() {
                (Err(ControlError::Busy), ended, None)
            } else {
                let pending = PendingSession {
                    session_id: session_id.clone(),
                    device_id: device_id.to_string(),
                    device_name: device_name.to_string(),
                    device_uid: verified.device_uid,
                    nonce: verified.nonce.clone(),
                    scopes: verified.scopes.clone(),
                    identity_public_key: verified.identity_public_key,
                    identity_fingerprint: verified.identity_fingerprint,
                    created_at: now,
                    expires_at: now + self.request_ttl,
                    grant: None,
                    ticket_issued: false,
                };
                let snapshot = snapshot_from_pending(&pending, "waiting_auth", None);
                inner.last = None;
                inner.pending = Some(pending);
                (
                    Ok(RequestOutcome {
                        session_id,
                        nonce: verified.nonce,
                        expires_at: expires_at_unix_ms,
                        scopes: verified.scopes,
                    }),
                    ended,
                    Some(snapshot),
                )
            }
        };
        if let Some(snapshot) = ended.as_ref() {
            self.emit(snapshot);
        }
        if let Some(snapshot) = live.as_ref() {
            self.emit(snapshot);
        }
        result
    }

    /// `POST /v1/control/session/ticket`：校验并锁定 grant（签发绑定会话的票据）。
    pub fn authorize_grant(
        &self,
        device_id: &str,
        session_id: &str,
        grant: ControlGrant,
    ) -> Result<AuthorizedSession, ControlError> {
        let now = Instant::now();
        let now_unix_ms = now_ms();
        let (result, ended, live) = {
            let mut inner = self.lock();
            let ended = Self::prune_expired(&mut inner, now);
            if inner.active.is_some() {
                (Err(ControlError::Busy), ended, None)
            } else {
                match inner.pending.as_mut() {
                    None => {
                        let expired_last = inner.last.as_ref().is_some_and(|last| {
                            last.session_id.as_deref() == Some(session_id)
                                && last.device_id.as_deref() == Some(device_id)
                                && last.error.as_deref() == Some("request_expired")
                        });
                        if expired_last {
                            (Err(ControlError::SessionExpired), ended, None)
                        } else {
                            (Err(ControlError::SessionNotFound), ended, None)
                        }
                    }
                    Some(pending)
                        if pending.session_id != session_id || pending.device_id != device_id =>
                    {
                        (Err(ControlError::SessionNotFound), ended, None)
                    }
                    Some(pending) if pending.expires_at <= now => {
                        (Err(ControlError::SessionExpired), ended, None)
                    }
                    Some(pending) if pending.ticket_issued || pending.grant.is_some() => {
                        (Err(ControlError::GrantConsumed), ended, None)
                    }
                    Some(pending) => {
                        match validate_grant(
                            &grant,
                            &pending.session_id,
                            &pending.nonce,
                            &pending.device_uid,
                            &pending.scopes,
                            &pending.identity_public_key,
                            now_unix_ms,
                        ) {
                            Ok(()) => {
                                pending.grant = Some(grant);
                                pending.ticket_issued = true;
                                let snapshot = snapshot_from_pending(pending, "authorized", None);
                                (
                                    Ok(AuthorizedSession {
                                        session_id: session_id.to_string(),
                                        scopes: pending.scopes.clone(),
                                    }),
                                    ended,
                                    Some(snapshot),
                                )
                            }
                            Err(reject) => (Err(map_grant_reject(reject)), ended, None),
                        }
                    }
                }
            }
        };
        if let Some(snapshot) = ended.as_ref() {
            self.emit(snapshot);
        }
        if let Some(snapshot) = live.as_ref() {
            self.emit(snapshot);
        }
        result
    }

    /// 手机端完成 v2 握手：核验并**消费** grant，注册活动会话与指令发送通道。
    ///
    /// 必须在 `CastState::take_ticket_full` 之后调用（票据已核销）。
    #[allow(clippy::too_many_arguments)]
    pub fn activate(
        &self,
        device_id: &str,
        session_id: &str,
        scopes: &[String],
        grant: ControlGrant,
        cmd_tx: mpsc::Sender<Vec<u8>>,
    ) -> Result<ControlSnapshot, ControlError> {
        let now = Instant::now();
        let now_unix_ms = now_ms();
        let normalized_scopes = normalize_scopes(scopes).map_err(|_| ControlError::GrantScopeMismatch)?;
        let (result, ended) = {
            let mut inner = self.lock();
            let ended = Self::prune_expired(&mut inner, now);
            if let Some(active) = inner.active.as_ref() {
                let error = if active.session_id == session_id {
                    ControlError::GrantConsumed
                } else {
                    ControlError::Busy
                };
                (Err(error), ended)
            } else {
                let outcome = match inner.pending.as_ref() {
                    None => {
                        let expired_last = inner.last.as_ref().is_some_and(|last| {
                            last.session_id.as_deref() == Some(session_id)
                                && last.device_id.as_deref() == Some(device_id)
                                && last.error.as_deref() == Some("request_expired")
                        });
                        if expired_last {
                            Err(ControlError::SessionExpired)
                        } else {
                            Err(ControlError::SessionNotFound)
                        }
                    }
                    Some(pending)
                        if pending.session_id != session_id || pending.device_id != device_id =>
                    {
                        Err(ControlError::SessionNotFound)
                    }
                    Some(pending) if pending.expires_at <= now => {
                        Err(ControlError::SessionExpired)
                    }
                    Some(pending) if !pending.ticket_issued => Err(ControlError::GrantInvalid),
                    Some(pending) if pending.grant.as_ref() != Some(&grant) => {
                        Err(ControlError::GrantConsumed)
                    }
                    Some(pending) => match validate_grant(
                        &grant,
                        &pending.session_id,
                        &pending.nonce,
                        &pending.device_uid,
                        &normalized_scopes,
                        &pending.identity_public_key,
                        now_unix_ms,
                    ) {
                        Ok(()) if pending.scopes != normalized_scopes => {
                            Err(ControlError::GrantScopeMismatch)
                        }
                        Ok(()) => {
                            let pending = inner.pending.take().expect("pending checked above");
                            let active = ActiveSession {
                                session_id: pending.session_id.clone(),
                                device_id: pending.device_id.clone(),
                                device_name: pending.device_name.clone(),
                                device_uid: pending.device_uid.clone(),
                                scopes: pending.scopes.clone(),
                                identity_fingerprint: pending.identity_fingerprint.clone(),
                                started_at: now,
                                started_at_iso: crate::mobile_sync::now_iso(),
                                max_until: now + self.max_session,
                                idle_deadline: now + self.idle_limit,
                                next_seq: 0,
                                input_sent: 0,
                                cmd_tx,
                            };
                            let snapshot = snapshot_from_active(&active, "active", None);
                            inner.last = None;
                            inner.active = Some(active);
                            Ok(snapshot)
                        }
                        Err(reject) => Err(map_grant_reject(reject)),
                    },
                };
                (outcome, ended)
            }
        };
        if let Some(snapshot) = ended.as_ref() {
            self.emit(snapshot);
        }
        match result {
            Ok(snapshot) => {
                self.emit(&snapshot);
                Ok(snapshot)
            }
            Err(error) => Err(error),
        }
    }

    /// 发送一条输入指令：校验语义、分配会话内递增 `seq`、进入发送通道。
    pub fn send_input(&self, input: ControlInput) -> Result<ControlSendResult, ControlError> {
        let now = Instant::now();
        let mut inner = self.lock();
        let Some(active) = inner.active.as_mut() else {
            return Err(ControlError::NotActive);
        };
        if now >= active.max_until || now >= active.idle_deadline {
            return Err(ControlError::SessionExpired);
        }
        let Some(seq) = active.next_seq.checked_add(1) else {
            return Err(ControlError::InvalidCommand);
        };
        let session = active.session_id.clone();
        let command = match input {
            ControlInput::Tap { x, y } => ControlCommand::Tap { session, seq, x, y },
            ControlInput::Long { x, y, ms } => ControlCommand::Long {
                session,
                seq,
                x,
                y,
                ms,
            },
            ControlInput::Swipe { pts, ms } => ControlCommand::Swipe {
                session,
                seq,
                pts,
                ms,
            },
            ControlInput::Key { key } => ControlCommand::Key { session, seq, key },
        };
        validate_input(&command).map_err(|_| ControlError::InvalidCommand)?;
        let frame = encode_control_frame(&command).map_err(|_| ControlError::InvalidCommand)?;
        use tokio::sync::mpsc::error::TrySendError;
        match active.cmd_tx.try_send(frame) {
            Ok(()) => {
                active.next_seq = seq;
                active.input_sent += 1;
                active.idle_deadline = now + self.idle_limit;
                Ok(ControlSendResult { seq })
            }
            Err(TrySendError::Full(_)) => Err(ControlError::Busy),
            Err(TrySendError::Closed(_)) => Err(ControlError::NotActive),
        }
    }

    /// 手机取消尚未进入活动状态的会话（`POST /v1/control/session/cancel`）。
    pub fn cancel(
        &self,
        device_id: &str,
        session_id: &str,
        reason: &str,
    ) -> Result<(), ControlError> {
        let reason = sanitize_reason(reason);
        let (result, ended) = {
            let mut inner = self.lock();
            let ended_now = Self::prune_expired(&mut inner, Instant::now());
            if inner
                .active
                .as_ref()
                .is_some_and(|active| active.session_id == session_id)
            {
                (Err(ControlError::CancelNotAllowed), ended_now)
            } else {
                match inner.pending.as_ref() {
                    Some(pending) if pending.session_id == session_id => {
                        if pending.device_id != device_id {
                            (Err(ControlError::SessionNotFound), ended_now)
                        } else {
                            let pending = inner.pending.take().expect("pending checked above");
                            let snapshot = snapshot_from_pending(&pending, "ended", Some(&reason));
                            inner.last = Some(snapshot.clone());
                            (Ok(()), ended_now.or(Some(snapshot)))
                        }
                    }
                    Some(_) => (Err(ControlError::SessionNotFound), ended_now),
                    None => {
                        let idempotent = inner
                            .last
                            .as_ref()
                            .is_some_and(|last| last.session_id.as_deref() == Some(session_id));
                        if idempotent {
                            (Ok(()), ended_now)
                        } else {
                            (Err(ControlError::SessionNotFound), ended_now)
                        }
                    }
                }
            }
        };
        if let Some(snapshot) = ended.as_ref() {
            self.emit(snapshot);
        }
        result
    }

    /// 检查桌面侧兜底时限：到达 15 分钟或连续 5 分钟无输入时结束活动会话。
    pub fn check_deadlines(&self) -> Option<String> {
        let now = Instant::now();
        let (reason, snapshot) = {
            let mut inner = self.lock();
            let Some(active) = inner.active.as_ref() else {
                return None;
            };
            let reason = if now >= active.max_until {
                "max_duration"
            } else if now >= active.idle_deadline {
                "idle_timeout"
            } else {
                return None;
            };
            let active = inner.active.take().expect("active checked above");
            let snapshot = snapshot_from_active(&active, "ended", Some(reason));
            inner.last = Some(snapshot.clone());
            (reason.to_string(), snapshot)
        };
        self.emit(&snapshot);
        Some(reason)
    }

    /// 结束指定会话（活动或待认证），用于连接收尾；返回结束快照（不存在/不匹配时为 None）。
    pub fn end_session(&self, session_id: &str, reason: &str) -> Option<ControlSnapshot> {
        let reason = sanitize_reason(reason);
        let snapshot = {
            let mut inner = self.lock();
            if inner
                .active
                .as_ref()
                .is_some_and(|active| active.session_id == session_id)
            {
                let active = inner.active.take().expect("active checked above");
                let snapshot = snapshot_from_active(&active, "ended", Some(&reason));
                inner.last = Some(snapshot.clone());
                Some(snapshot)
            } else if inner
                .pending
                .as_ref()
                .is_some_and(|pending| pending.session_id == session_id)
            {
                let pending = inner.pending.take().expect("pending checked above");
                let snapshot = snapshot_from_pending(&pending, "ended", Some(&reason));
                inner.last = Some(snapshot.clone());
                Some(snapshot)
            } else {
                None
            }
        };
        if let Some(snapshot) = snapshot.as_ref() {
            self.emit(snapshot);
        }
        snapshot
    }

    /// 监听退出 / 应用退出时无条件结束当前活动与待认证会话。
    pub fn shutdown(&self, reason: &str) {
        let reason = sanitize_reason(reason);
        let snapshots: Vec<ControlSnapshot> = {
            let mut inner = self.lock();
            let mut ended = Vec::new();
            if let Some(active) = inner.active.take() {
                let snapshot = snapshot_from_active(&active, "ended", Some(&reason));
                inner.last = Some(snapshot.clone());
                ended.push(snapshot);
            }
            if let Some(pending) = inner.pending.take() {
                let snapshot = snapshot_from_pending(&pending, "ended", Some(&reason));
                inner.last = Some(snapshot.clone());
                ended.push(snapshot);
            }
            ended
        };
        for snapshot in snapshots {
            self.emit(&snapshot);
        }
    }

    fn current_snapshot(inner: &ControlInner) -> ControlSnapshot {
        if let Some(active) = inner.active.as_ref() {
            snapshot_from_active(active, "active", None)
        } else if let Some(pending) = inner.pending.as_ref() {
            let phase = if pending.ticket_issued {
                "authorized"
            } else {
                "waiting_auth"
            };
            snapshot_from_pending(pending, phase, None)
        } else if let Some(last) = inner.last.as_ref() {
            last.clone()
        } else {
            ControlSnapshot::idle()
        }
    }

    fn prune_expired(inner: &mut ControlInner, now: Instant) -> Option<ControlSnapshot> {
        let expired = inner
            .pending
            .as_ref()
            .is_some_and(|pending| pending.expires_at <= now);
        if !expired {
            return None;
        }
        let pending = inner.pending.take().expect("pending checked above");
        let snapshot = snapshot_from_pending(&pending, "ended", Some("request_expired"));
        inner.last = Some(snapshot.clone());
        Some(snapshot)
    }
}

struct ControlInner {
    app: Option<CastEmitter>,
    pending: Option<PendingSession>,
    active: Option<ActiveSession>,
    /// 最近一次结束快照，供 UI 在结束后仍能看到原因；新请求开始时清空。
    last: Option<ControlSnapshot>,
}

impl Default for ControlInner {
    fn default() -> Self {
        Self {
            app: None,
            pending: None,
            active: None,
            last: None,
        }
    }
}

struct PendingSession {
    session_id: String,
    device_id: String,
    device_name: String,
    device_uid: String,
    nonce: String,
    scopes: Vec<String>,
    identity_public_key: Vec<u8>,
    identity_fingerprint: String,
    #[allow(dead_code)]
    created_at: Instant,
    expires_at: Instant,
    grant: Option<ControlGrant>,
    ticket_issued: bool,
}

struct ActiveSession {
    session_id: String,
    device_id: String,
    device_name: String,
    device_uid: String,
    scopes: Vec<String>,
    identity_fingerprint: String,
    started_at: Instant,
    started_at_iso: String,
    max_until: Instant,
    idle_deadline: Instant,
    next_seq: u32,
    input_sent: u64,
    cmd_tx: mpsc::Sender<Vec<u8>>,
}

/// 桌面侧状态快照（`mobile_control_status` 与 `mobile-control-state` 事件共用）。
#[derive(Debug, Clone, Serialize)]
pub struct ControlSnapshot {
    /// `idle` / `waiting_auth` / `authorized` / `active` / `ended`
    pub phase: String,
    pub session_id: Option<String>,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub scopes: Vec<String>,
    pub identity_fingerprint: Option<String>,
    pub started_at: Option<String>,
    pub inputs_sent: u64,
    /// 结束原因（`auth_cancelled` / `idle_timeout` / `stopped` 等）；非结束态为 None。
    pub error: Option<String>,
}

impl ControlSnapshot {
    fn idle() -> Self {
        Self {
            phase: "idle".to_string(),
            session_id: None,
            device_id: None,
            device_name: None,
            scopes: Vec::new(),
            identity_fingerprint: None,
            started_at: None,
            inputs_sent: 0,
            error: None,
        }
    }
}

/// `request_session` 成功后的返回。
#[derive(Debug, Clone, Serialize)]
pub struct RequestOutcome {
    pub session_id: String,
    pub nonce: String,
    /// unix 毫秒。
    pub expires_at: u64,
    pub scopes: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct AuthorizedSession {
    pub session_id: String,
    pub scopes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ControlSendResult {
    pub seq: u32,
}

/// 控制域稳定错误码（HTTP 路由与命令层共用）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlError {
    Disabled,
    Busy,
    InvalidRequest,
    InvalidScopes,
    InvalidNonce,
    InvalidIdentity,
    InvalidSignature,
    SessionNotFound,
    SessionExpired,
    GrantInvalid,
    GrantExpired,
    GrantScopeMismatch,
    GrantConsumed,
    CancelNotAllowed,
    NotActive,
    InvalidCommand,
}

impl ControlError {
    pub fn code(self) -> &'static str {
        match self {
            ControlError::Disabled => "control_disabled",
            ControlError::Busy => "control_busy",
            ControlError::InvalidRequest => "invalid_request",
            ControlError::InvalidScopes => "invalid_scopes",
            ControlError::InvalidNonce => "invalid_nonce",
            ControlError::InvalidIdentity => "invalid_identity",
            ControlError::InvalidSignature => "invalid_signature",
            ControlError::SessionNotFound => "control_session_not_found",
            ControlError::SessionExpired => "control_session_expired",
            ControlError::GrantInvalid => "grant_invalid",
            ControlError::GrantExpired => "grant_expired",
            ControlError::GrantScopeMismatch => "grant_scope_mismatch",
            ControlError::GrantConsumed => "grant_consumed",
            ControlError::CancelNotAllowed => "control_active",
            ControlError::NotActive => "control_not_active",
            ControlError::InvalidCommand => "invalid_command",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            ControlError::Disabled => "手机接入未开启，无法接受远程控制",
            ControlError::Busy => "已有投屏或受控会话在进行，请先停止",
            ControlError::InvalidRequest => "请求格式不正确",
            ControlError::InvalidScopes => "请求的权限范围不受支持",
            ControlError::InvalidNonce => "会话随机数格式不正确",
            ControlError::InvalidIdentity => "设备身份公钥或指纹无效",
            ControlError::InvalidSignature => "设备请求签名校验失败",
            ControlError::SessionNotFound => "受控会话不存在或不属于该设备",
            ControlError::SessionExpired => "受控会话已过期，请重新发起",
            ControlError::GrantInvalid => "本机认证授权无效",
            ControlError::GrantExpired => "本机认证授权已过期，请重新认证",
            ControlError::GrantScopeMismatch => "授权范围与请求不一致",
            ControlError::GrantConsumed => "本机认证授权已被使用",
            ControlError::CancelNotAllowed => "会话已进入受控状态，请在手机通知栏或桌面断开",
            ControlError::NotActive => "当前没有进行中的受控会话",
            ControlError::InvalidCommand => "控制指令不合法",
        }
    }

    pub fn status(self) -> u16 {
        match self {
            ControlError::Disabled => 503,
            ControlError::Busy | ControlError::GrantConsumed | ControlError::CancelNotAllowed => 409,
            ControlError::SessionNotFound => 404,
            ControlError::SessionExpired | ControlError::GrantExpired => 410,
            ControlError::InvalidIdentity
            | ControlError::InvalidSignature
            | ControlError::GrantInvalid
            | ControlError::GrantScopeMismatch => 401,
            _ => 400,
        }
    }
}

fn map_grant_reject(reject: GrantReject) -> ControlError {
    match reject {
        GrantReject::Expired => ControlError::GrantExpired,
        GrantReject::ScopeMismatch => ControlError::GrantScopeMismatch,
        _ => ControlError::GrantInvalid,
    }
}

fn snapshot_from_pending(pending: &PendingSession, phase: &str, error: Option<&str>) -> ControlSnapshot {
    ControlSnapshot {
        phase: phase.to_string(),
        session_id: Some(pending.session_id.clone()),
        device_id: Some(pending.device_id.clone()),
        device_name: Some(pending.device_name.clone()),
        scopes: pending.scopes.clone(),
        identity_fingerprint: Some(pending.identity_fingerprint.clone()),
        started_at: None,
        inputs_sent: 0,
        error: error.map(|value| value.to_string()),
    }
}

fn snapshot_from_active(active: &ActiveSession, phase: &str, error: Option<&str>) -> ControlSnapshot {
    ControlSnapshot {
        phase: phase.to_string(),
        session_id: Some(active.session_id.clone()),
        device_id: Some(active.device_id.clone()),
        device_name: Some(active.device_name.clone()),
        scopes: active.scopes.clone(),
        identity_fingerprint: Some(active.identity_fingerprint.clone()),
        started_at: Some(active.started_at_iso.clone()),
        inputs_sent: active.input_sent,
        error: error.map(|value| value.to_string()),
    }
}

fn random_hex(bytes_len: usize) -> String {
    let mut bytes = vec![0u8; bytes_len];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

fn duration_ms(duration: Duration) -> u64 {
    duration.as_millis().min(u128::from(u64::MAX)) as u64
}

/// 结束原因只保留安全的 ASCII 标识，未知内容统一记为 `cancelled`。
fn sanitize_reason(reason: &str) -> String {
    const ALLOWED: [&str; 16] = [
        "auth_cancelled",
        "auth_failed",
        "auth_timeout",
        "unsupported",
        "projection_denied",
        "user_cancelled",
        "client_error",
        "request_expired",
        "idle_timeout",
        "max_duration",
        "stopped",
        "connection_closed",
        "invalid_frame_header",
        "protocol_violation",
        "service_stopped",
        "busy",
    ];
    if ALLOWED.contains(&reason) {
        reason.to_string()
    } else if reason.starts_with("connection_closed") {
        "connection_closed".to_string()
    } else {
        "cancelled".to_string()
    }
}