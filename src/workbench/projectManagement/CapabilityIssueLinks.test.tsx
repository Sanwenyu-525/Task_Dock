/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectHubCapability } from "../../lib/bridge";
import type { LifecycleCapabilityIssueLink } from "../../lib/developmentLifecycleDelivery";

const delivery = vi.hoisted(() => ({ queryLifecycleCapabilityLinks: vi.fn() }));
const trace = vi.hoisted(() => ({
  linkLifecycleObjects: vi.fn(),
  unlinkLifecycleObjects: vi.fn(),
}));
const lifecycle = vi.hoisted(() => ({
  queryLifecycleItems: vi.fn(),
  previewCapabilityIssue: vi.fn(),
  createCapabilityIssue: vi.fn(),
}));
const bridge = vi.hoisted(() => ({ projectHubPlanList: vi.fn() }));

vi.mock("../../lib/developmentLifecycleDelivery", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/developmentLifecycleDelivery")>(),
  queryLifecycleCapabilityLinks: delivery.queryLifecycleCapabilityLinks,
}));
vi.mock("../../lib/developmentLifecycleTrace", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/developmentLifecycleTrace")>(),
  linkLifecycleObjects: trace.linkLifecycleObjects,
  unlinkLifecycleObjects: trace.unlinkLifecycleObjects,
}));
vi.mock("../../lib/developmentLifecycle", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/developmentLifecycle")>(),
  queryLifecycleItems: lifecycle.queryLifecycleItems,
  previewCapabilityIssue: lifecycle.previewCapabilityIssue,
  createCapabilityIssue: lifecycle.createCapabilityIssue,
}));
vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/bridge")>(),
  projectHubPlanList: bridge.projectHubPlanList,
}));

import CapabilityIssueLinks from "./CapabilityIssueLinks";

function capability(patch: Partial<ProjectHubCapability> = {}): ProjectHubCapability {
  return {
    id: "req1", capabilityId: "c1", name: "性能压测", category: "tool", description: "压测环境缺失",
    mastery: "unknown", necessity: "required", targetLevel: "proficient", assessmentLevel: null,
    status: "open", impact: "压测缺环境", alternative: "先用基准脚本", phaseId: null,
    resourceCount: 0, availableResourceCount: 0, verifiedResourceCount: 0, revision: 3, ...patch,
  };
}

function linkRow(patch: Partial<LifecycleCapabilityIssueLink> = {}): LifecycleCapabilityIssueLink {
  return {
    linkId: "l1", requirementId: "req1", capabilityName: "性能压测", requirementStatus: "open",
    requirementRevision: 3, issueId: "i1", issueKind: "feature", planningProjectId: "current",
    title: "补齐能力：性能压测", status: "open", issueRevision: 1, relation: "sourced_from",
    createdAt: "2026-12-16T08:00:00Z", ...patch,
  };
}

function requirementRow(patch: Record<string, unknown> = {}) {
  return {
    ref: { workspaceProjectId: "p", kind: "issue", id: "i2", planningProjectId: "current" },
    displayKind: "requirement", title: "压测脚本补齐", nativeStatus: { namespace: "issue", value: "open", label: "待处理" },
    priority: null, nativeRevision: 2, dueAt: null, archived: false, actions: [],
    source: { domain: "collab", observedAt: "2026-12-16T00:00:00Z" }, assignee: null,
    updatedAt: "2026-12-16T00:00:00Z", planningProjectTitle: "当前计划", ...patch,
  };
}

