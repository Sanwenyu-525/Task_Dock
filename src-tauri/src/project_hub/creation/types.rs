//! 请求与结果类型。

use super::*;

/// 工作目录模式。三者语义互斥，不允许用「路径不存在」推断「新建」。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DirectoryMode {
    /// 只创建项目元数据，不落任何目录。
    MetadataOnly,
    /// 关联已有目录：允许离线（移动硬盘/网络盘），不允许是文件。
    AttachExisting,
    /// 创建新目录：父目录必须存在、目标必须不存在。
    CreateNew,
}

impl DirectoryMode {
    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw.trim() {
            "" | "metadata_only" | "metadata" => Self::MetadataOnly,
            "attach_existing" | "attach" | "existing" => Self::AttachExisting,
            "create_new" | "create" => Self::CreateNew,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::MetadataOnly => "metadata_only",
            Self::AttachExisting => "attach_existing",
            Self::CreateNew => "create_new",
        }
    }

    /// 未显式指定时的默认值：有路径按「关联已有目录」，否则只建元数据。
    ///
    /// 这是既有产品的兼容行为（工作台允许先建项目、目录稍后补），**不是**「新建目录」。
    pub fn default_for(root_path: &str) -> Self {
        if root_path.trim().is_empty() {
            Self::MetadataOnly
        } else {
            Self::AttachExisting
        }
    }
}

// ── 请求归属（幂等作用域）───────────────────────────────────────────
//
// 幂等作用域 = (principal_kind, principal_id, client_request_id)。
// Agent ID、请求 ID 与授权策略是三件事：归属只认发起者身份，不掺策略；
// 不同主体使用相同请求 ID 各自独立处理，绝不允许通过重放命中或接管他人的项目。

/// 创建请求的主体类别。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrincipalKind {
    /// 可信本机人类（UI、未带 token 的本机 CLI）。
    LocalHuman,
    /// 经 Token 认证的 Agent（稳定主体 ID = `mcp_agents.id`，即 agent_row_id）。
    RegisteredAgent,
}

impl PrincipalKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::LocalHuman => "local_human",
            Self::RegisteredAgent => "registered_agent",
        }
    }
}

/// 创建请求的发起者身份（幂等归属 + 事件真实 actor）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RequestPrincipal {
    pub kind: PrincipalKind,
    /// LocalHuman 为空串（本机单用户）；RegisteredAgent 为 `mcp_agents.id`。
    pub id: String,
}

impl RequestPrincipal {
    /// 本机人类（UI / 未带 token 的 CLI）。
    pub fn local_human() -> Self {
        Self {
            kind: PrincipalKind::LocalHuman,
            id: String::new(),
        }
    }

    /// 已认证 Agent：必须携带 `mcp_agents.id`（行 ID），不能用 agent_id 展示名。
    pub fn agent(row_id: &str) -> Self {
        Self {
            kind: PrincipalKind::RegisteredAgent,
            id: row_id.trim().to_string(),
        }
    }
}

/// 幂等作用域（持久化在 `project_create_requests`，迁移 v92）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdempotencyScope {
    pub principal_kind: PrincipalKind,
    pub principal_id: String,
    pub client_request_id: String,
}

impl IdempotencyScope {
    /// 本机人类在库内的稳定主体 ID（本机单用户，无账号体系）。
    pub const LOCAL_PRINCIPAL_ID: &'static str = "local";

    pub fn from_principal(principal: &RequestPrincipal, client_request_id: &str) -> Option<Self> {
        if client_request_id.trim().is_empty() {
            return None;
        }
        let principal_id = match principal.kind {
            PrincipalKind::LocalHuman => Self::LOCAL_PRINCIPAL_ID,
            // Agent 身份必须能定位到具体行：缺行 ID 的归属不参与幂等（fail-closed）。
            PrincipalKind::RegisteredAgent if principal.id.trim().is_empty() => return None,
            PrincipalKind::RegisteredAgent => principal.id.trim(),
        };
        Some(Self {
            principal_kind: principal.kind,
            principal_id: principal_id.to_string(),
            client_request_id: client_request_id.trim().to_string(),
        })
    }
}

/// 创建成功后给创建者授予的范围。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentAccessPolicy {
    /// 不自动授权（人类 UI 走既有授权界面）。
    None,
    /// 只授予刚创建的项目根。
    CreatorProject,
    /// **deprecated**：与 `CreatorProject` 行为完全一致（只授项目根）。
    /// `mcp_agent_grants.project_id` 外键在 v91 已指向项目根，计划级授权不再存在；
    /// 保留枚举与 parse 只为兼容旧调用与旧审计记录，新代码一律用 `CreatorProject`。
    CreatorProjectAndPlan,
}

