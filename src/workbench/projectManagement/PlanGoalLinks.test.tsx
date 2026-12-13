// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PlanGoalLinks from "./PlanGoalLinks";
import { projectHubPlanGoalsSet, type ProjectHubGoal } from "../../lib/bridge";

vi.mock("../../lib/bridge", () => ({ projectHubPlanGoalsSet: vi.fn() }));

afterEach(cleanup);

const write = vi.mocked(projectHubPlanGoalsSet);
const goals = [
  { id: "one", title: "目标一", priority: "P1", status: "active" },
  { id: "two", title: "目标二", priority: "P2", status: "active" },
] as ProjectHubGoal[];
const notice = vi.fn();
const refresh = vi.fn(async () => {});
const view = (selectedIds: string[] | undefined) => (
  <PlanGoalLinks projectId="project" planId="plan" goals={goals} selectedIds={selectedIds}
    readOnly={false} onNotice={notice} onChanged={refresh} />
);
const begin = () => screen.getByRole("button", { name: "编辑关联" });
const save = () => screen.getByRole("button", { name: "保存关联" });

describe("计划关联目标的保存基线", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    write.mockReset();
  });

  it("缺失的快照不可写，已读取的空集合可以作为真实基线", async () => {
    write.mockResolvedValueOnce(["two"]);
    const { rerender } = render(view(undefined));
    expect((begin() as HTMLButtonElement).disabled).toBe(true);
    expect(write).not.toHaveBeenCalled();
    rerender(view([]));
    fireEvent.click(begin());
    fireEvent.click(screen.getByRole("checkbox", { name: "关联目标：目标二" }));
    fireEvent.click(save());
    expect(write).toHaveBeenCalledWith("project", "plan", [], ["two"]);
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  it("后台刷新不重置编辑基线，冲突保留草稿且刷新不自动重试", async () => {
    write.mockRejectedValueOnce({ code: "CONFLICT", message: "关联已被修改" });
    const { rerender } = render(view(["one"]));
    fireEvent.click(begin());
    fireEvent.click(screen.getByRole("checkbox", { name: "关联目标：目标一" }));
    rerender(view(["two"]));
    fireEvent.click(save());
    expect(write).toHaveBeenCalledWith("project", "plan", ["one"], []);
    expect((await screen.findByRole("alert")).textContent).toContain("关联已被修改");
    expect((screen.getByRole("checkbox", { name: "关联目标：目标一" }) as HTMLInputElement).checked).toBe(false);
    const current = within(screen.getByRole("list", { name: "当前关联目标" }));
    expect(current.getByText("目标二")).toBeTruthy();
    expect(current.queryByText("目标一")).not.toBeTruthy();
    expect((save() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "刷新当前关联" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(write).toHaveBeenCalledOnce();
    expect((save() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(begin());
    expect((screen.getByRole("checkbox", { name: "关联目标：目标二" }) as HTMLInputElement).checked).toBe(true);
  });
});
