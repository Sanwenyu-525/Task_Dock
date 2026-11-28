//! 游戏线 IPC 唯一包装层（G1，2026-11-16）。
//!
//! 所有命令经 `creativeInvoke` 出口；禁止在组件里直接 `import { invoke }`。
//! 制作事项复用既有 `workspace_item_*` 命令，不另建事项表。

import { creativeInvoke } from "../ipc";
import type { WorkspaceItem, WorkspaceItemStatus } from "../../../lib/bridge";
import type {
  GameAsset,
  GameBuild,
  GameContentDetail,
  GameContentDesignCompare,
  GameContentDesignRestoreResult,
  GameContentDesignVersion,
  GameContentDesignVersionInput,
  GameContentDesignVersionList,
  GameContentEdge,
  GameContentFields,
  GameContentDesignStatus,
  GameContentImpact,
  GameContentImplementationKind,
  GameContentImplementationList,
  GameContentImplementationOpenResult,
  GameContentImplementationRef,
  GameContentImplementationStatus,
  GameContentLifecycle,
  GameContentLink,
  GameContentLinkList,
  GameContentLinkTargetKind,
  GameContentList,
  GameContentObject,
  GameContentObjectType,
  GameContentParameterDraft,
  GameContentRelationType,
  GameContentTestCase,
  GameContentTestCaseInput,
  GameContentTestCaseList,
  GameContentTestRun,
  GameContentTestRunInput,
  GameContentTestRunList,
  GameAcceptanceOverview,
  GameAcceptanceDecision,
  GameAcceptanceDecisionInput,
  GameAcceptanceBlocker,
  GameAcceptanceBlockerInput,
  GameAcceptanceWaiverRecord,
  GameAcceptanceWaiverInput,
  GameReleaseRef,
  GameReleaseRefInput,
  GameHandoffOverview,
  GameHandoff,
  GameHandoffCreateInput,
  GameHandoffCancelInput,
  GameDeliveryReport,
  GameDeliveryCreateInput,
  GameDeliveryVerification,
  GameDeliveryVerifyInput,
  GameContentVerificationStatus,
  GameDetectionReport,
  GameOverviewStats,
  GamePlaytestObservation,
  GamePlaytestObservationCreateInput,
  GamePlaytestObservationStatusInput,
  GamePlaytestSession,
  GamePlaytestSessionCreateInput,
  GamePlaytestSessionList,
  GameProjectFact,
  GameTestRecord,
} from "./types";

// ── 引擎识别事实 ────────────────────────────────────────────────────────

export function gameProjectDetect(projectId: string) {
  return creativeInvoke<{
    detection: GameDetectionReport;
    facts: GameProjectFact | null;
  }>("game_project_detect", { projectId });
}

export function gameProjectFactsGet(projectId: string) {
  return creativeInvoke<{ facts: GameProjectFact | null }>("game_project_facts_get", {
    projectId,
  });
}

export function gameProjectFactsSave(input: {
  projectId: string;
  engine: string;
  detectionMethod: string;
  evidence?: string | null;
  engineVersion?: string | null;
}) {
  return creativeInvoke<{ facts: GameProjectFact }>("game_project_facts_save", {
    projectId: input.projectId,
    engine: input.engine,
    detectionMethod: input.detectionMethod,
    evidence: input.evidence ?? null,
    engineVersion: input.engineVersion ?? null,
  });
}

// ── 游戏资源 ───────────────────────────────────────────────────────────

export function gameAssetList(projectId: string) {
  return creativeInvoke<{ assets: GameAsset[] }>("game_asset_list", { projectId });
}

export function gameAssetSave(input: {
  id?: string | null;
  projectId: string;
  kind: string;
  name: string;
  path: string;
  itemId?: string | null;
  note?: string | null;
}) {
  return creativeInvoke<{ asset: GameAsset }>("game_asset_save", {
    id: input.id ?? null,
    projectId: input.projectId,
    kind: input.kind,
    name: input.name,
    path: input.path,
    itemId: input.itemId ?? null,
    note: input.note ?? null,
  });
}

export function gameAssetDelete(id: string) {
  return creativeInvoke<{ ok: boolean }>("game_asset_delete", { id });
}

