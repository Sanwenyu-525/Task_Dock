/**
 * @vitest-environment jsdom
 */
//! W6 交接区测试：装配交接、回执核验、自验拒绝、过期只读与取消。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  gameContentHandoffOverview: vi.fn(),
  gameContentHandoffCreate: vi.fn(),
  gameContentHandoffCancel: vi.fn(),
  gameContentDeliveryCreate: vi.fn(),
  gameContentDeliveryVerify: vi.fn(),
  gameContentImplementationList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import GameHandoffSection from "./GameHandoffSection";
import type {
  GameContentDesignVersion,
  GameContentImplementationRef,
  GameDeliveryReport,
  GameHandoff,
  GameHandoffOverview,
} from "./types";
import type { WorkspaceItem } from "../../../lib/bridge";

function item(): WorkspaceItem {
  return {
    id: "item-1",
    title: "制作闪避动作",
    status: "doing",
    stage: "实现",
  } as unknown as WorkspaceItem;
}

function designVersion(): GameContentDesignVersion {
  return {
    id: "design-1",
    projectId: "p1",
    objectId: "o1",
    versionNo: 2,
    status: "approved",
    parentVersionId: null,
    schemaVersion: 1,
    contentHash: "hash-2",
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
      fields: {} as never,
      parameters: [],
    },
  };
}

function implementationRef(): GameContentImplementationRef {
  return {
    id: "ref-1",
    projectId: "p1",
    objectId: "o1",
    kind: "scene",
    assetId: "asset-1",
    targetTitle: "闪避动作",
    assetKind: "animation",
    targetPath: "Content/Animations/Dodge.uasset",
    targetStatus: "available",
    role: "主角闪避",
    provider: "unreal",
    source: "manual",
    designVersionId: "design-1",
    observedAt: "",
    createdAt: "",
    updatedAt: "",
  };
}

function handoff(overrides: Partial<GameHandoff> = {}): GameHandoff {
  return {
    id: "h1",
    projectId: "p1",
    objectId: "o1",
    objectName: "闪避机制",
    objectType: "mechanic",
    objectRevision: 3,
    objectCurrentRevision: 3,
    objectArchived: false,
    objectRevisionStale: false,
    designVersionId: "design-1",
    designVersionNo: 2,
    taskItemId: "item-1",
    taskTitle: "制作闪避动作",
    taskItemExists: true,
    targetAgentId: "Agent-7",
    status: "ready",
    summary: "把闪避动作与无敌帧实现交给执行 Agent",
    goals: ["完成闪避动作"],
    nonGoals: ["不改移动系统"],
    allowedScope: ["Content/Animations/Dodge.uasset"],
    authorizedRefs: [],
    acceptanceCriteria: ["闪避可打断受击硬直"],
    forbiddenActions: ["禁止执行引擎"],
    contextBudget: 8000,
    contextSnapshot: {
      generatedAt: "2026-11-28T09:40:00+08:00",
      generator: "game_content_handoff",
      trust: {
        handoff: "snapshot",
        agentReport: "reported",
        verification: "independent",
      },
      project: { projectId: "p1", facts: {} },
      object: {
        objectId: "o1",
        objectType: "mechanic",
        name: "闪避机制",
        revision: 3,
        lifecycleStatus: "active",
        summary: "闪避",
        parent: null,
      },
      task: {
        itemId: "item-1",
        title: "制作闪避动作",
        status: "doing",
        stage: "实现",
      },
      designVersion: {
        designVersionId: "design-1",
        versionNo: 2,
        status: "approved",
        summary: "闪避基线",
        contentHash: "hash-2",
      },
      authorizedRefs: [],
      relations: [],
      counts: {
        relations: 0,
        returnedRelations: 0,
        activeTestCases: 1,
        implementationRefs: 1,
      },
      truncated: { relations: false, notes: [] },
      constraints: { shell: false, engine: false, arbitraryFiles: false },
    },
    requestId: "req-create",
    createdBy: "本地交接人",
    revision: 1,
    cancelledAt: null,
    cancelReason: "",
    createdAt: "2026-11-28T09:40:00+08:00",
    updatedAt: "2026-11-28T09:40:00+08:00",
    reportCount: 0,
    latestReportId: null,
    latestReportResult: null,
    latestVerificationOutcome: null,
    ...overrides,
  };
}

