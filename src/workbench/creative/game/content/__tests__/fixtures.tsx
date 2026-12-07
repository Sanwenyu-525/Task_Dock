/**
 * @vitest-environment jsdom
 */
//! 内容工作台测试夹具：通过同一 IPC mock 复用对象、快照、制作和试玩数据。

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";

const api = vi.hoisted(() => ({
  gameContentList: vi.fn(),
  gameContentGet: vi.fn(),
  gameContentSave: vi.fn(),
  gameContentSetLifecycle: vi.fn(),
  gameContentRelationList: vi.fn(),
  gameContentRelationCreate: vi.fn(),
  gameContentRelationDelete: vi.fn(),
  gameContentLinkList: vi.fn(),
  gameContentLinkCreate: vi.fn(),
  gameContentLinkDelete: vi.fn(),
  gameContentImplementationList: vi.fn(),
  gameContentImplementationCreate: vi.fn(),
  gameContentImplementationDelete: vi.fn(),
  gameContentImplementationOpen: vi.fn(),
  gameContentDesignVersionList: vi.fn(),
  gameContentDesignVersionCreate: vi.fn(),
  gameContentDesignVersionApprove: vi.fn(),
  gameContentDesignVersionRestore: vi.fn(),
  gameContentDesignVersionCompare: vi.fn(),
  gameContentImpactAnalysis: vi.fn(),
  gameContentPlaytestSessionList: vi.fn(),
  gameContentPlaytestSessionCreate: vi.fn(),
  gameContentPlaytestObservationCreate: vi.fn(),
  gameContentPlaytestObservationStatus: vi.fn(),
  gameContentTestCaseList: vi.fn(),
  gameContentTestCaseSave: vi.fn(),
  gameContentTestRunList: vi.fn(),
  gameContentTestRunCreate: vi.fn(),
  gameContentAcceptanceOverview: vi.fn(),
  gameContentAcceptanceDecisionCreate: vi.fn(),
  gameContentAcceptanceBlockerSave: vi.fn(),
  gameContentAcceptanceWaiverCreate: vi.fn(),
  gameReleaseRefCreate: vi.fn(),
  gameBuildList: vi.fn(),
  workspaceItemList: vi.fn(),
  gameAssetList: vi.fn(),
}));

vi.mock("../../ipc", () => api);

import type {
  GameContentDetail,
  GameContentDesignVersion,
  GameContentFields,
  GameContentImplementationRef,
  GameContentLink,
  GameContentObject,
  GameBuild,
  GamePlaytestObservation,
  GamePlaytestSession,
} from "../../types";

export function fields(
  overrides: Partial<GameContentFields> = {},
): GameContentFields {
  return {
    goal: "",
    experience: "",
    rules: "",
    dependencies: "",
    purpose: "",
    triggers: "",
    preconditions: "",
    stateRules: "",
    parameters: "",
    failureCases: "",
    objective: "",
    flow: "",
    entryExit: "",
    gates: "",
    rewards: "",
    ...overrides,
  };
}

export function object(
  overrides: Partial<GameContentObject> = {},
): GameContentObject {
  return {
    id: "o1",
    projectId: "p1",
    objectType: "system",
    name: "战斗系统",
    slug: "combat",
    summary: "近战与节奏",
    parentObjectId: null,
    lifecycleStatus: "active",
    designStatus: "approved",
    implementationStatus: "in_progress",
    verificationStatus: "failed",
    sortOrder: 0,
    revision: 1,
    createdAt: "2026-11-26T09:00:00+08:00",
    updatedAt: "2026-11-26T09:00:00+08:00",
    fields: fields({ goal: "提供有节奏的近战体验" }),
    ...overrides,
  };
}

export function detail(
  overrides: Partial<GameContentDetail> = {},
): GameContentDetail {
  return {
    object: object(),
    relations: [],
    children: [],
    parameters: [],
    ...overrides,
  };
}

export function item() {
  return {
    id: "i1",
    projectId: "p1",
    parentId: null,
    title: "程序：闪避判定",
    stage: "灰盒",
    status: "doing" as const,
    sortOrder: 0,
    metadataJson: "{}",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:00:00+08:00",
  };
}

export function asset() {
  return {
    id: "a1",
    projectId: "p1",
    kind: "image" as const,
    name: "闪避截图",
    path: "C:\\fixtures\\dodge.png",
    relativePath: "fixtures/dodge.png",
    location: "outside" as const,
    sizeBytes: 12,
    modifiedAt: "",
    itemId: null,
    note: "",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:00:00+08:00",
    pathExists: true,
    itemExists: true,
  };
}

