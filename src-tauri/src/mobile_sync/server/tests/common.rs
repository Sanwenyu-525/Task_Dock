//! 手机接入测试共享夹具。

use super::super::*;
use crate::mobile_sync::{hash_token, tls, PairRequest};
use std::path::PathBuf;
use std::sync::OnceLock;

/// 复用同一份证书文件以避免反复生成 RSA；每次身份由本次服务持有并释放。
/// 含系统密钥容器的 TlsIdentity 不能放进永不析构的静态 OnceLock。
pub(crate) fn shared_tls() -> tls::TlsIdentity {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    let dir = DIR.get_or_init(|| {
        let dir = std::env::temp_dir().join("taskdock-mobile-server-test");
        // 首次证书生成也串行；只缓存路径，临时身份在初始化结束前释放。
        let _ = tls::load_or_create(&dir).expect("初始化测试证书");
        dir
    });
    tls::load_or_create(dir).expect("测试 TLS 身份")
}

pub(crate) fn shared_cert_pem() -> &'static String {
    static PEM: OnceLock<String> = OnceLock::new();
    PEM.get_or_init(|| {
        let dir = std::env::temp_dir().join("taskdock-mobile-server-test");
        std::fs::read_to_string(dir.join(tls::TLS_DIR_NAME).join(tls::CERT_FILE))
            .expect("读取测试证书")
    })
}

/// 启动一个真实的 TLS-only 监听（随机端口），返回端口。
pub(crate) async fn spawn_server(db: &Arc<Db>, state: &MobileSyncState) -> u16 {
    let listener = bind(0).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    db.set_setting("mobile_sync_enabled", serde_json::json!(true))
        .unwrap();
    db.set_setting("mobile_sync_port", serde_json::json!(port))
        .unwrap();
    state.set_running(port);
    let db = db.clone();
    let state = state.clone();
    let tls = shared_tls().clone();
    tokio::spawn(async move {
        serve(listener, db, state, port, tls).await;
    });
    port
}

pub(crate) fn test_state() -> MobileSyncState {
    let db = crate::db::Db::open_in_memory().unwrap();
    MobileSyncState::new(
        &db,
        std::env::temp_dir().join("taskdock-mobile-server-test-files"),
    )
}

pub(crate) fn connector() -> tokio_native_tls::TlsConnector {
    let pem = shared_cert_pem();
    let mut builder = native_tls::TlsConnector::builder();
    builder
        .add_root_certificate(
            native_tls::Certificate::from_pem(pem.as_bytes()).expect("解析测试证书"),
        )
        // 自签证书只有 CN，不含 IP SAN；身份由根证书链承担（与手机端
        // SPKI 指纹固定同级的验证强度），主机名校验在此明确关闭。
        .danger_accept_invalid_hostnames(true);
    tokio_native_tls::TlsConnector::from(builder.build().unwrap())
}

/// 发起一次 HTTPS 请求并返回 (status, body)。
pub(crate) async fn tls_request(
    port: u16,
    method: &str,
    path: &str,
    token: Option<&str>,
    body: Option<&str>,
) -> (u16, String) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let mut tls = connector()
        .connect("localhost", tcp)
        .await
        .expect("TLS 握手应成功");
    let mut request =
        format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n");
    if let Some(token) = token {
        request.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    if let Some(body) = body {
        request.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            body.len()
        ));
    }
    request.push_str("\r\n");
    if let Some(body) = body {
        request.push_str(body);
    }
    tls.write_all(request.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    tls.read_to_end(&mut raw).await.unwrap();
    let text = String::from_utf8_lossy(&raw).to_string();
    let status: u16 = text
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    let body = text
        .split_once("\r\n\r\n")
        .map(|(_, body)| body.to_string())
        .unwrap_or_default();
    (status, body)
}

/// 直接用明文 TCP 请求（v1 旧客户端行为）：不得得到任何 HTTP 响应。
pub(crate) async fn plaintext_request(port: u16, request: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    tcp.write_all(request.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    // 握手失败后服务端断开：读端要么 EOF 要么报错，都不该出现 200。
    let _ = tokio::time::timeout(Duration::from_secs(5), async {
        let _ = tcp.read_to_end(&mut raw).await;
    })
    .await;
    String::from_utf8_lossy(&raw).to_string()
}

pub(crate) fn device_token_fixture() -> String {
    "ab".repeat(32)
}

pub(crate) fn insert_device(db: &Arc<Db>, device_id: &str, token: &str) {
    let hash = hash_token(token);
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO mobile_devices (id, name, platform, token_hash, created_at)
             VALUES (?1, '测试手机', 'android', ?2, '2026-11-12T00:00:00Z')",
            rusqlite::params![device_id, hash],
        )?;
        Ok(())
    })
    .unwrap();
}
