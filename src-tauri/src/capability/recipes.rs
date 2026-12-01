//! 能力配方：把知识检索、外部 MCP 工具与结果沉淀编排为可重复执行的模板。
//!
//! 与工作流引擎的分工：
//! - 工作流步骤是导航/建任务/场景/恢复现场（`workflows::StepType` 白名单）；
//! - 配方只负责「模板 + 参数 + 顺序调度 + 运行记录」，**不复制**步骤执行逻辑；
//! - 知识检索 / MCP 调用 / 写笔记统一由 [`super::steps`] 的公共执行器完成，
//!   未来工作流需要同类步骤时调用同一执行器，不形成第二套长期并行的执行系统；
//! - 高风险 MCP 步骤执行前必须整次确认；失败即停止并留下逐步骤记录。

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::steps::{
    cap_step_output, execute_step, CapabilityStep as RecipeStep,
};
use super::mcp_auth;
use super::{check_project, check_text, now_iso, truncate_chars};

const MAX_STEPS: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recipe {
    pub id: String,
    pub name: String,
    pub description: String,
    pub project_id: Option<String>,
    pub enabled: bool,
    pub steps: Vec<RecipeStep>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub project_id: Option<String>,
    pub enabled: bool,
    pub step_count: usize,
    pub last_run_status: Option<String>,
    pub last_run_at: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub steps: Vec<RecipeStep>,
}

pub fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeRunStepLog {
    pub index: usize,
    pub step_type: String,
    pub status: String,
    pub detail: String,
    pub output: Value,
    pub duration_ms: i64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeRun {
    pub id: String,
    pub recipe_id: String,
    pub recipe_name: String,
    pub status: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub steps: Vec<RecipeRunStepLog>,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeRunSummary {
    pub id: String,
    pub recipe_id: String,
    pub recipe_name: String,
    pub status: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub error: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeRunPage {
    pub items: Vec<RecipeRunSummary>,
    pub total: i64,
    pub offset: usize,
    pub limit: usize,
    pub has_more: bool,
}

/// `run` 入参：步骤索引 + 一次性授权令牌；不接受 `confirmed=true` 布尔绕过。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeApprovalInput {
    pub index: usize,
    #[serde(default)]
    pub authorization_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipePlanStep {
    pub index: usize,
    #[serde(rename = "type")]
    pub kind: String,
    pub label: String,
    pub requires_confirmation: bool,
    pub risk_level: String,
    pub warnings: Vec<String>,
    /// prepare 阶段为需要确认的步骤下发的一次性授权令牌；无需确认时为 null。
    pub authorization_id: Option<String>,
}

/// `prepare_run` 返回的运行计划：步骤清单、阻断状态与阻断原因；不产生外部副作用。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeRunPlan {
    pub recipe_id: String,
    pub project_id: Option<String>,
    pub scope_kind: String,
    pub steps: Vec<RecipePlanStep>,
    pub blocked: bool,
    pub block_reasons: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecipeExport {
    version: u32,
    name: String,
    description: String,
    steps: Vec<RecipeStep>,
    /// 导出时是否把敏感参数值替换为 `***`（默认是）。
    #[serde(default)]
    secret_args_redacted: bool,
}

fn is_secret_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    [
        "token",
        "secret",
        "password",
        "passwd",
        "api_key",
        "apikey",
        "credential",
        "authorization",
        "auth",
    ]
    .iter()
    .any(|needle| key.contains(needle))
}

fn redact_secret_args(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if is_secret_key(key) && !item.is_null() {
                    *item = Value::String("***".into());
                } else {
                    redact_secret_args(item);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                redact_secret_args(item);
            }
        }
        _ => {}
    }
}

// ── 持久化 ─────────────────────────────────────────────────────────

const RECIPE_COLUMNS: &str =
    "id, name, description, project_id, enabled, steps_json, created_at, updated_at";

