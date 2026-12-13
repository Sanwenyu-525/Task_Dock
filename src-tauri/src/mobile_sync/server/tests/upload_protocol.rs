//! 新创建入口的 TLS、AAD、请求字段与旧入口兼容性。

use super::super::*;
use crate::mobile_sync::server::tests::*;
use sha2::Digest;

async fn create_request(
    port: u16,
    token: &str,
    path: &str,
    aad: &str,
    payload: Value,
) -> (u16, Value) {
    let key = derive_key(&hash_token(token));
    let envelope = encrypt_envelope(&key, aad, &payload).unwrap().to_string();
    let (status, body) = tls_request(port, "POST", path, Some(token), Some(&envelope)).await;
    let value: Value = serde_json::from_str(&body).unwrap();
    let value = if status == 200 {
        decrypt_envelope(&key, aad, &value).unwrap()
    } else {
        value
    };
    (status, value)
}

#[tokio::test]
async fn upload_create_is_encrypted_idempotent_and_legacy_entry_remains_compatible() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let base =
        std::env::temp_dir().join(format!("taskdock-create-protocol-{}", uuid::Uuid::new_v4()));
    let root = base.join("mobile_files");
    let state = MobileSyncState::new(&db, root.clone());
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "phone-upload", &token);
    let path = "/v1/files/uploads";
    let aad = files::AAD_FILE_CREATE_IDEMPOTENT;
    let payload = json!({ "name": "test.bin", "size": files::CHUNK_BYTES + 1, "clientTransferId": "task_123" });
    let (status, first) = create_request(port, &token, path, aad, payload.clone()).await;
    assert_eq!(status, 200, "{first}");
    assert_eq!(first["file"]["client_transfer_id"], "task_123");
    assert!(first["file"].get("stored_path").is_none());
    let id = first["file"]["id"].as_str().unwrap();
    let bytes = vec![7; files::CHUNK_BYTES as usize];
    files::write_chunk(&db, "phone-upload", id, 0, &bytes).unwrap();
    let (status, replay) = create_request(port, &token, path, aad, payload).await;
    assert_eq!(status, 200, "{replay}");
    assert_eq!(replay["file"]["id"], id);
    assert_eq!(replay["file"]["received_chunks"], 1);
    assert_eq!(
        replay["file"]["received_sha256"],
        format!("{:x}", sha2::Sha256::digest(&bytes))
    );

    for (payload, expected) in [
        (
            json!({"name":"changed.bin","size":files::CHUNK_BYTES+1,"clientTransferId":"task_123"}),
            409,
        ),
        (json!({"name":"test.bin","size":8}), 400),
        (
            json!({"name":"test.bin","size":8,"client_transfer_id":"snake_case"}),
            400,
        ),
        (
            json!({"name":"test.bin","size":8,"clientTransferId":"bad/key"}),
            400,
        ),
    ] {
        let (status, body) = create_request(port, &token, path, aad, payload).await;
        assert_eq!(status, expected, "{body}");
    }
    // 不能将旧创建密文挪到新路径；AAD 在落库前拒绝跨端点重放。
    let (status, _) = create_request(
        port,
        &token,
        path,
        files::AAD_FILE_CREATE,
        json!({"name":"a","size":8,"clientTransferId":"wrong-aad"}),
    )
    .await;
    assert_eq!(status, 400);
    let (status, _) = tls_request(port, "POST", path, None, Some("{}")).await;
    assert_eq!(status, 401);
    for _ in 0..2 {
        let (status, _) = create_request(
            port,
            &token,
            "/v1/files",
            files::AAD_FILE_CREATE,
            json!({"name":"legacy.bin","size":8}),
        )
        .await;
        assert_eq!(status, 200);
    }
    assert_eq!(files::list_all(&db).unwrap().len(), 3);
    db.set_setting("mobile_sync_enabled", json!(false)).unwrap();
    let _ = std::fs::remove_dir_all(base);
}

#[test]
fn dedicated_create_route_cannot_be_confused_with_legacy_file_id() {
    assert!(!is_file_id("uploads"));
    assert!(matches!(
        parse_file_route("POST", "/v1/files/uploads"),
        Some(FileRouteMatch::Route(FileRoute::CreateIdempotent))
    ));
    assert!(matches!(
        parse_file_route("GET", "/v1/files/uploads"),
        Some(FileRouteMatch::MethodNotAllowed)
    ));
}
