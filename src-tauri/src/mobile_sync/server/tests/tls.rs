//! TLS 握手与明文拒绝测试。

use super::*;
use crate::mobile_sync::tls;

#[tokio::test]
async fn tls_handshake_succeeds_and_health_reports_v2() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let (status, body) = tls_request(port, "GET", "/v1/health", None, None).await;
    assert_eq!(status, 200);
    assert!(body.contains("\"api_version\":2"), "{body}");
    assert!(body.contains("taskdock-mobile-sync"), "{body}");
}

#[tokio::test]
async fn plaintext_clients_get_no_http_response() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let text = plaintext_request(port, "GET /v1/health HTTP/1.1\r\nHost: localhost\r\n\r\n").await;
    assert!(
        !text.contains("200"),
        "明文请求不应得到任何 HTTP 响应：{text}"
    );
}

#[tokio::test]
async fn untrusted_root_fails_handshake() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    // 用另一份自签证书做客户端根：不应信任服务端证书。
    let other_dir = std::env::temp_dir().join("taskdock-mobile-server-test-other");
    let _ = tls::load_or_create(&other_dir).unwrap();
    let other_pem =
        std::fs::read_to_string(other_dir.join(tls::TLS_DIR_NAME).join(tls::CERT_FILE)).unwrap();
    let builder = native_tls::TlsConnector::builder()
        .add_root_certificate(native_tls::Certificate::from_pem(other_pem.as_bytes()).unwrap())
        .danger_accept_invalid_hostnames(true)
        .build()
        .unwrap();
    let other_connector = tokio_native_tls::TlsConnector::from(builder);
    let result = other_connector.connect("localhost", tcp).await;
    assert!(result.is_err(), "陌生根证书的 TLS 握手必须失败");
}

#[tokio::test]
async fn changes_with_invalid_token_returns_401() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = "a".repeat(64);
    let (status, body) = tls_request(port, "GET", "/v1/changes?since=0", Some(&token), None).await;
    assert_eq!(status, 401, "{body}");
    assert!(body.contains("unauthorized"), "{body}");
}

#[tokio::test]
async fn changes_with_revoked_device_returns_401() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-revoked", &token);
    assert!(crate::mobile_sync::revoke_device(&db, "device-revoked").unwrap());
    let (status, body) = tls_request(port, "GET", "/v1/changes?since=0", Some(&token), None).await;
    assert_eq!(status, 401, "{body}");
}
