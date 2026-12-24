/**
 * @vitest-environment jsdom
 */
//! 工作空间面板 · 项目速览（胶囊内的二级视图）核心链路：
//! 1. 进度、阶段、动态来自 `project_hub_get_project` 的真实快照，缺数据不编；
//! 2. 只有 `produced` 交付物进入「待我验收」，按钮由 `deliverableTransitions` 决定；
//! 3. 通过 / 驳回走 `project_hub_deliverable_transition`，成功后重读快照而不是就地猜状态；
//! 4. 驳回必须先写原因；失败按真实原因回报，不宣称成功。
//!
//! 目标/说明、任务、事项、风险等扩展数据的用例在 `WorkspaceLite.overview.test.tsx`。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const projectHubListProjects = vi.fn();
const projectHubGetProject = vi.fn();
const projectHubDeliverableTransition = vi.fn();
const workspaceItemList = vi.fn();
const workspaceItemSave = vi.fn();
const collabIssueList = vi.fn();
const collabEvidenceList = vi.fn();
const openProjectWorkspaceWindow = vi.fn();
const openWorkbench = vi.fn();

vi.mock("../../lib/bridge", () => ({
  projectHubListProjects: () => projectHubListProjects(),
  projectHubGetProject: (projectId: string) => projectHubGetProject(projectId),
  projectHubDeliverableTransition: (...args: unknown[]) =>
    projectHubDeliverableTransition(...args),
  workspaceItemList: (projectId: string) => workspaceItemList(projectId),
  workspaceItemSave: (input: unknown) => workspaceItemSave(input),
  openProjectWorkspaceWindow: (input?: { projectId?: string | null }) =>
    openProjectWorkspaceWindow(input),
}));
vi.mock("../../lib/collab", () => ({
  collabIssueList: (...args: unknown[]) => collabIssueList(...args),
  collabEvidenceList: (...args: unknown[]) => collabEvidenceList(...args),
}));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...args: unknown[]) => openWorkbench(...args),
}));

import WorkspaceLite from "./WorkspaceLite";
import { PROJECT, makeSnapshot } from "./WorkspaceLite.fixtures";

/** 从列表进入 p1 的速览。 */
async function openDetail() {
  render(<WorkspaceLite />);
  await waitFor(() => expect(screen.getByText("taskdock")).toBeTruthy());
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "查看「taskdock」的项目速览" }));
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "返回项目列表" })).toBeTruthy());
}

beforeEach(() => {
  cleanup();
  projectHubListProjects.mockReset().mockResolvedValue([PROJECT]);
  projectHubGetProject.mockReset().mockResolvedValue(makeSnapshot());
  projectHubDeliverableTransition.mockReset().mockResolvedValue({});
  workspaceItemList.mockReset().mockResolvedValue({ items: [] });
  workspaceItemSave.mockReset().mockResolvedValue({ item: {} });
  collabIssueList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
  collabEvidenceList.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  openProjectWorkspaceWindow.mockReset().mockResolvedValue({ opened: true, projectId: "p1", requestId: 1 });
  openWorkbench.mockReset().mockResolvedValue({ ok: true, status: "succeeded", error: null });
});

describe("WorkspaceLite · 项目速览", () => {
  it("从真实快照读进度、阶段与动态，不推算百分比", async () => {
    await openDetail();
    expect(projectHubGetProject).toHaveBeenCalledWith("p1");
    // 进度用后端计数：4 / 6（不是任务数组长度推出来的）
    expect(screen.getByText("4 / 6")).toBeTruthy();
    const bar = screen.getByRole("progressbar", { name: "任务进度" });
    expect(bar.getAttribute("aria-valuenow")).toBe("4");
    expect(bar.getAttribute("aria-valuemax")).toBe("6");
    // 阶段按 sortOrder 呈现，功能完成度来自真实计数
    expect(screen.getByText("基础框架")).toBeTruthy();
    expect(screen.getByText("功能 2/4")).toBeTruthy();
    expect(screen.getByText("功能 0/2")).toBeTruthy();
    // 动态只取真实事件
    expect(screen.getByText("提交交付物「胶囊面板 v2」")).toBeTruthy();
  });

  it("只有 produced 的交付物进入待我验收，且计数来自快照", async () => {
    await openDetail();
    const section = screen.getByRole("region", { name: "待我验收" });
    expect(within(section).getByText("胶囊面板 v2")).toBeTruthy();
    expect(within(section).queryByText("旧交付物")).toBeNull();
    expect(screen.getByText("待验收 1")).toBeTruthy();
  });

  it("通过验收：确认后带 revision 调命令，再重读快照", async () => {
    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "通过「胶囊面板 v2」的验收" }));
    });
    const dialog = screen.getByRole("alertdialog", { name: "通过「胶囊面板 v2」的验收？" });
    projectHubGetProject.mockClear();
    projectHubGetProject.mockResolvedValue(makeSnapshot({ deliverables: [] }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "通过" }));
    });
    expect(projectHubDeliverableTransition).toHaveBeenCalledWith("p1", "d1", "accept", 2, {});
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      "已通过「胶囊面板 v2」的验收",
    );
    // 权威状态以重读为准：验收后不就地猜测新状态；待验收区随之为空即隐藏
    await waitFor(() => expect(projectHubGetProject).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("region", { name: "待我验收" })).toBeNull());
  });

  it("驳回必须写原因：空原因时确认按钮禁用，填写后带 rejectReason 提交", async () => {
    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "驳回「胶囊面板 v2」的验收" }));
    });
    const dialog = screen.getByRole("alertdialog", { name: "驳回「胶囊面板 v2」的验收？" });
    const confirm = within(dialog).getByRole("button", { name: "驳回" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    const input = within(dialog).getByRole("textbox", { name: "驳回原因" }) as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: "证据不足" } });
    });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(projectHubDeliverableTransition).toHaveBeenCalledWith("p1", "d1", "reject", 2, {
      rejectReason: "证据不足",
    });
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      "已驳回「胶囊面板 v2」，等待重新提交",
    );
  });

  it("验收失败如实回报，不宣称已通过", async () => {
    projectHubDeliverableTransition.mockRejectedValueOnce(
      new Error("版本冲突：期望 revision 2，当前 3"),
    );
    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "通过「胶囊面板 v2」的验收" }));
    });
    const dialog = screen.getByRole("alertdialog", { name: "通过「胶囊面板 v2」的验收？" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "通过" }));
    });
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("验收没提交成功");
    expect(status.textContent).toContain("版本冲突");
    expect(status.textContent).not.toContain("已通过");
  });

  it("快照读取失败是失败态 + 重试，不显示假 0 进度", async () => {
    projectHubGetProject.mockRejectedValueOnce(new Error("boom"));
    await openDetail();
    expect(await screen.findByText("项目速览读取失败")).toBeTruthy();
    expect(screen.queryByText("0 / 0")).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("返回列表后不再请求快照，底栏仍能打开当前项目的工作空间", async () => {
    await openDetail();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "返回项目列表" }));
    });
    await waitFor(() => expect(screen.getByText("1 个项目")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "返回项目列表" })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "查看「taskdock」的项目速览" }));
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "返回项目列表" })).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /打开工作空间/ }));
    });
    expect(openProjectWorkspaceWindow).toHaveBeenCalledWith({ projectId: "p1" });
  });
});