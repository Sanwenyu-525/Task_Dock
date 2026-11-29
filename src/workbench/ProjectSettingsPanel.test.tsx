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
}));

const picker = vi.hoisted(() => ({ pickFolder: vi.fn() }));

vi.mock("../lib/bridge", () => bridge);
vi.mock("../lib/filesWorkspace/folderPicker", () => picker);
vi.mock("../workspace/ProjectWorkspaceExtras", () => ({
  ProjectResourcesCard: () => <div data-testid="resources-stub" />,
}));

import { activeModuleGuard, dirtyModuleGuard } from "../lib/moduleGuard";
import type { DevProject, WorkspaceProject } from "../lib/bridge";
import { WORKSPACE_PROFILES } from "../workspace/workspaceProfiles";
import ProjectSettingsPanel from "./ProjectSettingsPanel";

const STAMP = "2026-11-27T09:00:00+00:00";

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
    taskLinkCount: 0,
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
  picker.pickFolder.mockResolvedValue({ status: "cancelled" });
});

afterEach(cleanup);

describe("ProjectSettingsPanel · 分组与只读边界", () => {
  it("左主区按项目信息/能力/成员/仓库/数据安全/资源分组，右辅助区只读与可写分层", () => {
    const { container } = render(<ProjectSettingsPanel {...props()} />);
    const root = container.querySelector(".ws-settings");
    expect(root).not.toBeNull();

    const columns = Array.from(root!.children);
    expect(columns).toHaveLength(2);
    expect(columns[0].className).toContain("ws-settings-main");
    expect(columns[1].className).toContain("ws-settings-aside");

    const mainChildren = Array.from(columns[0].children);
    const mainSections = mainChildren.map((node) => node.className);
    expect(mainSections[0]).toContain("ws-settings-info");
    expect(mainSections[1]).toContain("ws-settings-cap");
    expect(mainSections[2]).toContain("ws-settings-members");
    expect(mainSections[3]).toContain("ws-settings-repos");
    expect(mainSections[4]).toContain("ws-settings-security");
    expect(mainChildren[5].getAttribute("data-testid")).toBe("resources-stub");

    const aside = Array.from(columns[1].children);
    expect(aside[1].className).toContain("ws-settings-workspace");
    expect(aside[1].getAttribute("data-mode")).toBe("readonly");
    expect(aside[2].className).toContain("ws-settings-danger");
    expect(aside[2].getAttribute("data-mode")).toBe("editable");

    // 只读说明与真实原因：没有项目级设置键，不渲染第二套开关。
    expect(screen.getByText(/这五项没有项目级设置键/)).toBeTruthy();
    expect(within(aside[1] as HTMLElement).getByText("只读")).toBeTruthy();
    expect(within(aside[2] as HTMLElement).getByText("可写")).toBeTruthy();
  });

  it("未接入入口保持禁用并标注原因，不提供可点击的假按钮", () => {
    render(<ProjectSettingsPanel {...props()} />);

    const addRepo = screen.getByRole("button", { name: "添加仓库" }) as HTMLButtonElement;
    const worktree = screen.getByRole("button", { name: "管理 Worktree" }) as HTMLButtonElement;
    expect(addRepo.disabled).toBe(true);
    expect(worktree.disabled).toBe(true);
    expect(addRepo.getAttribute("data-tip")).toContain("未接入");
    expect(worktree.getAttribute("data-tip")).toContain("未接入");

    expect(screen.getByText(/分支同步与 Worktree 清单需要新的只读接口/)).toBeTruthy();
  });

  it("归档项目禁用项目信息编辑，但保留恢复与删除入口", () => {
    const project = makeProject({ status: "archived" });
    render(<ProjectSettingsPanel {...props({ project, archived: true })} />);

    expect((screen.getByRole("button", { name: "编辑" }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "恢复为进行中" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect((screen.getByRole("button", { name: "删除项目" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe("ProjectSettingsPanel · 编辑守卫与写操作", () => {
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
          id: "p1",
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
