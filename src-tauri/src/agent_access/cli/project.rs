//! CLI project 命令组（自 execute_inner 拆分）。

use super::*;

fn local_active_project_id(db: &Db) -> AppResult<Option<String>> {
    let value = db.get_setting("workspace_active_project")?;
    Ok(value
        .as_ref()
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string))
}

pub(super) fn execute(
    db: &Db,
    principal: &Principal,
    cli: &Cli,
    args: &mut Vec<String>,
    sub: &str,
    request_id: &str,
    guard: &dyn store::WriteGuard,
) -> AppResult<Outcome> {
    match sub {
        "item" => workspace_items_cli::execute(db, principal, cli, args, request_id, guard),
        "list" => {
            let (projects, page) =
                service::list_projects(db, principal, None, None, cli.limit, cli.offset)?;
            let human = projects
                .iter()
                .map(|p| {
                    format!(
                        "{}\t{}\t{}\t{}\t{}",
                        p.id, p.kind, p.status, p.name, p.updated_at
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            Ok(Outcome {
                data: serde_json::to_value(&projects)?,
                page: Some(page),
                human,
            })
        }
        "get" => {
            let id = require_positional(args, "project_id")?;
            let detail = service::get_project(db, principal, &id)?;
            Ok(Outcome {
                human: serde_json::to_string_pretty(&detail)?,
                data: serde_json::to_value(&detail)?,
                page: None,
            })
        }
        "current" => {
            // 本机人类与工作台共享「当前项目」：显式选择/本机 CLI 创建写入的活跃项目优先。
            // 旧数据没有活跃项目、活跃项目已归档/删除时，保留原「最近更新的规划项目」兜底；
            // 注册 Agent 不读取用户的活跃项目，避免越权泄露或劫持其视角。
            if principal.identity == Identity::LocalHuman {
                if let Some(active_id) = local_active_project_id(db)? {
                    if let Ok(project) =
                        crate::commands::project_workspace::workspace_project_get_impl(
                            db, &active_id,
                        )
                    {
                        if project.status != "archived" {
                            let summary = service::project_summary(db, &project)?;
                            let data = serde_json::to_value(&summary)?;
                            return Ok(Outcome {
                                human: format!(
                                    "{} ({}, {})",
                                    summary.name, summary.id, summary.status
                                ),
                                data,
                                page: None,
                            });
                        }
                    }
                }
            }
            let (projects, _) =
                service::list_projects(db, principal, Some("planning"), None, 50, 0)?;
            let pick = projects
                .iter()
                .find(|p| p.status == "in_progress")
                .or_else(|| projects.first());
            match pick {
                Some(p) => {
                    let data = serde_json::to_value(p)?;
                    Ok(Outcome {
                        human: format!("{} ({}, {})", p.name, p.id, p.status),
                        data,
                        page: None,
                    })
                }
                None => Err(AppError::NotFound("没有进行中的规划项目".into())),
            }
        }
        "create" => {
            // 创建是独立能力：project_rw 不等于可新建项目。
            perms::require(db, principal, Capability::ProjectsCreate, "")?;
            let name = take_flag(args, "--name")
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .ok_or_else(|| usage_err("project create 需要 --name"))?;
            let kind = take_flag(args, "--kind").unwrap_or_else(|| "general".into());
            let description = take_flag(args, "--description").unwrap_or_default();
            let goal = take_flag(args, "--goal").unwrap_or_default();
            let target_date = take_flag(args, "--target-date").filter(|v| !v.is_empty());
            let template_id = take_flag(args, "--template").filter(|v| !v.is_empty());
            let root_path = take_flag(args, "--root").filter(|v| !v.is_empty());
            let mode_raw = take_flag(args, "--dir-mode").unwrap_or_default();
            let mode = if mode_raw.trim().is_empty() {
                crate::project_hub::creation::DirectoryMode::default_for(
                    root_path.as_deref().unwrap_or_default(),
                )
            } else {
                crate::project_hub::creation::DirectoryMode::parse(&mode_raw).ok_or_else(
                    || {
                        usage_err(
                            "--dir-mode 允许 metadata_only | attach_existing | create_new",
                        )
                    },
                )?
            };
            // 统一创建门禁（与 MCP/REST 同规则）：目录创建是文件系统副作用，
            // 只能由人类在 UI 明确发起。判定依据是已解析的 principal.identity，
            // 绝不回读环境变量。scope=disabled / 只读 / 缺 projects.create
            // 已由上方 perms::require（统一授权三层）覆盖，不重复造轮子。
            if principal.identity == Identity::RegisteredAgent
                && mode == crate::project_hub::creation::DirectoryMode::CreateNew
            {
                return Err(AppError::Agent(
                    "CLI Agent 不能创建新目录；请改用 metadata_only / attach_existing，目录创建需由人类在 UI（工作台创建弹窗）完成".into(),
                ));
            }
            let client_request_id = take_flag(args, "--request-id").unwrap_or_default();
            let request = crate::project_hub::creation::CreateProjectRequest {
                client_request_id,
                name,
                kind,
                description,
                goal,
                target_date,
                template_id,
                root_path,
                directory_mode: mode,
                dev_project_id: None,
                note: None,
                plan_name: None,
                plan_description: None,
                plan_status: None,
                draft: Default::default(),
                // 只授项目根（CreatorProject）：计划级授权已随 v91 外键迁移废弃。
                agent_access_policy:
                    crate::project_hub::creation::AgentAccessPolicy::CreatorProject,
                principal: match principal.identity {
                    Identity::RegisteredAgent => {
                        crate::project_hub::creation::RequestPrincipal::agent(
                            principal.agent_row_id.as_deref().unwrap_or_default(),
                        )
                    }
                    _ => crate::project_hub::creation::RequestPrincipal::local_human(),
                },
            };
            // Agent 走统一创建用例（scope/能力/创建/自动授权单事务完成）；
            // 本机人类保持原路径（create_new 的目录初始化与失败补偿只在 db 版入口可用）。
            let created = match principal.identity {
                Identity::RegisteredAgent => {
                    crate::agent_access::project_creation::create_for_agent(
                        db,
                        principal.agent_row_id.as_deref().unwrap_or_default(),
                        request,
                    )?
                }
                _ => crate::project_hub::creation::create(db, request)?,
            };
            // 与工作台「创建后自动选中」保持一致：本机人类在 CLI 显式创建成功后，
            // 把新项目记为活跃项目；注册 Agent 的后台创建不改变用户当前项目。
            if principal.identity == Identity::LocalHuman {
                crate::commands::project_workspace::workspace_set_active_project_impl(
                    db,
                    Some(created.project.id.clone()),
                )?;
            }
            let data = serde_json::to_value(&created)?;
            Ok(Outcome {
                human: format!(
                    "已创建 {}（projectId={}, activePlanId={}, 目录={}）",
                    created.project.name,
                    created.project.id,
                    created.active_plan.id,
                    created.provisioning_status
                ),
                data,
                page: None,
            })
        }
        "update" => {
            // 入参兼容计划 ID：先归一到项目根（解析不出 → NotFound）。
            let id = require_positional(args, "project_id")?;
            let root = db
                .with_read(|conn| perms::resolve_project_root(conn, id.trim()))?
                .ok_or_else(|| AppError::NotFound(format!("项目不存在: {id}")))?;
            let patch = crate::project_hub::service::ProjectRootPatch {
                name: take_flag(args, "--name"),
                description: take_flag(args, "--description"),
                goal: take_flag(args, "--goal"),
                lifecycle_status: match take_flag(args, "--status") {
                    Some(raw) => {
                        let status = raw.trim().to_string();
                        if status != "active" && status != "archived" {
                            return Err(usage_err("--status 允许 active | archived"));
                        }
                        Some(status)
                    }
                    None => None,
                },
                // 传了 = 设置（空串按服务层语义清除）；不传 = 保持。
                target_date: take_flag(args, "--target-date").map(Some),
                // 外部写入口必须携带版本令牌：不提供直接拒绝，不允许「不传即跳过检查」。
                expected_project_revision: match take_flag(args, "--base-revision") {
                    Some(raw) => Some(
                        raw.trim()
                            .parse::<i64>()
                            .map_err(|_| usage_err("--base-revision 需要整数"))?,
                    ),
                    None => None,
                },
                ..Default::default()
            };
            // 无项目授权时先返回 FORBIDDEN，避免被缺少参数掩盖。
            perms::require(db, principal, Capability::ProjectsWrite, &root)?;
            if let Some(unexpected) = args.first() {
                return Err(usage_err(&format!("未知参数 {unexpected}")));
            }
            // 外部写入口必须携带版本令牌，且至少一个可写字段。
            if patch.is_empty() {
                return Err(usage_err("project update 需要至少一个字段（--name/--description/--goal/--status/--target-date）"));
            }
            if patch.expected_project_revision.is_none() {
                return Err(usage_err(
                    "project update 需要 --base-revision（项目根 revision，从 project get 读取）",
                ));
            }
            // 统一服务内核（update_project_fields_tx 单事务读→比对→递增），
            // 不自行写 UPDATE SQL。
            let summary = db.with_transaction(|conn| {
                crate::project_hub::service::update_project_fields_tx(conn, &root, patch)?;
                crate::project_hub::service::load_summary(conn, &root)
            })?;
            Ok(Outcome {
                human: format!(
                    "已更新 {}（projectId={}, revision={}）",
                    summary.name, summary.id, summary.revision
                ),
                data: serde_json::to_value(&summary)?,
                page: None,
            })
        }
        other => Err(usage_err(&format!("未知子命令 project {other}"))),
    }
}
