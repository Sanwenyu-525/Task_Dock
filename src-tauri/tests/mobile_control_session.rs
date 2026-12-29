//! 桌面侧控制会话门禁回归：请求 → grant 换票 → activate 消费 → 输入发送 → 结束/超时。
//!
//! 直接驱动 `mobile_sync::control::ControlState`（不启监听），断言全部按 22 号文档 §4–§6。

use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use ed25519_dalek::{Signer, SigningKey};

use task_dock_lib::mobile_sync::control::protocol::{
    decode_control_payload, request_sign_payload, ControlGrant, ControlInput, KeyName,
    SessionRequestBody,
};
use task_dock_lib::mobile_sync::control::{ControlError, ControlState, CONTROL_CHANNEL_CAPACITY};
use task_dock_lib::mobile_sync::cast::protocol::{decode_frame_header, encode_frame_header};

const NONCE: &str = "fedcba9876543210fedcba9876543210";
const DEVICE_UID: &str = "device-uid-001";

struct Fixture {
    signing: SigningKey,
    public: Vec<u8>,
    fingerprint: String,
    scopes: Vec<String>,
}

fn fixture() -> Fixture {
    let signing = SigningKey::from_bytes(&[7u8; 32]);
    let public = signing.verifying_key().to_bytes().to_vec();
    let fingerprint = task_dock_lib::mobile_sync::control::protocol::fingerprint_hex(&public);
    Fixture {
        signing,
        public,
        fingerprint,
        scopes: vec!["SCREEN_VIEW".to_string(), "INPUT_TOUCH".to_string()],
    }
}

impl Fixture {
    fn request_body(&self) -> SessionRequestBody {
        let payload = request_sign_payload(DEVICE_UID, NONCE, &self.scopes, &self.fingerprint);
        SessionRequestBody {
            scopes: self.scopes.clone(),
            session_nonce: NONCE.to_string(),
            device_uid: DEVICE_UID.to_string(),
            identity_public_key: STANDARD.encode(&self.public),
            identity_fingerprint: self.fingerprint.clone(),
            signature: STANDARD.encode(self.signing.sign(payload.as_bytes()).to_bytes()),
        }
    }

    fn grant(&self, session_id: &str, now_ms: u64) -> ControlGrant {
        let mut grant = ControlGrant {
            grant_id: "a".repeat(32),
            session_id: session_id.to_string(),
            session_nonce: NONCE.to_string(),
            device_uid: DEVICE_UID.to_string(),
            scopes: self.scopes.clone(),
            auth_method: "device_credential".to_string(),
            issued_at: now_ms,
            expires_at: now_ms + 60_000,
            signature: String::new(),
        };
        let payload = task_dock_lib::mobile_sync::control::protocol::grant_sign_payload(&grant);
        grant.signature = STANDARD.encode(self.signing.sign(payload.as_bytes()).to_bytes());
        grant
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

fn decode_sent(frame: &[u8]) -> task_dock_lib::mobile_sync::control::protocol::ControlCommand {
    assert!(frame.len() > 4);
    let len = u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]) as usize;
    assert_eq!(len, frame.len() - 4);
    decode_control_payload(&frame[4..]).unwrap()
}

#[test]
fn request_rejects_bad_signature_and_stays_idle() {
    let fx = fixture();
    let state = ControlState::new();
    let mut body = fx.request_body();
    body.signature = STANDARD.encode([0u8; 64]);
    let error = state.request_session("dev-1", "手机", body).unwrap_err();
    assert_eq!(error, ControlError::InvalidSignature);
    assert_eq!(state.snapshot().phase, "idle");
    assert!(!state.is_busy());
}

