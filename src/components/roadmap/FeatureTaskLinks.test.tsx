// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
  listFeatureTaskLinks: vi.fn(), listTaskFeatureLinks: vi.fn(), addFeatureTaskLink: vi.fn(), removeFeatureTaskLink: vi.fn(),
  projectHubGetProject: vi.fn(), fetchTask: vi.fn(), workspaceProjectList: vi.fn(), openPlanningFeature: vi.fn(), openContext: vi.fn(),
}));
vi.mock("../../lib/featureTaskLinks", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/featureTaskLinks")>(),
  listFeatureTaskLinks: io.listFeatureTaskLinks, listTaskFeatureLinks: io.listTaskFeatureLinks,
  addFeatureTaskLink: io.addFeatureTaskLink, removeFeatureTaskLink: io.removeFeatureTaskLink,
}));
vi.mock("../../lib/bridge", () => ({
  projectHubGetProject: io.projectHubGetProject, fetchTask: io.fetchTask, workspaceProjectList: io.workspaceProjectList,
  PLANNING_FEATURE_STATUS_LABELS: { planned: "已规划" },
}));
vi.mock("../../store/useUiStore", () => ({
  useUiStore: (select: (state: { openContext: typeof io.openContext }) => unknown) => select({ openContext: io.openContext }),
}));
vi.mock("../../workspace/featureTaskNavigation", () => ({ openPlanningFeature: io.openPlanningFeature }));

import { FeatureTaskLinks } from "./FeatureTaskLinks";
import { TaskFeatureLinks } from "../context/TaskFeatureLinks";
import ProjectTaskLinksPanel from "../../workbench/ProjectTaskLinksPanel";
import { ProjectContextProvider } from "../../workbench/ProjectContext";
import type { FeatureTaskRelation } from "../../lib/featureTaskLinks";

const a = { workspaceProjectId: "root-a", planId: "plan-a", featureId: "feature-a", readOnly: false };
const b = { workspaceProjectId: "root-b", planId: "plan-b", featureId: "feature-b", readOnly: false };
const forward = (relation: FeatureTaskRelation = "implements", title = "研发任务 A") => ({
  id: relation, workspace_project_id: "root-a", feature_id: "feature-a", task_id: "task-a",
  relation, task_title: title, task_status: "pending", task_priority: 2, task_due_at: "2026-12-08",
});
const reverse = {
  id: "reverse", workspace_project_id: "root-a", feature_id: "feat-inactive", task_id: "task-a",
  relation: "tests", feature_title: "验收功能", feature_status: "planned",
  feature_priority: "P0", project_id: "plan-inactive", project_name: "历史计划",
};
const task = { id: "task-a", title: "研发任务 A", status: "pending", priority: 2, dueAt: null };
const planOnly = { id: "plan-only", title: "仅计划归属", status: "pending", priority: 3, dueAt: null };
const promise = <T,>() => {
  let resolve!: (value: T) => void;
  const value = new Promise<T>((callback) => { resolve = callback; });
  return { value, resolve };
};

beforeEach(() => {
  vi.resetAllMocks();
  io.listFeatureTaskLinks.mockResolvedValue([]);
  io.listTaskFeatureLinks.mockResolvedValue([reverse]);
  io.projectHubGetProject.mockResolvedValue({ project: { id: "root-a", name: "项目 A" }, tasks: [task, planOnly, planOnly] });
  io.workspaceProjectList.mockResolvedValue({ projects: [{ id: "root-a", name: "项目 A" }, { id: "root-b", name: "项目 B" }] });
  io.fetchTask.mockResolvedValue(task);
  io.openPlanningFeature.mockResolvedValue(true);
});
afterEach(cleanup);

function typeChoice(label: string, text: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  fireEvent.click(screen.getByRole("option", { name: text }));
}