function report(overrides: Partial<GameDeliveryReport> = {}): GameDeliveryReport {
  return {
    id: "r1",
    projectId: "p1",
    handoffId: "h1",
    objectId: "o1",
    baseObjectRevision: 3,
    designVersionId: "design-1",
    result: "completed",
    summary: "闪避动作已接入，局部复跑通过",
    completedItems: ["闪避动作"],
    changedFiles: ["Content/Animations/Dodge.uasset"],
    commitRefs: ["abc1234"],
    testCommands: ["npm run test:dodge"],
    testResults: ["12 passed"],
    evidence: ["tmp/evidence/dodge.png"],
    unverifiedScope: "未在正式包验证",
    deviations: "",
    risks: "无敌帧边缘仍可能穿透",
    rollbackPlan: "还原 Dodge.uasset",
    submittedBy: "Agent-7",
    source: "reported",
    requestId: "req-report",
    createdAt: "2026-11-28T10:00:00+08:00",
    verificationId: null,
    verificationOutcome: null,
    verificationNote: null,
    verifiedBy: null,
    verifiedAt: null,
    ...overrides,
  };
}

function overview(
  handoffs: GameHandoff[] = [],
  reports: GameDeliveryReport[] = [],
): GameHandoffOverview {
  return {
    handoffs,
    reports,
    verifications: [],
    total: handoffs.length,
    offset: 0,
    limit: 100,
  };
}

const baseProps = {
  projectId: "p1",
  objectId: "o1",
  objectName: "闪避机制",
  objectRevision: 3,
  readonly: false,
  designVersions: [designVersion()],
  items: [item()],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.gameContentHandoffOverview.mockResolvedValue(overview());
  api.gameContentImplementationList.mockResolvedValue({
    refs: [implementationRef()],
    total: 1,
  });
});

afterEach(() => {
  cleanup();
});

