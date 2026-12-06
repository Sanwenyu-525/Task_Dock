//! 能力中心专业工作台契约（v118 整改轮）。
//!
//! 只含类型；由 `models.ts` barrel 汇总。后端命令名与字段必须逐字对应，
//! 任何一侧改名都属于契约破坏，需回主协调者确认。

/* ── Skill：Adapter 注册表与扫描 ───────────────────────────────── */

/** Skill 来源作用域（与后端 `source_scope` 一致）。 */
export type SkillSourceScope = "user" | "project" | "workspace" | "custom" | "managed";

export type SkillAccessStatus = "ok" | "unreadable" | "permission_denied" | "unknown";

/** 目录「发现」不等于 Agent 实际加载；无法验证时为 unknown。 */
export type SkillAgentLoadState = "unknown" | "loaded" | "not_loaded";

export type SkillFileCategory = "manifest" | "script" | "reference" | "prompt" | "asset" | "other";

/** Adapter 对单个根目录的静态描述（未扫描时的规则来源）。 */
export interface SkillAdapterRoot {
  sourceRootId: string;
  scope: SkillSourceScope;
  /** 展示用路径模板，如 `~/.claude/skills`、`<project>/.codex/skills`。 */
  pathTemplate: string;
  /** 需要显式项目参数时才解析。 */
  projectScoped: boolean;
}

export interface SkillAdapterInfo {
  agentId: string;
  displayName: string;
  adapterVersion: string;
  /** supported=官方目录已核实；detection_only=仅能检测安装；unsupported=未核实。 */
  support: "supported" | "detection_only" | "unsupported";
  /** 本地安装/配置检测（与 Task Dock 授权无关）。 */
  installed: boolean;
  /** 是否已接入 Task Dock（身份注册）。 */
  registered: boolean;
  /** 是否在 Task Dock 获得授权。 */
  authorized: boolean;
  roots: SkillAdapterRoot[];
  supportedSince: string;
  evidenceUrl: string;
  diagnostics: string[];
}

export interface SkillScanRequest {
  agentIds?: string[];
  /** 为空且 scanAllProjects=false 时只扫描用户级与自定义根。 */
  projectIds?: string[];
  scanAllProjects: boolean;
  includeUserRoots: boolean;
  customRootIds?: string[];
}

export type SkillScanRootStatus =
  | "complete"
  | "partial"
  | "missing_root"
  | "permission_denied"
  | "cancelled"
  | "not_scanned";

export interface SkillScanRootResult {
  sourceRootId: string;
  agentId: string;
  scope: SkillSourceScope;
  path: string;
  resolved: boolean;
  exists: boolean;
  readable: boolean;
  scanStatus: SkillScanRootStatus;
  diagnostic: string;
  discovered: number;
}

export interface SkillScanStats {
  discovered: number;
  updated: number;
  unchanged: number;
  missingRoot: number;
  permissionDenied: number;
  parseFailed: number;
  fileLost: number;
  cancelled: number;
  incomplete: number;
  /** 仅在根目录 complete 时才允许标记丢失。 */
  markedMissing: number;
}

export interface SkillScanReportV2 {
  scanId: string;
  status: "complete" | "partial" | "cancelled" | "failed";
  startedAt: string;
  finishedAt: string | null;
  stats: SkillScanStats;
  roots: SkillScanRootResult[];
  diagnostics: string[];
}

export interface SkillScanRunRecord {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "complete" | "partial" | "cancelled" | "failed";
  rootCount: number;
  stats: SkillScanStats;
  diagnostics: string[];
}

