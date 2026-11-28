/**
 * @vitest-environment jsdom
 */
//! W5b 对象级验收区测试：空态、不可批准、追加决定、阻断解决、豁免与归档只读。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  gameBuildList: vi.fn(),
  gameContentAcceptanceOverview: vi.fn(),
  gameContentAcceptanceDecisionCreate: vi.fn(),
  gameContentAcceptanceBlockerSave: vi.fn(),
  gameContentAcceptanceWaiverCreate: vi.fn(),
  gameReleaseRefCreate: vi.fn(),
}));

vi.mock("./ipc", () => api);

import GameAcceptanceSection from "./GameAcceptanceSection";
import type {
  GameAcceptanceBlocker,
  GameAcceptanceDecision,
  GameAcceptanceGateSnapshot,
  GameAcceptanceOverview,
  GameAcceptanceWaiverRecord,
  GameBuild,
  GameContentDesignVersion,
  GameContentFields,
} from "./types";

function fields(overrides: Partial<GameContentFields> = {}): GameContentFields {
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

function designVersion(): GameContentDesignVersion {
  return {
    id: "v1",
    projectId: "p1",
    objectId: "o1",
    versionNo: 1,
    status: "approved",
    parentVersionId: null,
    schemaVersion: 1,
    contentHash: "hash-v1",
    summary: "闪避基线",
    author: "设计",
    createdAt: "2026-11-28T09:00:00+08:00",
    updatedAt: "2026-11-28T09:30:00+08:00",
    approvedAt: "2026-11-28T09:30:00+08:00",
    content: {
      schemaVersion: 1,
      objectType: "mechanic",
      name: "闪避机制",
      summary: "闪避基线",
      fields: fields(),
      parameters: [],
    },
  };
}

function build(): GameBuild {
  return {
    id: "b1",
    projectId: "p1",
    target: "Windows",
    engine: "unity",
    config: "dev",
    status: "success",
    builtAt: "2026-11-28T10:00:00+08:00",
    logPath: "",
    logSummary: "",
    artifactPath: "",
    source: "manual",
    itemId: null,
    note: "",
    createdAt: "2026-11-28T10:00:00+08:00",
    updatedAt: "2026-11-28T10:00:00+08:00",
    logExists: false,
    artifactExists: false,
    itemExists: false,
  };
}

function gate(overrides: Partial<GameAcceptanceGateSnapshot> = {}): GameAcceptanceGateSnapshot {
  return {
    schemaVersion: 1,
    objectId: "o1",
    designVersionId: "v1",
    buildId: "b1",
    computedAt: "2026-11-28T10:30:00+08:00",
    status: "pass",
    approvable: true,
    reasons: [],
    cases: [],
    blockers: [],
    waivers: [],
    summary: {
      totalCases: 0,
      mandatoryTotal: 0,
      optionalTotal: 0,
      pass: 0,
      fail: 0,
      blocked: 0,
      notTested: 0,
      stale: 0,
      waived: 0,
      p0Open: 0,
      p1Open: 0,
      p1Waived: 0,
    },
    ...overrides,
  };
}

function decision(overrides: Partial<GameAcceptanceDecision> = {}): GameAcceptanceDecision {
  return {
    id: "d1",
    projectId: "p1",
    objectId: "o1",
    designVersionId: "v1",
    designVersionNo: 1,
    designVersionStatus: "approved",
    buildId: "b1",
    buildExists: true,
    buildTarget: "Windows",
    buildStatus: "success",
    conclusion: "approved",
    gateStatus: "pass",
    scope: "对象级验收",
    rationale: "强制用例通过，证据可读",
    decidedBy: "制作人",
    decidedAt: "2026-11-28T11:00:00+08:00",
    gateSummary: gate().summary,
    reasons: [],
    snapshotValid: true,
    releaseCount: 1,
    createdAt: "2026-11-28T11:00:00+08:00",
    ...overrides,
  };
}

function blocker(overrides: Partial<GameAcceptanceBlocker> = {}): GameAcceptanceBlocker {
  return {
    id: "bl1",
    projectId: "p1",
    objectId: "o1",
    severity: "P1",
    title: "受击硬直过长",
    detail: "轻击也进入 1.2 秒硬直",
    itemId: null,
    itemTitle: null,
    itemStatus: null,
    itemExists: false,
    status: "open",
    resolution: "",
    resolvedAt: null,
    revision: 1,
    createdAt: "2026-11-28T09:00:00+08:00",
    updatedAt: "2026-11-28T09:00:00+08:00",
    ...overrides,
  };
}

function waiver(overrides: Partial<GameAcceptanceWaiverRecord> = {}): GameAcceptanceWaiverRecord {
  return {
    id: "w1",
    projectId: "p1",
    objectId: "o1",
    targetType: "test_case",
    targetId: "c1",
    targetTitle: "闪避冷却边界",
    targetExists: true,
    reason: "排期前先记录风险",
    approvedBy: "制作人",
    expiresAt: "2027-01-31T18:00:00+08:00",
    active: true,
    revokedAt: null,
    createdAt: "2026-11-28T10:00:00+08:00",
    ...overrides,
  };
}

function overview(overrides: Partial<GameAcceptanceOverview> = {}): GameAcceptanceOverview {
  return {
    selectedDesignVersionId: "v1",
    selectedBuildId: "b1",
    gate: gate(),
    decisions: [],
    blockers: [],
    waivers: [],
    releaseRefs: [],
    ...overrides,
  };
}

const props = {
  projectId: "p1",
  objectId: "o1",
  objectName: "闪避机制",
  readonly: false,
  designVersions: [designVersion()],
  items: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.gameBuildList.mockResolvedValue({ builds: [build()] });
  api.gameContentAcceptanceOverview.mockResolvedValue(overview());
  api.gameContentAcceptanceDecisionCreate.mockResolvedValue(decision());
  api.gameContentAcceptanceBlockerSave.mockResolvedValue(blocker({ status: "resolved", revision: 2 }));
  api.gameContentAcceptanceWaiverCreate.mockResolvedValue(waiver());
  api.gameReleaseRefCreate.mockResolvedValue({
    id: "rel1",
    projectId: "p1",
    objectId: "o1",
    decisionId: "d1",
    releaseName: "内部试玩版",
    channel: "steam_playtest",
    url: "",
    note: "",
    createdAt: "2026-11-28T11:10:00+08:00",
  });
});

