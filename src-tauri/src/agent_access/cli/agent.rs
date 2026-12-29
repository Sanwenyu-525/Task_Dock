//! CLI agent 命令组（自 execute_inner 拆分）。

use super::*;

/// Dedicated private transport: only canonical identifiers and stdin, never
/// the proposal in argv or generic operation/audit detail. Reject extra
/// options before consuming stdin; no generic dispatch path can write it.
fn proposal_submit_args(args: &[String]) -> AppResult<(&str, &str, bool)> {
    let usage = || usage_err("taskdock agent handoff proposal-submit <handoff_id> --operation-id <uuid> --stdin [--json]");
    let valid_uuid = |value: &str| uuid::Uuid::parse_str(value)
        .is_ok_and(|id| !id.is_nil() && id.to_string() == value);
    if !(args.len() == 7 || (args.len() == 8 && args[7] == "--json"))
        || args[0] != "agent" || args[1] != "handoff" || args[2] != "proposal-submit"
        || args[4] != "--operation-id" || args[6] != "--stdin"
        || !valid_uuid(&args[3]) || !valid_uuid(&args[5]) {
        return Err(usage());
    }
    Ok((&args[3], &args[5], args.len() == 8))
}

fn read_private_proposal(reader: impl std::io::Read) -> AppResult<String> {
    use std::io::Read;
    const MAX: usize = 32 * 1024;
    let mut bytes = Vec::new();
    reader.take((MAX + 1) as u64).read_to_end(&mut bytes)
        .map_err(|_| AppError::Validation("无法读取私有建议输入".into()))?;
    if bytes.len() > MAX {
        return Err(AppError::Validation("修改建议超过大小限制".into()));
    }
    String::from_utf8(bytes)
        .map_err(|_| AppError::Validation("修改建议必须使用 UTF-8 JSON".into()))
}

pub(super) fn private_proposal_submit(
    db: &Db, principal: &Principal, args: &[String],
) -> i32 {
    use std::io::IsTerminal;
    let (handoff_id, operation_id, json) = match proposal_submit_args(args) {
        Ok(args) => args,
        Err(error) => { eprintln!("{}", error.user_message()); return 2; }
    };
    // Resolve_principal already checked the process token. The service
    // re-resolves that same token in its write transaction (revocation/CAS).
    let result = (|| {
        if principal.identity != Identity::RegisteredAgent || principal.source != Source::Cli
            || principal.read_only || principal.import.is_some() {
            return Err(AppError::Forbidden("只有当前指定并授权的 Agent 可提交私有建议".into()));
        }
        let token = std::env::var("TASKDOCK_AGENT_TOKEN").unwrap_or_default();
        if token.trim().is_empty() || token.len() > 1024 {
            return Err(AppError::Forbidden("需要当前有效的 Agent token".into()));
        }
        let stdin = std::io::stdin();
        if stdin.is_terminal() {
            return Err(AppError::Validation("私有建议必须通过非交互 stdin 输入".into()));
        }
        let body = read_private_proposal(stdin.lock())?;
        crate::commands::novel_annotation_revision_response::annotation_revision_response_submit_impl(
            db, principal, &token, handoff_id, operation_id, &body)
    })();
    let meta = Meta::new(principal, operation_id);
    match result {
        Ok(receipt) => {
            // The receipt contains identity/version/status only; raw proposal
            // content never enters stdout, generic activities or operation logs.
            let encoded = serde_json::to_value(&receipt).and_then(|value| {
                if json { serde_json::to_string_pretty(&Envelope::ok(value, meta)) }
                else { serde_json::to_string_pretty(&value) }
            });
            match encoded {
                Ok(output) => { println!("{output}"); 0 }
                Err(_) => { eprintln!("无法序列化私有建议回执"); 8 }
            }
        }
        Err(error) => {
            if json {
                if let Ok(output) = serde_json::to_string_pretty(&Envelope::fail(&error, meta)) {
                    println!("{output}");
                }
            }
            eprintln!("{}", error.user_message());
            super::super::exit_code(error_code(&error))
        }
    }
}

#[cfg(test)]
mod private_proposal_cli_tests {
    use super::*;

    fn valid_args() -> Vec<String> {
        ["agent", "handoff", "proposal-submit", "550e8400-e29b-41d4-a716-446655440000",
            "--operation-id", "550e8400-e29b-41d4-a716-446655440001", "--stdin"]
            .into_iter().map(str::to_owned).collect()
    }

    #[test]
    fn private_proposal_cli_exact_shape_and_no_payload_arguments() {
        let args = valid_args();
        assert!(!proposal_submit_args(&args).unwrap().2);
        let mut json = args.clone(); json.push("--json".into());
        assert!(proposal_submit_args(&json).unwrap().2);
        for extra in ["--json", "--request-id", "--limit", "private manuscript"] {
            let mut invalid = json.clone(); invalid.push(extra.into());
            assert!(proposal_submit_args(&invalid).is_err());
        }
        for (index, value) in [(3,"not-id"),(5,"00000000-0000-0000-0000-000000000000"),
            (4,"--proposal"),(6,"--file")] {
            let mut invalid = args.clone(); invalid[index] = value.into();
            assert!(proposal_submit_args(&invalid).is_err());
        }
        let mut shifted = args.clone(); shifted.insert(3, "--json".into());
        assert!(proposal_submit_args(&shifted).is_err());
    }

    #[test]
    fn private_proposal_stdin_is_byte_bounded_and_strict_utf8() {
        use std::io::Cursor;
        assert_eq!(read_private_proposal(Cursor::new("中文".as_bytes())).unwrap(), "中文");
        assert_eq!(read_private_proposal(Cursor::new(vec![b'a'; 32*1024])).unwrap().len(), 32*1024);
        assert!(read_private_proposal(Cursor::new(vec![b'a'; 32*1024+1])).is_err());
        assert!(read_private_proposal(Cursor::new(vec![0xff])).is_err());
    }
}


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
                "evidence" => {
                    let id = require_positional(args, "handoff_id")?;
                    let item = crate::commands::novel_annotation_revision_request::annotation_revision_handoff_evidence_impl(db, principal, &id)?;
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
