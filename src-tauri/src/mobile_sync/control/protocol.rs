//! 手机被控 3B 协议纯函数：请求 / grant 签名、验签、控制帧编解码与校验。
//!
//! 协议定义见 `docs/mobile/22-android-remote-control.md` §3、§6。
//! 本文件不碰 IO、不持锁，所有断言在 `tests/mobile_control_protocol.rs`（避开
//! `cargo test --lib` 的 0xC0000139 工装限制，原因同 `cast/protocol.rs`）。

use base64::Engine as _;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 签名载荷前缀（v1）。
pub const SIGNATURE_DOMAIN: &str = "taskdock-control-v1";

pub const SCOPE_SCREEN_VIEW: &str = "SCREEN_VIEW";
pub const SCOPE_INPUT_TOUCH: &str = "INPUT_TOUCH";

/// 允许的 scope 白名单（顺序即签名规范顺序）。
pub const ALLOWED_SCOPES: [&str; 2] = [SCOPE_SCREEN_VIEW, SCOPE_INPUT_TOUCH];

pub const AUTH_METHOD_DEVICE_CREDENTIAL: &str = "device_credential";

/// grant 最长有效期（毫秒）。
pub const GRANT_TTL_MS: u64 = 60_000;
/// 允许的时钟偏差：grant.issued_at 不得晚于当前时间 + 5 秒。
pub const GRANT_FUTURE_SKEW_MS: u64 = 5_000;
/// 单条控制帧上限（字节）。
pub const MAX_CONTROL_FRAME_BYTES: usize = 8 * 1024;
/// 滑动轨迹点数范围。
pub const MIN_SWIPE_POINTS: usize = 2;
pub const MAX_SWIPE_POINTS: usize = 64;
/// 长按 / 滑动时长范围（毫秒）。
pub const LONG_PRESS_MIN_MS: u32 = 400;
pub const LONG_PRESS_MAX_MS: u32 = 2_000;
pub const SWIPE_MIN_MS: u32 = 20;
pub const SWIPE_MAX_MS: u32 = 2_000;

/// 32 位小写 hex（session_id / nonce / grant_id / 票据）。
pub fn is_valid_hex_32(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// 校验并规范化 scopes：非空、全部在白名单内、无重复；返回规范顺序。
pub fn normalize_scopes(scopes: &[String]) -> Result<Vec<String>, &'static str> {
    if scopes.is_empty() || scopes.len() > ALLOWED_SCOPES.len() {
        return Err("invalid_scopes");
    }
    for scope in scopes {
        if !ALLOWED_SCOPES.contains(&scope.as_str()) {
            return Err("invalid_scopes");
        }
    }
    if scopes[0] == scopes[1.min(scopes.len() - 1)] && scopes.len() > 1 {
        return Err("invalid_scopes");
    }
    let mut normalized = Vec::with_capacity(scopes.len());
    for allowed in ALLOWED_SCOPES {
        if scopes.iter().any(|scope| scope == allowed) {
            normalized.push(allowed.to_string());
        }
    }
    Ok(normalized)
}

fn scopes_joined(scopes: &[String]) -> String {
    scopes.join(",")
}

/// `POST /v1/control/session/request` 的请求体。
#[derive(Debug, Clone, Deserialize)]
pub struct SessionRequestBody {
    pub scopes: Vec<String>,
    pub session_nonce: String,
    pub device_uid: String,
    pub identity_public_key: String,
    pub identity_fingerprint: String,
    pub signature: String,
}

/// 请求签名载荷（UTF-8 字符串）。
pub fn request_sign_payload(
    device_uid: &str,
    session_nonce: &str,
    scopes: &[String],
    identity_fingerprint: &str,
) -> String {
    format!(
        "{}|request|{}|{}|{}|{}",
        SIGNATURE_DOMAIN,
        device_uid,
        session_nonce,
        scopes_joined(scopes),
        identity_fingerprint
    )
}

/// 手机端生成的单次本机认证授权（仅内存）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ControlGrant {
    pub grant_id: String,
    pub session_id: String,
    pub session_nonce: String,
    pub device_uid: String,
    pub scopes: Vec<String>,
    pub auth_method: String,
    pub issued_at: u64,
    pub expires_at: u64,
    pub signature: String,
}

/// grant 签名载荷（UTF-8 字符串）。
pub fn grant_sign_payload(grant: &ControlGrant) -> String {
    format!(
        "{}|grant|{}|{}|{}|{}|{}|{}|{}|{}",
        SIGNATURE_DOMAIN,
        grant.grant_id,
        grant.session_id,
        grant.session_nonce,
        grant.device_uid,
        scopes_joined(&grant.scopes),
        grant.auth_method,
        grant.issued_at,
        grant.expires_at
    )
}

