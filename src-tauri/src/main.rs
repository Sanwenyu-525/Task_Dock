#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    // 桌面壳层 v3 真机能力探针（无窗口、无 Tauri 初始化；需在已注册稀疏包的外部位置运行）。
    if args.get(1).is_some_and(|arg| arg == "--desktop-shell-probe") {
        std::process::exit(task_dock_lib::desktop_shell::probe::run_cli(&args[2..]));
    }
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
    // 桌面图标 v2 看护：精确进程身份及令牌，无 Tauri 初始化。
    if args.get(1).is_some_and(|arg| arg == "--desktop-layer-icons-watchdog-v2") {
        std::process::exit(task_dock_lib::desktop_layer::icons::run_watchdog_v2(&args[2..]));
    }
    // 旧 PID-only 协议缺乏恢复证据，禁止盲目显示或启动普通应用。
    if args.get(1).is_some_and(|arg| arg == "--desktop-layer-icons-watchdog") {
        std::process::exit(1);
    }
    // 桌面壳层看护进程：等待父进程退出后恢复原生任务栏（无窗口、无 Tauri 初始化）。
    if args.len() >= 3 && args[1] == "--taskbar-watchdog" {
        let parent_pid = args[2].parse::<u32>().unwrap_or(0);
        if parent_pid != 0 {
            let saved = if args.len() >= 7 {
                match (
                    args[3].parse::<i32>(),
                    args[4].parse::<i32>(),
                    args[5].parse::<i32>(),
                    args[6].parse::<i32>(),
                ) {
                    (Ok(left), Ok(top), Ok(right), Ok(bottom)) => {
                        Some(task_dock_lib::desktop_shell::geometry::RectPx {
                            left,
                            top,
                            right,
                            bottom,
                        })
                    }
                    _ => None,
                }
            } else {
                None
            };
            std::process::exit(task_dock_lib::desktop_shell::watchdog::run(parent_pid, saved));
        }
        std::process::exit(0);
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