// ── 构建记录 ────────────────────────────────────────────────────────────

export function gameBuildList(projectId: string) {
  return creativeInvoke<{ builds: GameBuild[] }>("game_build_list", { projectId });
}

export function gameBuildSave(input: {
  id?: string | null;
  projectId: string;
  target: string;
  engine?: string | null;
  config?: string | null;
  status: string;
  builtAt?: string | null;
  logPath?: string | null;
  logSummary?: string | null;
  artifactPath?: string | null;
  itemId?: string | null;
  note?: string | null;
}) {
  return creativeInvoke<{ build: GameBuild }>("game_build_save", {
    id: input.id ?? null,
    projectId: input.projectId,
    target: input.target,
    engine: input.engine ?? null,
    config: input.config ?? null,
    status: input.status,
    builtAt: input.builtAt ?? null,
    logPath: input.logPath ?? null,
    logSummary: input.logSummary ?? null,
    artifactPath: input.artifactPath ?? null,
    itemId: input.itemId ?? null,
    note: input.note ?? null,
  });
}

export function gameBuildDelete(id: string) {
  return creativeInvoke<{ ok: boolean }>("game_build_delete", { id });
}

// ── 测试记录 ───────────────────────────────────────────────────────────

export function gameTestList(projectId: string) {
  return creativeInvoke<{ tests: GameTestRecord[] }>("game_test_list", { projectId });
}

export function gameTestSave(input: {
  id?: string | null;
  projectId: string;
  buildId?: string | null;
  title: string;
  scope?: string | null;
  result: string;
  testedAt?: string | null;
  summary?: string | null;
  defectCount?: number | null;
  itemId?: string | null;
  note?: string | null;
}) {
  return creativeInvoke<{ test: GameTestRecord }>("game_test_save", {
    id: input.id ?? null,
    projectId: input.projectId,
    buildId: input.buildId ?? null,
    title: input.title,
    scope: input.scope ?? null,
    result: input.result,
    testedAt: input.testedAt ?? null,
    summary: input.summary ?? null,
    defectCount: input.defectCount ?? null,
    itemId: input.itemId ?? null,
    note: input.note ?? null,
  });
}

export function gameTestDelete(id: string) {
  return creativeInvoke<{ ok: boolean }>("game_test_delete", { id });
}

// ── 项目概览统计（项目中枢专业摘要）────────────────────────────────────

/**
 * 游戏项目概览统计：后端一次只读聚合，只按 `projectId` 作用域统计，
 * 不加载资源/构建/测试行，不扫描产物与日志，也不触发任何构建或探测。
 */
export function gameOverviewStats(projectId: string) {
  return creativeInvoke<GameOverviewStats>("game_overview_stats", { projectId });
}

// ── 游戏内容对象（M0，v101）──────────────────────────────────────────

/** 内容对象目录：按项目作用域查询；`objectType` / `keyword` 为空时不过滤。 */
export function gameContentList(input: {
  projectId: string;
  objectType?: GameContentObjectType | null;
  keyword?: string | null;
  limit?: number | null;
  offset?: number | null;
}) {
  return creativeInvoke<GameContentList>("game_content_list", {
    projectId: input.projectId,
    objectType: input.objectType ?? null,
    keyword: input.keyword ?? null,
    limit: input.limit ?? null,
    offset: input.offset ?? null,
  });
}

export function gameContentGet(id: string) {
  return creativeInvoke<GameContentDetail>("game_content_get", { id });
}

