//! 远程动作只读目录（`GET /v1/catalog`）的接口测试：鉴权、开关、字段白名单。

use super::*;

fn insert_workflow(db: &Arc<Db>, id: &str, name: &str, enabled: bool, sort_order: i64) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workflows (id, name, description, enabled, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, '2026-12-19T00:00:00Z', '2026-12-19T00:00:00Z')",
            rusqlite::params![id, name, format!("{name} 的描述"), enabled as i64, sort_order],
        )?;
        conn.execute(
            "INSERT INTO workflow_steps (id, workflow_id, step_type, params, display_order, enabled, on_error, created_at, updated_at)
             VALUES (?1, ?2, 'open_url', ?3, 0, 1, 'stop', '2026-12-19T00:00:00Z', '2026-12-19T00:00:00Z')",
            rusqlite::params![
                format!("step-{id}"),
                id,
                r#"{"url":"https://secret.invalid/workflow-step-token"}"#
            ],
        )?;
        Ok(())
    })
    .unwrap();
}

fn insert_scenario(db: &Arc<Db>, id: &str, name: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO scenarios (id, name, icon, apps_json, urls_json, folders_json, created_at, updated_at)
             VALUES (?1, ?2, 'scene-icon', ?3, ?4, ?5, '2026-12-19T00:00:00Z', '2026-12-19T00:00:00Z')",
            rusqlite::params![
                id,
                name,
                r#"[{"exePath":"C:\\Secret\\app.exe"}]"#,
                r#"["https://secret.invalid/scenario-url"]"#,
                r#"["C:\\Secret\\folder"]"#
            ],
        )?;
        Ok(())
    })
    .unwrap();
}

#[tokio::test]
async fn catalog_requires_token_and_only_exposes_display_fields() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-catalog", &token);

    // 未携带令牌：401，不泄露目录是否存在。
    let (status, resp) = tls_request(port, "GET", "/v1/catalog", None, None).await;
    assert_eq!(status, 401, "{resp}");

    insert_workflow(&db, "wf-second", "第二个工作流", true, 2);
    insert_workflow(&db, "wf-first", "停用的工作流", false, 1);
    insert_scenario(&db, "sc-1", "写代码");

    let (status, resp) = tls_request(port, "GET", "/v1/catalog", Some(&token), None).await;
    assert_eq!(status, 200, "{resp}");
    // 路径、网址、步骤参数都属于桌面本机配置，绝不能出现在目录响应里。
    for sentinel in [
        "secret.invalid",
        "workflow-step-token",
        "Secret",
        "exePath",
        "exe_path",
    ] {
        assert!(!resp.contains(sentinel), "目录泄露了 {sentinel}: {resp}");
    }

    let value: Value = serde_json::from_str(&resp).unwrap();
    let workflows = value["workflows"].as_array().expect("应返回 workflows 数组");
    assert_eq!(workflows.len(), 2);
    // 顺序沿用桌面 list_workflows（sort_order 升序）。
    assert_eq!(workflows[0]["id"], "wf-first");
    assert_eq!(workflows[1]["id"], "wf-second");

    let mut workflow_keys: Vec<&str> = workflows[1]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    workflow_keys.sort_unstable();
    assert_eq!(
        workflow_keys,
        vec!["description", "enabled", "id", "name", "step_count"]
    );
    assert_eq!(workflows[0]["enabled"], false, "停用状态要如实下发，供手机端禁用按钮");
    assert_eq!(workflows[1]["enabled"], true);
    assert_eq!(workflows[1]["step_count"], 1);
    assert_eq!(workflows[1]["name"], "第二个工作流");
    assert_eq!(workflows[1]["description"], "第二个工作流 的描述");

    let scenarios = value["scenarios"].as_array().expect("应返回 scenarios 数组");
    assert_eq!(scenarios.len(), 1);
    let mut scenario_keys: Vec<&str> = scenarios[0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    scenario_keys.sort_unstable();
    assert_eq!(
        scenario_keys,
        vec!["app_count", "folder_count", "icon", "id", "name", "url_count"]
    );
    assert_eq!(scenarios[0]["id"], "sc-1");
    assert_eq!(scenarios[0]["name"], "写代码");
    assert_eq!(scenarios[0]["app_count"], 1);
    assert_eq!(scenarios[0]["url_count"], 1);
    assert_eq!(scenarios[0]["folder_count"], 1);
}

#[tokio::test]
async fn catalog_returns_empty_lists_on_fresh_database() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    let port = spawn_server(&db, &state).await;
    let token = device_token_fixture();
    insert_device(&db, "device-catalog-empty", &token);

    let (status, resp) = tls_request(port, "GET", "/v1/catalog", Some(&token), None).await;
    assert_eq!(status, 200, "{resp}");
    let value: Value = serde_json::from_str(&resp).unwrap();
    assert_eq!(value["workflows"].as_array().map(Vec::len), Some(0));
    assert_eq!(value["scenarios"].as_array().map(Vec::len), Some(0));
}

#[tokio::test]
async fn catalog_fails_closed_when_mobile_sync_is_disabled() {
    let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
    let state = test_state();
    // 不能用 `spawn_server`：`serve` 的配置巡检每 2 秒看一次开关，发现关闭会
    // 主动断开监听并中止在途连接；而路由层的 503 是纵深防御（防止巡检窗口内
    // 或监听尚未收拢时放行），这里只起 accept + handle_conn，不跑配置巡检。
    let listener = bind(0).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let ctx = Arc::new(ServerCtx {
        db: db.clone(),
        state: state.clone(),
        request_sem: Arc::new(Semaphore::new(MAX_INFLIGHT)),
        change_notifier: crate::mobile_sync::change_notifier::ChangeNotifier::start(db.path()),
        notification_slots: Default::default(),
        tls: shared_tls(),
        trace_sessions: Arc::new(Mutex::new(HashMap::new())),
        cast: state.cast_state(),
        control: state.control_state(),
        actions: state.remote_actions_state(),
    });
    tokio::spawn(async move {
        while let Ok((stream, peer)) = listener.accept().await {
            let ctx = ctx.clone();
            tokio::spawn(async move { handle_conn(stream, peer, ctx).await });
        }
    });
    let token = device_token_fixture();
    insert_device(&db, "device-catalog-disabled", &token);
    db.set_setting("mobile_sync_enabled", serde_json::json!(false))
        .unwrap();

    let (status, resp) = tls_request(port, "GET", "/v1/catalog", Some(&token), None).await;
    assert_eq!(status, 503, "{resp}");
    assert!(resp.contains("mobile_sync_disabled"), "{resp}");
}