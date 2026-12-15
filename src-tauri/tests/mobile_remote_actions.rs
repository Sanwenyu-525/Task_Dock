//! 远程动作通道（S4.1）的集成测试：白名单、参数校验、幂等、限流、状态机与审计。
//!
//! 用真实 SQLite（内存库）验证审计落库，用 `RecordingHost` 顶替 Tauri 命令层，
//! 因此不需要窗口、不需要 MockRuntime。

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;
use task_dock_lib::db::Db;
use task_dock_lib::mobile_sync::remote_actions::{
    parse_request, ActionRecord, RecordingHost, RemoteActions,
};
use task_dock_lib::mobile_sync::MobileDevice;

fn device(id: &str) -> MobileDevice {
    MobileDevice {
        id: id.to_string(),
        name: format!("测试机 {id}"),
        platform: "android".to_string(),
        created_at: "2026-12-14T00:00:00Z".to_string(),
        last_seen_at: None,
        last_ip: None,
        revoked_at: None,
    }
}

fn wait_terminal(
    actions: &RemoteActions,
    device_id: &str,
    action_id: &str,
) -> ActionRecord {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(record) = actions.status(device_id, action_id) {
            if record.status != "running" {
                return record;
            }
        }
        if Instant::now() > deadline {
            panic!("动作 {action_id} 在 10 秒内没有结束");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn audit_rows(db: &Db) -> Vec<(String, String, String, String, Option<String>)> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT category, event_type, action, result, reason_code
               FROM security_audit_log ORDER BY created_at, id",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    })
    .unwrap()
}

// ── 解析：白名单与参数 ─────────────────────────────────────────

#[test]
fn rejects_types_outside_whitelist() {
    for body in [
        json!({ "type": "shell.exec", "id": "x" }),
        json!({ "type": "Workflow.Run", "id": "x" }),
        json!({ "type": "tauri.invoke", "id": "x" }),
    ] {
        let reject = parse_request(&body).unwrap_err();
        assert_eq!(reject.code, "action_not_allowed", "body={body}");
        assert_eq!(reject.status, 400);
    }
    // 连 type 都没有：属于请求体不合法，不是「类型不在白名单」。
    assert_eq!(
        parse_request(&json!({ "id": "x" })).unwrap_err().code,
        "action_invalid_payload"
    );
}

#[test]
fn validates_target_and_payload_shapes() {
    // 目标 ID 必须有
    assert_eq!(
        parse_request(&json!({ "type": "workflow.run" })).unwrap_err().code,
        "action_invalid_payload"
    );
    // 含控制字符
    assert_eq!(
        parse_request(&json!({ "type": "workflow.run", "id": "a\u{0001}" }))
            .unwrap_err()
            .code,
        "action_invalid_payload"
    );
    // workflow.run 不接受 payload
    assert_eq!(
        parse_request(&json!({ "type": "workflow.run", "id": "wf", "payload": { "x": 1 } }))
            .unwrap_err()
            .code,
        "action_invalid_payload"
    );
    // clipboard.push 必须带 payload.text
    assert_eq!(
        parse_request(&json!({ "type": "clipboard.push" })).unwrap_err().code,
        "action_invalid_payload"
    );
    // clipboard.push 不许带 id
    assert_eq!(
        parse_request(&json!({ "type": "clipboard.push", "id": "x", "payload": { "text": "a" } }))
            .unwrap_err()
            .code,
        "action_invalid_payload"
    );
    // 超长文本
    let long = "x".repeat(100_001);
    assert_eq!(
        parse_request(&json!({ "type": "clipboard.push", "payload": { "text": long } }))
            .unwrap_err()
            .code,
        "action_payload_too_large"
    );
    // 幂等键格式
    assert_eq!(
        parse_request(&json!({
            "type": "workflow.run", "id": "wf", "idempotency_key": "short"
        }))
        .unwrap_err()
        .code,
        "action_invalid_idempotency_key"
    );
}

// ── 执行：状态机 + 审计 ────────────────────────────────────────

#[test]
fn successful_action_runs_once_and_is_audited() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let actions = RemoteActions::new();
    let host = Arc::new(RecordingHost::new());
    actions.attach_host(host.clone());
    let device = device("dev-1");

    let outcome = actions
        .submit(&db, &device, &json!({ "type": "workflow.run", "id": "wf-1" }))
        .unwrap();
    assert!(!outcome.deduplicated);
    assert_eq!(outcome.action.status, "running");
    assert_eq!(outcome.action.kind, "workflow.run");

    let record = wait_terminal(&actions, "dev-1", &outcome.action.id);
    assert_eq!(record.status, "succeeded");
    assert!(record.result.is_some());
    assert_eq!(host.calls(), vec![("workflow.run".to_string(), "wf-1".to_string(), None)]);

    let rows = audit_rows(&db);
    let events: Vec<&str> = rows.iter().map(|row| row.1.as_str()).collect();
    assert!(events.contains(&"REMOTE_ACTION_ACCEPTED"), "rows={rows:?}");
    assert!(events.contains(&"REMOTE_ACTION_SUCCEEDED"), "rows={rows:?}");
    // 类别与动作类型
    assert!(rows.iter().all(|row| row.0 == "action"));
    assert!(rows
        .iter()
        .any(|row| row.1 == "REMOTE_ACTION_SUCCEEDED" && row.2 == "workflow.run"));
    // 脱敏：审计里不出现目标 ID 与文本
    let dump = format!("{rows:?}");
    assert!(!dump.contains("wf-1"), "审计不应记录目标 ID: {dump}");
}