export function gameContentSave(input: {
  projectId: string;
  id?: string | null;
  objectType: GameContentObjectType;
  name: string;
  slug?: string | null;
  summary?: string | null;
  parentObjectId?: string | null;
  lifecycleStatus?: GameContentLifecycle | null;
  designStatus?: GameContentDesignStatus | null;
  implementationStatus?: GameContentImplementationStatus | null;
  verificationStatus?: GameContentVerificationStatus | null;
  sortOrder?: number | null;
  expectedRevision?: number | null;
  fields?: Partial<GameContentFields>;
  /** W2：仅 mechanic 提交；省略表示不改，空数组表示清空。 */
  parameterRows?: GameContentParameterDraft[] | null;
}) {
  return creativeInvoke<GameContentObject>("game_content_save", {
    input: {
      projectId: input.projectId,
      id: input.id ?? null,
      objectType: input.objectType,
      name: input.name,
      slug: input.slug ?? null,
      summary: input.summary ?? null,
      parentObjectId: input.parentObjectId ?? null,
      lifecycleStatus: input.lifecycleStatus ?? null,
      designStatus: input.designStatus ?? null,
      implementationStatus: input.implementationStatus ?? null,
      verificationStatus: input.verificationStatus ?? null,
      sortOrder: input.sortOrder ?? null,
      expectedRevision: input.expectedRevision ?? null,
      fields: input.fields ?? {},
      parameterRows: input.parameterRows ?? null,
    },
  });
}

export function gameContentSetLifecycle(input: {
  id: string;
  archived: boolean;
  expectedRevision: number;
}) {
  return creativeInvoke<GameContentObject>("game_content_set_lifecycle", {
    id: input.id,
    archived: input.archived,
    expectedRevision: input.expectedRevision,
  });
}

export function gameContentRelationList(input: {
  projectId: string;
  objectId?: string | null;
}) {
  return creativeInvoke<GameContentEdge[]>("game_content_relation_list", {
    projectId: input.projectId,
    objectId: input.objectId ?? null,
  });
}

export function gameContentRelationCreate(input: {
  projectId: string;
  sourceObjectId: string;
  targetObjectId: string;
  relationType: GameContentRelationType;
  note?: string | null;
}) {
  return creativeInvoke<GameContentEdge>("game_content_relation_create", {
    input: {
      projectId: input.projectId,
      sourceObjectId: input.sourceObjectId,
      targetObjectId: input.targetObjectId,
      relationType: input.relationType,
      note: input.note ?? null,
    },
  });
}

export function gameContentRelationDelete(id: string) {
  return creativeInvoke<null>("game_content_relation_delete", { id });
}

/** 对象详情关联列表：只返回该对象在当前项目内的关联，分页上限由后端约束。 */
export function gameContentLinkList(input: {
  projectId: string;
  objectId: string;
  limit?: number | null;
  offset?: number | null;
}) {
  return creativeInvoke<GameContentLinkList>("game_content_link_list", {
    projectId: input.projectId,
    objectId: input.objectId,
    limit: input.limit ?? null,
    offset: input.offset ?? null,
  });
}

export function gameContentLinkCreate(input: {
  projectId: string;
  objectId: string;
  targetKind: GameContentLinkTargetKind;
  targetId: string;
  role?: string | null;
  note?: string | null;
}) {
  return creativeInvoke<GameContentLink>("game_content_link_create", {
    input: {
      projectId: input.projectId,
      objectId: input.objectId,
      targetKind: input.targetKind,
      targetId: input.targetId,
      role: input.role ?? null,
      note: input.note ?? null,
    },
  });
}

export function gameContentLinkDelete(id: string) {
  return creativeInvoke<null>("game_content_link_delete", { id });
}

/** W3：工程实现引用列表；只返回 impl: 保留角色对应的已登记资源。 */
export function gameContentImplementationList(input: {
  projectId: string;
  objectId: string;
  limit?: number | null;
  offset?: number | null;
}) {
  return creativeInvoke<GameContentImplementationList>(
    "game_content_implementation_list",
    {
      projectId: input.projectId,
      objectId: input.objectId,
      limit: input.limit ?? null,
      offset: input.offset ?? null,
    },
  );
}

export function gameContentImplementationCreate(input: {
  projectId: string;
  objectId: string;
  kind: GameContentImplementationKind;
  assetId: string;
  role?: string | null;
}) {
  return creativeInvoke<GameContentImplementationRef>(
    "game_content_implementation_create",
    {
      input: {
        projectId: input.projectId,
        objectId: input.objectId,
        kind: input.kind,
        assetId: input.assetId,
        role: input.role ?? null,
      },
    },
  );
}

export function gameContentImplementationDelete(id: string) {
  return creativeInvoke<null>("game_content_implementation_delete", { id });
}

