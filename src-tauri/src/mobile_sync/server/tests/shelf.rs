//! 配对请求兼容性与暂存架文件接口测试。

use super::*;

#[test]
fn pair_request_deserializes_v2_clients() {
    let request: PairRequest = serde_json::from_str(
        r#"{"code":"482913","device_name":"Android 手机","platform":"android","device_uid":"0f8fad5b-d9cb-469f-a165-70867728950e"}"#,
    )
    .unwrap();
    assert_eq!(request.code, "482913");
    assert_eq!(request.device_uid.len(), 36);
}

#[tokio::test]
async fn shelf_endpoint_import_is_owned_encrypted_and_idempotent() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let base = std::env::temp_dir().join(format!(
        "taskdock-shelf-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let files_root = base.join("mobile_files");
    let state = MobileSyncState::new(&db, files_root.clone());
    let port = spawn_server(&db, &state).await;

    let token = device_token_fixture();
    insert_device(&db, "device-shelf", &token);
    let token_other = "b".repeat(64);
    insert_device(&db, "device-shelf-2", &token_other);

    let bytes = vec![7u8; 64];
    let file = files::create_upload(&db, &files_root, "device-shelf", "photo.bin", 64).unwrap();
    files::write_chunk(&db, "device-shelf", &file.id, 0, &bytes).unwrap();
    files::complete_upload(&db, &files_root, "device-shelf", &file.id).unwrap();

    let key = derive_key(&hash_token(&token));
    let aad = files::aad_file_shelf(&file.id);
    let envelope = encrypt_envelope(&key, &aad, &json!({ "group_id": Value::Null })).unwrap();
    let body = serde_json::to_string(&envelope).unwrap();

    // 第一次导入：200，响应回传 shelf 三字段。
    let (status, resp) = tls_request(
        port,
        "POST",
        &format!("/v1/files/{}/shelf", file.id),
        Some(&token),
        Some(&body),
    )
    .await;
    assert_eq!(status, 200, "{resp}");
    let data = decrypt_envelope(&key, &aad, &serde_json::from_str(&resp).unwrap()).unwrap();
    let item_id = data["file"]["shelf_item_id"]
        .as_str()
        .expect("响应应带 ShelfItem.id");
    assert_eq!(item_id, format!("mf-{}", file.id));
    assert!(data["file"]["shelf_imported_at"].is_string());
    assert!(data["file"]["device_id"].as_str() == Some("device-shelf"));
    // 落盘路径绝不下发。
    assert!(data["file"].get("stored_path").is_none());

    // 幂等：第二次导入返回同一 ShelfItem.id，暂存架仍只有一条。
    let (status, resp) = tls_request(
        port,
        "POST",
        &format!("/v1/files/{}/shelf", file.id),
        Some(&token),
        Some(&body),
    )
    .await;
    assert_eq!(status, 200, "{resp}");
    let again = decrypt_envelope(&key, &aad, &serde_json::from_str(&resp).unwrap()).unwrap();
    assert_eq!(again["file"]["shelf_item_id"].as_str(), Some(item_id));
    let item_count: i64 = db
        .with_conn(|conn| Ok(conn.query_row("SELECT COUNT(*) FROM shelf_items", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(item_count, 1);
    let origin: Option<String> = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT origin FROM shelf_items WHERE id = ?1",
                [item_id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(origin.as_deref(), Some(files::SHELF_ORIGIN_MOBILE_CAPTURE));

    // 其他设备：用其他设备的密钥加密，服务端解密后按归属返回 404，不泄露存在性，也不建条目。
    let key_other = derive_key(&hash_token(&token_other));
    let body_other = serde_json::to_string(
        &encrypt_envelope(&key_other, &aad, &json!({ "group_id": Value::Null })).unwrap(),
    )
    .unwrap();
    let (status, resp) = tls_request(
        port,
        "POST",
        &format!("/v1/files/{}/shelf", file.id),
        Some(&token_other),
        Some(&body_other),
    )
    .await;
    assert_eq!(status, 404, "{resp}");

    let _ = std::fs::remove_dir_all(&base);
}

#[tokio::test]
async fn shelf_groups_endpoint_requires_auth_and_returns_encrypted_list() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-groups", &token);

    // 未携带令牌：401。
    let (status, resp) = tls_request(port, "GET", "/v1/shelf/groups", None, None).await;
    assert_eq!(status, 401, "{resp}");

    // 已配对设备：200，响应为加密信封，解出分组列表。
    let (status, resp) = tls_request(port, "GET", "/v1/shelf/groups", Some(&token), None).await;
    assert_eq!(status, 200, "{resp}");
    let key = derive_key(&hash_token(&token));
    let data = decrypt_envelope(
        &key,
        files::AAD_SHELF_GROUPS,
        &serde_json::from_str(&resp).unwrap(),
    )
    .unwrap();
    let groups = data["groups"].as_array().expect("应返回 groups 数组");
    assert!(!groups.is_empty(), "默认分组应存在");
    for group in groups {
        assert!(group["id"].is_string());
        assert!(group["name"].is_string());
        assert!(group["builtin"].is_boolean());
        // 契约 2.2：不下发条目总数与排序字段。
        assert!(group.get("item_count").is_none());
        assert!(group.get("sort_order").is_none());
    }
}