#[test]
fn full_flow_consumes_grant_and_numbers_inputs() {
    let fx = fixture();
    let state = ControlState::new();
    let outcome = state.request_session("dev-1", "手机", fx.request_body()).unwrap();
    assert_eq!(state.snapshot().phase, "waiting_auth");

    let grant = fx.grant(&outcome.session_id, now_ms());
    let authorized = state
        .authorize_grant("dev-1", &outcome.session_id, grant.clone())
        .unwrap();
    assert_eq!(authorized.session_id, outcome.session_id);
    assert_eq!(state.snapshot().phase, "authorized");

    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(CONTROL_CHANNEL_CAPACITY);
    let active = state
        .activate("dev-1", &outcome.session_id, &fx.scopes, grant.clone(), tx)
        .unwrap();
    assert_eq!(active.phase, "active");
    assert_eq!(active.device_name.as_deref(), Some("手机"));

    // 输入 1：点击；输入 2：滑动；输入 3：导航键；seq 从 1 递增。
    assert_eq!(state.send_input(ControlInput::Tap { x: 0.5, y: 0.25 }).unwrap().seq, 1);
    assert_eq!(
        state
            .send_input(ControlInput::Swipe {
                pts: vec![[0.5, 0.8], [0.5, 0.2]],
                ms: 120,
            })
            .unwrap()
            .seq,
        2
    );
    assert_eq!(
        state.send_input(ControlInput::Key { key: KeyName::Back }).unwrap().seq,
        3
    );
    for expected_seq in 1..=3 {
        let frame = rx.try_recv().unwrap();
        match decode_sent(&frame) {
            task_dock_lib::mobile_sync::control::protocol::ControlCommand::Tap { session, seq, .. } => {
                assert_eq!(expected_seq, 1);
                assert_eq!(seq, expected_seq);
                assert_eq!(session, outcome.session_id);
            }
            task_dock_lib::mobile_sync::control::protocol::ControlCommand::Swipe { seq, .. } => {
                assert_eq!(seq, expected_seq);
            }
            task_dock_lib::mobile_sync::control::protocol::ControlCommand::Key { seq, key, .. } => {
                assert_eq!(seq, expected_seq);
                assert_eq!(key, KeyName::Back);
            }
            other => panic!("unexpected command: {other:?}"),
        }
    }
    assert_eq!(state.snapshot().inputs_sent, 3);

    let ended = state.end_session(&outcome.session_id, "stopped").unwrap();
    assert_eq!(ended.phase, "ended");
    assert_eq!(ended.error.as_deref(), Some("stopped"));
    assert_eq!(state.send_input(ControlInput::Tap { x: 0.5, y: 0.5 }).unwrap_err(), ControlError::NotActive);
}

#[test]
fn grant_cannot_be_reused_or_tampered() {
    let fx = fixture();
    let state = ControlState::new();
    let outcome = state.request_session("dev-1", "手机", fx.request_body()).unwrap();
    let grant = fx.grant(&outcome.session_id, now_ms());

    let mut bad = grant.clone();
    bad.signature = STANDARD.encode([3u8; 64]);
    assert_eq!(
        state.authorize_grant("dev-1", &outcome.session_id, bad).unwrap_err(),
        ControlError::GrantInvalid
    );

    state
        .authorize_grant("dev-1", &outcome.session_id, grant.clone())
        .unwrap();
    assert_eq!(
        state.authorize_grant("dev-1", &outcome.session_id, grant.clone()).unwrap_err(),
        ControlError::GrantConsumed
    );

    let (tx, _rx) = tokio::sync::mpsc::channel::<Vec<u8>>(4);
    // 换一个 grant 尝试激活：与已锁定 grant 不一致 → 拒绝且不进入活动态。
    let other_grant = fx.grant(&outcome.session_id, now_ms() + 1);
    assert!(state
        .activate("dev-1", &outcome.session_id, &fx.scopes, other_grant, tx.clone())
        .is_err());
    assert_eq!(state.snapshot().phase, "authorized");

    state
        .activate("dev-1", &outcome.session_id, &fx.scopes, grant.clone(), tx)
        .unwrap();
    // 活动态下同一 grant 再次激活 → grant_consumed；不能产生第二个活动会话。
    let (tx2, _rx2) = tokio::sync::mpsc::channel::<Vec<u8>>(4);
    assert_eq!(
        state
            .activate("dev-1", &outcome.session_id, &fx.scopes, grant, tx2)
            .unwrap_err(),
        ControlError::GrantConsumed
    );
}

#[test]
fn grant_expiry_and_scope_mismatch_are_rejected() {
    let fx = fixture();
    let state = ControlState::with_limits(Duration::from_secs(120), Duration::from_secs(900), Duration::from_secs(300));
    let outcome = state.request_session("dev-1", "手机", fx.request_body()).unwrap();
    let expired_grant = fx.grant(&outcome.session_id, now_ms() - 61_000);
    assert_eq!(
        state.authorize_grant("dev-1", &outcome.session_id, expired_grant).unwrap_err(),
        ControlError::GrantExpired
    );
    assert_eq!(state.snapshot().phase, "waiting_auth");

    // scope 扩权 / 错配：grant 只覆盖 SCREEN_VIEW，但请求了双 scope。
    let narrow = ControlGrant {
        scopes: vec!["SCREEN_VIEW".to_string()],
        ..fx.grant(&outcome.session_id, now_ms())
    };
    let mut narrow_grant = narrow;
    let payload = task_dock_lib::mobile_sync::control::protocol::grant_sign_payload(&narrow_grant);
    narrow_grant.signature = STANDARD.encode(fx.signing.sign(payload.as_bytes()).to_bytes());
    assert_eq!(
        state.authorize_grant("dev-1", &outcome.session_id, narrow_grant).unwrap_err(),
        ControlError::GrantScopeMismatch
    );

    let grant = fx.grant(&outcome.session_id, now_ms());
    state.authorize_grant("dev-1", &outcome.session_id, grant.clone()).unwrap();
    let (tx, _rx) = tokio::sync::mpsc::channel::<Vec<u8>>(4);
    assert_eq!(
        state
            .activate("dev-1", &outcome.session_id, &["SCREEN_VIEW".to_string()], grant, tx)
            .unwrap_err(),
        ControlError::GrantScopeMismatch
    );
    assert_eq!(state.snapshot().phase, "authorized");
}

