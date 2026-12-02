//! MCP 工具集语义实现。
//!
//! 结构（2026-11 扩展后）：
//! - 本文件保留原始 18 个规划工具的**唯一实现**与调度、审计、幂等封装；
//! - 任务 / 笔记 / 工作流 / 文件工作区的工具分别在 `task_tools.rs`、
//!   `note_tools.rs`、`workflow_tools.rs`、`workspace_tools.rs`，通过
//!   [`tool_defs`] 注册、通过 [`call`] 分发，**不复制**授权与审计逻辑；
//! - 所有写工具仍走同一事务：业务写入 + 审计 + planning-changed 广播同事务提交。
//!
//! 分层约束：
//! - 所有实体读写都走 `commands/planning.rs` 的 `*_impl`（同一校验、同一事务、
//!   同一 activity 留痕），绝不直接拼 SQL 写 planning 表；
//! - 写工具**强制** `expected_revision`（乐观并发，防止多客户端后写无声覆盖），
//!   冲突返回明确错误（携带当前 revision）；
//! - 授权：`readonly` 与 `project_rw` 读取项目私有数据都 require 项目 Grant；
//!   readonly 只限制写，不构成跨项目读取例外。项目清单另需 `projects.read`，
//!   且只返回已授权的项目根（create_project 例外：创建后自动授予该项目）；
//! - disabled/revoked 身份在 `run_tool_call` 入口统一拒绝，不再依赖各工具自查；
//! - `taskdock_update_feature` 拒绝 status='completed'（验收完成由用户判定）；
//!   `taskdock_submit_for_review` 只能置 'review'；
//! - 有意偏离说明：`taskdock_add_progress_note` 与 link/unlink 只追加 activity
//!   与关联表，不修改项目/功能内容，不存在丢失更新风险，因此不要求也不消耗
//!   expected_revision（其余全部写工具强制）。
//! - 项目身份契约（双聚合契约）：projectId = 项目根 `workspace_projects.id`，planId =
//!   计划 `planning_projects.id`。list/get/update_project 走项目根聚合
//!   （根 revision），get/update_plan 走计划聚合（计划 revision）。

use rusqlite::OptionalExtension;
use serde_json::{json, Value};

use crate::commands::planning::{
    list_features_impl, list_milestones_impl, load_feature_tx, load_project_tx,
    FeatureInput, FeaturePatch, StepPatch,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::mcp::audit::{self, AuditEntry};
use crate::mcp::auth::{self, McpAgentRow};
use crate::mcp::{PlanningChanged, PLANNING_CHANGED_EVENT};
use crate::agent_access::{operations, Principal, Source};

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

pub(crate) fn schema(props: Value, required: &[&str]) -> Value {
    let mut s = json!({ "type": "object", "properties": props, "additionalProperties": false });
    if !required.is_empty() {
        s["required"] = json!(required);
    }
    s
}

fn request_id_prop() -> Value {
    json!({ "type": "string", "maxLength": 128, "description":
        "可选幂等键：客户端重试同一写操作时传相同值，将返回原结果而不重复执行" })
}

fn expected_revision_prop() -> Value {
    json!({ "type": "integer", "description":
        "必须：乐观并发版本。传入读取结果中的 revision；不匹配返回冲突与当前 revision" })
}

const DATE_DESC: &str = "目标日期 YYYY-MM-DD；null 表示清除";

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

// ── 参数读取辅助 ─────────────────────────────────────────────────────

pub(crate) fn arg_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(|v| v.as_str())
}

