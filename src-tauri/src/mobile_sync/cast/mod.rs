//! 手机投屏 3A：手机端推流、桌面端接收与渲染所需的状态与票据。
//!
//! 协议见 `docs/mobile/20-cast-streaming.md`。本模块只负责：
//! - 一次性票据的签发与核销（票据由已鉴权的 `/v1/cast/ticket` 换取）；
//! - 当前会话快照与统计（供 `mobile_cast_status` 与状态事件使用）；
//! - 把帧与状态推给前端的 Tauri 事件（`mobile-cast-frame` / `mobile-cast-state`）。
//!
//! 不做的事：不落盘、不做转码、不做多会话并发（同一时刻只允许一个投屏）。
//! 帧内容只在内存里保留最后一份，面板关闭即丢。

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rand::RngCore;
use serde::Serialize;
use tauri::Emitter;

pub mod protocol;

mod server;

pub use protocol::*;
pub use server::serve;

/// 前端事件名：最新一帧（data URL + 统计）。
pub const EVENT_FRAME: &str = "mobile-cast-frame";
/// 前端事件名：会话状态变化（开始 / 结束 / 错误）。
pub const EVENT_STATE: &str = "mobile-cast-state";

/// 票据表上限：正常只会有一张（点一次开始取一张），多留几张容忍重试。
const MAX_TICKETS: usize = 8;

/// 共享状态：HTTP 路由（发票据）与投屏监听（核销票据、推帧）共用。
#[derive(Clone, Default)]
pub struct CastState {
    inner: Arc<Mutex<CastInner>>,
}

/// 前端事件出口：把 `(事件名, JSON 载荷)` 推给 WebView。
///
/// 用闭包而不是直接存 `AppHandle`，是因为主管在测试里跑在 `MockRuntime` 上，
/// 而 `AppHandle<Wry>` 与 `AppHandle<MockRuntime>` 是不同类型；闭包把运行时差异
/// 挡在 `attach_app` 里，`CastState` 本身不必变成泛型。
pub type CastEmitter = Arc<dyn Fn(&str, serde_json::Value) + Send + Sync>;

#[derive(Default)]
struct CastInner {
    app: Option<CastEmitter>,
    tickets: HashMap<String, Ticket>,
    session: Option<SessionSnapshot>,
    listening: bool,
    port: Option<u16>,
    error: Option<String>,
    /// 停止当前会话的信号；没有会话时为 None。
    stop: Option<tokio::sync::oneshot::Sender<()>>,
}

struct Ticket {
    device_id: String,
    device_name: String,
    expires_at: Instant,
    /// 受控模式票据绑定的会话 ID；普通 3A 投屏票据为 None。
    control_session: Option<String>,
}

/// 票据核销后的记录（`take_ticket_full`）。
#[derive(Debug, Clone)]
pub struct TicketRecord {
    pub device_id: String,
    pub device_name: String,
    pub control_session: Option<String>,
}

/// 会话快照：`mobile_cast_status` 与会话事件共用的形状（字段全为可序列化基础类型）。
#[derive(Debug, Clone, Serialize)]
pub struct SessionSnapshot {
    /// 会话 ID（每次握手新生成）。
    pub session: String,
    pub device_id: String,
    pub device_name: String,
    /// `view`（3A 只读投屏）或 `control`（3B 受控模式）。
    pub mode: String,
    /// 受控模式授予的 scopes；只读投屏为空数组。
    pub control_scopes: Vec<String>,
    pub width: u32,
    pub height: u32,
    pub fps: f32,
    pub frames: u64,
    pub bytes: u64,
    pub started_at: String,
}

/// 投屏状态：命令层返回给前端；`enabled` 由命令层按手机接入开关填入。
#[derive(Debug, Clone, Serialize)]
pub struct CastStatus {
    pub enabled: bool,
    pub listening: bool,
    pub port: Option<u16>,
    pub fingerprint: String,
    pub error: Option<String>,
    pub session: Option<SessionSnapshot>,
}

