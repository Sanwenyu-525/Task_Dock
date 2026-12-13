use super::*;

/// 工具定义（tools/list 暴露；`write` 决定审计/幂等策略与授权层级）。
pub struct ToolDef {
    pub name: &'static str,
    pub description: &'static str,
    pub input_schema: Value,
    pub write: bool,
}

pub struct ToolCtx {
    pub db: std::sync::Arc<Db>,
    pub agent: McpAgentRow,
    pub emit: crate::mcp::ChangeEmitter,
}

/// 授权失败（→ JSON-RPC -32002，审计 authz=0）；其余业务失败（→ isError result）。
#[derive(Debug)]
pub enum ToolError {
    Authz(String),
    Failed(AppError),
}

impl From<AppError> for ToolError {
    fn from(e: AppError) -> Self {
        ToolError::Failed(e)
    }
}

pub fn schema(props: Value, required: &[&str]) -> Value {
    let mut s = json!({ "type": "object", "properties": props, "additionalProperties": false });
    if !required.is_empty() {
        s["required"] = json!(required);
    }
    s
}

pub fn request_id_prop() -> Value {
    json!({ "type": "string", "maxLength": 128, "description":
        "可选幂等键：客户端重试同一写操作时传相同值，将返回原结果而不重复执行" })
}

pub fn expected_revision_prop() -> Value {
    json!({ "type": "integer", "description":
        "必须：乐观并发版本。传入读取结果中的 revision；不匹配返回冲突与当前 revision" })
}

