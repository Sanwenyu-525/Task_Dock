//! 使用真实 CLI / MCP stdio 子进程与独立数据库验证游戏对象、用例契约。

use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use task_dock_lib::db::Db;
use task_dock_lib::mcp::{self, auth, permissions};

fn cli(dir: &Path, token: &str, args: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_taskdock"))
        .arg("--json")
        .args(args)
        .env("TASK_DOCK_DATA_DIR", dir)
        .env("TASKDOCK_DB_PATH", dir.join("task-dock.db"))
        .env("TASKDOCK_AGENT_TOKEN", token)
        .env_remove("TASKDOCK_CLI_READONLY")
        .output()
        .expect("启动实际 taskdock CLI");
    let reply: Value = serde_json::from_slice(&output.stdout).expect("CLI JSON 回包");
    assert!(output.status.success(), "{reply}");
    reply["data"].clone()
}

fn stdio(dir: &Path, token: &str, messages: &[Value]) -> Vec<Value> {
    let mut child = Command::new(env!("CARGO_BIN_EXE_task-dock"))
        .arg("--mcp-server")
        .env("TASK_DOCK_DATA_DIR", dir)
        .env("TASKDOCK_MCP_TOKEN", token)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("启动实际 MCP stdio");
    let mut input = child.stdin.take().unwrap();
    for message in messages {
        writeln!(input, "{message}").unwrap();
    }
    drop(input);
    let deadline = Instant::now() + Duration::from_secs(30);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            panic!("MCP stdio 在30秒内未退出");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "MCP stdio 退出失败");
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).expect("stdio JSON-RPC 回包"))
        .collect()
}

fn tool(reply: &Value) -> Value {
    assert!(reply.get("error").is_none(), "{reply}");
    assert_eq!(reply["result"]["isError"], false, "{reply}");
    serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn real_cli_and_mcp_stdio_share_game_objects_cases_and_permissions() {
    let dir: PathBuf = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tmp/acceptance/game-agent-quality")
        .join(format!("run-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Arc::new(Db::open(&dir.join("task-dock.db")).unwrap());
    let project = uuid::Uuid::new_v4().to_string();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,root_path,note,created_at,updated_at)
            VALUES (?1,'实际Agent入口验收','game','active','','','2026-12-07','2026-12-07')",[&project])?;
        Ok(())
    }).unwrap();
    let agent = auth::create_agent(&db, "game-stdio-quality", "游戏 MCP stdio 验收").unwrap();
    auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    auth::grant_project(&db, &agent.info.id, &project).unwrap();
    for cap in ["projects.read", "projects.write"] {
        permissions::grant(&db, &agent.info.id, cap, &project).unwrap();
    }
    let payload = json!({"objectType":"mechanic","name":"实际子进程冲刺"}).to_string();
    let object = cli(
        &dir,
        &agent.token,
        &[
            "game",
            "content",
            "save",
            "--project-id",
            &project,
            "--request-id",
            "process-object",
            "--payload",
            &payload,
        ],
    );
    let replay = cli(
        &dir,
        &agent.token,
        &[
            "game",
            "content",
            "save",
            "--project-id",
            &project,
            "--request-id",
            "process-object",
            "--payload",
            &payload,
        ],
    );
    assert_eq!(object, replay);
    let object_id = object["id"].as_str().unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let bridge = runtime
        .block_on(mcp::bridge::start(db.clone(), Arc::new(|_| {})))
        .unwrap();
    mcp::write_transport_config(&dir, bridge.port, &bridge.token, true).unwrap();
    let messages = [
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"game-quality-test","version":"1"}}}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"taskdock_game_save_content_object","arguments":{
            "project_id":project,"requestId":"process-object-revise","input":{"id":object_id,"expectedRevision":1,"objectType":"mechanic","name":"MCP修订冲刺"}}}}),
        json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"taskdock_game_save_test_case","arguments":{
            "project_id":project,"requestId":"process-case","input":{"objectId":object_id,"title":"冲刺时无穿墙","steps":"冲向墙体","expected":"停在墙前"}}}}),
        json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"taskdock_game_list_test_cases","arguments":{"project_id":project,"object_id":object_id}}}),
    ];
    let replies = stdio(&dir, &agent.token, &messages);
    assert_eq!(replies.len(), 4, "{replies:?}");
    assert_eq!(tool(&replies[1])["revision"], 2);
    assert_eq!(tool(&replies[2])["revision"], 1);
    assert_eq!(tool(&replies[3])["page"]["total"], 1);
    let cases = cli(
        &dir,
        &agent.token,
        &[
            "game",
            "test-case",
            "list",
            "--project-id",
            &project,
            "--object-id",
            object_id,
        ],
    );
    assert_eq!(cases[0]["id"], tool(&replies[2])["id"]);
    auth::revoke_agent(&db, &agent.info.id).unwrap();
    let denied = stdio(&dir, &agent.token, &messages[3..]);
    assert!(
        denied[0].get("error").is_some(),
        "撤销token不得继续读取：{denied:?}"
    );
    runtime.block_on(bridge.stop());
    std::fs::write(
        dir.join("stdio-evidence.json"),
        serde_json::to_vec_pretty(&json!({"replies":replies,"revoked":denied})).unwrap(),
    )
    .unwrap();
    println!("实际 Agent 入口证据 {}", dir.display());
}