impl CastState {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, CastInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 绑定 Tauri AppHandle：监听任务在后台线程里，靠它把事件推给前端。
    pub fn attach_app<R: tauri::Runtime>(&self, app: tauri::AppHandle<R>) {
        let emitter: CastEmitter = Arc::new(move |event: &str, payload: serde_json::Value| {
            if let Err(error) = app.emit(event, payload) {
                tracing::debug!("手机投屏事件发送失败（{event}）: {error}");
            }
        });
        self.lock().app = Some(emitter);
    }

    fn emit<T: Serialize + Clone>(&self, event: &str, payload: T) {
        // 不持锁 emit：前端回调可能触发 status 查询，持锁会自锁。
        let emitter = self.lock().app.clone();
        let Some(emitter) = emitter else {
            return;
        };
        match serde_json::to_value(&payload) {
            Ok(value) => emitter(event, value),
            Err(error) => tracing::debug!("手机投屏事件序列化失败（{event}）: {error}"),
        }
    }

    pub fn set_listening(&self, port: u16) {
        let mut inner = self.lock();
        inner.listening = true;
        inner.port = Some(port);
        inner.error = None;
    }

    pub fn set_stopped(&self, error: Option<String>) {
        let mut inner = self.lock();
        inner.listening = false;
        inner.port = None;
        inner.error = error;
        inner.stop = None;
    }

    /// 签发一次性票据（3A 只读投屏）。返回 (票据, 有效期秒数)；票据只在这里出现一次明文。
    pub fn issue_ticket(&self, device_id: &str, device_name: &str) -> (String, u64) {
        self.issue_ticket_with_control(device_id, device_name, None)
    }

    /// 签发一次性票据（3B 受控模式）：票据与会话 ID 绑定，只能配 v2 握手使用。
    pub fn issue_control_ticket(
        &self,
        device_id: &str,
        device_name: &str,
        control_session: &str,
    ) -> (String, u64) {
        self.issue_ticket_with_control(device_id, device_name, Some(control_session))
    }

    fn issue_ticket_with_control(
        &self,
        device_id: &str,
        device_name: &str,
        control_session: Option<&str>,
    ) -> (String, u64) {
        let mut bytes = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        let ticket = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
        let mut inner = self.lock();
        inner.tickets.retain(|_, t| t.expires_at > Instant::now());
        if inner.tickets.len() >= MAX_TICKETS {
            if let Some(oldest) = inner
                .tickets
                .iter()
                .min_by_key(|(_, t)| t.expires_at)
                .map(|(k, _)| k.clone())
            {
                inner.tickets.remove(&oldest);
            }
        }
        inner.tickets.insert(
            ticket.clone(),
            Ticket {
                device_id: device_id.to_string(),
                device_name: device_name.to_string(),
                expires_at: Instant::now() + Duration::from_secs(TICKET_TTL_SECS),
                control_session: control_session.map(|value| value.to_string()),
            },
        );
        (ticket, TICKET_TTL_SECS)
    }

    /// 核销票据（单次使用）：成功返回设备信息与会话绑定，失败/过期返回 None。
    pub fn take_ticket_full(&self, ticket: &str) -> Option<TicketRecord> {
        let mut inner = self.lock();
        let entry = inner.tickets.remove(ticket)?;
        if entry.expires_at <= Instant::now() {
            return None;
        }
        Some(TicketRecord {
            device_id: entry.device_id,
            device_name: entry.device_name,
            control_session: entry.control_session,
        })
    }

    /// 核销票据的兼容包装（只读投屏用）：不携带会话绑定信息。
    #[allow(dead_code)]
    pub fn take_ticket(&self, ticket: &str) -> Option<(String, String)> {
        self.take_ticket_full(ticket)
            .map(|record| (record.device_id, record.device_name))
    }

    /// 是否有正在进行的会话（用于拒绝第二个连接）。
    pub fn has_session(&self) -> bool {
        self.lock().session.is_some()
    }