fn row_to_recipe(row: &rusqlite::Row<'_>) -> rusqlite::Result<Recipe> {
    let raw: String = row.get(5)?;
    Ok(Recipe {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        project_id: row.get(3)?,
        enabled: row.get::<_, i64>(4)? != 0,
        steps: serde_json::from_str(&raw).unwrap_or_default(),
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn read_recipe(conn: &Connection, id: &str) -> AppResult<Recipe> {
    conn.query_row(
        &format!("SELECT {RECIPE_COLUMNS} FROM capability_recipes WHERE id=?1"),
        [id],
        row_to_recipe,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("能力配方不存在: {id}")))
}

fn validate_steps(db: &Db, steps: &[RecipeStep]) -> AppResult<()> {
    if steps.is_empty() {
        return Err(AppError::Validation("配方至少需要 1 个步骤".into()));
    }
    if steps.len() > MAX_STEPS {
        return Err(AppError::Validation(format!("配方最多 {MAX_STEPS} 个步骤")));
    }
    db.with_read(|conn| {
        for step in steps {
            match step {
                RecipeStep::KnowledgeSearch { kb_ids, query, limit } => {
                    if query.trim().is_empty() || query.chars().count() > 200 {
                        return Err(AppError::Validation(
                            "知识检索步骤的查询词必须为 1~200 字符".into(),
                        ));
                    }
                    if kb_ids.len() > 20 {
                        return Err(AppError::Validation("知识检索最多绑定 20 个知识库".into()));
                    }
                    for id in kb_ids {
                        let exists: bool = conn.query_row(
                            "SELECT EXISTS(SELECT 1 FROM knowledge_bases WHERE id=?1)",
                            [id],
                            |r| r.get(0),
                        )?;
                        if !exists {
                            return Err(AppError::NotFound(format!("知识库不存在: {id}")));
                        }
                    }
                    if !(1..=20).contains(limit) {
                        return Err(AppError::Validation(
                            "知识检索条数必须在 1~20 之间".into(),
                        ));
                    }
                }
                RecipeStep::McpTool {
                    server_id,
                    tool_name,
                    args,
                    ..
                } => {
                    let exists: bool = conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM external_mcp_servers WHERE id=?1)",
                        [server_id],
                        |r| r.get(0),
                    )?;
                    if !exists {
                        return Err(AppError::NotFound(format!(
                            "外部 MCP Server 不存在: {server_id}"
                        )));
                    }
                    if tool_name.trim().is_empty() || tool_name.chars().count() > 200 {
                        return Err(AppError::Validation("MCP 工具名称必须为 1~200 字符".into()));
                    }
                    if !args.is_object() {
                        return Err(AppError::Validation("MCP 工具参数必须是 JSON 对象".into()));
                    }
                    let serialized = args.to_string();
                    if serialized.len() > 64 * 1024 {
                        return Err(AppError::Validation("MCP 工具参数超过 64 KiB".into()));
                    }
                }
                RecipeStep::SaveNote { title } => {
                    check_text(title, "笔记标题", 200)?;
                }
            }
        }
        Ok(())
    })
}

pub fn list_impl(db: &Db) -> AppResult<Vec<RecipeSummary>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&format!(
            "SELECT {RECIPE_COLUMNS} FROM capability_recipes ORDER BY updated_at DESC, name"
        ))?;
        let recipes = stmt
            .query_map([], row_to_recipe)?
            .collect::<Result<Vec<_>, _>>()?;
        let mut out = Vec::new();
        for recipe in recipes {
            let last: Option<(String, String)> = conn
                .query_row(
                    "SELECT status, started_at FROM capability_recipe_runs WHERE recipe_id=?1 \
                     ORDER BY started_at DESC LIMIT 1",
                    [&recipe.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            out.push(RecipeSummary {
                id: recipe.id,
                name: recipe.name,
                description: recipe.description,
                project_id: recipe.project_id,
                enabled: recipe.enabled,
                step_count: recipe.steps.len(),
                last_run_status: last.as_ref().map(|v| v.0.clone()),
                last_run_at: last.map(|v| v.1),
                updated_at: recipe.updated_at,
            });
        }
        Ok(out)
    })
}

pub fn get_impl(db: &Db, id: &str) -> AppResult<Recipe> {
    db.with_read(|conn| read_recipe(conn, id))
}

pub fn save_impl(db: &Db, input: RecipeInput) -> AppResult<Recipe> {
    let name = check_text(&input.name, "配方名称", 80)?;
    if input.description.chars().count() > 1000 {
        return Err(AppError::Validation("配方描述超过 1000 字符".into()));
    }
    validate_steps(db, &input.steps)?;
    let steps_json = serde_json::to_string(&input.steps)?;
    let now = now_iso();
    db.with_conn(|conn| {
        let project_id = check_project(conn, input.project_id.as_deref())?;
        if let Some(id) = &input.id {
            let n = conn.execute(
                "UPDATE capability_recipes SET name=?2, description=?3, project_id=?4, enabled=?5, \
                 steps_json=?6, updated_at=?7 WHERE id=?1",
                params![
                    id,
                    name,
                    input.description.trim(),
                    project_id,
                    i64::from(input.enabled),
                    steps_json,
                    now
                ],
            )?;
            if n == 0 {
                return Err(AppError::NotFound(format!("能力配方不存在: {id}")));
            }
            read_recipe(conn, id)
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO capability_recipes(id,name,description,project_id,enabled,steps_json,created_at,updated_at) \
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?7)",
                params![
                    id,
                    name,
                    input.description.trim(),
                    project_id,
                    i64::from(input.enabled),
                    steps_json,
                    now
                ],
            )?;
            read_recipe(conn, &id)
        }
    })
}

