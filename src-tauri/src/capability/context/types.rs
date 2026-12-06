//! 上下文类型与配置。

use super::*;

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_source: Option<TaskProfileSource>,
    pub profile_name: String,
    pub project_id: Option<String>,
    pub sections: Vec<BundleSection>,
    pub sources: Vec<BundleSource>,
    pub excluded: Vec<ContextExclusion>,
    pub budget: ContextBudget,
    pub generated_at: String,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskProfileSource {
    TaskBinding,
    ProjectDefault,
    GlobalDefault,
    SafeDefault,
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
