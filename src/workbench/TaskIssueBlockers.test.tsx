// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lifecycleItem } from "./creative/development/lifecycle/lifecycleFixtures.testHelpers";
import type { LifecycleDetail } from "../lib/developmentLifecycle";
const api = vi.hoisted(() => ({ queryLifecycleObject: vi.fn() }));
vi.mock("../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../lib/developmentLifecycle")>(), queryLifecycleObject: api.queryLifecycleObject,
}));
import { TaskIssueBlockers } from "./TaskIssueBlockers";

function taskDetail(root = "root-a"): LifecycleDetail {
  return { item: { ...lifecycleItem("task", "task-a"), ref: { workspaceProjectId: root, kind: "task", id: "task-a", planningProjectId: null } },
    description: "", relationsTruncated: false, relations: [{ title: "同名 Bug", relation: "reverse:fixed_by",
      ref: { workspaceProjectId: root, kind: "issue", id: "exact-bug", planningProjectId: "archived-plan" } }] };
}
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);
describe("任务解绑的需求恢复", () => {
  it("按权威反向关系列出阻塞对象，带精确项目和归档计划引用打开，不自动解除", async () => {
    api.queryLifecycleObject.mockResolvedValue(taskDetail()); const onOpen = vi.fn();
    render(<TaskIssueBlockers workspaceProjectId="root-a" taskId="task-a" onOpen={onOpen} />);
    fireEvent.click(await screen.findByRole("button", { name: "同名 Bug" }));
    expect(api.queryLifecycleObject).toHaveBeenCalledWith({ workspaceProjectId: "root-a", kind: "task", id: "task-a", planningProjectId: null });
    expect(onOpen).toHaveBeenCalledWith({ workspaceProjectId: "root-a", kind: "issue", id: "exact-bug", planningProjectId: "archived-plan" });
  });
  it("错误不显示旧项目标题，重试重新读取当前任务", async () => {
    api.queryLifecycleObject.mockResolvedValueOnce(taskDetail("root-b")).mockResolvedValueOnce(taskDetail());
    render(<TaskIssueBlockers workspaceProjectId="root-a" taskId="task-a" />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "阻塞关系与当前项目不一致，请重新读取");
    expect(screen.queryByText("同名 Bug")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "刷新阻塞关系" }));
    expect(await screen.findByRole("button", { name: "同名 Bug" })).toHaveProperty("disabled", true);
  });
  it("切换项目后迟到请求不泄漏标题，截断和空范围保持可见", async () => {
    let resolve!: (value: LifecycleDetail) => void;
    api.queryLifecycleObject.mockImplementationOnce(() => new Promise<LifecycleDetail>((done) => { resolve = done; }))
      .mockResolvedValueOnce({ ...taskDetail("root-b"), relations: [], relationsTruncated: true });
    const { rerender } = render(<TaskIssueBlockers workspaceProjectId="root-a" taskId="task-a" />);
    rerender(<TaskIssueBlockers workspaceProjectId="root-b" taskId="task-a" />);
    await screen.findByText(/关联对象已截断/);
    await act(async () => { resolve(taskDetail()); });
    expect(screen.queryByText("同名 Bug")).toBeNull();
    expect(screen.getByText(/当前读取范围内没有阻塞/)).toBeTruthy();
  });
});