pub fn tool_defs() -> &'static [ToolDef] {
    static DEFS: std::sync::OnceLock<Vec<ToolDef>> = std::sync::OnceLock::new();
    DEFS.get_or_init(|| {
        let mut defs = vec![
        ToolDef {
            name: "taskdock_list_projects",
            description: "列出 Task Dock 规划中心的用户项目（项目根读模型）。需要 projects.read（全局或项目级），且只返回已持有项目 Grant 的项目根；readonly 与 project_rw 一致。身份约定：projectId=id=项目根 workspace_projects.id；planId=计划 planning_projects.id。每行含 projectId/name/kind/lifecycleStatus(active|archived)/revision(项目根并发版本)/activePlanId/planCount(全部计划，含归档)。不含 Task Dock 内置路线图。",
            input_schema: schema(
                json!({
                    "include_archived": { "type": "boolean", "description": "是否包含 archived 生命周期项目，默认包含" },
                }),
                &[],
            ),
            write: false,
        },
        ToolDef {
            name: "taskdock_get_project",
            description: "读取项目根详情。身份约定：projectId=项目根 workspace_projects.id；planId=计划 planning_projects.id。project_id 接受项目根或旧计划 ID（内部解析为根）。返回根字段（lifecycleStatus=active|archived、revision=项目根并发版本、activePlanId）与全部计划 plans（元素含 planId/projectId/status=执行状态/revision=计划并发版本）。项目根并发令牌用根 revision。",
            input_schema: schema(
                json!({
                    "project_id": { "type": "string", "description": "项目根 ID；也接受旧计划 ID，内部解析为根" },
                }),
                &["project_id"],
            ),
            write: false,
        },
        ToolDef {
            name: "taskdock_get_plan",
            description: "读取计划摘要。身份约定：planId=计划 planning_projects.id；projectId=所属项目根 workspace_projects.id。返回 planId/projectId/name/status=执行状态(planning|in_progress|paused|completed)/revision=计划并发版本/isActive/archived。传项目根 ID 会被拒绝并提示改用 taskdock_get_project。",
            input_schema: schema(
                json!({
                    "plan_id": { "type": "string", "description": "计划 planning_projects.id（不接受项目根 ID）" },
                }),
                &["plan_id"],
            ),
            write: false,
        },
        ToolDef {
            name: "taskdock_list_features",
            description: "列出项目下全部功能（含步骤与 revision）。",
            input_schema: schema(
                json!({ "project_id": { "type": "string" } }),
                &["project_id"],
            ),
            write: false,
        },
        ToolDef {
            name: "taskdock_get_feature",
            description: "读取单个功能详情（含步骤、验收标准与 Agent 会话关联）。",
            input_schema: schema(
                json!({ "feature_id": { "type": "string" } }),
                &["feature_id"],
            ),
            write: false,
        },
        ToolDef {
            name: "taskdock_list_steps",
            description: "列出功能下的开发步骤。",
            input_schema: schema(
                json!({ "feature_id": { "type": "string" } }),
                &["feature_id"],
            ),
            write: false,
        },
        ToolDef {
            name: "taskdock_list_milestones",
            description: "列出项目下的里程碑（里程碑只能由用户在 Task Dock 内管理）。",
            input_schema: schema(
                json!({ "project_id": { "type": "string" } }),
                &["project_id"],
            ),
            write: false,
        },
        ToolDef {
            name: "taskdock_get_progress",
            description: "读取进度：传 project_id 返回项目统计（按功能状态）；传 feature_id 返回功能步骤完成计数。",
            input_schema: schema(
                json!({
                    "project_id": { "type": "string" },
                    "feature_id": { "type": "string" },
                }),
                &[],
            ),
            write: false,
        },
        ToolDef {
            name: "taskdock_get_agent_links",
            description: "查询功能与 Agent 会话的关联记录（可按项目/功能/来源/会话过滤）。",
            input_schema: schema(
                json!({
                    "project_id": { "type": "string" },
                    "feature_id": { "type": "string" },
                    "agent_source": { "type": "string" },
                    "session_id": { "type": "string" },
                }),
                &[],
            ),
            write: false,
        },
        ToolDef {
            name: "taskdock_create_project",
            description: "创建项目（需要 projects.create 能力 + scope=project_rw）。返回 canonical projectId 与 activePlanId；只自动授予本 Agent 刚创建的项目，不扩大为全局权限。",
            input_schema: schema(
                json!({
                    "name": { "type": "string", "maxLength": 120 },
                    "kind": { "type": "string", "description": "项目类型：general/novel/game/ai_comic/development（默认 general）" },
                    "description": { "type": "string", "maxLength": 4000 },
                    "goal": { "type": "string", "maxLength": 2000 },
                    "template_id": { "type": "string", "description": "模板 ID（只登记，不展开）" },
                    "root_path": { "type": "string", "description": "已有工作目录（绝对路径）；不存在时登记为离线，不会创建目录" },
                    "target_date": { "type": "string", "description": DATE_DESC },
                    "requestId": request_id_prop(),
                }),
                &["name"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_update_project",
            description: "更新项目根聚合（名称/类型/描述/目标/日期/生命周期 active|archived）。身份约定：projectId=项目根 workspace_projects.id；planId=计划 planning_projects.id。expected_revision 是项目根 revision（不是计划 revision）。计划执行状态（planning/in_progress/paused/completed）请改用 taskdock_update_plan。归档项目不影响计划执行状态。",
            input_schema: schema(
                json!({
                    "project_id": { "type": "string", "description": "项目根 ID；也接受旧计划 ID，内部解析为根" },
                    "expected_revision": { "type": "integer", "description":
                        "必须：项目根乐观并发版本。传入读取结果中的根 revision；不匹配返回冲突与当前 revision" },
                    "name": { "type": "string", "maxLength": 120 },
                    "kind": { "type": "string", "description": "项目类型：general/novel/game/ai_comic/development" },
                    "description": { "type": "string", "maxLength": 4000 },
                    "goal": { "type": "string", "maxLength": 2000 },
                    "lifecycle_status": { "type": "string", "enum": ["active", "archived"],
                        "description": "项目生命周期；归档/恢复只改项目根，不改计划执行状态" },
                    "status": { "type": "string",
                        "description": "旧字段兼容：active/archived 等价 lifecycle_status；planning/in_progress/paused/completed 会被拒绝并提示改用 taskdock_update_plan" },
                    "target_date": { "type": ["string", "null"], "description": DATE_DESC },
                    "requestId": request_id_prop(),
                }),
                &["project_id", "expected_revision"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_close_project",
            description: "前置检查通过后归档项目。先用 taskdock_get_project_closeout 获取阻塞项计数和项目版本。检查与归档在同一事务。",
            input_schema: schema(json!({
                "project_id": { "type": "string" },
                "expected_revision": { "type": "integer" },
                "requestId": { "type": "string" }
            }), &["project_id", "expected_revision"]),
            write: true,
        },
        ToolDef {
            name: "taskdock_update_plan",
            description: "更新计划聚合（只含计划自身字段：执行状态 planning|in_progress|paused|completed、排序）。身份约定：planId=计划 planning_projects.id（不接受项目根 ID）；projectId=所属项目根 workspace_projects.id。expected_revision 是计划 revision（不是项目根 revision）。名称/描述/目标日期属于项目根，请用 taskdock_update_project。",
            input_schema: schema(
                json!({
                    "plan_id": { "type": "string", "description": "计划 planning_projects.id（不接受项目根 ID）" },
                    "expected_revision": { "type": "integer", "description":
                        "必须：计划乐观并发版本。传入读取结果中的计划 revision；不匹配返回冲突与当前 revision" },
                    "status": { "type": "string", "enum": ["planning", "in_progress", "paused", "completed"],
                        "description": "计划执行状态；项目生命周期（active|archived）请用 taskdock_update_project" },
                    "sort_order": { "type": "integer" },
                    "requestId": request_id_prop(),
                }),
                &["plan_id", "expected_revision"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_create_plan",
            description: "为授权项目新增非当前计划。项目名称等元数据沿用项目根。可传 requestId 去重。",
            input_schema: schema(json!({
                "project_id": { "type": "string" },
                "requestId": { "type": "string" }
            }), &["project_id"]),
            write: true,
        },
        ToolDef {
            name: "taskdock_set_plan_lifecycle",
            description: "激活、归档或恢复单个计划。期望版本分别来自计划和项目根。归档当前计划时需要可用继任计划。",
            input_schema: schema(json!({
                "plan_id": { "type": "string" },
                "action": { "type": "string", "enum": ["activate", "archive", "restore"] },
                "expected_revision": { "type": "integer" },
                "expected_project_revision": { "type": "integer" },
                "requestId": { "type": "string" }
            }), &["plan_id", "action", "expected_revision", "expected_project_revision"]),
            write: true,
        },
        ToolDef {
            name: "taskdock_save_milestone",
            description: "为计划新建或编辑里程碑。新建需 name，编辑需 milestone_id 和 expected_revision。可传 requestId 去重。",
            input_schema: schema(json!({
                "plan_id": { "type": "string" },
                "milestone_id": { "type": "string" },
                "expected_revision": { "type": "integer" },
                "name": { "type": "string" },
                "description": { "type": "string" },
                "target_date": { "type": ["string", "null"] },
                "sort_order": { "type": "integer", "description": "仅编辑时使用" },
                "requestId": { "type": "string" }
            }), &["plan_id"]),
            write: true,
        },
        ToolDef {
            name: "taskdock_create_feature",
            description: "在项目中创建功能（含验收标准）。需要项目授权。",
            input_schema: schema(
                json!({
                    "project_id": { "type": "string" },
                    "title": { "type": "string", "maxLength": 200 },
                    "description": { "type": "string", "maxLength": 2000 },
                    "acceptance_criteria": { "type": "string", "maxLength": 4000 },
                    "priority": { "type": "string", "enum": ["P0", "P1", "P2"] },
                    "milestone_id": { "type": "string" },
                    "target_date": { "type": "string", "description": DATE_DESC },
                    "requestId": request_id_prop(),
                }),
                &["project_id", "title"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_update_feature",
            description: "更新功能（标题/描述/验收标准/状态/优先级/里程碑/目标日期）。需要项目授权与 expected_revision。不允许置 status='completed'（验收完成由用户判定）。",
            input_schema: schema(
                json!({
                    "feature_id": { "type": "string" },
                    "expected_revision": expected_revision_prop(),
                    "title": { "type": "string", "maxLength": 200 },
                    "description": { "type": "string", "maxLength": 2000 },
                    "acceptance_criteria": { "type": "string", "maxLength": 4000 },
                    "status": { "type": "string", "enum": ["planned", "in_progress", "review", "blocked", "paused"],
                                "description": "completed 由用户专属，Agent 不可设置" },
                    "priority": { "type": "string", "enum": ["P0", "P1", "P2"] },
                    "milestone_id": { "type": ["string", "null"] },
                    "target_date": { "type": ["string", "null"], "description": DATE_DESC },
                    "requestId": request_id_prop(),
                }),
                &["feature_id", "expected_revision"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_add_step",
            description: "为功能追加开发步骤。需要项目授权与功能 expected_revision。",
            input_schema: schema(
                json!({
                    "feature_id": { "type": "string" },
                    "title": { "type": "string", "maxLength": 200 },
                    "expected_revision": expected_revision_prop(),
                    "requestId": request_id_prop(),
                }),
                &["feature_id", "title", "expected_revision"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_update_step",
            description: "更新开发步骤（改标题/勾选完成/重开）。需要项目授权与功能 expected_revision。",
            input_schema: schema(
                json!({
                    "step_id": { "type": "string" },
                    "expected_revision": expected_revision_prop(),
                    "title": { "type": "string", "maxLength": 200 },
                    "done": { "type": "boolean" },
                    "requestId": request_id_prop(),
                }),
                &["step_id", "expected_revision"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_add_progress_note",
            description: "向项目/功能追加一条开发日志（activity note）。追加型操作，不要求 expected_revision。",
            input_schema: schema(
                json!({
                    "project_id": { "type": "string" },
                    "message": { "type": "string", "maxLength": 2000 },
                    "feature_id": { "type": "string" },
                    "requestId": request_id_prop(),
                }),
                &["project_id", "message"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_link_agent_session",
            description: "把本 Agent 的会话与功能关联（记录 agent_source + session_id），用于规划面板展示协作关系。",
            input_schema: schema(
                json!({
                    "feature_id": { "type": "string" },
                    "agent_source": { "type": "string", "maxLength": 64, "description": "来源标识，如 claude-code / codex" },
                    "session_id": { "type": "string", "maxLength": 256 },
                }),
                &["feature_id", "agent_source", "session_id"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_unlink_agent_session",
            description: "解除功能与 Agent 会话的关联（标记 unlinked，保留历史）。",
            input_schema: schema(
                json!({
                    "feature_id": { "type": "string" },
                    "agent_source": { "type": "string", "maxLength": 64 },
                    "session_id": { "type": "string", "maxLength": 256 },
                }),
                &["feature_id", "agent_source", "session_id"],
            ),
            write: true,
        },
        ToolDef {
            name: "taskdock_submit_for_review",
            description: "把功能提交验收：只能将 status 置为 'review'（从 completed 提交会被拒绝）。需要项目授权与 expected_revision。",
            input_schema: schema(
                json!({
                    "feature_id": { "type": "string" },
                    "expected_revision": expected_revision_prop(),
                    "note": { "type": "string", "maxLength": 2000, "description": "可选：随提交附带的说明，写入进度历史" },
                    "requestId": request_id_prop(),
                }),
                &["feature_id", "expected_revision"],
            ),
            write: true,
        },
        ];
        defs.extend(crate::mcp::task_tools::defs());
        defs.extend(crate::mcp::note_tools::defs());
        defs.extend(crate::mcp::workflow_tools::defs());
        defs.extend(crate::mcp::workspace_tools::defs());
        defs.extend(crate::mcp::knowledge_tools::defs());
        defs.extend(crate::mcp::capability_tools::defs());
        // Agent 共享工作空间（v76）：项目状态/计划/知识写/决策/上下文/交接/报告/检索。
        defs.extend(crate::agent_access::mcp_tools::definitions_for_registry());
        // 专业领域（架构文档 §8.2）：工具静态注册，能力按 projectId 动态返回。
        defs.extend(crate::agent_access::domain_mcp::definitions_for_registry());
        // 协作中心（v77）：项目上下文/需求/Bug/方案/可视化/原型。
        defs.extend(crate::collab::mcp_tools::definitions_for_registry());
        defs
    })
    .as_slice()
}

pub fn arg_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(|v| v.as_str())
}

pub fn require_str(args: &Value, key: &str) -> Result<String, ToolError> {
    let v = arg_str(args, key)
        .ok_or_else(|| ToolError::Failed(AppError::Validation(format!("缺少参数 {key}"))))?;
    let v = v.trim();
    if v.is_empty() {
        return Err(ToolError::Failed(AppError::Validation(format!(
            "参数 {key} 不能为空"
        ))));
    }
    Ok(v.to_string())
}

pub fn require_revision(args: &Value) -> Result<i64, ToolError> {
    args.get("expected_revision")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| {
            ToolError::Failed(AppError::Validation(
                "写操作必须提供 expected_revision（当前实体 revision，见读取结果；防止并发覆盖）"
                    .into(),
            ))
        })
}

/// 写工具幂等键：客户端显式传 requestId；缺失/非法按空处理（不做幂等）。
/// 工具调用一开始就能确定的资源目标 `(kind, id, project_id)`。
///
/// 必须在**调用前**绑定：失败/冲突的操作不会走到「用返回值绑定真实 ID」那一步，
/// 若此时资源为空，UI 就无法把冲突显示到对应行上。创建类工具没有 ID，留空等提交后绑定。
pub fn operation_target(tool: &str, args: &Value) -> (String, String, String) {
    if tool == crate::collab::mcp_tools::lifecycle::ADD_LINK {
        return ("issue".into(), arg_str(args,"issue_id").unwrap_or("").into(),
            arg_str(args,"workspace_project_id").unwrap_or("").into());
    }
    use crate::collab::mcp_tools::visual_writes;
    if visual_writes::is_owned(tool) {
        return (
            if visual_writes::is_link(tool) { "visual_link" } else { "visual" }.into(),
            arg_str(args, "link_id").unwrap_or("").into(),
            arg_str(args, "workspace_project_id").unwrap_or("").into(),
        );
    }
    if tool == "taskdock_collab_create_visual_from_template" {
        return (
            "visual".into(),
            String::new(),
            arg_str(args, "workspace_project_id").unwrap_or("").into(),
        );
    }
    let pick = |keys: &[&str]| {
        keys.iter()
            .find_map(|key| args.get(*key).and_then(|v| v.as_str()).map(str::trim))
            .filter(|v| !v.is_empty())
            .unwrap_or("")
            .to_string()
    };
    let kind = if tool == "taskdock_update_plan" {
        // 计划聚合写：资源是计划，项目根只作为归属字段。
        // （resource_kind_for_tool 按名字含 "task" 会把它误判为任务。）
        "plan"
    } else if let Some(operation) = crate::agent_access::domain_mcp::write_operation(tool) {
        operation.resource_kind
    } else {
        crate::agent_access::operations::resource_kind_for_tool(tool)
    }
    .to_string();
    let id = match kind.as_str() {
        "task" | "task_link" => pick(&["task_id"]),
        "feature" => pick(&["feature_id"]),
        "step" => pick(&["step_id"]),
        "milestone" => pick(&["milestone_id"]),
        "project" => pick(&["project_id", "plan_id"]),
        "plan" => pick(&["plan_id"]),
        "note" => pick(&["note_id"]),
        "knowledge" => pick(&["document_id", "doc_id"]),
        "novel.chapter" => pick(&["chapter_id"]),
        "comic.media_version" => pick(&["media_id"]),
        "general.milestone" | "general.material" | "game.asset" | "game.facts" => args["input"]
            ["id"]
            .as_str()
            .unwrap_or("")
            .trim()
            .to_string(),
        "development.item" => args["input"]["id"]
            .as_str()
            .unwrap_or("")
            .trim()
            .to_string(),
        _ => String::new(),
    };
    let project = pick(&["project_id"]);
    (kind, id, project)
}

pub fn request_id_of(args: &Value) -> String {
    args.get("requestId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 128)
        .unwrap_or("")
        .to_string()
}

pub fn reject_bad_enum(
    args: &Value,
    key: &str,
    allowed: &[&str],
    what: &str,
) -> Result<(), ToolError> {
    if let Some(v) = arg_str(args, key) {
        if !allowed.contains(&v) {
            return Err(ToolError::Failed(AppError::Validation(format!(
                "非法{what}: {v}"
            ))));
        }
    }
    Ok(())
}

pub fn ensure_can_read(agent: &McpAgentRow) -> Result<(), ToolError> {
    if agent.scope.can_read() {
        Ok(())
    } else {
        Err(ToolError::Authz(format!(
            "scope={} 不允许调用读工具（需要 readonly 或 project_rw）",
            agent.scope.as_str()
        )))
    }
}

/// 读取项目私有数据必须同时满足：scope 可读 + `projects.read` + 项目 Grant。
/// `readonly` 只限制写，不再构成跨项目读取例外（与 `ensure_project_grant` 同一语义）。
pub fn ensure_can_read_project(ctx: &ToolCtx, project_id: &str) -> Result<(), ToolError> {
    ensure_can_read(&ctx.agent)?;
    ctx.db
        .with_conn(|conn| {
            crate::agent_access::permissions::ensure_project_grant(
                conn,
                &ctx.agent.row_id,
                project_id,
                ctx.agent.scope,
            )
        })
        .map_err(map_grant_denial)?;
    Ok(())
}

/// 统一授权判定（ensure_project_grant）的错误映射：拒绝语义（Agent 错误）
/// 保持 MCP 的 FORBIDDEN（ToolError::Authz），其余按业务失败处理。
pub fn map_grant_denial(error: AppError) -> ToolError {
    match error {
        AppError::Agent(message) => ToolError::Authz(message),
        other => ToolError::Failed(other),
    }
}

/// 项目根元数据写需要 `projects.write` 能力（全局或按项目根授权均可）。
pub fn ensure_projects_write(
    ctx: &ToolCtx,
    conn: &rusqlite::Connection,
    root: &str,
) -> Result<(), ToolError> {
    let ok = crate::mcp::permissions::has(
        conn,
        &ctx.agent.row_id,
        crate::mcp::permissions::Capability::ProjectsWrite,
        root,
    )?;
    if ok {
        Ok(())
    } else {
        Err(ToolError::Authz(
            "权限不足：需要 projects.write。请在 Task Dock「能力中心 → Agent 接入」中显式授予"
                .into(),
        ))
    }
}

/// 是否至少持有一次某能力的授权（全局或任意资源级）。
/// 用于区分「没有能力」与「有能力但当前没有可读项目」：前者拒绝，后者返回空列表。
pub fn has_any_capability(
    ctx: &ToolCtx,
    capability: crate::mcp::permissions::Capability,
) -> AppResult<bool> {
    ctx.db.with_read(|conn| {
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM mcp_agent_capabilities
             WHERE agent_row_id=?1 AND capability=?2",
            rusqlite::params![ctx.agent.row_id, capability.as_str()],
            |r| r.get(0),
        )?;
        Ok(n > 0)
    })
}

/// 写授权：scope=project_rw 且持有该项目 grant；不满足返回 Authz。
///
/// 返回解析出的项目根 ID（入参兼容计划 ID，授权键是项目根），
/// 供调用方继续做能力级校验（如 `projects.write`）。
pub fn ensure_grant(
    ctx: &ToolCtx,
    conn: &rusqlite::Connection,
    project_id: &str,
) -> Result<String, ToolError> {
    if !ctx.agent.scope.can_write() {
        return Err(ToolError::Authz(format!(
            "scope={} 不允许写操作（需要 project_rw）",
            ctx.agent.scope.as_str()
        )));
    }
    // 统一判定：先解析项目根再查 grant（与 agent_access 三层授权共用一套语义）。
    crate::agent_access::permissions::ensure_project_grant(
        conn,
        &ctx.agent.row_id,
        project_id,
        ctx.agent.scope,
    )
    .map_err(map_grant_denial)
}

/// 同一 write 事务中用于重放的权限校验，不执行任何业务副作用。
pub fn authorize_replay(
    ctx: &ToolCtx,
    conn: &rusqlite::Connection,
    name: &str,
    args: &Value,
    replay: &audit::Replay,
) -> Result<(), ToolError> {
    if !ctx.agent.scope.can_write() {
        return Err(ToolError::Authz(format!(
            "scope={} 不允许重放写操作（需要 project_rw）",
            ctx.agent.scope.as_str()
        )));
    }
    // 资源扩展写工具：重放时按当前能力重新校验，不信任旧审计结论。
    if crate::mcp::task_tools::authorize_replay(ctx, conn, name, args)? {
        return Ok(());
    }
    if crate::mcp::note_tools::authorize_replay(ctx, conn, name, args)? {
        return Ok(());
    }
    if let Some(operation) = crate::agent_access::domain_mcp::write_operation(name) {
        let principal = Principal::agent(
            ctx.agent.row_id.clone(),
            ctx.agent.agent_id.clone(),
            Source::Mcp,
        );
        crate::agent_access::domains::policy::authorize_write_replay(
            conn,
            &principal,
            &require_str(args, "project_id")?,
            operation,
            &args["input"],
        )
        .map_err(|err| match err {
            AppError::Agent(message) | AppError::Forbidden(message) => ToolError::Authz(message),
            other => ToolError::Failed(other),
        })?;
        return Ok(());
    }
    use crate::collab::mcp_tools::visual_writes;
    if visual_writes::is_owned(name) {
        return visual_writes::authorize_replay(
            ctx, conn, name, args, &replay.entity_type, &replay.entity_id,
        );
    }
    if name == crate::collab::mcp_tools::lifecycle::ADD_LINK {
        return crate::collab::mcp_tools::lifecycle::authorize_replay(ctx, conn, args);
    }
    if name == "taskdock_collab_create_visual_from_template" {
        let root = require_str(args, "workspace_project_id")?;
        let actor = crate::collab::actor::Actor::agent(&ctx.agent, "mcp");
        crate::collab::visual_resources::create::authorize_scope(conn, &actor, &root).map_err(
            |error| match error {
                AppError::Forbidden(message) => ToolError::Authz(message),
                other => ToolError::Failed(other),
            },
        )?;
        if replay.entity_type != "visual" {
            return Err(ToolError::Failed(AppError::Validation(
                "幂等审计对象无效".into(),
            )));
        }
        crate::collab::service::Core::new(conn)
            .get_visual_in_workspace(&actor, &root, &replay.entity_id)
            .map_err(ToolError::from)?;
        return Ok(());
    }
    let project_id = match name {
        "taskdock_create_project" => {
            if replay.entity_type != "project" || replay.entity_id.is_empty() {
                return Err(ToolError::Failed(AppError::Validation(
                    "幂等审计对象无效，拒绝重放".into(),
                )));
            }
            // 与正常路径一致：创建是全局能力，重放按当前能力重新校验。
            let can_create = crate::mcp::permissions::has_global(
                conn,
                &ctx.agent.row_id,
                crate::mcp::permissions::Capability::ProjectsCreate,
            )?;
            if !can_create {
                return Err(ToolError::Authz(
                    "权限不足：需要 projects.create。请在 Task Dock「能力中心 → Agent 接入」中显式授予"
                        .into(),
                ));
            }
            replay.entity_id.clone()
        }
        "taskdock_update_project"
        | "taskdock_close_project"
        | "taskdock_create_plan"
        | "taskdock_create_feature"
        | "taskdock_add_progress_note" => require_str(args, "project_id")?.to_string(),
        "taskdock_update_plan" => require_str(args, "plan_id")?,
        "taskdock_set_plan_lifecycle" | "taskdock_save_milestone" => {
            let plan_id = require_str(args, "plan_id")?;
            crate::project_hub::service::load_plan_summary(conn, &plan_id)?.project_id
        }
        "taskdock_update_feature"
        | "taskdock_add_step"
        | "taskdock_link_agent_session"
        | "taskdock_unlink_agent_session"
        | "taskdock_submit_for_review" => {
            let feature_id = require_str(args, "feature_id")?;
            conn.query_row(
                "SELECT project_id FROM planning_features WHERE id = ?1",
                rusqlite::params![feature_id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::Validation(format!("功能不存在: {feature_id}")))?
        }
        "taskdock_update_step" => {
            let step_id = require_str(args, "step_id")?;
            project_of_step(conn, &step_id)?.1
        }
        other => {
            return Err(ToolError::Failed(AppError::Validation(format!(
                "未知写工具: {other}"
            ))));
        }
    };
    let root = ensure_grant(ctx, conn, &project_id)?;
    // update_project / update_plan 会改写项目根元数据或经根镜像同步：
    // 重放同样按当前能力复核 projects.write。
    if matches!(
        name,
        "taskdock_update_project"
            | "taskdock_close_project"
            | "taskdock_update_plan"
            | "taskdock_create_plan"
            | "taskdock_set_plan_lifecycle"
            | "taskdock_save_milestone"
    ) {
        ensure_projects_write(ctx, conn, &root)?;
    }
    if name == "taskdock_close_project" {
        let principal = crate::agent_access::Principal::agent(
            ctx.agent.row_id.clone(),
            ctx.agent.agent_id.clone(),
            crate::agent_access::Source::Mcp,
        );
        crate::agent_access::service::project_closeout_in_conn(conn, &principal, &root)?;
    }
    Ok(())
}

pub fn request_fingerprint(args: &Value) -> String {
    let mut business_args = args.clone();
    if let Some(object) = business_args.as_object_mut() {
        object.remove("requestId");
    }
    use sha2::Digest;
    let digest =
        sha2::Sha256::digest(serde_json::to_vec(&business_args).expect("JSON values serialize"));
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn fingerprint_from_audit_detail(detail: &str) -> Option<&str> {
    detail
        .split_whitespace()
        .find_map(|part| part.strip_prefix("request_sha256="))
}

pub fn refreshed_context(ctx: &ToolCtx) -> Result<ToolCtx, crate::mcp::bridge::ToolRpcError> {
    let current = ctx
        .db
        .with_conn(|conn| auth::find_active_agent_by_row_id(conn, &ctx.agent.row_id))
        .map_err(|error| crate::mcp::bridge::ToolRpcError {
            code: crate::mcp::protocol::INTERNAL_ERROR,
            message: format!("MCP 身份状态读取失败: {}", error.user_message()),
            data: Value::Null,
        })?;
    let Some(agent) = current else {
        return Err(crate::mcp::bridge::ToolRpcError {
            code: crate::mcp::protocol::ERR_UNAUTHORIZED,
            message: "Agent 凭据已撤销或不存在".into(),
            data: Value::Null,
        });
    };
    Ok(ToolCtx {
        db: ctx.db.clone(),
        agent,
        emit: ctx.emit.clone(),
    })
}

/// 功能 → 所属项目（授权判定用）。
pub fn project_of_feature(conn: &rusqlite::Connection, feature_id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM planning_features WHERE id = ?1",
        rusqlite::params![feature_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(AppError::from)?
    .ok_or_else(|| AppError::Validation(format!("功能不存在: {feature_id}")))
}

pub fn project_of_step(conn: &rusqlite::Connection, step_id: &str) -> AppResult<(String, String)> {
    conn.query_row(
        "SELECT s.feature_id, f.project_id FROM planning_feature_steps s
         JOIN planning_features f ON f.id = s.feature_id WHERE s.id = ?1",
        rusqlite::params![step_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map_err(AppError::from)?
    .ok_or_else(|| AppError::Validation(format!("步骤不存在: {step_id}")))
}

pub struct CallOutcome {
    pub(crate) value: Value,
    pub(crate) changed: Option<PlanningChanged>,
    pub(crate) entity_type: &'static str,
    pub(crate) entity_id: String,
}

pub fn outcome(
    value: Value,
    entity_type: &'static str,
    entity_id: String,
    changed: Option<PlanningChanged>,
) -> CallOutcome {
    CallOutcome {
        value,
        changed,
        entity_type,
        entity_id,
    }
}

pub fn agent_links_of(conn: &rusqlite::Connection, feature_id: &str) -> AppResult<Value> {
    let mut stmt = conn.prepare(
        "SELECT id, agent_source, session_id, status, last_event_at, created_at
         FROM feature_agent_links WHERE feature_id = ?1 ORDER BY created_at",
    )?;
    let rows = stmt.query_map(rusqlite::params![feature_id], |r| {
        Ok(json!({
            "id": r.get::<_, String>(0)?,
            "agent_source": r.get::<_, String>(1)?,
            "session_id": r.get::<_, String>(2)?,
            "status": r.get::<_, String>(3)?,
            "last_event_at": r.get::<_, String>(4)?,
            "created_at": r.get::<_, String>(5)?,
        }))
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(AppError::from)?);
    }
    Ok(Value::Array(out))
}
