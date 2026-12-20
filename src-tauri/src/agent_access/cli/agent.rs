//! CLI agent 命令组（自 execute_inner 拆分）。

use super::*;

pub(super) fn execute(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: &mut Vec<String>,
    sub: &str,
    guard: &dyn store::WriteGuard,
) -> AppResult<Outcome> {
    match sub {
        "registry" | "list" => {
            let agents = handoff::list_agents(db, principal)?;
            let human = agents
                .iter()
                .map(|a| {
                    format!(
                        "{}\t{}\t{}\t{}",
                        a.agent_id, a.scope, a.display_name, a.vendor
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&agents)?,
                page: None,
                human,
            })
        }
        "activity" => {
            let agent = take_flag(args, "--agent");
            let interface = take_flag(args, "--interface");
            let since = take_flag(args, "--since");
            let (items, page) = handoff::activity(
                db,
                principal,
                agent.as_deref(),
                interface.as_deref(),
                since.as_deref(),
                cli.limit,
                cli.offset,
            )?;
            let human = items
                .iter()
                .map(|a| {
                    format!(
                        "{}\t{}\t{}\t{}{}",
                        a.created_at,
                        a.agent_id,
                        a.action,
                        a.resource_kind,
                        if a.success { "" } else { "\tFAILED" }
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&items)?,
                page: Some(page),
                human,
            })
        }
        "handoff" => {
            let action = match args.iter().position(|a| !a.starts_with("--")) {
                Some(i) => args.remove(i),
                None => "list".to_string(),
            };
            match action.as_str() {
                "list" => {
                    let status = take_flag(args, "--status");
                    let project = take_flag(args, "--project");
                    let (items, page) = handoff::list_handoffs(
                        db,
                        principal,
                        status.as_deref(),
                        project.as_deref(),
                        cli.limit,
                        cli.offset,
                    )?;
                    let human = items
                        .iter()
                        .map(|h| {
                            format!(
                                "{}\t{}\t{} → {}\t{}",
                                h.id, h.status, h.from_agent_id, h.to_agent_id, h.summary
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    Ok(Outcome {
                        data: serde_json::to_value(&items)?,
                        page: Some(page),
                        human,
                    })
                }
                "get" => {
                    let id = require_positional(args, "handoff_id")?;
                    let item = handoff::get_handoff(db, principal, &id)?;
                    Ok(Outcome {
                        human: serde_json::to_string_pretty(&item)?,
                        data: serde_json::to_value(&item)?,
                        page: None,
                    })
                }
                "create" => {
                    let to = take_flag(args, "--to")
                        .ok_or_else(|| usage_err("handoff create 需要 --to <agent_id>"))?;
                    let summary = take_flag(args, "--summary")
                        .ok_or_else(|| usage_err("handoff create 需要 --summary"))?;
                    let input = store::HandoffInput {
                        to_agent_id: to,
                        summary,
                        task_id: take_flag(args, "--task-id"),
                        project_id: take_flag(args, "--project"),
                        project_kind: None,
                        completed_items: take_all(args, "--done"),
                        pending_items: take_all(args, "--pending"),
                        decisions: Vec::new(),
                        files_changed: take_all(args, "--file"),
                        risks: take_all(args, "--risk"),
                        next_steps: take_all(args, "--next"),
                    };
                    let created = handoff::create_handoff_guarded(db, principal, input, guard)?;
                    Ok(Outcome {
                        human: format!(
                            "创建交接 {} {} → {}",
                            created.handoff.id,
                            created.handoff.from_agent_id,
                            created.handoff.to_agent_id
                        ),
                        data: serde_json::to_value(&created)?,
                        page: None,
                    })
                }
                "accept" | "reject" | "complete" => {
                    let id = require_positional(args, "handoff_id")?;
                    let base = take_flag(args, "--base-revision")
                        .and_then(|v| v.parse::<i64>().ok())
                        .ok_or_else(|| usage_err("状态变更需要 --base-revision"))?;
                    let result = match action.as_str() {
                        "accept" => handoff::accept_handoff(db, principal, &id, base)?,
                        "reject" => {
                            let reason = take_flag(args, "--reason").unwrap_or_default();
                            handoff::reject_handoff(db, principal, &id, base, &reason)?
                        }
                        _ => handoff::complete_handoff(db, principal, &id, base)?,
                    };
                    Ok(Outcome {
                        human: format!("交接 {} → {}", result.id, result.status),
                        data: serde_json::to_value(&result)?,
                        page: None,
                    })
                }
                other => Err(usage_err(&format!("未知子命令 agent handoff {other}"))),
            }
        }
        "report" => {
            let action = match args.iter().position(|a| !a.starts_with("--")) {
                Some(i) => args.remove(i),
                None => "list".to_string(),
            };
            match action.as_str() {
                "list" => {
                    let agent = take_flag(args, "--agent");
                    let handoff_id = take_flag(args, "--handoff");
                    let (items, page) = handoff::list_reports(
                        db,
                        principal,
                        agent.as_deref(),
                        handoff_id.as_deref(),
                        cli.limit,
                        cli.offset,
                    )?;
                    let human = items
                        .iter()
                        .map(|r| format!("{}\t{}\t{}", r.id, r.result, r.summary))
                        .collect::<Vec<_>>()
                        .join("\n");
                    Ok(Outcome {
                        data: serde_json::to_value(&items)?,
                        page: Some(page),
                        human,
                    })
                }
                "get" => {
                    let id = require_positional(args, "report_id")?;
                    let item = handoff::get_report(db, principal, &id)?;
                    Ok(Outcome {
                        human: serde_json::to_string_pretty(&item)?,
                        data: serde_json::to_value(&item)?,
                        page: None,
                    })
                }
                "create" => {
                    let summary = take_flag(args, "--summary")
                        .ok_or_else(|| usage_err("report create 需要 --summary"))?;
                    let input = store::ReportInput {
                        summary,
                        result: take_flag(args, "--result"),
                        handoff_id: take_flag(args, "--handoff"),
                        project_id: take_flag(args, "--project"),
                        task_id: take_flag(args, "--task-id"),
                        completed_items: take_all(args, "--done"),
                        pending_items: take_all(args, "--pending"),
                        files_changed: take_all(args, "--file"),
                        evidence: Vec::new(),
                        risks: take_all(args, "--risk"),
                    };
                    let out = handoff::create_report_guarded(db, principal, input, guard)?;
                    Ok(Outcome {
                        human: format!("提交报告 {} {}", out.report.id, out.report.result),
                        data: serde_json::to_value(&out)?,
                        page: None,
                    })
                }
                other => Err(usage_err(&format!("未知子命令 agent report {other}"))),
            }
        }
        other => Err(usage_err(&format!("未知子命令 agent {other}"))),
    }
}
