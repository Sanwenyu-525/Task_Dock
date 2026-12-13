//! 从 `models.ts` 拆出的知识与 AI 能力中心契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export type KnowledgeBaseKind = "personal" | "project" | "workspace";

/** 知识库归属分类（后端按 kind + 绑定派生，不落库）。 */
export type KnowledgeOwnership = "global" | "project" | "workspaceLegacy" | "unowned";

/** 知识库列表作用域：全局管理列表与项目视图必须是不同查询。 */
export type KnowledgeListScope = "all" | "global" | "project" | "unowned";

export type KnowledgeSourceKind = "file" | "folder" | "note" | "capture" | "text";

export type KnowledgeSourceMode = "reference" | "imported";

export type KnowledgeDocStatus = "pending" | "indexed" | "failed";

/** 来源健康独立于索引状态；检查结果只在当前界面会话保留。 */
export type KnowledgeSourceStatus = "current" | "changed" | "missing" | "inaccessible" | "unsupported" | "unknown" | "standalone";

export interface KnowledgeSourceCheck {
  docId: string;
  sourceKind: KnowledgeSourceKind;
  sourceMode: KnowledgeSourceMode;
  status: KnowledgeSourceStatus;
  checkedAt: string;
  indexedAt: string | null;
  sourceHash: string | null;
  indexedHash: string;
  reasonCode: string;
  reason: string;
}

