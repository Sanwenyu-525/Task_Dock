//! 手机投屏 3A 帧协议的纯函数回归：端口推导、握手校验、帧头编解码、帧率折算。
//!
//! 为什么断言在集成测试里而不是 `cast/protocol.rs` 的 `#[cfg(test)] mod`：
//! 2026-12-14 本机 `cargo test --lib` 的测试二进制无法加载（STATUS_ENTRYPOINT_NOT_FOUND
//! 0xC0000139，`--list` 也一样；同一工具链最小工程与 `tests/` 下的集成测试二进制都能正常
//! 运行，且干净重链后仍复现），为不把「没跑过」写成「通过」，把这些断言放到能真正执行的
//! 集成测试里。协议函数都是 `pub`，断言与原单测逐条一致。

use task_dock_lib::mobile_sync::cast::protocol::{
    average_fps, cast_port_for, decode_frame_header, encode_frame_header, parse_handshake,
    HandshakeReject, MAX_FRAME_BYTES, MAX_HANDSHAKE_BYTES, PROTOCOL_VERSION,
    PROTOCOL_VERSION_CONTROL,
};

#[test]
fn cast_port_skips_reserved_and_starts_at_next() {
    // 默认手机接入端口：直接 +1。
    assert_eq!(cast_port_for(47822), Some(47823));
    // +1 落到 http_ingest、+2 落到手机接入默认值，都必须继续往后找。
    assert_eq!(cast_port_for(47820), Some(47823));
    // 用户把接入端口改到 47818 时，+1/+2 都空着，不越过可用端口去抢 47823。
    assert_eq!(cast_port_for(47818), Some(47819));
    // +1 落到 Agent API 保留端口。
    assert_eq!(cast_port_for(47910), Some(47912));
    // 越界：65535 无法 +1。
    assert_eq!(cast_port_for(u16::MAX), None);
    // 边界可用值仍应可用。
    assert_eq!(cast_port_for(65534), Some(65535));
}

#[test]
fn parses_valid_handshake() {
    let line = r#"{"v":1,"ticket":"0123456789abcdef0123456789abcdef","device":"abc12345","w":1080,"h":2400,"fmt":"jpeg","fps":5}"#;
    let parsed = parse_handshake(line).unwrap();
    assert_eq!(parsed.v, PROTOCOL_VERSION);
    assert_eq!(parsed.w, 1080);
    assert_eq!(parsed.h, 2400);
    assert_eq!(parsed.fps, 5);
}

