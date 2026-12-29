//! 手机被控 3B 控制域纯协议回归：请求签名、grant 校验、控制帧编解码。
//!
//! 断言放在集成测试二进制里（避开本机 `cargo test --lib` 的 0xC0000139 工装限制，
//! 原因同 `mobile_cast_protocol.rs`）。

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use ed25519_dalek::{Signer, SigningKey};

use task_dock_lib::mobile_sync::control::protocol::*;

const SESSION_ID: &str = "0123456789abcdef0123456789abcdef";
const NONCE: &str = "fedcba9876543210fedcba9876543210";
const DEVICE_UID: &str = "device-uid-001";

fn keypair() -> (SigningKey, Vec<u8>, String) {
    let signing = SigningKey::from_bytes(&[7u8; 32]);
    let public = signing.verifying_key().to_bytes().to_vec();
    let fingerprint = fingerprint_hex(&public);
    (signing, public, fingerprint)
}

fn sign_b64(signing: &SigningKey, payload: &str) -> String {
    STANDARD.encode(signing.sign(payload.as_bytes()).to_bytes())
}

fn scopes_full() -> Vec<String> {
    normalize_scopes(&["SCREEN_VIEW".to_string(), "INPUT_TOUCH".to_string()]).unwrap()
}

fn signed_request_body() -> (SigningKey, SessionRequestBody) {
    let (signing, public, fingerprint) = keypair();
    let scopes = scopes_full();
    let payload = request_sign_payload(DEVICE_UID, NONCE, &scopes, &fingerprint);
    let body = SessionRequestBody {
        scopes: scopes.clone(),
        session_nonce: NONCE.to_string(),
        device_uid: DEVICE_UID.to_string(),
        identity_public_key: STANDARD.encode(&public),
        identity_fingerprint: fingerprint,
        signature: sign_b64(&signing, &payload),
    };
    (signing, body)
}

fn signed_grant(signing: &SigningKey, now_ms: u64) -> ControlGrant {
    let mut grant = ControlGrant {
        grant_id: "a".repeat(32),
        session_id: SESSION_ID.to_string(),
        session_nonce: NONCE.to_string(),
        device_uid: DEVICE_UID.to_string(),
        scopes: scopes_full(),
        auth_method: AUTH_METHOD_DEVICE_CREDENTIAL.to_string(),
        issued_at: now_ms,
        expires_at: now_ms + 60_000,
        signature: String::new(),
    };
    grant.signature = sign_b64(signing, &grant_sign_payload(&grant));
    grant
}

#[test]
fn valid_request_signature_is_accepted_even_with_unsorted_scopes() {
    let (_, mut body) = signed_request_body();
    // 入参 scopes 顺序颠倒：校验时按规范顺序重算载荷，仍应通过。
    body.scopes = vec!["INPUT_TOUCH".to_string(), "SCREEN_VIEW".to_string()];
    let verified = verify_session_request(&body).unwrap();
    assert_eq!(verified.scopes, scopes_full());
    assert_eq!(verified.device_uid, DEVICE_UID);
    assert_eq!(verified.nonce, NONCE);
    assert_eq!(verified.identity_fingerprint.len(), 32);
}