export interface KnowledgeBase {
  id: string;
  name: string;
  description: string;
  kind: KnowledgeBaseKind;
  /** 归属分类（后端派生）：全局 / 项目 / 兼容旧工作区 / 未归属（绑定项目被删）。 */
  ownership: KnowledgeOwnership;
  projectId: string | null;
  /** 工作区类型知识库的真实绑定（复用 workspace_projects.id）。 */
  workspaceId: string | null;
  favorite: boolean;
  docCount: number;
  indexedCount: number;
  failedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeDocument {
  id: string;
  kbId: string;
  title: string;
  sourceKind: KnowledgeSourceKind;
  sourceMode: KnowledgeSourceMode;
  sourcePath: string | null;
  mime: string;
  sizeBytes: number;
  contentHash: string;
  status: KnowledgeDocStatus;
  error: string;
  chunkCount: number;
  indexedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeLink {
  id: string;
  docId: string;
  targetKind: "task" | "project" | "note" | "agent_session" | "workflow" | "file";
  targetId: string;
  label: string;
  createdAt: string;
}

export interface KnowledgeDocumentDetail extends KnowledgeDocument {
  content: string;
  truncated: boolean;
  links: KnowledgeLink[];
}

export interface KnowledgeBaseDetail extends KnowledgeBase {
  recentDocuments: KnowledgeDocument[];
}

export interface KnowledgeStats {
  kbCount: number;
  docCount: number;
  indexedCount: number;
  failedCount: number;
  chunkCount: number;
}

export interface KnowledgeDocumentPage {
  documents: KnowledgeDocument[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface KnowledgeImportItem {
  path: string;
  status: "imported" | "skipped" | "duplicate" | "failed";
  reason: string;
}

export interface KnowledgeImportReport {
  imported: number;
  skipped: number;
  duplicates: number;
  failed: number;
  items: KnowledgeImportItem[];
  documents: KnowledgeDocument[];
}

export interface KnowledgeSearchHit {
  docId: string;
  kbId: string;
  kbName: string;
  title: string;
  sourceKind: KnowledgeSourceKind;
  sourcePath: string | null;
  snippet: string;
  chunkOffset: number;
  rank: number;
  status: string;
  updatedAt: string;
}

export interface KnowledgeSearchPage {
  query: string;
  hits: KnowledgeSearchHit[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

/**
 * 文档索引分块（只读诊断）。
 *
 * `startOffset` 是原文字符偏移，不是 Token 数量；`content` 是 1200 字符窗口，
 * 相邻块有 200 字符重叠。
 */
export interface KnowledgeDocumentChunk {
  ordinal: number;
  startOffset: number;
  content: string;
}

export interface KnowledgeDocumentChunkPage {
  chunks: KnowledgeDocumentChunk[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export type KnowledgeWikiPageType = "source" | "entity" | "concept" | "topic" | "query";
export type KnowledgeWikiPageStatus = "draft" | "published" | "archived";

export type KnowledgeWikiPageScope =
  | { scope: "project"; projectId: string }
  | { scope: Exclude<KnowledgeListScope, "project">; projectId?: never };

export interface KnowledgeWikiPage {
  id: string;
  kbId: string;
  pageType: KnowledgeWikiPageType;
  slug: string;
  title: string;
  summary: string;
  content: string;
  status: KnowledgeWikiPageStatus;
  revision: number;
  contentHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeWikiPageInput {
  kbId: string;
  pageType: KnowledgeWikiPageType;
  slug: string;
  title: string;
  summary?: string;
  content?: string;
  status?: KnowledgeWikiPageStatus;
}

export type KnowledgeWikiPagePatch = Partial<Omit<KnowledgeWikiPageInput, "kbId">> & {
  expectedRevision: number;
};

export interface KnowledgeWikiPageList {
  pages: Omit<KnowledgeWikiPage, "content">[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface KnowledgeWikiPageDeleteResult {
  pageId: string;
  kbId: string;
  deleted: true;
  revision: number;
}

export interface SkillRiskNote {
  kind: string;
  detail: string;
  file: string;
}

export interface SkillSummary extends Partial<Pick<import("./capability-workspace").SkillInstallationMeta,
  "adapterId" | "sourceScope" | "sourceRootId" | "lastScanId">> {
  id: string;
  name: string;
  description: string;
  sourceKind: "discovered" | "imported";
  sourcePath: string;
  scope: "global" | "project" | "workspace" | "agent";
  projectId: string | null;
  workspaceId: string | null;
  /** 作用域为 agent 时复用 mcp_agents.id。 */
  agentId: string | null;
  enabled: boolean;
  riskLevel: "low" | "medium" | "high";
  riskNotes: SkillRiskNote[];
  version: string;
  formatOk: boolean;
  missing: boolean;
  nameConflict: boolean;
  updatedAt: string;
}

export interface SkillDetail extends SkillSummary {
  content: string;
  files: { path: string; isDir: boolean; sizeBytes: number }[];
}

export interface SkillScanReport {
  discovered: number;
  updated: number;
  missing: number;
  roots: string[];
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: unknown;
  highRisk: boolean;
  riskLevel: "low" | "medium" | "high" | "unknown";
  riskReasons: string[];
  /** Server 的 ToolAnnotations；不可信提示，不是安全边界。 */
  annotations: unknown;
  trusted: boolean;
}

export interface McpResourceInfo {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptInfo {
  name: string;
  description: string;
  arguments: unknown;
}

export interface ExternalMcpServer {
  id: string;
  name: string;
  transport: "stdio";
  command: string;
  args: string[];
  env: { key: string; hasValue: boolean }[];
  enabled: boolean;
  allowHighRisk: boolean;
  status: "unknown" | "ok" | "failed" | "disabled";
  lastError: string;
  serverInfo: unknown;
  tools: McpToolInfo[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
  lastConnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface McpConnectionReport {
  ok: boolean;
  durationMs: number;
  protocolVersion: string;
  serverInfo: unknown;
  tools: McpToolInfo[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
  error: string | null;
}

export interface McpCallReport {
  requestSent: boolean;
  ok: boolean;
  durationMs: number;
  isError: boolean;
  content: unknown;
  error: string | null;
}

export interface McpCallRecord {
  id: string;
  serverId: string;
  toolName: string;
  success: boolean;
  durationMs: number;
  error: string;
  createdAt: string;
}

export interface McpCallPage {
  items: McpCallRecord[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface CapabilityMcpToolRef {
  serverId: string;
  toolName: string;
}

export interface CapabilityContextConfig {
  kbIds: string[];
  skillIds: string[];
  mcpTools: CapabilityMcpToolRef[];
  taskIds: string[];
  rules: string;
}

export interface CapabilityContextProfile {
  id: string;
  name: string;
  description: string;
  projectId: string | null;
  /** 归属：project（绑定项目）/ orphaned（原项目已删除）/ global（全局上下文）。 */
  scopeKind?: "global" | "project" | "orphaned";
  /** 原项目 id（仅孤儿配置有值），用于提示重新绑定。 */
  orphanProjectId?: string | null;
  /** 显式默认 Profile：每项目最多一个，全局作用域单独约束（v118 起不再按更新时间推断）。 */
  isDefault?: boolean;
  config: CapabilityContextConfig;
  createdAt: string;
  updatedAt: string;
}

export interface CapabilityBundleItem {
  id: string;
  title: string;
  source: string;
  excerpt: string;
  chars: number;
}

export interface CapabilityBundleSection {
  kind: string;
  title: string;
  items: CapabilityBundleItem[];
  chars: number;
}

export interface CapabilityBundleSource {
  kind: string;
  id: string;
  label: string;
  path: string | null;
}

export interface CapabilityContextBundle {
  sections: CapabilityBundleSection[];
  totalChars: number;
  truncated: boolean;
  sources: CapabilityBundleSource[];
}

export type CapabilityRecipeStep =
  | { type: "knowledge_search"; kbIds: string[]; query: string; limit: number }
  | {
      type: "mcp_tool";
      serverId: string;
      toolName: string;
      args: Record<string, unknown>;
      highRisk: boolean;
    }
  | { type: "save_note"; title: string };

export interface CapabilityRecipe {
  recipeRevision: string;
  id: string;
  name: string;
  description: string;
  projectId: string | null;
  enabled: boolean;
  steps: CapabilityRecipeStep[];
  createdAt: string;
  updatedAt: string;
}

export interface CapabilityRecipeSummary {
  id: string;
  name: string;
  description: string;
  projectId: string | null;
  enabled: boolean;
  stepCount: number;
  lastRunStatus: string | null;
  lastRunAt: string | null;
  updatedAt: string;
}

export interface CapabilityRecipeRunStep {
  index: number;
  stepType: string;
  status: string;
  detail: string;
  output: unknown;
  durationMs: number;
}

export interface CapabilityRecipeRun {
  id: string;
  recipeId: string;
  recipeName: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  steps: CapabilityRecipeRunStep[];
  error: string;
}

export interface CapabilityRecipeRunSummary {
  id: string;
  recipeId: string;
  recipeName: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  error: string;
}

export interface CapabilityRecipeRunPage {
  items: CapabilityRecipeRunSummary[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}
