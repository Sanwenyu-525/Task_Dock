//! 手机端配对与局域网连接（v0.16，2026-11-12 起传输硬切 TLS）。
//!
//! 设计边界（对应 docs/mobile/01-architecture.md 与 MOBILE_STACK.md §3）：
//! - 桌面端是配对授权中心：只有用户显式开启「允许手机连接」后才监听局域网 IPv4；
//! - 配对使用**一次性 6 位码 + 120 秒窗口 + 最多 5 次尝试**，成功后签发高熵设备令牌；
//! - 数据库只保存令牌的 SHA-256 哈希，明文令牌只在配对响应里返回一次，绝不写日志；
//! - 传输为 **TLS-only**（`mobile_sync::tls` 的自签证书 + schannel，v2 协议）：
//!   不保留任何明文监听、不做静默降级；手机端以证书 SPKI SHA-256 指纹固定桌面端身份，
//!   指纹通过配对二维码（`tls=` 参数）离线送达；
//! - 服务只接受配对与连通性探测（`/v1/ping`），不提供任何业务数据读写；
//! - 撤销设备写 `revoked_at` 软删除，已撤销令牌立即失效；
//! - 所有网络任务可取消：应用退出信号、设置关闭、端口变更都会让监听循环退出。
//!
//! 安全约束：
//! - 牌令牌比较走常量时间；配对码比较同样不使用 `==`；
//! - 请求体上限 4KB、头部读取超时、请求处理超时、连接/在途并发上限；
//! - 日志不记录请求体、配对码、令牌、设备名与精确设备指纹；TLS 指纹是公开值可记录。

// UDP 默认路由探测只保留在非 Windows 平台的候选枚举里；Windows 用
// GetAdaptersAddresses 枚举全部单播 IPv4（见 enumerate_ipv4_candidates）。
#[cfg(not(windows))]
use std::net::UdpSocket;

use std::net::Ipv4Addr;

use std::sync::{Arc, Mutex, MutexGuard};

use std::time::{Duration, Instant};

use chrono::{SecondsFormat, Utc};

use serde::{Deserialize, Serialize};

use sha2::{Digest, Sha256};

use uuid::Uuid;

use crate::db::{Db, Settings};

use crate::error::{AppError, AppResult};

pub mod files;

pub mod server;
pub(crate) mod change_notifier;

pub mod sync;

/// 小说空间（只读）同步：v170 触发器 / 回填与三个只读实体的 pull 载荷。
pub mod novel_sync;

/// 变更日志保留期整理（P1）：90 天以上的中间历史折叠为每条记录保留最新一行。
pub mod retention;

pub mod tls;

/// 手机投屏 3A（手机端推流 → 桌面窗口）：票据、帧协议与独立 TLS 监听。
/// 协议与边界见 `docs/mobile/20-cast-streaming.md`。
pub mod cast;

/// 手机被控 3B 的桌面侧会话门禁：请求授权、grant 校验/一次性消费、活跃会话与输入发送。
/// 协议与边界见 `docs/mobile/22-android-remote-control.md`。
pub mod control;

/// 远程动作通道（S4.1）：手机提交白名单动作、桌面执行并回传状态。
/// 端点与边界见 `docs/mobile/21-remote-actions.md`。
pub mod remote_actions;

mod supervisor;
pub use supervisor::{shutdown, spawn_supervisor};

// 安全审计写入路径（security_audit_log，v82）：5 类配对/鉴权事件的落点。
pub(crate) mod audit_events;

/// 协议版本：手机端据此拒绝不兼容的桌面端。
///
/// v2（2026-11-12）：传输硬切 TLS-only + SPKI 指纹固定。v1 客户端连 v2 服务端会
/// 在 TLS 握手处失败（不再有明文监听），需要升级 APK 并重新配对。
pub const API_VERSION: u32 = 2;

/// 配对码有效期：足够用户扫码/输码，又限制可暴力尝试窗口。
pub const PAIRING_TTL_SECS: u64 = 120;

/// 单个配对会话允许的错误尝试次数；超过后必须重新生成配对码。
pub const MAX_PAIR_ATTEMPTS: u32 = 5;

/// 实例 ID 的内部设置键（不是公开设置键，不进入 ALLOWED_KEYS）。
const INSTANCE_KEY: &str = "mobile_sync_instance_id";

/// 设备名/平台字段的展示上限，防止异常客户端写入超长文本。
const MAX_DEVICE_NAME_CHARS: usize = 64;

const MAX_PLATFORM_CHARS: usize = 32;

/// 安装级设备标识：UUID 为 36 位；下限避免过短值碰撞后误撤销其他设备。
const MIN_DEVICE_UID_CHARS: usize = 8;

const MAX_DEVICE_UID_CHARS: usize = 64;

// rusqlite OptionalExtension 是可选结果所需
use rusqlite::OptionalExtension;

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
