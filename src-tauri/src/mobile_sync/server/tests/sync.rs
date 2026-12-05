//! 配对、同步拉取/推送与鉴权测试。

use super::*;

#[tokio::test]
async fn pair_wrong_code_locks_after_max_attempts() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    state.start_session_for_test("123456");

    let body = r#"{"code":"999999","device_name":"Pixel","platform":"android"}"#;
    for attempt in 1..=5 {
        let (status, resp) = tls_request(port, "POST", "/v1/pair", None, Some(body)).await;
        if attempt < 5 {
            assert_eq!(status, 401, "第 {attempt} 次: {resp}");
        } else {
            assert_eq!(status, 429, "第 {attempt} 次: {resp}");
            assert!(resp.contains("too_many_attempts"), "{resp}");
        }
    }
}

#[tokio::test]
async fn ops_replay_is_idempotent_and_wrong_key_rejected() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-ops", &token);
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, description, priority, status, category, tags,
                                advance_minutes, created_at, updated_at)
             VALUES ('task-1', '旧标题', '', 1, 'pending', '', '[]', 0,
                     '2026-11-12T00:00:00Z', '2026-11-12T00:00:00Z')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    // v43 触发器在 INSERT 时已写一条变更日志：以真实最新 seq 作为 base_rev。
    let base_rev: i64 = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT MAX(seq) FROM sync_changes WHERE entity='task' AND id='task-1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();

    let key = derive_key(&hash_token(&token));
    let envelope = encrypt_envelope(
        &key,
        AAD_PUSH,
        &serde_json::json!({
            "device_id": "device-ops",
            "ops": [{
                "op_id": "op-replay-1",
                "entity": "task",
                "id": "task-1",
                "base_rev": base_rev,
                "patch": { "title": "新标题" }
            }]
        }),
    )
    .unwrap();
    let body = serde_json::to_string(&envelope).unwrap();

    for round in 1..=2 {
        let (status, resp) = tls_request(port, "POST", "/v1/ops", Some(&token), Some(&body)).await;
        assert_eq!(status, 200, "第 {round} 轮: {resp}");
        let data = decrypt_envelope(&key, AAD_PUSH, &serde_json::from_str(&resp).unwrap())
            .expect("响应应可用正确密钥解密");
        assert_eq!(
            data["ack"],
            serde_json::json!(["op-replay-1"]),
            "第 {round} 轮 conflicts={:?}",
            data["conflicts"]
        );
    }

    // 幂等：重放不产生第二条 sync_ops；变更日志 = INSERT 基线 + 一次 UPDATE，
    // 重放不产生第三条。
    let (ops_count, changes_count, title): (i64, i64, String) = db
        .with_conn(|conn| {
            Ok((
                conn.query_row("SELECT COUNT(*) FROM sync_ops", [], |r| r.get(0))?,
                conn.query_row(
                    "SELECT COUNT(*) FROM sync_changes WHERE entity='task' AND id='task-1'",
                    [],
                    |r| r.get(0),
                )?,
                conn.query_row("SELECT title FROM tasks WHERE id='task-1'", [], |r| {
                    r.get(0)
                })?,
            ))
        })
        .unwrap();
    assert_eq!(ops_count, 1);
    assert_eq!(changes_count, 2);
    assert_eq!(title, "新标题");

    // 错误密钥：解密失败 → 400，不落库。
    let other_key = derive_key(&"ff".repeat(32));
    let bad = serde_json::to_string(
        &encrypt_envelope(
            &other_key,
            AAD_PUSH,
            &serde_json::json!({"device_id": "device-ops", "ops": []}),
        )
        .unwrap(),
    )
    .unwrap();
    let (status, _) = tls_request(port, "POST", "/v1/ops", Some(&token), Some(&bad)).await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn changes_returns_encrypted_envelope_for_paired_device() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-pull", &token);
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, description, priority, status, category, tags,
                                advance_minutes, created_at, updated_at)
             VALUES ('task-pull', '机密任务', '', 1, 'pending', '', '[]', 0,
                     '2026-11-12T00:00:00Z', '2026-11-12T00:00:00Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO sync_changes (entity, id, deleted, changed_at)
             VALUES ('task', 'task-pull', 0, '2026-11-12T00:00:00Z')",
            [],
        )?;
        Ok(())
    })
    .unwrap();

    let (status, resp) = tls_request(port, "GET", "/v1/changes?since=0", Some(&token), None).await;
    assert_eq!(status, 200);
    // 传输层之上仍是加密信封：明文里不应出现任务标题。
    assert!(!resp.contains("机密任务"), "pull 响应必须加密：{resp}");
    let key = derive_key(&hash_token(&token));
    let data = decrypt_envelope(&key, AAD_PULL, &serde_json::from_str(&resp).unwrap()).unwrap();
    assert_eq!(data["changes"][0]["fields"]["title"], "机密任务");
}

