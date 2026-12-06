#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    #[cfg(debug_assertions)]
    if args.get(1).is_some_and(|arg| arg == "--cli") {
        std::process::exit(task_dock_lib::agent_access::cli::main_entry(
            args[2..].to_vec(),
        ));
    }
    if args
        .get(1)
        .is_some_and(|arg| arg == "--recycle-empty-worker")
    {
        std::process::exit(task_dock_lib::recycle::volume::run_empty_worker(&args[2..]));
    }
    if args.len() >= 2 && args[1] == "--agentctl" {
        // 无头模式：供自动化联调与运维（不启动窗口/托盘）
        std::process::exit(task_dock_lib::agentctl(&args[2..]));
    }
    if args.len() >= 2 && args[1] == "--agent-hook" {
        // Agent Hook 上报（旁路观测，绝不阻塞宿主；失败静默退出 0）
        std::process::exit(task_dock_lib::agents::hook_cli::run(&args[2..]));
    }
    if args.len() >= 2 && args[1] == "--mcp-server" {
        // MCP stdio 子命令：JSON-RPC 2.0 over stdio → loopback bridge。
        // bridge 不可用时对每个请求回明确 JSON-RPC 错误，不挂死、不降级。
        std::process::exit(task_dock_lib::mcp::protocol::run_stdio());
    }
    // 资源管理器右键「发送到 Task Dock」：先入队，setup 中暂存架就绪后统一消费。
    task_dock_lib::queue_send_to(&args);
    task_dock_lib::run()
}
