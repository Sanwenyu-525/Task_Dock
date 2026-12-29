//! Task Dock CLI：`taskdock` 独立可执行入口。
//!
//! 设计要点：
//! - 直接打开同一 SQLite 数据库，走统一 service 层，不需要 UI 打开任何页面；
//! - 没有 `TASKDOCK_AGENT_TOKEN` 时等价本机用户（可读写，审计 actor_kind=local）；
//!   设置该环境变量则按 Agent scope/能力授权，`TASKDOCK_CLI_READONLY=1` 强制只读；
//! - `--json` 时 stdout 只有统一信封；诊断与提示写 stderr；
//! - 退出码由错误码映射（0 成功 / 2 用法 / 3 未找到 / 4 校验 / 5 冲突 / 6 权限 / 7 不可用 / 8 其他）。

use std::path::PathBuf;

use serde_json::{json, Value};

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::mcp::auth as mcp_auth;
use crate::mcp::permissions::Capability;

#[path = "cli_write.rs"]
pub(crate) mod write_classification;
use write_classification::{classify_cli_write, cli_operation_result, flag_value};

use super::{
    context, domain_cli, error_code, handoff, operations, permissions as perms, projection,
    service, store, sync as file_sync, workspace, ActorKind, Envelope, Identity, Meta, Page,
    Principal, Source,
};

#[path = "cli_help.rs"]
mod help;
#[path = "cli_workspace_items.rs"]
mod workspace_items_cli;
pub use help::{check_cli_documentation_contract, describe_cli_commands, COMMANDS, USAGE};

#[cfg(test)]
#[path = "cli_novel_tests.rs"]
mod novel_tests;

// ── 拆分后的子模块（自 cli.rs 迁出）────────────────────────────────────────
mod entry;
mod support;
mod project;
mod task;
mod plan_knowledge;
mod context_search;
mod agent;
mod sync;
pub use entry::main_entry;
pub use support::{run_with, record_cli_activity, local_readonly};
use support::{log_read, filter_fields, require_local_sync_write, task_filter};

#[cfg(test)]
mod operation_tests;
#[cfg(test)]
mod create_gate_tests;
#[cfg(test)]
mod project_update_tests;

struct Cli {
    json: bool,
    /// 0 表示命令行省略了 `--limit`。
    limit: u32,
    offset: u32,
    fields: Vec<String>,
}

/// 省略 `--limit` 时通用默认 50；`novel chapter list` 需一次读全卷章目录，默认上限 200。
fn cli_page_limit(limit: u32, group: &str, sub: &str) -> u32 {
    if limit > 0 {
        limit
    } else if group == "novel" && sub == "chapter" {
        200
    } else {
        50
    }
}

struct Outcome {
    data: Value,
    page: Option<Page>,
    human: String,
}

/// 未知参数校验：解析后仍残留 `--xxx` 说明用户传了不存在的参数。
fn validate_cli_arguments(args: &[String]) -> AppResult<()> {
    if let Some(unknown) = args.iter().find(|a| a.starts_with("--")) {
        return Err(usage_err(&format!("未知参数 {unknown}")));
    }
    Ok(())
}

pub(crate) fn take_flag(args: &mut Vec<String>, name: &str) -> Option<String> {
    if let Some(pos) = args.iter().position(|a| a == name) {
        args.remove(pos);
        if pos < args.len() {
            let value = args.remove(pos);
            return Some(value);
        }
        return Some(String::new());
    }
    let prefix = format!("{name}=");
    if let Some(pos) = args.iter().position(|a| a.starts_with(&prefix)) {
        let value = args.remove(pos);
        return Some(value[prefix.len()..].to_string());
    }
    None
}

fn take_all(args: &mut Vec<String>, name: &str) -> Vec<String> {
    let mut out = Vec::new();
    while let Some(v) = take_flag(args, name) {
        if !v.is_empty() {
            out.push(v);
        }
    }
    out
}

fn has_flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

fn usage_err(msg: &str) -> AppError {
    AppError::Validation(format!("用法: {msg}"))
}

fn require_positional(args: &mut Vec<String>, what: &str) -> AppResult<String> {
    let pos = args.iter().position(|a| !a.starts_with("--"));
    match pos {
        Some(i) => Ok(args.remove(i)),
        None => Err(usage_err(&format!("缺少 {what}"))),
    }
}

fn resolve_principal(db: &Db) -> AppResult<Principal> {
    let token = std::env::var("TASKDOCK_AGENT_TOKEN").unwrap_or_default();
    let mut principal = if token.trim().is_empty() {
        Principal::local(Source::Cli)
    } else {
        let row = db.with_read(|conn| mcp_auth::find_agent_by_token(conn, token.trim()))?;
        let row = row.ok_or_else(|| {
            AppError::Agent("TASKDOCK_AGENT_TOKEN 无效或已撤销；请在 UI 中重新生成".into())
        })?;
        Principal::agent(row.row_id, row.agent_id, Source::Cli)
    };
    if std::env::var("TASKDOCK_CLI_READONLY").unwrap_or_default() == "1" {
        principal.read_only = true;
    }
    Ok(principal)
}

