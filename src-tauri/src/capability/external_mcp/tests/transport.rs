//! 外部 MCP 子进程环境与超时回收测试。

use super::*;

#[test]
fn child_env_excludes_parent_secrets_and_keeps_whitelist() {
    let parent = vec![
        ("PATH".into(), "/usr/bin".into()),
        ("TEMP".into(), "/tmp".into()),
        ("TESTDOCK_SECRET_TOKEN".into(), "leak-me".into()),
        ("ANOTHER_API_KEY".into(), "sk-xyz".into()),
    ];
    let configured = vec![("CUSTOM_TOOL_VAR".into(), "1".into())];
    let child = build_child_env(&parent, &configured);
    assert!(!child.iter().any(|(k, _)| k == "TESTDOCK_SECRET_TOKEN"));
    assert!(!child.iter().any(|(k, _)| k == "ANOTHER_API_KEY"));
    assert!(child.iter().any(|(k, v)| k == "PATH" && v == "/usr/bin"));
    assert!(child.iter().any(|(k, v)| k == "TEMP" && v == "/tmp"));
    assert!(child
        .iter()
        .any(|(k, v)| k == "CUSTOM_TOOL_VAR" && v == "1"));
}

#[test]
fn child_env_configured_overrides_whitelist() {
    let parent = vec![("PATH".into(), "/usr/bin".into())];
    let configured = vec![("PATH".into(), "/custom/bin".into())];
    let child = build_child_env(&parent, &configured);
    let path = child.iter().find(|(k, _)| k == "PATH").unwrap();
    assert_eq!(path.1, "/custom/bin");
}

#[test]
fn slow_tool_times_out_kills_and_reconnects() {
    let db = Db::open_in_memory().unwrap();
    let pid_file = std::env::temp_dir().join(format!("taskdock-mcp-pid-{}", uuid::Uuid::new_v4()));
    let id = stdio_fixture(&db, "modern", Some(&pid_file));
    assert!(test_server_impl(&db, &id).unwrap().ok);

    let started = Instant::now();
    let report =
        call_tool_with_timeout(&db, &id, "slow", "{}", true, Duration::from_millis(1500)).unwrap();
    let elapsed = started.elapsed();
    assert!(!report.ok);
    assert!(report.error.as_deref().unwrap_or_default().contains("超时"));
    assert!(elapsed < Duration::from_secs(8), "超时应在有界时间内返回");

    // 超时后子进程必须被回收（不残留慢工具进程）。
    #[cfg(windows)]
    {
        std::thread::sleep(Duration::from_millis(300));
        if let Ok(pid) = std::fs::read_to_string(&pid_file) {
            let pid = pid.trim();
            if !pid.is_empty() {
                let output = std::process::Command::new("tasklist")
                    .args(["/NH", "/FI", &format!("PID eq {pid}")])
                    .output()
                    .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                    .unwrap_or_default();
                assert!(
                    !output.contains(pid),
                    "超时后进程仍在运行: {pid} / {output}"
                );
            }
        }
    }

    // 重新连接仍可正常调用。
    let echo = call_tool_impl(&db, &id, "echo", r#"{"text":"again"}"#, true).unwrap();
    assert!(echo.ok, "{:?}", echo.error);
    std::fs::remove_file(pid_file).ok();
}
