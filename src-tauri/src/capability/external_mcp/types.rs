//! 外部 MCP 管理：types 领域。
//! 由 `external_mcp/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 类型 ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvEntryInfo {
    pub key: String,
    /// 只表达是否已保存值；值本身永不返回。
    pub has_value: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
    /// 兼容字段：等价于 `risk_level == "high"`。
    pub high_risk: bool,
    /// low | medium | high | unknown
    pub risk_level: String,
    /// 为什么危险（可展示给用户，不只显示 High Risk）。
    pub risk_reasons: Vec<String>,
    /// Server 声明的 ToolAnnotations；**不可信提示**，不是安全边界。
    pub annotations: Value,
    /// 用户是否已显式信任该 Server（`allow_high_risk`）。
    pub trusted: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpResourceInfo {
    pub uri: String,
    pub name: String,
    pub description: String,
    pub mime_type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpPromptInfo {
    pub name: String,
    pub description: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalMcpServer {
    pub id: String,
    pub name: String,
    pub transport: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<EnvEntryInfo>,
    pub enabled: bool,
    pub allow_high_risk: bool,
    pub status: String,
    pub last_error: String,
    pub server_info: Value,
    pub tools: Vec<McpToolInfo>,
    pub resources: Vec<McpResourceInfo>,
    pub prompts: Vec<McpPromptInfo>,
    pub last_connected_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConnectionReport {
    pub ok: bool,
    pub duration_ms: i64,
    pub protocol_version: String,
    pub server_info: Value,
    pub tools: Vec<McpToolInfo>,
    pub resources: Vec<McpResourceInfo>,
    pub prompts: Vec<McpPromptInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCallReport {
    pub ok: bool,
    /// 已开始写入 tools/call；写入失败也可能已有部分请求到达服务端。
    pub request_sent: bool,
    #[serde(skip)]
    pub(crate) indeterminate: bool,
    pub duration_ms: i64,
    pub is_error: bool,
    pub content: Value,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCallRecord {
    pub id: String,
    pub server_id: String,
    pub tool_name: String,
    pub success: bool,
    pub duration_ms: i64,
    pub error: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCallPage {
    pub items: Vec<McpCallRecord>,
    pub total: i64,
    pub offset: usize,
    pub limit: usize,
    pub has_more: bool,
}

/// 调用主体：直接调用与 Recipe 步骤复用同一授权策略。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum McpSubject {
    /// 前端直接发起的工具调用。
    Direct,
    /// Recipe 运行步骤；`run_id` 仅用于审计追溯，不参与授权判定。
    Recipe { run_id: String },
}

impl McpSubject {
    /// 持久化到 `external_mcp_confirmations.subject_kind` 的取值。
    pub fn subject_kind(&self) -> &'static str {
        match self {
            McpSubject::Direct => "direct_call",
            McpSubject::Recipe { .. } => "recipe_run",
        }
    }
}

/// 统一授权入口返回结果（与前端 `McpCallOutcome` 字段逐字一致）。
///
/// `status`：`ok | failed | indeterminate | confirmation_required | denied | disabled | error`；
/// 已尝试执行时携带 `report`，包括失败与结果未知。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCallOutcome {
    pub status: String,
    pub risk_level: String,
    pub requires_confirmation: bool,
    pub authorization_id: Option<String>,
    pub confirmation_reason: String,
    pub report: Option<McpCallReport>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvEntryInput {
    pub key: String,
    #[serde(default)]
    pub value: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: Vec<EnvEntryInput>,
}
