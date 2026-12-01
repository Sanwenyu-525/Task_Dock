//! 项目上下文：绑定知识库 / Skill / 外部 MCP 工具 / 任务，并装配成有来源、有上限的上下文包。
//!
//! 设计约束：
//! - 装配结果**不落库**，每次按当前真实数据计算；
//! - 只包含用户显式绑定的资源，绝不把整个知识库/全部 Skill 一次性塞入；
//! - 有总字符上限与逐项截断，返回来源清单，供 Agent 引用与用户核对。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{check_project, check_text, now_iso, truncate_chars};

const MAX_KB_IDS: usize = 50;
const MAX_SKILL_IDS: usize = 50;
const MAX_MCP_TOOLS: usize = 50;
const MAX_TASK_IDS: usize = 50;
const MAX_RULES_CHARS: usize = 4000;
const MAX_CONTEXT_CHARS_LIMIT: usize = 40_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolRef {
    pub server_id: String,
    pub tool_name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextConfig {
    #[serde(default)]
    pub kb_ids: Vec<String>,
    #[serde(default)]
    pub skill_ids: Vec<String>,
    #[serde(default)]
    pub mcp_tools: Vec<McpToolRef>,
    #[serde(default)]
    pub task_ids: Vec<String>,
    #[serde(default)]
    pub rules: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub project_id: Option<String>,
    pub config: ContextConfig,
    /// 归属：`project`（绑定项目）/ `orphaned`（原项目已删除，保留原项目 id）/ `global`。
    /// 由 `scope_kind` 列归一化得到，确保孤儿配置不会被当成全局上下文。
    pub scope_kind: String,
    /// 原项目 id（仅 `orphaned` 有值），用于提示与重新绑定。
    pub orphan_project_id: Option<String>,
    /// 显式默认 Profile：每项目（及全局作用域）最多一个；不按 `updated_at` 推断。
    pub is_default: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub config: ContextConfig,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleItem {
    pub id: String,
    pub title: String,
    pub source: String,
    pub excerpt: String,
    pub chars: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleSection {
    pub kind: String,
    pub title: String,
    pub items: Vec<BundleItem>,
    pub chars: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleSource {
    pub kind: String,
    pub id: String,
    pub label: String,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextBundle {
    pub sections: Vec<BundleSection>,
    pub total_chars: usize,
    pub truncated: bool,
    pub sources: Vec<BundleSource>,
}

// ── v118：任务绑定 / 选择器候选 / 装配预览 DTO ─────────────────────

/// 任务级 Profile 绑定（`capability_context_task_bindings`，task_id 主键）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskBinding {
    pub task_id: String,
    pub profile_id: String,
    pub project_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickerKbOption {
    pub id: String,
    pub name: String,
    pub scope: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickerSkillOption {
    pub id: String,
    pub name: String,
    pub scope: String,
    pub risk_level: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickerMcpToolOption {
    pub server_id: String,
    pub server_name: String,
    pub tool_name: String,
    pub risk_level: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickerTaskOption {
    pub id: String,
    pub title: String,
    pub status: String,
}

/// 搜索选择器数据源：知识 / Skill / MCP 工具 / 任务，按当前项目作用域返回真实资源。
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickerOptions {
    pub knowledge_bases: Vec<PickerKbOption>,
    pub skills: Vec<PickerSkillOption>,
    pub mcp_tools: Vec<PickerMcpToolOption>,
    pub tasks: Vec<PickerTaskOption>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextExclusion {
    pub kind: String,
    pub id: String,
    pub label: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextBudgetSection {
    pub kind: String,
    pub chars: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextBudget {
    pub max_chars: usize,
    pub used_chars: usize,
    pub truncated: bool,
    pub sections: Vec<ContextBudgetSection>,
}

/// 装配预览返回体：真实装配结果 + 排除原因 + 预算 + 生成时间。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssemblyPreview {
    pub profile_id: Option<String>,
    pub profile_name: String,
    pub project_id: Option<String>,
    pub sections: Vec<BundleSection>,
    pub sources: Vec<BundleSource>,
    pub excluded: Vec<ContextExclusion>,
    pub budget: ContextBudget,
    pub generated_at: String,
}

/// 删除默认 Profile 后的回退提示；不静默按 `updated_at` 推断下一个默认。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultFallback {
    /// `next_profile`：同作用域仍有可用 Profile，仅作为建议；`none`：需要重新创建/指定。
    pub kind: String,
    pub profile_id: Option<String>,
    pub profile_name: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextDeleteReport {
    pub deleted: bool,
    pub fallback: Option<DefaultFallback>,
}

/// 显式上下文作用域：区分「全局」与「某项目」。
///
/// 不再用 `project_id = NULL` 同时表达「全局」和「全部项目」：装配、校验、Skill
/// 适用性都必须拿到明确作用域，才能判断资源归属。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ContextScope<'a> {
    Global,
    Project(&'a str),
}

impl<'a> ContextScope<'a> {
    pub(crate) fn from_project(project_id: Option<&'a str>) -> Self {
        match project_id.map(str::trim).filter(|v| !v.is_empty()) {
            Some(id) => Self::Project(id),
            None => Self::Global,
        }
    }

    pub(crate) fn project_id(self) -> Option<&'a str> {
        match self {
            Self::Global => None,
            Self::Project(id) => Some(id),
        }
    }
}

/// 校验配置中的资源是否在当前作用域内可用。
///
/// 只检查「存在」不足以证明可访问：知识库、任务、Skill 都必须按真实归属判定，
/// 且不允许把其他项目的私有资源绑进当前上下文。保存与装配共用本函数。
fn validate_config(
    conn: &Connection,
    config: &ContextConfig,
    scope: ContextScope<'_>,
    agent_row_id: Option<&str>,
) -> AppResult<()> {
    if config.kb_ids.len() > MAX_KB_IDS {
        return Err(AppError::Validation(format!(
            "绑定的知识库最多 {MAX_KB_IDS} 个"
        )));
    }
    if config.skill_ids.len() > MAX_SKILL_IDS {
        return Err(AppError::Validation(format!(
            "绑定的 Skill 最多 {MAX_SKILL_IDS} 个"
        )));
    }
    if config.mcp_tools.len() > MAX_MCP_TOOLS {
        return Err(AppError::Validation(format!(
            "绑定的 MCP 工具最多 {MAX_MCP_TOOLS} 个"
        )));
    }
    if config.task_ids.len() > MAX_TASK_IDS {
        return Err(AppError::Validation(format!(
            "绑定的任务最多 {MAX_TASK_IDS} 个"
        )));
    }
    if config.rules.chars().count() > MAX_RULES_CHARS || config.rules.contains('\0') {
        return Err(AppError::Validation(format!(
            "上下文规则超过 {MAX_RULES_CHARS} 字符或含非法字符"
        )));
    }

    // 1) 知识库：全局只能绑全局库；项目可绑全局库 + 本项目库。
    for id in &config.kb_ids {
        let row = conn
            .query_row(
                "SELECT kind, project_id, workspace_id FROM knowledge_bases WHERE id=?1",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((kind, kb_project, kb_workspace)) = row else {
            return Err(AppError::NotFound(format!("知识库不存在: {id}")));
        };
        let is_global =
            kind == "personal" && kb_project.is_none() && kb_workspace.is_none();
        let owned = match scope {
            ContextScope::Global => false,
            ContextScope::Project(project) => {
                kb_project.as_deref() == Some(project)
                    || kb_workspace.as_deref() == Some(project)
            }
        };
        let allowed = match scope {
            ContextScope::Global => is_global,
            ContextScope::Project(_) => is_global || owned,
        };
        if !allowed {
            return Err(AppError::Validation(match scope {
                ContextScope::Global => format!(
                    "全局上下文只能绑定全局知识库，不能绑定项目/工作区私有知识库: {id}"
                ),
                ContextScope::Project(_) => {
                    format!("项目上下文不能绑定其他项目的私有知识库: {id}")
                }
            }));
        }
    }

    // 2) Skill：复用现有 global/project/workspace/agent 作用域判定。
    let access = super::skills::SkillAccessContext {
        project_id: scope.project_id(),
        // 现有 Workspace 身份复用 workspace_projects.id，与项目同源。
        workspace_id: scope.project_id(),
        // Profile 没有Agent 身份（None）；真实 Agent 装配路径由调用方传入，
        // agent 级 Skill 只对具体 Agent 可见。
        agent_row_id,
    };
    for id in &config.skill_ids {
        let row = conn
            .query_row(
                "SELECT scope, project_id, workspace_id, agent_id FROM capability_skills WHERE id=?1",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((skill_scope, skill_project, skill_workspace, skill_agent)) = row else {
            return Err(AppError::NotFound(format!("Skill 不存在: {id}")));
        };
        if !super::skills::is_applicable(
            &skill_scope,
            skill_project.as_deref(),
            skill_workspace.as_deref(),
            skill_agent.as_deref(),
            &access,
        ) {
            return Err(AppError::Validation(format!(
                "Skill 不在当前上下文作用域内: {id}"
            )));
        }
    }

    // 3) MCP 工具（只校验 Server 存在与工具名）。
    for tool in &config.mcp_tools {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM external_mcp_servers WHERE id=?1)",
            [&tool.server_id],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound(format!(
                "外部 MCP Server 不存在: {}",
                tool.server_id
            )));
        }
        if tool.tool_name.trim().is_empty() {
            return Err(AppError::Validation("绑定的 MCP 工具名称不能为空".into()));
        }
    }

    // 4) 任务：全局上下文不得绑定项目私有任务；项目上下文必须确属该项目。
    for id in &config.task_ids {
        let exists: bool =
            conn.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1)", [id], |r| {
                r.get(0)
            })?;
        if !exists {
            return Err(AppError::NotFound(format!("任务不存在: {id}")));
        }
        let mut stmt = conn.prepare(
            "SELECT project_id FROM workspace_task_links WHERE task_id=?1 ORDER BY created_at",
        )?;
        let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
        let linked = rows.collect::<Result<Vec<_>, _>>()?;
        match scope {
            ContextScope::Global => {
                if !linked.is_empty() {
                    return Err(AppError::Validation(format!(
                        "全局上下文不能绑定项目私有任务: {id}"
                    )));
                }
            }
            ContextScope::Project(project) => {
                if !linked.iter().any(|item| item == project) {
                    return Err(AppError::Validation(format!(
                        "项目上下文只能绑定属于当前项目的任务: {id}"
                    )));
                }
            }
        }
    }
    Ok(())
}

fn row_to_context(row: &rusqlite::Row<'_>) -> rusqlite::Result<ContextProfile> {
    let raw: String = row.get(4)?;
    let project_id: Option<String> = row.get(3)?;
    let raw_kind: String = row.get(7)?;
    let orphan_project_id: Option<String> = row.get(8)?;
    let is_default: i64 = row.get(9)?;
    // 归一化：project_id 存在即项目归属；orphaned 标记或原项目 id 存在即孤儿；
    // 其余才是真正的全局 Context。任何情况下孤儿都不会被当成 Global。
    let scope_kind = if project_id.is_some() {
        "project".to_string()
    } else if raw_kind == "orphaned" || raw_kind == "project" || orphan_project_id.is_some() {
        "orphaned".to_string()
    } else {
        "global".to_string()
    };
    Ok(ContextProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        project_id,
        config: serde_json::from_str(&raw).unwrap_or_default(),
        scope_kind,
        orphan_project_id,
        is_default: is_default != 0,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

const CONTEXT_COLUMNS: &str =
    "id, name, description, project_id, config_json, created_at, updated_at, scope_kind, orphan_project_id, is_default";

fn read_context(conn: &Connection, id: &str) -> AppResult<ContextProfile> {
    conn.query_row(
        &format!("SELECT {CONTEXT_COLUMNS} FROM capability_contexts WHERE id=?1"),
        [id],
        row_to_context,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("上下文配置不存在: {id}")))
}

pub fn list_impl(db: &Db, project_id: Option<&str>) -> AppResult<Vec<ContextProfile>> {
    let project = project_id.map(str::trim).filter(|v| !v.is_empty());
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&format!(
            "SELECT {CONTEXT_COLUMNS} FROM capability_contexts \
             WHERE (?1 IS NULL OR project_id=?1) ORDER BY updated_at DESC, name"
        ))?;
        let rows = stmt.query_map(params![project], row_to_context)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

pub fn get_impl(db: &Db, id: &str) -> AppResult<ContextProfile> {
    db.with_read(|conn| read_context(conn, id))
}

pub fn save_impl(db: &Db, input: ContextInput) -> AppResult<ContextProfile> {
    let name = check_text(&input.name, "上下文名称", 80)?;
    if input.description.chars().count() > 1000 {
        return Err(AppError::Validation("上下文描述超过 1000 字符".into()));
    }
    let config_json = serde_json::to_string(&input.config)?;
    let now = now_iso();
    // 项目校验、资源归属校验与写入在同一个写事务内完成：
    // 避免「先检查资源、后写入」之间资源被移动/删除造成的竞态。
    db.with_transaction(|conn| {
        let project_id = check_project(conn, input.project_id.as_deref())?;
        let scope = ContextScope::from_project(project_id.as_deref());
        validate_config(conn, &input.config, scope, None)?;
        // 归属标记：指定项目 → project；清除项目时保留原 orphan 身份（编辑孤儿配置的
        // 名称/规则不能把它静默变成全局）；其余才是 global。
        let existing = match &input.id {
            Some(id) => Some(read_context(conn, id)?),
            None => None,
        };
        let (scope_kind, orphan_project_id) = match project_id.as_deref() {
            Some(_) => ("project", None),
            None => match existing.as_ref() {
                Some(profile) if profile.scope_kind == "orphaned" => {
                    ("orphaned", profile.orphan_project_id.clone())
                }
                _ => ("global", None),
            },
        };
        if let Some(id) = &input.id {
            let n = conn.execute(
                "UPDATE capability_contexts SET name=?2, description=?3, project_id=?4, \
                 config_json=?5, updated_at=?6, scope_kind=?7, orphan_project_id=?8 WHERE id=?1",
                params![
                    id,
                    name,
                    input.description.trim(),
                    project_id,
                    config_json,
                    now,
                    scope_kind,
                    orphan_project_id
                ],
            )?;
            if n == 0 {
                return Err(AppError::NotFound(format!("上下文配置不存在: {id}")));
            }
            read_context(conn, id)
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO capability_contexts(id,name,description,project_id,config_json,created_at,updated_at,scope_kind,orphan_project_id) \
                 VALUES (?1,?2,?3,?4,?5,?6,?6,?7,?8)",
                params![
                    id,
                    name,
                    input.description.trim(),
                    project_id,
                    config_json,
                    now,
                    scope_kind,
                    orphan_project_id
                ],
            )?;
            read_context(conn, &id)
        }
    })
}

/// 把孤儿 Profile 显式转为全局上下文（仅用于「原项目已删除」的配置）。
///
/// 只在调用方明确触发时执行，绝不因为编辑/清空项目而静默转换；转全局前必须按全局
/// 作用域重新校验资源归属，项目私有知识库、跨项目任务等配置会被拒绝（fail-closed）。
pub fn orphan_to_global_impl(db: &Db, id: &str) -> AppResult<ContextProfile> {
    db.with_transaction(|conn| {
        let profile = read_context(conn, id)?;
        if profile.scope_kind != "orphaned" {
            return Err(AppError::Validation(
                "只有所属项目已删除的上下文可以转为全局".into(),
            ));
        }
        validate_config(conn, &profile.config, ContextScope::Global, None)?;
        conn.execute(
            "UPDATE capability_contexts SET scope_kind='global', orphan_project_id=NULL, \
             project_id=NULL, updated_at=?2 WHERE id=?1",
            params![id, now_iso()],
        )?;
        read_context(conn, id)
    })
}

/// 显式设置默认 Profile。
///
/// 事务内先把同一作用域（同项目 / 全局组）的旧默认置 0，再把目标置 1，
/// 遵守 `idx_context_default_project` / `idx_context_default_global` 部分唯一索引。
/// 孤儿 Profile（原项目已删除）必须先重新绑定项目，不能直接设为默认。
pub fn set_default_impl(db: &Db, id: &str) -> AppResult<ContextProfile> {
    db.with_transaction(|conn| {
        let profile = read_context(conn, id)?;
        if profile.scope_kind == "orphaned" {
            return Err(AppError::Validation(
                "所属项目已删除的上下文不能设为默认，请先重新绑定项目".into(),
            ));
        }
        match profile.project_id.as_deref() {
            Some(project) => conn.execute(
                "UPDATE capability_contexts SET is_default=0 \
                 WHERE project_id IS NOT NULL AND project_id=?1",
                [project],
            )?,
            None => conn.execute(
                "UPDATE capability_contexts SET is_default=0 WHERE project_id IS NULL",
                [],
            )?,
        };
        conn.execute(
            "UPDATE capability_contexts SET is_default=1, updated_at=?2 WHERE id=?1",
            params![id, now_iso()],
        )?;
        read_context(conn, id)
    })
}

pub fn delete_impl(db: &Db, id: &str) -> AppResult<ContextDeleteReport> {
    db.with_transaction(|conn| {
        let profile = read_context(conn, id)?;
        conn.execute("DELETE FROM capability_contexts WHERE id=?1", [id])?;
        // 删除默认 Profile 必须给出明确回退提示；不按 updated_at 静默推断新默认。
        // 删除非默认但已是最后一个 Profile 时，也要提示"当前作用域已无可用上下文"。
        let next: Option<(String, String)> = conn
            .query_row(
                "SELECT id, name FROM capability_contexts \
                 WHERE (?1 IS NULL OR project_id IS ?1) ORDER BY name LIMIT 1",
                params![profile.project_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        let fallback = if profile.is_default {
            Some(match next {
                Some((next_id, next_name)) => DefaultFallback {
                    kind: "next_profile".into(),
                    profile_id: Some(next_id),
                    profile_name: Some(next_name),
                    message: "默认上下文已删除；可在剩余上下文中重新指定默认项。".into(),
                },
                None => DefaultFallback {
                    kind: "none".into(),
                    profile_id: None,
                    profile_name: None,
                    message: "默认上下文已删除，当前项目没有其它可用上下文，请重新创建或指定。".into(),
                },
            })
        } else if next.is_none() {
            Some(DefaultFallback {
                kind: "none".into(),
                profile_id: None,
                profile_name: None,
                message: "当前项目已没有可用上下文，请重新创建或指定。".into(),
            })
        } else {
            None
        };
        Ok(ContextDeleteReport {
            deleted: true,
            fallback,
        })
    })
}

// ── 任务级绑定 ─────────────────────────────────────────────────────

/// 读取任务绑定；Profile 已删除（级联清理）或无绑定返回 `None`。
pub fn task_binding_get_impl(db: &Db, task_id: &str) -> AppResult<Option<TaskBinding>> {
    db.with_read(|conn| {
        let row = conn
            .query_row(
                "SELECT task_id, profile_id, project_id, updated_at \
                 FROM capability_context_task_bindings WHERE task_id=?1",
                [task_id],
                |r| {
                    Ok(TaskBinding {
                        task_id: r.get(0)?,
                        profile_id: r.get(1)?,
                        project_id: r.get(2)?,
                        updated_at: r.get(3)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    })
}

/// 写入任务级绑定。
///
/// 校验：任务存在；Profile 归属项目与任务所属项目一致；全局 Profile 只能绑定
/// 未关联任何项目的全局任务。显式传入的 `project_id` 若与 Profile 归属不一致则拒绝。
pub fn task_binding_set_impl(
    db: &Db,
    task_id: &str,
    profile_id: &str,
    project_id: Option<&str>,
) -> AppResult<TaskBinding> {
    let task_id = task_id.trim().to_string();
    if task_id.is_empty() {
        return Err(AppError::Validation("任务 id 不能为空".into()));
    }
    db.with_transaction(|conn| {
        // 空串语义：解绑该任务上的上下文绑定（07 §2 修订）。
        if profile_id.trim().is_empty() {
            conn.execute(
                "DELETE FROM capability_context_task_bindings WHERE task_id=?1",
                [&task_id],
            )?;
            let now = now_iso();
            return Ok(TaskBinding {
                task_id,
                profile_id: String::new(),
                project_id: None,
                updated_at: now,
            });
        }
        let task_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1)",
            [&task_id],
            |r| r.get(0),
        )?;
        if !task_exists {
            return Err(AppError::NotFound(format!("任务不存在: {task_id}")));
        }
        let profile = read_context(conn, profile_id)?;

        // 任务当前关联的项目集合。
        let linked: Vec<String> = {
            let mut stmt = conn.prepare(
                "SELECT project_id FROM workspace_task_links WHERE task_id=?1",
            )?;
            let rows = stmt.query_map([&task_id], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };

        match profile.project_id.as_deref() {
            Some(profile_project) => {
                if linked.is_empty() {
                    return Err(AppError::Validation(
                        "项目上下文只能绑定属于该项目的任务".into(),
                    ));
                }
                if !linked.iter().any(|p| p == profile_project) {
                    return Err(AppError::Validation(
                        "任务所属项目与上下文归属项目不一致，拒绝绑定".into(),
                    ));
                }
            }
            None => {
                if !linked.is_empty() {
                    return Err(AppError::Validation(
                        "全局上下文不能绑定项目私有任务".into(),
                    ));
                }
            }
        }
        if let Some(requested) = project_id.map(str::trim).filter(|v| !v.is_empty()) {
            match profile.project_id.as_deref() {
                Some(profile_project) => {
                    if profile_project != requested {
                        return Err(AppError::Validation(
                            "传入项目与上下文归属项目不一致".into(),
                        ));
                    }
                }
                None => {
                    return Err(AppError::Validation(
                        "全局上下文不能绑定到具体项目".into(),
                    ));
                }
            }
        }

        let now = now_iso();
        conn.execute(
            "INSERT INTO capability_context_task_bindings \
                (task_id, profile_id, project_id, updated_at) \
             VALUES (?1,?2,?3,?4) \
             ON CONFLICT(task_id) DO UPDATE SET \
                profile_id=excluded.profile_id, project_id=excluded.project_id, \
                updated_at=excluded.updated_at",
            params![task_id, profile_id, profile.project_id, now],
        )?;
        Ok(TaskBinding {
            task_id,
            profile_id: profile_id.to_string(),
            project_id: profile.project_id,
            updated_at: now,
        })
    })
}

pub fn duplicate_impl(db: &Db, id: &str) -> AppResult<ContextProfile> {
    let source = get_impl(db, id)?;
    // 孤儿配置的原项目已不存在，直接复制会静默变成全局上下文，必须先重新绑定。
    if source.scope_kind == "orphaned" {
        return Err(AppError::Validation(
            "上下文所属项目已删除，请先重新绑定项目后再复制".into(),
        ));
    }
    save_impl(
        db,
        ContextInput {
            id: None,
            name: format!("{}（副本）", source.name),
            description: source.description,
            project_id: source.project_id,
            config: source.config,
        },
    )
}

// ── 装配 ─────────────────────────────────────────────────────────

struct Budget {
    max: usize,
    used: usize,
    truncated: bool,
}

impl Budget {
    fn take(&mut self, text: &str) -> Option<String> {
        if self.used >= self.max {
            self.truncated = true;
            return None;
        }
        let remaining = self.max - self.used;
        let count = text.chars().count();
        if count <= remaining {
            self.used += count;
            return Some(text.to_string());
        }
        self.truncated = true;
        let excerpt = truncate_chars(text, remaining);
        self.used += excerpt.chars().count();
        Some(excerpt)
    }
}

fn push_section(
    sections: &mut Vec<BundleSection>,
    sources: &mut Vec<BundleSource>,
    budget: &mut Budget,
    kind: &str,
    title: &str,
    items: Vec<(BundleItem, Option<String>)>,
) {
    let mut kept = Vec::new();
    let mut chars = 0usize;
    for (item, path) in items {
        let Some(excerpt) = budget.take(&item.excerpt) else {
            break;
        };
        let chars_item = excerpt.chars().count();
        chars += chars_item;
        sources.push(BundleSource {
            kind: kind.to_string(),
            id: item.id.clone(),
            label: item.title.clone(),
            path,
        });
        kept.push(BundleItem { excerpt, chars: chars_item, ..item });
    }
    if !kept.is_empty() {
        sections.push(BundleSection {
            kind: kind.to_string(),
            title: title.to_string(),
            items: kept,
            chars,
        });
    }
}

/// 读取 Profile，不存在返回 `None`；其他错误（含数据库错误）原样上抛。
fn read_context_optional(db: &Db, id: &str) -> AppResult<Option<ContextProfile>> {
    match get_impl(db, id) {
        Ok(profile) => Ok(Some(profile)),
        Err(AppError::NotFound(_)) => Ok(None),
        Err(err) => Err(err),
    }
}

pub fn assemble_impl(
    db: &Db,
    id: Option<&str>,
    config: Option<ContextConfig>,
    project_id: Option<&str>,
    agent_row_id: Option<&str>,
    query: Option<&str>,
    max_chars: Option<usize>,
) -> AppResult<ContextBundle> {
    let id = id.map(str::trim).filter(|v| !v.is_empty());
    let requested_project = project_id.map(str::trim).filter(|v| !v.is_empty());
    // 草稿装配（UI 预览）：`config` 代表调用方当前看到的草稿配置，**必须优先于**
    // 库内已保存的 config_json，否则「改完规则/知识库/项目立刻预览」会看到旧结果。
    // `id` 在草稿路径只用于确认 Profile 是否存在并读取其归属项目。
    // 按 ID 装配（MCP / CLI 等无草稿调用方）仍读库内配置，行为不变。
    let draft_mode = config.is_some();
    let (config, profile_project, profile_orphaned, orphan_project_id): (
        ContextConfig,
        Option<String>,
        bool,
        Option<String>,
    ) = match config {
        Some(draft) => {
            let saved = match id {
                Some(id) => read_context_optional(db, id)?,
                None => None,
            };
            match saved {
                Some(profile) => (
                    draft,
                    profile.project_id,
                    profile.scope_kind == "orphaned",
                    profile.orphan_project_id,
                ),
                None => (draft, None, false, None),
            }
        }
        None => match id {
            Some(id) => {
                let profile = get_impl(db, id)?;
                (
                    profile.config,
                    profile.project_id,
                    profile.scope_kind == "orphaned",
                    profile.orphan_project_id,
                )
            }
            None => {
                return Err(AppError::Validation(
                    "装配上下文需要配置 id 或临时 config".into(),
                ))
            }
        },
    };
    // 孤儿 Profile（原项目已删除）绝不能退化成全局上下文：按 ID 装配直接拒绝；
    // 草稿装配只有在调用方明确选定新项目时才允许（即重新绑定的预览）。
    if profile_orphaned && !(draft_mode && requested_project.is_some()) {
        return Err(AppError::Validation(format!(
            "上下文配置所属项目已删除（{}），请重新绑定项目后再装配",
            orphan_project_id.unwrap_or_default()
        )));
    }
    // 草稿自带作用域：调用方在草稿里改过项目归属时必须按新项目重新校验，
    // 因此草稿路径以请求项目为准（不要求与已保存 Profile 的项目一致，
    // 但项目本身必须真实存在，跨项目资源仍由 validate_config 拒绝）。
    // 只有「按 ID 装配已保存 Profile」才要求两者一致，避免上下文错位。
    let project: Option<String> = if draft_mode {
        requested_project.map(str::to_string)
    } else {
        match (profile_project.as_deref(), requested_project) {
            (Some(saved), Some(requested)) if saved != requested => {
                return Err(AppError::Validation(
                    "上下文配置的项目与请求项目不一致，请先保存后再装配".into(),
                ))
            }
            (Some(saved), _) => Some(saved.to_string()),
            (None, requested) => requested.map(str::to_string),
        }
    };
    let scope = ContextScope::from_project(project.as_deref());

    // 装配前重新判定：保存时通过不代表资源仍有权限（项目删除 / 资源移动 / 共享撤销）。
    db.with_read(|conn| {
        if let Some(project) = scope.project_id() {
            check_project(conn, Some(project))?;
        }
        validate_config(conn, &config, scope, agent_row_id)
    })?;

    let query = query.map(str::trim).filter(|v| !v.is_empty());
    if let Some(q) = query {
        if q.chars().count() > 200 {
            return Err(AppError::Validation("查询词超过 200 字符".into()));
        }
    }
    let max = max_chars.unwrap_or(12_000).clamp(200, MAX_CONTEXT_CHARS_LIMIT);
    let mut budget = Budget {
        max,
        used: 0,
        truncated: false,
    };
    let mut sections = Vec::new();
    let mut sources = Vec::new();

    // 1) 规则
    if !config.rules.trim().is_empty() {
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "rules",
            "项目规则",
            vec![(
                BundleItem {
                    id: "rules".into(),
                    title: "规则与角色".into(),
                    source: "上下文配置".into(),
                    excerpt: config.rules.trim().to_string(),
                    chars: 0,
                },
                None,
            )],
        );
    }

    // 2) 知识
    if !config.kb_ids.is_empty() {
        let items: Vec<(BundleItem, Option<String>)> = db.with_read(|conn| {
            if let Some(q) = query {
                // 复用知识库检索（不在本模块复制检索逻辑）；项目作用域下检索本身
                // 就会排除其他项目私有库和未关联的全局文档。
                let page = super::knowledge::search_in_conn(
                    conn,
                    q,
                    &config.kb_ids,
                    None,
                    scope.project_id(),
                    8,
                    0,
                )?;
                Ok(page
                    .hits
                    .into_iter()
                    .map(|hit| {
                        (
                            BundleItem {
                                id: hit.doc_id,
                                title: hit.title,
                                source: format!("知识库：{}", hit.kb_name),
                                excerpt: hit.snippet,
                                chars: 0,
                            },
                            hit.source_path,
                        )
                    })
                    .collect())
            } else {
                let placeholders = vec!["?"; config.kb_ids.len()].join(",");
                let project_param = config.kb_ids.len() + 1;
                // 项目作用域下知识正文也必须按同一口径过滤：全局库只取明确关联到
                // 该项目的文档，其他项目私有内容不会进入装配包。
                let sql = format!(
                    "SELECT d.id, d.title, d.source_path, kb.name, substr(d.content, 1, 400) \
                     FROM knowledge_documents d JOIN knowledge_bases kb ON kb.id=d.kb_id \
                     WHERE d.kb_id IN ({placeholders}) AND d.status='indexed' \
                       AND (?{project_param} IS NULL OR {}) \
                     ORDER BY d.updated_at DESC LIMIT 8",
                    super::knowledge::project_doc_visibility("d", "kb", project_param)
                );
                let mut stmt = conn.prepare(&sql)?;
                let mut refs: Vec<&dyn rusqlite::ToSql> =
                    config.kb_ids.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
                let project_value = scope.project_id();
                refs.push(&project_value);
                let rows = stmt.query_map(refs.as_slice(), |r| {
                    let id: String = r.get(0)?;
                    let title: String = r.get(1)?;
                    let path: Option<String> = r.get(2)?;
                    let kb_name: String = r.get(3)?;
                    let excerpt: String = r.get(4)?;
                    Ok((
                        BundleItem {
                            id,
                            title,
                            source: format!("知识库：{kb_name}"),
                            excerpt: excerpt.replace('\n', " "),
                            chars: 0,
                        },
                        path,
                    ))
                })?;
                rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
            }
        })?;
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "knowledge",
            "相关知识",
            items,
        );
    }

    // 3) Skill（只列启用、未丢失且作用域匹配的绑定项）
    if !config.skill_ids.is_empty() {
        let access = super::skills::SkillAccessContext {
            project_id: scope.project_id(),
            // 现有 Workspace 身份复用 workspace_projects.id，与项目同源。
            workspace_id: scope.project_id(),
            // 预览（UI）没有具体 Agent 身份：agent 级 Skill 不进入预览；
            // MCP 真实装配路径由调用方传入身份。
            agent_row_id,
        };
        let items: Vec<(BundleItem, Option<String>)> = db.with_read(|conn| {
            let mut out = Vec::new();
            for id in &config.skill_ids {
                let row = conn
                    .query_row(
                        "SELECT name, description, source_path, content, enabled, missing, \
                                scope, project_id, workspace_id, agent_id \
                         FROM capability_skills WHERE id=?1",
                        [id],
                        |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, String>(2)?,
                                r.get::<_, String>(3)?,
                                r.get::<_, i64>(4)? != 0,
                                r.get::<_, i64>(5)? != 0,
                                r.get::<_, String>(6)?,
                                r.get::<_, Option<String>>(7)?,
                                r.get::<_, Option<String>>(8)?,
                                r.get::<_, Option<String>>(9)?,
                            ))
                        },
                    )
                    .optional()?;
                let Some((
                    name,
                    description,
                    path,
                    content,
                    enabled,
                    missing,
                    skill_scope,
                    skill_project,
                    skill_workspace,
                    skill_agent,
                )) = row
                else {
                    continue;
                };
                if !enabled || missing {
                    continue;
                }
                if !super::skills::is_applicable(
                    &skill_scope,
                    skill_project.as_deref(),
                    skill_workspace.as_deref(),
                    skill_agent.as_deref(),
                    &access,
                ) {
                    continue;
                }
                let excerpt = if description.trim().is_empty() {
                    truncate_chars(&content, 600)
                } else {
                    truncate_chars(&format!("{description}\n{}", truncate_chars(&content, 500)), 700)
                };
                out.push((
                    BundleItem {
                        id: id.clone(),
                        title: name,
                        source: "Skill".into(),
                        excerpt,
                        chars: 0,
                    },
                    Some(path),
                ));
            }
            Ok(out)
        })?;
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "skills",
            "适用 Skill",
            items,
        );
    }

    // 4) MCP 工具（只列已启用 Server 的已发现工具；工具不存在时如实说明）
    if !config.mcp_tools.is_empty() {
        let items: Vec<(BundleItem, Option<String>)> = db.with_read(|conn| {
            let mut out = Vec::new();
            for tool_ref in &config.mcp_tools {
                let row = conn
                    .query_row(
                        "SELECT name, enabled, tools_json FROM external_mcp_servers WHERE id=?1",
                        [&tool_ref.server_id],
                        |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, i64>(1)? != 0,
                                r.get::<_, String>(2)?,
                            ))
                        },
                    )
                    .optional()?;
                let Some((server_name, enabled, tools_json)) = row else {
                    continue;
                };
                if !enabled {
                    continue;
                }
                let tools: Vec<serde_json::Value> =
                    serde_json::from_str(&tools_json).unwrap_or_default();
                let found = tools
                    .into_iter()
                    .find(|t| t.get("name").and_then(|v| v.as_str()) == Some(&tool_ref.tool_name));
                let excerpt = match found {
                    Some(tool) => {
                        let description = tool
                            .get("description")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let schema = tool
                            .get("inputSchema")
                            .cloned()
                            .unwrap_or(serde_json::json!({}));
                        truncate_chars(
                            &format!(
                                "{}\n参数结构：{}",
                                description,
                                truncate_chars(&schema.to_string(), 1200)
                            ),
                            1400,
                        )
                    }
                    None => "工具快照不存在（Server 可能已变更），请重新测试连接".to_string(),
                };
                out.push((
                    BundleItem {
                        id: format!("{}:{}", tool_ref.server_id, tool_ref.tool_name),
                        title: format!("{server_name} / {}", tool_ref.tool_name),
                        source: "外部 MCP".into(),
                        excerpt,
                        chars: 0,
                    },
                    None,
                ));
            }
            Ok(out)
        })?;
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "mcp",
            "可用 MCP 工具",
            items,
        );
    }

    // 5) 任务（项目作用域下只装配确属该项目的任务；全局作用域排除项目私有任务）
    if !config.task_ids.is_empty() {
        let items: Vec<(BundleItem, Option<String>)> = db.with_read(|conn| {
            let mut out = Vec::new();
            for id in &config.task_ids {
                let row = match scope {
                    ContextScope::Global => conn
                        .query_row(
                            "SELECT title, status, priority, description FROM tasks t WHERE t.id=?1 \
                             AND NOT EXISTS(SELECT 1 FROM workspace_task_links l WHERE l.task_id=t.id)",
                            [id],
                            |r| {
                                Ok((
                                    r.get::<_, String>(0)?,
                                    r.get::<_, String>(1)?,
                                    r.get::<_, i64>(2)?,
                                    r.get::<_, String>(3)?,
                                ))
                            },
                        )
                        .optional()?,
                    ContextScope::Project(project) => conn
                        .query_row(
                            "SELECT title, status, priority, description FROM tasks t WHERE t.id=?1 \
                             AND EXISTS(SELECT 1 FROM workspace_task_links l \
                                         WHERE l.task_id=t.id AND l.project_id=?2)",
                            params![id, project],
                            |r| {
                                Ok((
                                    r.get::<_, String>(0)?,
                                    r.get::<_, String>(1)?,
                                    r.get::<_, i64>(2)?,
                                    r.get::<_, String>(3)?,
                                ))
                            },
                        )
                        .optional()?,
                };
                let Some((title, status, priority, description)) = row else {
                    continue;
                };
                out.push((
                    BundleItem {
                        id: id.clone(),
                        title,
                        source: format!("任务（{status}，优先级 {priority}）"),
                        excerpt: truncate_chars(&description, 300),
                        chars: 0,
                    },
                    None,
                ));
            }
            Ok(out)
        })?;
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "tasks",
            "关联任务",
            items,
        );
    }

    // 项目名只作为来源说明，不复制项目数据。
    if let Some(project_id) = scope.project_id() {
        if let Ok(name) = db.with_read(|conn| {
            conn.query_row(
                "SELECT name FROM workspace_projects WHERE id=?1",
                [project_id],
                |r| r.get::<_, String>(0),
            )
            .map_err(AppError::from)
        }) {
            sources.push(BundleSource {
                kind: "project".into(),
                id: project_id.to_string(),
                label: name,
                path: None,
            });
        }
    }

    Ok(ContextBundle {
        sections,
        total_chars: budget.used,
        truncated: budget.truncated,
        sources,
    })
}

