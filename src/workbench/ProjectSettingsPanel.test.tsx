/**
 * @vitest-environment jsdom
 */
//! 项目设置页：主区分组顺序、右辅助区只读/可写分层、未接入入口禁用、
//! 项目信息编辑的模块未保存守卫与写操作保留。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  workspaceProjectSave: vi.fn(),
  workspaceProjectSetStatus: vi.fn(),
  workspaceProjectDelete: vi.fn(),
  projectHubGetProject: vi.fn(),
  planningUpdateProjectRoot: vi.fn(),
}));

const picker = vi.hoisted(() => ({ pickFolder: vi.fn() }));

vi.mock("../lib/bridge", () => bridge);
vi.mock("../lib/filesWorkspace/folderPicker", () => picker);
vi.mock("../workspace/ProjectWorkspaceExtras", () => ({
  ProjectResourcesCard: () => <div data-testid="resources-stub" />,
}));

import { activeModuleGuard, dirtyModuleGuard } from "../lib/moduleGuard";
import type { DevProject, ProjectHubProjectSummary, WorkspaceProject } from "../lib/bridge";
import { WORKSPACE_PROFILES } from "../workspace/workspaceProfiles";
import ProjectSettingsPanel from "./ProjectSettingsPanel";

const STAMP = "2026-11-27T09:00:00+00:00";

function makeRootSnapshot(over: Partial<ProjectHubProjectSummary> = {}): ProjectHubProjectSummary {
  return {
    id: "p1",
    name: "小说 A",
    kind: "novel",
    status: "active",
    description: "一部长篇小说的设定稿",
    goal: "写完第一卷",
    targetDate: "2026-12-31",
    activePlanId: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    revision: 7,
    phaseCount: 0,
    taskCount: 0,
    completedTaskCount: 0,
    capabilityCount: 0,
    capabilityGapCount: 0,
    deliverableCount: 0,
    ...over,
  };
}