impl AgentAccessPolicy {
    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw.trim() {
            "" | "none" => Self::None,
            "creator_project" => Self::CreatorProject,
            "creator_project_and_plan" => Self::CreatorProjectAndPlan,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::CreatorProject => "creator_project",
            Self::CreatorProjectAndPlan => "creator_project_and_plan",
        }
    }
}

/// 初始计划草案：与项目根同事务落库。
#[derive(Clone, Debug, Default)]
pub struct InitialPlanDraft {
    pub goals: Vec<CreateGoalInput>,
    pub phases: Vec<CreatePhaseInput>,
    pub features: Vec<CreateFeatureInput>,
    pub tasks: Vec<CreateTaskInput>,
    pub capabilities: Vec<CreateCapabilityInput>,
}

impl InitialPlanDraft {
    pub fn is_empty(&self) -> bool {
        self.goals.is_empty()
            && self.phases.is_empty()
            && self.features.is_empty()
            && self.tasks.is_empty()
            && self.capabilities.is_empty()
    }
}

#[derive(Clone, Debug)]
pub struct CreateProjectRequest {
    pub client_request_id: String,
    pub name: String,
    pub kind: String,
    pub description: String,
    pub goal: String,
    pub target_date: Option<String>,
    pub template_id: Option<String>,
    pub root_path: Option<String>,
    pub directory_mode: DirectoryMode,
    pub dev_project_id: Option<String>,
    /// 工作空间备注（None = 与描述一致；两者都是项目根字段）。
    pub note: Option<String>,
    /// 计划容器名称（None = 与项目同名）。
    pub plan_name: Option<String>,
    pub plan_description: Option<String>,
    pub plan_status: Option<String>,
    pub draft: InitialPlanDraft,
    pub agent_access_policy: AgentAccessPolicy,
    /// 发起者身份：幂等归属与事件真实 actor 的唯一事实源。
    /// 入口层（UI / CLI / MCP / REST）必须从已解析的 Principal 构造，禁止用环境变量猜。
    pub principal: RequestPrincipal,
}

impl CreateProjectRequest {
    /// 由项目中枢/规划入口的既有请求构造（阶段/功能/任务/能力来自草案）。
    pub fn from_hub_input(input: CreateProjectInput, mode: DirectoryMode) -> Self {
        Self {
            client_request_id: input.client_request_id.unwrap_or_default(),
            name: input.name,
            kind: input.kind,
            description: input.description,
            goal: input.goal,
            target_date: input.target_date,
            template_id: input.template_id,
            root_path: input.root_path,
            directory_mode: mode,
            dev_project_id: None,
            note: None,
            plan_name: None,
            plan_description: None,
            plan_status: Some("planning".into()),
            draft: InitialPlanDraft {
                goals: input.goals,
                phases: input.phases,
                features: input.features,
                tasks: input.tasks,
                capabilities: input.capabilities,
            },
            agent_access_policy: AgentAccessPolicy::None,
            principal: RequestPrincipal::local_human(),
        }
    }
}

/// 创建工作空间视图（项目执行面）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkspaceView {
    pub project_id: String,
    pub root_path: String,
    /// 目录当前是否存在（离线只是事实，不是错误）。
    pub root_exists: bool,
    pub dev_project_id: Option<String>,
    pub provisioning_status: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCreateResult {
    /// false = 幂等重放，返回既有结果。
    pub created: bool,
    pub project: ProjectSummary,
    pub active_plan: ProjectPlanSummary,
    pub workspace: ProjectWorkspaceView,
    pub provisioning_status: String,
}

// ── 规范化 ──────────────────────────────────────────────────────────

/// 清洗后的创建请求：摘要必须基于清洗后的值。
pub(crate) struct Prepared {
    pub(crate) clean: CleanCreate,
    pub(crate) note: Option<String>,
    pub(crate) plan_name: Option<String>,
    pub(crate) plan_description: Option<String>,
    pub(crate) plan_status: String,
    pub(crate) mode: DirectoryMode,
    pub(crate) dev_project_id: Option<String>,
    pub(crate) policy: AgentAccessPolicy,
    /// 发起者真实身份：与 scope 独立（scope=None 时身份仍然在场，绝不丢失）。
    pub(crate) principal: RequestPrincipal,
    /// 幂等作用域（None = 未提供 clientRequestId 或身份缺失，不做幂等）。
    pub(crate) scope: Option<IdempotencyScope>,
    pub(crate) digest_v1: String,
    pub(crate) digest_v2: String,
}