pub fn delete_impl(db: &Db, id: &str) -> AppResult<bool> {
    db.with_conn(|conn| {
        let n = conn.execute("DELETE FROM capability_recipes WHERE id=?1", [id])?;
        if n == 0 {
            return Err(AppError::NotFound(format!("能力配方不存在: {id}")));
        }
        Ok(true)
    })
}

pub fn duplicate_impl(db: &Db, id: &str) -> AppResult<Recipe> {
    let source = get_impl(db, id)?;
    save_impl(
        db,
        RecipeInput {
            id: None,
            name: format!("{}（副本）", source.name),
            description: source.description,
            project_id: source.project_id,
            enabled: false,
            steps: source.steps,
        },
    )
}

pub fn export_impl(db: &Db, id: &str, include_secret_args: bool) -> AppResult<String> {
    let recipe = get_impl(db, id)?;
    let mut steps = recipe.steps;
    if !include_secret_args {
        for step in &mut steps {
            if let RecipeStep::McpTool { args, .. } = step {
                redact_secret_args(args);
            }
        }
    }
    serde_json::to_string_pretty(&RecipeExport {
        version: 1,
        name: recipe.name,
        description: recipe.description,
        steps,
        secret_args_redacted: !include_secret_args,
    })
    .map_err(AppError::from)
}

pub fn import_impl(db: &Db, raw: &str) -> AppResult<Recipe> {
    if raw.len() > 512 * 1024 {
        return Err(AppError::Validation("配方 JSON 超过 512 KiB".into()));
    }
    let parsed: RecipeExport = serde_json::from_str(raw)
        .map_err(|e| AppError::Validation(format!("配方 JSON 解析失败: {e}")))?;
    if parsed.version != 1 {
        return Err(AppError::Validation(format!(
            "不支持的配方版本: {}",
            parsed.version
        )));
    }
    save_impl(
        db,
        RecipeInput {
            id: None,
            name: parsed.name,
            description: parsed.description,
            project_id: None,
            enabled: false,
            steps: parsed.steps,
        },
    )
}

// ── 执行 ───────────────────────────────────────────────────────────
//
// 步骤执行统一委托 `capability::steps`；本模块只保留模板校验、整次确认与运行记录。

/// 解析运行作用域：项目配方必须在归属项目内运行；全局模板按传入 `projectId` 决定可读私有资源范围。
fn resolve_run_scope(recipe: &Recipe, requested: Option<&str>) -> AppResult<Option<String>> {
    match recipe.project_id.as_deref() {
        Some(owned) => {
            if let Some(req) = requested.map(str::trim).filter(|v| !v.is_empty()) {
                if req != owned {
                    return Err(AppError::Validation(format!(
                        "项目配方只能在归属项目 {owned} 内运行"
                    )));
                }
            }
            Ok(Some(owned.to_string()))
        }
        None => Ok(requested
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)),
    }
}

struct StepPlan {
    blocks: Vec<String>,
    warnings: Vec<String>,
    risk_level: String,
    requires_confirmation: bool,
    label: String,
}

