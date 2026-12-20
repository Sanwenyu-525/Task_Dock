//! CLI plan / knowledge / decision 命令组（自 execute_inner 拆分）。

use super::*;

pub(super) fn execute_plan(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: &mut Vec<String>,
    sub: &str,
) -> AppResult<Outcome> {
    match sub {
        "list" => {
            let project = take_flag(args, "--project");
            let (plans, page) =
                service::list_plans(db, principal, project.as_deref(), cli.limit, cli.offset)?;
            let human = plans
                .iter()
                .map(|p| {
                    format!(
                        "{}\t{}\t{}%\t{}",
                        p.project_id, p.status, p.progress_percent, p.name
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&plans)?,
                page: Some(page),
                human,
            })
        }
        "current" => match service::current_plan(db, principal)? {
            Some(plan) => {
                let data = serde_json::to_value(&plan)?;
                Ok(Outcome {
                    human: format!(
                        "{} ({}, {}%)",
                        plan.name, plan.status, plan.progress_percent
                    ),
                    data,
                    page: None,
                })
            }
            None => Err(AppError::NotFound("没有进行中的规划".into())),
        },
        "get" => {
            let id = require_positional(args, "project_id")?;
            let plan = service::get_plan(db, principal, &id)?;
            Ok(Outcome {
                human: serde_json::to_string_pretty(&plan)?,
                data: serde_json::to_value(&plan)?,
                page: None,
            })
        }
        other => Err(usage_err(&format!("未知子命令 plan {other}"))),
    }
}

pub(super) fn execute_knowledge(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: &mut Vec<String>,
    sub: &str,
    guard: &dyn store::WriteGuard,
) -> AppResult<Outcome> {
    match sub {
        "bases" | "list" => {
            let bases = service::list_knowledge_bases(db, principal)?;
            let human = bases
                .iter()
                .map(|b| format!("{}\t{}\t{} 篇", b.id, b.name, b.document_count))
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&bases)?,
                page: None,
                human,
            })
        }
        "search" => {
            let query = require_positional(args, "关键词")?;
            let kb_ids = take_all(args, "--kb");
            let (hits, page) = service::search_knowledge(
                db, principal, &query, &kb_ids, cli.limit, cli.offset,
            )?;
            let human = hits
                .iter()
                .map(|h| format!("{}\t{}\t{}", h.doc_id, h.title, h.snippet))
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&hits)?,
                page: Some(page),
                human,
            })
        }
        "get" => {
            let id = require_positional(args, "document_id")?;
            let doc = service::get_knowledge(db, principal, &id)?;
            Ok(Outcome {
                human: format!("# {}\n\n{}", doc.title, doc.content),
                data: serde_json::to_value(&doc)?,
                page: None,
            })
        }
        "create" => {
            let title = take_flag(args, "--title")
                .ok_or_else(|| usage_err("knowledge create 需要 --title"))?;
            let content = match take_flag(args, "--content") {
                Some(c) => c,
                None => match take_flag(args, "--file") {
                    Some(path) => std::fs::read_to_string(&path)
                        .map_err(|e| AppError::Validation(format!("读取 --file 失败: {e}")))?,
                    None => return Err(usage_err("knowledge create 需要 --content 或 --file")),
                },
            };
            let input = service::KnowledgeCreateInput {
                title,
                content,
                kb_id: take_flag(args, "--kb-id").or_else(|| take_flag(args, "--kb")),
                kb_name: take_flag(args, "--kb-name"),
            };
            let doc = service::create_knowledge_guarded(db, principal, input, guard)?;
            Ok(Outcome {
                human: format!(
                    "写入知识 {} {}（{} 分块）",
                    doc.id, doc.title, doc.chunk_count
                ),
                data: serde_json::to_value(&doc)?,
                page: None,
            })
        }
        "update" => {
            let id = require_positional(args, "document_id")?;
            let base = take_flag(args, "--base-revision").and_then(|v| v.parse::<i64>().ok());
            let patch = service::KnowledgePatch {
                title: take_flag(args, "--title"),
                content: take_flag(args, "--content").or_else(|| {
                    take_flag(args, "--file").and_then(|p| std::fs::read_to_string(p).ok())
                }),
            };
            let doc =
                service::update_knowledge_guarded(db, principal, &id, patch, base, guard)?;
            Ok(Outcome {
                human: format!("更新知识 {} {}", doc.id, doc.title),
                data: serde_json::to_value(&doc)?,
                page: None,
            })
        }
        other => Err(usage_err(&format!("未知子命令 knowledge {other}"))),
    }
}

pub(super) fn execute_decision(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: &mut Vec<String>,
    sub: &str,
    guard: &dyn store::WriteGuard,
) -> AppResult<Outcome> {
    match sub {
        "list" => {
            let project = take_flag(args, "--project");
            let status = take_flag(args, "--status");
            let (items, page) = service::list_decisions_authorized(
                db,
                principal,
                project.as_deref(),
                status.as_deref(),
                cli.limit,
                cli.offset,
            )?;
            let human = items
                .iter()
                .map(|d| format!("{}\t{}\t{}", d.id, d.status, d.title))
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&items)?,
                page: Some(page),
                human,
            })
        }
        "get" => {
            let id = require_positional(args, "decision_id")?;
            let decision = service::get_decision_authorized(db, principal, &id)?;
            Ok(Outcome {
                human: serde_json::to_string_pretty(&decision)?,
                data: serde_json::to_value(&decision)?,
                page: None,
            })
        }
        "create" => {
            perms::require(db, principal, Capability::DecisionsWrite, "")?;
            let title = take_flag(args, "--title")
                .ok_or_else(|| usage_err("decision create 需要 --title"))?;
            let decision = take_flag(args, "--decision")
                .ok_or_else(|| usage_err("decision create 需要 --decision"))?;
            let input = store::DecisionInput {
                title,
                project_id: take_flag(args, "--project"),
                project_kind: None,
                context: take_flag(args, "--context").unwrap_or_default(),
                decision,
                consequences: take_flag(args, "--consequences").unwrap_or_default(),
                alternatives: take_flag(args, "--alternatives").unwrap_or_default(),
                tags: take_all(args, "--tag"),
                status: take_flag(args, "--status"),
            };
            let created = store::create_decision_guarded(db, principal, input, guard)?;
            Ok(Outcome {
                human: format!("记录决策 {} {}", created.id, created.title),
                data: serde_json::to_value(&created)?,
                page: None,
            })
        }
        other => Err(usage_err(&format!("未知子命令 decision {other}"))),
    }
}