function makeProject(over: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return {
    id: "p1",
    name: "小说 A",
    kind: "novel",
    status: "active",
    rootPath: "D:\\Novel\\A",
    rootExists: true,
    devProjectId: null,
    devProjectExists: false,
    devProjectName: null,
    note: "初稿阶段",
    itemCount: 0,
    taskLinkCount: 0, revision: 7,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function makeDevProject(over: Partial<DevProject> = {}): DevProject {
  return {
    id: "dev-1",
    name: "Task Dock",
    rootPath: "D:\\Develop\\task_dock",
    note: "",
    exists: true,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function props(over: Partial<Parameters<typeof ProjectSettingsPanel>[0]> = {}) {
  return {
    project: makeProject(),
    archived: false,
    profile: WORKSPACE_PROFILES.novel,
    devProjects: [makeDevProject()],
    onNotice: vi.fn(),
    onProjectsChanged: vi.fn().mockResolvedValue([]),
    onSelectProject: vi.fn(),
    onRefreshDevProjects: vi.fn().mockResolvedValue(undefined),
    onReloadContext: vi.fn().mockResolvedValue(undefined),
    isCurrentProject: () => true,
    openFolder: vi.fn(),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  bridge.workspaceProjectSave.mockResolvedValue({ project: makeProject() });
  bridge.workspaceProjectSetStatus.mockResolvedValue(undefined);
  bridge.workspaceProjectDelete.mockResolvedValue(undefined);
  bridge.projectHubGetProject.mockResolvedValue({ project: makeRootSnapshot() });
  bridge.planningUpdateProjectRoot.mockResolvedValue({});
  picker.pickFolder.mockResolvedValue({ status: "cancelled" });
});

afterEach(cleanup);

describe("ProjectSettingsPanel · 分组与只读边界", () => {
  it("左主区按项目信息/目标/能力/仓库/资源分组，右辅助区承接只读说明与生命周期", () => {
    const { container } = render(<ProjectSettingsPanel {...props()} />);
    const root = container.querySelector(".ws-settings");
    expect(root).not.toBeNull();

    const columns = Array.from(root!.children);
    expect(columns).toHaveLength(2);
    expect(columns[0].className).toContain("ws-settings-main");
    expect(columns[1].className).toContain("ws-settings-aside");

    // 左主区只留项目自身的资料与能力；成员与数据安全移入右辅助区，避免右栏只剩两张卡悬空。
    const mainChildren = Array.from(columns[0].children);
    const mainSections = mainChildren.map((node) => node.className);
    expect(mainSections[0]).toContain("ws-settings-info");
    // 2026-12-01（ADR-0027）：项目根字段并入设置页，紧跟项目信息。
    expect(mainSections[1]).toContain("ws-settings-root");
    expect(mainSections[2]).toContain("ws-settings-cap");
    expect(mainSections[3]).toContain("ws-settings-repos");
    expect(mainChildren[4].getAttribute("data-testid")).toBe("resources-stub");

    const aside = Array.from(columns[1].children);
    expect(aside[1].className).toContain("ws-settings-workspace");
    expect(aside[1].getAttribute("data-mode")).toBe("readonly");
    expect(aside[2].className).toContain("ws-settings-members");
    expect(aside[2].getAttribute("data-mode")).toBe("readonly");
    expect(aside[3].className).toContain("ws-settings-security");
    expect(aside[3].getAttribute("data-mode")).toBe("readonly");
    expect(aside[4].className).toContain("ws-settings-danger");
    expect(aside[4].getAttribute("data-mode")).toBe("editable");

    // 只读说明与真实原因：没有项目级设置键，不渲染第二套开关。
    expect(screen.getByText(/暂不支持按项目单独设置/)).toBeTruthy();
    expect(within(aside[1] as HTMLElement).getByText("只读")).toBeTruthy();
    expect(within(aside[4] as HTMLElement).getByText("可写")).toBeTruthy();
  });

  it("未接入入口保持禁用并标注原因，不提供可点击的假按钮", () => {
    render(<ProjectSettingsPanel {...props()} />);

    const addRepo = screen.getByRole("button", { name: "添加仓库" }) as HTMLButtonElement;
    const worktree = screen.getByRole("button", { name: "管理 Worktree" }) as HTMLButtonElement;
    expect(addRepo.disabled).toBe(true);
    expect(worktree.disabled).toBe(true);
    expect(addRepo.getAttribute("data-tip")).toContain("未接入");
    expect(worktree.getAttribute("data-tip")).toContain("未接入");

    expect(screen.getByText(/此处不显示分支同步状态和 Worktree 清单/)).toBeTruthy();
  });

  it("归档项目禁用项目信息与目标资料编辑，但保留恢复与删除入口", async () => {
    const project = makeProject({ status: "archived" });
    render(<ProjectSettingsPanel {...props({ project, archived: true })} />);
    await screen.findByText("写完第一卷");

    expect((screen.getByRole("button", { name: "编辑" }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "编辑目标资料" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "恢复为进行中" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect((screen.getByRole("button", { name: "删除项目" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe("ProjectSettingsPanel · 编辑守卫与写操作", () => {
  it("设置的辅助操作使用 Ghost，选择目录保持次级，显式保存仍是主操作", async () => {
    const openFolder = vi.fn();
    const config = props({ openFolder });
    const { container } = render(<ProjectSettingsPanel {...config} />);
    const info = within(container.querySelector<HTMLElement>(".ws-settings-info")!);
    const goal = within(container.querySelector<HTMLElement>(".ws-settings-root")!);
    const open = info.getByRole("button", { name: "打开目录" });
    const edit = info.getByRole("button", { name: "编辑" });
    expect(open.classList.contains("ghost")).toBe(true);
    expect(edit.classList.contains("ghost")).toBe(true);
    fireEvent.click(open);
    expect(openFolder).toHaveBeenCalledWith(config.project.rootPath);

    fireEvent.click(edit);
    const choose = info.getByRole("button", { name: "选择目录" });
    expect(choose.className).toBe("ws-btn");
    expect(info.getByRole("button", { name: "保存" }).classList.contains("ws-btn-primary")).toBe(true);
    const cancel = info.getByRole("button", { name: "取消" });
    expect(cancel.classList.contains("ghost")).toBe(true);
    fireEvent.click(cancel);

    const editGoal = await goal.findByRole("button", { name: "编辑目标资料" });
    await waitFor(() => expect((editGoal as HTMLButtonElement).disabled).toBe(false));
    expect(editGoal.classList.contains("ghost")).toBe(true);
    fireEvent.click(editGoal);
    expect(goal.getByRole("button", { name: "保存目标资料" }).classList.contains("ws-btn-primary")).toBe(true);
    const cancelGoal = goal.getByRole("button", { name: "取消" });
    expect(cancelGoal.classList.contains("ghost")).toBe(true);
    fireEvent.click(cancelGoal);
    expect(bridge.workspaceProjectSave).not.toHaveBeenCalled();
    expect(bridge.planningUpdateProjectRoot).not.toHaveBeenCalled();
  });

  it("编辑字段与基线不同即 dirty；discard 恢复基线并退出编辑", async () => {
    render(<ProjectSettingsPanel {...props()} />);
    expect(dirtyModuleGuard()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const nameInput = screen.getByLabelText("项目名称");
    fireEvent.change(nameInput, { target: { value: "小说 A 改名" } });

    expect(dirtyModuleGuard()).not.toBeNull();
    expect(activeModuleGuard()?.label()).toBe("编辑项目信息");

    act(() => {
      activeModuleGuard()?.discard();
    });
    expect(dirtyModuleGuard()).toBeNull();
    expect(screen.queryByLabelText("项目名称")).toBeNull();
    expect(screen.getByText("小说 A")).toBeTruthy();

    // 重新编辑时字段已回到基线，而不是丢弃前的值。
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect((screen.getByLabelText("项目名称") as HTMLInputElement).value).toBe("小说 A");
  });

  it("保存仍走真实写接口，并等待项目列表与上下文刷新", async () => {
    const onProjectsChanged = vi.fn().mockResolvedValue([]);
    const onReloadContext = vi.fn().mockResolvedValue(undefined);
    render(
      <ProjectSettingsPanel
        {...props({ onProjectsChanged, onReloadContext })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("项目名称"), { target: { value: "小说 A 改名" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(bridge.workspaceProjectSave).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "p1", expectedProjectRevision: 7,
          name: "小说 A 改名",
          kind: "novel",
          rootPath: "D:\\Novel\\A",
        }),
      );
    });
    await waitFor(() => {
      expect(onProjectsChanged).toHaveBeenCalledTimes(1);
      expect(onReloadContext).toHaveBeenCalledTimes(1);
    });
  });

  it("归档切换仍调用状态写接口并提示结果", async () => {
    const onNotice = vi.fn();
    render(<ProjectSettingsPanel {...props({ onNotice })} />);

    fireEvent.click(screen.getByRole("button", { name: "归档项目" }));
    await waitFor(() => {
      expect(bridge.workspaceProjectSetStatus).toHaveBeenCalledWith("p1", "archived");
    });
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已归档"));
  });
});

describe("ProjectSettingsPanel · 项目目标资料", () => {
  it("展示目标/描述/目标日期，保存携带项目根 revision 并提示成功", async () => {
    bridge.projectHubGetProject.mockResolvedValueOnce({ project: makeRootSnapshot() })
      .mockResolvedValue({ project: makeRootSnapshot({ goal: "完成第一卷交付", revision: 8 }) });
    const onNotice = vi.fn();
    render(<ProjectSettingsPanel {...props({ onNotice })} />);
    await screen.findByText("写完第一卷");

    fireEvent.click(screen.getByRole("button", { name: "编辑目标资料" }));
    fireEvent.change(screen.getByLabelText("项目目标"), {
      target: { value: "完成第一卷交付" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存目标资料" }));

    await waitFor(() => {
      expect(bridge.planningUpdateProjectRoot).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({
          goal: "完成第一卷交付",
          expected_project_revision: 7,
        }),
      );
    });
    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("目标资料已保存"));
    });
  });

  it("保存失败时页内可见错误、草稿保留，不静默覆盖", async () => {
    bridge.planningUpdateProjectRoot.mockRejectedValueOnce(
      new Error("revision 冲突：项目根已被其他修改更新"),
    );
    const onNotice = vi.fn();
    render(<ProjectSettingsPanel {...props({ onNotice })} />);
    await screen.findByText("写完第一卷");

    fireEvent.click(screen.getByRole("button", { name: "编辑目标资料" }));
    const goalInput = screen.getByLabelText("项目目标") as HTMLTextAreaElement;
    fireEvent.change(goalInput, { target: { value: "改坏的目标草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "保存目标资料" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("revision 冲突");
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("revision 冲突"));
    // 草稿未被清空，也没有退出编辑态。
    expect((screen.getByLabelText("项目目标") as HTMLTextAreaElement).value).toBe("改坏的目标草稿");
  });


  it("写入已提交但权威读取失败：显示已保存并阻止旧 revision，重读仅刷新不重写", async () => {
    const committed = makeRootSnapshot({ goal: "已提交的目标", revision: 8 });
    bridge.planningUpdateProjectRoot.mockResolvedValueOnce({ project: committed });
    bridge.projectHubGetProject.mockResolvedValueOnce({ project: makeRootSnapshot() })
      .mockRejectedValueOnce(new Error("刷新链路中断"))
      .mockResolvedValue({ project: makeRootSnapshot({ goal: "服务器较新的目标", revision: 9 }) });
    const onNotice = vi.fn();
    const onReloadContext = vi.fn().mockResolvedValue(undefined);
    render(<ProjectSettingsPanel {...props({ onNotice, onReloadContext })} />);
    await screen.findByText("写完第一卷");
    fireEvent.click(screen.getByRole("button", { name: "编辑目标资料" }));
    fireEvent.change(screen.getByLabelText("项目目标"), { target: { value: "已提交的目标" } });
    fireEvent.click(screen.getByRole("button", { name: "保存目标资料" }));

    expect(await screen.findByText("项目目标资料已保存，但刷新失败")).toBeTruthy();
    expect(screen.getByText("已提交的目标")).toBeTruthy();
    expect(screen.queryByLabelText("项目目标")).toBeNull();
    expect(onNotice).toHaveBeenCalledWith("info", expect.stringContaining("刷新链路中断"));
    expect(onNotice).not.toHaveBeenCalledWith("error", expect.stringContaining("保存"));
    expect((screen.getByRole("button", { name: "编辑目标资料" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(await screen.findByText("服务器较新的目标")).toBeTruthy();
    expect(onReloadContext).toHaveBeenCalledTimes(1);
    expect(bridge.planningUpdateProjectRoot).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "编辑目标资料" }));
    expect(screen.getByText(/当前版本 9。/)).toBeTruthy();
  });

  it("冲突后读取也失败：保留三个草稿字段，拿到新 revision 前不可再提交", async () => {
    const remote = makeRootSnapshot({ goal: "他人已更新目标", description: "他人描述", revision: 9 });
    bridge.planningUpdateProjectRoot.mockRejectedValueOnce(new Error("版本冲突：期望 7，当前 9"));
    bridge.projectHubGetProject.mockResolvedValueOnce({ project: makeRootSnapshot() })
      .mockRejectedValueOnce(new Error("读取超时"))
      .mockResolvedValueOnce({ project: remote })
      .mockResolvedValue({ project: makeRootSnapshot({ goal: "合并后的草稿", revision: 10 }) });
    render(<ProjectSettingsPanel {...props()} />);
    await screen.findByText("写完第一卷");
    fireEvent.click(screen.getByRole("button", { name: "编辑目标资料" }));
    fireEvent.change(screen.getByLabelText("项目目标"), { target: { value: "合并后的草稿" } });
    fireEvent.change(screen.getByLabelText("项目描述"), { target: { value: "未提交的描述" } });
    fireEvent.click(screen.getByRole("button", { name: "保存目标资料" }));

    expect(await screen.findByText("读取超时")).toBeTruthy();
    const saveButton = screen.getByRole("button", { name: "保存目标资料" }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    fireEvent.click(saveButton);
    expect(bridge.planningUpdateProjectRoot).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText("项目描述") as HTMLTextAreaElement).value).toBe("未提交的描述");

    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await screen.findByText(/当前版本 9。/);
    expect(saveButton.disabled).toBe(false);
    expect((screen.getByLabelText("项目目标") as HTMLTextAreaElement).value).toBe("合并后的草稿");
    expect((screen.getByLabelText("项目描述") as HTMLTextAreaElement).value).toBe("未提交的描述");
    expect(screen.getByText("查看已重新读取的项目目标资料")).toBeTruthy();
    fireEvent.click(saveButton);
    await waitFor(() => expect(bridge.planningUpdateProjectRoot).toHaveBeenLastCalledWith("p1", {
      goal: "合并后的草稿", description: "未提交的描述", target_date: "2026-12-31", expected_project_revision: 9,
    }));
  });

  it("拒绝早于已提交 revision 的读取结果；上下文刷新失败也不误报保存失败", async () => {
    const committed = makeRootSnapshot({ goal: "提交成功", revision: 8 });
    bridge.planningUpdateProjectRoot.mockResolvedValue({ project: committed });
    bridge.projectHubGetProject.mockResolvedValueOnce({ project: makeRootSnapshot() })
      .mockResolvedValueOnce({ project: makeRootSnapshot() })
      .mockResolvedValue({ project: committed });
    const onReloadContext = vi.fn().mockRejectedValueOnce(new Error("上下文刷新失败")).mockResolvedValue(undefined);
    const onNotice = vi.fn();
    render(<ProjectSettingsPanel {...props({ onNotice, onReloadContext })} />);
    await screen.findByText("写完第一卷");
    fireEvent.click(screen.getByRole("button", { name: "编辑目标资料" }));
    fireEvent.change(screen.getByLabelText("项目目标"), { target: { value: "提交成功" } });
    fireEvent.click(screen.getByRole("button", { name: "保存目标资料" }));
    expect(await screen.findByText("读回的版本早于已提交版本，请重新读取")).toBeTruthy();
    expect(onReloadContext).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(await screen.findByText("上下文刷新失败")).toBeTruthy();
    expect(onNotice).not.toHaveBeenCalledWith("error", expect.stringContaining("保存"));
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("ok", "项目目标资料已保存"));
    expect(bridge.planningUpdateProjectRoot).toHaveBeenCalledTimes(1);
  });


  it("A→B→C 后忽略旧项目的读取和已提交写入，不把旧 revision 写进当前页", async () => {
    const projectA = makeProject();
    const projectB = makeProject({ id: "p2", name: "小说 B" });
    const projectC = makeProject({ id: "p3", name: "小说 C" });
    let finishB!: (value: { project: ProjectHubProjectSummary }) => void;
    let finishA!: (value: { project: ProjectHubProjectSummary }) => void;
    bridge.projectHubGetProject.mockImplementation((id: string) => id === "p2"
      ? new Promise((resolve) => { finishB = resolve; })
      : Promise.resolve({ project: makeRootSnapshot({
        id, goal: id === "p3" ? "当前项目 C 的目标" : "写完第一卷", revision: id === "p3" ? 14 : 7,
      }) }));
    bridge.planningUpdateProjectRoot.mockImplementationOnce(() => new Promise((resolve) => { finishA = resolve; }));
    const settingsProps = props({ project: projectA });
    const view = render(<ProjectSettingsPanel {...settingsProps} />);
    await screen.findByText("写完第一卷");
    fireEvent.click(screen.getByRole("button", { name: "编辑目标资料" }));
    fireEvent.change(screen.getByLabelText("项目目标"), { target: { value: "项目 A 已提交的目标" } });
    fireEvent.click(screen.getByRole("button", { name: "保存目标资料" }));
    view.rerender(<ProjectSettingsPanel {...settingsProps} project={projectB} />);
    view.rerender(<ProjectSettingsPanel {...settingsProps} project={projectC} />);
    await screen.findByText("当前项目 C 的目标");
    await act(async () => {
      finishB({ project: makeRootSnapshot({ id: "p2", goal: "迟到的项目 B", revision: 2 }) });
      finishA({ project: makeRootSnapshot({ goal: "项目 A 已提交的目标", revision: 8 }) });
    });
    expect(screen.queryByText("迟到的项目 B")).toBeNull();
    expect(screen.queryByText("项目 A 已提交的目标")).toBeNull();
    expect(screen.getByText("当前项目 C 的目标")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "编辑目标资料" }));
    expect(screen.getByText(/当前版本 14。/)).toBeTruthy();
  });

  it("首次读取失败显示错误与重试，重试后恢复展示", async () => {
    bridge.projectHubGetProject.mockRejectedValueOnce(new Error("读取失败"));
    render(<ProjectSettingsPanel {...props()} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("读取失败");
    expect(screen.queryByText("写完第一卷")).toBeNull();

    bridge.projectHubGetProject.mockResolvedValue({ project: makeRootSnapshot() });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("写完第一卷");
  });

  it("根快照返回 null：局部失败与重试，不解引用空值、不冒充空资料", async () => {
    bridge.projectHubGetProject.mockResolvedValue(null);
    render(<ProjectSettingsPanel {...props()} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("项目根快照返回为空");
    expect(screen.queryByText("写完第一卷")).toBeNull();

    bridge.projectHubGetProject.mockResolvedValue({ project: makeRootSnapshot() });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("写完第一卷");
  });
});

describe("ProjectSettingsPanel · 成员与仓库目录", () => {
  it("开发空间能力只用一层徽标，目录状态不冒充 Git 连接", () => {
    const openFolder = vi.fn();
    const devProjects = [
      makeDevProject(),
      makeDevProject({ id: "dev-2", name: "已移走", exists: false }),
    ];
    const { container } = render(<ProjectSettingsPanel {...props({
      project: makeProject({ kind: "development" }),
      profile: WORKSPACE_PROFILES.development,
      devProjects,
      openFolder,
    })} />);

    const disclosure = screen.getByRole("button", { name: /完整能力清单/ });
    const badge = within(disclosure).getByText("4 项受限");
    expect(badge.classList.contains("collapsible-badge")).toBe(true);
    expect(badge.querySelector(".ws-badge")).toBeNull();
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");

    const [available, missing] = Array.from(container.querySelectorAll<HTMLElement>(".ws-settings-repo-row"));
    expect(within(available).getByText("目录可用")).toBeTruthy();
    expect(within(available).getByText("分支未读取")).toBeTruthy();
    expect(within(missing).getByText("目录失效")).toBeTruthy();
    expect(screen.queryByText("已连接")).toBeNull();
    fireEvent.click(within(available).getByRole("button", { name: "打开目录" }));
    expect(openFolder).toHaveBeenCalledWith(devProjects[0].rootPath);
    expect((within(missing).getByRole("button", { name: "打开目录" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("从仓库直达关联选择，不会因刷新而重置正在编辑的名称", async () => {
    const onNavigateWorkbench = vi.fn();
    const options = props({ project: makeProject({ kind: "development" }), profile: WORKSPACE_PROFILES.development,
      initialSection: "devProject", devProjects: [], onNavigateWorkbench });
    const { rerender } = render(<ProjectSettingsPanel {...options} />);
    const target = await screen.findByRole("combobox", { name: "关联开发项目" });
    expect(screen.queryByRole("button", { name: "添加仓库" })).toBeNull();
    expect(screen.queryByRole("button", { name: "管理 Worktree" })).toBeNull();
    expect(screen.getByText(/前往「仓库与风险」/)).toBeTruthy();
    expect(document.activeElement).toBe(target);
    fireEvent.click(screen.getByRole("button", { name: "去开发工作台" }));
    expect(onNavigateWorkbench).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("项目名称"), { target: { value: "本地草稿" } });
    rerender(<ProjectSettingsPanel {...options} project={{ ...options.project }} devProjects={[makeDevProject()]} />);
    expect(screen.getByDisplayValue("本地草稿")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "去开发工作台" })).toBeNull();
    expect(bridge.workspaceProjectSave).not.toHaveBeenCalled();
  });

  it("不渲染虚构成员/角色/权限，只说明本机单用户模式", async () => {
    render(<ProjectSettingsPanel {...props()} />);
    await screen.findByText("写完第一卷");

    expect(screen.getByTestId("settings-members-single-user")).toBeTruthy();
    expect(screen.queryByText("负责人")).toBeNull();
    expect(screen.queryByText("管理 / 编辑")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("工作目录失效时如实标注，不提供打开入口", () => {
    const project = makeProject({ rootExists: false });
    render(<ProjectSettingsPanel {...props({ project })} />);

    expect(screen.getByText("目录不存在或不可读")).toBeTruthy();
    const infoSection = document.querySelector<HTMLElement>(".ws-settings-info")!;
    expect(within(infoSection).queryByRole("button", { name: "打开目录" })).toBeNull();
  });
});

describe("ProjectSettingsPanel · 项目生命周期", () => {
  it("永久删除先弹确认框；取消不调删除接口，确认后才调用", async () => {
    render(<ProjectSettingsPanel {...props()} />);
    await screen.findByText("写完第一卷");

    fireEvent.click(screen.getByRole("button", { name: "删除项目" }));
    const dialog = await screen.findByRole("dialog", { name: "永久删除项目？" });
    expect(within(dialog).getByText(/不可恢复/)).toBeTruthy();

    within(dialog).getByRole("button", { name: "取消" }).click();
    await waitFor(() => {
      expect(bridge.workspaceProjectDelete).not.toHaveBeenCalled();
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "删除项目" }));
    await screen.findByRole("dialog", { name: "永久删除项目？" });
    screen.getByRole("button", { name: "永久删除" }).click();

    await waitFor(() => {
      expect(bridge.workspaceProjectDelete).toHaveBeenCalledWith("p1");
    });
  });

  it("未保存修改确认先行；拒绝时不打开删除框、不删除", async () => {
    const beforeDelete = vi.fn().mockResolvedValue(false);
    const onSelectProject = vi.fn();
    render(<ProjectSettingsPanel {...props({ beforeDelete, onSelectProject })} />);
    await screen.findByText("写完第一卷");
    fireEvent.click(screen.getByRole("button", { name: "删除项目" }));
    await waitFor(() => expect(beforeDelete).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "永久删除项目？" })).toBeNull();
    expect(bridge.workspaceProjectDelete).not.toHaveBeenCalled();
    expect(onSelectProject).not.toHaveBeenCalled();
  });

  it("未保存修改放行后才打开删除框；并发点击共用一次前置守卫", async () => {
    let allow!: (ok: boolean) => void;
    const beforeDelete = vi.fn(() => new Promise<boolean>((resolve) => { allow = resolve; }));
    render(<ProjectSettingsPanel {...props({ beforeDelete })} />);
    await screen.findByText("写完第一卷");
    const button = screen.getByRole("button", { name: "删除项目" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(beforeDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "永久删除项目？" })).toBeNull();
    expect(bridge.workspaceProjectDelete).not.toHaveBeenCalled();
    await act(async () => allow(true));
    const dialog = await screen.findByRole("dialog", { name: "永久删除项目？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "永久删除" }));
    await waitFor(() => expect(bridge.workspaceProjectDelete).toHaveBeenCalledWith("p1"));
    expect(beforeDelete).toHaveBeenCalledTimes(1);
  });

  it("前置守卫晚到或确认后项目切换均不得删除", async () => {
    let current = true;
    let allow!: (ok: boolean) => void;
    const beforeDelete = vi.fn(() => new Promise<boolean>((resolve) => { allow = resolve; }));
    render(<ProjectSettingsPanel {...props({ beforeDelete, isCurrentProject: () => current })} />);
    await screen.findByText("写完第一卷");
    const button = screen.getByRole("button", { name: "删除项目" });
    fireEvent.click(button);
    current = false;
    await act(async () => allow(true));
    expect(screen.queryByRole("dialog", { name: "永久删除项目？" })).toBeNull();
    expect(bridge.workspaceProjectDelete).not.toHaveBeenCalled();

    current = true;
    fireEvent.click(button);
    await act(async () => allow(true));
    const dialog = await screen.findByRole("dialog", { name: "永久删除项目？" });
    current = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "永久删除" }));
    expect(bridge.workspaceProjectDelete).not.toHaveBeenCalled();
  });

  it("删除失败时错误可见且确认框保持打开，目标不被误删", async () => {
    bridge.workspaceProjectDelete.mockRejectedValueOnce(new Error("删除失败：项目被占用"));
    const onNotice = vi.fn();
    render(<ProjectSettingsPanel {...props({ onNotice })} />);
    await screen.findByText("写完第一卷");

    fireEvent.click(screen.getByRole("button", { name: "删除项目" }));
    await screen.findByRole("dialog", { name: "永久删除项目？" });
    screen.getByRole("button", { name: "永久删除" }).click();

    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("项目被占用"));
    });
    expect(screen.getByRole("dialog", { name: "永久删除项目？" })).toBeTruthy();
  });
});
