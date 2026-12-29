//! CLI 入口 main_entry（自 agent_access/cli.rs 134–315 行拆分）。

use super::*;

pub fn main_entry(args: Vec<String>) -> i32 {
    let args: Vec<String> = if args.is_empty() {
        vec!["status".to_string()]
    } else {
        args
    };
    if has_flag(&args, "--help") || has_flag(&args, "-h") || args[0] == "help" {
        println!("{USAGE}");
        return 0;
    }
    let db = match open_db() {
        Ok(db) => std::sync::Arc::new(db),
        Err(err) => {
            eprintln!("{}", err.user_message());
            return 7;
        }
    };
    let principal = match resolve_principal(&db) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("{}", err.user_message());
            return 6;
        }
    };
    // Private proposal submission is already authenticated; keep its bounded
    // stdin payload and immutable private receipt outside the generic audit.
    if args.get(0).is_some_and(|v| v == "agent")
        && args.get(1).is_some_and(|v| v == "handoff")
        && args.get(2).is_some_and(|v| v == "proposal-submit")
    {
        return agent::private_proposal_submit(&db, &principal, &args);
    }
    let cli = Cli {
        json: has_flag(&args, "--json"),
        limit: 0,
        offset: 0,
        fields: Vec::new(),
    };
    let mut argv = args.clone();
    argv.retain(|a| a != "--json");
    // 省略 --limit 时保留 0 作为哨兵，交由命令分发决定默认页大小（小说章节目录默认 200）。
    let limit = take_flag(&mut argv, "--limit").and_then(|v| v.parse::<u32>().ok());
    let offset = take_flag(&mut argv, "--offset")
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(0);
    let fields = take_flag(&mut argv, "--fields")
        .map(|v| v.split(',').map(|s| s.trim().to_string()).collect())
        .unwrap_or_default();
    let cli = Cli {
        limit: limit.map(|v| v.clamp(1, 200)).unwrap_or(0),
        offset,
        fields,
        ..cli
    };

    let request_id = take_flag(&mut argv, "--request-id")
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| format!("cli-{}", uuid::Uuid::new_v4().simple()));
    // 写命令才需要租约续租：CLI 是独立进程、执行时长未知（批量知识写入/同步扫描），
    // 超过 90 秒不续租会被桌面端判为 interrupted。进程级共享调度器只创建一个线程，
    // 短操作在首次 tick 前就结束，线程随进程退出。`sweep=false`：CLI 无权替别的进程判死。
    //
    // **必须在 start 之前启用**：`start` 只在运行期已启动时登记操作；
    // 顺序颠倒会让整个 CLI 进程的操作都不被续租。
    let write_action = classify_cli_write(&argv);
    // 已注册 Agent 的领域写入必须先取得幂等占位；领域封装在 Acquired 后
    // 创建并收尾 Operation，重放或占位冲突不能生成新的操作历史。
    let defer_operation = principal.identity == Identity::RegisteredAgent
        && write_action.as_ref().is_some_and(|(action, _, _)| {
            (super::super::domains::find_operation(action).is_some()
                || service::workspace_items::is_write_operation(action))
        });
    // 操作终态提取需要写命令的资源类型：项目创建返回嵌套形状（project.id），
    // 与任务/决策等顶层 id 形状的提取路径不同。
    let write_kind = write_action
        .as_ref()
        .map(|(_, kind, _)| *kind)
        .unwrap_or("");
    // 项目上下文提示（场景 I）：--project 值或 `task create <project_id>` 位置参数，
    // 解析为项目根后用于操作记录的 project_id（任务/决策/报告的返回 JSON 不含项目指针，
    // 只能来自命令参数；结果对象自带 projectId 时以真实值为准）。
    let write_project_hint = write_action.as_ref().and_then(|(action, kind, _)| {
        let raw = flag_value(&argv, "--project")
            .or_else(|| flag_value(&argv, "--project-id"))
            .or_else(|| {
                if *action == "task.create" && *kind == "task" {
                    argv.iter().skip(2).find(|a| !a.starts_with("--")).cloned()
                } else {
                    None
                }
            })?;
        db.with_read(|conn| perms::resolve_project_root(conn, raw.trim()))
            .ok()
            .flatten()
    });
    if write_action.is_some() {
        operations::start_runtime(db.clone(), false);
    }
    // 认证已完成 → 开始记录操作（读命令不记录）。CLI 在 UI 关闭时照常运行，
    // 前端通过 SQLite 游标增量感知，不依赖任何桌面端进程。
    let operation = write_action
        .filter(|_| !defer_operation)
        .and_then(|(action, kind, target)| {
            operations::try_start(
                &db,
                &principal,
                &operations::OperationInput {
                    action,
                    resource_kind: kind,
                    resource_id: &target,
                    project_id: write_project_hint.as_deref().unwrap_or(""),
                    request_id: &request_id,
                    detail: "",
                },
            )
        });
    let compact_context = argv.first().is_some_and(|group| group == "context")
        && take_flag(&mut argv.clone(), "--format").as_deref() == Some("compact_json");
    // v86.1：写命令的业务事务与操作终态同事务提交。
    // 业务成功但进程在写操作记录前退出时，不会再留下「已完成却显示运行中」的行。
    let operation_guard = operations::OperationGuard::new(
        operation
            .as_ref()
            .map(|op| op.id.clone())
            .unwrap_or_default(),
    );
    match execute_with_request(&db, &principal, &cli, argv, &request_id, &operation_guard) {
        Ok(outcome) => {
            if let Some(op) = &operation {
                let mut result = cli_operation_result(&outcome.data, write_kind);
                // 项目上下文回填（场景 I）：命令参数声明的项目 ID 已解析为项目根；
                // 结果对象自带 projectId 时以真实值为准（from_value 已提取）。
                if result.project_id.is_none() {
                    if let Some(root) = write_project_hint.as_deref() {
                        result = result.project(root);
                    }
                }
                // 事务内已完成 → `complete` 返回 None（未广播），补发一次事件。
                match operations::complete(&db, &op.id, &result) {
                    Ok(Some(_)) => {}
                    _ => operations::notify_current(&db, &op.id),
                }
            }
            let mut meta = Meta::new(&principal, &request_id);
            if let Some(page) = &outcome.page {
                meta = meta.with_page(page.clone());
            }
            let data = filter_fields(outcome.data, &cli.fields);
            if cli.json {
                let envelope = Envelope::ok(data, meta);
                let output = if compact_context {
                    serde_json::to_string(&envelope)
                } else {
                    serde_json::to_string_pretty(&envelope)
                };
                match output {
                    Ok(text) => println!("{text}"),
                    Err(err) => {
                        eprintln!("序列化失败: {err}");
                        return 8;
                    }
                }
            } else {
                println!("{}", outcome.human);
            }
            log_read(&db, &principal, &request_id, "cli.read");
            0
        }
        Err(err) => {
            if let Some(op) = &operation {
                let _ = operations::fail(&db, &op.id, &err);
            }
            let meta = Meta::new(&principal, &request_id);
            if cli.json {
                let envelope = Envelope::fail(&err, meta);
                if let Ok(text) = serde_json::to_string_pretty(&envelope) {
                    println!("{text}");
                }
            }
            eprintln!("{}", err.user_message());
            let code = error_code(&err);
            if code == "VALIDATION" && err.user_message().starts_with("用法:") {
                2
            } else {
                super::super::exit_code(code)
            }
        }
    }
}
