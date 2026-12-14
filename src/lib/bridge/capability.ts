//! capability 域的 IPC 封装：能力中心（技能 / 知识 / MCP）。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import type { KnowledgeBaseKind, KnowledgeSourceKind, KnowledgeSourceMode, KnowledgeDocStatus, KnowledgeBase, KnowledgeListScope, KnowledgeDocument, KnowledgeSourceCheck, KnowledgeLink, KnowledgeDocumentDetail, KnowledgeBaseDetail, KnowledgeStats, KnowledgeDocumentPage, KnowledgeImportReport, KnowledgeSearchPage, KnowledgeDocumentChunkPage, KnowledgeWikiPage, KnowledgeWikiPageInput, KnowledgeWikiPagePatch, KnowledgeWikiPageList, KnowledgeWikiPageDeleteResult, KnowledgeWikiPageScope, SkillSummary, SkillDetail, SkillAdapterInfo, SkillScanRequest, SkillScanReportV2, SkillScanRunRecord, SkillCustomRoot, SkillFileQuery, SkillFilePage, SkillFileContent, SkillDocument, McpCallOutcome, CapabilityContextProfile, CapabilityContextTaskBinding, CapabilityAssemblyPreview, CapabilityPickerOptions, CapabilityRecipeApproval, CapabilityRecipeRunPlan, ExternalMcpServer, McpConnectionReport, McpCallPage, CapabilityContextConfig, CapabilityContextBundle, CapabilityRecipeStep, CapabilityRecipe, CapabilityRecipeSummary, CapabilityRecipeRun, CapabilityRecipeRunPage } from "../contracts/models";
export const capabilityKnowledgeStats = () =>
  invoke<KnowledgeStats>("capability_knowledge_stats", {});

export const capabilityKbList = (
  query?: string,
  kind?: string,
  scope?: KnowledgeListScope,
  projectId?: string,
) => invoke<KnowledgeBase[]>("capability_kb_list", { query, kind, scope, projectId });

export const capabilityKbGet = (id: string, projectId?: string) =>
  invoke<KnowledgeBaseDetail>("capability_kb_get", { id, projectId });

export const capabilityWikiPageCreate = (input: KnowledgeWikiPageInput, scope: KnowledgeWikiPageScope) =>
  invoke<KnowledgeWikiPage>("capability_wiki_page_create", { ...scope, input });

export const capabilityWikiPageGet = (pageId: string, scope: KnowledgeWikiPageScope) =>
  invoke<KnowledgeWikiPage>("capability_wiki_page_get", { ...scope, pageId });

export const capabilityWikiPageList = (
  kbId: string,
  scope: KnowledgeWikiPageScope,
  page: { offset?: number; limit?: number } = {},
) => invoke<KnowledgeWikiPageList>("capability_wiki_page_list", { ...scope, kbId, offset: page.offset, limit: page.limit });

export const capabilityWikiPageUpdate = (
  pageId: string,
  input: KnowledgeWikiPagePatch,
  scope: KnowledgeWikiPageScope,
) => invoke<KnowledgeWikiPage>("capability_wiki_page_update", { ...scope, pageId, input });

export const capabilityWikiPageDelete = (pageId: string, expectedRevision: number, scope: KnowledgeWikiPageScope) =>
  invoke<KnowledgeWikiPageDeleteResult>("capability_wiki_page_delete", { ...scope, pageId, expectedRevision });

export const capabilityKbCreate = (input: {
  name: string;
  description?: string;
  kind?: KnowledgeBaseKind;
  projectId?: string | null;
  workspaceId?: string | null;
}) => invoke<KnowledgeBase>("capability_kb_create", { input });

export const capabilityKbUpdate = (
  id: string,
  input: {
    name: string;
    description?: string;
    kind?: KnowledgeBaseKind;
    projectId?: string | null;
    workspaceId?: string | null;
  },
) => invoke<KnowledgeBase>("capability_kb_update", { id, input });

export const capabilityKbDelete = (id: string) =>
  invoke<{ deletedDocs: number; deletedCopies: number }>("capability_kb_delete", { id });

export const capabilityKbSetFavorite = (id: string, favorite: boolean) =>
  invoke<KnowledgeBase>("capability_kb_set_favorite", { id, favorite });

export const capabilityDocumentList = (
  kbId: string,
  opts: {
    query?: string;
    status?: KnowledgeDocStatus;
    sourceKind?: KnowledgeSourceKind;
    offset?: number;
    limit?: number;
    /** 项目视图作用域：全局库只返回明确关联到该项目的文档。 */
    projectId?: string;
  } = {},
) => invoke<KnowledgeDocumentPage>("capability_document_list", { kbId, ...opts });