describe("GameHandoffSection", () => {
  it("空态开放新建交接，并把对象 revision 与授权引用带进请求", async () => {
    api.gameContentHandoffCreate.mockResolvedValue(handoff());

    render(<GameHandoffSection {...baseProps} />);

    expect(
      await screen.findByText(/还没有 Agent 交接包/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /新建交接包/ }));
    expect(screen.getByTestId("handoff-create-form")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("交接摘要 *"), {
      target: { value: "把闪避动作与无敌帧实现交给执行 Agent" },
    });
    fireEvent.change(screen.getByLabelText("验收标准 *（每行一条）"), {
      target: { value: "闪避可打断受击硬直" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "创建交接包" }));

    await waitFor(() => expect(api.gameContentHandoffCreate).toHaveBeenCalledTimes(1));
    const payload = api.gameContentHandoffCreate.mock.calls[0][0];
    expect(payload.objectRevision).toBe(3);
    expect(payload.taskItemId).toBe("item-1");
    expect(payload.designVersionId).toBe("design-1");
    expect(payload.acceptanceCriteria).toEqual(["闪避可打断受击硬直"]);
    expect(payload.authorizedRefIds).toEqual(["ref-1"]);
    expect(await screen.findByText(/交接包已创建/)).toBeTruthy();
  });

  it("交付回执必须换独立核验人，核验通过后提交正确结论", async () => {
    const delivered = handoff({
      status: "delivered",
      reportCount: 1,
      latestReportId: "r1",
      latestReportResult: "completed",
    });
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([delivered], [report()]),
    );
    api.gameContentDeliveryVerify.mockResolvedValue({
      id: "ver-1",
      projectId: "p1",
      reportId: "r1",
      handoffId: "h1",
      outcome: "verified",
      note: "复跑通过",
      verifiedBy: "本地验收人",
      requestId: "req-verify",
      createdAt: "2026-11-28T10:30:00+08:00",
    });

    render(<GameHandoffSection {...baseProps} />);

    expect(await screen.findByTestId("handoff-verify-form")).toBeTruthy();
    const verifier = screen.getByLabelText("核验人 *") as HTMLInputElement;
    fireEvent.change(verifier, { target: { value: "Agent-7" } });
    fireEvent.change(screen.getByLabelText("核验说明 *"), {
      target: { value: "复跑通过" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交核验" }));

    expect(await screen.findByText("独立核验人不能与回执提交人相同")).toBeTruthy();
    expect(api.gameContentDeliveryVerify).not.toHaveBeenCalled();

    fireEvent.change(verifier, { target: { value: "本地验收人" } });
    fireEvent.click(screen.getByRole("button", { name: "提交核验" }));

    await waitFor(() => expect(api.gameContentDeliveryVerify).toHaveBeenCalledTimes(1));
    const payload = api.gameContentDeliveryVerify.mock.calls[0][0];
    expect(payload.reportId).toBe("r1");
    expect(payload.expectedHandoffRevision).toBe(1);
    expect(payload.outcome).toBe("verified");
    expect(payload.verifiedBy).toBe("本地验收人");
  });

  it("对象 revision 前进后旧交接标为过期并关闭回执入口", async () => {
    const stale = handoff({
      status: "rejected",
      objectCurrentRevision: 5,
      objectRevisionStale: true,
      reportCount: 1,
      latestReportId: "r1",
    });
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([stale], [report({ verificationOutcome: "rejected", verificationId: "v-old", verifiedBy: "验收人", verificationNote: "退回" })]),
    );

    render(<GameHandoffSection {...baseProps} />);

    expect(await screen.findByText(/旧交接已过期/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /提交回执/ })).toBeNull();
    expect(screen.queryByTestId("handoff-delivery-form")).toBeNull();
  });

  it("拒绝后可基于同一交接重新提交回执，并校验未验证范围", async () => {
    const rejected = handoff({
      status: "rejected",
      reportCount: 1,
      latestReportId: "r1",
    });
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([rejected], [report({ verificationOutcome: "rejected", verificationId: "v1", verifiedBy: "验收人", verificationNote: "缺证据" })]),
    );

    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /提交回执/ }));
    expect(screen.getByTestId("handoff-delivery-form")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("未验证范围 *（completed 必填，没有写“无”）"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("回执摘要 *"), {
      target: { value: "补齐证据后重新提交" },
    });
    fireEvent.click(screen.getByRole("button", { name: "追加回执" }));

    expect(await screen.findByText(/completed 回执必须填写未验证范围/)).toBeTruthy();
    expect(api.gameContentDeliveryCreate).not.toHaveBeenCalled();
  });

  it("取消交接包记录原因与 revision", async () => {
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    api.gameContentHandoffCancel.mockResolvedValue(handoff({ status: "cancelled" }));

    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /取消该交接包/ }));
    fireEvent.change(screen.getByLabelText("取消原因 *"), {
      target: { value: "需求改由人工完成" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认取消" }));

    await waitFor(() => expect(api.gameContentHandoffCancel).toHaveBeenCalledTimes(1));
    expect(api.gameContentHandoffCancel.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      handoffId: "h1",
      expectedRevision: 1,
      reason: "需求改由人工完成",
    });
  });

  it("归档对象只读且不渲染新建入口", async () => {
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([handoff({ objectArchived: true, status: "verified" })]),
    );
    render(<GameHandoffSection {...baseProps} readonly />);

    expect(await screen.findByText(/当前对象\/项目只读/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /新建交接包/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /取消该交接包/ })).toBeNull();
  });
});