#[test]
fn request_rejects_tampering_and_bad_inputs() {
    let (_, body) = signed_request_body();
    let clone_body = || SessionRequestBody {
        scopes: body.scopes.clone(),
        session_nonce: body.session_nonce.clone(),
        device_uid: body.device_uid.clone(),
        identity_public_key: body.identity_public_key.clone(),
        identity_fingerprint: body.identity_fingerprint.clone(),
        signature: body.signature.clone(),
    };

    let mut wrong_sig = clone_body();
    wrong_sig.signature = STANDARD.encode([0u8; 64]);
    assert_eq!(verify_session_request(&wrong_sig).unwrap_err(), "invalid_signature");

    let mut wrong_uid = clone_body();
    wrong_uid.device_uid = "other-device".to_string();
    assert_eq!(verify_session_request(&wrong_uid).unwrap_err(), "invalid_signature");

    let mut wrong_nonce = clone_body();
    wrong_nonce.session_nonce = "0".repeat(32);
    assert_eq!(verify_session_request(&wrong_nonce).unwrap_err(), "invalid_signature");

    let mut bad_nonce = clone_body();
    bad_nonce.session_nonce = "not-32-hex".to_string();
    assert_eq!(verify_session_request(&bad_nonce).unwrap_err(), "invalid_nonce");

    let mut bad_fp = clone_body();
    bad_fp.identity_fingerprint = "0".repeat(32);
    assert_eq!(verify_session_request(&bad_fp).unwrap_err(), "invalid_identity");

    let mut bad_key = clone_body();
    bad_key.identity_public_key = STANDARD.encode([1u8; 31]);
    assert_eq!(verify_session_request(&bad_key).unwrap_err(), "invalid_identity");

    let mut empty_scopes = clone_body();
    empty_scopes.scopes = vec![];
    assert_eq!(verify_session_request(&empty_scopes).unwrap_err(), "invalid_scopes");

    let mut extra_scope = clone_body();
    extra_scope.scopes = vec!["SCREEN_VIEW".to_string(), "INPUT_KEYBOARD".to_string()];
    assert_eq!(verify_session_request(&extra_scope).unwrap_err(), "invalid_scopes");

    let mut dup_scope = clone_body();
    dup_scope.scopes = vec!["SCREEN_VIEW".to_string(), "SCREEN_VIEW".to_string()];
    assert_eq!(verify_session_request(&dup_scope).unwrap_err(), "invalid_scopes");

    // 去掉 SCREEN_VIEW 只留 INPUT_TOUCH：签名载荷变化，旧签名必须失败。
    let mut narrowed = clone_body();
    narrowed.scopes = vec!["INPUT_TOUCH".to_string()];
    assert_eq!(verify_session_request(&narrowed).unwrap_err(), "invalid_signature");
}

#[test]
fn valid_grant_is_accepted() {
    let (signing, _, _) = keypair();
    let now = 1_800_000_000_000u64;
    let grant = signed_grant(&signing, now);
    assert_eq!(
        validate_grant(
            &grant,
            SESSION_ID,
            NONCE,
            DEVICE_UID,
            &scopes_full(),
            &signing.verifying_key().to_bytes(),
            now + 1_000,
        ),
        Ok(())
    );
}

#[test]
fn grant_rejects_expiry_reuse_binding_scope_and_tampering() {
    let (signing, public, _) = keypair();
    let now = 1_800_000_000_000u64;
    let grant = signed_grant(&signing, now);
    let scopes = scopes_full();

    // 过期边界：expires_at == now 即拒绝。
    assert_eq!(
        validate_grant(&grant, SESSION_ID, NONCE, DEVICE_UID, &scopes, &public, now + 60_000),
        Err(GrantReject::Expired)
    );
    // issued_at 超前超过 5 秒。
    let future = signed_grant(&signing, now + 10_000);
    assert_eq!(
        validate_grant(&future, SESSION_ID, NONCE, DEVICE_UID, &scopes, &public, now),
        Err(GrantReject::NotYetValid)
    );
    // TTL 超过 60 秒（重新签名也无效）。
    let mut long_ttl = ControlGrant {
        issued_at: now,
        expires_at: now + 60_001,
        ..grant.clone()
    };
    long_ttl.signature = sign_b64(&signing, &grant_sign_payload(&long_ttl));
    assert_eq!(
        validate_grant(&long_ttl, SESSION_ID, NONCE, DEVICE_UID, &scopes, &public, now + 10),
        Err(GrantReject::TtlTooLong)
    );
    // 认证方式不是 device_credential。
    let mut wrong_auth = ControlGrant {
        auth_method: "app_pin".to_string(),
        ..grant.clone()
    };
    wrong_auth.signature = sign_b64(&signing, &grant_sign_payload(&wrong_auth));
    assert_eq!(
        validate_grant(&wrong_auth, SESSION_ID, NONCE, DEVICE_UID, &scopes, &public, now + 10),
        Err(GrantReject::AuthMethod)
    );
    // 错绑 session / nonce / device_uid。
    assert_eq!(
        validate_grant(&grant, &"b".repeat(32), NONCE, DEVICE_UID, &scopes, &public, now + 10),
        Err(GrantReject::BindingMismatch)
    );
    assert_eq!(
        validate_grant(&grant, SESSION_ID, &"c".repeat(32), DEVICE_UID, &scopes, &public, now + 10),
        Err(GrantReject::BindingMismatch)
    );
    assert_eq!(
        validate_grant(&grant, SESSION_ID, NONCE, "other-device", &scopes, &public, now + 10),
        Err(GrantReject::BindingMismatch)
    );
    // 扩权 / 缩权：scope 与请求不一致。
    assert_eq!(
        validate_grant(&grant, SESSION_ID, NONCE, DEVICE_UID, &["SCREEN_VIEW".to_string()], &public, now + 10),
        Err(GrantReject::ScopeMismatch)
    );
    // 篡改 scopes 不重签。
    let mut tampered = grant.clone();
    tampered.scopes = vec!["SCREEN_VIEW".to_string()];
    assert!(matches!(
        validate_grant(&tampered, SESSION_ID, NONCE, DEVICE_UID, &tampered.scopes, &public, now + 10),
        Err(GrantReject::ScopeMismatch) | Err(GrantReject::BadSignature)
    ));
    // 签名不符。
    let mut bad_sig = grant.clone();
    bad_sig.signature = STANDARD.encode([9u8; 64]);
    assert_eq!(
        validate_grant(&bad_sig, SESSION_ID, NONCE, DEVICE_UID, &scopes, &public, now + 10),
        Err(GrantReject::BadSignature)
    );
    // 另一把设备身份公钥验签失败。
    let other_key = SigningKey::from_bytes(&[8u8; 32]).verifying_key().to_bytes();
    assert_eq!(
        validate_grant(&grant, SESSION_ID, NONCE, DEVICE_UID, &scopes, &other_key, now + 10),
        Err(GrantReject::BadSignature)
    );
}