export const capabilityDocumentGet = (id: string, projectId?: string) =>
  invoke<KnowledgeDocumentDetail>("capability_document_get", { id, projectId });

export const capabilityDocumentImportFile = (
  kbId: string,
  path: string,
  mode: KnowledgeSourceMode,
  title?: string,
) => invoke<KnowledgeImportReport>("capability_document_import_file", { kbId, path, mode, title });

export const capabilityDocumentImportFolder = (
  kbId: string,
  path: string,
  mode: KnowledgeSourceMode,
) => invoke<KnowledgeImportReport>("capability_document_import_folder", { kbId, path, mode });

export const capabilityDocumentImportNote = (kbId: string, noteId: string) =>
  invoke<KnowledgeImportReport>("capability_document_import_note", { kbId, noteId });

export const capabilityDocumentImportCapture = (kbId: string, captureId: string) =>
  invoke<KnowledgeImportReport>("capability_document_import_capture", { kbId, captureId });

export const capabilityDocumentCreateText = (kbId: string, title: string, content: string) =>
  invoke<KnowledgeImportReport>("capability_document_create_text", { kbId, title, content });

export const capabilityDocumentReindex = (id: string) =>
  invoke<KnowledgeDocument>("capability_document_reindex", { id });

/** 只读检查当前来源，不修改知识快照或索引。 */
export const capabilityDocumentCheckSource = (docId: string, projectId?: string) =>
  invoke<KnowledgeSourceCheck>("capability_document_check_source", { docId, projectId });

/** 用户确认后更新；后端重新读取来源并校验确认时的两个版本。 */
export const capabilityDocumentUpdateFromSource = (
  docId: string,
  expectedSourceHash: string,
  expectedIndexedHash: string,
  projectId?: string,
) => invoke<KnowledgeDocument>("capability_document_update_from_source", {
  docId, expectedSourceHash, expectedIndexedHash, projectId,
});

export const capabilityKbRebuild = (kbId: string) =>
  invoke<{ indexed: number; failed: number; skipped: number }>("capability_kb_rebuild", { kbId });

export const capabilityDocumentDelete = (id: string) =>
  invoke<{ deletedCopy: boolean }>("capability_document_delete", { id });

export const capabilityKnowledgeSearch = (
  query: string,
  opts: {
    kbIds?: string[];
    scope?: KnowledgeListScope;
    sourceKind?: KnowledgeSourceKind;
    projectId?: string;
    limit?: number;
    offset?: number;
  } = {},
) => invoke<KnowledgeSearchPage>("capability_knowledge_search", { query, ...opts });

/** 只读分块诊断：offset/limit 由后端 clamp，projectId 非空时执行项目可见性校验。 */
export const capabilityDocumentChunks = (
  docId: string,
  projectId?: string,
  offset = 0,
  limit = 50,
) =>
  invoke<KnowledgeDocumentChunkPage>("capability_document_chunks", {
    docId,
    projectId,
    offset,
    limit,
  });

export const capabilityKnowledgeLinkAdd = (
  docId: string,
  targetKind: KnowledgeLink["targetKind"],
  targetId: string,
  label = "",
  projectId?: string,
) =>
  invoke<KnowledgeLink[]>("capability_knowledge_link_add", {
    docId,
    targetKind,
    targetId,
    label,
    projectId,
  });

export const capabilityKnowledgeLinkRemove = (
  docId: string,
  linkId: string,
  projectId?: string,
) =>
  invoke<KnowledgeLink[]>("capability_knowledge_link_remove", { docId, linkId, projectId });

/** 项目视图必须传 projectId：只返回该项目可见的关联，不暴露其他项目的关联元数据。 */
export const capabilityKnowledgeLinks = (docId: string, projectId?: string) =>
  invoke<KnowledgeLink[]>("capability_knowledge_links", { docId, projectId });

/** 扫描入口（v118）：只传筛选条件，路径一律由后端 Adapter 解析。 */
export const capabilitySkillScan = (request: SkillScanRequest) =>
  invoke<SkillScanReportV2>("capability_skill_scan", { request });

export const capabilitySkillList = (opts: {
  query?: string;
  scope?: string;
  risk?: string;
  projectId?: string;
} = {}) => invoke<SkillSummary[]>("capability_skill_list", opts);

export const capabilitySkillGet = (id: string) =>
  invoke<SkillDetail>("capability_skill_get", { id });

export const capabilitySkillSetEnabled = (id: string, enabled: boolean) =>
  invoke<SkillSummary>("capability_skill_set_enabled", { id, enabled });

export const capabilitySkillSetScope = (
  id: string,
  scope: SkillSummary["scope"],
  projectId?: string | null,
  workspaceId?: string | null,
  agentId?: string | null,
) =>
  invoke<SkillSummary>("capability_skill_set_scope", {
    id,
    scope,
    projectId,
    workspaceId,
    agentId,
  });

