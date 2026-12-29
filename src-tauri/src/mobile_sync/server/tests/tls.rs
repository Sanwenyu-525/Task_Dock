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


#[tokio::test]
async fn authenticated_ping_discloses_exact_instance_only_to_current_device_on_loopback() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let instance_id = state.lock().instance_id.clone();
    // Isolate the actual HTTP/TLS route to synthetic local loopback. Do not
    // expose the fixture on LAN or use any real user's database/credentials.
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    db.set_setting("mobile_sync_enabled", serde_json::json!(true)).unwrap();
    db.set_setting("mobile_sync_port", serde_json::json!(port)).unwrap();
    state.set_running(port);
    let token = device_token_fixture();
    insert_device(&db, "fixture-migration-device", &token);
    let server = {
        let db = db.clone();
        let state = state.clone();
        let tls = shared_tls();
        tokio::spawn(async move { serve(listener, db, state, port, tls).await })
    };
    let (status, body) = tls_request(port, "GET", "/v1/health", None, None).await;
    assert_eq!(status, 200);
    assert!(serde_json::from_str::<serde_json::Value>(&body).unwrap().get("instance_id").is_none());
    let wrong = "a".repeat(64);
    for credential in [None, Some(wrong.as_str())] {
        let (status, body) = tls_request(port, "GET", "/v1/ping", credential, None).await;
        assert_eq!(status, 401);
        assert!(serde_json::from_str::<serde_json::Value>(&body).unwrap().get("instance_id").is_none());
    }
    let (status, body) = tls_request(port, "GET", "/v1/ping", Some(&token), None).await;
    assert_eq!(status, 200);
    let result: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(result["api_version"], 2);
    assert_eq!(result["device_id"], "fixture-migration-device");
    assert_eq!(result["instance_id"], instance_id);
    assert!(!body.contains(&token));
    assert!(crate::mobile_sync::revoke_device(&db, "fixture-migration-device").unwrap());
    let (status, body) = tls_request(port, "GET", "/v1/ping", Some(&token), None).await;
    assert_eq!(status, 401);
    assert!(serde_json::from_str::<serde_json::Value>(&body).unwrap().get("instance_id").is_none());
    server.abort();
    let _ = server.await;
}
