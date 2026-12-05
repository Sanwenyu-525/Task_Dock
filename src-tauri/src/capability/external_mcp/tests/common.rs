//! 外部 MCP 测试共享夹具。

use super::super::*;
use std::path::Path;

use super::super::*;
use std::path::Path;

pub(crate) fn server(db: &Db, command: &str) -> String {
    save_server_impl(
        db,
        McpServerInput {
            id: None,
            name: "fixture".into(),
            command: command.into(),
            args: Vec::new(),
            env: Vec::new(),
        },
    )
    .unwrap()
    .id
}

pub(crate) fn stdio_fixture(db: &Db, mode: &str, pid_file: Option<&Path>) -> String {
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("mcp-server.mjs");
    let mut args = vec![script.to_string_lossy().to_string(), mode.to_string()];
    if let Some(path) = pid_file {
        args.push(path.to_string_lossy().to_string());
    }
    save_server_impl(
        db,
        McpServerInput {
            id: None,
            name: format!("fixture-{mode}"),
            command: "node".into(),
            args,
            env: Vec::new(),
        },
    )
    .unwrap()
    .id
}