#[test]
fn rejects_bad_handshakes() {
    assert_eq!(parse_handshake("").unwrap_err(), HandshakeReject::Invalid);
    assert_eq!(
        parse_handshake(r#"{"v":3,"ticket":"0123456789abcdef0123456789abcdef"}"#).unwrap_err(),
        HandshakeReject::UnsupportedVersion
    );
    // v2 是受控模式：缺 session_id / scopes / grant 一律 invalid_control。
    assert_eq!(
        parse_handshake(r#"{"v":2,"ticket":"0123456789abcdef0123456789abcdef"}"#).unwrap_err(),
        HandshakeReject::InvalidControl
    );
    // v1 只读投屏不得夹带受控字段。
    assert_eq!(
        parse_handshake(
            r#"{"v":1,"ticket":"0123456789abcdef0123456789abcdef","session_id":"0123456789abcdef0123456789abcdef"}"#
        )
        .unwrap_err(),
        HandshakeReject::InvalidControl
    );
    // 票据必须 32 位小写 hex。
    assert_eq!(
        parse_handshake(r#"{"v":1,"ticket":"0123456789ABCDEF0123456789abcdef"}"#).unwrap_err(),
        HandshakeReject::InvalidTicket
    );
    assert_eq!(
        parse_handshake(r#"{"v":1,"ticket":"short"}"#).unwrap_err(),
        HandshakeReject::InvalidTicket
    );
    assert_eq!(
        parse_handshake(r#"{"v":1,"ticket":"0123456789abcdef0123456789abcdef","fmt":"h264"}"#)
            .unwrap_err(),
        HandshakeReject::UnsupportedFormat
    );
    // 超长行在解析前就被拒。
    let long = format!(
        r#"{{"v":1,"ticket":"0123456789abcdef0123456789abcdef","device":"{}"}}"#,
        "x".repeat(MAX_HANDSHAKE_BYTES)
    );
    assert_eq!(parse_handshake(&long).unwrap_err(), HandshakeReject::TooLong);
}

#[test]
fn parses_valid_v2_handshake_and_rejects_bad_control_fields() {
    let line = r#"{"v":2,"ticket":"0123456789abcdef0123456789abcdef","device":"abc12345","w":1080,"h":2400,"fmt":"jpeg","fps":5,"session_id":"11111111111111111111111111111111","scopes":["SCREEN_VIEW","INPUT_TOUCH"],"grant":{"grant_id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","session_id":"11111111111111111111111111111111","session_nonce":"fedcba9876543210fedcba9876543210","device_uid":"abc12345","scopes":["SCREEN_VIEW","INPUT_TOUCH"],"auth_method":"device_credential","issued_at":1000,"expires_at":61000,"signature":"AAAA"}}"#;
    let parsed = parse_handshake(line).unwrap();
    assert_eq!(parsed.v, PROTOCOL_VERSION_CONTROL);
    assert!(parsed.is_control());
    assert_eq!(parsed.session_id.as_deref(), Some("11111111111111111111111111111111"));
    assert_eq!(parsed.scopes, vec!["SCREEN_VIEW", "INPUT_TOUCH"]);
    assert!(parsed.grant.is_some());

    // 未知 scope / 重复 scope / 非法 session_id 一律按 invalid_control 拒绝。
    let unknown = line.replace("INPUT_TOUCH", "INPUT_KEYBOARD");
    assert_eq!(parse_handshake(&unknown).unwrap_err(), HandshakeReject::InvalidControl);
    let duplicate = line.replace(
        r#""scopes":["SCREEN_VIEW","INPUT_TOUCH"],"grant""#,
        r#""scopes":["SCREEN_VIEW","SCREEN_VIEW"],"grant""#,
    );
    assert_eq!(parse_handshake(&duplicate).unwrap_err(), HandshakeReject::InvalidControl);
    let bad_session = line.replace(r#""session_id":"11111111111111111111111111111111""#, r#""session_id":"not-hex""#);
    assert_eq!(parse_handshake(&bad_session).unwrap_err(), HandshakeReject::InvalidControl);
    // v2 不得省略 grant。
    let no_grant = r#"{"v":2,"ticket":"0123456789abcdef0123456789abcdef","session_id":"11111111111111111111111111111111","scopes":["SCREEN_VIEW"]}"#;
    assert_eq!(parse_handshake(no_grant).unwrap_err(), HandshakeReject::InvalidControl);
}

#[test]
fn frame_header_roundtrip_and_heartbeat() {
    let header = encode_frame_header(1024, 7);
    let decoded = decode_frame_header(&header).unwrap();
    assert_eq!(decoded.total_len, 1032);
    assert_eq!(decoded.seq, 7);
    assert!(!decoded.is_heartbeat());
    assert_eq!(decoded.payload_len(), 1024);

    let heartbeat = encode_frame_header(0, 8);
    let decoded = decode_frame_header(&heartbeat).unwrap();
    assert!(decoded.is_heartbeat());
    assert_eq!(decoded.payload_len(), 0);
}

#[test]
fn frame_header_rejects_out_of_range() {
    // 0 长度与超过 2MB 都必须被拒，交给调用方断开。
    assert!(decode_frame_header(&[0, 0, 0, 0, 0, 0, 0, 1]).is_none());
    let too_big = (MAX_FRAME_BYTES + 1).to_be_bytes();
    let mut buf = [0u8; 8];
    buf[..4].copy_from_slice(&too_big);
    assert!(decode_frame_header(&buf).is_none());
    // 不足 8 字节。
    assert!(decode_frame_header(&[0, 0, 0]).is_none());
}

#[test]
fn average_fps_is_stable() {
    assert_eq!(average_fps(0, 0), 0.0);
    assert_eq!(average_fps(10, 2000), 5.0);
    assert_eq!(average_fps(7, 2000), 3.5);
}