#[test]
fn wrong_device_cannot_use_or_cancel_another_sessions_request() {
    let fx = fixture();
    let state = ControlState::new();
    let outcome = state.request_session("dev-1", "手机", fx.request_body()).unwrap();
    let grant = fx.grant(&outcome.session_id, now_ms());
    assert_eq!(
        state.authorize_grant("dev-2", &outcome.session_id, grant.clone()).unwrap_err(),
        ControlError::SessionNotFound
    );
    assert_eq!(
        state.cancel("dev-2", &outcome.session_id, "user_cancelled").unwrap_err(),
        ControlError::SessionNotFound
    );
    assert_eq!(state.snapshot().phase, "waiting_auth");
    // 正确设备可以取消，取消后不可再换票。
    state.cancel("dev-1", &outcome.session_id, "user_cancelled").unwrap();
    assert_eq!(state.snapshot().phase, "ended");
    assert_eq!(state.snapshot().error.as_deref(), Some("user_cancelled"));
    assert_eq!(
        state.authorize_grant("dev-1", &outcome.session_id, grant).unwrap_err(),
        ControlError::SessionNotFound
    );
    // 取消幂等。
    state.cancel("dev-1", &outcome.session_id, "user_cancelled").unwrap();
}

#[test]
fn busy_until_previous_session_ends() {
    let fx = fixture();
    let state = ControlState::new();
    let first = state.request_session("dev-1", "手机", fx.request_body()).unwrap();
    assert_eq!(
        state.request_session("dev-1", "手机", fx.request_body()).unwrap_err(),
        ControlError::Busy
    );

    let grant = fx.grant(&first.session_id, now_ms());
    state.authorize_grant("dev-1", &first.session_id, grant.clone()).unwrap();
    let (tx, _rx) = tokio::sync::mpsc::channel::<Vec<u8>>(CONTROL_CHANNEL_CAPACITY);
    state.activate("dev-1", &first.session_id, &fx.scopes, grant, tx).unwrap();
    assert_eq!(
        state.request_session("dev-1", "手机", fx.request_body()).unwrap_err(),
        ControlError::Busy
    );
    // 活动会话不能通过 cancel 结束，只能走断开 / 停止路径。
    assert_eq!(
        state.cancel("dev-1", &first.session_id, "user_cancelled").unwrap_err(),
        ControlError::CancelNotAllowed
    );

    state.end_session(&first.session_id, "stopped").unwrap();
    assert!(!state.is_busy());
    let second = state.request_session("dev-1", "手机", fx.request_body());
    assert!(second.is_ok(), "结束后应允许新会话");
}

#[test]
fn pending_request_expires_after_ttl() {
    let fx = fixture();
    let state = ControlState::with_limits(Duration::from_millis(40), Duration::from_secs(900), Duration::from_secs(300));
    let outcome = state.request_session("dev-1", "手机", fx.request_body()).unwrap();
    std::thread::sleep(Duration::from_millis(80));
    let snapshot = state.snapshot();
    assert_eq!(snapshot.phase, "ended");
    assert_eq!(snapshot.error.as_deref(), Some("request_expired"));
    let grant = fx.grant(&outcome.session_id, now_ms());
    assert_eq!(
        state.authorize_grant("dev-1", &outcome.session_id, grant).unwrap_err(),
        ControlError::SessionExpired
    );
}

