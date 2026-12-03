//! 业务分发与请求 DTO。

use super::*;

pub(crate) async fn dispatch<G>(
    state: &RestState,
    principal: &Principal,
    method: &hyper::Method,
    path: &str,
    query: &HashMap<String, String>,
    body: &[u8],
    guard: &G,
) -> AppResult<(Value, Option<Page>)>
where
    G: store::WriteGuard + Sync,
{
    let db = state.db.as_ref();
    let segments: Vec<&str> = path.trim_matches('/').split('/').collect();
    if segments.first() != Some(&"api") || segments.get(1) != Some(&"v1") {
        return Err(AppError::NotFound(format!("未知路径 {path}")));
    }
    let rest = &segments[2..];
    let m = method.as_str();
    // 仅测试：注入一个「先等待、后写入」的慢路径，验证超时取消不会留下半条数据，
    // 以及超时后的「迟到完成」语义。`delay_ms` 可调，用来构造
    // 「比请求预算长、但比宽限期短」的窗口（后台能在宽限期内写完）。
    // 生产构建中该分支不存在，也不进入路由表/OpenAPI。
    #[cfg(test)]
    if m == "POST" && rest.len() == 2 && rest[0] == "__test" && rest[1] == "slow-create-task" {
        let delay_ms = query
            .get("delay_ms")
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(30_000);
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        let input: service::TaskCreateInput = parse_body(body)?;
        let task = service::create_task_guarded(db, principal, input, guard, "")?;
        return Ok((serde_json::to_value(task)?, None));
    }
    let seg = |i: usize| rest.get(i).copied().unwrap_or("");
    if let Some(result) = super::domain_rest::handle(db, principal, m, rest, query, body, guard) {
        return result;
    }
    match (m, rest) {
        ("GET", ["status"]) => Ok((service::status_snapshot(db, principal)?, None)),
        ("GET", ["manifest"]) => Ok((workspace::manifest(db)?, None)),
        ("GET", ["openapi.json"]) => Ok((openapi(), None)),
        ("GET", ["projects"]) => {
            let (items, page) = service::list_projects(
                db,
                principal,
                query.get("kind").map(String::as_str),
                query.get("q").map(String::as_str),
                q_num(query, "limit", 50),
                q_off(query),
            )?;
            Ok((serde_json::to_value(items)?, Some(page)))
        }
        ("POST", ["projects"]) => {
            // 创建是独立能力；scope=project_rw 不隐含创建权。
            perms::require(db, principal, Capability::ProjectsCreate, "")?;
            let input: RestCreateProject = parse_body(body)?;
            let mode = match input.directory_mode.as_deref().map(str::trim) {
                None | Some("") => crate::project_hub::creation::DirectoryMode::default_for(
                    input.root_path.as_deref().unwrap_or_default(),
                ),
                Some(raw) => crate::project_hub::creation::DirectoryMode::parse(raw)
                    .ok_or_else(|| AppError::Validation(format!("未知的 directoryMode：{raw}")))?,
            };
            if mode == crate::project_hub::creation::DirectoryMode::CreateNew {
                // REST 是 Agent 接口：不代任何客户端创建目录（目录必须由人类在 UI/CLI 明确确认）。
                return Err(AppError::Validation(
                    "REST 不支持 directoryMode=create_new；请由人类在 UI 或 CLI 创建目录".into(),
                ));
            }
            let draft = input.initial_plan.unwrap_or_default();
            let request = crate::project_hub::creation::CreateProjectRequest {
                client_request_id: input.client_request_id.unwrap_or_default(),
                name: input.name,
                kind: input.kind.unwrap_or_else(|| "general".into()),
                description: input.description.unwrap_or_default(),
                goal: input.goal.unwrap_or_default(),
                target_date: input.target_date,
                template_id: input.template_id,
                root_path: input.root_path,
                directory_mode: mode,
                dev_project_id: input.dev_project_id,
                note: input.note,
                plan_name: input.plan_name,
                plan_description: None,
                plan_status: None,
                draft: crate::project_hub::creation::InitialPlanDraft {
                    goals: draft.goals,
                    phases: draft.phases,
                    features: draft.features,
                    tasks: draft.tasks,
                    capabilities: draft.capabilities,
                },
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
            // Agent 走统一创建用例（scope/能力/创建/自动授权单事务完成，
            // 消除「创建已提交、事务外授权失败」的不一致窗口）；其余身份保持原路径。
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
            Ok((serde_json::to_value(&created)?, None))
        }
        ("GET", ["projects", _, "status"]) => {
            let id = seg(1);
            Ok((
                serde_json::to_value(service::project_status(db, principal, id)?)?,
                None,
            ))
        }
        ("GET", ["projects", _]) => {
            let id = seg(1);
            Ok((
                serde_json::to_value(service::get_project(db, principal, id)?)?,
                None,
            ))
        }
        ("PATCH", ["projects", _]) => {
            let id = seg(1);
            // 先解析项目根（入参兼容计划 ID）：统一授权第三层按项目根判定 grant。
            let root = db
                .with_read(|conn| perms::resolve_project_root(conn, id))?
                .ok_or_else(|| AppError::NotFound(format!("项目不存在: {id}")))?;
            // LocalHuman 直接过；RegisteredAgent 需 projects.write 能力 + 项目根 grant。
            perms::require(db, principal, Capability::ProjectsWrite, &root)?;
            let patch: RestPatchProject = parse_body(body)?;
            // 旧客户端兼容：`status` 可能带的是计划执行状态——项目根聚合明确拒绝并指路，
            // 其余值交由服务层枚举校验（不在 REST 层吞掉非法值）。
            let status_lifecycle = match patch.status.as_deref().map(str::trim) {
                None => None,
                Some(s) if crate::commands::planning::PROJECT_STATUSES.contains(&s) => {
                    return Err(AppError::Validation(format!(
                        "项目根不接受计划执行状态（status={s}），请使用 PATCH /api/v1/plans/{{planId}}"
                    )));
                }
                Some(s) => Some(s.to_string()),
            };
            // lifecycleStatus 与 status 同时出现且不一致 → Validation。
            let lifecycle_status = match (&patch.lifecycle_status, &status_lifecycle) {
                (Some(a), Some(b)) if a.trim() != b.as_str() => {
                    return Err(AppError::Validation(format!(
                        "lifecycleStatus({}) 与 status({}) 不一致",
                        a.trim(),
                        b
                    )));
                }
                (Some(a), _) => Some(a.clone()),
                (None, b) => b.clone(),
            };
            // 项目根聚合：返回 ProjectSummary（revision = 根列，与计划 revision 独立）。
            // 外部写入口必须携带 expectedRevision：不传直接 Validation，不允许跳过并发检查。
            let expected = patch.expected_revision.ok_or_else(|| {
                AppError::Validation(
                    "缺少 expectedRevision：项目根更新必须携带读取时获得的项目 revision".into(),
                )
            })?;
            let updated = crate::project_hub::service::update_project(
                db,
                &root,
                crate::project_hub::service::ProjectRootPatch {
                    name: patch.name,
                    kind: patch.kind,
                    description: patch.description,
                    goal: patch.goal,
                    lifecycle_status,
                    target_date: patch.target_date,
                    expected_project_revision: Some(expected),
                },
            )?;
            Ok((serde_json::to_value(updated)?, None))
        }
        ("GET", ["tasks"]) => {
            let filter = crate::commands::tasks::TaskFilter {
                view: query.get("view").cloned(),
                status: query.get("status").cloned(),
                category: query.get("category").cloned(),
                tag: query.get("tag").cloned(),
                priority: query.get("priority").and_then(|v| v.parse().ok()),
                search: query.get("q").or_else(|| query.get("search")).cloned(),
                sort: query.get("sort").cloned(),
                limit: None,
            };
            let limit = q_num(query, "limit", 50);
            let offset = q_off(query);
            let (items, page) = match query.get("project") {
                Some(project) => {
                    service::list_project_tasks(db, principal, project, filter, limit, offset)?
                }
                None => service::list_tasks(db, principal, filter, limit, offset)?,
            };
            Ok((serde_json::to_value(items)?, Some(page)))
        }
        ("POST", ["tasks"]) => {
            let request: CreateTaskBody = parse_body(body)?;
            if request
                .project_id
                .as_deref()
                .is_some_and(|id| id.trim().is_empty())
            {
                return Err(AppError::Validation("project_id 不能为空".into()));
            }
            let task = service::create_task_guarded(
                db,
                principal,
                request.task,
                guard,
                request.project_id.as_deref().unwrap_or(""),
            )?;
            Ok((serde_json::to_value(task)?, None))
        }
        ("POST", ["tasks", task, action @ ("link" | "unlink")]) => {
            let request: TaskProjectBody = parse_body(body)?;
            let link = service::set_project_task_link(
                db,
                principal,
                &request.project_id,
                task,
                *action == "link",
                guard,
            )?;
            Ok((serde_json::to_value(link)?, None))
        }
        ("GET", ["tasks", _]) => {
            let id = seg(1);
            Ok((
                serde_json::to_value(service::fetch_task(db, principal, id)?)?,
                None,
            ))
        }
        ("PATCH", ["tasks", _]) => {
            let id = seg(1);
            let value: Value = parse_body(body)?;
            let base = value
                .get("base_revision")
                .and_then(Value::as_i64)
                .or_else(|| query.get("base_revision").and_then(|v| v.parse().ok()));
            let patch: service::TaskPatch = serde_json::from_value(value)
                .map_err(|e| AppError::Validation(format!("请求体字段非法: {e}")))?;
            Ok((
                serde_json::to_value(service::update_task_guarded(
                    db, principal, id, patch, base, guard,
                )?)?,
                None,
            ))
        }
        ("POST", ["tasks", _, "complete"]) => {
            let id = seg(1);
            let base = query.get("base_revision").and_then(|v| v.parse().ok());
            Ok((
                serde_json::to_value(service::complete_task_guarded(
                    db, principal, id, base, guard,
                )?)?,
                None,
            ))
        }
        ("GET", ["plans", "current"]) => Ok((
            serde_json::to_value(service::current_plan(db, principal)?)?,
            None,
        )),
        ("GET", ["plans"]) => {
            let project = query.get("project").map(String::as_str);
            let (items, page) = service::list_plans(
                db,
                principal,
                project,
                q_num(query, "limit", 50),
                q_off(query),
            )?;
            Ok((serde_json::to_value(items)?, Some(page)))
        }
        ("GET", ["plans", _]) => {
            let id = seg(1);
            Ok((
                serde_json::to_value(service::get_plan(db, principal, id)?)?,
                None,
            ))
        }
        ("PATCH", ["plans", _]) => {
            let id = seg(1);
            // 身份语义严格：/plans/{planId} 只接受计划 ID，项目根 ID → Validation。
            // （项目根到 active 计划请用 GET /api/v1/plans/current 或 GET /api/v1/projects/{id}。）
            match db.with_read(|conn| crate::project_hub::service::resolve_project_ref(conn, id))? {
                Some(crate::project_hub::service::ProjectRef::Project(_)) => {
                    return Err(AppError::Validation(format!(
                        "{id} 是项目根 ID，不是计划；请使用 GET /api/v1/projects/{id} 读取项目根，或 GET /api/v1/plans/current 读取当前计划"
                    )));
                }
                Some(crate::project_hub::service::ProjectRef::Plan { project_id, .. }) => {
                    // 授权锚定项目根。
                    perms::require(db, principal, Capability::ProjectsWrite, &project_id.0)?;
                }
                None => return Err(AppError::NotFound(format!("计划不存在: {id}"))),
            }
            let patch: RestPatchPlan = parse_body(body)?;
            let expected = patch.expected_revision.ok_or_else(|| {
                AppError::Validation(
                    "缺少 expectedRevision：计划更新必须携带读取时获得的计划 revision".into(),
                )
            })?;
            // 计划聚合：只改执行状态/排序；项目根与镜像列不在本入口职责内。
            let updated = db.with_transaction(|conn| {
                crate::commands::planning::update_plan_tx(
                    conn,
                    id,
                    crate::commands::planning::PlanPatch {
                        execution_status: patch.status,
                        sort_order: patch.sort_order,
                        expected_plan_revision: Some(expected),
                    },
                )
            })?;
            Ok((serde_json::to_value(updated)?, None))
        }
        ("GET", ["knowledge", "search"]) => {
            let q = query.get("q").cloned().unwrap_or_default();
            if q.trim().is_empty() {
                return Err(AppError::Validation("缺少 q 查询参数".into()));
            }
            let kb_ids: Vec<String> = query.get("kb").map(|v| vec![v.clone()]).unwrap_or_default();
            let (items, page) = service::search_knowledge(
                db,
                principal,
                &q,
                &kb_ids,
                q_num(query, "limit", 20),
                q_off(query),
            )?;
            Ok((serde_json::to_value(items)?, Some(page)))
        }
        ("GET", ["knowledge", _]) => {
            let id = seg(1);
            Ok((
                serde_json::to_value(service::get_knowledge(db, principal, id)?)?,
                None,
            ))
        }
        ("POST", ["knowledge"]) => {
            let doc = service::create_knowledge_guarded(db, principal, parse_body(body)?, guard)?;
            Ok((serde_json::to_value(doc)?, None))
        }
        ("PATCH", ["knowledge", _]) => {
            let id = seg(1);
            let patch: service::KnowledgePatch = parse_body(body)?;
            let base = query.get("base_revision").and_then(|v| v.parse().ok());
            Ok((
                serde_json::to_value(service::update_knowledge_guarded(
                    db, principal, id, patch, base, guard,
                )?)?,
                None,
            ))
        }
        ("GET", ["decisions"]) => {
            let project = query.get("project").map(String::as_str);
            let status = query.get("status").map(String::as_str);
            let (items, page) = service::list_decisions_authorized(
                db,
                principal,
                project,
                status,
                q_num(query, "limit", 50),
                q_off(query),
            )?;
            Ok((serde_json::to_value(items)?, Some(page)))
        }
        ("POST", ["decisions"]) => {
            perms::require(db, principal, Capability::DecisionsWrite, "")?;
            let created = store::create_decision_guarded(db, principal, parse_body(body)?, guard)?;
            Ok((serde_json::to_value(created)?, None))
        }
        ("GET", ["decisions", _]) => {
            let id = seg(1);
            Ok((
                serde_json::to_value(service::get_decision_authorized(db, principal, id)?)?,
                None,
            ))
        }
        ("GET", ["context"]) => {
            let format = query.get("format");
            let req = context::ContextRequest {
                task: query.get("task").cloned(),
                task_id: query.get("task_id").cloned(),
                project_id: query.get("project").cloned(),
                budget_tokens: query.get("budget").and_then(|v| v.parse().ok()),
                format: format.cloned(),
                ..Default::default()
            };
            let ctx = context::build(db, principal, req)?;
            Ok((context::response(&ctx, format.map(String::as_str))?, None))
        }
        ("GET", ["context", "search"]) => {
            let q = query.get("q").cloned().unwrap_or_default();
            let items = context::recent(db, principal, q_num(query, "limit", 20))?;
            let keywords: Vec<String> = q.split_whitespace().map(str::to_string).collect();
            let filtered: Vec<_> = items
                .into_iter()
                .filter(|i| {
                    let hay = format!("{} {}", i.title, i.summary).to_lowercase();
                    keywords.iter().any(|k| hay.contains(&k.to_lowercase()))
                })
                .collect();
            Ok((serde_json::to_value(filtered)?, None))
        }
        ("GET", ["agents", "handoffs"]) => {
            let (items, page) = handoff::list_handoffs(
                db,
                principal,
                query.get("status").map(String::as_str),
                query.get("project").map(String::as_str),
                q_num(query, "limit", 50),
                q_off(query),
            )?;
            Ok((serde_json::to_value(items)?, Some(page)))
        }
        ("POST", ["agents", "handoffs"]) => {
            let created = handoff::create_handoff_guarded(db, principal, parse_body(body)?, guard)?;
            Ok((serde_json::to_value(created)?, None))
        }
        ("GET", ["agents", "handoffs", _]) => {
            let id = seg(1);
            Ok((
                serde_json::to_value(handoff::get_handoff(db, principal, id)?)?,
                None,
            ))
        }
        ("POST", ["agents", "handoffs", _, "accept"]) => {
            let id = seg(1);
            let base = query
                .get("base_revision")
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| AppError::Validation("需要 base_revision 查询参数".into()))?;
            Ok((
                serde_json::to_value(handoff::accept_handoff(db, principal, id, base)?)?,
                None,
            ))
        }
        ("POST", ["agents", "handoffs", _, "reject"]) => {
            let id = seg(1);
            let base = query
                .get("base_revision")
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| AppError::Validation("需要 base_revision 查询参数".into()))?;
            let reason = serde_json::from_slice::<Value>(body)
                .ok()
                .and_then(|v| v.get("reason").and_then(|r| r.as_str()).map(str::to_string))
                .unwrap_or_default();
            Ok((
                serde_json::to_value(handoff::reject_handoff(db, principal, id, base, &reason)?)?,
                None,
            ))
        }
        ("POST", ["agents", "handoffs", _, "complete"]) => {
            let id = seg(1);
            let base = query
                .get("base_revision")
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| AppError::Validation("需要 base_revision 查询参数".into()))?;
            Ok((
                serde_json::to_value(handoff::complete_handoff(db, principal, id, base)?)?,
                None,
            ))
        }
        ("GET", ["agents", "reports"]) => {
            let (items, page) = handoff::list_reports(
                db,
                principal,
                query.get("agent").map(String::as_str),
                query.get("handoff").map(String::as_str),
                q_num(query, "limit", 50),
                q_off(query),
            )?;
            Ok((serde_json::to_value(items)?, Some(page)))
        }
        ("POST", ["agents", "reports"]) => {
            let out = handoff::create_report_guarded(db, principal, parse_body(body)?, guard)?;
            Ok((serde_json::to_value(out)?, None))
        }
        ("GET", ["agents", "activity"]) => {
            let activity_query = store::ActivityQuery {
                agent_id: query.get("agent").cloned(),
                interface: query.get("interface").cloned(),
                since: query.get("since").cloned(),
                limit: q_num(query, "limit", 50),
                offset: q_off(query),
            };
            let (items, page) = service::list_activity_authorized(db, principal, &activity_query)?;
            Ok((serde_json::to_value(items)?, Some(page)))
        }
        ("GET", ["sync", "status"]) => {
            perms::require(db, principal, Capability::ProjectsRead, "")?;
            Ok((serde_json::to_value(file_sync::status(db)?)?, None))
        }
        ("GET", ["sync", "conflicts"]) => {
            // 先授权再查询：未通过 ProjectsRead 时不得先取数据再过滤。
            perms::require(db, principal, Capability::ProjectsRead, "")?;
            Ok((serde_json::to_value(file_sync::list_conflicts(db)?)?, None))
        }
        ("POST", ["sync", "conflicts", _, "resolve"]) => {
            let id = seg(1);
            let resolution = serde_json::from_slice::<Value>(body)
                .ok()
                .and_then(|v| {
                    v.get("resolution")
                        .and_then(|r| r.as_str())
                        .map(str::to_string)
                })
                .or_else(|| query.get("resolution").cloned())
                .ok_or_else(|| AppError::Validation("需要 resolution: db|file|dismiss".into()))?;
            Ok((
                serde_json::to_value(file_sync::resolve_conflict(db, principal, id, &resolution)?)?,
                None,
            ))
        }
        ("POST", ["sync", "scan"]) => {
            let row = workspace::active(db)?
                .ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
            // 调用者身份原样传入：REST 都是已认证 Agent，会被扫描入口拒绝。
            // 文件导入只能由本机用户/后台监听触发，避免「Agent 授权自己」。
            Ok((
                serde_json::to_value(file_sync::scan(db, principal, &row)?)?,
                None,
            ))
        }
        _ => Err(AppError::NotFound(format!("未知路由 {method} {path}"))),
    }
}

