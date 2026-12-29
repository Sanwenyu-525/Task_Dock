//! 手机投屏（3A）帧协议 v1：端口推导、握手校验、帧头编解码。
//!
//! 全部是纯函数，不碰 IO 与状态，便于单测；协议定义见
//! `docs/mobile/20-cast-streaming.md` §3–§4。

use crate::mobile_sync::control::protocol::{
    is_valid_hex_32, normalize_scopes, ControlGrant,
};

/// 协议版本（3A 只读投屏）。
pub const PROTOCOL_VERSION: u32 = 1;
/// 协议版本（3B 受控模式：v1 + session_id / scopes / grant）。
pub const PROTOCOL_VERSION_CONTROL: u32 = 2;

/// 握手行上限：一行 JSON，超过即视为异常客户端（不读入内存）。
pub const MAX_HANDSHAKE_BYTES: usize = 2048;

/// 单帧上限（含 8 字节帧头）。手机端 1280 长边 q=70 实际 120–250KB，2MB 留足余量。
pub const MAX_FRAME_BYTES: u32 = 2 * 1024 * 1024;

/// 帧头长度：`len u32` + `seq u32`，均大端。
pub const FRAME_HEADER_LEN: usize = 8;

/// 一次性票据有效期：够手机点开始到连上，又限制被窃取后的可用窗口。
pub const TICKET_TTL_SECS: u64 = 60;

/// 桌面告知手机端的目标帧率上限（手机端还会按自身 5fps 节奏取样）。
pub const DEFAULT_MAX_FPS: u32 = 10;

/// 已被其它服务占用的端口：cast 端口推导时必须避开。
///
/// - `47821`：`http_ingest`（桌面本机采集入口）；
/// - `47822`：手机接入的**默认**端口。用户把接入端口改到别处时它空着，但仍是
///   `docs/mobile/06-pairing.md` 里写死的默认值，投屏不该占它（第二实例/端口转发
///   规则最容易在这里撞车）；
/// - `47911`：Agent API。
const RESERVED_PORTS: [u16; 3] = [47821, 47822, 47911];

/// 由手机接入端口推导投屏端口：`base+1` 起，跳过保留端口与越界值，最多试 9 个。
///
/// 不新增设置键的原因见 20 文 §2：3A 只需要一个确定的、不与既有服务冲突的端口。
pub fn cast_port_for(base: u16) -> Option<u16> {
    (1..=9u16)
        .filter_map(|step| base.checked_add(step))
        .find(|port| !RESERVED_PORTS.contains(port))
}

/// 握手拒绝原因：直接映射为回给手机端的稳定错误码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HandshakeReject {
    /// 不是合法 JSON 对象，或字段类型不对。
    Invalid,
    /// 超过 [`MAX_HANDSHAKE_BYTES`]。
    TooLong,
    /// `v` 不是本端支持的版本。
    UnsupportedVersion,
    /// 票据格式不对（32 位小写 hex）；是否存在由状态层判断。
    InvalidTicket,
    /// `fmt` 不是 `jpeg`（只支持 JPEG）。
    UnsupportedFormat,
    /// v2 握手的受控字段缺失 / 形状不对（session_id / scopes / grant）。
    InvalidControl,
}

impl HandshakeReject {
    pub fn code(self) -> &'static str {
        match self {
            HandshakeReject::Invalid => "invalid_handshake",
            HandshakeReject::TooLong => "handshake_too_long",
            HandshakeReject::UnsupportedVersion => "unsupported_version",
            HandshakeReject::InvalidTicket => "invalid_ticket",
            HandshakeReject::UnsupportedFormat => "unsupported_format",
            HandshakeReject::InvalidControl => "invalid_control",
        }
    }
}

/// 手机端握手行（`\n` 结尾的 UTF-8 JSON）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct Handshake {
    pub v: u32,
    pub ticket: String,
    /// 手机安装级标识，仅用于展示与审计，不参与鉴权（鉴权靠票据绑定的设备）。
    #[serde(default)]
    pub device: String,
    /// 画面宽高，未知时可为 0。
    #[serde(default)]
    pub w: u32,
    #[serde(default)]
    pub h: u32,
    #[serde(default)]
    pub fmt: String,
    /// 手机端自身的目标帧率，桌面只用它做展示。
    #[serde(default)]
    pub fps: u32,
    /// v2 受控字段：会话 ID（32 位小写 hex）。
    #[serde(default)]
    pub session_id: Option<String>,
    /// v2 受控字段：请求的权限范围（规范顺序）。
    #[serde(default)]
    pub scopes: Vec<String>,
    /// v2 受控字段：手机本机认证生成的一次性授权。
    #[serde(default)]
    pub grant: Option<ControlGrant>,
}