/// 标准 base64 解码 32 字节公钥。
pub fn decode_public_key(public_key_base64: &str) -> Result<Vec<u8>, &'static str> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(public_key_base64)
        .map_err(|_| "invalid_identity")?;
    if bytes.len() != 32 {
        return Err("invalid_identity");
    }
    Ok(bytes)
}

/// 指纹规则：`hex(sha256(raw32 pubkey))[0..32]`（小写）；非法公钥返回空串。
pub fn fingerprint_hex(public_key: &[u8]) -> String {
    if public_key.len() != 32 {
        return String::new();
    }
    let digest = Sha256::digest(public_key);
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    hex[..32].to_string()
}

fn decode_signature(signature_base64: &str) -> Option<Signature> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(signature_base64)
        .ok()?;
    if bytes.len() != 64 {
        return None;
    }
    Signature::from_slice(&bytes).ok()
}

/// Ed25519 `verify_strict` 验签（拒绝弱公钥 / 可延展签名）。
pub fn verify_signature(public_key: &[u8], payload: &str, signature_base64: &str) -> bool {
    if public_key.len() != 32 {
        return false;
    }
    let Ok(key_bytes) = <[u8; 32]>::try_from(public_key) else {
        return false;
    };
    let Ok(verifying_key) = VerifyingKey::from_bytes(&key_bytes) else {
        return false;
    };
    let Some(signature) = decode_signature(signature_base64) else {
        return false;
    };
    verifying_key
        .verify_strict(payload.as_bytes(), &signature)
        .is_ok()
}

/// 请求校验结果。
#[derive(Debug, Clone)]
pub struct VerifiedRequest {
    pub device_uid: String,
    pub nonce: String,
    pub scopes: Vec<String>,
    pub identity_public_key: Vec<u8>,
    pub identity_fingerprint: String,
}

/// 校验会话请求（scope / nonce / 公钥 / 指纹 / 签名）。
pub fn verify_session_request(body: &SessionRequestBody) -> Result<VerifiedRequest, &'static str> {
    let scopes = normalize_scopes(&body.scopes)?;
    if !is_valid_hex_32(&body.session_nonce) {
        return Err("invalid_nonce");
    }
    let device_uid = body.device_uid.trim();
    if device_uid.is_empty() || device_uid.len() > 128 {
        return Err("invalid_identity");
    }
    let public_key = decode_public_key(&body.identity_public_key)?;
    let expected_fingerprint = fingerprint_hex(&public_key);
    if expected_fingerprint.is_empty()
        || !constant_time_eq(
            expected_fingerprint.as_bytes(),
            body.identity_fingerprint.as_bytes(),
        )
    {
        return Err("invalid_identity");
    }
    let payload = request_sign_payload(
        device_uid,
        &body.session_nonce,
        &scopes,
        &expected_fingerprint,
    );
    if !verify_signature(&public_key, &payload, &body.signature) {
        return Err("invalid_signature");
    }
    Ok(VerifiedRequest {
        device_uid: device_uid.to_string(),
        nonce: body.session_nonce.clone(),
        scopes,
        identity_public_key: public_key,
        identity_fingerprint: expected_fingerprint,
    })
}

/// grant 校验失败原因（映射为稳定错误码）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GrantReject {
    InvalidShape,
    ScopeMismatch,
    BindingMismatch,
    AuthMethod,
    TtlTooLong,
    NotYetValid,
    Expired,
    BadSignature,
}

impl GrantReject {
    pub fn code(self) -> &'static str {
        match self {
            GrantReject::Expired => "grant_expired",
            GrantReject::ScopeMismatch => "grant_scope_mismatch",
            _ => "grant_invalid",
        }
    }
}