fn open_db() -> AppResult<Db> {
    let path: PathBuf = match std::env::var_os("TASKDOCK_DB_PATH") {
        Some(p) => PathBuf::from(p),
        None => service::data_dir().join("task-dock.db"),
    };
    if !path.exists() {
        return Err(AppError::Unavailable(format!(
            "未找到 Task Dock 数据库：{}。请先启动一次 Task Dock 桌面应用完成初始化。",
            path.display()
        )));
    }
    Db::open(&path)
}


fn execute(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: Vec<String>,
    guard: &dyn store::WriteGuard,
) -> AppResult<Outcome> {
    execute_with_request(db, principal, cli, args, "", guard)
}

fn execute_with_request(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    mut args: Vec<String>,
    request_id: &str,
    guard: &dyn store::WriteGuard,
) -> AppResult<Outcome> {
    let outcome = execute_inner(db, principal, cli, &mut args, request_id, guard)?;
    validate_cli_arguments(&args)?;
    Ok(outcome)
}

fn execute_inner(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: &mut Vec<String>,
    request_id: &str,
    guard: &dyn store::WriteGuard,
) -> AppResult<Outcome> {
    if args.is_empty() {
        return Err(usage_err("缺少命令组（status|info|project|task|plan|knowledge|decision|context|agent|search|sync）"));
    }
    let group = args.remove(0);
    // 只有带子命令的命令组才吞掉下一个位置参数；`search <关键词>` 等
    // 顶层命令必须把该 token 留给自己的位置参数解析，否则关键词会被
    // 误当成子命令（表现为 VALIDATION: 缺少关键词）。
    let has_subcommand = matches!(
        group.as_str(),
        "project"
            | "task"
            | "plan"
            | "knowledge"
            | "decision"
            | "context"
            | "agent"
            | "sync"
            | "domain"
            | "novel"
            | "comic"
            | "game"
            | "general"
            | "development"
    );
    let sub = if has_subcommand {
        match args.iter().position(|a| !a.starts_with("--")) {
            Some(i) => args.remove(i),
            None => "list".to_string(),
        }
    } else {
        "list".to_string()
    };
    let effective_limit = cli_page_limit(cli.limit, &group, &sub);
    let cli = &Cli {
        json: cli.json,
        limit: effective_limit,
        offset: cli.offset,
        fields: cli.fields.clone(),
    };
    if matches!(
        group.as_str(),
        "domain" | "novel" | "comic" | "game" | "general" | "development"
    ) {
        let (data, page) = domain_cli::execute(
            db,
            principal,
            &group,
            &sub,
            args,
            request_id,
            Some(cli.limit as i64),
            Some(cli.offset as i64),
            guard,
        )?;
        return Ok(Outcome {
            human: serde_json::to_string_pretty(&data)?,
            data,
            page,
        });
    }
    match group.as_str() {
        "status" => {
            let data = service::status_snapshot(db, principal)?;
            Ok(Outcome {
                human: serde_json::to_string_pretty(&data)?,
                data,
                page: None,
            })
        }
        "info" => {
            let manifest = workspace::manifest(db)?;
            let status = workspace::status(db)?;
            let data = json!({
                "version": env!("CARGO_PKG_VERSION"),
                "protocol": super::PROTOCOL,
                "protocol_version": super::PROTOCOL_VERSION,
                "database": service::data_dir().join("task-dock.db").to_string_lossy(),
                "manifest": manifest,
                "workspace": status,
                "cli": { "json": cli.json, "readonly": principal.read_only },
            });
            Ok(Outcome {
                human: serde_json::to_string_pretty(&data)?,
                data,
                page: None,
            })
        }
        "project" => project::execute(db, principal, cli, args, &sub, request_id, guard),
        "task" => task::execute(db, principal, cli, args, &sub, guard),
        "plan" => plan_knowledge::execute_plan(db, principal, cli, args, &sub),
        "knowledge" => plan_knowledge::execute_knowledge(db, principal, cli, args, &sub, guard),
        "decision" => plan_knowledge::execute_decision(db, principal, cli, args, &sub, guard),
        "context" => context_search::execute_context(db, principal, cli, args, &sub),
        "agent" => agent::execute(db, principal, cli, args, &sub, guard),
        "search" => context_search::execute_search(db, principal, cli, args),
        "sync" => sync::execute(db, principal, args, &sub),
        other => Err(usage_err(&format!("未知命令组 {other}"))),
    }
}