impl Handshake {
    /// 是否为 v2（受控模式）握手。
    pub fn is_control(&self) -> bool {
        self.v == PROTOCOL_VERSION_CONTROL
    }
}

/// 校验并解析握手行。空白行、超长、版本/格式不符都在这里拦住。
pub fn parse_handshake(line: &str) -> Result<Handshake, HandshakeReject> {
    let trimmed = line.trim_end_matches(['\r', '\n']);
    if trimmed.len() > MAX_HANDSHAKE_BYTES {
        return Err(HandshakeReject::TooLong);
    }
    if trimmed.trim().is_empty() {
        return Err(HandshakeReject::Invalid);
    }
    let handshake: Handshake =
        serde_json::from_str(trimmed).map_err(|_| HandshakeReject::Invalid)?;
    if handshake.v != PROTOCOL_VERSION && handshake.v != PROTOCOL_VERSION_CONTROL {
        return Err(HandshakeReject::UnsupportedVersion);
    }
    if !is_valid_ticket(&handshake.ticket) {
        return Err(HandshakeReject::InvalidTicket);
    }
    // 空 fmt 按 jpeg 处理（早期客户端不带该字段），其它值明确拒绝。
    if !handshake.fmt.is_empty() && !handshake.fmt.eq_ignore_ascii_case("jpeg") {
        return Err(HandshakeReject::UnsupportedFormat);
    }
    if handshake.v == PROTOCOL_VERSION {
        // v1 只读投屏：不允许夹带受控字段，避免旧分支被注入控制语义。
        if handshake.session_id.is_some() || handshake.grant.is_some() || !handshake.scopes.is_empty() {
            return Err(HandshakeReject::InvalidControl);
        }
    } else {
        // v2 受控：session_id / scopes / grant 必须齐全且形状正确（签名由状态层校验）。
        let Some(session_id) = handshake.session_id.as_deref() else {
            return Err(HandshakeReject::InvalidControl);
        };
        if !is_valid_hex_32(session_id) || handshake.grant.is_none() {
            return Err(HandshakeReject::InvalidControl);
        }
        if normalize_scopes(&handshake.scopes).is_err() {
            return Err(HandshakeReject::InvalidControl);
        }
    }
    Ok(handshake)
}

/// 票据格式：32 位小写 hex。大写/长度不符一律视为伪造。
pub fn is_valid_ticket(ticket: &str) -> bool {
    ticket.len() == 32
        && ticket
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// 帧头解析结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameHeader {
    /// 整帧长度（含 8 字节帧头）；等于 [`FRAME_HEADER_LEN`] 表示心跳。
    pub total_len: u32,
    pub seq: u32,
}

impl FrameHeader {
    /// 心跳帧：无 JPEG 负载，仅用于保活与刷新 last_seen。
    pub fn is_heartbeat(&self) -> bool {
        self.total_len as usize == FRAME_HEADER_LEN
    }

    /// JPEG 负载长度。
    pub fn payload_len(&self) -> usize {
        (self.total_len as usize).saturating_sub(FRAME_HEADER_LEN)
    }
}

/// 编码帧头（大端）。`payload_len` 是 JPEG 字节数，函数内部加上 8 字节头。
pub fn encode_frame_header(payload_len: usize, seq: u32) -> [u8; FRAME_HEADER_LEN] {
    let total = (payload_len + FRAME_HEADER_LEN) as u32;
    let mut out = [0u8; FRAME_HEADER_LEN];
    out[..4].copy_from_slice(&total.to_be_bytes());
    out[4..].copy_from_slice(&seq.to_be_bytes());
    out
}

/// 解码帧头；长度越界（0 或超过上限）返回 None，由调用方断开连接。
pub fn decode_frame_header(bytes: &[u8]) -> Option<FrameHeader> {
    if bytes.len() < FRAME_HEADER_LEN {
        return None;
    }
    let total_len = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    if total_len < FRAME_HEADER_LEN as u32 || total_len > MAX_FRAME_BYTES {
        return None;
    }
    Some(FrameHeader {
        total_len,
        seq: u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]),
    })
}

/// 平均帧率（保留两位小数），用于状态事件与验收记录。
pub fn average_fps(frames: u64, elapsed_ms: u64) -> f32 {
    if elapsed_ms == 0 {
        return 0.0;
    }
    let fps = frames as f64 * 1000.0 / elapsed_ms as f64;
    (fps * 100.0).round() as f32 / 100.0
}