/// 只读检查单个步骤在当前作用域下的阻断项与风险等级；不发起任何外部调用。
fn inspect_step(
    conn: &Connection,
    step: &RecipeStep,
    effective: Option<&str>,
) -> AppResult<StepPlan> {
    let mut blocks = Vec::new();
    let mut warnings = Vec::new();
    let mut risk_level = "low".to_string();
    let mut requires_confirmation = false;
    let label;

    match step {
        RecipeStep::KnowledgeSearch { kb_ids, query, .. } => {
            label = format!("知识检索：{query}");
            if query.trim().is_empty() {
                blocks.push("知识检索步骤查询词为空".into());
            }
            for kb_id in kb_ids {
                let row: Option<(String, Option<String>, Option<String>)> = conn
                    .query_row(
                        "SELECT kind, project_id, workspace_id FROM knowledge_bases WHERE id=?1",
                        [kb_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                match row {
                    None => blocks.push(format!("知识库不存在: {kb_id}")),
                    Some((kind, kb_project, kb_ws)) => {
                        let is_global =
                            kind == "personal" && kb_project.is_none() && kb_ws.is_none();
                        if !is_global {
                            match effective {
                                None => blocks.push(format!(
                                    "全局模板读取项目私有知识库 {kb_id}，但未传 projectId"
                                )),
                                Some(ep)
                                    if kb_project.as_deref() != Some(ep)
                                        && kb_ws.as_deref() != Some(ep) =>
                                {
                                    blocks.push(format!("知识库 {kb_id} 不在当前项目作用域"));
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
        }
        RecipeStep::McpTool {
            server_id,
            tool_name,
            args,
            ..
        } => {
            let row: Option<(String, i64, String)> = conn
                .query_row(
                    "SELECT name, enabled, tools_json FROM external_mcp_servers WHERE id=?1",
                    [server_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            match row {
                None => {
                    blocks.push(format!("MCP Server 不存在: {server_id}"));
                    label = format!("MCP 工具：{server_id}/{tool_name}");
                }
                Some((name, enabled, tools_json)) => {
                    label = format!("MCP 工具：{name}/{tool_name}");
                    if enabled == 0 {
                        blocks.push(format!("Server 已禁用: {name} ({server_id})"));
                    }
                    if !args.is_object() {
                        blocks.push("MCP 工具参数必须是 JSON 对象".into());
                    }
                    if args.to_string().chars().count() > 4000 {
                        blocks.push("MCP 工具参数超出 4000 字符上限".into());
                    }
                    // 风险等级只读自 Server 快照；最终判定仍由策略入口统一处理。
                    let tools: Vec<Value> = serde_json::from_str(&tools_json).unwrap_or_default();
                    let snapshot = tools
                        .iter()
                        .find(|t| t.get("name").and_then(Value::as_str) == Some(tool_name.as_str()));
                    risk_level = snapshot
                        .and_then(|t| t.get("riskLevel").and_then(Value::as_str))
                        .map(str::to_string)
                        .unwrap_or_else(|| {
                            super::external_mcp::assess_tool_risk(
                                tool_name,
                                "",
                                &Value::Null,
                            )
                            .0
                        });
                    requires_confirmation = risk_level != "low";
                    if requires_confirmation {
                        warnings.push(format!("风险等级 {risk_level}，执行前需要用户确认"));
                    }
                }
            }
        }
        RecipeStep::SaveNote { title } => {
            label = format!("保存笔记：{title}");
            if title.trim().is_empty() {
                blocks.push("保存笔记步骤标题为空".into());
            }
        }
    }

    Ok(StepPlan {
        blocks,
        warnings,
        risk_level,
        requires_confirmation,
        label,
    })
}

/// 运行前计划：校验作用域、可用性与参数合法性，返回步骤清单与阻断原因；不产生外部副作用。
pub fn prepare_run_impl(
    db: &Db,
    id: &str,
    project_id: Option<&str>,
) -> AppResult<RecipeRunPlan> {
    let recipe = get_impl(db, id)?;
    let effective = resolve_run_scope(&recipe, project_id)?;

    let mut block_reasons: Vec<String> = Vec::new();
    if !recipe.enabled {
        block_reasons.push("配方已禁用".into());
    }

    let mut prepared: Vec<(StepPlan, RecipeStep)> = Vec::new();
    db.with_read(|conn| {
        for step in recipe.steps.iter() {
            let plan = inspect_step(conn, step, effective.as_deref())?;
            block_reasons.extend(plan.blocks.iter().cloned());
            prepared.push((plan, step.clone()));
        }
        Ok::<_, AppError>(())
    })?;

    let steps = prepared
        .into_iter()
        .enumerate()
        .map(|(index, (plan, step))| {
            // 需要确认且本步未被阻断时，由 prepare 阶段签发一次性令牌；
            // 阻断步骤不下发令牌，避免用户在不可运行的计划上确认。
            let mut authorization_id: Option<String> = None;
            if plan.requires_confirmation && plan.blocks.is_empty() {
                if let RecipeStep::McpTool {
                    server_id,
                    tool_name,
                    args,
                    ..
                } = &step
                {
                    authorization_id = Some(mcp_auth::issue(
                        db,
                        "recipe_run",
                        server_id,
                        tool_name,
                        &args.to_string(),
                        &plan.risk_level,
                    )?);
                }
            }
            Ok::<RecipePlanStep, AppError>(RecipePlanStep {
                index,
                kind: step.kind().to_string(),
                label: plan.label,
                requires_confirmation: plan.requires_confirmation,
                risk_level: plan.risk_level,
                warnings: plan.warnings,
                authorization_id,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;

    Ok(RecipeRunPlan {
        recipe_id: recipe.id,
        project_id: effective,
        scope_kind: if recipe.project_id.is_some() { "project" } else { "global" }.into(),
        steps,
        blocked: !block_reasons.is_empty(),
        block_reasons,
    })
}

pub fn run_impl(
    db: &Db,
    id: &str,
    project_id: Option<&str>,
    approvals: Vec<RecipeApprovalInput>,
) -> AppResult<RecipeRun> {
    let recipe = get_impl(db, id)?;
    if !recipe.enabled {
        return Err(AppError::Validation("配方已禁用，请先启用".into()));
    }
    let effective = resolve_run_scope(&recipe, project_id)?;

    // 运行前复核作用域/可用性/参数合法性；硬阻断落一条失败运行记录，不执行任何步骤。
    let mut block_reasons: Vec<String> = Vec::new();
    db.with_read(|conn| {
        for step in &recipe.steps {
            let plan = inspect_step(conn, step, effective.as_deref())?;
            block_reasons.extend(plan.blocks);
        }
        Ok::<_, AppError>(())
    })?;

    let approval_map: HashMap<usize, Option<String>> = approvals
        .into_iter()
        .map(|a| {
            (
                a.index,
                a.authorization_id
                    .map(|v| v.trim().to_string())
                    .filter(|v| !v.is_empty()),
            )
        })
        .collect();

    let run_id = uuid::Uuid::new_v4().to_string();
    let started_at = now_iso();

    if !block_reasons.is_empty() {
        let finished_at = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO capability_recipe_runs(id,recipe_id,status,started_at,finished_at,steps_json,error) \
                 VALUES (?1,?2,'failed',?3,?4,'[]',?5)",
                params![run_id, id, started_at, finished_at, block_reasons.join("；")],
            )?;
            Ok::<_, AppError>(())
        })?;
        return get_run_impl(db, &run_id);
    }

    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO capability_recipe_runs(id,recipe_id,status,started_at,finished_at,steps_json,error) \
             VALUES (?1,?2,'running',?3,NULL,'[]','')",
            params![run_id, id, started_at],
        )?;
        Ok::<_, AppError>(())
    })?;

    let mut logs: Vec<RecipeRunStepLog> = Vec::new();
    let mut failure: Option<String> = None;
    let mut indeterminate = false;

    for (index, step) in recipe.steps.iter().enumerate() {
        // 取消后不得启动后续步骤。
        let cancelled = db
            .with_read(|conn| {
                Ok::<_, AppError>(conn.query_row(
                    "SELECT status FROM capability_recipe_runs WHERE id=?1",
                    [&run_id],
                    |r| r.get::<_, String>(0),
                )?)
            })
            .unwrap_or_default();
        if cancelled == "cancelled" {
            break;
        }

        let previous: Vec<(String, Value)> = logs
            .iter()
            .map(|log| (log.step_type.clone(), log.output.clone()))
            .collect();
        let approval = approval_map.get(&index).and_then(|o| o.as_deref());
        let execution = execute_step(db, &run_id, step, &previous, approval)?;

        let message = execution.error.clone().unwrap_or_default();
        logs.push(RecipeRunStepLog {
            index,
            step_type: step.kind().to_string(),
            status: execution.status.clone(),
            detail: truncate_chars(&message, 500),
            output: cap_step_output(execution.output),
            duration_ms: execution.duration_ms,
            error: execution.error,
        });

        match execution.status.as_str() {
            "succeeded" => {}
            "indeterminate" => {
                // 副作用结果未知：不自动重试，停止后续步骤。
                indeterminate = true;
                failure = Some(message);
                break;
            }
            _ => {
                failure = Some(message);
                break;
            }
        }
    }

    let finished_at = now_iso();
    let status = if indeterminate {
        "indeterminate"
    } else if failure.is_some() {
        "failed"
    } else {
        "succeeded"
    };
    let steps_json = serde_json::to_string(&logs)?;
    let error_text = failure.clone().unwrap_or_default();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE capability_recipe_runs SET status=?2, finished_at=?3, steps_json=?4, error=?5 \
             WHERE id=?1",
            params![run_id, status, finished_at, steps_json, error_text],
        )?;
        Ok::<_, AppError>(())
    })?;
    get_run_impl(db, &run_id)
}

/// 取消运行：仅对 `running` 记录置 `cancelled`；循环内每步先检查取消标记，取消后不启动后续步骤。
pub fn cancel_impl(db: &Db, run_id: &str) -> AppResult<RecipeRun> {
    let existing = get_run_impl(db, run_id)?;
    if existing.status == "running" {
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE capability_recipe_runs SET status='cancelled', finished_at=?2, \
                 error=CASE WHEN error='' THEN ?3 ELSE error || '；' || ?3 END WHERE id=?1",
                params![run_id, now_iso(), "运行已被用户取消"],
            )?;
            Ok::<_, AppError>(())
        })?;
    }
    get_run_impl(db, run_id)
}

pub fn get_run_impl(db: &Db, id: &str) -> AppResult<RecipeRun> {
    db.with_read(|conn| {
        let (recipe_id, status, started_at, finished_at, steps_json, error, recipe_name): (
            String,
            String,
            String,
            Option<String>,
            String,
            String,
            String,
        ) = conn
            .query_row(
                "SELECT r.recipe_id, r.status, r.started_at, r.finished_at, r.steps_json, r.error, \
                        c.name FROM capability_recipe_runs r \
                 JOIN capability_recipes c ON c.id = r.recipe_id WHERE r.id=?1",
                [id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("配方运行记录不存在: {id}")))?;
        Ok(RecipeRun {
            id: id.to_string(),
            recipe_id,
            recipe_name,
            status,
            started_at,
            finished_at,
            steps: serde_json::from_str(&steps_json).unwrap_or_default(),
            error,
        })
    })
}

pub fn list_runs_impl(
    db: &Db,
    recipe_id: Option<&str>,
    offset: usize,
    limit: usize,
) -> AppResult<RecipeRunPage> {
    let limit = limit.clamp(1, 200);
    let recipe_id = recipe_id.map(str::trim).filter(|v| !v.is_empty());
    db.with_read(|conn| {
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM capability_recipe_runs WHERE (?1 IS NULL OR recipe_id=?1)",
            params![recipe_id],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT r.id, r.recipe_id, c.name, r.status, r.started_at, r.finished_at, r.error \
             FROM capability_recipe_runs r JOIN capability_recipes c ON c.id=r.recipe_id \
             WHERE (?1 IS NULL OR r.recipe_id=?1) \
             ORDER BY r.started_at DESC, r.id DESC LIMIT ?2 OFFSET ?3",
        )?;
        let rows = stmt.query_map(params![recipe_id, limit as i64, offset as i64], |r| {
            Ok(RecipeRunSummary {
                id: r.get(0)?,
                recipe_id: r.get(1)?,
                recipe_name: r.get(2)?,
                status: r.get(3)?,
                started_at: r.get(4)?,
                finished_at: r.get(5)?,
                error: r.get(6)?,
            })
        })?;
        let items = rows.collect::<Result<Vec<_>, _>>()?;
        let has_more = offset.saturating_add(items.len()) < total as usize;
        Ok(RecipeRunPage {
            items,
            total,
            offset,
            limit,
            has_more,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn recipe(db: &Db, steps: Vec<RecipeStep>) -> Recipe {
        save_impl(
            db,
            RecipeInput {
                id: None,
                name: "测试配方".into(),
                description: String::new(),
                project_id: None,
                enabled: true,
                steps,
            },
        )
        .unwrap()
    }

    fn seed_project(db: &Db, id: &str, name: &str) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
                 VALUES(?1,?2,'general','',NULL,'','active',?3,?3)",
                params![id, name, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    #[test]
    fn save_rejects_empty_or_unknown_step_fields() {
        let db = Db::open_in_memory().unwrap();
        assert!(save_impl(
            &db,
            RecipeInput {
                id: None,
                name: "空".into(),
                description: String::new(),
                project_id: None,
                enabled: true,
                steps: Vec::new(),
            }
        )
        .is_err());
        assert!(save_impl(
            &db,
            RecipeInput {
                id: None,
                name: "坏".into(),
                description: String::new(),
                project_id: None,
                enabled: true,
                steps: vec![RecipeStep::KnowledgeSearch {
                    kb_ids: Vec::new(),
                    query: "".into(),
                    limit: 5,
                }],
            }
        )
        .is_err());
        assert!(import_impl(&db, r#"{"version":1,"name":"x","steps":[{"type":"shell","command":"rm"}]}"#).is_err());
    }

    #[test]
    fn knowledge_recipe_runs_and_records_steps() {
        let db = Db::open_in_memory().unwrap();
        let data = std::env::temp_dir().join(format!("td-recipe-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data).unwrap();
        let file = data.join("a.md");
        std::fs::write(&file, "章节检查需要人物一致性").unwrap();
        let kb_id = super::super::knowledge::create_base_impl(
            &db,
            super::super::knowledge::KnowledgeBaseInput {
                name: "小说".into(),
                description: String::new(),
                kind: "personal".into(),
                project_id: None,
                workspace_id: None,
            },
        )
        .unwrap()
        .id;
        super::super::knowledge::import_file_impl(
            &db,
            &data,
            &kb_id,
            file.to_str().unwrap(),
            "reference",
            None,
        )
        .unwrap();
        let saved = recipe(
            &db,
            vec![
                RecipeStep::KnowledgeSearch {
                    kb_ids: vec![kb_id],
                    query: "人物".into(),
                    limit: 3,
                },
                RecipeStep::SaveNote {
                    title: "章节检查结果".into(),
                },
            ],
        );
        let run = run_impl(&db, &saved.id, None, Vec::new()).unwrap();
        assert_eq!(run.status, "succeeded");
        assert_eq!(run.steps.len(), 2);
        assert!(run.steps[0].output.to_string().contains("章节检查"));
        let note_id = run.steps[1].output.get("noteId").and_then(Value::as_str).unwrap();
        let note = crate::notes::store::get(&db, note_id).unwrap();
        assert_eq!(note.title, "章节检查结果");
        assert!(note.content.contains("knowledge_search"));
        std::fs::remove_dir_all(data).ok();
    }

    #[test]
    fn disabled_recipe_cannot_run_and_failure_stops() {
        let db = Db::open_in_memory().unwrap();
        let saved = recipe(
            &db,
            vec![RecipeStep::KnowledgeSearch {
                kb_ids: Vec::new(),
                query: "任意".into(),
                limit: 1,
            }],
        );
        save_impl(
            &db,
            RecipeInput {
                id: Some(saved.id.clone()),
                name: saved.name,
                description: String::new(),
                project_id: None,
                enabled: false,
                steps: saved.steps,
            },
        )
        .unwrap();
        assert!(run_impl(&db, &saved.id, None, Vec::new()).is_err());
    }

    #[test]
    fn export_and_import_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        let saved = recipe(
            &db,
            vec![RecipeStep::SaveNote {
                title: "结果".into(),
            }],
        );
        let exported = export_impl(&db, &saved.id, false).unwrap();
        let imported = import_impl(&db, &exported).unwrap();
        assert_eq!(imported.steps.len(), 1);
        assert!(!imported.enabled);
        assert_ne!(imported.id, saved.id);
    }

    #[test]
    fn export_redacts_secret_args_by_default() {
        let db = Db::open_in_memory().unwrap();
        let server_id = super::super::external_mcp::save_server_impl(
            &db,
            super::super::external_mcp::McpServerInput {
                id: None,
                name: "s".into(),
                command: "cmd".into(),
                args: Vec::new(),
                env: Vec::new(),
            },
        )
        .unwrap()
        .id;
        let saved = recipe(
            &db,
            vec![RecipeStep::McpTool {
                server_id,
                tool_name: "echo".into(),
                args: json!({ "token": "super-secret", "path": "x" }),
                high_risk: false,
            }],
        );
        let safe = export_impl(&db, &saved.id, false).unwrap();
        assert!(!safe.contains("super-secret"));
        assert!(safe.contains("***"));
        assert!(safe.contains("secretArgsRedacted"));
        let full = export_impl(&db, &saved.id, true).unwrap();
        assert!(full.contains("super-secret"));
    }

    fn seed_server(db: &Db, id: &str, enabled: bool, tools_json: &str) -> String {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO external_mcp_servers \
                    (id,name,command,args_json,env_json,enabled,allow_high_risk,status,last_error,\
                     server_info_json,tools_json,resources_json,prompts_json,created_at,updated_at) \
                 VALUES (?1,'测试Server','cmd','[]','[]',?2,0,'unknown','','{}',?3,'[]','[]',?4,?4)",
                params![id, enabled as i64, tools_json, now_iso()],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        id.to_string()
    }

    #[test]
    fn disabled_server_step_is_blocked_in_plan() {
        let db = Db::open_in_memory().unwrap();
        let server = seed_server(&db, "srv-disabled", false, "[]");
        let saved = recipe(
            &db,
            vec![RecipeStep::McpTool {
                server_id: server,
                tool_name: "echo".into(),
                args: json!({}),
                high_risk: false,
            }],
        );
        let plan = prepare_run_impl(&db, &saved.id, None).unwrap();
        assert!(plan.blocked);
        assert!(plan
            .block_reasons
            .iter()
            .any(|r| r.contains("禁用") || r.contains("disabled")));
    }

    #[test]
    fn mcp_step_without_approval_is_held_before_call() {
        let db = Db::open_in_memory().unwrap();
        let server = seed_server(
            &db,
            "srv-need",
            true,
            r#"[{"name":"write_file","riskLevel":"high"}]"#,
        );
        let saved = recipe(
            &db,
            vec![RecipeStep::McpTool {
                server_id: server,
                tool_name: "write_file".into(),
                args: json!({}),
                high_risk: false,
            }],
        );
        let plan = prepare_run_impl(&db, &saved.id, None).unwrap();
        assert!(plan.steps[0].requires_confirmation);
        assert_eq!(plan.steps[0].risk_level, "high");

        // 无授权令牌：策略入口返回 confirmation_required，步骤不发起外部调用。
        let run = run_impl(&db, &saved.id, None, Vec::new()).unwrap();
        assert_eq!(run.status, "failed");
        assert_eq!(run.steps[0].status, "needs_approval");
    }

    #[test]
    fn global_template_cannot_read_project_kb_without_project_id() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        let kb_project = super::super::knowledge::create_base_impl(
            &db,
            super::super::knowledge::KnowledgeBaseInput {
                name: "项目库".into(),
                description: String::new(),
                kind: "project".into(),
                project_id: Some("p1".into()),
                workspace_id: None,
            },
        )
        .unwrap()
        .id;
        let saved = recipe(
            &db,
            vec![RecipeStep::KnowledgeSearch {
                kb_ids: vec![kb_project],
                query: "人物".into(),
                limit: 3,
            }],
        );
        let plan = prepare_run_impl(&db, &saved.id, None).unwrap();
        assert!(plan.blocked);
        assert!(plan
            .block_reasons
            .iter()
            .any(|r| r.contains("projectId") || r.contains("私有知识库")));

        let run = run_impl(&db, &saved.id, None, Vec::new()).unwrap();
        assert_eq!(run.status, "failed");
        assert!(run.error.contains("私有知识库"));
    }

    #[test]
    fn project_recipe_rejects_cross_project_run() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        let saved = save_impl(
            &db,
            RecipeInput {
                id: None,
                name: "项目配方".into(),
                description: String::new(),
                project_id: Some("p1".into()),
                enabled: true,
                steps: vec![RecipeStep::SaveNote {
                    title: "结果".into(),
                }],
            },
        )
        .unwrap();
        let err = run_impl(&db, &saved.id, Some("p2"), Vec::new()).unwrap_err();
        assert!(err.to_string().contains("归属项目") || err.to_string().contains("p1"));
    }

    #[test]
    fn failure_stops_before_next_step_without_retry() {
        let db = Db::open_in_memory().unwrap();
        // 保存时 KB 存在，运行前被删除，模拟资源漂移；运行必须落失败记录且不执行任何步骤。
        let kb_id = super::super::knowledge::create_base_impl(
            &db,
            super::super::knowledge::KnowledgeBaseInput {
                name: "会被删除的库".into(),
                description: String::new(),
                kind: "personal".into(),
                project_id: None,
                workspace_id: None,
            },
        )
        .unwrap()
        .id;
        let saved = recipe(
            &db,
            vec![
                RecipeStep::KnowledgeSearch {
                    kb_ids: vec![kb_id.clone()],
                    query: "任意".into(),
                    limit: 1,
                },
                RecipeStep::SaveNote {
                    title: "不应生成".into(),
                },
            ],
        );
        db.with_conn(|conn| {
            conn.execute("DELETE FROM knowledge_bases WHERE id=?1", [&kb_id])?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let run = run_impl(&db, &saved.id, None, Vec::new()).unwrap();
        assert_eq!(run.status, "failed");
        assert_eq!(run.steps.len(), 0);
        assert!(run.error.contains("知识库不存在"), "error={}", run.error);
    }

    #[test]
    fn cancel_marks_running_run_and_is_idempotent() {
        let db = Db::open_in_memory().unwrap();
        let saved = recipe(
            &db,
            vec![RecipeStep::SaveNote {
                title: "结果".into(),
            }],
        );
        let run_id = uuid::Uuid::new_v4().to_string();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO capability_recipe_runs(id,recipe_id,status,started_at,finished_at,steps_json,error) \
                 VALUES (?1,?2,'running',?3,NULL,'[]','')",
                params![run_id, saved.id, now_iso()],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let cancelled = cancel_impl(&db, &run_id).unwrap();
        assert_eq!(cancelled.status, "cancelled");
        assert!(cancelled.error.contains("取消"));

        let again = cancel_impl(&db, &run_id).unwrap();
        assert_eq!(again.status, "cancelled");
    }
}