    /// 开始会话；返回会话 ID。已有会话时返回 None（同一时刻只允许一个投屏）。
    ///
    /// `mode` 为 `view`（3A 只读）或 `control`（3B 受控）；受控模式附带 scopes。
    pub fn begin_session(
        &self,
        device_id: String,
        device_name: String,
        width: u32,
        height: u32,
        stop: tokio::sync::oneshot::Sender<()>,
        mode: &str,
        control_scopes: Vec<String>,
    ) -> Option<SessionSnapshot> {
        let mut inner = self.lock();
        if inner.session.is_some() {
            return None;
        }
        let snapshot = SessionSnapshot {
            session: uuid::Uuid::new_v4().simple().to_string(),
            device_id,
            device_name,
            mode: mode.to_string(),
            control_scopes,
            width,
            height,
            fps: 0.0,
            frames: 0,
            bytes: 0,
            started_at: crate::mobile_sync::now_iso(),
        };
        inner.session = Some(snapshot.clone());
        inner.stop = Some(stop);
        Some(snapshot)
    }

    /// 更新统计：`frames` 为累计帧数，`fps` 为最近平均帧率。
    pub fn update_stats(&self, frames: u64, bytes: u64, fps: f32, last_seq: u32) {
        let _ = last_seq;
        let mut inner = self.lock();
        if let Some(session) = inner.session.as_mut() {
            session.frames = frames;
            session.bytes = bytes;
            session.fps = fps;
        }
    }

    /// 结束会话并清空停止信号；返回结束时的快照供事件携带。
    pub fn end_session(&self) -> Option<SessionSnapshot> {
        let mut inner = self.lock();
        inner.stop = None;
        inner.session.take()
    }

    /// 请求停止当前会话（用户点「停止」）。无会话时返回 false。
    pub fn request_stop(&self) -> bool {
        let sender = {
            let mut inner = self.lock();
            inner.stop.take()
        };
        match sender {
            Some(sender) => {
                let _ = sender.send(());
                true
            }
            None => false,
        }
    }

    pub fn status(&self, enabled: bool, fingerprint: String) -> CastStatus {
        let inner = self.lock();
        CastStatus {
            enabled,
            listening: inner.listening,
            port: inner.port,
            fingerprint,
            error: inner.error.clone(),
            session: inner.session.clone(),
        }
    }

    /// 把最新一帧推给前端：`data` 为 `data:image/jpeg;base64,…`。
    pub fn emit_frame(&self, payload: CastFrameEvent) {
        self.emit(EVENT_FRAME, payload);
    }

    /// 推送会话状态（开始 / 结束 / 错误原因）。
    pub fn emit_state(&self, payload: CastStateEvent) {
        self.emit(EVENT_STATE, payload);
    }

    /// 会话开始/结束用的状态事件。
    pub fn state_event(&self, phase: &str, session: Option<SessionSnapshot>, error: Option<&str>) -> CastStateEvent {
        CastStateEvent {
            phase: phase.to_string(),
            session,
            error: error.map(|value| value.to_string()),
        }
    }
}

/// 一帧的推送载荷：base64 data URL 直接可给 `<img src>` 使用。
#[derive(Debug, Clone, Serialize)]
pub struct CastFrameEvent {
    pub session: String,
    pub seq: u32,
    pub width: u32,
    pub height: u32,
    pub bytes: usize,
    pub frames: u64,
    pub fps: f32,
    /// 帧的解码时刻（unix 毫秒），前端据此判断画面是否新鲜。
    pub ts: u64,
    pub data: String,
}

/// 会话状态事件的载荷：`phase` ∈ `live` / `ended`。
#[derive(Debug, Clone, Serialize)]
pub struct CastStateEvent {
    pub phase: String,
    pub session: Option<SessionSnapshot>,
    pub error: Option<String>,
}

/// 单调时钟折算的毫秒数，仅用于 fps 计算（跨平台、无负值）。
pub(crate) fn elapsed_ms(start: Instant) -> u64 {
    start.elapsed().as_millis().min(u128::from(u64::MAX)) as u64
}

/// 当前 unix 毫秒：前端用来判断帧是否新鲜。
pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}