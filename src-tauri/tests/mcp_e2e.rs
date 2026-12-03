//! MCP 端到端测试：spawn 同二进制 `task-dock --mcp-server` 子进程，
//! stdin/stdout 驱动 initialize → tools/list → 读 → 授权写 → 幂等 → 冲突 →
//! 审计校验 → 重连。bridge（主进程角色）在测试进程内启动，stdio 子进程与
//! 真实客户端一样只经 loopback HTTP + agent token 访问。
//!
//! 隔离：TASK_DOCK_DATA_DIR 指向临时目录，绝不触碰真实用户数据。

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{json, Value};

struct StdioSession {
    child: Child,
    rx: mpsc::Receiver<String>,
    stdin: std::process::ChildStdin,
    next_id: i64,
}

impl StdioSession {
    /// 关闭 stdin 并等待子进程退出。
    fn close_and_wait(mut self) -> std::process::ExitStatus {
        drop(self.stdin);
        self.child.wait().expect("等待子进程退出")
    }

    fn spawn(data_dir: &std::path::Path, agent_token: Option<&str>) -> StdioSession {
        let exe = env!("CARGO_BIN_EXE_task-dock");
        let mut cmd = Command::new(exe);
        cmd.arg("--mcp-server")
            .env("TASK_DOCK_DATA_DIR", data_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(token) = agent_token {
            cmd.env("TASKDOCK_MCP_TOKEN", token);
        } else {
            cmd.env_remove("TASKDOCK_MCP_TOKEN");
        }
        let mut child = cmd.spawn().expect("spawn --mcp-server 子进程");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel::<String>();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(l) => {
                        if tx.send(l).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });
        StdioSession {
            child,
            rx,
            stdin,
            next_id: 1,
        }
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let raw = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        self.send_expect(&raw.to_string(), id)
    }

    fn notify(&mut self, method: &str) {
        let raw = json!({"jsonrpc":"2.0","method":method});
        self.stdin
            .write_all(raw.to_string().as_bytes())
            .and_then(|_| self.stdin.write_all(b"\n"))
            .and_then(|_| self.stdin.flush())
            .expect("写通知");
    }

    fn raw(&mut self, line: &str) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        self.send_expect(line, id)
    }

    fn send_expect(&mut self, line: &str, id: i64) -> Value {
        self.stdin
            .write_all(line.as_bytes())
            .and_then(|_| self.stdin.write_all(b"\n"))
            .and_then(|_| self.stdin.flush())
            .expect("写请求");
        let deadline = Duration::from_secs(20);
        let start = std::time::Instant::now();
        loop {
            let line = self
                .rx
                .recv_timeout(deadline.saturating_sub(start.elapsed()))
                .expect("等待响应超时");
            let v: Value = serde_json::from_str(&line).expect("响应应为 JSON");
            if v.get("id").and_then(|x| x.as_i64()) == Some(id) {
                return v;
            }
            // 忽略其它 id 的响应（不应发生，防御性跳过）
        }
    }
}

/// 测试内表示「用户已创建、未经 Agent 授权」的项目夹具。
///
/// `revision` 是**项目根** revision（双聚合契约：taskdock_update_project 的并发令牌
/// 是 workspace_projects.revision，不再使用计划 revision）。
struct ExistingProject {
    id: String,
    revision: i64,
}

fn tool_result_value(resp: &Value) -> Value {
    assert!(resp.get("error").is_none(), "不应为协议错误: {resp}");
    let result = &resp["result"];
    assert_eq!(result["isError"], false, "工具业务失败: {result}");
    let text = result["content"][0]["text"].as_str().expect("content text");
    serde_json::from_str(text).expect("工具结果应为 JSON")
}

