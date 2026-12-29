//! 手机接入 HTTPS 监听（局域网 IPv4：配对、探测与加密同步；v2 起 TLS-only）。
//!
//! 与 `agents/http_ingest` 的相同点：hyper 1.x、头部读取超时、请求体上限、
//! 连接/在途并发上限、退出信号驱动关闭。不同点：
//! - 绑定 `0.0.0.0`（由设置开关控制），不绑定回环；
//! - 每条连接先经 `mobile_sync::tls` 的自签证书 acceptor 完成 TLS 握手，
//!   **不存在明文回退**：明文客户端在握手处被拒绝（fail-closed）；
//! - 路由：`/v1/health`、`/v1/pair`、`/v1/ping`、同步的 `/v1/changes`、`/v1/ops`，
//!   以及文件互传的 `/v1/files`、`/v1/files/{id}/chunk/{index}`、`.../complete`、`.../delete`；
//!   `/v1/catalog`（工作流/场景只读目录）与 `/v1/actions`（白名单远程动作）；
//! - 配对接口无鉴权（凭一次性码），其余接口用 Bearer 设备令牌；
//! - 同步与文件载荷用设备令牌哈希派生的密钥做 XSalsa20-Poly1305 加密，业务数据不明文上线。

use std::collections::HashMap;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::header::{ALLOW, AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE};
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::db::Db;
use crate::error::AppError;
use crate::mobile_sync::cast::CastState;
use crate::mobile_sync::files;
use crate::mobile_sync::sync::{
    apply_push_with_trace, decrypt_envelope, derive_key, encrypt_envelope, pull_with_entities,
    pull_with_trace,
    PushRequest, AAD_PULL, AAD_PUSH, MAX_PULL_LIMIT, MAX_PUSH_OPS, SYNC_MAX_BODY,
};
use crate::mobile_sync::tls::TlsIdentity;
use crate::mobile_sync::{
    authenticate_device, complete_pairing, hash_token, MobileDevice, MobileSyncState, PairFailure,
    PairRequest, API_VERSION,
};
use crate::shelf;

/// 配对/探测请求体上限：只接受很小的 JSON，杜绝大包占用内存。
const MAX_BODY: usize = 4 * 1024;
/// 同时存活连接上限；手机端只会有一个配对/心跳连接。
const MAX_CONNECTIONS: usize = 16;
/// 同时处理中的请求上限；超出返回 429 + Retry-After。
const MAX_INFLIGHT: usize = 8;
/// TLS 握手独立超时：TCP 已建立但不发送握手数据的客户端（扫描器、半开连接、
/// 断网但未 RST 的客户端）必须在有限时间内被释放，否则 16 个连接额度会被
/// 慢慢占满，正常手机再也连不上。5 秒覆盖局域网与移动网络的正常握手。
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const HEADER_TIMEOUT: Duration = Duration::from_secs(5);
const BODY_TIMEOUT: Duration = Duration::from_secs(5);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// 单个分块请求体上限：192KB 明文 base64 后约 256KB，信封 JSON 再留一倍余量。
const FILE_CHUNK_BODY_MAX: usize = 512 * 1024;

pub(crate) struct ServerCtx {
    pub(crate) db: Arc<Db>,
    pub(crate) state: MobileSyncState,
    pub(crate) request_sem: Arc<Semaphore>,
    pub(crate) change_notifier: Arc<crate::mobile_sync::change_notifier::ChangeNotifier>,
    pub(crate) notification_slots: notification_routes::NotificationSlots,
    /// TLS-only 身份：所有连接必须先过这一关，没有明文路径。
    pub(crate) tls: TlsIdentity,
    /// 按设备会话关联的链路 ID：同一设备一次同步周期内的分页 pull / push /
    /// 后续 pull 共用同一 trace_id。只用于诊断事件关联，**不参与鉴权**；
    /// 进程内有界 Map，撤销设备后不主动清理（条目数受配对设备数约束）。
    pub(crate) trace_sessions: Arc<Mutex<HashMap<String, String>>>,
    /// 手机投屏状态：仅用于签发票据（帧流在独立端口，见 `mobile_sync::cast`）。
    pub(crate) cast: CastState,
    /// 手机被控状态：会话请求/票据/取消路由与投屏监听共用（见 `mobile_sync::control`）。
    pub(crate) control: crate::mobile_sync::control::ControlState,
    /// 远程动作状态：白名单动作的提交与查询（见 `mobile_sync::remote_actions`）。
    pub(crate) actions: crate::mobile_sync::remote_actions::RemoteActions,
}

/// 会话 trace 映射的条目上限：配对设备数量很少，超限后淘汰一个任意旧条目兜底。
const MAX_TRACE_SESSIONS: usize = 32;

mod auth;
mod cast_routes;
mod control_routes;
mod action_routes;
mod catalog_routes;
mod file_handlers;
mod file_routes;
/// 解析本次同步请求应使用的链路 ID（按设备会话关联）：
///
/// - 外部传入合法（16 位小写 hex）→ 采用并记入会话，后续请求沿用；
/// - 非法 / 缺失 → 沿用本设备已有会话 trace；仍无则新生成；
/// - 非法值静默丢弃，**不拒绝请求、不透传原值**；trace 绝不进入鉴权判断。
///
/// 显式传参：返回值随 pull/push 参数与诊断事件携带，跨 `.await` 不依赖线程局部上下文。
mod http;
mod novel_receipt_routes;
mod notification_routes;
mod pairing;
mod router;
mod serve;
mod sync;

pub use auth::*;
pub use cast_routes::*;
pub use control_routes::*;
pub use action_routes::*;
pub use catalog_routes::*;
pub use file_handlers::*;
pub use file_routes::*;
pub use http::*;
pub use novel_receipt_routes::*;
pub use pairing::*;
pub use router::*;
pub use serve::*;
pub use sync::*;

#[cfg(test)]
mod tests;