/// 构造一个加密 push 信封；`trace_id` 为 None 时字段整个省略（旧客户端形态）。
fn push_envelope(device_id: &str, token: &str, trace_id: Option<&str>) -> String {
    let key = derive_key(&hash_token(token));
    let mut payload = json!({ "device_id": device_id, "ops": [] });
    if let Some(trace) = trace_id {
        payload["traceId"] = json!(trace);
    }
    let envelope = encrypt_envelope(&key, AAD_PUSH, &payload).unwrap();
    serde_json::to_string(&envelope).unwrap()
}

fn decrypt_push(token: &str, resp: &str) -> Value {
    let key = derive_key(&hash_token(token));
    decrypt_envelope(&key, AAD_PUSH, &serde_json::from_str(resp).unwrap()).unwrap()
}

#[tokio::test]
async fn pull_issues_session_trace_shared_across_subsequent_pulls() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-trace-pull", &token);

    async fn pull_trace(port: u16, token: &str) -> String {
        let (status, resp) =
            tls_request(port, "GET", "/v1/changes?since=0", Some(token), None).await;
        assert_eq!(status, 200, "{resp}");
        let key = derive_key(&hash_token(token));
        let data = decrypt_envelope(&key, AAD_PULL, &serde_json::from_str(&resp).unwrap()).unwrap();
        data["traceId"]
            .as_str()
            .expect("pull 必须下发会话 traceId")
            .to_string()
    }

    let first = pull_trace(port, &token).await;
    let second = pull_trace(port, &token).await;
    assert_eq!(first, second, "同一设备的后续 pull 必须共享同一 trace_id");
    assert!(crate::diagnostics::trace::validate_external_id(&first).is_some());
}

#[tokio::test]
async fn push_adopts_valid_trace_discards_invalid_and_reuses_session() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-trace-push", &token);

    // 合法外部 trace：采用并回传。
    let body1 = push_envelope("device-trace-push", &token, Some("0123456789abcdef"));
    let (status, resp) = tls_request(port, "POST", "/v1/ops", Some(&token), Some(&body1)).await;
    assert_eq!(status, 200, "{resp}");
    assert_eq!(decrypt_push(&token, &resp)["traceId"], "0123456789abcdef");

    // 非法 trace（大写/非 hex）：静默丢弃，沿用会话 trace，请求不被拒绝。
    let body2 = push_envelope("device-trace-push", &token, Some("NOT-HEX!!"));
    let (status, resp) = tls_request(port, "POST", "/v1/ops", Some(&token), Some(&body2)).await;
    assert_eq!(status, 200, "{resp}");
    assert_eq!(decrypt_push(&token, &resp)["traceId"], "0123456789abcdef");

    // 旧客户端不传 traceId：仍沿用会话 trace，字段不缺失。
    let body3 = push_envelope("device-trace-push", &token, None);
    let (status, resp) = tls_request(port, "POST", "/v1/ops", Some(&token), Some(&body3)).await;
    assert_eq!(status, 200, "{resp}");
    assert_eq!(decrypt_push(&token, &resp)["traceId"], "0123456789abcdef");
}

#[tokio::test]
async fn trace_value_does_not_change_authentication_outcome() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-trace-auth", &token);

    // 无效令牌：即使请求体携带 traceId，认证路径不读 trace，仍返回 401。
    let bad_token = "c".repeat(64);
    let bad_body = push_envelope("device-trace-auth", &bad_token, Some("0123456789abcdef"));
    let (status, _) = tls_request(port, "POST", "/v1/ops", Some(&bad_token), Some(&bad_body)).await;
    assert_eq!(status, 401);

    // 有效令牌 + 畸形 trace：鉴权通过（200），trace 不影响信任判断。
    let body = push_envelope("device-trace-auth", &token, Some("zzz-garbage-value"));
    let (status, resp) = tls_request(port, "POST", "/v1/ops", Some(&token), Some(&body)).await;
    assert_eq!(status, 200, "{resp}");
}