export function itemLink(
  overrides: Partial<GameContentLink> = {},
): GameContentLink {
  return {
    id: "l1",
    projectId: "p1",
    objectId: "o1",
    targetKind: "item",
    targetId: "i1",
    targetTitle: "程序：闪避判定",
    targetSubtitle: "灰盒",
    targetStatus: "doing",
    targetPath: "",
    role: "程序",
    note: "",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:00:00+08:00",
    ...overrides,
  };
}

export function implementationRef(
  overrides: Partial<GameContentImplementationRef> = {},
): GameContentImplementationRef {
  return {
    id: "r1",
    projectId: "p1",
    objectId: "o1",
    kind: "source",
    assetId: "a1",
    targetTitle: "闪避截图",
    assetKind: "image",
    targetPath: "C:\\fixtures\\dodge.png",
    targetStatus: "available",
    role: "闪避状态机",
    provider: "game_asset",
    source: "manual",
    designVersionId: null,
    observedAt: "2026-11-27T09:00:00+08:00",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:00:00+08:00",
    ...overrides,
  };
}

export const baseProps = {
  open: true,
  onClose: vi.fn(),
  projectId: "p1",
  archived: false,
};

export function designVersion(
  versionNo: number,
  overrides: Partial<GameContentDesignVersion> = {},
): GameContentDesignVersion {
  return {
    id: `v${versionNo}`,
    projectId: "p1",
    objectId: "o1",
    versionNo,
    status: versionNo === 1 ? "approved" : "draft",
    parentVersionId: versionNo > 1 ? "v1" : null,
    schemaVersion: 1,
    contentHash: `hash-${versionNo}`,
    summary: `第 ${versionNo} 轮方案`,
    author: "设计",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:00:00+08:00",
    approvedAt: versionNo === 1 ? "2026-11-27T09:30:00+08:00" : "",
    content: {
      schemaVersion: 1,
      objectType: "system",
      name: "战斗系统",
      summary: versionNo === 1 ? "8 秒冷却" : "6 秒冷却",
      fields: fields({ goal: versionNo === 1 ? "高风险闪避" : "更快的闪避" }),
      parameters: [],
    },
    ...overrides,
  };
}

export function build(overrides: Partial<GameBuild> = {}): GameBuild {
  return {
    id: "b1",
    projectId: "p1",
    target: "Windows",
    engine: "unity",
    config: "dev",
    status: "success",
    builtAt: "2026-11-27T18:00:00+08:00",
    logPath: "",
    logSummary: "",
    artifactPath: "",
    source: "manual",
    itemId: null,
    itemExists: false,
    note: "",
    createdAt: "2026-11-27T18:00:00+08:00",
    updatedAt: "2026-11-27T18:00:00+08:00",
    logExists: false,
    artifactExists: false,
    ...overrides,
  };
}

export function playtestObservation(
  overrides: Partial<GamePlaytestObservation> = {},
): GamePlaytestObservation {
  return {
    id: "obs1",
    projectId: "p1",
    sessionId: "s1",
    objectId: "o1",
    description: "闪避后摇太长，连续按键会误触",
    expected: "后摇不超过 0.15 秒",
    actual: "约 0.3 秒",
    category: "feel",
    impactScope: "全部战斗",
    evidenceAssetId: "a1",
    evidenceAssetName: "闪避截图",
    evidenceAssetPath: "C:\\fixtures\\dodge.png",
    evidenceAssetStatus: "available",
    evidenceTimecode: "00:42",
    confidence: "high",
    status: "open",
    note: "",
    itemId: null,
    itemTitle: null,
    itemStatus: null,
    revision: 1,
    createdAt: "2026-11-27T20:30:00+08:00",
    updatedAt: "2026-11-27T20:30:00+08:00",
    ...overrides,
  };
}

