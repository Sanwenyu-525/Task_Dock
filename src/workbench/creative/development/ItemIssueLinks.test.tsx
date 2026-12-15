/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../../../lib/bridge";
import type { ItemIssueLink } from "../../../lib/developmentLifecycleTrace";

const trace = vi.hoisted(() => ({
  queryItemIssueLinks: vi.fn(),
  linkLifecycleObjects: vi.fn(),
  unlinkLifecycleObjects: vi.fn(),
}));
const lifecycle = vi.hoisted(() => ({ queryLifecycleItems: vi.fn() }));

vi.mock("../../../lib/developmentLifecycleTrace", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/developmentLifecycleTrace")>(),
  queryItemIssueLinks: trace.queryItemIssueLinks,
  linkLifecycleObjects: trace.linkLifecycleObjects,
  unlinkLifecycleObjects: trace.unlinkLifecycleObjects,
}));
vi.mock("../../../lib/developmentLifecycle", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: lifecycle.queryLifecycleItems,
}));

import ItemIssueLinks from "./ItemIssueLinks";

function item(patch: Partial<WorkspaceItem> = {}): WorkspaceItem {
  return {
    id: "it1", projectId: "p", parentId: null, title: "悬浮预览", stage: "前端", status: "doing",
    sortOrder: 0, metadataJson: "{}", createdAt: "2026-12-05T01:00:00Z", updatedAt: "2026-12-05T08:00:00Z",
    revision: 2, ...patch,
  };
}

function issueRow(patch: Record<string, unknown> = {}) {
  return {
    ref: { workspaceProjectId: "p", kind: "issue", id: "i1", planningProjectId: "current" },
    displayKind: "bug", title: "预览抖动", nativeStatus: { namespace: "issue", value: "open", label: "待处理" },
    priority: null, nativeRevision: 3, dueAt: null, archived: false, actions: [],
    source: { domain: "collab", observedAt: "2026-12-05T00:00:00Z" }, assignee: null,
    updatedAt: "2026-12-05T00:00:00Z", planningProjectTitle: "当前计划", ...patch,
  };
}

function linkRow(patch: Partial<ItemIssueLink> = {}): ItemIssueLink {
  return {
    linkId: "l1", issueId: "i1", issueKind: "bug", title: "预览抖动", status: "open",
    issueRevision: 3, relation: "tracked_by", createdAt: "2026-12-05T08:10:00Z", ...patch,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  trace.queryItemIssueLinks.mockResolvedValue({ links: [], truncated: false });
  lifecycle.queryLifecycleItems.mockResolvedValue({
    workspaceProjectId: "p", plans: [], items: [issueRow()],
    coverage: { state: "complete", loaded: 1, total: 1, truncated: false, observedAt: "2026-12-05T00:00:00Z" },
    counts: [], nextCursor: null, readOnly: false,
  });
  trace.linkLifecycleObjects.mockResolvedValue({ link: { id: "l1" }, replayed: false, changed: true });
  trace.unlinkLifecycleObjects.mockResolvedValue({ link: { id: "l1" }, replayed: false, changed: true });
});
afterEach(cleanup);

const base = { workspaceProjectId: "p", item: item(), archived: false, onNotice: vi.fn() };

describe("事项关联需求与 Bug", () => {
  it("没有关联时说明定位，并可用需求侧 revision 建立 tracked_by 关系", async () => {
    const user = userEvent.setup();
    render(<ItemIssueLinks {...base} />);
    const region = await screen.findByLabelText("关联需求与 Bug");
    await waitFor(() => expect(region.textContent).toContain("还没有关联"));
    await user.click(within(region).getByRole("button", { name: "关联需求或 Bug" }));
    await waitFor(() => expect(lifecycle.queryLifecycleItems).toHaveBeenCalledWith({
      workspaceProjectId: "p", planScope: "history", limit: 100,
    }));
    await user.click(within(region).getByRole("button", { name: "建立关联" }));
    // 未选择目标时不得发起写入。
    expect(trace.linkLifecycleObjects).not.toHaveBeenCalled();
    await user.click(within(region).getByLabelText("选择关联的需求或 Bug"));
    await user.click(await screen.findByRole("option", { name: /Bug · 预览抖动/ }));
    await user.click(within(region).getByRole("button", { name: "建立关联" }));
    await waitFor(() => expect(trace.linkLifecycleObjects).toHaveBeenCalledTimes(1));
    expect(trace.linkLifecycleObjects).toHaveBeenCalledWith(expect.objectContaining({
      workspaceProjectId: "p", issueId: "i1", targetKind: "item", targetId: "it1",
      relation: "tracked_by", expectedIssueRevision: 3, expectedTargetRevision: "2026-12-05T08:00:00Z",
    }));
    await waitFor(() => expect(base.onNotice).toHaveBeenCalled());
  });

  it("已有关联时显示类型、状态，并按关系行的 revision 解除", async () => {
    trace.queryItemIssueLinks.mockResolvedValue({ links: [linkRow()], truncated: false });
    const user = userEvent.setup();
    render(<ItemIssueLinks {...base} />);
    const region = await screen.findByLabelText("关联需求与 Bug");
    expect(within(region).getByText("Bug")).toBeTruthy();
    expect(within(region).getByText("预览抖动")).toBeTruthy();
    expect(within(region).getByText("待处理")).toBeTruthy();
    await user.click(within(region).getByRole("button", { name: "解除与「预览抖动」的关联" }));
    await waitFor(() => expect(trace.unlinkLifecycleObjects).toHaveBeenCalledWith(expect.objectContaining({
      workspaceProjectId: "p", linkId: "l1", expectedIssueRevision: 3,
    })));
  });

  it("读取失败时给出原因与重试，不用空列表冒充没有关联", async () => {
    trace.queryItemIssueLinks.mockRejectedValueOnce(new Error("数据库忙"));
    const user = userEvent.setup();
    render(<ItemIssueLinks {...base} />);
    const region = await screen.findByLabelText("关联需求与 Bug");
    await waitFor(() => expect(region.textContent).toContain("数据库忙"));
    expect(region.textContent).not.toContain("还没有关联");
    trace.queryItemIssueLinks.mockResolvedValue({ links: [linkRow()], truncated: false });
    await user.click(within(region).getByRole("button", { name: /重试/ }));
    await waitFor(() => expect(within(region).getByText("预览抖动")).toBeTruthy());
  });

  it("项目归档后关联与解除都不可点，并说明原因", async () => {
    trace.queryItemIssueLinks.mockResolvedValue({ links: [linkRow()], truncated: false });
    render(<ItemIssueLinks {...base} archived />);
    const region = await screen.findByLabelText("关联需求与 Bug");
    expect((within(region).getByRole("button", { name: "关联需求或 Bug" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(region).getByRole("button", { name: "解除与「预览抖动」的关联" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("关联数量截断时明确只显示最近 50 条", async () => {
    trace.queryItemIssueLinks.mockResolvedValue({ links: [linkRow()], truncated: true });
    render(<ItemIssueLinks {...base} />);
    const region = await screen.findByLabelText("关联需求与 Bug");
    await waitFor(() => expect(region.textContent).toContain("只显示最近 50 条"));
  });
});