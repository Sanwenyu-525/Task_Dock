//! 两个独立 Bearer 身份经 TLS 请求同一个隔离发件箱。
use super::*;

async fn request_file(port: u16, token: &str, path: &str, payload: Option<Value>) -> (u16, Value) {
    let method = if payload.is_some() { "POST" } else { "GET" };
    let aad = format!("taskdock-sync-v1|{method}|{path}");
    let key = derive_key(&hash_token(token));
    let body = payload.map(|data| encrypt_envelope(&key, &aad, &data).unwrap().to_string());
    let (status, body) = tls_request(port, method, path, Some(token), body.as_deref()).await;
    let json = serde_json::from_str(&body).unwrap();
    if status == 200 {
        (status, decrypt_envelope(&key, &aad, &json).unwrap())
    } else {
        (status, json)
    }
}

#[tokio::test]
async fn shared_outbox_and_private_uploads_across_two_devices() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let base = std::env::temp_dir().join(format!("taskdock-device-files-{}", uuid::Uuid::new_v4()));
    let root = base.join("mobile_files");
    files::ensure_dirs(&root).unwrap();
    let state = MobileSyncState::new(&db, root.clone());
    let port = spawn_server(&db, &state).await;
    let a = device_token_fixture();
    let b = "cd".repeat(32);
    insert_device(&db, "phone-a", &a);
    insert_device(&db, "phone-b", &b);

    let source = base.join("shared.txt");
    std::fs::write(&source, b"shared").unwrap();
    let offer = files::create_offers(&db, &root, &[source.to_string_lossy().into_owned()])
        .unwrap()
        .remove(0);
    // 旧手机仍可创建自己的上传；另一台手机既不能查看该记录，也不能读取或删除它。
    let (status, created) = request_file(
        port,
        &a,
        "/v1/files",
        Some(json!({"name":"a.txt","size":6})),
    )
    .await;
    assert_eq!(status, 200);
    let upload_id = created["file"]["id"].as_str().unwrap();
    for (token, owns_upload) in [(&a, true), (&b, false)] {
        let (status, list) = request_file(port, token, "/v1/files", None).await;
        assert_eq!(status, 200);
        let rows = list["files"].as_array().unwrap();
        assert!(rows.iter().any(|row| row["id"] == offer.id.as_str()));
        assert_eq!(rows.iter().any(|row| row["id"] == upload_id), owns_upload);
        let chunk_path = format!("/v1/files/{}/chunk/0", offer.id);
        let (status, chunk) = request_file(port, token, &chunk_path, None).await;
        assert_eq!(status, 200);
        assert_eq!(chunk["data"], STANDARD.encode(b"shared"));
        assert_eq!(
            request_file(port, token, &format!("/v1/files/{upload_id}/chunk/0"), None)
                .await
                .0,
            404
        );
    }
    let delete_own = format!("/v1/files/{upload_id}/delete");
    assert_eq!(
        request_file(port, &b, &delete_own, Some(json!({}))).await.0,
        404
    );
    assert_eq!(
        request_file(port, &a, &delete_own, Some(json!({}))).await.0,
        200
    );

    // 旧协议的共享删除是全局动作。新版手机的「本机隐藏」走本机数据库。
    let delete_shared = format!("/v1/files/{}/delete", offer.id);
    assert_eq!(
        request_file(port, &b, &delete_shared, Some(json!({})))
            .await
            .0,
        200
    );
    for token in [&a, &b] {
        let (status, list) = request_file(port, token, "/v1/files", None).await;
        assert_eq!(status, 200);
        assert!(list["files"].as_array().unwrap().is_empty());
        assert_eq!(
            request_file(
                port,
                token,
                &format!("/v1/files/{}/chunk/0", offer.id),
                None
            )
            .await
            .0,
            404
        );
    }
    assert_eq!(std::fs::read(&source).unwrap(), b"shared");
    std::fs::remove_dir_all(base).unwrap();
}