afterEach(() => {
  cleanup();
});

describe("GameAcceptanceSection", () => {
  it("没有设计基线或构建时展示等待态，不渲染决定区", async () => {
    api.gameBuildList.mockResolvedValue({ builds: [] });
    api.gameContentAcceptanceOverview.mockResolvedValue(
      overview({ selectedDesignVersionId: null, selectedBuildId: null, gate: null }),
    );

    render(<GameAcceptanceSection {...props} />);

    expect(
      await screen.findByText("需要至少一个已批准设计版本与一个构建成功记录，才能计算门禁。"),
    ).toBeTruthy();
    expect(screen.queryByText("追加验收决定")).toBeNull();
  });

  it("门禁不可批准时禁止批准决定并说明失败原因", async () => {
    api.gameContentAcceptanceOverview.mockResolvedValue(
      overview({
        gate: gate({
          status: "fail",
          approvable: false,
          reasons: ["1 个强制用例失败"],
          cases: [
            {
              caseId: "c1",
              title: "闪避冷却边界",
              mandatory: true,
              caseRevision: 1,
              designVersionId: "v1",
              designVersionNo: 1,
              status: "fail",
              reason: "最新运行失败",
              runId: "r1",
              runResult: "failed",
              runCaseRevision: 1,
              runDesignVersionId: "v1",
              runExecutedAt: "2026-11-28T10:20:00+08:00",
              evidenceAssetId: null,
              evidenceAssetName: null,
              evidenceStatus: "missing",
              waiverId: null,
              waiverExpiresAt: null,
            },
          ],
          summary: {
            ...gate().summary,
            totalCases: 1,
            mandatoryTotal: 1,
            fail: 1,
          },
        }),
      }),
    );

    render(<GameAcceptanceSection {...props} />);

    expect(await screen.findByText("当前不可批准")).toBeTruthy();
    expect(screen.getByText("1 个强制用例失败")).toBeTruthy();
    expect(screen.getByText("闪避冷却边界")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("追加验收决定"));
    expect(await screen.findByTestId("acceptance-decision-form")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("验收结论"));
    fireEvent.click(await screen.findByRole("option", { name: "批准" }));
    expect(
      await screen.findByText(/门禁未通过，不能批准/),
    ).toBeTruthy();
    expect(
      (screen.getByText("保存决定").closest("button") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("通过门禁后追加不可变决定并绑定发布引用", async () => {
    render(<GameAcceptanceSection {...props} />);

    fireEvent.click(await screen.findByLabelText("追加验收决定"));
    fireEvent.change(screen.getByLabelText("决策人 *"), {
      target: { value: "制作人" },
    });
    fireEvent.change(screen.getByLabelText("验收理由 *"), {
      target: { value: "强制用例通过，证据可读" },
    });
    fireEvent.click(screen.getByText("保存决定"));

    await waitFor(() =>
      expect(api.gameContentAcceptanceDecisionCreate).toHaveBeenCalledTimes(1),
    );
    expect(api.gameContentAcceptanceDecisionCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectId: "o1",
      designVersionId: "v1",
      buildId: "b1",
      conclusion: "approved",
      decidedBy: "制作人",
      rationale: "强制用例通过，证据可读",
    });

    api.gameContentAcceptanceOverview.mockResolvedValue(
      overview({ decisions: [decision()] }),
    );
    fireEvent.click(await screen.findByLabelText("刷新验收与发布"));
    fireEvent.click(await screen.findByLabelText("追加发布引用：d1"));
    expect(await screen.findByTestId("acceptance-release-form")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("发布名称 *"), {
      target: { value: "内部试玩版" },
    });
    fireEvent.click(screen.getByText("保存发布引用"));
    await waitFor(() => expect(api.gameReleaseRefCreate).toHaveBeenCalledTimes(1));
    expect(api.gameReleaseRefCreate.mock.calls[0][0]).toMatchObject({
      decisionId: "d1",
      releaseName: "内部试玩版",
    });
  });

  it("编辑 P1 阻断项并按 revision 解决", async () => {
    api.gameContentAcceptanceOverview.mockResolvedValue(
      overview({ blockers: [blocker()] }),
    );

    render(<GameAcceptanceSection {...props} />);

    fireEvent.click(await screen.findByLabelText("编辑阻断项：受击硬直过长"));
    fireEvent.click(screen.getByLabelText("阻断项状态"));
    fireEvent.click(await screen.findByRole("option", { name: "已解决" }));
    fireEvent.change(screen.getByLabelText("解决说明 *"), {
      target: { value: "硬直从 1.2 秒缩短到 0.4 秒" },
    });
    fireEvent.click(screen.getByText("保存阻断项"));

    await waitFor(() =>
      expect(api.gameContentAcceptanceBlockerSave).toHaveBeenCalledTimes(1),
    );
    expect(api.gameContentAcceptanceBlockerSave.mock.calls[0][0]).toMatchObject({
      blockerId: "bl1",
      expectedRevision: 1,
      status: "resolved",
      resolution: "硬直从 1.2 秒缩短到 0.4 秒",
    });
  });

  it("为强制用例登记豁免并展示豁免不等于通过", async () => {
    api.gameContentAcceptanceOverview.mockResolvedValue(
      overview({
        gate: gate({
          status: "fail",
          approvable: false,
          reasons: ["1 个强制用例失败"],
          cases: [
            {
              caseId: "c1",
              title: "闪避冷却边界",
              mandatory: true,
              caseRevision: 2,
              designVersionId: "v1",
              designVersionNo: 1,
              status: "fail",
              reason: "最新运行失败",
              runId: "r1",
              runResult: "failed",
              runCaseRevision: 1,
              runDesignVersionId: "v1",
              runExecutedAt: "2026-11-28T10:20:00+08:00",
              evidenceAssetId: null,
              evidenceAssetName: null,
              evidenceStatus: "missing",
              waiverId: null,
              waiverExpiresAt: null,
            },
            {
              caseId: "c2",
              title: "闪避取消后摇",
              mandatory: true,
              caseRevision: 1,
              designVersionId: "v1",
              designVersionNo: 1,
              status: "pass",
              reason: "已通过并附可读证据",
              runId: "r2",
              runResult: "passed",
              runCaseRevision: 1,
              runDesignVersionId: "v1",
              runExecutedAt: "2026-11-28T10:25:00+08:00",
              evidenceAssetId: "a1",
              evidenceAssetName: "闪避证据.png",
              evidenceStatus: "available",
              waiverId: null,
              waiverExpiresAt: null,
            },
          ],
          summary: {
            ...gate().summary,
            totalCases: 2,
            mandatoryTotal: 2,
            pass: 1,
            fail: 1,
          },
        }),
        waivers: [],
      }),
    );

    render(<GameAcceptanceSection {...props} />);

    expect(await screen.findByText(/豁免不计为通过/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("新增豁免"));
    expect(await screen.findByTestId("acceptance-waiver-form")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("豁免对象"));
    fireEvent.click(await screen.findByRole("option", { name: /闪避冷却边界/ }));
    fireEvent.change(screen.getByLabelText("批准人 *"), {
      target: { value: "制作人" },
    });
    fireEvent.change(screen.getByLabelText("豁免理由 *"), {
      target: { value: "排期前先记录风险" },
    });
    fireEvent.click(screen.getByText("登记豁免"));

    await waitFor(() =>
      expect(api.gameContentAcceptanceWaiverCreate).toHaveBeenCalledTimes(1),
    );
    expect(api.gameContentAcceptanceWaiverCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectId: "o1",
      targetType: "test_case",
      targetId: "c1",
      approvedBy: "制作人",
      reason: "排期前先记录风险",
    });
  });

  it("归档只读时保留历史决定与阻断项但不显示写入口", async () => {
    api.gameContentAcceptanceOverview.mockResolvedValue(
      overview({ decisions: [decision()], blockers: [blocker()] }),
    );

    render(<GameAcceptanceSection {...props} readonly />);

    expect(await screen.findByText("强制用例通过，证据可读")).toBeTruthy();
    expect(screen.getByText("受击硬直过长")).toBeTruthy();
    expect(screen.queryByText("追加验收决定")).toBeNull();
    expect(screen.queryByLabelText("编辑阻断项：受击硬直过长")).toBeNull();
    expect(screen.queryByLabelText("新增豁免")).toBeNull();
  });
});