export function gameContentImplementationResolve(id: string) {
  return creativeInvoke<GameContentImplementationRef>(
    "game_content_implementation_resolve",
    { id },
  );
}

/** 只重新 stat 文件并返回观察事实，不修改引用或资源登记。 */
export function gameContentImplementationRefresh(id: string) {
  return creativeInvoke<GameContentImplementationRef>(
    "game_content_implementation_refresh",
    { id },
  );
}

export function gameContentImplementationOpen(id: string) {
  return creativeInvoke<GameContentImplementationOpenResult>(
    "game_content_implementation_open",
    { id },
  );
}

/** W4a：设计版本列表；只读快照，不随对象保存原地改写。 */
export function gameContentDesignVersionList(input: {
  projectId: string;
  objectId: string;
  limit?: number | null;
  offset?: number | null;
}) {
  return creativeInvoke<GameContentDesignVersionList>(
    "game_content_design_version_list",
    {
      projectId: input.projectId,
      objectId: input.objectId,
      limit: input.limit ?? null,
      offset: input.offset ?? null,
    },
  );
}

export function gameContentDesignVersionCreate(input: GameContentDesignVersionInput) {
  return creativeInvoke<GameContentDesignVersion>(
    "game_content_design_version_create",
    { input },
  );
}

export function gameContentDesignVersionApprove(id: string) {
  return creativeInvoke<GameContentDesignVersion>(
    "game_content_design_version_approve",
    { id },
  );
}

export function gameContentDesignVersionRestore(input: {
  id: string;
  expectedRevision: number;
}) {
  return creativeInvoke<GameContentDesignRestoreResult>(
    "game_content_design_version_restore",
    { input },
  );
}

export function gameContentDesignVersionCompare(leftId: string, rightId: string) {
  return creativeInvoke<GameContentDesignCompare>(
    "game_content_design_version_compare",
    { leftId, rightId },
  );
}

export function gameContentImpactAnalysis(input: {
  projectId: string;
  objectId: string;
  designVersionId?: string | null;
}) {
  return creativeInvoke<GameContentImpact>("game_content_impact_analysis", {
    projectId: input.projectId,
    objectId: input.objectId,
    designVersionId: input.designVersionId ?? null,
  });
}

// ── W4b：试玩会话与观察 ─────────────────────────────────────────────────

export function gameContentPlaytestSessionList(input: {
  projectId: string;
  objectId: string;
  limit?: number;
  offset?: number;
}) {
  return creativeInvoke<GamePlaytestSessionList>(
    "game_content_playtest_session_list",
    {
      projectId: input.projectId,
      objectId: input.objectId,
      limit: input.limit ?? 20,
      offset: input.offset ?? 0,
    },
  );
}

export function gameContentPlaytestSessionCreate(
  input: GamePlaytestSessionCreateInput,
) {
  return creativeInvoke<GamePlaytestSession>(
    "game_content_playtest_session_create",
    { input },
  );
}

export function gameContentPlaytestObservationCreate(
  input: GamePlaytestObservationCreateInput,
) {
  return creativeInvoke<GamePlaytestObservation>(
    "game_content_playtest_observation_create",
    { input },
  );
}

export function gameContentPlaytestObservationStatus(
  input: GamePlaytestObservationStatusInput,
) {
  return creativeInvoke<GamePlaytestObservation>(
    "game_content_playtest_observation_status",
    { input },
  );
}

// ── W5a：对象测试用例与只追加运行 ───────────────────────────────────────

export function gameContentTestCaseList(input: {
  projectId: string;
  objectId: string;
  limit?: number;
  offset?: number;
}) {
  return creativeInvoke<GameContentTestCaseList>("game_content_test_case_list", {
    projectId: input.projectId,
    objectId: input.objectId,
    limit: input.limit ?? 50,
    offset: input.offset ?? 0,
  });
}

export function gameContentTestCaseSave(input: GameContentTestCaseInput) {
  return creativeInvoke<GameContentTestCase>("game_content_test_case_save", {
    input,
  });
}