#[test]
fn idle_timeout_ends_active_session() {
    let fx = fixture();
    let state = ControlState::with_limits(Duration::from_secs(120), Duration::from_secs(900), Duration::from_millis(50));
    let outcome = state.request_session("dev-1", "手机", fx.request_body()).unwrap();
    let grant = fx.grant(&outcome.session_id, now_ms());
    state.authorize_grant("dev-1", &outcome.session_id, grant.clone()).unwrap();
    let (tx, _rx) = tokio::sync::mpsc::channel::<Vec<u8>>(4);
    state.activate("dev-1", &outcome.session_id, &fx.scopes, grant, tx).unwrap();
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!(state.check_deadlines().as_deref(), Some("idle_timeout"));
    assert_eq!(state.snapshot().phase, "ended");
    assert_eq!(state.snapshot().error.as_deref(), Some("idle_timeout"));
    assert_eq!(state.send_input(ControlInput::Tap { x: 0.5, y: 0.5 }).unwrap_err(), ControlError::NotActive);
}

#[test]
fn max_duration_ends_active_session_even_with_recent_input() {
    let fx = fixture();
    let state = ControlState::with_limits(Duration::from_secs(120), Duration::from_millis(120), Duration::from_secs(300));
    let outcome = state.request_session("dev-1", "手机", fx.request_body()).unwrap();
    let grant = fx.grant(&outcome.session_id, now_ms());
    state.authorize_grant("dev-1", &outcome.session_id, grant.clone()).unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(4);
    state.activate("dev-1", &outcome.session_id, &fx.scopes, grant, tx).unwrap();
    std::thread::sleep(Duration::from_millis(60));
    state.send_input(ControlInput::Tap { x: 0.5, y: 0.5 }).unwrap();
    let _ = rx.try_recv();
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!(state.check_deadlines().as_deref(), Some("max_duration"));
    assert_eq!(state.snapshot().phase, "ended");
    assert_eq!(state.snapshot().error.as_deref(), Some("max_duration"));
}

#[test]
fn full_send_channel_returns_busy_without_advancing_seq() {
    let fx = fixture();
    let state = ControlState::new();
    let outcome = state.request_session("dev-1", "手机", fx.request_body()).unwrap();
    let grant = fx.grant(&outcome.session_id, now_ms());
    state.authorize_grant("dev-1", &outcome.session_id, grant.clone()).unwrap();
    // 容量 1：第一条进队列，第二条立即无空间 → Busy，且 seq 不前进。
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(1);
    state.activate("dev-1", &outcome.session_id, &fx.scopes, grant, tx).unwrap();
    assert_eq!(state.send_input(ControlInput::Tap { x: 0.1, y: 0.1 }).unwrap().seq, 1);
    assert_eq!(
        state.send_input(ControlInput::Tap { x: 0.2, y: 0.2 }).unwrap_err(),
        ControlError::Busy
    );
    let frame = rx.try_recv().unwrap();
    assert!(matches!(
        decode_sent(&frame),
        task_dock_lib::mobile_sync::control::protocol::ControlCommand::Tap { seq: 1, .. }
    ));
    // 队列腾空后继续发送，seq 应为 2（被拒绝的指令不占用序号）。
    assert_eq!(state.send_input(ControlInput::Tap { x: 0.3, y: 0.3 }).unwrap().seq, 2);
}

#[test]
fn shutdown_ends_pending_and_active_sessions() {
    let fx = fixture();
    let pending = ControlState::new();
    pending.request_session("dev-1", "手机", fx.request_body()).unwrap();
    pending.shutdown("service_stopped");
    assert_eq!(pending.snapshot().phase, "ended");
    assert_eq!(pending.snapshot().error.as_deref(), Some("service_stopped"));

    let active = ControlState::new();
    let outcome = active.request_session("dev-1", "手机", fx.request_body()).unwrap();
    let grant = fx.grant(&outcome.session_id, now_ms());
    active.authorize_grant("dev-1", &outcome.session_id, grant.clone()).unwrap();
    let (tx, _rx) = tokio::sync::mpsc::channel::<Vec<u8>>(4);
    active.activate("dev-1", &outcome.session_id, &fx.scopes, grant, tx).unwrap();
    active.shutdown("service_stopped");
    assert_eq!(active.snapshot().phase, "ended");
    assert_eq!(active.snapshot().error.as_deref(), Some("service_stopped"));
    assert_eq!(active.send_input(ControlInput::Tap { x: 0.5, y: 0.5 }).unwrap_err(), ControlError::NotActive);
}

#[test]
fn cast_frame_helpers_still_roundtrip() {
    // 回归：控制域复用 cast 帧头工具不受影响。
    let header = encode_frame_header(1024, 7);
    let decoded = decode_frame_header(&header).unwrap();
    assert_eq!(decoded.payload_len(), 1024);
    assert_eq!(decoded.seq, 7);
}