pub(crate) fn development_item_request_body(method: &str, path: &str) -> Option<Value> {
    let update = match (method, path) {
        ("POST", "/api/v1/projects/{id}/development/items") => false,
        ("PUT", "/api/v1/projects/{id}/development/items/{itemId}") => true,
        _ => return None,
    };
    let mut properties = json!({
        "title": {
            "type": "string",
            "maxLength": 240,
            "description": "更新时省略则保持原值"
        },
        "stage": {
            "type": "string",
            "nullable": true,
            "maxLength": 64,
            "description": "省略保持原值；显式 null 清空阶段"
        },
        "status": {
            "type": "string",
            "enum": ["todo", "doing", "blocked", "done", "archived"]
        },
        "sort_order": {
            "type": "integer",
            "minimum": -1_000_000,
            "maximum": 1_000_000
        },
        "metadata_json": {
            "type": "string",
            "nullable": true,
            "maxLength": 65_536,
            "description": "合法 JSON 字符串；省略保持原值，显式 null 重置"
        },
        "parent_id": {
            "type": "string",
            "nullable": true,
            "description": "必须属于当前项目；省略保持原值，显式 null 解除父级"
        }
    });
    if update {
        properties["id"] = json!({
            "type": "string",
            "description": "必须与路径 itemId 一致"
        });
        properties["expected_revision"] = json!({
            "type": "integer",
            "minimum": 0,
            "description": "事项当前有效 revision；不匹配返回版本冲突"
        });
    }
    let required = if update {
        json!(["id", "expected_revision"])
    } else {
        json!(["title"])
    };
    Some(json!({
        "required": true,
        "content": {
            "application/json": {
                "schema": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": properties,
                    "required": required
                }
            }
        }
    }))
}