const baseProps = {
  projectId: "p",
  capability: capability(),
  readOnly: false,
  onNotice: vi.fn(),
  onOpenIssue: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  delivery.queryLifecycleCapabilityLinks.mockResolvedValue({ links: [], truncated: false });
  bridge.projectHubPlanList.mockResolvedValue([
    { id: "current", projectId: "p", name: "当前计划", isActive: true, archived: false },
  ]);
  lifecycle.queryLifecycleItems.mockResolvedValue({
    workspaceProjectId: "p", plans: [], items: [
      requirementRow(),
      requirementRow({
        ref: { workspaceProjectId: "p", kind: "issue", id: "bug1", planningProjectId: "current" },
        displayKind: "bug", title: "压测崩溃 Bug",
      }),
    ],
    coverage: { state: "complete", loaded: 2, total: 2, truncated: false, observedAt: "2026-12-16T00:00:00Z" },
    counts: [], nextCursor: null, readOnly: false,
  });
  lifecycle.previewCapabilityIssue.mockResolvedValue({
    workspaceProjectId: "p", planningProjectId: "current", inputDigest: "d", candidateDigest: "c",
    previewToken: "token-1", previewedAt: "2026-12-16T08:00:00Z", expiresAt: "2026-12-16T08:10:00Z",
    candidates: [],
    scope: { samePlanningProject: true, kind: "requirement", includeArchived: false, total: 0, scanned: 0, scanLimit: 200, candidateLimit: 10, truncated: false },
  });
  lifecycle.createCapabilityIssue.mockResolvedValue({
    issue: { id: "i9", projectId: "current", kind: "feature", title: "补齐能力：性能压测", revision: 1 },
    duplicateCandidates: [], idempotentReplay: false,
  });
  trace.linkLifecycleObjects.mockResolvedValue({ link: { id: "l1" }, replayed: false, changed: true });
  trace.unlinkLifecycleObjects.mockResolvedValue({ link: { id: "l1" }, replayed: false, changed: true });
});
afterEach(cleanup);