export const capabilitySkillImport = (
  sourcePath: string,
  scope?: SkillSummary["scope"],
  projectId?: string | null,
  workspaceId?: string | null,
  agentId?: string | null,
) =>
  invoke<SkillDetail>("capability_skill_import", {
    sourcePath,
    scope,
    projectId,
    workspaceId,
    agentId,
  });

export const capabilitySkillSaveContent = (id: string, content: string) =>
  invoke<SkillSummary>("capability_skill_save_content", { id, content });

export const capabilitySkillDelete = (id: string) =>
  invoke<boolean>("capability_skill_delete", { id });

export const capabilityMcpServersList = () =>
  invoke<ExternalMcpServer[]>("capability_mcp_servers_list", {});

export const capabilityMcpServerSave = (input: {
  id?: string;
  name: string;
  command: string;
  args: string[];
  env: { key: string; value: string }[];
}) => invoke<ExternalMcpServer>("capability_mcp_server_save", { input });

export const capabilityMcpServerDelete = (id: string) =>
  invoke<boolean>("capability_mcp_server_delete", { id });

export const capabilityMcpServerSetEnabled = (id: string, enabled: boolean) =>
  invoke<ExternalMcpServer>("capability_mcp_server_set_enabled", { id, enabled });

export const capabilityMcpServerSetAllowHighRisk = (id: string, allow: boolean) =>
  invoke<ExternalMcpServer>("capability_mcp_server_set_allow_high_risk", { id, allow });

export const capabilityMcpServerTest = (id: string) =>
  invoke<McpConnectionReport>("capability_mcp_server_test", { id });

/**
 * 外部 MCP 工具调用（v118 统一授权）：
 * 不带 `authorizationId` 时后端返回 `confirmation_required`；High 风险每次都要新令牌。
 * 前端布尔值、工具描述与 Recipe 的 `confirmed` 都不能作为授权依据。
 */
export const capabilityMcpServerCall = (
  id: string,
  toolName: string,
  argsJson: string,
  authorizationId?: string | null,
) =>
  invoke<McpCallOutcome>("capability_mcp_server_call", {
    id,
    toolName,
    argsJson,
    authorizationId: authorizationId ?? null,
  });

export const capabilityMcpCalls = (serverId?: string, offset = 0, limit = 50) =>
  invoke<McpCallPage>("capability_mcp_calls", { serverId, offset, limit });

export const capabilityContextList = (projectId?: string) =>
  invoke<CapabilityContextProfile[]>("capability_context_list", { projectId });

export const capabilityContextGet = (id: string) =>
  invoke<CapabilityContextProfile>("capability_context_get", { id });

export const capabilityContextSave = (input: {
  id?: string;
  name: string;
  description?: string;
  projectId?: string | null;
  config: CapabilityContextConfig;
}) => invoke<CapabilityContextProfile>("capability_context_save", { input });

export const capabilityContextDelete = (id: string) =>
  invoke<boolean>("capability_context_delete", { id });

/** 仅用于原项目已删除的孤儿 Profile；后端会按全局作用域重新校验资源归属。 */
export const capabilityContextOrphanToGlobal = (id: string) =>
  invoke<CapabilityContextProfile>("capability_context_orphan_to_global", { id });

export const capabilityContextDuplicate = (id: string) =>
  invoke<CapabilityContextProfile>("capability_context_duplicate", { id });

export const capabilityContextAssemble = (opts: {
  id?: string;
  config?: CapabilityContextConfig;
  /** 未保存 / 新建上下文也必须显式传递项目身份，后端按此重新校验资源归属。 */
  projectId?: string | null;
  query?: string;
  maxChars?: number;
}) => invoke<CapabilityContextBundle>("capability_context_assemble", opts);

export const capabilityRecipeList = () =>
  invoke<CapabilityRecipeSummary[]>("capability_recipe_list", {});

export const capabilityRecipeGet = (id: string) =>
  invoke<CapabilityRecipe>("capability_recipe_get", { id });

export const capabilityRecipeSave = (input: {
  id?: string;
  name: string;
  description?: string;
  projectId?: string | null;
  enabled?: boolean;
  steps: CapabilityRecipeStep[];
}) => invoke<CapabilityRecipe>("capability_recipe_save", { input });

export const capabilityRecipeDelete = (id: string) =>
  invoke<boolean>("capability_recipe_delete", { id });

export const capabilityRecipeDuplicate = (id: string) =>
  invoke<CapabilityRecipe>("capability_recipe_duplicate", { id });

export const capabilityRecipeExport = (id: string, includeSecretArgs = false) =>
  invoke<string>("capability_recipe_export", { id, includeSecretArgs });