pub(crate) fn require_str(args: &Value, key: &str) -> Result<String, ToolError> {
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

pub(crate) fn require_revision(args: &Value) -> Result<i64, ToolError> {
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
fn operation_target(tool: &str, args: &Value) -> (String, String, String) {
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
        "general.milestone" | "general.material" | "game.asset" | "game.facts" => {
            args["input"]["id"].as_str().unwrap_or("").trim().to_string()
        }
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

fn request_id_of(args: &Value) -> String {
    args.get("requestId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 128)
        .unwrap_or("")
        .to_string()
}

fn reject_bad_enum(args: &Value, key: &str, allowed: &[&str], what: &str) -> Result<(), ToolError> {
    if let Some(v) = arg_str(args, key) {
        if !allowed.contains(&v) {
            return Err(ToolError::Failed(AppError::Validation(format!(
                "非法{what}: {v}"
            ))));
        }
    }
    Ok(())
}

// ── 授权辅助 ─────────────────────────────────────────────────────────

fn ensure_can_read(agent: &McpAgentRow) -> Result<(), ToolError> {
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
fn ensure_can_read_project(ctx: &ToolCtx, project_id: &str) -> Result<(), ToolError> {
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
fn map_grant_denial(error: AppError) -> ToolError {
    match error {
        AppError::Agent(message) => ToolError::Authz(message),
        other => ToolError::Failed(other),
    }
}

/// 项目根元数据写需要 `projects.write` 能力（全局或按项目根授权均可）。
fn ensure_projects_write(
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
fn has_any_capability(ctx: &ToolCtx, capability: crate::mcp::permissions::Capability) -> AppResult<bool> {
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
fn ensure_grant(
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
fn authorize_replay(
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
        let principal = Principal::agent(ctx.agent.row_id.clone(), ctx.agent.agent_id.clone(), Source::Mcp);
        crate::agent_access::domains::policy::authorize_write_replay(
            conn, &principal, &require_str(args, "project_id")?, operation, &args["input"],
        ).map_err(|err| match err {
            AppError::Agent(message) | AppError::Forbidden(message) => ToolError::Authz(message),
            other => ToolError::Failed(other),
        })?;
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
        "taskdock_update_project" | "taskdock_close_project" | "taskdock_create_plan" | "taskdock_create_feature" | "taskdock_add_progress_note" => {
            require_str(args, "project_id")?.to_string()
        }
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
    if matches!(name, "taskdock_update_project" | "taskdock_close_project" | "taskdock_update_plan" | "taskdock_create_plan" | "taskdock_set_plan_lifecycle" | "taskdock_save_milestone") {
        ensure_projects_write(ctx, conn, &root)?;
    }
    if name == "taskdock_close_project" {
        let principal = crate::agent_access::Principal::agent(
            ctx.agent.row_id.clone(), ctx.agent.agent_id.clone(), crate::agent_access::Source::Mcp,
        );
        crate::agent_access::service::project_closeout_in_conn(conn, &principal, &root)?;
    }
    Ok(())
}

fn request_fingerprint(args: &Value) -> String {
    let mut business_args = args.clone();
    if let Some(object) = business_args.as_object_mut() {
        object.remove("requestId");
    }
    use sha2::Digest;
    let digest =
        sha2::Sha256::digest(serde_json::to_vec(&business_args).expect("JSON values serialize"));
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn fingerprint_from_audit_detail(detail: &str) -> Option<&str> {
    detail
        .split_whitespace()
        .find_map(|part| part.strip_prefix("request_sha256="))
}

fn refreshed_context(ctx: &ToolCtx) -> Result<ToolCtx, crate::mcp::bridge::ToolRpcError> {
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
fn project_of_feature(conn: &rusqlite::Connection, feature_id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT project_id FROM planning_features WHERE id = ?1",
        rusqlite::params![feature_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(AppError::from)?
    .ok_or_else(|| AppError::Validation(format!("功能不存在: {feature_id}")))
}

fn project_of_step(conn: &rusqlite::Connection, step_id: &str) -> AppResult<(String, String)> {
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

// ── 工具实现 ─────────────────────────────────────────────────────────

pub(crate) struct CallOutcome {
    pub(crate) value: Value,
    pub(crate) changed: Option<PlanningChanged>,
    pub(crate) entity_type: &'static str,
    pub(crate) entity_id: String,
}

pub(crate) fn outcome(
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

fn agent_links_of(conn: &rusqlite::Connection, feature_id: &str) -> AppResult<Value> {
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

fn call(
    ctx: &ToolCtx,
    name: &str,
    args: &Value,
    write_conn: Option<&rusqlite::Connection>,
) -> Result<CallOutcome, ToolError> {
    let db = ctx.db.as_ref();
    let agent = &ctx.agent;
    // Agent 共享工作空间工具走统一 service 层（授权、版本、审计都在那一层）。
    if crate::agent_access::domain_mcp::is_owned(name) {
        return crate::agent_access::domain_mcp::call(ctx, name, args, write_conn).unwrap_or_else(
            || Err(ToolError::Failed(AppError::NotFound(format!("未知工具 {name}")))),
        );
    }
    if crate::agent_access::mcp_tools::is_owned(name) {
        return crate::agent_access::mcp_tools::call(ctx, name, args, write_conn).unwrap_or_else(
            || Err(ToolError::Failed(AppError::NotFound(format!("未知工具 {name}")))),
        );
    }
    if crate::collab::mcp_tools::is_owned(name) {
        return crate::collab::mcp_tools::call(ctx, name, args, write_conn).unwrap_or_else(
            || Err(ToolError::Failed(AppError::NotFound(format!("未知工具 {name}")))),
        );
    }
    match name {
        // ── 读工具（scope ∈ {readonly, project_rw}）────────────────
        "taskdock_list_projects" => {
            ensure_can_read(agent)?;
            // 项目清单是资源发现入口：只认 `projects.read`（全局或项目级），
            // 不能用 tasks.read / knowledge.read 等其他能力替代。
            if !has_any_capability(ctx, crate::mcp::permissions::Capability::ProjectsRead)? {
                return Err(ToolError::Authz(
                    "权限不足：需要 projects.read。请在 Task Dock「设置 → MCP 接入」中授予能力与项目"
                        .into(),
                ));
            }
            let principal = Principal::agent(
                ctx.agent.row_id.clone(),
                ctx.agent.agent_id.clone(),
                Source::Mcp,
            );
            let reads = crate::agent_access::permissions::authorized_reads(&db, &principal)
                .map_err(ToolError::Failed)?;
            let include_archived = args
                .get("include_archived")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            // 项目根读模型（双聚合契约）：行身份就是 workspace_projects.id，不再经计划行转解析。
            let mut rows: Vec<Value> = db.with_read(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT p.id, p.name, p.kind, p.status, p.revision, p.active_plan_id,
                            (SELECT COUNT(*) FROM planning_projects pl
                              WHERE pl.workspace_project_id = p.id) AS plan_count
                     FROM workspace_projects p
                     WHERE (?1 = 1 OR p.status = 'active')
                     ORDER BY p.updated_at DESC, p.name",
                )?;
                let rows = stmt.query_map(rusqlite::params![include_archived as i64], |r| {
                    Ok(json!({
                        // 旧字段 `id` 保留，语义即项目根 ID（不再是计划 ID）。
                        "id": r.get::<_, String>(0)?,
                        "projectId": r.get::<_, String>(0)?,
                        "name": r.get::<_, String>(1)?,
                        "kind": r.get::<_, String>(2)?,
                        "lifecycleStatus": r.get::<_, String>(3)?,
                        "revision": r.get::<_, i64>(4)?,
                        "activePlanId": r.get::<_, Option<String>>(5)?,
                        "planCount": r.get::<_, i64>(6)?,
                    }))
                })?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row.map_err(AppError::from)?);
                }
                Ok::<_, AppError>(out)
            })?;
            // 全局 `projects.read` 只表示「有能力读」，具体可读项目仍由项目 Grant 收口：
            // 与 REST/CLI 的 `authorized_reads` 完全一致，readonly 不再返回全部项目。
            rows.retain(|row| {
                row["projectId"]
                    .as_str()
                    .map(|id| reads.projects.allows(id))
                    .unwrap_or(false)
            });
            Ok(outcome(
                Value::Array(rows),
                "project",
                String::new(),
                None,
            ))
        }
        "taskdock_get_project" => {
            let id = require_str(args, "project_id")?;
            // 入参兼容旧计划 ID：先归一到项目根；解析不出 → NotFound（不伪造存在性）。
            let root = db.with_read(|conn| {
                crate::project_hub::service::resolve_project_root(conn, &id)?
                    .ok_or_else(|| AppError::NotFound(format!("项目不存在: {id}")))
            })?;
            ensure_can_read_project(ctx, &root)?;
            let value = db.with_read(|conn| {
                let summary = crate::project_hub::service::load_summary(conn, &root)?;
                let plans = crate::project_hub::service::list_plan_summaries(conn, &root)?;
                let plans: Vec<Value> = plans
                    .iter()
                    .map(|plan| {
                        let mut v = serde_json::to_value(plan).map_err(AppError::from)?;
                        // 身份别名：planId=计划 planning_projects.id；projectId=所属项目根。
                        v["planId"] = json!(plan.id);
                        Ok::<_, AppError>(v)
                    })
                    .collect::<Result<_, _>>()?;
                Ok::<_, AppError>(json!({
                    // 旧字段 `id` 保留，语义即项目根 ID。
                    "id": summary.id,
                    "projectId": summary.id,
                    "name": summary.name,
                    "kind": summary.kind,
                    "description": summary.description,
                    "goal": summary.goal,
                    "targetDate": summary.target_date,
                    "lifecycleStatus": summary.status,
                    "revision": summary.revision,
                    "activePlanId": summary.active_plan_id,
                    "plans": plans,
                }))
            })?;
            Ok(outcome(value, "project", root, None))
        }
        "taskdock_get_plan" => {
            ensure_can_read(agent)?;
            let plan_id = require_str(args, "plan_id")?;
            let root = db.with_read(|conn| {
                match crate::project_hub::service::resolve_project_ref(conn, &plan_id)? {
                    // 身份防混用：项目根 ID 不是计划，明确指路。
                    Some(crate::project_hub::service::ProjectRef::Project(_)) => {
                        Err(AppError::Validation(format!(
                            "{plan_id} 是项目根 ID，不是计划；请用 taskdock_get_project 读取项目，或改传计划 planning_projects.id"
                        )))
                    }
                    Some(crate::project_hub::service::ProjectRef::Plan { project_id, .. }) => {
                        Ok(project_id.0)
                    }
                    None => Err(AppError::NotFound(format!("计划不存在: {plan_id}"))),
                }
            })?;
            ensure_can_read_project(ctx, &root)?;
            let value = db.with_read(|conn| {
                let plan = crate::project_hub::service::load_plan_summary(conn, &plan_id)?;
                let mut v = serde_json::to_value(&plan).map_err(AppError::from)?;
                v["planId"] = json!(plan.id);
                Ok::<_, AppError>(v)
            })?;
            Ok(outcome(value, "project", plan_id, None))
        }
        "taskdock_list_features" => {
            let id = require_str(args, "project_id")?;
            ensure_can_read_project(ctx, &id)?;
            let features = list_features_impl(db, id)?;
            let value = serde_json::to_value(features).map_err(AppError::from)?;
            Ok(outcome(value, "feature", String::new(), None))
        }
        "taskdock_get_feature" => {
            ensure_can_read(agent)?;
            let id = require_str(args, "feature_id")?;
            let project_id = db.with_read(|conn| project_of_feature(conn, &id))?;
            ensure_can_read_project(ctx, &project_id)?;
            let value = db.with_read(|conn| {
                let f = load_feature_tx(conn, &id)?;
                let mut v = serde_json::to_value(&f).map_err(AppError::from)?;
                v["agent_links"] = agent_links_of(conn, &id)?;
                Ok::<_, AppError>(v)
            })?;
            Ok(outcome(value, "feature", id, None))
        }
        "taskdock_list_steps" => {
            let id = require_str(args, "feature_id")?;
            let project_id = db.with_read(|conn| project_of_feature(conn, &id))?;
            ensure_can_read_project(ctx, &project_id)?;
            let f = db.with_read(|conn| load_feature_tx(conn, &id))?;
            let value = serde_json::to_value(f.steps).map_err(AppError::from)?;
            Ok(outcome(value, "step", id, None))
        }
        "taskdock_list_milestones" => {
            let id = require_str(args, "project_id")?;
            ensure_can_read_project(ctx, &id)?;
            let ms = list_milestones_impl(db, id)?;
            let value = serde_json::to_value(ms).map_err(AppError::from)?;
            Ok(outcome(value, "milestone", String::new(), None))
        }
        "taskdock_get_progress" => {
            ensure_can_read(agent)?;
            let project_id = arg_str(args, "project_id").map(str::to_string);
            let feature_id = arg_str(args, "feature_id").map(str::to_string);
            if project_id.is_none() && feature_id.is_none() {
                return Err(ToolError::Failed(AppError::Validation(
                    "需要 project_id 或 feature_id 之一".into(),
                )));
            }
            if let Some(project_id) = &project_id {
                ensure_can_read_project(ctx, project_id)?;
            }
            if let Some(feature_id) = &feature_id {
                let feature_project = db.with_read(|conn| project_of_feature(conn, feature_id))?;
                ensure_can_read_project(ctx, &feature_project)?;
            }
            let value = db.with_read(|conn| {
                if let Some(fid) = &feature_id {
                    let f = load_feature_tx(conn, fid)?;
                    Ok(json!({
                        "scope": "feature",
                        "feature_id": f.id,
                        "project_id": f.project_id,
                        "status": f.status,
                        "step_total": f.step_total,
                        "step_done": f.step_done,
                        "revision": f.revision,
                    }))
                } else {
                    let pid = project_id.as_deref().unwrap_or_default();
                    let p = load_project_tx(conn, pid)?;
                    Ok(json!({
                        "scope": "project",
                        "project_id": p.id,
                        "stats": p.stats,
                        "revision": p.revision,
                    }))
                }
            })?;
            Ok(outcome(value, "project", String::new(), None))
        }
        "taskdock_get_agent_links" => {
            ensure_can_read(agent)?;
            // 过滤值提升为 owned String，满足 rusqlite 参数生命周期
            let project_id = arg_str(args, "project_id").map(str::to_string);
            let feature_id = arg_str(args, "feature_id").map(str::to_string);
            let agent_source = arg_str(args, "agent_source").map(str::to_string);
            let session_id = arg_str(args, "session_id").map(str::to_string);
            if let Some(project_id) = &project_id {
                ensure_can_read_project(ctx, project_id)?;
            }
            if let Some(feature_id) = &feature_id {
                let feature_project = db.with_read(|conn| project_of_feature(conn, feature_id))?;
                ensure_can_read_project(ctx, &feature_project)?;
            }
            let value = db.with_read(|conn| {
                let mut sql = String::from(
                    "SELECT l.id, l.feature_id, f.project_id, l.agent_source, l.session_id, l.status, l.last_event_at, l.created_at
                     FROM feature_agent_links l JOIN planning_features f ON f.id = l.feature_id WHERE 1=1",
                );
                let mut params: Vec<&dyn rusqlite::ToSql> = Vec::new();
                if let Some(p) = &project_id {
                    sql.push_str(" AND f.project_id = ?");
                    params.push(p);
                }
                if let Some(f) = &feature_id {
                    sql.push_str(" AND l.feature_id = ?");
                    params.push(f);
                }
                if let Some(a) = &agent_source {
                    sql.push_str(" AND l.agent_source = ?");
                    params.push(a);
                }
                if let Some(s) = &session_id {
                    sql.push_str(" AND l.session_id = ?");
                    params.push(s);
                }
                if agent.scope == auth::McpScope::ProjectRw {
                    // 授权键是项目根（v91）：行的 f.project_id 是计划 ID，
                    // 经 planning_projects 解析到根再比对；旧「同 ID」计划天然命中第一支。
                    sql.push_str(
                        " AND EXISTS (SELECT 1 FROM mcp_agent_grants g
                                     JOIN planning_projects pp ON pp.id = f.project_id
                                     WHERE g.agent_row_id = ? AND g.project_id IN
                                       (f.project_id, NULLIF(trim(pp.workspace_project_id), '')))",
                    );
                    params.push(&agent.row_id);
                }
                sql.push_str(" ORDER BY l.created_at");
                let mut stmt = conn.prepare(&sql)?;
                let rows = stmt.query_map(params.as_slice(), |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "feature_id": r.get::<_, String>(1)?,
                        "project_id": r.get::<_, String>(2)?,
                        "agent_source": r.get::<_, String>(3)?,
                        "session_id": r.get::<_, String>(4)?,
                        "status": r.get::<_, String>(5)?,
                        "last_event_at": r.get::<_, String>(6)?,
                        "created_at": r.get::<_, String>(7)?,
                    }))
                })?;
                let mut out = Vec::new();
                for r in rows {
                    out.push(r.map_err(AppError::from)?);
                }
                Ok::<_, AppError>(Value::Array(out))
            })?;
            Ok(outcome(value, "feature", String::new(), None))
        }

        // ── 写工具（scope=project_rw + 项目 grant）─────────────────
        "taskdock_create_project" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            // 统一 Agent 创建用例：scope / projects.create / 创建 / 自动授权
            // 在同一事务内完成（授权拒绝映射为 MCP FORBIDDEN）。
            let root_path = arg_str(args, "root_path").map(str::to_string);
            let mode = crate::project_hub::creation::DirectoryMode::default_for(
                root_path.as_deref().unwrap_or_default(),
            );
            let request = crate::project_hub::creation::CreateProjectRequest {
                client_request_id: arg_str(args, "requestId").unwrap_or_default().to_string(),
                name: require_str(args, "name")?.to_string(),
                kind: arg_str(args, "kind").unwrap_or("general").to_string(),
                description: arg_str(args, "description").unwrap_or_default().to_string(),
                goal: arg_str(args, "goal").unwrap_or_default().to_string(),
                target_date: arg_str(args, "target_date").map(str::to_string),
                template_id: arg_str(args, "template_id").map(str::to_string),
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
                // MCP 入口的创建归属：已认证 Agent（稳定主体 = mcp_agents.id）。
                principal: crate::project_hub::creation::RequestPrincipal::agent(&agent.row_id),
            };
            let created =
                crate::agent_access::project_creation::create_for_agent_in_conn(
                    conn,
                    &agent.row_id,
                    request,
                )
                .map_err(map_grant_denial)?;
            let revision = created.active_plan.revision;
            let value = serde_json::json!({
                // 旧字段 `id` 保留，但语义已修正为项目根 ID（不再是计划 ID）。
                "id": created.project.id,
                "projectId": created.project.id,
                "planId": created.active_plan.id,
                "activePlanId": created.active_plan.id,
                "project": created.project,
                "activePlan": created.active_plan,
                "workspace": created.workspace,
                "provisioningStatus": created.provisioning_status,
                "created": created.created,
            });
            Ok(outcome(
                value,
                "project",
                created.project.id.clone(),
                Some(PlanningChanged {
                    kind: "project",
                    project_id: Some(created.project.id),
                    plan_id: None,
                    feature_id: None,
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_update_project" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let id = require_str(args, "project_id")?;
            let expected = require_revision(args)?;
            // 归一根（入参兼容旧计划 ID）：授权键与写入目标都是项目根。
            let root = ensure_grant(ctx, conn, &id)?;
            // 项目根元数据写是独立能力（v92 三层授权：身份 → scope → 能力 → grant）。
            ensure_projects_write(ctx, conn, &root)?;
            // 兼容规则（双聚合契约）：lifecycle_status 是项目生命周期；旧字段 status 仍接受
            // active/archived，传计划执行状态则拒绝并指向 taskdock_update_plan。
            let lifecycle_status = match (arg_str(args, "lifecycle_status"), arg_str(args, "status"))
            {
                (Some(_), Some(_)) => {
                    return Err(ToolError::Failed(AppError::Validation(
                        "lifecycle_status 与旧兼容字段 status 不能同时提供".into(),
                    )));
                }
                (Some(v), None) => {
                    if !["active", "archived"].contains(&v) {
                        return Err(ToolError::Failed(AppError::Validation(format!(
                            "非法项目生命周期: {v}（只接受 active|archived）"
                        ))));
                    }
                    Some(v.to_string())
                }
                (None, Some(v)) => match v {
                    "active" | "archived" => Some(v.to_string()),
                    "planning" | "in_progress" | "paused" | "completed" => {
                        return Err(ToolError::Failed(AppError::Validation(format!(
                            "项目根不接受计划执行状态 {v}；请使用 taskdock_update_plan 更新计划执行状态"
                        ))));
                    }
                    other => {
                        return Err(ToolError::Failed(AppError::Validation(format!(
                            "非法项目状态: {other}（项目根只接受 active|archived；计划执行状态请用 taskdock_update_plan）"
                        ))));
                    }
                },
                (None, None) => None,
            };
            // 项目根聚合写：同事务「读 → 比对根 revision → +1」，并把 name/description/
            // target_date 镜像同步到全部计划行（唯一事实源是项目根）。
            crate::project_hub::service::update_project_fields_tx(
                conn,
                &root,
                crate::project_hub::service::ProjectRootPatch {
                    name: arg_str(args, "name").map(str::to_string),
                    kind: arg_str(args, "kind").map(str::to_string),
                    description: arg_str(args, "description").map(str::to_string),
                    goal: arg_str(args, "goal").map(str::to_string),
                    lifecycle_status,
                    target_date: args
                        .get("target_date")
                        .map(|v| v.as_str().map(str::to_string)),
                    expected_project_revision: Some(expected),
                },
            )?;
            let summary = crate::project_hub::service::load_summary(conn, &root)?;
            let revision = summary.revision;
            let mut value = serde_json::to_value(&summary).map_err(AppError::from)?;
            value["projectId"] = json!(summary.id);
            value["lifecycleStatus"] = json!(summary.status);
            Ok(outcome(
                value,
                "project",
                root.clone(),
                Some(PlanningChanged {
                    kind: "project",
                    project_id: Some(root),
                    plan_id: None,
                    feature_id: None,
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_close_project" => {
            use crate::project_hub::service as hub;
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let root = ensure_grant(ctx, conn, &require_str(args, "project_id")?)?;
            ensure_projects_write(ctx, conn, &root)?;
            let principal = crate::agent_access::Principal::agent(
                agent.row_id.clone(), agent.agent_id.clone(), crate::agent_access::Source::Mcp,
            );
            let expected = require_revision(args)?;
            hub::check_expected_revision_tx(conn, "workspace_projects", &root, Some(expected))?;
            let closeout = crate::agent_access::service::project_closeout_in_conn(conn, &principal, &root)?;
            if !closeout.ready {
                return Err(ToolError::Failed(AppError::Conflict(format!(
                    "项目尚未达到结项条件：未完成任务 {}、功能 {}、未验收方案 {}、待处理问题 {}、未完成交接 {}",
                    closeout.pending_tasks, closeout.unfinished_features, closeout.unaccepted_plans,
                    closeout.open_issues, closeout.pending_handoffs,
                ))));
            }
            if closeout.status == "archived" {
                return Ok(outcome(serde_json::to_value(closeout).map_err(AppError::from)?, "project", root, None));
            }
            hub::update_project_fields_tx(conn, &root, hub::ProjectRootPatch {
                lifecycle_status: Some("archived".into()),
                expected_project_revision: Some(expected),
                ..Default::default()
            })?;
            let closeout = crate::agent_access::service::project_closeout_in_conn(conn, &principal, &root)?;
            let revision = closeout.revision;
            Ok(outcome(
                serde_json::to_value(closeout).map_err(AppError::from)?,
                "project",
                root.clone(),
                Some(PlanningChanged {
                    kind: "project",
                    project_id: Some(root),
                    plan_id: None,
                    feature_id: None,
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_update_plan" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let plan_id = require_str(args, "plan_id")?;
            let expected = require_revision(args)?;
            reject_bad_enum(
                args,
                "status",
                &["planning", "in_progress", "paused", "completed"],
                "计划执行状态",
            )?;
            // 计划聚合不再接受根字段：名称/描述/目标日期是项目根镜像，
            // 静默忽略会让调用方以为写成功，必须明确指路。
            for mirror in ["name", "description", "target_date"] {
                if args.get(mirror).map(|v| !v.is_null()).unwrap_or(false) {
                    return Err(ToolError::Failed(AppError::Validation(format!(
                        "taskdock_update_plan 不接受 {mirror}（项目根字段）；请使用 taskdock_update_project"
                    ))));
                }
            }
            let root = match crate::project_hub::service::resolve_project_ref(conn, &plan_id)? {
                // 身份防混用：项目根 ID 不是计划（传根 ID 会误伤根聚合语义）。
                Some(crate::project_hub::service::ProjectRef::Project(_)) => {
                    return Err(ToolError::Failed(AppError::Validation(format!(
                        "{plan_id} 是项目根 ID，不是计划；请用 taskdock_update_project 更新项目，或改传计划 planning_projects.id"
                    ))));
                }
                Some(crate::project_hub::service::ProjectRef::Plan { project_id, .. }) => {
                    project_id.0
                }
                None => {
                    return Err(ToolError::Failed(AppError::NotFound(format!(
                        "计划不存在: {plan_id}"
                    ))));
                }
            };
            // 授权键是项目根；计划聚合写按当前能力复核 projects.write（与重放一致）。
            let root = ensure_grant(ctx, conn, &root)?;
            ensure_projects_write(ctx, conn, &root)?;
            // 计划聚合写：只改执行状态/排序，只推进计划 revision。
            let patch = crate::commands::planning::PlanPatch {
                execution_status: arg_str(args, "status").map(str::to_string),
                sort_order: args.get("sort_order").and_then(|v| v.as_i64()),
                expected_plan_revision: Some(expected),
            };
            let plan = crate::commands::planning::update_plan_tx(conn, &plan_id, patch)?;
            let revision = plan.revision;
            let value = serde_json::to_value(&plan).map_err(AppError::from)?;
            // 资源身份必须是计划：resource_kind=plan、resource_id=PlanId、
            // project_id=所属项目根、revision=计划 revision。
            Ok(outcome(
                value,
                "plan",
                plan_id.clone(),
                Some(PlanningChanged {
                    kind: "plan",
                    project_id: Some(root),
                    plan_id: Some(plan_id),
                    feature_id: None,
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_create_plan" | "taskdock_set_plan_lifecycle" => {
            use crate::project_hub::service as hub;

            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let (root, plan_id) = if name == "taskdock_create_plan" {
                let root = ensure_grant(ctx, conn, &require_str(args, "project_id")?)?;
                ensure_projects_write(ctx, conn, &root)?;
                let id = hub::create_project_plan_tx(conn, hub::CreatePlanInput {
                    project_id: root.clone(),
                    name: None,
                    description: None,
                    target_date: None,
                    status: None,
                    template_id: None,
                    make_active: false,
                })?;
                (root, id)
            } else {
                let plan_id = require_str(args, "plan_id")?;
                let plan = hub::load_plan_summary(conn, &plan_id)?;
                let root = ensure_grant(ctx, conn, &plan.project_id)?;
                ensure_projects_write(ctx, conn, &root)?;
                let project_revision = args["expected_project_revision"].as_i64()
                    .ok_or_else(|| AppError::Validation("缺少 expected_project_revision".into()))?;
                hub::check_expected_revision_tx(conn, "workspace_projects", &root, Some(project_revision))?;
                hub::check_expected_revision_tx(conn, "planning_projects", &plan_id, Some(require_revision(args)?))?;
                match require_str(args, "action")?.as_str() {
                    "activate" => { hub::activate_plan_tx(conn, &plan_id)?; }
                    "archive" => hub::archive_plan_tx(conn, &plan_id, true)?,
                    "restore" => hub::archive_plan_tx(conn, &plan_id, false)?,
                    _ => return Err(ToolError::Failed(AppError::Validation("未知计划操作".into()))),
                }
                (root, plan_id)
            };
            let plan = hub::load_plan_summary(conn, &plan_id)?;
            let revision = plan.revision;
            Ok(outcome(
                serde_json::to_value(plan).map_err(AppError::from)?,
                "plan",
                plan_id.clone(),
                Some(PlanningChanged {
                    kind: "plan",
                    project_id: Some(root),
                    plan_id: Some(plan_id),
                    feature_id: None,
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_save_milestone" => {
            use crate::commands::planning;
            use crate::project_hub::service as hub;
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let plan_id = require_str(args, "plan_id")?;
            let plan = hub::load_plan_summary(conn, &plan_id)?;
            let root = ensure_grant(ctx, conn, &plan.project_id)?;
            ensure_projects_write(ctx, conn, &root)?;
            let milestone = if args.get("milestone_id").is_some() {
                let id = require_str(args, "milestone_id")?;
                let belongs: bool = conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM planning_milestones
                     WHERE id = ?1 AND project_id = ?2 AND kind = 'milestone')",
                    rusqlite::params![id, plan_id],
                    |row| row.get(0),
                ).map_err(AppError::from)?;
                if !belongs {
                    return Err(ToolError::Failed(AppError::NotFound("该计划内找不到里程碑".into())));
                }
                hub::check_expected_revision_tx(conn, "planning_milestones", &id, Some(require_revision(args)?))?;
                planning::update_milestone_tx(conn, &id, serde_json::from_value(args.clone()).map_err(AppError::from)?)?
            } else {
                planning::create_milestone_tx(conn, &plan_id, serde_json::from_value(args.clone()).map_err(AppError::from)?)?
            };
            let id = milestone.id.clone();
            let revision = milestone.revision;
            Ok(outcome(
                serde_json::to_value(milestone).map_err(AppError::from)?,
                "milestone",
                id,
                Some(PlanningChanged {
                    kind: "milestone",
                    project_id: Some(root),
                    plan_id: Some(plan_id),
                    feature_id: None,
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_create_feature" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let project_id = require_str(args, "project_id")?;
            ensure_grant(ctx, conn, &project_id)?;
            reject_bad_enum(
                args,
                "status",
                &["planned", "in_progress", "review", "blocked", "paused"],
                "功能状态",
            )?;
            reject_bad_enum(args, "priority", &["P0", "P1", "P2"], "功能优先级")?;
            let input = FeatureInput {
                title: require_str(args, "title")?,
                description: arg_str(args, "description").unwrap_or_default().to_string(),
                acceptance_criteria: arg_str(args, "acceptance_criteria")
                    .unwrap_or_default()
                    .to_string(),
                status: arg_str(args, "status").map(str::to_string),
                priority: arg_str(args, "priority").map(str::to_string),
                milestone_id: arg_str(args, "milestone_id").map(str::to_string),
                target_date: arg_str(args, "target_date").map(str::to_string),
            };
            let f = crate::commands::planning::create_feature_tx(conn, project_id.clone(), input)?;
            let (id, revision) = (f.id.clone(), f.revision);
            let value = serde_json::to_value(&f).map_err(AppError::from)?;
            Ok(outcome(
                value,
                "feature",
                id.clone(),
                Some(PlanningChanged {
                    kind: "feature",
                    project_id: Some(project_id),
                    plan_id: None,
                    feature_id: Some(id),
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_update_feature" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let id = require_str(args, "feature_id")?;
            let expected = require_revision(args)?;
            if arg_str(args, "status") == Some("completed") {
                return Err(ToolError::Failed(AppError::Validation(
                    "Agent 无权将功能标记为 completed（验收完成由用户在 Task Dock 中判定）；可提交 review"
                        .into(),
                )));
            }
            let project_id = project_of_feature(conn, &id)?;
            ensure_grant(ctx, conn, &project_id)?;
            let patch = FeaturePatch {
                title: arg_str(args, "title").map(str::to_string),
                description: arg_str(args, "description").map(str::to_string),
                acceptance_criteria: arg_str(args, "acceptance_criteria").map(str::to_string),
                status: arg_str(args, "status").map(str::to_string),
                priority: arg_str(args, "priority").map(str::to_string),
                milestone_id: args
                    .get("milestone_id")
                    .map(|v| v.as_str().map(str::to_string)),
                target_date: args
                    .get("target_date")
                    .map(|v| v.as_str().map(str::to_string)),
                sort_order: None,
                expected_revision: Some(expected),
            };
            let f = crate::commands::planning::update_feature_tx(conn, id.clone(), patch)?;
            let (revision, feature_id) = (f.revision, f.id.clone());
            let value = serde_json::to_value(&f).map_err(AppError::from)?;
            Ok(outcome(
                value,
                "feature",
                feature_id.clone(),
                Some(PlanningChanged {
                    kind: "feature",
                    project_id: Some(project_id),
                    plan_id: None,
                    feature_id: Some(feature_id),
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_add_step" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let feature_id = require_str(args, "feature_id")?;
            let expected = require_revision(args)?;
            let project_id = project_of_feature(conn, &feature_id)?;
            ensure_grant(ctx, conn, &project_id)?;
            let f = crate::commands::planning::add_step_tx(
                conn,
                feature_id,
                require_str(args, "title")?,
                Some(expected),
            )?;
            let (fid, revision) = (f.id.clone(), f.revision);
            let value = serde_json::to_value(&f).map_err(AppError::from)?;
            Ok(outcome(
                value,
                "step",
                fid.clone(),
                Some(PlanningChanged {
                    kind: "step",
                    project_id: Some(project_id),
                    plan_id: None,
                    feature_id: Some(fid),
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_update_step" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let step_id = require_str(args, "step_id")?;
            let expected = require_revision(args)?;
            let (_feature_id, project_id) = project_of_step(conn, &step_id)?;
            ensure_grant(ctx, conn, &project_id)?;
            let patch = StepPatch {
                title: arg_str(args, "title").map(str::to_string),
                done: args.get("done").and_then(|v| v.as_bool()),
                expected_revision: Some(expected),
            };
            let f = crate::commands::planning::update_step_tx(conn, step_id, patch)?;
            let (fid, revision) = (f.id.clone(), f.revision);
            let value = serde_json::to_value(&f).map_err(AppError::from)?;
            Ok(outcome(
                value,
                "step",
                fid.clone(),
                Some(PlanningChanged {
                    kind: "step",
                    project_id: Some(project_id),
                    plan_id: None,
                    feature_id: Some(fid),
                    revision: Some(revision),
                }),
            ))
        }
        "taskdock_add_progress_note" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let project_id = require_str(args, "project_id")?;
            ensure_grant(ctx, conn, &project_id)?;
            let feature_id = arg_str(args, "feature_id").map(str::to_string);
            let message = require_str(args, "message")?;
            let a = crate::commands::planning::add_note_tx(
                conn,
                project_id.clone(),
                feature_id.clone(),
                message,
            )?;
            let value = serde_json::to_value(&a).map_err(AppError::from)?;
            Ok(outcome(
                value,
                "activity",
                a.id.clone(),
                Some(PlanningChanged {
                    kind: "activity",
                    project_id: Some(project_id),
                    plan_id: None,
                    feature_id,
                    revision: None,
                }),
            ))
        }
        "taskdock_link_agent_session" | "taskdock_unlink_agent_session" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let feature_id = require_str(args, "feature_id")?;
            let agent_source = require_str(args, "agent_source")?;
            let session_id = require_str(args, "session_id")?;
            if agent_source.chars().count() > 64 {
                return Err(ToolError::Failed(AppError::Validation(
                    "agent_source 超过 64 字符".into(),
                )));
            }
            if session_id.chars().count() > 256 {
                return Err(ToolError::Failed(AppError::Validation(
                    "session_id 超过 256 字符".into(),
                )));
            }
            let project_id = project_of_feature(conn, &feature_id)?;
            ensure_grant(ctx, conn, &project_id)?;
            let now = crate::agents::now_iso();
            if name == "taskdock_link_agent_session" {
                // UNIQUE(feature_id, agent_source, session_id)：重复 link 刷新状态与时间
                conn.execute(
                        "INSERT INTO feature_agent_links (id, feature_id, agent_source, session_id, status, last_event_at, created_at)
                         VALUES (?1, ?2, ?3, ?4, 'linked', ?5, ?5)
                         ON CONFLICT(feature_id, agent_source, session_id)
                         DO UPDATE SET status = 'linked', last_event_at = excluded.last_event_at",
                        rusqlite::params![
                            uuid::Uuid::new_v4().to_string(),
                            feature_id,
                            agent_source,
                            session_id,
                            now
                        ],
                    )
                    .map_err(AppError::from)?;
            } else {
                let n = conn
                    .execute(
                        "UPDATE feature_agent_links SET status = 'unlinked', last_event_at = ?4
                             WHERE feature_id = ?1 AND agent_source = ?2 AND session_id = ?3",
                        rusqlite::params![feature_id, agent_source, session_id, now],
                    )
                    .map_err(AppError::from)?;
                if n == 0 {
                    return Err(ToolError::Failed(AppError::Validation(format!(
                        "未找到关联记录: {agent_source}/{session_id}"
                    ))));
                }
            }
            let value = agent_links_of(conn, &feature_id)?;
            Ok(outcome(
                value,
                "feature",
                feature_id.clone(),
                Some(PlanningChanged {
                    kind: "feature",
                    project_id: Some(project_id),
                    plan_id: None,
                    feature_id: Some(feature_id),
                    revision: None,
                }),
            ))
        }
        "taskdock_submit_for_review" => {
            let conn = write_conn
                .ok_or_else(|| ToolError::Failed(AppError::Validation("缺少写事务".into())))?;
            let feature_id = require_str(args, "feature_id")?;
            let expected = require_revision(args)?;
            let project_id = project_of_feature(conn, &feature_id)?;
            ensure_grant(ctx, conn, &project_id)?;
            let f = crate::commands::planning::submit_for_review_tx(
                conn,
                feature_id.clone(),
                Some(expected),
                arg_str(args, "note").map(str::to_string),
            )?;
            let (fid, revision) = (f.id.clone(), f.revision);
            let value = serde_json::to_value(&f).map_err(AppError::from)?;
            Ok(outcome(
                value,
                "feature",
                fid.clone(),
                Some(PlanningChanged {
                    kind: "feature",
                    project_id: Some(project_id),
                    plan_id: None,
                    feature_id: Some(fid),
                    revision: Some(revision),
                }),
            ))
        }
        other => {
            // 资源扩展工具：授权、版本校验与业务写入在各子模块内完成，
            // 但审计、幂等、事务与事件广播仍由本文件统一处理。
            if let Some(outcome) =
                crate::mcp::task_tools::call(ctx, other, args, write_conn)?
            {
                return Ok(outcome);
            }
            if let Some(outcome) =
                crate::mcp::note_tools::call(ctx, other, args, write_conn)?
            {
                return Ok(outcome);
            }
            if let Some(outcome) =
                crate::mcp::workflow_tools::call(ctx, other, args, write_conn)?
            {
                return Ok(outcome);
            }
            if let Some(outcome) =
                crate::mcp::workspace_tools::call(ctx, other, args, write_conn)?
            {
                return Ok(outcome);
            }
            if let Some(outcome) =
                crate::mcp::knowledge_tools::call(ctx, other, args, write_conn)?
            {
                return Ok(outcome);
            }
            if let Some(outcome) =
                crate::mcp::capability_tools::call(ctx, other, args, write_conn)?
            {
                return Ok(outcome);
            }
            Err(ToolError::Failed(AppError::Validation(format!(
                "未知工具: {other}"
            ))))
        },
    }
}

// ── MCP results 封装 + 审计/幂等 ────────────────────────────────────

fn mcp_result(value: &Value, is_error: bool) -> Value {
    let text = serde_json::to_string_pretty(value).unwrap_or_else(|_| "{}".into());
    mcp_text_result(text, is_error)
}

fn mcp_text_result(text: String, is_error: bool) -> Value {
    json!({
        "content": [ { "type": "text", "text": text } ],
        "isError": is_error,
    })
}

/// 执行一次 tools/call：幂等重放 → 授权 → 执行 → 审计 → 广播 planning-changed。
/// 返回 MCP tools/call result；授权/身份失败以 Err(ToolRpcError) 交由协议层。
pub fn run_tool_call(
    ctx: &ToolCtx,
    name: &str,
    args: &Value,
) -> Result<Value, crate::mcp::bridge::ToolRpcError> {
    use crate::mcp::bridge::ToolRpcError;
    // 整次工具调用计时： early return / 失败路径由 Drop 兜底记录一次耗时。
    let _timer = crate::diagnostics::metrics::OperationTimer::new("mcp", "tool_call");
    let Some(def) = tool_defs().iter().find(|t| t.name == name) else {
        return Err(ToolRpcError {
            code: crate::mcp::protocol::INVALID_PARAMS,
            message: format!("未知工具: {name}（见 tools/list）"),
            data: Value::Null,
        });
    };
    let ctx = refreshed_context(ctx)?;
    // 统一执行边界：disabled/revoked 身份不得调用任何业务工具。
    // 放在这里而不是各工具内，避免新增工具遗忘 scope 校验。
    if ctx.agent.scope == auth::McpScope::Disabled {
        // 拒绝也写审计：disabled/revoked 尝试同样属于安全事件。审计写入失败时
        // 用统一错误返回，不静默吞掉。
        let request_id = request_id_of(args);
        audit_tool_failure(
            &ctx,
            name,
            &request_id,
            &ToolError::Authz("Agent 已被禁用或撤销".into()),
        )?;
        return Err(ToolRpcError {
            code: crate::mcp::protocol::ERR_FORBIDDEN,
            message: "Agent 已被禁用或撤销".into(),
            data: Value::Null,
        });
    }
    let request_id = request_id_of(args);

    if def.write {
        enum WriteResult {
            Fresh(CallOutcome),
            Replay(Value),
        }

        // ── 操作生命周期（v86）──
        // 幂等重放不得创建第二份 Operation：先做一次只读预检（索引命中），
        // 命中则本次请求不建操作；事务内仍会再校验一次，防并发竞态。
        let is_replay = if request_id.is_empty() {
            false
        } else {
            ctx.db
                .with_read(|conn| {
                    audit::find_replay_entry(conn, &ctx.agent.row_id, name, &request_id)
                })
                .map(|found| found.is_some())
                .unwrap_or(false)
        };
        let operation = if is_replay {
            None
        } else {
            let mut target = operation_target(name, args);
            // 计划写工具只带 plan_id：启动时先解析所属项目根，让「运行中」的操作记录
            // 也带正确 project_id（冲突/失败时前端能定位到项目）。解析失败留空，
            // 成功提交时由 OperationResult 再绑定。
            if target.0 == "plan" && target.2.is_empty() && !target.1.is_empty() {
                let plan_id = target.1.clone();
                let root = ctx
                    .db
                    .with_read(|conn| {
                        crate::project_hub::service::resolve_project_root(conn, &plan_id)
                    })
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                target.2 = root;
            }
            // 领域写工具可能传项目根或计划 ID；运行中操作必须记录真实项目根。
            if crate::agent_access::domain_mcp::write_operation(name).is_some()
                && !target.2.is_empty()
            {
                let raw = target.2.clone();
                let root = ctx
                    .db
                    .with_read(|conn| {
                        crate::agent_access::permissions::resolve_project_root(conn, &raw)
                    })
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                if !root.is_empty() {
                    target.2 = root;
                }
            }
            operations::try_start(
                &ctx.db,
                &Principal::agent(
                    ctx.agent.row_id.clone(),
                    ctx.agent.agent_id.clone(),
                    Source::Mcp,
                ),
                &operations::OperationInput {
                    action: name,
                    resource_kind: &target.0,
                    resource_id: &target.1,
                    project_id: &target.2,
                    request_id: &request_id,
                    detail: "",
                },
            )
        };
        let operation_id = operation
            .as_ref()
            .map(|op| op.id.clone())
            .unwrap_or_default();
        // 租约：`operations::start` 已把本进程操作登记到共享调度器，
        // 长工具执行期间由它统一续租（不为单次调用创建线程）。
        let mut completed_operation: Option<operations::AgentOperation> = None;

        let fingerprint = request_fingerprint(args);
        // 已进入写事务前的真实阶段（UI 显示「正在写入」，不是估算进度）。
        if !operation_id.is_empty() {
            let _ = operations::update_phase(
                &ctx.db,
                &operation_id,
                operations::OperationPhase::Writing,
            );
        }
        let mut tool_error = None;
        let transaction = ctx.db.with_transaction(|conn| {
            let current_agent = auth::find_active_agent_by_row_id(conn, &ctx.agent.row_id)?;
            let Some(agent) = current_agent else {
                tool_error = Some(ToolError::Authz("Agent 凭据已撤销或不存在".into()));
                return Err(AppError::Validation("MCP Agent 已撤销".into()));
            };
            let tx_ctx = ToolCtx {
                db: ctx.db.clone(),
                agent,
                emit: ctx.emit.clone(),
            };

            if !request_id.is_empty() {
                if let Some(replay) =
                    audit::find_replay_entry(conn, &tx_ctx.agent.row_id, name, &request_id)?
                {
                    if let Err(error) = authorize_replay(&tx_ctx, conn, name, args, &replay) {
                        tool_error = Some(error);
                        return Err(AppError::Validation("MCP 重放授权失败".into()));
                    }
                    match fingerprint_from_audit_detail(&replay.detail) {
                        Some(saved) if saved == fingerprint.as_str() => {}
                        Some(_) => {
                            tool_error = Some(ToolError::Failed(AppError::Validation(
                                "requestId 已用于不同参数，请为新操作使用新的 requestId".into(),
                            )));
                            return Err(AppError::Validation("MCP requestId 参数冲突".into()));
                        }
                        None => {
                            tool_error = Some(ToolError::Failed(AppError::Validation(
                                "旧幂等记录没有参数摘要，无法安全重放；请使用新的 requestId".into(),
                            )));
                            return Err(AppError::Validation(
                                "MCP 旧 requestId 缺少参数摘要".into(),
                            ));
                        }
                    }
                    if replay.result_json.is_empty() {
                        tool_error = Some(ToolError::Failed(AppError::Validation(
                            "幂等审计结果为空，拒绝重新执行以避免重复写入".into(),
                        )));
                        return Err(AppError::Validation("MCP 幂等审计结果为空".into()));
                    }
                    let value = match serde_json::from_str(&replay.result_json) {
                        Ok(value) => value,
                        Err(_) => {
                            tool_error = Some(ToolError::Failed(AppError::Validation(
                                "幂等审计结果无法解析，拒绝重新执行".into(),
                            )));
                            return Err(AppError::Validation("MCP 幂等审计结果无法解析".into()));
                        }
                    };
                    return Ok(WriteResult::Replay(value));
                }
            }

            match call(&tx_ctx, name, args, Some(conn)) {
                Ok(outcome) => {
                    let result_json = serde_json::to_string(&outcome.value)?;
                    let revision = outcome.changed.as_ref().and_then(|c| c.revision);
                    let base_detail = match revision {
                        Some(rev) => format!("ok revision={rev}"),
                        None => "ok".to_string(),
                    };
                    let detail = if request_id.is_empty() {
                        base_detail
                    } else {
                        format!("{base_detail} request_sha256={fingerprint}")
                    };
                    let entry = AuditEntry {
                        agent_row_id: Some(&tx_ctx.agent.row_id),
                        agent_id: &tx_ctx.agent.agent_id,
                        action: name,
                        entity_type: outcome.entity_type,
                        entity_id: &outcome.entity_id,
                        request_id: &request_id,
                        success: true,
                        authz: true,
                        detail: &detail,
                        result_json: &result_json,
                    };
                    audit::write(conn, &entry)?;
                    // 操作完成与业务写入、审计**同一事务**提交：
                    // 业务回滚时 committed 一并回滚，不会出现「失败却显示成功」。
                    if !operation_id.is_empty() {
                        let mut result = operations::OperationResult::new()
                            .resource(outcome.entity_type, &outcome.entity_id)
                            .revision(revision);
                        if let Some(pid) =
                            outcome.changed.as_ref().and_then(|c| c.project_id.as_deref())
                        {
                            result = result.project(pid);
                        }
                        match operations::complete_tx(conn, &operation_id, &result) {
                            Ok(done) => completed_operation = done,
                            // 操作状态写失败不得回滚已成功的业务写入：保持 running，
                            // 租约到期后由恢复逻辑收敛为 interrupted。
                            Err(err) => tracing::warn!(
                                operation_id = %operation_id,
                                "MCP 操作完成状态未能随业务提交: {err}"
                            ),
                        }
                    }
                    Ok(WriteResult::Fresh(outcome))
                }
                Err(error) => {
                    tool_error = Some(error);
                    Err(AppError::Validation("MCP 写事务失败，已回滚".into()))
                }
            }
        });

        if let Some(error) = tool_error {
            if let ToolError::Failed(app_err) = &error {
                crate::diagnostics::metrics::record_failure("mcp", "tool_call", app_err);
            }
            // 业务事务已回滚：操作按真实错误收敛（冲突 → conflict，其余 → failed）。
            if !operation_id.is_empty() {
                let app_err = match &error {
                    ToolError::Authz(message) => AppError::Forbidden(message.clone()),
                    ToolError::Failed(AppError::Conflict(message)) => {
                        AppError::Conflict(message.clone())
                    }
                    ToolError::Failed(AppError::Validation(message)) => {
                        AppError::Validation(message.clone())
                    }
                    ToolError::Failed(AppError::NotFound(message)) => {
                        AppError::NotFound(message.clone())
                    }
                    ToolError::Failed(other) => AppError::Unavailable(other.user_message()),
                };
                let _ = operations::fail(&ctx.db, &operation_id, &app_err);
            }
            audit_tool_failure(&ctx, name, &request_id, &error)?;
            return tool_error_response(&ctx, error);
        }
        let result = transaction.map_err(|_| ToolRpcError {
            code: crate::mcp::protocol::INTERNAL_ERROR,
            message: "MCP 写入及其审计未能持久化，事务已回滚".into(),
            data: Value::Null,
        })?;
        return match result {
            WriteResult::Replay(value) => {
                if !operation_id.is_empty() {
                    // 预检后并发竞态退化为重放：如实记录，但绝不重复写业务数据。
                    let _ = operations::complete(
                        &ctx.db,
                        &operation_id,
                        &operations::OperationResult::new().detail("幂等重放，未重复写入"),
                    );
                }
                Ok(mcp_result(&value, false))
            }
            WriteResult::Fresh(outcome) => {
                if let Some(op) = &completed_operation {
                    operations::notify(op);
                }
                if let Some(changed) = outcome.changed {
                    (ctx.emit)(changed);
                }
                Ok(mcp_result(&outcome.value, false))
            }
        };
    }

    match call(&ctx, name, args, None) {
        Ok(outcome) => {
            let entry = AuditEntry {
                agent_row_id: Some(&ctx.agent.row_id),
                agent_id: &ctx.agent.agent_id,
                action: name,
                entity_type: outcome.entity_type,
                entity_id: &outcome.entity_id,
                request_id: "",
                success: true,
                authz: true,
                detail: "ok",
                result_json: "",
            };
            ctx.db
                .with_conn(|conn| audit::write(conn, &entry))
                .map_err(|_| ToolRpcError {
                    code: crate::mcp::protocol::INTERNAL_ERROR,
                    message: "MCP 读取审计未能持久化".into(),
                    data: Value::Null,
                })?;
            if matches!(name, "taskdock_get_project_context" | "taskdock_get_relevant_context") {
                match arg_str(args, "format") {
                    Some("compact_json") => return Ok(mcp_text_result(outcome.value.to_string(), false)),
                    Some("markdown") => {
                        if let Some(markdown) = outcome.value.get("markdown").and_then(Value::as_str) {
                            return Ok(mcp_text_result(markdown.to_string(), false));
                        }
                    }
                    _ => {}
                }
            }
            Ok(mcp_result(&outcome.value, false))
        }
        Err(error) => {
            if let ToolError::Failed(app_err) = &error {
                crate::diagnostics::metrics::record_failure("mcp", "tool_call", app_err);
            }
            audit_tool_failure(&ctx, name, "", &error)?;
            tool_error_response(&ctx, error)
        }
    }
}

fn audit_tool_failure(
    ctx: &ToolCtx,
    name: &str,
    request_id: &str,
    error: &ToolError,
) -> Result<(), crate::mcp::bridge::ToolRpcError> {
    use crate::mcp::bridge::ToolRpcError;
    let (detail, authz) = match error {
        ToolError::Authz(_) => ("authorization_denied".to_string(), false),
        ToolError::Failed(error) => (error.code().to_string(), true),
    };
    let entry = AuditEntry {
        agent_row_id: Some(&ctx.agent.row_id),
        agent_id: &ctx.agent.agent_id,
        action: name,
        entity_type: "",
        entity_id: "",
        request_id,
        success: false,
        authz,
        detail: &detail,
        result_json: "",
    };
    ctx.db
        .with_conn(|conn| audit::write(conn, &entry))
        .map_err(|_| ToolRpcError {
            code: crate::mcp::protocol::INTERNAL_ERROR,
            message: "MCP 操作失败，且失败审计未能持久化".into(),
            data: Value::Null,
        })
}

fn tool_error_response(
    ctx: &ToolCtx,
    error: ToolError,
) -> Result<Value, crate::mcp::bridge::ToolRpcError> {
    use crate::mcp::bridge::ToolRpcError;
    match error {
        ToolError::Authz(message) => Err(ToolRpcError {
            code: crate::mcp::protocol::ERR_FORBIDDEN,
            message,
            data: json!({ "agent_id": ctx.agent.agent_id }),
        }),
        ToolError::Failed(error) => {
            let message = error.user_message();
            Ok(mcp_result(
                &json!({ "error": error.code(), "message": message }),
                true,
            ))
        }
    }
}

/// `planning-changed` 事件名（与前端 bridge.ts 契约一致）。
pub const EVENT_NAME: &str = PLANNING_CHANGED_EVENT;