export interface SkillCustomRoot {
  id: string;
  path: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/* ── Skill：安装实例与文件资源管理器 ───────────────────────────── */

/** 列表/详情扩展字段（后端 v118 追加）。 */
export interface SkillInstallationMeta {
  adapterId: string;
  adapterName: string;
  sourceRootId: string;
  sourceScope: SkillSourceScope;
  packageId: string;
  manifestHash: string;
  packageHash: string;
  fileCount: number;
  accessStatus: SkillAccessStatus;
  agentLoadState: SkillAgentLoadState;
  parseError: string;
  frontmatter: Record<string, unknown>;
  lastScanId: string;
}

export interface SkillFileNode {
  relativePath: string;
  name: string;
  isDir: boolean;
  sizeBytes: number;
  modifiedAt: string | null;
  category: SkillFileCategory;
  childCount: number;
}

export interface SkillFileQuery {
  installationId: string;
  relativeDir?: string;
  offset?: number;
  limit?: number;
  query?: string;
  category?: SkillFileCategory;
}

export interface SkillFilePage {
  installationId: string;
  relativeDir: string;
  nodes: SkillFileNode[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

/** 文件内容种类；不支持格式必须给真实原因，不伪造预览。 */
export type SkillFileKind = "markdown" | "text" | "code" | "image" | "binary" | "unsupported" | "error";

export interface SkillFileContent {
  installationId: string;
  relativePath: string;
  kind: SkillFileKind;
  language: string;
  mime: string;
  sizeBytes: number;
  modifiedAt: string | null;
  content: string;
  truncated: boolean;
  reason: string;
}

/** SKILL.md 文档形态：正文与 Frontmatter 分离，编辑必须保留 Frontmatter。 */
export interface SkillDocument {
  installationId: string;
  name: string;
  rawContent: string;
  body: string;
  frontmatter: string;
  frontmatterFields: { key: string; value: string }[];
  parseError: string;
}

/* ── MCP：统一风险授权结果 ─────────────────────────────────────── */

export type McpCallStatus = "ok" | "confirmation_required" | "denied" | "disabled" | "error" | "failed" | "indeterminate";

export interface McpCallOutcome {
  status: McpCallStatus;
  riskLevel: "low" | "medium" | "high" | "unknown";
  requiresConfirmation: boolean;
  /** 需要确认或已确认时返回的一次性令牌。 */
  authorizationId: string | null;
  confirmationReason: string;
  report: import("./knowledge").McpCallReport | null;
  error: string | null;
}

/* ── 上下文：默认 Profile、任务绑定与装配预览 ──────────────────── */

export interface CapabilityContextTaskBinding {
  taskId: string;
  profileId: string;
  projectId: string | null;
  updatedAt: string;
}

export interface CapabilityContextExclusion {
  kind: string;
  id: string;
  label: string;
  reason: string;
}

export interface CapabilityContextBudget {
  maxChars: number;
  usedChars: number;
  truncated: boolean;
  sections: { kind: string; chars: number }[];
}

export interface CapabilityAssemblyPreview {
  profileSource?: "task_binding" | "project_default" | "global_default" | "safe_default";
  profileId: string | null;
  profileName: string;
  projectId: string | null;
  sections: import("./knowledge").CapabilityBundleSection[];
  sources: import("./knowledge").CapabilityBundleSource[];
  excluded: CapabilityContextExclusion[];
  budget: CapabilityContextBudget;
  generatedAt: string;
}

/** 搜索选择器数据源（知识/技能/工具/任务），不要求用户手输 ID。 */
export interface CapabilityPickerOptions {
  knowledgeBases: { id: string; name: string; scope: string }[];
  skills: { id: string; name: string; scope: string; riskLevel: string }[];
  mcpTools: { serverId: string; serverName: string; toolName: string; riskLevel: string }[];
  tasks: { id: string; title: string; status: string }[];
}

/* ── 配方：准备运行与逐步授权 ──────────────────────────────────── */

export interface CapabilityRecipeApproval {
  index: number;
  authorizationId: string;
}

export interface CapabilityRecipeRunPlanStep {
  index: number;
  type: string;
  label: string;
  requiresConfirmation: boolean;
  riskLevel: "low" | "medium" | "high" | "unknown";
  warnings: string[];
  /** prepare 阶段下发的一次性授权令牌；无需确认的步骤为 null。 */
  authorizationId: string | null;
}

export interface CapabilityRecipeRunPlan {
  recipeRevision: string;
  recipeId: string;
  projectId: string | null;
  scopeKind: "global" | "project";
  steps: CapabilityRecipeRunPlanStep[];
  blocked: boolean;
  blockReasons: string[];
}