// ── 选择器候选（picker options）─────────────────────────────────────

/// 按项目作用域返回真实可绑定资源候选；不返回跨项目私有资源，全局模板也不自动获得
/// 项目资源。复用知识 / Skill / MCP 既有查询口径，不在本模块复制过滤规则。
pub fn picker_options_impl(
    db: &Db,
    project_id: Option<&str>,
) -> AppResult<PickerOptions> {
    let scope = ContextScope::from_project(project_id);

    // 知识库：项目视图返回本项目私有库 + 明确关联到本项目的全局库；全局视图只返回全局库。
    let kb_scope = match scope {
        ContextScope::Project(_) => Some("project"),
        ContextScope::Global => Some("global"),
    };
    let knowledge_bases = super::knowledge::list_bases_scoped_impl(
        db,
        None,
        None,
        kb_scope,
        scope.project_id(),
    )?
    .into_iter()
    .map(|kb| PickerKbOption {
        id: kb.id,
        name: kb.name,
        scope: kb.kind,
    })
    .collect();

    // Skill：复用可见性口径；UI 选择器没有 Agent 身份，agent 级 Skill 不进入候选。
    let access = super::skills::SkillAccessContext {
        project_id: scope.project_id(),
        workspace_id: scope.project_id(),
        agent_row_id: None,
    };
    let skills = db.with_read(|conn| {
        super::skills::list_applicable_conn(conn, &access)
    })?
    .into_iter()
    .map(|skill| PickerSkillOption {
        id: skill.id,
        name: skill.name,
        scope: skill.scope,
        risk_level: skill.risk_level,
    })
    .collect();

    // MCP 工具：只列已启用 Server 的已发现工具；禁用 Server 不进入候选。
    let mut mcp_tools = Vec::new();
    for server in super::external_mcp::list_servers_impl(db)? {
        if !server.enabled {
            continue;
        }
        for tool in server.tools {
            mcp_tools.push(PickerMcpToolOption {
                server_id: server.id.clone(),
                server_name: server.name.clone(),
                tool_name: tool.name,
                risk_level: tool.risk_level,
            });
        }
    }

    // 任务：项目作用域只列关联到该项目的任务；全局作用域只列未关联项目的任务。
    let tasks = db.with_read(|conn| {
        let rows: Vec<PickerTaskOption> = match scope {
            ContextScope::Project(project) => {
                let mut stmt = conn.prepare(
                    "SELECT t.id, t.title, t.status FROM tasks t \
                     WHERE EXISTS(SELECT 1 FROM workspace_task_links l \
                                  WHERE l.task_id=t.id AND l.project_id=?1) \
                     ORDER BY t.updated_at DESC",
                )?;
                let rows = stmt
                    .query_map([project], |r| {
                        Ok(PickerTaskOption {
                            id: r.get(0)?,
                            title: r.get(1)?,
                            status: r.get(2)?,
                        })
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            }
            ContextScope::Global => {
                let mut stmt = conn.prepare(
                    "SELECT t.id, t.title, t.status FROM tasks t \
                     WHERE NOT EXISTS(SELECT 1 FROM workspace_task_links l WHERE l.task_id=t.id) \
                     ORDER BY t.updated_at DESC",
                )?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok(PickerTaskOption {
                            id: r.get(0)?,
                            title: r.get(1)?,
                            status: r.get(2)?,
                        })
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            }
        };
        Ok::<_, AppError>(rows)
    })?;

    Ok(PickerOptions {
        knowledge_bases,
        skills,
        mcp_tools,
        tasks,
    })
}

// ── 装配预览（preview）─────────────────────────────────────────────

/// 检查单个绑定资源为何未进入装配包；返回 `None` 表示未发现排除原因。
fn exclusion_for_kb(
    conn: &Connection,
    kb_id: &str,
    scope: ContextScope<'_>,
) -> AppResult<Option<ContextExclusion>> {
    let row = conn
        .query_row(
            "SELECT kind, project_id, workspace_id FROM knowledge_bases WHERE id=?1",
            [kb_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((kind, kb_project, kb_workspace)) = row else {
        return Ok(Some(ContextExclusion {
            kind: "knowledge".into(),
            id: kb_id.into(),
            label: kb_id.into(),
            reason: "缺失：知识库不存在或已被删除".into(),
        }));
    };
    let is_global = kind == "personal" && kb_project.is_none() && kb_workspace.is_none();
    let allowed = match scope {
        ContextScope::Global => is_global,
        ContextScope::Project(project) => {
            is_global || kb_project.as_deref() == Some(project) || kb_workspace.as_deref() == Some(project)
        }
    };
    Ok(if allowed {
        None
    } else {
        Some(ContextExclusion {
            kind: "knowledge".into(),
            id: kb_id.into(),
            label: kb_id.into(),
            reason: "不在作用域：该知识库不属于当前上下文作用域".into(),
        })
    })
}

fn exclusion_for_skill(
    conn: &Connection,
    skill_id: &str,
    scope: ContextScope<'_>,
) -> AppResult<Option<ContextExclusion>> {
    let row = conn
        .query_row(
            "SELECT name, enabled, missing, scope, project_id, workspace_id, agent_id, access_status \
             FROM capability_skills WHERE id=?1",
            [skill_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? != 0,
                    r.get::<_, i64>(2)? != 0,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, String>(7)?,
                ))
            },
        )
        .optional()?;
    let Some((name, enabled, missing, skill_scope, skill_project, skill_workspace, skill_agent, access_status)) = row
    else {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: skill_id.into(),
            reason: "缺失：Skill 不存在或已被删除".into(),
        }));
    };
    if !enabled {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "未启用：Skill 已被停用".into(),
        }));
    }
    if missing {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "缺失：Skill 目录已丢失，无法纳入上下文".into(),
        }));
    }
    if access_status == "permission_denied" {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "权限不足：Skill 访问被拒绝，未纳入上下文".into(),
        }));
    }
    // UI 预览没有真实 Agent 身份：agent 级 Skill 不纳入，并注明原因。
    if skill_scope == "agent" {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "UI 预览无 Agent 身份，agent 级 Skill 未纳入".into(),
        }));
    }
    let access = super::skills::SkillAccessContext {
        project_id: scope.project_id(),
        workspace_id: scope.project_id(),
        agent_row_id: None,
    };
    if !super::skills::is_applicable(
        &skill_scope,
        skill_project.as_deref(),
        skill_workspace.as_deref(),
        skill_agent.as_deref(),
        &access,
    ) {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "不在作用域：Skill 不属于当前项目/全局作用域".into(),
        }));
    }
    Ok(None)
}

