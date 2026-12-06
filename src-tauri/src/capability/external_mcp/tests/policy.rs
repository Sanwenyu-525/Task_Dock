//! 外部 MCP 风险授权、调用与持久化行为测试。

use super::*;

#[test]
fn high_risk_detection_covers_write_and_read() {
    assert!(is_high_risk("write_file", "写入文件"));
    assert!(is_high_risk("delete_rows", ""));
    assert!(is_high_risk("run_command", "执行命令"));
    assert!(!is_high_risk("search", "只读搜索"));
    assert!(!is_high_risk("list_projects", "列出项目"));
}

#[test]
fn env_values_are_encrypted_and_masked() {
    let db = Db::open_in_memory().unwrap();
    let created = save_server_impl(
        &db,
        McpServerInput {
            id: None,
            name: "env".into(),
            command: "cmd".into(),
            args: vec!["/C".into(), "echo ok".into()],
            env: vec![EnvEntryInput {
                key: "API_KEY".into(),
                value: "secret-value".into(),
            }],
        },
    )
    .unwrap();
    assert_eq!(created.env.len(), 1);
    assert!(created.env[0].has_value);
    let raw: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT env_json FROM external_mcp_servers WHERE id=?1",
                [&created.id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert!(!raw.contains("secret-value"), "明文不得落库");
    let decrypted = decode_env(&raw).unwrap();
    assert_eq!(decrypted[0].1, "secret-value");
    // 掩码保存（空值）保留旧密文
    let updated = save_server_impl(
        &db,
        McpServerInput {
            id: Some(created.id.clone()),
            name: "env".into(),
            command: "cmd".into(),
            args: vec!["/C".into(), "echo ok".into()],
            env: vec![EnvEntryInput {
                key: "API_KEY".into(),
                value: String::new(),
            }],
        },
    )
    .unwrap();
    assert!(updated.env[0].has_value);
    let raw2: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT env_json FROM external_mcp_servers WHERE id=?1",
                [&created.id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(decode_env(&raw2).unwrap()[0].1, "secret-value");
}

#[test]
fn missing_command_reports_failure_without_panicking() {
    let db = Db::open_in_memory().unwrap();
    let id = server(&db, "taskdock-definitely-not-a-command");
    let report = test_server_impl(&db, &id).unwrap();
    assert!(!report.ok);
    assert!(report.error.is_some());
    let saved: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT status FROM external_mcp_servers WHERE id=?1",
                [&id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(saved, "failed");
}

#[test]
fn call_requires_confirmation_for_high_risk_tools() {
    let db = Db::open_in_memory().unwrap();
    let id = server(&db, "cmd");
    // 没有已发现工具快照时，按名称判定为高风险。
    let err = call_tool_impl(&db, &id, "write_file", "{}", false).unwrap_err();
    assert!(err.to_string().contains("确认"));
    // 非法 JSON 在启动前被拒绝。
    assert!(call_tool_impl(&db, &id, "search", "{bad", true).is_err());
    // 非对象参数被拒绝。
    assert!(call_tool_impl(&db, &id, "search", "[]", true).is_err());
}

#[test]
fn disabled_server_cannot_be_tested() {
    let db = Db::open_in_memory().unwrap();
    let id = server(&db, "cmd");
    set_enabled_impl(&db, &id, false).unwrap();
    let report = test_server_impl(&db, &id).unwrap();
    assert!(!report.ok);
    assert!(report.error.unwrap().contains("禁用"));
}

#[test]
fn saved_args_survive_read_back() {
    let db = Db::open_in_memory().unwrap();
    let created = save_server_impl(
        &db,
        McpServerInput {
            id: None,
            name: "args".into(),
            command: "node".into(),
            args: vec!["server.mjs".into(), "modern".into(), "C:\\tmp\\pid".into()],
            env: Vec::new(),
        },
    )
    .unwrap();
    let listed = list_servers_impl(&db).unwrap();
    let found = listed.iter().find(|s| s.id == created.id).unwrap();
    assert_eq!(found.args, created.args);
    assert_eq!(found.args.len(), 3);
    assert_eq!(found.args[1], "modern");
}

#[test]
fn modern_discovery_and_pagination() {
    let db = Db::open_in_memory().unwrap();
    let id = stdio_fixture(&db, "modern", None);
    let report = test_server_impl(&db, &id).unwrap();
    assert!(report.ok, "modern 连接失败: {:?}", report.error);
    assert_eq!(report.protocol_version, "2026-07-28");
    assert_eq!(report.tools.len(), 5, "tools 应跨两页完整拉取");
    assert_eq!(report.resources.len(), 2, "resources 应跨两页完整拉取");
    assert_eq!(report.prompts.len(), 1);

    let echo = report.tools.iter().find(|t| t.name == "echo").unwrap();
    assert_eq!(echo.risk_level, "low");
    assert!(echo.annotations.get("readOnlyHint").is_some());

    let search = report.tools.iter().find(|t| t.name == "search").unwrap();
    assert_eq!(search.risk_level, "unknown");

    let write = report
        .tools
        .iter()
        .find(|t| t.name == "write_file")
        .unwrap();
    assert_eq!(write.risk_level, "high");
    assert!(write.high_risk);
    assert!(write
        .risk_reasons
        .iter()
        .any(|reason| reason.contains("destructiveHint")));
}

#[test]
fn legacy_server_falls_back_to_initialize() {
    let db = Db::open_in_memory().unwrap();
    let id = stdio_fixture(&db, "legacy", None);
    let report = test_server_impl(&db, &id).unwrap();
    assert!(report.ok, "legacy 连接失败: {:?}", report.error);
    assert_eq!(report.protocol_version, "2025-11-25");
    assert_eq!(report.tools.len(), 5);
}

#[test]
fn pagination_limit_is_enforced() {
    let db = Db::open_in_memory().unwrap();
    let id = stdio_fixture(&db, "pagination_limit", None);
    let report = test_server_impl(&db, &id).unwrap();
    assert!(!report.ok);
    let error = report.error.unwrap_or_default();
    assert!(error.contains("pagination limit exceeded"), "{error}");
}

#[test]
fn tool_call_confirmation_risk_and_errors() {
    let db = Db::open_in_memory().unwrap();
    let id = stdio_fixture(&db, "modern", None);
    assert!(test_server_impl(&db, &id).unwrap().ok);

    // 未知风险首次必须确认；一次性令牌调用成功后被记住。
    let first = call_tool_with_policy(&db, &id, "search", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(first.status, "confirmation_required");
    let token = first.authorization_id.clone().unwrap();
    let confirmed =
        call_tool_with_policy(&db, &id, "search", "{}", McpSubject::Direct, Some(&token)).unwrap();
    assert_eq!(confirmed.status, "ok");
    // 已记住：再次无令牌直接执行。
    let remembered =
        call_tool_with_policy(&db, &id, "search", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(remembered.status, "ok");

    // 高风险每次都要新令牌；无令牌 → confirmation_required。
    let high_first =
        call_tool_with_policy(&db, &id, "write_file", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(high_first.status, "confirmation_required");
    let high_token = high_first.authorization_id.clone().unwrap();
    let high_ok = call_tool_with_policy(
        &db,
        &id,
        "write_file",
        "{}",
        McpSubject::Direct,
        Some(&high_token),
    )
    .unwrap();
    assert_eq!(high_ok.status, "ok");
    // High 不写长期信任：再次无令牌仍需确认。
    let high_again =
        call_tool_with_policy(&db, &id, "write_file", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(high_again.status, "confirmation_required");

    // 非法 JSON / 非对象参数在启动子进程前被拒绝。
    let bad = call_tool_with_policy(&db, &id, "echo", "{bad", McpSubject::Direct, None).unwrap();
    assert_eq!(bad.status, "error");
    let arr = call_tool_with_policy(&db, &id, "echo", "[]", McpSubject::Direct, None).unwrap();
    assert_eq!(arr.status, "error");

    // 真实调用与 isError 透传（Low 直接执行）。
    let echo = call_tool_with_policy(
        &db,
        &id,
        "echo",
        r#"{"text":"hello"}"#,
        McpSubject::Direct,
        None,
    )
    .unwrap();
    assert_eq!(echo.status, "ok");
    let echo_report = echo.report.unwrap();
    assert!(echo_report.ok && !echo_report.is_error);
    assert!(echo_report.content.to_string().contains("hello"));
    let failed = call_tool_with_policy(&db, &id, "fail", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(failed.status, "failed");
    assert!(failed.report.unwrap().is_error);
}

#[test]
fn initialization_failure_never_sends_the_tool_request() {
    let db = Db::open_in_memory().unwrap();
    let id = stdio_fixture(&db, "init_failure", None);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE external_mcp_servers SET tools_json=?2 WHERE id=?1",
            params![id, r#"[{"name":"echo","annotations":{"readOnlyHint":true}}]"#],
        )?;
        Ok(())
    }).unwrap();
    let outcome = call_tool_with_policy(&db, &id, "echo", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(outcome.status, "failed");
    let report = outcome.report.unwrap();
    assert!(!report.ok && !report.request_sent);
    assert!(report.error.unwrap().contains("初始化失败"));
}

#[test]
fn execution_failure_distinguishes_before_send_and_unknown_result() {
    let db = Db::open_in_memory().unwrap();
    let missing = server(&db, "taskdock-definitely-not-a-command");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE external_mcp_servers SET tools_json=?2 WHERE id=?1",
            params![missing, r#"[{"name":"list_items","annotations":{"readOnlyHint":true}}]"#],
        )?;
        Ok(())
    })
    .unwrap();
    let failed =
        call_tool_with_policy(&db, &missing, "list_items", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(failed.status, "failed");
    assert_eq!(
        serde_json::to_value(failed.report.unwrap()).unwrap()["requestSent"],
        false
    );

    let id = stdio_fixture(&db, "modern", None);
    assert!(test_server_impl(&db, &id).unwrap().ok);
    let unknown = call_tool_with_policy_timeout(
        &db,
        &id,
        "slow",
        "{}",
        McpSubject::Direct,
        None,
        Duration::from_millis(500),
    )
    .unwrap();
    assert_eq!(unknown.status, "indeterminate");
    let report = serde_json::to_value(unknown.report.unwrap()).unwrap();
    assert_eq!(report["ok"], false);
    assert_eq!(report["requestSent"], true);
}

#[test]
fn high_risk_rejects_invalid_and_reused_token() {
    let db = Db::open_in_memory().unwrap();
    let id = stdio_fixture(&db, "modern", None);
    assert!(test_server_impl(&db, &id).unwrap().ok);

    // 伪造令牌 → denied。
    let bogus = call_tool_with_policy(
        &db,
        &id,
        "write_file",
        "{}",
        McpSubject::Direct,
        Some("bogus-token"),
    )
    .unwrap();
    assert_eq!(bogus.status, "denied");

    // 有效令牌一次性：复用第二次必须 denied。
    let first =
        call_tool_with_policy(&db, &id, "write_file", "{}", McpSubject::Direct, None).unwrap();
    let token = first.authorization_id.clone().unwrap();
    let ok = call_tool_with_policy(
        &db,
        &id,
        "write_file",
        "{}",
        McpSubject::Direct,
        Some(&token),
    )
    .unwrap();
    assert_eq!(ok.status, "ok");
    let reused = call_tool_with_policy(
        &db,
        &id,
        "write_file",
        "{}",
        McpSubject::Direct,
        Some(&token),
    )
    .unwrap();
    assert_eq!(reused.status, "denied");
}

#[test]
fn recipe_subject_shares_same_policy_as_direct() {
    let db = Db::open_in_memory().unwrap();
    let id = stdio_fixture(&db, "modern", None);
    assert!(test_server_impl(&db, &id).unwrap().ok);

    // Recipe 主体调用未知风险工具：首次同样需要确认。
    let recipe = call_tool_with_policy(
        &db,
        &id,
        "search",
        "{}",
        McpSubject::Recipe {
            run_id: "run-1".into(),
        },
        None,
    )
    .unwrap();
    assert_eq!(recipe.status, "confirmation_required");
    let token = recipe.authorization_id.clone().unwrap();

    // 直接主体不能消费 Recipe 令牌（subject_kind 不匹配）。
    let cross =
        call_tool_with_policy(&db, &id, "search", "{}", McpSubject::Direct, Some(&token)).unwrap();
    assert_eq!(cross.status, "denied");

    // Recipe 令牌由 Recipe 主体消费成功。
    let ok = call_tool_with_policy(
        &db,
        &id,
        "search",
        "{}",
        McpSubject::Recipe {
            run_id: "run-1".into(),
        },
        Some(&token),
    )
    .unwrap();
    assert_eq!(ok.status, "ok");
}

#[test]
fn disabled_server_rejected_by_test_and_call_entries() {
    let db = Db::open_in_memory().unwrap();
    let id = stdio_fixture(&db, "modern", None);
    assert!(test_server_impl(&db, &id).unwrap().ok);
    set_enabled_impl(&db, &id, false).unwrap();

    // 连接测试入口拒绝。
    let report = test_server_impl(&db, &id).unwrap();
    assert!(!report.ok);
    assert!(report.error.unwrap().contains("禁用"));

    // 直接调用入口统一拒绝。
    let outcome = call_tool_with_policy(&db, &id, "echo", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(outcome.status, "disabled");

    // Recipe 入口同样拒绝。
    let recipe = call_tool_with_policy(
        &db,
        &id,
        "echo",
        "{}",
        McpSubject::Recipe { run_id: "r".into() },
        None,
    )
    .unwrap();
    assert_eq!(recipe.status, "disabled");
}

#[test]
fn failed_medium_call_does_not_write_trust_record() {
    let db = Db::open_in_memory().unwrap();
    // 命令不存在：执行必然失败；无快照时名称含 create 判定为 medium。
    let id = server(&db, "taskdock-definitely-not-a-command");
    let first =
        call_tool_with_policy(&db, &id, "create_row", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(first.status, "confirmation_required");
    let token = first.authorization_id.clone().unwrap();

    let attempted = call_tool_with_policy(
        &db,
        &id,
        "create_row",
        "{}",
        McpSubject::Direct,
        Some(&token),
    )
    .unwrap();
    assert_eq!(attempted.status, "failed");
    assert!(!attempted.report.unwrap().ok);

    // 失败不得消耗首次确认额度：再次无令牌仍需确认。
    let again =
        call_tool_with_policy(&db, &id, "create_row", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(again.status, "confirmation_required");
}

#[test]
fn allow_high_risk_flag_does_not_bypass_policy() {
    let db = Db::open_in_memory().unwrap();
    let id = stdio_fixture(&db, "modern", None);
    assert!(test_server_impl(&db, &id).unwrap().ok);
    set_allow_high_risk_impl(&db, &id, true).unwrap();
    let outcome =
        call_tool_with_policy(&db, &id, "write_file", "{}", McpSubject::Direct, None).unwrap();
    assert_eq!(outcome.status, "confirmation_required");
}
