//! 真实 stdio 子进程和 loopback HTTP 的知识正文传输边界。

use serde_json::{json, Value};
use std::io::Read;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;

struct StdioSession {
    child: Child,
    stdin: std::process::ChildStdin,
    responses: mpsc::Receiver<String>,
    next_id: i64,
}

impl StdioSession {
    fn spawn(data_dir: &std::path::Path, token: Option<&str>) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_task-dock"));
        command
            .arg("--mcp-server")
            .env("TASK_DOCK_DATA_DIR", data_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(token) = token {
            command.env("TASKDOCK_MCP_TOKEN", token);
        } else {
            command.env_remove("TASKDOCK_MCP_TOKEN");
        }
        let mut child = command.spawn().unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (sender, responses) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                match line {
                    Ok(line) => {
                        if sender.send(line).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            child,
            stdin,
            responses,
            next_id: 1,
        }
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        self.raw(
            &json!({"jsonrpc":"2.0", "id":self.next_id, "method":method,"params":params})
                .to_string(),
        )
    }

    fn raw(&mut self, raw: &str) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        self.stdin.write_all(raw.as_bytes()).unwrap();
        self.stdin.write_all(b"\n").unwrap();
        self.stdin.flush().unwrap();
        let response = self
            .responses
            .recv_timeout(Duration::from_secs(20))
            .expect("等待 stdio 响应超时");
        let response: Value = serde_json::from_str(&response).unwrap();
        assert_eq!(response["id"], id);
        response
    }

    fn close_and_wait(mut self) -> std::process::ExitStatus {
        drop(self.stdin);
        self.child.wait().unwrap()
    }
}

fn tool_result_value(response: &Value) -> Value {
    assert!(response.get("error").is_none(), "不能是协议错误");
    assert_eq!(response["result"]["isError"], false, "工具应成功");
    serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
}

fn tool_error_message(response: &Value) -> String {
    assert_eq!(response["result"]["isError"], true, "应抵达业务验证");
    let payload: Value =
        serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    payload["message"].as_str().unwrap().to_string()
}

struct Fixture {
    dir: std::path::PathBuf,
    db: Arc<task_dock_lib::db::Db>,
    bridge: task_dock_lib::mcp::bridge::RunningBridge,
    agent_id: String,
    token: String,
}

impl Fixture {
    async fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("td-mcp-knowledge-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Arc::new(task_dock_lib::db::Db::open(&dir.join("task-dock.db")).unwrap());
        let bridge = task_dock_lib::mcp::bridge::start(db.clone(), Arc::new(|_| {}))
            .await
            .unwrap();
        task_dock_lib::mcp::write_transport_config(&dir, bridge.port, &bridge.token, true).unwrap();
        let agent =
            task_dock_lib::mcp::auth::create_agent(&db, "knowledge-transport", "知识传输测试")
                .unwrap();
        task_dock_lib::mcp::auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
        for capability in ["knowledge.read", "knowledge.write"] {
            task_dock_lib::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
        }
        Self {
            dir,
            db,
            bridge,
            agent_id: agent.info.id,
            token: agent.token,
        }
    }

    fn stored(&self, id: &str) -> (String, i64) {
        self.db
            .with_read(|conn| {
                let content = conn.query_row(
                    "SELECT content FROM knowledge_documents WHERE id=?1",
                    [id],
                    |row| row.get(0),
                )?;
                let (revision, _, _) =
                    task_dock_lib::agent_access::store::read_revision(conn, "knowledge", id)?;
                Ok((content, revision))
            })
            .unwrap()
    }