fn tool_error_message(resp: &Value) -> String {
    let result = &resp["result"];
    assert_eq!(result["isError"], true, "应为 isError result: {resp}");
    let text = result["content"][0]["text"].as_str().unwrap();
    let payload: Value = serde_json::from_str(text).unwrap();
    payload["message"].as_str().unwrap().to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stdio_end_to_end_handshake_read_write_conflict_audit_reconnect() {
    let dir = std::env::temp_dir().join(format!("td-mcp-e2e-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();

    // 主进程角色：打开隔离库、启动 bridge、写传输文件、准备 Agent 与数据
    let db = std::sync::Arc::new(task_dock_lib::db::Db::open(&dir.join("task-dock.db")).unwrap());
    let (emit, _events) = {
        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = log.clone();
        let cb: task_dock_lib::mcp::ChangeEmitter = std::sync::Arc::new(move |c| {
            sink.lock().unwrap().push(c);
        });
        (cb, log)
    };
    let bridge = task_dock_lib::mcp::bridge::start(db.clone(), emit.clone())
        .await
        .unwrap();
    task_dock_lib::mcp::write_transport_config(&dir, bridge.port, &bridge.token, true).unwrap();

    // 用户侧准备：project_rw Agent + 一个已有项目（用户创建，未授权给 Agent）
    let created = task_dock_lib::mcp::auth::create_agent(&db, "e2e-agent", "端到端").unwrap();
    let token = created.token;
    task_dock_lib::mcp::auth::set_agent_scope(&db, &created.info.id, "project_rw").unwrap();
    // v92 统一授权：project_rw 只是 scope，项目根元数据写还需要显式 projects.write 能力；
    // 项目级 grant 在「用户授权该项目」步骤中授予（先拒绝、后放行的断言依赖这个顺序）。
    task_dock_lib::mcp::permissions::grant(&db, &created.info.id, "projects.write", "").unwrap();
    // 项目清单是资源发现入口：只认 projects.read；项目 Grant 仍决定可见集合。
    task_dock_lib::mcp::permissions::grant(&db, &created.info.id, "projects.read", "").unwrap();
    // 测试夹具：模拟「用户自己建的项目」（命令层路径已由单测覆盖）。
    // v91 起 grant/授权锚定项目根：必须先建 workspace_projects 根，再建同 ID 计划，
    // 否则 grant_project 会因「项目不存在」失败。
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO workspace_projects
               (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
             VALUES ('proj-user', '既有项目', 'general', 'active', '', NULL, '',
                     '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .map_err(task_dock_lib::error::AppError::from)?;
        c.execute(
            "INSERT INTO planning_projects
               (id, name, workspace_project_id, revision, created_at, updated_at)
             VALUES ('proj-user', '既有项目', 'proj-user', 3,
                     '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .map_err(task_dock_lib::error::AppError::from)
    })
    .unwrap();
    let existing = ExistingProject {
        id: "proj-user".into(),
        // 项目根 revision（v93 DEFAULT 1）。计划行 revision=3 有意与根不同，
        // 证明 update_project 用的是根聚合令牌而不是计划 revision。
        revision: 1,
    };

    // ── 会话 1：握手 → 工具发现 → 读 → 未授权写 → 授权后写 → 幂等 → 冲突 ──
    let mut s1 = StdioSession::spawn(&dir, Some(&token));
    let init = s1.request(
        "initialize",
        json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"e2e","version":"0"}}),
    );
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(init["result"]["serverInfo"]["name"], "task-dock");
    s1.notify("notifications/initialized");

    let tools = s1.request("tools/list", json!({}));
    let names: Vec<&str> = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    // collab 工具加入后工具数持续增长：按注册表动态断言，避免每次加工具都改测试。
    let registered = task_dock_lib::mcp::tools::tool_defs().len();
    assert_eq!(
        names.len(),
        registered,
        "tools/list 应与注册表一致（{registered} 个）: {names:?}"
    );

    // project_rw 只读取已授权项目，初始列表不泄漏用户项目名称。
    let listed = tool_result_value(&s1.request(
        "tools/call",
        json!({"name":"taskdock_list_projects","arguments":{}}),
    ));
    assert_eq!(listed.as_array().unwrap().len(), 0);

    // 写未授权项目 → JSON-RPC -32002
    let denied = s1.request(
        "tools/call",
        json!({"name":"taskdock_update_project","arguments":{
            "project_id": existing.id, "expected_revision": existing.revision, "name":"越权"}}),
    );
    assert_eq!(
        denied["error"]["code"], -32002,
        "未授权应为 RPC 错误: {denied}"
    );

    // 用户授权该项目
    task_dock_lib::mcp::auth::grant_project(&db, &created.info.id, &existing.id).unwrap();
    let listed = tool_result_value(&s1.request(
        "tools/call",
        json!({"name":"taskdock_list_projects","arguments":{}}),
    ));
    assert_eq!(listed.as_array().unwrap().len(), 1);

    // 授权后写成功，revision +1
    let updated = tool_result_value(&s1.request(
        "tools/call",
        json!({"name":"taskdock_update_project","arguments":{
            "project_id": existing.id, "expected_revision": existing.revision, "name":"端到端改名",
            "requestId":"e2e-req-1"}}),
    ));
    assert_eq!(updated["revision"], existing.revision + 1);

    // 同 requestId 重放 → 原结果，不再消耗 revision
    let replayed = tool_result_value(&s1.request(
        "tools/call",
        json!({"name":"taskdock_update_project","arguments":{
            "project_id": existing.id, "expected_revision": existing.revision, "name":"端到端改名",
            "requestId":"e2e-req-1"}}),
    ));
    assert_eq!(
        replayed["revision"],
        existing.revision + 1,
        "重放返回原结果"
    );
    assert_eq!(replayed["name"], "端到端改名");

    let changed_parameters = s1.request(
        "tools/call",
        json!({"name":"taskdock_update_project","arguments":{
            "project_id": existing.id, "expected_revision": existing.revision, "name":"不同参数",
            "requestId":"e2e-req-1"}}),
    );
    assert!(
        tool_error_message(&changed_parameters).contains("不同参数"),
        "同一 requestId 不得复用到不同参数: {changed_parameters}"
    );

    // 过期 revision → 明确冲突
    let conflict = s1.request(
        "tools/call",
        json!({"name":"taskdock_update_project","arguments":{
            "project_id": existing.id, "expected_revision": existing.revision, "name":"迟到"}}),
    );
    assert!(
        tool_error_message(&conflict).contains("版本冲突"),
        "{conflict}"
    );

    // 通知不回包：发送后立即发 ping，验证只有 ping 的响应
    s1.notify("notifications/initialized");
    let ping = s1.request("ping", json!({}));
    assert!(ping.get("result").is_some());

    // 审计校验：写成功 + 拒绝都在 mcp_audit_log
    let audit_count: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM mcp_audit_log WHERE action='taskdock_update_project'",
                [],
                |r| r.get(0),
            )
            .map_err(task_dock_lib::error::AppError::from)
        })
        .unwrap();
    assert!(
        audit_count >= 3,
        "应记录成功/重放前的拒绝等审计: {audit_count}"
    );
    let denied_authz: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM mcp_audit_log WHERE authz=0 AND agent_id='e2e-agent'",
                [],
                |r| r.get(0),
            )
            .map_err(task_dock_lib::error::AppError::from)
        })
        .unwrap();
    assert!(denied_authz >= 1, "授权拒绝应留审计");

    // 关闭 stdin → 子进程应干净退出 0
    let status = s1.close_and_wait();
    assert!(
        status.success() || status.code() == Some(0),
        "stdio 子进程应正常退出: {status:?}"
    );
    let _ = bridge.stop().await;

    // ── 会话 2（重连/Task Dock 重启模拟）：新 bridge + 新传输文件，重新握手 ──
    let bridge2 = task_dock_lib::mcp::bridge::start(db.clone(), emit.clone())
        .await
        .unwrap();
    task_dock_lib::mcp::write_transport_config(&dir, bridge2.port, &bridge2.token, true).unwrap();
    let mut s2 = StdioSession::spawn(&dir, Some(&token));
    let init2 = s2.request("initialize", json!({"protocolVersion":"2024-11-05"}));
    assert_eq!(init2["result"]["protocolVersion"], "2024-11-05");
    let again = tool_result_value(&s2.request(
        "tools/call",
        json!({"name":"taskdock_get_project","arguments":{"project_id": existing.id}}),
    ));
    assert_eq!(again["name"], "端到端改名", "重连后数据一致");
    drop(bridge2.stop());

    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stdio_returns_unavailable_when_task_dock_not_running() {
    let dir = std::env::temp_dir().join(format!("td-mcp-e2e-off-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    // 不写传输文件（Task Dock 未运行 / 未启用 MCP）
    let mut s = StdioSession::spawn(&dir, Some("tdm_anything"));
    let resp =
        s.raw(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}).to_string());
    assert_eq!(
        resp["error"]["code"], -32000,
        "应返回明确不可用错误: {resp}"
    );
    assert!(resp["error"]["message"]
        .as_str()
        .unwrap()
        .contains("不可用"));

    // 传输文件存在但 enabled=false → 同样明确错误
    task_dock_lib::mcp::write_transport_config(&dir, 1, "t", false).unwrap();
    let resp2 =
        s.raw(&json!({"jsonrpc":"2.0","id":2,"method":"initialize","params":{}}).to_string());
    assert_eq!(
        resp2["error"]["code"], -32000,
        "未启用也应明确报错: {resp2}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resources_prompts_errors_are_uniform_and_revoked_token_is_rejected() {
    let dir = std::env::temp_dir().join(format!("td-mcp-e2e-res-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = std::sync::Arc::new(task_dock_lib::db::Db::open(&dir.join("task-dock.db")).unwrap());
    let bridge = task_dock_lib::mcp::bridge::start(db.clone(), std::sync::Arc::new(|_| {}))
        .await
        .unwrap();
    task_dock_lib::mcp::write_transport_config(&dir, bridge.port, &bridge.token, true).unwrap();

    let created = task_dock_lib::mcp::auth::create_agent(&db, "res-agent", "资源契约").unwrap();
    let token = created.token.clone();
    task_dock_lib::mcp::auth::set_agent_scope(&db, &created.info.id, "project_rw").unwrap();
    task_dock_lib::mcp::permissions::grant(&db, &created.info.id, "projects.read", "").unwrap();
    task_dock_lib::mcp::permissions::grant(&db, &created.info.id, "context.read", "").unwrap();

    let secret_root = "C:\\secret\\taskdock-project";
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO workspace_projects
               (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at,
                active_plan_id)
             VALUES ('proj-secret', '秘密项目', 'general', 'active', ?1, NULL, '',
                     '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'proj-secret')",
            rusqlite::params![secret_root],
        )
        .map_err(task_dock_lib::error::AppError::from)?;
        c.execute(
            "INSERT INTO planning_projects
               (id, name, workspace_project_id, revision, created_at, updated_at)
             VALUES ('proj-secret', '秘密项目', 'proj-secret', 1,
                     '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .map_err(task_dock_lib::error::AppError::from)
    })
    .unwrap();

    let mut s = StdioSession::spawn(&dir, Some(&token));
    let init = s.request(
        "initialize",
        json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"e2e-res","version":"0"}}),
    );
    assert!(init.get("result").is_some(), "{init}");
    s.notify("notifications/initialized");

    // 存在但未授权、完全不存在：Resources 与 Prompts 都必须返回同一外部错误。
    let unauthorized = s.request(
        "resources/read",
        json!({"uri":"taskdock://projects/proj-secret"}),
    );
    let missing = s.request(
        "resources/read",
        json!({"uri":"taskdock://projects/proj-not-exist"}),
    );
    assert_eq!(unauthorized["error"]["code"], -32002, "{unauthorized}");
    assert_eq!(missing["error"]["code"], -32002, "{missing}");
    assert_eq!(
        unauthorized["error"]["message"], missing["error"]["message"],
        "存在性不得形成侧信道: {unauthorized} / {missing}"
    );
    assert_eq!(unauthorized["error"]["message"], "资源不存在或不可访问");

    let prompt_unauthorized = s.request(
        "prompts/get",
        json!({"name":"understand_project","arguments":{"project_id":"proj-secret"}}),
    );
    let prompt_missing = s.request(
        "prompts/get",
        json!({"name":"understand_project","arguments":{"project_id":"proj-not-exist"}}),
    );
    assert_eq!(
        prompt_unauthorized["error"]["code"], -32002,
        "{prompt_unauthorized}"
    );
    assert_eq!(prompt_missing["error"]["code"], -32002, "{prompt_missing}");
    assert_eq!(
        prompt_unauthorized["error"]["message"], prompt_missing["error"]["message"],
        "Prompt 存在性不得形成侧信道: {prompt_unauthorized} / {prompt_missing}"
    );

    let bad_params = s.request(
        "prompts/get",
        json!({"name":"understand_project","arguments":{}}),
    );
    assert_eq!(bad_params["error"]["code"], -32602, "{bad_params}");
    assert_eq!(bad_params["error"]["message"], "请求参数无效");

    // 授权后资源可读，但本机根目录不得进入 MCP 响应。
    task_dock_lib::mcp::auth::grant_project(&db, &created.info.id, "proj-secret").unwrap();
    let detail = s.request(
        "resources/read",
        json!({"uri":"taskdock://projects/proj-secret"}),
    );
    let body = detail["result"]["contents"][0]["text"]
        .as_str()
        .unwrap_or_else(|| panic!("项目详情应为 JSON 文本: {detail}"));
    assert!(!body.contains(secret_root), "项目详情泄露根路径: {body}");
    let detail_value: Value = serde_json::from_str(body).unwrap();
    assert!(detail_value.get("rootPath").is_none(), "{detail_value}");
    assert!(
        detail_value
            .get("summary")
            .and_then(|summary| summary.get("rootPath"))
            .is_none(),
        "{detail_value}"
    );
    assert!(
        detail_value
            .get("project")
            .and_then(|project| project.get("rootPath"))
            .is_none(),
        "{detail_value}"
    );

    let list = s.request("resources/read", json!({"uri":"taskdock://projects"}));
    let list_body = list["result"]["contents"][0]["text"]
        .as_str()
        .expect("项目列表应为 JSON 文本");
    assert!(
        !list_body.contains(secret_root),
        "项目列表泄露根路径: {list_body}"
    );
    let list_value: Value = serde_json::from_str(list_body).unwrap();
    assert!(
        list_value
            .as_array()
            .unwrap()
            .iter()
            .all(|project| project.get("rootPath").is_none()),
        "{list_value}"
    );

    let prompt = s.request(
        "prompts/get",
        json!({"name":"understand_project","arguments":{"project_id":"proj-secret"}}),
    );
    assert!(
        prompt.get("result").is_some(),
        "授权后 Prompt 应可读: {prompt}"
    );
    assert!(
        !prompt.to_string().contains(secret_root),
        "Prompt 不得泄露项目根路径: {prompt}"
    );

    // 撤销 Token：既有会话的后续请求必须认证阶段失效（-32001），
    // 且 revoked 不得再进入正常 MCP 会话；新子进程重连同样 -32001。
    task_dock_lib::mcp::auth::revoke_agent(&db, &created.info.id).unwrap();
    let after_revoke = s.request(
        "tools/call",
        json!({"name":"taskdock_list_projects","arguments":{}}),
    );
    assert_eq!(after_revoke["error"]["code"], -32001, "{after_revoke}");
    let mut reconnected = StdioSession::spawn(&dir, Some(&token));
    let reconnected_init = reconnected.request(
        "initialize",
        json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"e2e-revoked","version":"0"}}),
    );
    assert_eq!(
        reconnected_init["error"]["code"], -32001,
        "revoked Token 不得重新进入 MCP 会话: {reconnected_init}"
    );
    let _ = reconnected.close_and_wait();

    let status = s.close_and_wait();
    assert!(status.success() || status.code() == Some(0), "{status:?}");
    let _ = bridge.stop().await;
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabled_agent_sees_empty_discovery_and_is_denied() {
    let dir = std::env::temp_dir().join(format!("td-mcp-e2e-disabled-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = std::sync::Arc::new(task_dock_lib::db::Db::open(&dir.join("task-dock.db")).unwrap());
    let bridge = task_dock_lib::mcp::bridge::start(db.clone(), std::sync::Arc::new(|_| {}))
        .await
        .unwrap();
    task_dock_lib::mcp::write_transport_config(&dir, bridge.port, &bridge.token, true).unwrap();

    let created = task_dock_lib::mcp::auth::create_agent(&db, "disabled-agent", "已禁用").unwrap();
    task_dock_lib::mcp::auth::set_agent_scope(&db, &created.info.id, "disabled").unwrap();

    let mut s = StdioSession::spawn(&dir, Some(&created.token));
    let init = s.request(
        "initialize",
        json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"e2e","version":"0"}}),
    );
    assert!(
        init.get("result").is_some(),
        "initialize 不应被 scope 阻断: {init}"
    );
    s.notify("notifications/initialized");

    let tools = s.request("tools/list", json!({}));
    assert_eq!(
        tools["result"]["tools"].as_array().unwrap().len(),
        0,
        "disabled 不得暴露工具目录: {tools}"
    );
    let resources = s.request("resources/list", json!({}));
    assert_eq!(
        resources["result"]["resources"].as_array().unwrap().len(),
        0,
        "disabled 不得暴露资源目录: {resources}"
    );
    let prompts = s.request("prompts/list", json!({}));
    assert_eq!(
        prompts["result"]["prompts"].as_array().unwrap().len(),
        0,
        "disabled 不得暴露提示词目录: {prompts}"
    );

    let resource = s.request("resources/read", json!({"uri":"taskdock://manifest"}));
    assert_eq!(
        resource["error"]["code"], -32002,
        "disabled 读取资源必须拒绝: {resource}"
    );
    let denied = s.request(
        "tools/call",
        json!({"name":"taskdock_list_projects","arguments":{}}),
    );
    assert_eq!(
        denied["error"]["code"], -32002,
        "disabled 不得执行业务工具: {denied}"
    );

    let _ = bridge.stop().await;
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stdio_without_agent_token_reports_authorization_error() {
    let dir = std::env::temp_dir().join(format!("td-mcp-e2e-notok-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = std::sync::Arc::new(task_dock_lib::db::Db::open(&dir.join("task-dock.db")).unwrap());
    let bridge = task_dock_lib::mcp::bridge::start(db, std::sync::Arc::new(|_| {}))
        .await
        .unwrap();
    task_dock_lib::mcp::write_transport_config(&dir, bridge.port, &bridge.token, true).unwrap();

    // 未配置 TASKDOCK_MCP_TOKEN → 明确报未授权（-32001，配置问题不可重试），不挂死。
    // v94 更正：旧断言写 -32000「不可用」，与 bridge.rs「缺失凭据 → 401 → unauthorized」
    // 的实现及 protocol.rs 注释意图（配置问题不可重试）不符，属过期断言（HEAD 上即失败）。
    let mut s = StdioSession::spawn(&dir, None);
    let resp =
        s.raw(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}).to_string());
    assert_eq!(
        resp["error"]["code"], -32001,
        "缺少 agent token 应明确报未授权: {resp}"
    );
    assert!(
        resp["error"]["message"]
            .as_str()
            .unwrap()
            .contains("未配置 agent token"),
        "错误文案应指明缺失项: {resp}"
    );
    assert_eq!(
        resp["error"]["data"]["retryable"], false,
        "凭据缺失是配置问题，重试不会自愈"
    );
    let _ = bridge.stop().await;
    std::fs::remove_dir_all(&dir).ok();
}