export function playtestSession(
  overrides: Partial<GamePlaytestSession> = {},
): GamePlaytestSession {
  return {
    id: "s1",
    projectId: "p1",
    buildId: "b1",
    buildTarget: "Windows",
    buildStatus: "success",
    externalVersion: "internal-0.4",
    environment: "PC / 手柄 / 60fps",
    goal: "验证闪避冷却",
    participants: "3 名首测玩家",
    playedAt: "2026-11-27T20:30",
    source: "manual",
    notes: "第一轮",
    objects: [
      {
        objectId: "o1",
        objectType: "system",
        name: "战斗系统",
        designVersionId: "v1",
        designVersionNo: 1,
        designVersionStatus: "approved",
      },
    ],
    observations: [playtestObservation()],
    createdAt: "2026-11-27T20:30:00+08:00",
    updatedAt: "2026-11-27T20:30:00+08:00",
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.gameContentList.mockResolvedValue({ objects: [object()], total: 1 });
  api.gameContentGet.mockResolvedValue(detail());
  api.gameContentSave.mockResolvedValue(
    object({ id: "o2", name: "闪避机制", objectType: "mechanic" }),
  );
  api.gameContentSetLifecycle.mockResolvedValue(
    object({ lifecycleStatus: "archived", revision: 2 }),
  );
  api.gameContentRelationCreate.mockResolvedValue({
    id: "e1",
    projectId: "p1",
    sourceObjectId: "o1",
    targetObjectId: "o2",
    relationType: "uses_mechanic",
    note: "",
    createdAt: "2026-11-26T09:00:00+08:00",
    updatedAt: "2026-11-26T09:00:00+08:00",
  });
  api.gameContentRelationDelete.mockResolvedValue(null);
  api.gameContentLinkList.mockResolvedValue({ links: [], total: 0 });
  api.gameContentLinkCreate.mockResolvedValue(itemLink());
  api.gameContentLinkDelete.mockResolvedValue(null);
  api.gameContentImplementationList.mockResolvedValue({ refs: [], total: 0 });
  api.gameContentImplementationCreate.mockResolvedValue(implementationRef());
  api.gameContentImplementationDelete.mockResolvedValue(null);
  api.gameContentImplementationOpen.mockResolvedValue({
    linkId: "r1",
    provider: "game_asset",
    launched: true,
    targetPath: "C:\\fixtures\\dodge.png",
    targetStatus: "available",
  });
  api.gameContentDesignVersionList.mockResolvedValue({
    versions: [],
    total: 0,
  });
  api.gameContentDesignVersionCreate.mockResolvedValue(designVersion(2));
  api.gameContentDesignVersionApprove.mockResolvedValue(
    designVersion(2, { status: "approved" }),
  );
  api.gameContentDesignVersionRestore.mockResolvedValue({
    version: designVersion(3),
    object: object({ revision: 2 }),
  });
  api.gameContentDesignVersionCompare.mockResolvedValue({
    left: designVersion(1),
    right: designVersion(2),
  });
  api.gameContentImpactAnalysis.mockResolvedValue({
    objectId: "o1",
    designVersionId: null,
    itemCount: 1,
    assetCount: 0,
    implementationCount: 0,
    buildCount: 0,
    testCount: 0,
    designVersionCount: 0,
    items: [itemLink()],
    assets: [],
    implementations: [],
    builds: [],
    tests: [],
  });
  api.workspaceItemList.mockResolvedValue({ items: [item()] });
  api.gameAssetList.mockResolvedValue({ assets: [asset()] });
  api.gameContentPlaytestSessionList.mockResolvedValue({
    sessions: [],
    total: 0,
  });
  api.gameBuildList.mockResolvedValue({ builds: [] });
  api.gameContentTestCaseList.mockResolvedValue({ cases: [], total: 0 });
  api.gameContentTestRunList.mockResolvedValue({ runs: [], total: 0 });
  api.gameContentAcceptanceOverview.mockResolvedValue({
    selectedDesignVersionId: null,
    selectedBuildId: null,
    gate: null,
    decisions: [],
    blockers: [],
    waivers: [],
    releaseRefs: [],
  });
  api.gameContentPlaytestSessionCreate.mockResolvedValue(
    playtestSession({ observations: [] }),
  );
  api.gameContentPlaytestObservationCreate.mockResolvedValue(
    playtestObservation(),
  );
  api.gameContentPlaytestObservationStatus.mockResolvedValue(
    playtestObservation({ status: "triaged", revision: 2 }),
  );
});

afterEach(() => {
  cleanup();
});

export async function openObjectView(name: "工程与事项" | "试玩反馈") {
  fireEvent.click(await screen.findByText("战斗系统"));
  fireEvent.click(await screen.findByRole("tab", { name }));
  await waitFor(() => expect(api.gameContentGet).toHaveBeenCalledWith("o1"));
}

export { api };