export function gameContentTestRunList(input: {
  projectId: string;
  objectId: string;
  limit?: number;
  offset?: number;
}) {
  return creativeInvoke<GameContentTestRunList>("game_content_test_run_list", {
    projectId: input.projectId,
    objectId: input.objectId,
    limit: input.limit ?? 100,
    offset: input.offset ?? 0,
  });
}

export function gameContentTestRunCreate(input: GameContentTestRunInput) {
  return creativeInvoke<GameContentTestRun>("game_content_test_run_create", {
    input,
  });
}

// ── W5b：对象级验收决定 / 阻断 / 豁免 / 发布引用 ─────────────────────

export function gameContentAcceptanceOverview(input: {
  projectId: string;
  objectId: string;
  designVersionId?: string | null;
  buildId?: string | null;
}) {
  return creativeInvoke<GameAcceptanceOverview>("game_content_acceptance_overview", {
    projectId: input.projectId,
    objectId: input.objectId,
    designVersionId: input.designVersionId ?? null,
    buildId: input.buildId ?? null,
  });
}

export function gameContentAcceptanceDecisionCreate(input: GameAcceptanceDecisionInput) {
  return creativeInvoke<GameAcceptanceDecision>(
    "game_content_acceptance_decision_create",
    { input },
  );
}

export function gameContentAcceptanceBlockerSave(input: GameAcceptanceBlockerInput) {
  return creativeInvoke<GameAcceptanceBlocker>(
    "game_content_acceptance_blocker_save",
    { input },
  );
}

export function gameContentAcceptanceWaiverCreate(input: GameAcceptanceWaiverInput) {
  return creativeInvoke<GameAcceptanceWaiverRecord>(
    "game_content_acceptance_waiver_create",
    { input },
  );
}

export function gameReleaseRefCreate(input: GameReleaseRefInput) {
  return creativeInvoke<GameReleaseRef>("game_release_ref_create", { input });
}

// ── W6：对象 Agent 交接、回执与独立核验 ─────────────────────────────────

export function gameContentHandoffOverview(input: {
  projectId: string;
  objectId: string;
  limit?: number | null;
  offset?: number | null;
}) {
  return creativeInvoke<GameHandoffOverview>("game_content_handoff_overview", {
    projectId: input.projectId,
    objectId: input.objectId,
    limit: input.limit ?? null,
    offset: input.offset ?? null,
  });
}

export function gameContentHandoffCreate(input: GameHandoffCreateInput) {
  return creativeInvoke<GameHandoff>("game_content_handoff_create", { input });
}

export function gameContentHandoffCancel(input: GameHandoffCancelInput) {
  return creativeInvoke<GameHandoff>("game_content_handoff_cancel", { input });
}

export function gameContentDeliveryCreate(input: GameDeliveryCreateInput) {
  return creativeInvoke<GameDeliveryReport>("game_content_delivery_create", {
    input,
  });
}

export function gameContentDeliveryVerify(input: GameDeliveryVerifyInput) {
  return creativeInvoke<GameDeliveryVerification>("game_content_delivery_verify", {
    input,
  });
}

// ── 既有制作事项（复用 workspace_items，不另建表）─────────────────────────

export function workspaceItemList(projectId: string) {
  return creativeInvoke<{ items: WorkspaceItem[] }>("workspace_item_list", { projectId });
}

export function workspaceItemSave(input: {
  id?: string | null;
  projectId: string;
  title: string;
  stage?: string | null;
  status?: WorkspaceItemStatus | null;
  metadataJson?: string | null;
}) {
  return creativeInvoke<{ item: WorkspaceItem }>("workspace_item_save", {
    id: input.id ?? null,
    projectId: input.projectId,
    parentId: null,
    title: input.title,
    stage: input.stage ?? null,
    status: input.status ?? null,
    sortOrder: null,
    metadataJson: input.metadataJson ?? null,
  });
}

export function workspaceItemDelete(id: string) {
  return creativeInvoke<{ ok: true }>("workspace_item_delete", { id });
}

/** 只读打开原文件（系统默认程序；不修改文件内容）。 */
export function fsOpen(path: string) {
  return creativeInvoke<null>("fs_open", { path });
}