fn exclusion_for_mcp_tool(
    conn: &Connection,
    tool_ref: &McpToolRef,
) -> AppResult<Option<ContextExclusion>> {
    let row = conn
        .query_row(
            "SELECT name, enabled, tools_json FROM external_mcp_servers WHERE id=?1",
            [&tool_ref.server_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? != 0,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((server_name, enabled, tools_json)) = row else {
        return Ok(Some(ContextExclusion {
            kind: "mcp".into(),
            id: format!("{}:{}", tool_ref.server_id, tool_ref.tool_name),
            label: tool_ref.tool_name.clone(),
            reason: "缺失：外部 MCP Server 不存在".into(),
        }));
    };
    if !enabled {
        return Ok(Some(ContextExclusion {
            kind: "mcp".into(),
            id: format!("{}:{}", tool_ref.server_id, tool_ref.tool_name),
            label: format!("{server_name} / {}", tool_ref.tool_name),
            reason: "未启用：Server 已禁用，工具不可用".into(),
        }));
    }
    let tools: Vec<serde_json::Value> = serde_json::from_str(&tools_json).unwrap_or_default();
    let found = tools.iter().any(|t| {
        t.get("name").and_then(|v| v.as_str()) == Some(tool_ref.tool_name.as_str())
    });
    Ok(if found {
        None
    } else {
        Some(ContextExclusion {
            kind: "mcp".into(),
            id: format!("{}:{}", tool_ref.server_id, tool_ref.tool_name),
            label: format!("{server_name} / {}", tool_ref.tool_name),
            reason: "缺失：工具快照不存在（Server 可能已变更），请重新测试连接".into(),
        })
    })
}

fn exclusion_for_task(
    conn: &Connection,
    task_id: &str,
    scope: ContextScope<'_>,
) -> AppResult<Option<ContextExclusion>> {
    let row = conn
        .query_row(
            "SELECT title FROM tasks WHERE id=?1",
            [task_id],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let Some(title) = row else {
        return Ok(Some(ContextExclusion {
            kind: "task".into(),
            id: task_id.into(),
            label: task_id.into(),
            reason: "缺失：任务不存在或已被删除".into(),
        }));
    };
    let linked: Vec<String> = {
        let mut stmt =
            conn.prepare("SELECT project_id FROM workspace_task_links WHERE task_id=?1")?;
        let rows = stmt.query_map([task_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let allowed = match scope {
        ContextScope::Global => linked.is_empty(),
        ContextScope::Project(project) => linked.iter().any(|p| p == project),
    };
    Ok(if allowed {
        None
    } else {
        Some(ContextExclusion {
            kind: "task".into(),
            id: task_id.into(),
            label: title,
            reason: "不在作用域：任务不属于当前上下文作用域".into(),
        })
    })
}

/// 装配预览：调用真实装配逻辑，返回 Profile 标识、段落、来源、排除原因与预算。
///
/// 预览不带 Agent 身份（agent 级 Skill 在此处标注排除）；`agent_access::context` 的
/// Agent 会话上下文注入职责不在本模块内。
pub fn preview_impl(
    db: &Db,
    id: Option<&str>,
    project_id: Option<&str>,
    query: Option<&str>,
    max_chars: Option<usize>,
) -> AppResult<AssemblyPreview> {
    let id = id.map(str::trim).filter(|v| !v.is_empty());
    let project_id = project_id.map(str::trim).filter(|v| !v.is_empty());

    let profile = match id {
        Some(id) => read_context_optional(db, id)?,
        None => None,
    };
    let profile_id = profile.as_ref().map(|p| p.id.clone());
    let profile_name = profile
        .as_ref()
        .map(|p| p.name.clone())
        .unwrap_or_default();
    let effective_project = profile
        .as_ref()
        .and_then(|p| p.project_id.clone())
        .or_else(|| project_id.map(str::to_string));

    // 真实装配；若装配被拒绝（孤儿化 / 跨项目漂移等），预览返回空装配并把拒绝原因列入排除项。
    let assemble = assemble_impl(db, id, None, project_id, None, query, max_chars);
    let (bundle, blocked_message) = match assemble {
        Ok(bundle) => (bundle, None),
        Err(err) => (
            ContextBundle {
                sections: Vec::new(),
                total_chars: 0,
                truncated: false,
                sources: Vec::new(),
            },
            Some(truncate_chars(&err.to_string(), 500)),
        ),
    };

    let scope = ContextScope::from_project(effective_project.as_deref());
    let mut excluded = Vec::new();

    if let Some(message) = blocked_message {
        excluded.push(ContextExclusion {
            kind: "assembly".into(),
            id: String::new(),
            label: "装配被拒绝".into(),
            reason: message,
        });
    }

    if let Some(profile) = &profile {
        db.with_read(|conn| {
            for kb_id in &profile.config.kb_ids {
                if let Some(item) = exclusion_for_kb(conn, kb_id, scope)? {
                    excluded.push(item);
                }
            }
            for skill_id in &profile.config.skill_ids {
                if let Some(item) = exclusion_for_skill(conn, skill_id, scope)? {
                    excluded.push(item);
                }
            }
            for tool_ref in &profile.config.mcp_tools {
                if let Some(item) = exclusion_for_mcp_tool(conn, tool_ref)? {
                    excluded.push(item);
                }
            }
            for task_id in &profile.config.task_ids {
                if let Some(item) = exclusion_for_task(conn, task_id, scope)? {
                    excluded.push(item);
                }
            }
            Ok::<_, AppError>(())
        })?;
    }

    if bundle.truncated {
        excluded.push(ContextExclusion {
            kind: "budget".into(),
            id: String::new(),
            label: "上下文预算".into(),
            reason: "部分内容因上下文预算上限被截断，未完整纳入装配包".into(),
        });
    }

    let max = max_chars
        .unwrap_or(12_000)
        .clamp(200, MAX_CONTEXT_CHARS_LIMIT);
    let budget = ContextBudget {
        max_chars: max,
        used_chars: bundle.total_chars,
        truncated: bundle.truncated,
        sections: bundle
            .sections
            .iter()
            .map(|s| ContextBudgetSection {
                kind: s.kind.clone(),
                chars: s.chars,
            })
            .collect(),
    };

    Ok(AssemblyPreview {
        profile_id,
        profile_name,
        project_id: effective_project,
        sections: bundle.sections,
        sources: bundle.sources,
        excluded,
        budget,
        generated_at: now_iso(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capability::knowledge::{self, KnowledgeBaseInput};

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("td-ctx-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn save_validates_references_and_duplicate_is_independent() {
        let db = Db::open_in_memory().unwrap();
        let mut config = ContextConfig::default();
        config.kb_ids.push("missing".into());
        assert!(save_impl(
            &db,
            ContextInput {
                id: None,
                name: "上下文".into(),
                description: String::new(),
                project_id: None,
                config,
            }
        )
        .is_err());

        let profile = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "上下文".into(),
                description: String::new(),
                project_id: None,
                config: ContextConfig {
                    rules: "保持人物一致".into(),
                    ..Default::default()
                },
            },
        )
        .unwrap();
        let copy = duplicate_impl(&db, &profile.id).unwrap();
        assert!(copy.name.contains("副本"));
        assert_ne!(copy.id, profile.id);
        let updated = save_impl(
            &db,
            ContextInput {
                id: Some(copy.id.clone()),
                name: "副本改名".into(),
                description: String::new(),
                project_id: None,
                config: ContextConfig::default(),
            },
        )
        .unwrap();
        assert_eq!(updated.name, "副本改名");
        assert_eq!(get_impl(&db, &profile.id).unwrap().config.rules, "保持人物一致");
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

    fn seed_task(db: &Db, id: &str, project: Option<&str>) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO tasks(id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) \
                 VALUES(?1,?1,'',2,'pending','','[]',0,?2,?2)",
                params![id, now],
            )?;
            if let Some(project) = project {
                conn.execute(
                    "INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES(?1,?2,?3)",
                    params![project, id, now],
                )?;
            }
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    fn project_kb(db: &Db, name: &str, project: &str) -> String {
        knowledge::create_base_impl(
            db,
            KnowledgeBaseInput {
                name: name.into(),
                description: String::new(),
                kind: "project".into(),
                project_id: Some(project.into()),
                workspace_id: None,
            },
        )
        .unwrap()
        .id
    }

    #[test]
    fn context_profile_rejects_cross_project_resources() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        seed_project(&db, "p2", "项目二");
        let kb_a = project_kb(&db, "A 库", "p1");
        let kb_b = project_kb(&db, "B 库", "p2");
        let kb_global = knowledge::create_base_impl(
            &db,
            KnowledgeBaseInput {
                name: "全局库".into(),
                description: String::new(),
                kind: "personal".into(),
                project_id: None,
                workspace_id: None,
            },
        )
        .unwrap()
        .id;
        seed_task(&db, "t-a", Some("p1"));
        seed_task(&db, "t-b", Some("p2"));
        seed_task(&db, "t-global", None);

        let save = |project: Option<&str>, kb_ids: Vec<String>, task_ids: Vec<String>| {
            save_impl(
                &db,
                ContextInput {
                    id: None,
                    name: "上下文".into(),
                    description: String::new(),
                    project_id: project.map(str::to_string),
                    config: ContextConfig {
                        kb_ids,
                        task_ids,
                        ..Default::default()
                    },
                },
            )
        };

        // 项目上下文：可绑全局库 + 本项目库 + 本项目任务。
        let profile = save(
            Some("p1"),
            vec![kb_a.clone(), kb_global.clone()],
            vec!["t-a".into()],
        )
        .unwrap();
        assert_eq!(profile.project_id.as_deref(), Some("p1"));

        // 其他项目私有库 / 任务一律拒绝保存。
        assert!(save(Some("p1"), vec![kb_b.clone()], vec![]).is_err());
        assert!(save(Some("p1"), vec![], vec!["t-b".into()]).is_err());
        // 项目上下文不能绑定全局任务（没有项目归属）。
        assert!(save(Some("p1"), vec![], vec!["t-global".into()]).is_err());

        // 全局上下文：不能绑项目私有库 / 项目任务。
        assert!(save(None, vec![kb_b.clone()], vec![]).is_err());
        assert!(save(None, vec![kb_a.clone()], vec![]).is_err());
        assert!(save(None, vec![kb_global.clone()], vec![]).is_ok());
        assert!(save(None, vec![], vec!["t-a".into()]).is_err());
        assert!(save(None, vec![], vec!["t-global".into()]).is_ok());

        // 绕过保存直接写入旧配置（模拟历史数据）：装配必须重新判定并拒绝。
        let now = now_iso();
        let legacy_config = serde_json::to_string(&ContextConfig {
            kb_ids: vec![kb_b],
            task_ids: vec!["t-b".into()],
            ..Default::default()
        })
        .unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO capability_contexts(id,name,description,project_id,config_json,created_at,updated_at) \
                 VALUES('legacy','旧配置','','p1',?1,?2,?2)",
                params![legacy_config, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        assert!(assemble_impl(&db, Some("legacy"), None, None, None, None, None).is_err());

        // 项目删除后，已保存的上下文必须重新判定，不能继续装配。
        let project_profile = save(Some("p1"), vec![kb_a], vec!["t-a".into()]).unwrap();
        db.with_conn(|conn| {
            conn.execute("DELETE FROM workspace_projects WHERE id='p1'", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        assert!(
            assemble_impl(&db, Some(&project_profile.id), None, None, None, None, None).is_err(),
            "项目删除后上下文必须拒绝装配"
        );
    }

    #[test]
    fn project_assembly_limits_global_knowledge_to_linked_documents() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        let kb_global = knowledge::create_base_impl(
            &db,
            KnowledgeBaseInput {
                name: "全局库".into(),
                description: String::new(),
                kind: "personal".into(),
                project_id: None,
                workspace_id: None,
            },
        )
        .unwrap()
        .id;
        let linked = knowledge::create_text_impl(&db, &kb_global, "共享.md", "LinkedToken 内容")
            .unwrap()
            .1
            .unwrap();
        knowledge::create_text_impl(&db, &kb_global, "未关联.md", "PrivateToken 内容").unwrap();
        knowledge::add_link_impl(&db, &linked, "project", "p1", "", None).unwrap();

        let profile = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "项目上下文".into(),
                description: String::new(),
                project_id: Some("p1".into()),
                config: ContextConfig {
                    kb_ids: vec![kb_global.clone()],
                    ..Default::default()
                },
            },
        )
        .unwrap();

        let bundle = assemble_impl(&db, Some(&profile.id), None, Some("p1"), None, None, None).unwrap();
        let knowledge = bundle
            .sections
            .iter()
            .find(|section| section.kind == "knowledge")
            .expect("应包含知识段");
        assert_eq!(knowledge.items.len(), 1);
        assert_eq!(knowledge.items[0].id, linked);
        assert!(knowledge.items[0].excerpt.contains("LinkedToken"));
        assert!(!knowledge.items[0].excerpt.contains("PrivateToken"));

        // 显式请求另一个项目必须被拒绝，而不是静默按 Profile 项目装配。
        assert!(assemble_impl(&db, Some(&profile.id), None, Some("p2"), None, None, None).is_err());
    }

    #[test]
    fn assemble_respects_budget_and_sources() {
        let db = Db::open_in_memory().unwrap();
        let data = temp_dir("assemble");
        let file = data.join("a.md");
        std::fs::write(&file, "苏州城外的雨夜，林深抵达旧城。".repeat(20)).unwrap();
        let kb_id = knowledge::create_base_impl(
            &db,
            KnowledgeBaseInput {
                name: "小说".into(),
                description: String::new(),
                kind: "personal".into(),
                project_id: None,
                workspace_id: None,
            },
        )
        .unwrap()
        .id;
        knowledge::import_file_impl(&db, &data, &kb_id, file.to_str().unwrap(), "reference", None)
            .unwrap();
        let config = ContextConfig {
            kb_ids: vec![kb_id],
            // 规则占掉大半预算，确保知识片段必须被截断。
            rules: "保持时间线一致与人物设定一致。".repeat(10),
            ..Default::default()
        };
        let bundle = assemble_impl(&db, None, Some(config.clone()), None, None, Some("雨夜"), None).unwrap();
        assert!(bundle.total_chars > 0);
        assert!(bundle.sections.iter().any(|s| s.kind == "knowledge"));
        assert!(bundle.sources.iter().any(|s| s.kind == "knowledge"));
        let small = assemble_impl(&db, None, Some(config), None, None, Some("雨夜"), Some(200)).unwrap();
        assert!(small.total_chars <= 200);
        assert!(small.truncated);
        std::fs::remove_dir_all(data).ok();
    }

    /// 草稿预览：`config` 必须是「当前草稿」，不能被库内已保存配置覆盖。
    #[test]
    fn assemble_prefers_draft_config_over_saved_profile() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        seed_project(&db, "p2", "项目二");
        let kb_old = project_kb(&db, "旧库", "p1");
        let kb_new = project_kb(&db, "新库", "p1");
        knowledge::create_text_impl(&db, &kb_old, "旧.md", "OldToken 内容").unwrap();
        knowledge::create_text_impl(&db, &kb_new, "新.md", "NewToken 内容").unwrap();
        let kb_b = project_kb(&db, "B 库", "p2");

        let profile = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "已保存".into(),
                description: String::new(),
                project_id: Some("p1".into()),
                config: ContextConfig {
                    rules: "旧规则".into(),
                    kb_ids: vec![kb_old.clone()],
                    ..Default::default()
                },
            },
        )
        .unwrap();

        // 1) 改规则后立即预览：必须反映新规则。
        let draft = ContextConfig {
            rules: "新规则".into(),
            kb_ids: vec![kb_old.clone()],
            ..Default::default()
        };
        let bundle =
            assemble_impl(&db, Some(&profile.id), Some(draft), Some("p1"), None, None, None).unwrap();
        let rules = bundle
            .sections
            .iter()
            .find(|section| section.kind == "rules")
            .expect("应包含规则段");
        assert!(rules.items[0].excerpt.contains("新规则"), "草稿规则必须生效");
        assert!(!rules.items[0].excerpt.contains("旧规则"));

        // 2) 改知识库绑定后立即预览：必须使用新库。
        let draft = ContextConfig {
            rules: String::new(),
            kb_ids: vec![kb_new.clone()],
            ..Default::default()
        };
        let bundle =
            assemble_impl(&db, Some(&profile.id), Some(draft), Some("p1"), None, None, None).unwrap();
        let knowledge = bundle
            .sections
            .iter()
            .find(|section| section.kind == "knowledge")
            .expect("应包含知识段");
        assert!(
            knowledge.items.iter().any(|item| item.excerpt.contains("NewToken")),
            "草稿知识库必须生效: {:?}",
            knowledge.items
        );
        assert!(!knowledge.items.iter().any(|item| item.excerpt.contains("OldToken")));

        // 3) 改项目归属后预览：按新项目校验（p1 私有库放到 p2 下必须被拒绝）。
        let draft = ContextConfig {
            kb_ids: vec![kb_old.clone()],
            ..Default::default()
        };
        let err = assemble_impl(&db, Some(&profile.id), Some(draft), Some("p2"), None, None, None)
            .unwrap_err();
        assert!(err.to_string().contains("其他项目"), "{err}");

        // 4) 非法跨项目配置仍然被拒绝（草稿里直接绑 B 的私有库）。
        let draft = ContextConfig {
            kb_ids: vec![kb_b],
            ..Default::default()
        };
        assert!(
            assemble_impl(&db, Some(&profile.id), Some(draft), Some("p1"), None, None, None).is_err()
        );

        // 5) 未保存的新 Profile 能直接预览（无 id）。
        let draft = ContextConfig {
            rules: "草稿规则".into(),
            kb_ids: vec![kb_new],
            ..Default::default()
        };
        let bundle = assemble_impl(&db, None, Some(draft), Some("p1"), None, None, None).unwrap();
        assert!(bundle.sections.iter().any(|section| section.kind == "rules"));

        // 6) 传入不存在的 id 但带草稿配置：按新建草稿处理，不报 NotFound。
        let draft = ContextConfig {
            rules: "未保存".into(),
            ..Default::default()
        };
        assert!(assemble_impl(
            &db,
            Some("no-such-profile"),
            Some(draft),
            Some("p1"),
            None,
            None,
            None
        )
        .is_ok());

        // 7) 按 ID 装配（无草稿）仍读库内配置，且项目错位继续拒绝（MCP 路径不变）。
        let bundle = assemble_impl(&db, Some(&profile.id), None, Some("p1"), None, None, None).unwrap();
        let rules = bundle
            .sections
            .iter()
            .find(|section| section.kind == "rules")
            .expect("应包含规则段");
        assert!(rules.items[0].excerpt.contains("旧规则"));
        assert!(assemble_impl(&db, Some(&profile.id), None, Some("p2"), None, None, None).is_err());
    }

    /// 删除项目后 Context 必须保留「孤儿」身份：不是 Global、不能装配、可重新绑定。
    #[test]
    fn deleted_project_leaves_context_orphaned_not_global() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        seed_project(&db, "p2", "项目二");
        let global_kb = knowledge::create_base_impl(
            &db,
            KnowledgeBaseInput {
                name: "全局库".into(),
                description: String::new(),
                kind: "personal".into(),
                project_id: None,
                workspace_id: None,
            },
        )
        .unwrap()
        .id;

        // 项目 A 的 Profile（绑定 A 私有库）与只含全局库的项目 B Profile。
        let kb_a = project_kb(&db, "A 库", "p1");
        let profile_a = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "A 上下文".into(),
                description: String::new(),
                project_id: Some("p1".into()),
                config: ContextConfig {
                    kb_ids: vec![kb_a],
                    ..Default::default()
                },
            },
        )
        .unwrap();
        let profile_global_only = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "B 上下文".into(),
                description: String::new(),
                project_id: Some("p2".into()),
                config: ContextConfig {
                    kb_ids: vec![global_kb.clone()],
                    ..Default::default()
                },
            },
        )
        .unwrap();
        let global_profile = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "全局上下文".into(),
                description: String::new(),
                project_id: None,
                config: ContextConfig {
                    kb_ids: vec![global_kb.clone()],
                    ..Default::default()
                },
            },
        )
        .unwrap();
        assert_eq!(global_profile.scope_kind, "global");

        // 应用层入口删项目（p1）与直接删库（p2，只靠触发器兜底）都必须留下孤儿身份。
        crate::project_hub::service::delete_project(&db, "p1").unwrap();
        db.with_conn(|conn| {
            conn.execute("DELETE FROM workspace_projects WHERE id='p2'", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        for profile in [&profile_a, &profile_global_only] {
            let after = get_impl(&db, &profile.id).unwrap();
            assert_eq!(after.scope_kind, "orphaned", "{} 不得退化为全局", profile.id);
            assert_eq!(after.project_id, None, "project_id 必须置空");
            assert_eq!(
                after.orphan_project_id.as_deref(),
                profile.project_id.as_deref(),
                "必须保留原项目 id"
            );
            let err =
                assemble_impl(&db, Some(&profile.id), None, None, None, None, None).unwrap_err();
            assert!(err.to_string().contains("所属项目已删除"), "{err}");
        }

        // 全局 Profile 完全不受影响。
        let global_after = get_impl(&db, &global_profile.id).unwrap();
        assert_eq!(global_after.scope_kind, "global");
        assert!(assemble_impl(&db, Some(&global_profile.id), None, None, None, None, None).is_ok());

        // 编辑孤儿配置但不改项目：必须保持孤儿，不能静默变成全局。
        let renamed = save_impl(
            &db,
            ContextInput {
                id: Some(profile_a.id.clone()),
                name: "A 改名".into(),
                description: String::new(),
                project_id: None,
                config: ContextConfig::default(),
            },
        )
        .unwrap();
        assert_eq!(renamed.scope_kind, "orphaned");
        assert_eq!(renamed.orphan_project_id.as_deref(), Some("p1"));

        // 孤儿不能被复制成「全局副本」。
        assert!(duplicate_impl(&db, &profile_a.id).is_err());

        // 重新绑定到新项目：恢复可用，装配按新项目校验并通过。
        seed_project(&db, "p3", "项目三");
        let rebound = save_impl(
            &db,
            ContextInput {
                id: Some(profile_a.id.clone()),
                name: "A 上下文".into(),
                description: String::new(),
                project_id: Some("p3".into()),
                config: ContextConfig {
                    kb_ids: vec![global_kb],
                    ..Default::default()
                },
            },
        )
        .unwrap();
        assert_eq!(rebound.scope_kind, "project");
        assert_eq!(rebound.project_id.as_deref(), Some("p3"));
        assert!(rebound.orphan_project_id.is_none());
        assert!(assemble_impl(&db, Some(&rebound.id), None, Some("p3"), None, None, None).is_ok());
    }

    #[test]
    fn orphaned_profile_can_explicitly_become_global() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        seed_project(&db, "p2", "项目二");
        let global_kb = knowledge::create_base_impl(
            &db,
            KnowledgeBaseInput {
                name: "全局库".into(),
                description: String::new(),
                kind: "personal".into(),
                project_id: None,
                workspace_id: None,
            },
        )
        .unwrap()
        .id;
        let kb_a = project_kb(&db, "A 库", "p1");
        // 绑定项目私有库的孤儿：转全局必须被拒绝，不能把项目资源带进全局。
        let bound = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "A 上下文".into(),
                description: String::new(),
                project_id: Some("p1".into()),
                config: ContextConfig {
                    kb_ids: vec![kb_a],
                    ..Default::default()
                },
            },
        )
        .unwrap();
        // 只含全局库的项目配置：删除项目后允许显式转全局。
        let convertible = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "B 上下文".into(),
                description: String::new(),
                project_id: Some("p2".into()),
                config: ContextConfig {
                    kb_ids: vec![global_kb.clone()],
                    ..Default::default()
                },
            },
        )
        .unwrap();
        let already_global = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "全局上下文".into(),
                description: String::new(),
                project_id: None,
                config: ContextConfig {
                    kb_ids: vec![global_kb],
                    ..Default::default()
                },
            },
        )
        .unwrap();

        crate::project_hub::service::delete_project(&db, "p1").unwrap();
        crate::project_hub::service::delete_project(&db, "p2").unwrap();

        let denied = orphan_to_global_impl(&db, &bound.id).unwrap_err();
        assert!(
            denied.to_string().contains("项目私有") || denied.to_string().contains("全局"),
            "项目私有资源不得随转换进入全局: {denied}"
        );
        assert_eq!(get_impl(&db, &bound.id).unwrap().scope_kind, "orphaned");

        let converted = orphan_to_global_impl(&db, &convertible.id).unwrap();
        assert_eq!(converted.scope_kind, "global");
        assert_eq!(converted.project_id, None);
        assert!(converted.orphan_project_id.is_none());
        assert!(assemble_impl(&db, Some(&convertible.id), None, None, None, None, None).is_ok());

        // 非孤儿（包括本来就是全局的配置）不允许走这条恢复路径。
        assert!(orphan_to_global_impl(&db, &already_global.id).is_err());
    }

    #[test]
    fn default_profile_is_unique_per_scope_and_replaces_previous() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        let save = |name: &str, project: Option<&str>| {
            save_impl(
                &db,
                ContextInput {
                    id: None,
                    name: name.into(),
                    description: String::new(),
                    project_id: project.map(str::to_string),
                    config: ContextConfig::default(),
                },
            )
            .unwrap()
        };
        let a = save("A", Some("p1"));
        let b = save("B", Some("p1"));
        let global = save("全局", None);

        let a_default = set_default_impl(&db, &a.id).unwrap();
        assert!(a_default.is_default);

        // 同项目第二个默认生效后，旧默认必须被置 0（部分唯一索引约束）。
        let b_default = set_default_impl(&db, &b.id).unwrap();
        assert!(b_default.is_default);
        assert!(!get_impl(&db, &a.id).unwrap().is_default);

        // 全局默认与项目默认互不影响。
        let g_default = set_default_impl(&db, &global.id).unwrap();
        assert!(g_default.is_default);
        assert!(get_impl(&db, &b.id).unwrap().is_default);
    }

    #[test]
    fn delete_default_profile_returns_explicit_fallback_hint() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        let a = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "A".into(),
                description: String::new(),
                project_id: Some("p1".into()),
                config: ContextConfig::default(),
            },
        )
        .unwrap();
        let b = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "B".into(),
                description: String::new(),
                project_id: Some("p1".into()),
                config: ContextConfig::default(),
            },
        )
        .unwrap();
        set_default_impl(&db, &a.id).unwrap();

        let report = delete_impl(&db, &a.id).unwrap();
        assert!(report.deleted);
        let fallback = report.fallback.expect("删除默认上下文必须返回回退提示");
        assert_eq!(fallback.kind, "next_profile");
        assert_eq!(fallback.profile_name.as_deref(), Some("B"));

        // 同作用域没有剩余 Profile：明确提示需要重新创建/指定，不按 updated_at 推断。
        let report2 = delete_impl(&db, &b.id).unwrap();
        assert_eq!(report2.fallback.expect("应仍有回退提示").kind, "none");
    }

    #[test]
    fn task_binding_rejects_cross_project_and_global_mismatch() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        seed_project(&db, "p2", "项目二");
        let pa = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "P1 上下文".into(),
                description: String::new(),
                project_id: Some("p1".into()),
                config: ContextConfig::default(),
            },
        )
        .unwrap();
        let pb = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "P2 上下文".into(),
                description: String::new(),
                project_id: Some("p2".into()),
                config: ContextConfig::default(),
            },
        )
        .unwrap();
        let global = save_impl(
            &db,
            ContextInput {
                id: None,
                name: "全局上下文".into(),
                description: String::new(),
                project_id: None,
                config: ContextConfig::default(),
            },
        )
        .unwrap();

        seed_task(&db, "t1", Some("p1"));
        seed_task(&db, "t2", Some("p2"));
        seed_task(&db, "tg", None);

        // 项目 P2 的 Profile 不能绑定 P1 任务。
        assert!(task_binding_set_impl(&db, "t1", &pb.id, None).is_err());
        // 全局 Profile 不能绑定项目任务。
        assert!(task_binding_set_impl(&db, "t2", &global.id, None).is_err());

        let binding = task_binding_set_impl(&db, "t1", &pa.id, None).unwrap();
        assert_eq!(binding.project_id.as_deref(), Some("p1"));
        let got = task_binding_get_impl(&db, "t1").unwrap().unwrap();
        assert_eq!(got.profile_id, pa.id);

        // 全局 Profile 绑定全局任务。
        let global_binding = task_binding_set_impl(&db, "tg", &global.id, None).unwrap();
        assert_eq!(global_binding.project_id, None);
    }

    #[test]
    fn picker_options_are_scoped_to_project() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        seed_project(&db, "p2", "项目二");
        let kb_p1 = project_kb(&db, "P1 库", "p1");
        let kb_p2 = project_kb(&db, "P2 库", "p2");
        let kb_global = knowledge::create_base_impl(
            &db,
            KnowledgeBaseInput {
                name: "全局库".into(),
                description: String::new(),
                kind: "personal".into(),
                project_id: None,
                workspace_id: None,
            },
        )
        .unwrap()
        .id;

        // 未关联任何项目的全局库不能进入项目选择器；显式关联文档后才可见。
        let data = temp_dir("picker");
        let file = data.join("global.md");
        std::fs::write(&file, "全局共享内容").unwrap();
        let (_, doc_id) = knowledge::import_file_impl(
            &db,
            &data,
            &kb_global,
            file.to_str().unwrap(),
            "reference",
            None,
        )
        .unwrap();
        let doc_id = doc_id.expect("导入应返回文档 id");
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,label,created_at) \
                 VALUES('lk-picker-p1',?1,'project','p1','',?2)",
                params![doc_id, now_iso()],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let project_opts = picker_options_impl(&db, Some("p1")).unwrap();
        let project_ids: Vec<String> =
            project_opts.knowledge_bases.iter().map(|k| k.id.clone()).collect();
        assert!(project_ids.contains(&kb_p1));
        assert!(project_ids.contains(&kb_global));
        assert!(!project_ids.contains(&kb_p2), "不得返回其他项目私有库");

        let global_opts = picker_options_impl(&db, None).unwrap();
        let global_ids: Vec<String> =
            global_opts.knowledge_bases.iter().map(|k| k.id.clone()).collect();
        assert!(global_ids.contains(&kb_global));
        assert!(!global_ids.contains(&kb_p1));
        assert!(!global_ids.contains(&kb_p2));
    }

    #[test]
    fn preview_reports_missing_resources_and_budget() {
        let db = Db::open_in_memory().unwrap();
        seed_project(&db, "p1", "项目一");
        let now = now_iso();
        let profile_id = uuid::Uuid::new_v4().to_string();
        let config = serde_json::to_string(&ContextConfig {
            kb_ids: vec!["missing-kb".into()],
            task_ids: vec!["missing-task".into()],
            ..Default::default()
        })
        .unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO capability_contexts(id,name,description,project_id,config_json,\
                 created_at,updated_at,scope_kind) \
                 VALUES(?1,'漂移上下文','',?2,?3,?4,?4,'project')",
                params![profile_id, "p1", config, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let preview = preview_impl(&db, Some(&profile_id), Some("p1"), None, Some(200)).unwrap();
        assert_eq!(preview.project_id.as_deref(), Some("p1"));
        assert_eq!(preview.budget.max_chars, 200);
        let reasons: Vec<String> = preview.excluded.iter().map(|e| e.reason.clone()).collect();
        assert!(reasons.iter().any(|r| r.contains("缺失")), "应列出缺失资源: {reasons:?}");
        assert!(preview.generated_at.len() >= 19);
    }
}