#[test]
fn control_frames_roundtrip_and_respect_limits() {
    let tap = ControlCommand::Tap {
        session: SESSION_ID.to_string(),
        seq: 1,
        x: 0.0,
        y: 1.0,
    };
    let frame = encode_control_frame(&tap).unwrap();
    let len = u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]) as usize;
    assert_eq!(len, frame.len() - 4);
    assert_eq!(decode_control_payload(&frame[4..]).unwrap(), tap);

    let long = ControlCommand::Long {
        session: SESSION_ID.to_string(),
        seq: 2,
        x: 0.25,
        y: 0.75,
        ms: 600,
    };
    let frame = encode_control_frame(&long).unwrap();
    assert_eq!(decode_control_payload(&frame[4..]).unwrap(), long);

    let swipe = ControlCommand::Swipe {
        session: SESSION_ID.to_string(),
        seq: 3,
        pts: vec![[0.5, 0.8], [0.5, 0.6], [0.5, 0.2]],
        ms: 120,
    };
    let frame = encode_control_frame(&swipe).unwrap();
    assert_eq!(decode_control_payload(&frame[4..]).unwrap(), swipe);

    for key in [KeyName::Back, KeyName::Home, KeyName::Recents] {
        let command = ControlCommand::Key {
            session: SESSION_ID.to_string(),
            seq: 4,
            key,
        };
        let frame = encode_control_frame(&command).unwrap();
        assert_eq!(decode_control_payload(&frame[4..]).unwrap(), command);
    }

    let stop = ControlCommand::Stop {
        session: SESSION_ID.to_string(),
    };
    let frame = encode_control_frame(&stop).unwrap();
    assert_eq!(decode_control_payload(&frame[4..]).unwrap(), stop);
    let stop_json = String::from_utf8(frame[4..].to_vec()).unwrap();
    assert!(!stop_json.contains("\"seq\""));
    assert!(stop_json.contains("\"t\":\"stop\""));
}