#[test]
fn idempotency_key_prevents_double_execution() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let actions = RemoteActions::new();
    let host = Arc::new(RecordingHost::new());
    actions.attach_host(host.clone());
    let device = device("dev-1");
    let body = json!({
        "type": "scenario.launch",
        "id": "sc-1",
        "idempotency_key": "retry-key-1"
    });

    let first = actions.submit(&db, &device, &body).unwrap();
    assert!(!first.deduplicated);
    wait_terminal(&actions, "dev-1", &first.action.id);
    let second = actions.submit(&db, &device, &body).unwrap();
    assert!(second.deduplicated);
    assert_eq!(second.action.id, first.action.id);

    // 只执行一次
    assert_eq!(host.calls().len(), 1);
}

#[test]
fn idempotency_is_scoped_per_device_and_type() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let actions = RemoteActions::new();
    let host = Arc::new(RecordingHost::new());
    actions.attach_host(host.clone());
    let body = json!({
        "type": "workflow.run", "id": "wf-1", "idempotency_key": "same-key-1"
    });

    let a = actions.submit(&db, &device("dev-a"), &body).unwrap();
    let b = actions.submit(&db, &device("dev-b"), &body).unwrap();
    assert!(!a.deduplicated);
    assert!(!b.deduplicated, "不同设备用同一个键不能互相去重");
    assert_ne!(a.action.id, b.action.id);
}

#[test]
fn failed_action_reports_error_and_audits_failure() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let actions = RemoteActions::new();
    actions.attach_host(Arc::new(RecordingHost::failing("action_target_not_found", "场景不存在")));
    let device = device("dev-1");

    let outcome = actions
        .submit(&db, &device, &json!({ "type": "scenario.launch", "id": "missing" }))
        .unwrap();
    let record = wait_terminal(&actions, "dev-1", &outcome.action.id);
    assert_eq!(record.status, "failed");
    assert_eq!(record.error.as_deref(), Some("action_target_not_found"));
    assert!(record.reason.unwrap().contains("场景不存在"));

    let rows = audit_rows(&db);
    assert!(rows
        .iter()
        .any(|row| row.1 == "REMOTE_ACTION_FAILED" && row.3 == "failed"));
}

#[test]
fn status_is_isolated_between_devices() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let actions = RemoteActions::new();
    actions.attach_host(Arc::new(RecordingHost::new()));
    let outcome = actions
        .submit(&db, &device("dev-a"), &json!({ "type": "workflow.run", "id": "wf-1" }))
        .unwrap();
    assert!(actions.status("dev-b", &outcome.action.id).is_none());
    assert!(actions.status("dev-a", &outcome.action.id).is_some());
    assert!(actions.status("dev-a", "ffffffffffffffffffffffffffffffff").is_none());
}

#[test]
fn rejects_when_no_host_attached_and_audits_it() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let actions = RemoteActions::new();
    let reject = actions
        .submit(&db, &device("dev-1"), &json!({ "type": "workflow.run", "id": "wf-1" }))
        .unwrap_err();
    assert_eq!(reject.status, 503);
    assert_eq!(reject.code, "action_unavailable");
    let rows = audit_rows(&db);
    assert!(rows
        .iter()
        .any(|row| row.1 == "REMOTE_ACTION_REJECTED" && row.4.as_deref() == Some("action_unavailable")));
}

#[test]
fn invalid_request_is_rejected_with_audit() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let actions = RemoteActions::new();
    actions.attach_host(Arc::new(RecordingHost::new()));
    let reject = actions
        .submit(&db, &device("dev-1"), &json!({ "type": "shell.exec", "id": "x" }))
        .unwrap_err();
    assert_eq!(reject.code, "action_not_allowed");
    let rows = audit_rows(&db);
    assert!(rows
        .iter()
        .any(|row| row.1 == "REMOTE_ACTION_REJECTED" && row.3 == "denied"));
}

#[test]
fn rate_limit_blocks_the_21st_submit_in_a_minute() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let actions = RemoteActions::new();
    actions.attach_host(Arc::new(RecordingHost::new()));
    let device = device("dev-1");
    let body = json!({ "type": "workflow.cancel", "id": "wf-1" });

    for index in 0..20 {
        let outcome = actions.submit(&db, &device, &body);
        assert!(outcome.is_ok(), "第 {} 次提交不该被限流", index + 1);
    }
    let reject = actions.submit(&db, &device, &body).unwrap_err();
    assert_eq!(reject.status, 429);
    assert_eq!(reject.code, "action_rate_limited");
    // 限流不写审计（否则日志会被刷爆）
    let rows = audit_rows(&db);
    assert!(!rows
        .iter()
        .any(|row| row.4.as_deref() == Some("action_rate_limited")));
}

#[test]
fn clipboard_text_never_reaches_audit_log() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let actions = RemoteActions::new();
    let host = Arc::new(RecordingHost::new());
    actions.attach_host(host.clone());
    let sentinel = "审计红线-正文不得出现";
    let outcome = actions
        .submit(
            &db,
            &device("dev-1"),
            &json!({ "type": "clipboard.push", "payload": { "text": sentinel } }),
        )
        .unwrap();
    wait_terminal(&actions, "dev-1", &outcome.action.id);

    // 宿主确实收到了正文
    assert_eq!(host.calls()[0].2.as_deref(), Some(sentinel));
    // 审计里一个字都不该有
    let dump = format!("{:?}", audit_rows(&db));
    assert!(!dump.contains(sentinel), "审计泄漏了剪贴板正文: {dump}");
}