describe("能力需求 → 来源需求", () => {
  it("列出关联需求、可打开详情并按关系行 revision 解除关联", async () => {
    delivery.queryLifecycleCapabilityLinks.mockResolvedValue({ links: [linkRow()], truncated: false });
    const user = userEvent.setup();
    render(<CapabilityIssueLinks {...baseProps} />);
    const region = await screen.findByLabelText("来源需求");
    await waitFor(() => expect(within(region).getByText("补齐能力：性能压测")).toBeTruthy());
    expect(within(region).getByText("功能需求")).toBeTruthy();

    await user.click(within(region).getByRole("button", { name: "打开来源需求：补齐能力：性能压测" }));
    expect(baseProps.onOpenIssue).toHaveBeenCalledWith({
      workspaceProjectId: "p", kind: "issue", id: "i1", planningProjectId: "current",
    });

    await user.click(within(region).getByRole("button", { name: "解除与「补齐能力：性能压测」的来源关联" }));
    await waitFor(() => expect(trace.unlinkLifecycleObjects).toHaveBeenCalledWith(expect.objectContaining({
      workspaceProjectId: "p", linkId: "l1", expectedIssueRevision: 1,
    })));
    await waitFor(() => expect(baseProps.onNotice).toHaveBeenCalled());
  });

  it("转为研发需求：预填草稿、查重预览并创建后刷新来源需求", async () => {
    const user = userEvent.setup();
    render(<CapabilityIssueLinks {...baseProps} />);
    const region = await screen.findByLabelText("来源需求");
    await waitFor(() => expect(region.textContent).toContain("还没有来源需求"));
    await user.click(within(region).getByRole("button", { name: /转为研发需求/ }));
    await waitFor(() => expect(bridge.projectHubPlanList).toHaveBeenCalledWith("p"));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByDisplayValue("补齐能力：性能压测")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: /检查相似需求/ }));
    await waitFor(() => expect(lifecycle.previewCapabilityIssue).toHaveBeenCalledTimes(1));
    expect(lifecycle.previewCapabilityIssue.mock.calls[0][0]).toBe("p");
    expect(lifecycle.previewCapabilityIssue.mock.calls[0][1]).toBe("req1");
    expect(lifecycle.previewCapabilityIssue.mock.calls[0][2]).toBe("current");
    expect(lifecycle.previewCapabilityIssue.mock.calls[0][3]).toMatchObject({
      kind: "feature", title: "补齐能力：性能压测",
    });

    await user.click(await screen.findByRole("button", { name: "确认创建并关联能力需求" }));
    await waitFor(() => expect(lifecycle.createCapabilityIssue).toHaveBeenCalledTimes(1));
    expect(lifecycle.createCapabilityIssue.mock.calls[0].slice(0, 3)).toEqual(["p", "req1", "current"]);
    await waitFor(() => expect(delivery.queryLifecycleCapabilityLinks.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(baseProps.onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已转为研发需求"));
  });

  it("关联已有需求：跳过 Bug，用能力需求 revision 建立 sourced_from 关系", async () => {
    const user = userEvent.setup();
    render(<CapabilityIssueLinks {...baseProps} />);
    const region = await screen.findByLabelText("来源需求");
    await waitFor(() => expect(region.textContent).toContain("还没有来源需求"));
    await user.click(within(region).getByRole("button", { name: "关联已有需求" }));
    await waitFor(() => expect(lifecycle.queryLifecycleItems).toHaveBeenCalledWith({
      workspaceProjectId: "p", planScope: "history", limit: 100,
    }));
    await user.click(within(region).getByLabelText("选择作为来源的已有需求"));
    expect(await screen.findByRole("option", { name: "需求 · 压测脚本补齐" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /压测崩溃 Bug/ })).toBeNull();
    await user.click(screen.getByRole("option", { name: "需求 · 压测脚本补齐" }));
    await user.click(within(region).getByRole("button", { name: /建立关联/ }));
    await waitFor(() => expect(trace.linkLifecycleObjects).toHaveBeenCalledWith(expect.objectContaining({
      workspaceProjectId: "p", issueId: "i2", targetKind: "capability", targetId: "req1",
      relation: "sourced_from", expectedIssueRevision: 2, expectedTargetRevision: 3,
    })));
    await waitFor(() => expect(delivery.queryLifecycleCapabilityLinks.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("已解决的能力需求不提供转需求或新增关联，只保留历史来源与解除入口", async () => {
    delivery.queryLifecycleCapabilityLinks.mockResolvedValue({ links: [linkRow({ requirementStatus: "resolved" })], truncated: false });
    render(<CapabilityIssueLinks {...baseProps} capability={capability({ status: "resolved" })} />);
    const region = await screen.findByLabelText("来源需求");
    await waitFor(() => expect(within(region).getByText("补齐能力：性能压测")).toBeTruthy());
    expect(within(region).queryByRole("button", { name: /转为研发需求/ })).toBeNull();
    expect(within(region).queryByRole("button", { name: "关联已有需求" })).toBeNull();
    expect(within(region).getByRole("button", { name: "解除与「补齐能力：性能压测」的来源关联" })).toBeTruthy();
  });

  it("项目只读时隐藏全部写入口", async () => {
    delivery.queryLifecycleCapabilityLinks.mockResolvedValue({ links: [linkRow()], truncated: false });
    render(<CapabilityIssueLinks {...baseProps} readOnly />);
    const region = await screen.findByLabelText("来源需求");
    await waitFor(() => expect(within(region).getByText("补齐能力：性能压测")).toBeTruthy());
    expect(within(region).queryByRole("button", { name: /转为研发需求/ })).toBeNull();
    expect(within(region).queryByRole("button", { name: "关联已有需求" })).toBeNull();
    expect(within(region).queryByRole("button", { name: /解除与/ })).toBeNull();
  });

  it("读取失败时给出原因与重试，不用空列表冒充没有来源需求", async () => {
    delivery.queryLifecycleCapabilityLinks.mockRejectedValueOnce(new Error("数据库忙"));
    const user = userEvent.setup();
    render(<CapabilityIssueLinks {...baseProps} />);
    const region = await screen.findByLabelText("来源需求");
    await waitFor(() => expect(region.textContent).toContain("数据库忙"));
    expect(region.textContent).not.toContain("还没有来源需求");
    delivery.queryLifecycleCapabilityLinks.mockResolvedValue({ links: [linkRow()], truncated: false });
    await user.click(within(region).getByRole("button", { name: /重试/ }));
    await waitFor(() => expect(within(region).getByText("补齐能力：性能压测")).toBeTruthy());
  });
});