/// 校验 grant 的形状、绑定、时限与签名。
///
/// `expected_scopes` 必须是已规范化的 scopes。
pub fn validate_grant(
    grant: &ControlGrant,
    expected_session_id: &str,
    expected_nonce: &str,
    expected_device_uid: &str,
    expected_scopes: &[String],
    identity_public_key: &[u8],
    now_ms: u64,
) -> Result<(), GrantReject> {
    if !is_valid_hex_32(&grant.grant_id)
        || !is_valid_hex_32(&grant.session_id)
        || !is_valid_hex_32(&grant.session_nonce)
        || grant.device_uid.trim().is_empty()
        || grant.device_uid.len() > 128
    {
        return Err(GrantReject::InvalidShape);
    }
    if grant.auth_method != AUTH_METHOD_DEVICE_CREDENTIAL {
        return Err(GrantReject::AuthMethod);
    }
    if grant.expires_at <= grant.issued_at || grant.expires_at - grant.issued_at > GRANT_TTL_MS {
        return Err(GrantReject::TtlTooLong);
    }
    if grant.issued_at > now_ms.saturating_add(GRANT_FUTURE_SKEW_MS) {
        return Err(GrantReject::NotYetValid);
    }
    if grant.expires_at <= now_ms {
        return Err(GrantReject::Expired);
    }
    if grant.session_id != expected_session_id
        || grant.session_nonce != expected_nonce
        || grant.device_uid != expected_device_uid
    {
        return Err(GrantReject::BindingMismatch);
    }
    if grant.scopes != expected_scopes {
        return Err(GrantReject::ScopeMismatch);
    }
    let payload = grant_sign_payload(grant);
    if !verify_signature(identity_public_key, &payload, &grant.signature) {
        return Err(GrantReject::BadSignature);
    }
    Ok(())
}

/// `POST /v1/control/session/ticket` 的请求体。
#[derive(Debug, Clone, Deserialize)]
pub struct TicketRequestBody {
    pub session_id: String,
    pub grant: ControlGrant,
}

/// 桌面发给手机的控制命令（JSON 载荷，长度前缀在 `encode_control_frame` 里加）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum ControlCommand {
    Tap {
        session: String,
        seq: u32,
        x: f64,
        y: f64,
    },
    Long {
        session: String,
        seq: u32,
        x: f64,
        y: f64,
        ms: u32,
    },
    Swipe {
        session: String,
        seq: u32,
        pts: Vec<[f64; 2]>,
        ms: u32,
    },
    Key {
        session: String,
        seq: u32,
        key: KeyName,
    },
    Stop {
        session: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum KeyName {
    Back,
    Home,
    Recents,
}

/// 桌面前端经 IPC 发来的输入意图（会话与 seq 由桌面状态填入）。
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum ControlInput {
    Tap { x: f64, y: f64 },
    Long { x: f64, y: f64, ms: u32 },
    Swipe { pts: Vec<[f64; 2]>, ms: u32 },
    Key { key: KeyName },
}

fn valid_unit(value: f64) -> bool {
    value.is_finite() && (0.0..=1.0).contains(&value)
}

/// 校验输入语义（不含 session / seq）：坐标、时长、点数。
pub fn validate_input(command: &ControlCommand) -> Result<(), &'static str> {
    match command {
        ControlCommand::Tap { x, y, .. } => {
            if !valid_unit(*x) || !valid_unit(*y) {
                return Err("invalid_coordinates");
            }
        }
        ControlCommand::Long { x, y, ms, .. } => {
            if !valid_unit(*x) || !valid_unit(*y) {
                return Err("invalid_coordinates");
            }
            if !(LONG_PRESS_MIN_MS..=LONG_PRESS_MAX_MS).contains(ms) {
                return Err("invalid_duration");
            }
        }
        ControlCommand::Swipe { pts, ms, .. } => {
            if !(MIN_SWIPE_POINTS..=MAX_SWIPE_POINTS).contains(&pts.len()) {
                return Err("invalid_points");
            }
            for point in pts {
                if !valid_unit(point[0]) || !valid_unit(point[1]) {
                    return Err("invalid_coordinates");
                }
            }
            if !(SWIPE_MIN_MS..=SWIPE_MAX_MS).contains(ms) {
                return Err("invalid_duration");
            }
        }
        ControlCommand::Key { .. } => {}
        ControlCommand::Stop { .. } => {}
    }
    Ok(())
}

/// 把控制命令编码成带长度前缀的帧（`[len u32 BE][JSON]`）。
pub fn encode_control_frame(command: &ControlCommand) -> Result<Vec<u8>, &'static str> {
    validate_input(command)?;
    let payload = serde_json::to_vec(command).map_err(|_| "encode_failed")?;
    if payload.is_empty() || payload.len() > MAX_CONTROL_FRAME_BYTES {
        return Err("frame_too_large");
    }
    let mut frame = Vec::with_capacity(4 + payload.len());
    frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    frame.extend_from_slice(&payload);
    Ok(frame)
}

/// 解析控制帧 JSON 载荷（不含 4 字节长度前缀）。
pub fn decode_control_payload(payload: &[u8]) -> Result<ControlCommand, &'static str> {
    if payload.is_empty() || payload.len() > MAX_CONTROL_FRAME_BYTES {
        return Err("frame_size");
    }
    let command: ControlCommand = serde_json::from_slice(payload).map_err(|_| "invalid_json")?;
    validate_input(&command)?;
    Ok(command)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}