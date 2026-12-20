//! CLI task 命令组（自 execute_inner 拆分）。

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
        "list" | "search" => {
            let project = take_flag(args, "--project");
            if sub == "search" {
                if let Some(pos) = args.iter().position(|a| !a.starts_with("--")) {
                    let kw = args.remove(pos);
                    args.push("--search".into());
                    args.push(kw);
                }
            }
            let filter = task_filter(args)?;
            let (tasks, page) = match project {
                Some(project) => service::list_project_tasks(
                    db, principal, &project, filter, cli.limit, cli.offset,
                )?,
                None => service::list_tasks(db, principal, filter, cli.limit, cli.offset)?,
            };
            let human = tasks
                .iter()
                .map(|t| format!("{}\t{}\t{}", t.id, t.status, t.title))
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&tasks)?,
                page: Some(page),
                human,
            })
        }
        "get" => {
            let id = require_positional(args, "task_id")?;
            let task = service::fetch_task(db, principal, &id)?;
            Ok(Outcome {
                human: serde_json::to_string_pretty(&task)?,
                data: serde_json::to_value(&task)?,
                page: None,
            })
        }
        "create" => {
            let project = take_flag(args, "--project");
            if project.as_deref().is_some_and(|id| id.trim().is_empty()) {
                return Err(usage_err("--project 不能为空"));
            }
            let title = take_flag(args, "--title")
                .ok_or_else(|| usage_err("task create 需要 --title"))?;
            let input = service::TaskCreateInput {
                title,
                description: take_flag(args, "--description").unwrap_or_default(),
                priority: take_flag(args, "--priority").and_then(|v| v.parse::<u8>().ok()),
                category: take_flag(args, "--category"),
                tags: {
                    let tags = take_all(args, "--tag");
                    if tags.is_empty() {
                        None
                    } else {
                        Some(tags)
                    }
                },
                due_at: take_flag(args, "--due"),
                remind_at: take_flag(args, "--remind"),
                advance_minutes: take_flag(args, "--advance-minutes")
                    .and_then(|v| v.parse::<i64>().ok()),
            };
            validate_cli_arguments(args)?;
            let task = service::create_task_guarded(
                db,
                principal,
                input,
                guard,
                project.as_deref().unwrap_or(""),
            )?;
            Ok(Outcome {
                human: format!("创建任务 {} {}", task.id, task.title),
                data: serde_json::to_value(&task)?,
                page: None,
            })
        }
        "link" | "unlink" => {
            let id = require_positional(args, "task_id")?;
            let project = take_flag(args, "--project")
                .ok_or_else(|| usage_err("任务关联需要 --project"))?;
            validate_cli_arguments(args)?;
            let link = service::set_project_task_link(
                db,
                principal,
                &project,
                &id,
                sub == "link",
                guard,
            )?;
            let data = serde_json::to_value(link)?;
            Ok(Outcome {
                human: serde_json::to_string_pretty(&data)?,
                data,
                page: None,
            })
        }
        "update" => {
            let id = require_positional(args, "task_id")?;
            let patch = service::TaskPatch {
                title: take_flag(args, "--title"),
                description: take_flag(args, "--description"),
                priority: take_flag(args, "--priority").and_then(|v| v.parse::<u8>().ok()),
                category: take_flag(args, "--category"),
                tags: {
                    let tags = take_all(args, "--tag");
                    if tags.is_empty() {
                        None
                    } else {
                        Some(tags)
                    }
                },
                due_at: take_flag(args, "--due"),
                clear_due_at: take_flag(args, "--clear-due").is_some(),
                remind_at: take_flag(args, "--remind"),
                clear_remind_at: take_flag(args, "--clear-remind").is_some(),
                advance_minutes: take_flag(args, "--advance-minutes")
                    .and_then(|v| v.parse::<i64>().ok()),
            };
            let base = take_flag(args, "--base-revision").and_then(|v| v.parse::<i64>().ok());
            let task = service::update_task_guarded(db, principal, &id, patch, base, guard)?;
            Ok(Outcome {
                human: format!("更新任务 {} {}", task.id, task.title),
                data: serde_json::to_value(&task)?,
                page: None,
            })
        }
        "complete" => {
            let id = require_positional(args, "task_id")?;
            let base = take_flag(args, "--base-revision").and_then(|v| v.parse::<i64>().ok());
            let task = service::complete_task_guarded(db, principal, &id, base, guard)?;
            Ok(Outcome {
                human: format!("完成任务 {} 当前状态 {}", task.id, task.status),
                data: serde_json::to_value(&task)?,
                page: None,
            })
        }
        other => Err(usage_err(&format!("未知子命令 task {other}"))),
    }
}