describe("P2 Feature → Task", () => {
  it("shows loading and retries a read error, then exposes the authoritative empty result", async () => {
    const first = promise<ReturnType<typeof forward>[]>();
    io.listFeatureTaskLinks.mockReturnValueOnce(first.value).mockRejectedValueOnce(new Error("库忙"));
    const view = render(<FeatureTaskLinks {...a} />);
    expect(screen.getByRole("status").textContent).toContain("正在读取");
    view.rerender(<FeatureTaskLinks {...b} />);
    expect((await screen.findByRole("alert")).textContent).toContain("库忙");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("暂无关联研发任务。")).toBeTruthy();
    await act(() => first.resolve([forward("implements", "旧项目")]));
    expect(screen.queryByText("旧项目")).toBeNull();
  });

  it("excludes duplicates in a picker that includes plan-only tasks, re-reads after writes, and navigates with root scope", async () => {
    io.listFeatureTaskLinks.mockResolvedValueOnce([]).mockResolvedValueOnce([forward("implements"), forward("tests"), forward("supports")]);
    io.addFeatureTaskLink.mockResolvedValue(forward("tests"));
    render(<FeatureTaskLinks {...a} />);
    await screen.findByText("暂无关联研发任务。");
    fireEvent.click(screen.getByRole("button", { name: "关联已有任务" }));
    await screen.findByRole("combobox", { name: "选择项目任务" });
    fireEvent.click(screen.getByRole("combobox", { name: "选择项目任务" }));
    expect(screen.getAllByRole("option", { name: "仅计划归属" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("option", { name: "仅计划归属" }));
    typeChoice("选择关系类型", "测试任务");
    fireEvent.click(screen.getByRole("button", { name: "确认关联" }));
    await waitFor(() => expect(io.addFeatureTaskLink).toHaveBeenCalledWith({
      workspaceProjectId: "root-a", featureId: "feature-a", taskId: "plan-only", relation: "tests",
    }));
    expect(await screen.findByText(/实现任务 · 待办/)).toBeTruthy();
    expect(screen.getByText(/测试任务 · 待办/)).toBeTruthy();
    expect(screen.getByText(/支持任务 · 待办/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "打开任务详情：研发任务 A" })).toHaveLength(3);
    fireEvent.click(screen.getAllByRole("button", { name: "打开任务详情：研发任务 A" })[0]);
    await waitFor(() => expect(io.openContext).toHaveBeenCalledWith(task, "root-a"));
  });

  it("keeps exact errors, confirms only selected relation removal, and hides writes when archived", async () => {
    io.listFeatureTaskLinks.mockResolvedValue([forward("supports")]);
    io.addFeatureTaskLink.mockRejectedValue(new Error("新增失败"));
    io.removeFeatureTaskLink.mockRejectedValue(new Error("解除失败"));
    const view = render(<FeatureTaskLinks {...a} />);
    await screen.findByText(/支持任务 · 待办/);
    fireEvent.click(screen.getByRole("button", { name: "关联已有任务" }));
    await screen.findByRole("combobox", { name: "选择项目任务" });
    typeChoice("选择项目任务", "研发任务 A");
    fireEvent.click(screen.getByRole("button", { name: "确认关联" }));
    expect((await within(screen.getByRole("dialog")).findByRole("alert")).textContent).toContain("新增失败");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "解除研发任务 A的支持任务关系" }));
    fireEvent.click(screen.getByRole("button", { name: "解除关系" }));
    expect((await within(screen.getByRole("dialog")).findByRole("alert")).textContent).toContain("解除失败");
    expect(io.removeFeatureTaskLink).toHaveBeenCalledWith({
      workspaceProjectId: "root-a", featureId: "feature-a", taskId: "task-a", relation: "supports",
    });
    view.rerender(<FeatureTaskLinks {...a} readOnly />);
    expect(screen.getByText("归档只读")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "关联已有任务" })).toBeNull();
  });

  it("only suggests linking project tasks when the project has no candidates", async () => {
    io.projectHubGetProject.mockResolvedValue({ project: { id: "root-a" }, tasks: [] });
    render(<FeatureTaskLinks {...a} />);
    fireEvent.click(screen.getByRole("button", { name: "关联已有任务" }));
    expect(await screen.findByText(/暂无可选任务/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "清空搜索" })).toBeNull();
    expect((screen.getByRole("button", { name: "确认关联" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps a duplicate task's number and project after filtering and clearing an empty search", async () => {
    const id = "acd8364e-20b2-4072-8432-5a6cbacea784";
    io.projectHubGetProject.mockResolvedValue({ project: { id: "root-a", name: "项目 A" }, tasks: [task, { ...task, id }] });
    render(<FeatureTaskLinks {...a} />);
    fireEvent.click(screen.getByRole("button", { name: "关联已有任务" }));
    const search = await screen.findByRole("textbox", { name: "搜索任务" });
    fireEvent.change(search, { target: { value: "无此任务" } });
    expect(screen.getByText(/没有匹配的任务/)).toBeTruthy();
    expect(screen.queryByText(/暂无可选任务/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(document.activeElement).toBe(search);
    expect((search as HTMLInputElement).value).toBe("");
    fireEvent.change(search, { target: { value: "#acd8364e" } });
    typeChoice("选择项目任务", "研发任务 A#acd8364e · 项目 A");
    expect(screen.getByText("已选 研发任务 A · #acd8364e · 项目 A")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认关联" }));
    await waitFor(() => expect(io.addFeatureTaskLink).toHaveBeenCalledWith({
      workspaceProjectId: "root-a", featureId: "feature-a", taskId: id, relation: "implements",
    }));
  });

  it("distinguishes same-name tasks when opening and confirming removal", async () => {
    io.listFeatureTaskLinks.mockResolvedValue([
      { ...forward("tests"), id: "link-1", task_id: "task-1" },
      { ...forward("tests"), id: "link-2", task_id: "task-2" },
    ]);
    io.fetchTask.mockResolvedValue({ ...task, id: "task-2" });
    render(<FeatureTaskLinks {...a} />);
    const second = await screen.findByRole("button", { name: "打开任务详情：研发任务 A · #task-2", description: "关联功能 · feature-a" });
    fireEvent.click(second);
    await waitFor(() => expect(io.fetchTask).toHaveBeenCalledWith("task-2"));
    fireEvent.click(screen.getByRole("button", { name: "解除研发任务 A · #task-2的测试任务关系", description: "关联功能 · feature-a" }));
    expect(screen.getByRole("dialog").textContent).toContain("研发任务 A · #task-2");
    expect(screen.getByRole("dialog").textContent).toContain("任务编号 task-2");
    expect(io.removeFeatureTaskLink).not.toHaveBeenCalled();
  });

  it("ignores an older task detail response after a newer same-feature task click", async () => {
    const old = promise<{ id: string }>();
    io.listFeatureTaskLinks.mockResolvedValue([
      { ...forward("tests", "慢任务"), id: "rel-old", task_id: "task-old" },
      { ...forward("supports", "快任务"), id: "rel-new", task_id: "task-new" },
    ]);
    io.fetchTask.mockReturnValueOnce(old.value).mockResolvedValueOnce({ id: "task-new" });
    render(<FeatureTaskLinks {...a} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开任务详情：慢任务" }));
    fireEvent.click(screen.getByRole("button", { name: "打开任务详情：快任务" }));
    await waitFor(() => expect(io.openContext).toHaveBeenCalledWith({ id: "task-new" }, a.workspaceProjectId));
    await act(() => { old.resolve({ id: "task-old" }); });
    expect(io.openContext).toHaveBeenCalledOnce();
  });

  it("isolates A→B→A and discards both a late A read and a late B write result", async () => {
    const oldRead = promise<ReturnType<typeof forward>[]>();
    const oldWrite = promise<ReturnType<typeof forward>>();
    io.listFeatureTaskLinks.mockReturnValueOnce(oldRead.value).mockResolvedValueOnce([]).mockResolvedValueOnce([forward("tests", "当前 A")]);
    io.addFeatureTaskLink.mockReturnValue(oldWrite.value);
    io.projectHubGetProject.mockResolvedValueOnce({ project: { id: "root-b" }, tasks: [task] });
    const view = render(<FeatureTaskLinks {...a} />);
    view.rerender(<FeatureTaskLinks {...b} />);
    await screen.findByText("暂无关联研发任务。");
    fireEvent.click(screen.getByRole("button", { name: "关联已有任务" }));
    await screen.findByRole("combobox", { name: "选择项目任务" });
    typeChoice("选择项目任务", "研发任务 A");
    fireEvent.click(screen.getByRole("button", { name: "确认关联" }));
    view.rerender(<FeatureTaskLinks {...a} />);
    await screen.findByText("当前 A");
    await act(() => { oldWrite.resolve(forward("supports", "迟到的写入")); oldRead.resolve([forward("implements", "迟到的读取")]); });
    expect(screen.queryByText(/迟到/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(io.listFeatureTaskLinks.mock.calls).toEqual([["root-a", "feature-a"], ["root-b", "feature-b"], ["root-a", "feature-a"]]);
  });
});

describe("P2 Task → Feature / source recovery", () => {
  it("does not query an unscoped global task until project choice, then navigates to the exact plan", async () => {
    render(<TaskFeatureLinks taskId="task-a" />);
    await screen.findByRole("combobox", { name: "选择关联功能项目" });
    expect(io.listTaskFeatureLinks).not.toHaveBeenCalled();
    typeChoice("选择关联功能项目", "项目 A");
    fireEvent.click(await screen.findByRole("button", { name: "打开功能详情：验收功能" }));
    await waitFor(() => expect(io.openPlanningFeature).toHaveBeenCalledWith({
      workspaceProjectId: "root-a", featureId: "feat-inactive", planId: "plan-inactive",
    }, undefined, undefined));
    expect(io.listTaskFeatureLinks).toHaveBeenCalledWith("root-a", "task-a");
    expect(screen.getByText(/历史计划 · 已规划 · P0 · 测试任务/)).toBeTruthy();
  });

  it("refreshes the host project list before switching to a newly listed root", async () => {
    const refresh = vi.fn().mockResolvedValue([{ id: "root-a", name: "项目 A" }]);
    const select = vi.fn().mockResolvedValue(true);
    io.openPlanningFeature.mockImplementation(async (target, selectRoot) => selectRoot(target.workspaceProjectId));
    render(<ProjectContextProvider value={{
      projectId: "root-other", selectedProject: null, projects: [], projectsLoading: false, projectsError: null,
      refreshProjects: refresh, selectProject: select,
    }}><TaskFeatureLinks taskId="task-a" /></ProjectContextProvider>);
    await screen.findByRole("combobox", { name: "选择关联功能项目" });
    typeChoice("选择关联功能项目", "项目 A");
    fireEvent.click(await screen.findByRole("button", { name: "打开功能详情：验收功能" }));
    await waitFor(() => expect(select).toHaveBeenCalledWith("root-a"));
    expect(refresh.mock.invocationCallOrder[0]).toBeLessThan(select.mock.invocationCallOrder[0]);
  });

  it("keeps a blocked unlink reversible and opens the blocker without automatic retry/deletion", async () => {
    const unlink = vi.fn().mockResolvedValue("failed");
    render(<ProjectTaskLinksPanel links={[{
      taskId: "task-a", projectId: "root-a", title: "研发任务 A", status: "pending",
      priority: 2, createdAt: "2026-12-04", dueAt: null,
    }]} picker={{
      query: "", status: "all", tasks: [], loading: false, error: null,
      setQuery: vi.fn(), setStatus: vi.fn(), reload: vi.fn(),
    } as never} workspaceProjectId="root-a" projectName="项目 A" status="ready" archived={false}
      subjectLabel="开发事项" error={null} actionError="此任务仍关联本项目的功能，且没有其他有效项目任务来源；请先解除对应功能关联"
      actionErrorCode="TASK_LINK_BLOCKED_BY_FEATURE"
      onAddLink={vi.fn()} onRemoveLink={unlink} />);
    fireEvent.click(screen.getByRole("button", { name: "解除关联" }));
    const confirmDialog = await screen.findByRole("dialog");
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "解除关联" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看阻塞的关联功能" }));
    fireEvent.click(await within(screen.getByRole("dialog")).findByRole("button", { name: "打开功能详情：验收功能" }));
    await waitFor(() => expect(io.openPlanningFeature).toHaveBeenCalled());
    expect(unlink).toHaveBeenCalledTimes(1);
    expect(io.removeFeatureTaskLink).not.toHaveBeenCalled();
  });
});

