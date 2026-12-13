/**
 * @vitest-environment jsdom
 */
//! W6 交接区测试：装配交接、回执核验、自验拒绝、过期只读与取消。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

  it("授权工程引用失败可以独立重试，等待期间不报告空且保留交接草稿", async () => {
    const recovered = { refs: [implementationRef()], total: 1 };
    let resolveRetry!: (value: typeof recovered) => void;
    const retry = new Promise<typeof recovered>((resolve) => { resolveRetry = resolve; });
    api.gameContentImplementationList
      .mockRejectedValueOnce(new Error("暂时无法读取"))
      .mockReturnValueOnce(retry);

    render(<GameHandoffSection {...baseProps} />);
    fireEvent.click(await screen.findByRole("button", { name: /新建交接包/ }));
    const retryButton = await screen.findByRole("button", { name: "重试读取工程引用" });
    const summary = screen.getByLabelText<HTMLTextAreaElement>("交接摘要 *");
    fireEvent.change(summary, { target: { value: "保留交接草稿" } });

    fireEvent.click(retryButton);
    expect(await screen.findByText("正在读取授权工程引用…")).toBeTruthy();
    expect(screen.queryByText(/当前对象没有可用的实现引用/)).toBeNull();
    expect(screen.queryByRole("button", { name: "重试读取工程引用" })).toBeNull();
    expect(summary.value).toBe("保留交接草稿");

    await act(async () => resolveRetry(recovered));
    expect(await screen.findByRole("checkbox")).toBeTruthy();
    expect(screen.queryByText(/暂时无法读取/)).toBeNull();
    expect(summary.value).toBe("保留交接草稿");
    expect(api.gameContentImplementationList).toHaveBeenCalledTimes(2);
    expect(api.gameContentHandoffOverview).toHaveBeenCalledTimes(1);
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

  // ── 新建交接前置校验（GameHandoffSection.tsx:230-247）──────────────

  it("新建交接：摘要为空时拦截，不调用创建 IPC", async () => {
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /新建交接包/ }));
    await screen.findByTestId("handoff-create-form");
    fireEvent.change(screen.getByLabelText("验收标准 *（每行一条）"), {
      target: { value: "闪避可打断受击硬直" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建交接包" }));

    expect(await screen.findByText("交接摘要不能为空")).toBeTruthy();
    expect(api.gameContentHandoffCreate).not.toHaveBeenCalled();
  });

  it("新建交接：未选择交接事项时拦截，不调用创建 IPC", async () => {
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /新建交接包/ }));
    await screen.findByTestId("handoff-create-form");
    fireEvent.change(screen.getByLabelText("交接摘要 *"), {
      target: { value: "把闪避动作交给执行 Agent" },
    });
    fireEvent.change(screen.getByLabelText("验收标准 *（每行一条）"), {
      target: { value: "闪避可打断受击硬直" },
    });
    fireEvent.click(screen.getByRole("combobox", { name: "交接任务" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "选择未归档制作事项" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "创建交接包" }));

    expect(
      await screen.findByText("必须选择一个未归档的制作事项作为交接任务"),
    ).toBeTruthy();
    expect(api.gameContentHandoffCreate).not.toHaveBeenCalled();
  });

  it("新建交接：验收标准清空时拦截，不调用创建 IPC", async () => {
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /新建交接包/ }));
    await screen.findByTestId("handoff-create-form");
    fireEvent.change(screen.getByLabelText("交接摘要 *"), {
      target: { value: "把闪避动作交给执行 Agent" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建交接包" }));

    expect(await screen.findByText("交接至少需要 1 条验收标准")).toBeTruthy();
    expect(api.gameContentHandoffCreate).not.toHaveBeenCalled();
  });

  it("新建交接：上下文预算低于 1000 或高于 30000 时拦截，不调用创建 IPC", async () => {
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /新建交接包/ }));
    await screen.findByTestId("handoff-create-form");
    fireEvent.change(screen.getByLabelText("交接摘要 *"), {
      target: { value: "把闪避动作交给执行 Agent" },
    });
    fireEvent.change(screen.getByLabelText("验收标准 *（每行一条）"), {
      target: { value: "闪避可打断受击硬直" },
    });

    fireEvent.change(screen.getByLabelText(/上下文预算/), {
      target: { value: "500" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建交接包" }));
    expect(
      await screen.findByText("上下文预算必须在 1000–30000 之间"),
    ).toBeTruthy();
    expect(api.gameContentHandoffCreate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/上下文预算/), {
      target: { value: "40000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建交接包" }));
    expect(
      await screen.findByText("上下文预算必须在 1000–30000 之间"),
    ).toBeTruthy();
    expect(api.gameContentHandoffCreate).not.toHaveBeenCalled();
  });

  // ── 回执前置校验（GameHandoffSection.tsx:305-325）─────────────────

  it("回执：摘要为空时拦截，不调用回执 IPC", async () => {
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /提交回执/ }));
    await screen.findByTestId("handoff-delivery-form");
    fireEvent.click(screen.getByRole("button", { name: "追加回执" }));

    expect(await screen.findByText("回执摘要不能为空")).toBeTruthy();
    expect(api.gameContentDeliveryCreate).not.toHaveBeenCalled();
  });

  it("回执：提交人为空时拦截，不调用回执 IPC", async () => {
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /提交回执/ }));
    await screen.findByTestId("handoff-delivery-form");
    fireEvent.change(screen.getByLabelText("回执摘要 *"), {
      target: { value: "补齐证据后重新提交" },
    });
    fireEvent.change(screen.getByLabelText("提交人 *"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "追加回执" }));

    expect(await screen.findByText("提交人不能为空")).toBeTruthy();
    expect(api.gameContentDeliveryCreate).not.toHaveBeenCalled();
  });

  it("回执：命令与结果条数不配对时拦截，不调用回执 IPC", async () => {
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /提交回执/ }));
    await screen.findByTestId("handoff-delivery-form");
    fireEvent.change(screen.getByLabelText("回执摘要 *"), {
      target: { value: "补齐证据后重新提交" },
    });
    fireEvent.change(screen.getByLabelText("测试命令（每行一条）"), {
      target: { value: "npm run test:dodge\nnpm run test:move" },
    });
    fireEvent.change(screen.getByLabelText("逐条测试结果（与命令一一对应）"), {
      target: { value: "12 passed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "追加回执" }));

    expect(
      await screen.findByText("测试命令与测试结果必须逐条对应"),
    ).toBeTruthy();
    expect(api.gameContentDeliveryCreate).not.toHaveBeenCalled();
  });

  // ── 核验与取消前置校验（GameHandoffSection.tsx:363-370、406-408）──

  it("核验：说明为空时拦截，不调用核验 IPC", async () => {
    const delivered = handoff({
      status: "delivered",
      reportCount: 1,
      latestReportId: "r1",
      latestReportResult: "completed",
    });
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([delivered], [report()]),
    );
    render(<GameHandoffSection {...baseProps} />);

    await screen.findByTestId("handoff-verify-form");
    fireEvent.click(screen.getByRole("button", { name: "提交核验" }));

    expect(await screen.findByText("核验说明不能为空")).toBeTruthy();
    expect(api.gameContentDeliveryVerify).not.toHaveBeenCalled();
  });

  it("核验：核验人为空时拦截，不调用核验 IPC", async () => {
    const delivered = handoff({
      status: "delivered",
      reportCount: 1,
      latestReportId: "r1",
      latestReportResult: "completed",
    });
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([delivered], [report()]),
    );
    render(<GameHandoffSection {...baseProps} />);

    await screen.findByTestId("handoff-verify-form");
    fireEvent.change(screen.getByLabelText("核验说明 *"), {
      target: { value: "复跑通过" },
    });
    fireEvent.change(screen.getByLabelText("核验人 *"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交核验" }));

    expect(await screen.findByText("核验人不能为空")).toBeTruthy();
    expect(api.gameContentDeliveryVerify).not.toHaveBeenCalled();
  });

  it("取消：取消原因为空时拦截，不调用取消 IPC", async () => {
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /取消该交接包/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认取消" }));

    expect(await screen.findByText("取消原因不能为空")).toBeTruthy();
    expect(api.gameContentHandoffCancel).not.toHaveBeenCalled();
  });

  // ── IPC reject：错误渲染、busy 复位、草稿保留（274-276、352-354、396-398、424-426）─

  it("创建 IPC reject：错误提示渲染、按钮恢复可用、草稿未清空", async () => {
    api.gameContentHandoffCreate.mockRejectedValue(
      new Error("交接创建失败：后端不可用"),
    );
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /新建交接包/ }));
    await screen.findByTestId("handoff-create-form");
    fireEvent.change(screen.getByLabelText("交接摘要 *"), {
      target: { value: "把闪避动作交给执行 Agent" },
    });
    fireEvent.change(screen.getByLabelText("验收标准 *（每行一条）"), {
      target: { value: "闪避可打断受击硬直" },
    });
    const submitButton = screen.getByRole("button", { name: "创建交接包" });
    fireEvent.click(submitButton);

    expect(await screen.findByText(/交接创建失败/)).toBeTruthy();
    expect(api.gameContentHandoffCreate).toHaveBeenCalledTimes(1);
    // 失败路径不触发刷新概览
    expect(api.gameContentHandoffOverview).toHaveBeenCalledTimes(1);
    await waitFor(
      () => expect((submitButton as HTMLButtonElement).disabled).toBe(false),
    );
    expect(
      (screen.getByLabelText("交接摘要 *") as HTMLTextAreaElement).value,
    ).toBe("把闪避动作交给执行 Agent");
  });

  it("回执 IPC reject：错误提示渲染、按钮恢复可用、草稿未清空", async () => {
    api.gameContentDeliveryCreate.mockRejectedValue(
      new Error("回执提交失败：后端不可用"),
    );
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /提交回执/ }));
    await screen.findByTestId("handoff-delivery-form");
    fireEvent.change(screen.getByLabelText("回执摘要 *"), {
      target: { value: "回执草稿：闪避已接入" },
    });
    const submitButton = screen.getByRole("button", { name: "追加回执" });
    fireEvent.click(submitButton);

    expect(await screen.findByText(/回执提交失败/)).toBeTruthy();
    expect(api.gameContentDeliveryCreate).toHaveBeenCalledTimes(1);
    expect(api.gameContentHandoffOverview).toHaveBeenCalledTimes(1);
    await waitFor(
      () => expect((submitButton as HTMLButtonElement).disabled).toBe(false),
    );
    expect(
      (screen.getByLabelText("回执摘要 *") as HTMLTextAreaElement).value,
    ).toBe("回执草稿：闪避已接入");
  });

  it("核验 IPC reject：错误提示渲染、按钮恢复可用、草稿未清空", async () => {
    api.gameContentDeliveryVerify.mockRejectedValue(
      new Error("核验提交失败：后端不可用"),
    );
    const delivered = handoff({
      status: "delivered",
      reportCount: 1,
      latestReportId: "r1",
      latestReportResult: "completed",
    });
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([delivered], [report()]),
    );
    render(<GameHandoffSection {...baseProps} />);

    await screen.findByTestId("handoff-verify-form");
    fireEvent.change(screen.getByLabelText("核验说明 *"), {
      target: { value: "核验草稿：复跑通过" },
    });
    const submitButton = screen.getByRole("button", { name: "提交核验" });
    fireEvent.click(submitButton);

    expect(await screen.findByText(/核验提交失败/)).toBeTruthy();
    expect(api.gameContentDeliveryVerify).toHaveBeenCalledTimes(1);
    expect(api.gameContentHandoffOverview).toHaveBeenCalledTimes(1);
    await waitFor(
      () => expect((submitButton as HTMLButtonElement).disabled).toBe(false),
    );
    expect(
      (screen.getByLabelText("核验说明 *") as HTMLTextAreaElement).value,
    ).toBe("核验草稿：复跑通过");
  });

  it("取消 IPC reject：错误提示渲染、按钮恢复可用、原因草稿未清空", async () => {
    api.gameContentHandoffCancel.mockRejectedValue(
      new Error("取消交接失败：后端不可用"),
    );
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /取消该交接包/ }));
    fireEvent.change(screen.getByLabelText("取消原因 *"), {
      target: { value: "取消草稿：需求改人工" },
    });
    const submitButton = screen.getByRole("button", { name: "确认取消" });
    fireEvent.click(submitButton);

    expect(await screen.findByText(/取消交接失败/)).toBeTruthy();
    expect(api.gameContentHandoffCancel).toHaveBeenCalledTimes(1);
    expect(api.gameContentHandoffOverview).toHaveBeenCalledTimes(1);
    await waitFor(
      () => expect((submitButton as HTMLButtonElement).disabled).toBe(false),
    );
    expect(
      (screen.getByLabelText("取消原因 *") as HTMLTextAreaElement).value,
    ).toBe("取消草稿：需求改人工");
  });

  // ── 草稿生命周期（218-225、281-300、526-532）─────────────────────

  it("新建表单取消后重新打开，字段回到默认值", async () => {
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /新建交接包/ }));
    await screen.findByTestId("handoff-create-form");
    fireEvent.change(screen.getByLabelText("交接摘要 *"), {
      target: { value: "临时摘要" },
    });
    fireEvent.change(screen.getByLabelText("验收标准 *（每行一条）"), {
      target: { value: "临时标准" },
    });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("handoff-create-form")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: /新建交接包/ }));
    await screen.findByTestId("handoff-create-form");
    expect(
      (screen.getByLabelText("交接摘要 *") as HTMLTextAreaElement).value,
    ).toBe("");
    expect(
      (screen.getByLabelText("验收标准 *（每行一条）") as HTMLTextAreaElement)
        .value,
    ).toBe("");
  });

  it("回执表单填草稿后切换到另一条交接，草稿不残留", async () => {
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([
        handoff({ id: "h1", summary: "第一条交接" }),
        handoff({ id: "h2", summary: "第二条交接" }),
      ]),
    );
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /提交回执/ }));
    await screen.findByTestId("handoff-delivery-form");
    fireEvent.change(screen.getByLabelText("回执摘要 *"), {
      target: { value: "h1 回执草稿" },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: /第二条交接/ }),
    );
    expect(screen.queryByTestId("handoff-delivery-form")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /提交回执/ }));
    await screen.findByTestId("handoff-delivery-form");
    expect(
      (screen.getByLabelText("回执摘要 *") as HTMLTextAreaElement).value,
    ).toBe("");
  });

  it("回执草稿打开后再打开新建交接，回执表单被互斥关闭", async () => {
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /提交回执/ }));
    await screen.findByTestId("handoff-delivery-form");
    fireEvent.change(screen.getByLabelText("回执摘要 *"), {
      target: { value: "回执草稿：闪避已接入" },
    });

    fireEvent.click(screen.getByRole("button", { name: /新建交接包/ }));
    expect(screen.queryByTestId("handoff-delivery-form")).toBeNull();
    expect(await screen.findByTestId("handoff-create-form")).toBeTruthy();
  });

  // ── 成功后概览只多刷新一次（268-273、347-351、389-395、418-423）──

  it("创建成功后概览共调用两次，创建表单关闭并出现通知", async () => {
    api.gameContentHandoffCreate.mockResolvedValue(handoff());
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /新建交接包/ }));
    await screen.findByTestId("handoff-create-form");
    fireEvent.change(screen.getByLabelText("交接摘要 *"), {
      target: { value: "把闪避动作交给执行 Agent" },
    });
    fireEvent.change(screen.getByLabelText("验收标准 *（每行一条）"), {
      target: { value: "闪避可打断受击硬直" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "创建交接包" }));

    await waitFor(() =>
      expect(api.gameContentHandoffCreate).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(api.gameContentHandoffOverview).toHaveBeenCalledTimes(2),
    );
    expect(screen.queryByTestId("handoff-create-form")).toBeNull();
    expect(await screen.findByText(/交接包已创建/)).toBeTruthy();
  });

  it("回执成功后概览共调用两次，回执表单关闭并出现通知", async () => {
    api.gameContentDeliveryCreate.mockResolvedValue(null);
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /提交回执/ }));
    await screen.findByTestId("handoff-delivery-form");
    fireEvent.change(screen.getByLabelText("回执摘要 *"), {
      target: { value: "闪避动作已接入" },
    });
    fireEvent.change(screen.getByLabelText("测试命令（每行一条）"), {
      target: { value: "npm run test:dodge" },
    });
    fireEvent.change(screen.getByLabelText("逐条测试结果（与命令一一对应）"), {
      target: { value: "12 passed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "追加回执" }));

    await waitFor(() =>
      expect(api.gameContentDeliveryCreate).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(api.gameContentHandoffOverview).toHaveBeenCalledTimes(2),
    );
    expect(screen.queryByTestId("handoff-delivery-form")).toBeNull();
    expect(await screen.findByText(/回执已追加/)).toBeTruthy();
  });

  it("核验成功后概览共调用两次，核验表单关闭并出现通知", async () => {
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
    const delivered = handoff({
      status: "delivered",
      reportCount: 1,
      latestReportId: "r1",
      latestReportResult: "completed",
    });
    // 第二次刷新返回已核验回执（带 verificationId），核验入口随之隐藏
    api.gameContentHandoffOverview.mockImplementation(async () => {
      if (api.gameContentHandoffOverview.mock.calls.length === 1) {
        return overview([delivered], [report()]);
      }
      return overview([
        delivered,
      ], [
        report({
          verificationId: "v1",
          verificationOutcome: "verified",
          verifiedBy: "验收人",
          verificationNote: "复跑通过",
        }),
      ]);
    });
    render(<GameHandoffSection {...baseProps} />);

    await screen.findByTestId("handoff-verify-form");
    fireEvent.change(screen.getByLabelText("核验说明 *"), {
      target: { value: "复跑通过" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交核验" }));

    await waitFor(() =>
      expect(api.gameContentDeliveryVerify).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(api.gameContentHandoffOverview).toHaveBeenCalledTimes(2),
    );
    expect(screen.queryByTestId("handoff-verify-form")).toBeNull();
    expect(await screen.findByText(/回执已核验通过/)).toBeTruthy();
  });

  it("取消成功后概览共调用两次，取消弹层关闭并出现通知", async () => {
    api.gameContentHandoffCancel.mockResolvedValue(
      handoff({ status: "cancelled" }),
    );
    api.gameContentHandoffOverview.mockResolvedValue(overview([handoff()]));
    render(<GameHandoffSection {...baseProps} />);

    fireEvent.click(await screen.findByRole("button", { name: /取消该交接包/ }));
    fireEvent.change(screen.getByLabelText("取消原因 *"), {
      target: { value: "需求改由人工完成" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认取消" }));

    await waitFor(() =>
      expect(api.gameContentHandoffCancel).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(api.gameContentHandoffOverview).toHaveBeenCalledTimes(2),
    );
    expect(screen.queryByLabelText("取消原因 *")).toBeNull();
    expect(
      await screen.findByRole("button", { name: /取消该交接包/ }),
    ).toBeTruthy();
    expect(await screen.findByText(/交接包已取消/)).toBeTruthy();
  });

  // ── ReportList / DetailSummary 关键条件分支 ────────────────────────

  it("回执列表：空完成项/变更/证据/风险/偏差/回滚整块不渲染，未验证范围空态显示未填写", async () => {
    const sparse = report({
      id: "r-sparse",
      completedItems: [],
      changedFiles: [],
      commitRefs: [],
      testCommands: [],
      testResults: [],
      evidence: [],
      deviations: "",
      risks: "",
      rollbackPlan: "",
      unverifiedScope: "",
      verificationOutcome: null,
      verificationId: null,
    });
    const delivered = handoff({
      status: "delivered",
      reportCount: 1,
      latestReportId: "r-sparse",
    });
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([delivered], [sparse]),
    );
    render(<GameHandoffSection {...baseProps} />);

    expect(await screen.findByText("待独立核验")).toBeTruthy();
    expect(screen.queryByText(/完成：/)).toBeNull();
    expect(screen.queryByText(/变更：/)).toBeNull();
    expect(screen.queryByText(/证据：/)).toBeNull();
    expect(screen.queryByText(/剩余风险：/)).toBeNull();
    expect(screen.queryByText(/回滚：/)).toBeNull();
    expect(screen.queryByText(/偏差：/)).toBeNull();
    expect(screen.getByText(/未填写/)).toBeTruthy();
  });

  it("回执列表：已核验回执渲染核验人与结论脚注", async () => {
    const verified = report({
      verificationOutcome: "verified",
      verificationId: "v1",
      verifiedBy: "验收人",
      verificationNote: "复跑通过",
      verifiedAt: "2026-11-28T10:30:00+08:00",
    });
    const delivered = handoff({ status: "delivered", reportCount: 1 });
    api.gameContentHandoffOverview.mockResolvedValue(
      overview([delivered], [verified]),
    );
    render(<GameHandoffSection {...baseProps} />);

    expect(await screen.findByText("验收人 · 核验通过")).toBeTruthy();
    expect(screen.getByText("复跑通过")).toBeTruthy();
  });

  it("详情摘要：任务删除警告、快照不可读与未授权引用空态分别渲染", async () => {
    const deleted = handoff({
      taskItemExists: false,
      contextSnapshot: null as never,
    });
    api.gameContentHandoffOverview.mockResolvedValue(overview([deleted]));
    render(<GameHandoffSection {...baseProps} />);

    expect(await screen.findByText(/交接任务已被删除/)).toBeTruthy();
    expect(screen.getByText("上下文快照不可读。")).toBeTruthy();
    expect(screen.getByText("未授权任何工程引用。")).toBeTruthy();
  });
});