    async fn close(self) {
        self.bridge.stop().await;
        drop(self.db);
        std::fs::remove_dir_all(&self.dir).ok();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stdio_knowledge_transport_accepts_2mib_and_rejects_oversize_without_trimming() {
    let fixture = Fixture::new().await;
    let mut session = StdioSession::spawn(&fixture.dir, Some(&fixture.token));
    let max = task_dock_lib::capability::MAX_DOCUMENT_BYTES;
    let request = json!({"jsonrpc":"2.0", "id":session.next_id, "method":"tools/call", "params":{
        "name":"taskdock_create_knowledge", "arguments":{"title":"边界正文", "content":"_ESCAPED_CONTENT_"}
    }}).to_string().replace("\"_ESCAPED_CONTENT_\"", &format!("\"{}\"", "\\u0061".repeat(max)));
    let created = tool_result_value(&session.raw(&request));
    let id = created["id"].as_str().unwrap();
    let revision = created["revision"].as_i64().unwrap();
    assert!(
        fixture.stored(id).0 == "a".repeat(max),
        "最坏 JSON 转义后的 2MiB 正文必须完整落库"
    );

    let utf8 = format!("{}{}", "界".repeat(max / 3), "b".repeat(max % 3));
    let updated = tool_result_value(&session.request("tools/call", json!({
        "name":"taskdock_update_knowledge", "arguments":{"document_id":id, "expected_revision":revision, "content":utf8}
    })));
    assert!(fixture.stored(id).0 == utf8);
    let before = fixture.stored(id);
    let padded_oversize = format!("x{}", " ".repeat(max));
    for (name, arguments) in [
        (
            "taskdock_create_knowledge",
            json!({"title":"超限", "content":padded_oversize}),
        ),
        (
            "taskdock_update_knowledge",
            json!({"document_id":id, "expected_revision":updated["revision"], "content":padded_oversize}),
        ),
    ] {
        let response = session.request("tools/call", json!({"name":name,"arguments":arguments}));
        let message = tool_error_message(&response);
        assert!(
            message.contains("2097152"),
            "业务错误必须给出 UTF-8 字节上限"
        );
        assert!(!message.contains("xxxxx"), "错误不回显正文");
    }
    assert!(fixture.stored(id) == before, "超限写不改变正文或 revision");
    let count = fixture
        .db
        .with_read(|conn| {
            Ok(
                conn.query_row("SELECT COUNT(*) FROM knowledge_documents", [], |row| {
                    row.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(count, 1);

    // 即使已有合法 Agent 身份，大帧也必须通过原工具能力授权。
    task_dock_lib::mcp::permissions::revoke(&fixture.db, &fixture.agent_id, "knowledge.write", "")
        .unwrap();
    let response = session.request("tools/call", json!({"name":"taskdock_create_knowledge", "arguments":{"title":"无权限", "content":"b".repeat(max)}}));
    assert!(response.get("error").is_some() || response["result"]["isError"] == true);
    assert_eq!(
        count,
        fixture
            .db
            .with_read(|conn| Ok(conn.query_row(
                "SELECT COUNT(*) FROM knowledge_documents",
                [],
                |row| row.get::<_, i64>(0)
            )?))
            .unwrap()
    );
    assert!(session.close_and_wait().success());
    fixture.close().await;
}

fn direct_request(
    fixture: &Fixture,
    path: &str,
    bridge_token: &str,
    agent_token: &str,
    body: Option<&[u8]>,
    length: usize,
) -> (u16, Value) {
    let mut stream = TcpStream::connect(("127.0.0.1", fixture.bridge.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    write!(stream, "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {bridge_token}\r\nX-TaskDock-Agent-Token: {agent_token}\r\nContent-Type: application/json\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n").unwrap();
    if let Some(body) = body {
        stream.write_all(body).unwrap();
    }
    let mut bytes = Vec::new();
    stream.read_to_end(&mut bytes).unwrap();
    let response = String::from_utf8(bytes).unwrap();
    let (head, body) = response.split_once("\r\n\r\n").unwrap();
    let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
    (status, serde_json::from_str(body).unwrap())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stdio_knowledge_transport_keeps_frame_scope_and_rejects_unknown_identity_before_body() {
    let fixture = Fixture::new().await;
    let ordinary_max = 256 * 1024;
    let knowledge_max = task_dock_lib::capability::MAX_DOCUMENT_BYTES * 6 + ordinary_max;
    for (path, bridge_token, agent_token, length, expected) in [
        (
            "/mcp",
            fixture.bridge.token.as_str(),
            fixture.token.as_str(),
            ordinary_max + 1,
            413,
        ),
        (
            "/mcp/knowledge",
            "invalid",
            fixture.token.as_str(),
            knowledge_max,
            401,
        ),
        (
            "/mcp/knowledge",
            fixture.bridge.token.as_str(),
            "invalid",
            knowledge_max,
            401,
        ),
        (
            "/mcp/knowledge",
            fixture.bridge.token.as_str(),
            fixture.token.as_str(),
            knowledge_max + 1,
            413,
        ),
    ] {
        let (status, response) =
            direct_request(&fixture, path, bridge_token, agent_token, None, length);
        assert_eq!(status, expected, "只发送头部时即可拒绝");
        if status == 413 {
            let message = response["error"].as_str().unwrap();
            assert_eq!(message.contains("2097152"), path == "/mcp/knowledge");
            assert!(message.contains(&(length - 1).to_string()));
        }
    }
    for request in [
        json!({"jsonrpc":"1.0","id":1,"method":"tools/call","params":{"name":"taskdock_create_knowledge","arguments":{}}}),
        json!({"jsonrpc":"2.0","id":1,"method":"ping","params":{"name":"taskdock_create_knowledge","arguments":{}}}),
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"taskdock_create_task","arguments":{}}}),
    ] {
        let raw = request.to_string();
        let (status, _) = direct_request(
            &fixture,
            "/mcp/knowledge",
            &fixture.bridge.token,
            &fixture.token,
            Some(raw.as_bytes()),
            raw.len(),
        );
        assert_eq!(status, 400, "专路径不能用于其他协议或工具");
    }
    let mut session = StdioSession::spawn(&fixture.dir, Some(&fixture.token));
    let response = session.request("ping", json!({"padding":"x".repeat(ordinary_max)}));
    assert_eq!(response["error"]["code"], -32602, "帧超限必须是参数错误");
    assert_eq!(response["error"]["data"]["retryable"], false);
    assert!(response["error"]["message"]
        .as_str()
        .unwrap()
        .contains("262144"));
    let response = session.request("tools/call", json!({
        "name":"taskdock_create_knowledge", "arguments":{"title":"帧超限", "content":"q".repeat(knowledge_max)}
    }));
    assert_eq!(response["error"]["code"], -32602);
    assert_eq!(response["error"]["data"]["retryable"], false);
    let message = response["error"]["message"].as_str().unwrap();
    assert!(message.contains("2097152") && message.contains(&knowledge_max.to_string()));
    assert!(session.close_and_wait().success());
    fixture.close().await;
}