export const capabilityRecipeImport = (json: string) =>
  invoke<CapabilityRecipe>("capability_recipe_import", { json });

/**
 * 能力配方准备运行（v118）：返回需要确认的步骤与阻断原因；不产生外部副作用。
 * 全局模板必须显式传 projectId 才能读取项目私有资源。
 */
export const capabilityRecipePrepareRun = (id: string, projectId?: string | null) =>
  invoke<CapabilityRecipeRunPlan>("capability_recipe_prepare_run", {
    id,
    projectId: projectId ?? null,
  });

/**
 * 执行配方：只接受准备阶段下发的一次性令牌，不接受布尔确认。
 * 已产生或可能产生外部副作用的失败步骤不自动重试。
 */
export const capabilityRecipeRun = (
  id: string,
  projectId: string | null,
  approvals: CapabilityRecipeApproval[],
  recipeRevision: string,
) => invoke<CapabilityRecipeRun>("capability_recipe_run", { id, projectId, approvals, recipeRevision });

export const capabilityRecipeCancel = (runId: string) =>
  invoke<CapabilityRecipeRun>("capability_recipe_cancel", { runId });

export const capabilityRecipeRuns = (recipeId?: string, offset = 0, limit = 50) =>
  invoke<CapabilityRecipeRunPage>("capability_recipe_runs", { recipeId, offset, limit });

export const capabilityRecipeRunGet = (id: string) =>
  invoke<CapabilityRecipeRun>("capability_recipe_run_get", { id });

/** 版本化 Agent Skill Adapter 注册表；安装检测与 Task Dock 授权分离。 */
export const capabilitySkillAdapters = () =>
  invoke<SkillAdapterInfo[]>("capability_skill_adapters", {});

export const capabilitySkillScanRuns = (limit = 20) =>
  invoke<SkillScanRunRecord[]>("capability_skill_scan_runs", { limit });

/** 完整目录索引分页：不再截断前 60 个文件。 */
export const capabilitySkillFiles = (query: SkillFileQuery) =>
  invoke<SkillFilePage>("capability_skill_files", { query });

/** 子文件读取：只接受 installationId + 授权范围内相对路径，拒绝绝对路径。 */
export const capabilitySkillFileContent = (installationId: string, relativePath: string) =>
  invoke<SkillFileContent>("capability_skill_file_content", { installationId, relativePath });

/** SKILL.md 文档形态（正文 / Frontmatter 分离）。 */
export const capabilitySkillDocument = (installationId: string) =>
  invoke<SkillDocument>("capability_skill_document", { installationId });

/** 保存必须传完整 raw 文本，后端保留原 Frontmatter，不许正文覆盖整文件。 */
export const capabilitySkillSaveDocument = (installationId: string, rawContent: string) =>
  invoke<SkillSummary>("capability_skill_save_document", { installationId, rawContent });

export const capabilitySkillCustomRoots = () =>
  invoke<SkillCustomRoot[]>("capability_skill_custom_roots", {});

export const capabilitySkillCustomRootAdd = (path: string) =>
  invoke<SkillCustomRoot>("capability_skill_custom_root_add", { path });

export const capabilitySkillCustomRootRemove = (id: string) =>
  invoke<boolean>("capability_skill_custom_root_remove", { id });

export const capabilitySkillCustomRootSetEnabled = (id: string, enabled: boolean) =>
  invoke<SkillCustomRoot>("capability_skill_custom_root_set_enabled", { id, enabled });

/** 显式默认 Profile（每项目最多一个）。 */
export const capabilityContextSetDefault = (id: string) =>
  invoke<CapabilityContextProfile>("capability_context_set_default", { id });

export const capabilityContextTaskBindingGet = (taskId: string) =>
  invoke<CapabilityContextTaskBinding | null>("capability_context_task_binding_get", { taskId });

export const capabilityContextTaskBindingSet = (
  taskId: string,
  profileId: string,
  projectId?: string | null,
) =>
  invoke<CapabilityContextTaskBinding>("capability_context_task_binding_set", {
    taskId,
    profileId,
    projectId: projectId ?? null,
  });

/** 选择器数据源：知识 / Skill / MCP 工具 / 任务，禁止手输数据库 ID。 */
export const capabilityPickerOptions = (projectId?: string | null) =>
  invoke<CapabilityPickerOptions>("capability_picker_options", { projectId: projectId ?? null });

/** 真实后端装配预览：来源、预算、截断与排除原因。 */
export const capabilityContextPreview = (opts: {
  id?: string;
  taskId?: string;
  projectId?: string | null;
  query?: string;
  maxChars?: number;
}) => invoke<CapabilityAssemblyPreview>("capability_context_preview", opts);