#[test]
fn control_frames_reject_invalid_values() {
    let session = SESSION_ID.to_string();
    let bad_tap = ControlCommand::Tap { session: session.clone(), seq: 1, x: 1.0001, y: 0.5 };
    assert_eq!(validate_input(&bad_tap).unwrap_err(), "invalid_coordinates");
    let nan_tap = ControlCommand::Tap { session: session.clone(), seq: 1, x: f64::NAN, y: 0.5 };
    assert_eq!(validate_input(&nan_tap).unwrap_err(), "invalid_coordinates");

    for ms in [399, 2_001] {
        let bad = ControlCommand::Long { session: session.clone(), seq: 1, x: 0.5, y: 0.5, ms };
        assert_eq!(validate_input(&bad).unwrap_err(), "invalid_duration");
    }
    for ms in [400, 2_000] {
        let ok = ControlCommand::Long { session: session.clone(), seq: 1, x: 0.5, y: 0.5, ms };
        assert!(validate_input(&ok).is_ok());
    }

    let one_point = ControlCommand::Swipe {
        session: session.clone(),
        seq: 1,
        pts: vec![[0.5, 0.5]],
        ms: 100,
    };
    assert_eq!(validate_input(&one_point).unwrap_err(), "invalid_points");
    let too_many = ControlCommand::Swipe {
        session: session.clone(),
        seq: 1,
        pts: vec![[0.5, 0.5]; 65],
        ms: 100,
    };
    assert_eq!(validate_input(&too_many).unwrap_err(), "invalid_points");
    let min_points = ControlCommand::Swipe {
        session: session.clone(),
        seq: 1,
        pts: vec![[0.1, 0.1], [0.9, 0.9]],
        ms: 20,
    };
    assert!(validate_input(&min_points).is_ok());
    let max_points = ControlCommand::Swipe {
        session: session.clone(),
        seq: 1,
        pts: vec![[0.1, 0.1]; 64],
        ms: 2_000,
    };
    assert!(validate_input(&max_points).is_ok());
    let bad_duration = ControlCommand::Swipe {
        session: session.clone(),
        seq: 1,
        pts: vec![[0.1, 0.1], [0.9, 0.9]],
        ms: 2_001,
    };
    assert_eq!(validate_input(&bad_duration).unwrap_err(), "invalid_duration");
    let bad_point = ControlCommand::Swipe {
        session: session.clone(),
        seq: 1,
        pts: vec![[0.1, 0.1], [1.2, 0.9]],
        ms: 100,
    };
    assert_eq!(validate_input(&bad_point).unwrap_err(), "invalid_coordinates");
}

#[test]
fn control_payload_decoder_rejects_unknown_and_oversized_frames() {
    assert_eq!(decode_control_payload(b"").unwrap_err(), "frame_size");
    let oversized = vec![b'a'; MAX_CONTROL_FRAME_BYTES + 1];
    assert_eq!(decode_control_payload(&oversized).unwrap_err(), "frame_size");
    assert_eq!(decode_control_payload(b"not json").unwrap_err(), "invalid_json");
    // 未启用 INPUT_KEYBOARD：未知命令类型一律拒绝。
    let keyboard = format!(
        r#"{{"t":"keyboard","session":"{SESSION_ID}","seq":1,"text":"hi"}}"#
    );
    assert_eq!(decode_control_payload(keyboard.as_bytes()).unwrap_err(), "invalid_json");
    // 越界坐标在解码阶段就拒绝。
    let out_of_range = format!(r#"{{"t":"tap","session":"{SESSION_ID}","seq":1,"x":2.0,"y":0.5}}"#);
    assert_eq!(decode_control_payload(out_of_range.as_bytes()).unwrap_err(), "invalid_coordinates");
}

#[test]
fn scope_normalization_rejects_duplicates_and_unknown() {
    assert_eq!(
        normalize_scopes(&["INPUT_TOUCH".to_string(), "SCREEN_VIEW".to_string()]).unwrap(),
        vec!["SCREEN_VIEW".to_string(), "INPUT_TOUCH".to_string()]
    );
    assert_eq!(normalize_scopes(&[]).unwrap_err(), "invalid_scopes");
    assert_eq!(
        normalize_scopes(&["SCREEN_VIEW".to_string(), "SCREEN_VIEW".to_string()]).unwrap_err(),
        "invalid_scopes"
    );
    assert_eq!(
        normalize_scopes(&["SCREEN_VIEW".to_string(), "INPUT_KEYBOARD".to_string()]).unwrap_err(),
        "invalid_scopes"
    );
}