/**
 * @vitest-environment jsdom
 */
//! 开发空间「设置」原型像素复刻契约：左侧 8 项导航 + 工作空间摘要、右侧原型顺序分节栈、
//! 页内平滑锚点跳转（scrollIntoView + aria-current）、模块页签键盘手柄排序与恢复默认、
//! 仓库跳转与布局编辑器入口，以及可选 props 缺省时的优雅降级。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  ProjectResourcesCard: () => <div className="ws-card ws-resources-card" data-testid="resources-stub" />,
}));

import type { DevProject, ProjectHubProjectSummary, WorkspaceProject } from "../lib/bridge";
import {
  WORKSPACE_PROFILES,
  defaultLayout,
  type WorkspaceLayoutConfig,
} from "../workspace/workspaceProfiles";
import ProjectSettingsPanel from "./ProjectSettingsPanel";

const STAMP = "2026-12-24T09:00:00+00:00";
const DEV_PROFILE = WORKSPACE_PROFILES.development;

const EXPECTED_NAV_LABELS = [
  "项目信息",
  "目标资料",
  "工作空间能力",
  "仓库与目录配置",
  "成员与权限",
  "数据与安全",
  "界面布局",
  "项目生命周期",
];

const EXPECTED_SECTION_IDS = [
  "dev-settings-info",
  "dev-settings-goal",
  "dev-settings-cap",
  "dev-settings-repo",
  "dev-settings-members",
  "dev-settings-security",
  "dev-settings-config",
  "dev-settings-lifecycle",
];

function makeDevProject(over: Partial<DevProject> = {}): DevProject {
  return {
    id: "dev-1",
    name: "task_dock",
    rootPath: "D:\\Develop\\task_dock",
    note: "",
    exists: true,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function makeProject(over: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return {
    id: "p-dev",
    name: "Task Dock 桌面端",
    kind: "development",
    status: "active",
    rootPath: "D:\\Develop\\task_dock",
    rootExists: true,
    devProjectId: "dev-1",
    devProjectExists: true,
    devProjectName: "task_dock",
    note: "日常主入口",
    itemCount: 0,
    taskLinkCount: 0,
    revision: 7,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function makeRootSnapshot(over: Partial<ProjectHubProjectSummary> = {}): ProjectHubProjectSummary {
  return {
    id: "p-dev",
    name: "Task Dock 桌面端",
    kind: "development",
    status: "active",
    description: "把桌面工作台做成日常主入口。",
    goal: "主工作区，含调度器与集成台账",
    targetDate: "2027-01-31",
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

function props(over: Partial<Parameters<typeof ProjectSettingsPanel>[0]> = {}) {
  return {
    project: makeProject(),
    archived: false,
    profile: DEV_PROFILE,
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("开发空间设置 · 原型布局与导航", () => {
  it("渲染 ws-settings-dev-proto 根容器，左侧 8 个导航按钮文案精确且摘要块完整", async () => {
    const { container } = render(<ProjectSettingsPanel {...props()} />);
    const proto = container.querySelector(".ws-settings-dev-proto");
    expect(proto).not.toBeNull();
    expect(container.querySelector(".ws-settings")).toBeNull();

    const aside = screen.getByRole("complementary", { name: "设置导航" });
    const buttons = within(aside).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(EXPECTED_NAV_LABELS);

    expect(within(aside).getByText("当前工作空间")).toBeTruthy();
    expect(within(aside).getByText("Task Dock 桌面端")).toBeTruthy();
    expect(within(aside).getByText("D:\\Develop\\task_dock")).toBeTruthy();
    expect(within(aside).getByText("本机存储")).toBeTruthy();
    expect(within(aside).getByText("进行中")).toBeTruthy();
    expect(within(aside).getByText("task_dock")).toBeTruthy();

    await screen.findByText("主工作区，含调度器与集成台账");
  });

  it("右侧分节 DOM 顺序与 8 个导航项一一对应，非开发容器不渲染", async () => {
    const { container } = render(<ProjectSettingsPanel {...props()} />);
    for (const id of EXPECTED_SECTION_IDS) {
      expect(container.querySelectorAll(`#${id}`)).toHaveLength(1);
    }
    for (let index = 0; index < EXPECTED_SECTION_IDS.length - 1; index += 1) {
      const current = container.querySelector(`#${EXPECTED_SECTION_IDS[index]}`) as HTMLElement;
      const next = container.querySelector(`#${EXPECTED_SECTION_IDS[index + 1]}`) as HTMLElement;
      expect(current.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }

    // 保留原测试与跳转依赖的关键 aria / data-mode 契约。
    expect(screen.getByLabelText("项目目标资料").getAttribute("id")).toBe("dev-settings-goal");
    expect(screen.getByLabelText("工作空间能力").getAttribute("id")).toBe("dev-settings-cap");
    expect(screen.getByLabelText("仓库与目录配置").getAttribute("id")).toBe("dev-settings-repo");
    expect(screen.getByLabelText("工作空间配置").getAttribute("data-mode")).toBe("readonly");
    expect(screen.getByLabelText("成员与权限").getAttribute("data-mode")).toBe("readonly");
    expect(screen.getByLabelText("数据与安全").getAttribute("data-mode")).toBe("readonly");
    expect(screen.getByLabelText("项目生命周期").getAttribute("data-mode")).toBe("editable");
  });

  it("点击左侧导航按钮滚动到目标 section 并更新 aria-current，不改 URL hash", () => {
    const scrollSpy = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollSpy,
    });
    const originalHash = window.location.hash;

    render(<ProjectSettingsPanel {...props()} />);
    const aside = screen.getByRole("complementary", { name: "设置导航" });
    const infoBtn = within(aside).getByRole("button", { name: "项目信息" });
    const configBtn = within(aside).getByRole("button", { name: "界面布局" });

    expect(infoBtn.getAttribute("aria-current")).toBe("location");
    fireEvent.click(configBtn);

    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(scrollSpy).toHaveBeenCalledWith({ block: "start" });
    expect(configBtn.getAttribute("aria-current")).toBe("location");
    expect(configBtn.getAttribute("data-active")).toBe("true");
    expect(infoBtn.getAttribute("aria-current")).toBeNull();
    expect(window.location.hash).toBe(originalHash);
  });

  it("仓库卡「前往仓库与风险」仅在传入 onSwitchModule 时渲染并切到 git 模块", () => {
    const onSwitchModule = vi.fn();
    const { unmount } = render(<ProjectSettingsPanel {...props({ onSwitchModule })} />);
    fireEvent.click(screen.getByRole("button", { name: "前往仓库与风险" }));
    expect(onSwitchModule).toHaveBeenCalledTimes(1);
    expect(onSwitchModule).toHaveBeenCalledWith("git");
    unmount();

    render(<ProjectSettingsPanel {...props()} />);
    expect(screen.queryByRole("button", { name: "前往仓库与风险" })).toBeNull();
  });
});

describe("开发空间设置 · 界面布局模块顺序", () => {
  it("首行概览固定无移动按钮，第二个模块手柄 ArrowDown 保存新顺序且不越过 overview", () => {
    const onSaveLayout = vi.fn().mockResolvedValue("ok");
    const onOpenLayoutEditor = vi.fn();
    const customLayout: WorkspaceLayoutConfig = {
      ...defaultLayout(DEV_PROFILE),
      hiddenModules: ["visuals"],
      moduleOrder: [
        "overview",
        "projectManagement",
        "visuals",
        "items",
        "git",
        "agents",
        "builds",
        "links",
        "settings",
      ],
    };
    render(
      <ProjectSettingsPanel
        {...props({ layout: customLayout, onSaveLayout, onOpenLayoutEditor })}
      />,
    );

    const section = screen.getByLabelText("界面布局");
    const rows = within(section).getAllByRole("listitem");
    expect(rows).toHaveLength(DEV_PROFILE.modules.length);
    expect(rows[0].textContent).toContain("概览");
    expect(within(rows[0]).queryByRole("button")).toBeNull();
    expect(rows[1].getAttribute("data-module-id")).toBe("projectManagement");

    // 隐藏模块如实提示；「调整显隐」按钮不与外壳「编辑模块布局」重名。
    expect(within(section).getByText("已隐藏")).toBeTruthy();
    expect(within(section).queryByRole("button", { name: "编辑模块布局" })).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: "调整显隐" }));
    expect(onOpenLayoutEditor).toHaveBeenCalledTimes(1);

    const handle = within(rows[1]).getByRole("button", {
      name: "调整「研发管理」顺序，可按上下方向键移动",
    });
    fireEvent.keyDown(handle, { key: "ArrowDown" });

    expect(onSaveLayout).toHaveBeenCalledTimes(1);
    const saved = onSaveLayout.mock.calls[0][0] as WorkspaceLayoutConfig;
    expect(saved.version).toBe(1);
    expect(saved.moduleOrder).toEqual([
      "overview",
      "visuals",
      "projectManagement",
      "items",
      "git",
      "agents",
      "builds",
      "links",
      "settings",
    ]);
    expect(saved.hiddenModules).toEqual(["visuals"]);
    expect(saved.activeModule).toBe(customLayout.activeModule);

    // 先按 ArrowUp 回到 index 1（第 2 次保存），继续 ArrowUp 不得越过 index 0 的 overview。
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(onSaveLayout).toHaveBeenCalledTimes(2);
    expect(onSaveLayout.mock.calls[1][0].moduleOrder.slice(0, 3)).toEqual([
      "overview",
      "projectManagement",
      "visuals",
    ]);
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(onSaveLayout).toHaveBeenCalledTimes(2);
  });

  it("点击「恢复默认顺序」保存 Profile 默认顺序，未传 onSaveLayout 时控件禁用", () => {
    const onSaveLayout = vi.fn().mockResolvedValue("ok");
    const { unmount } = render(<ProjectSettingsPanel {...props({ onSaveLayout })} />);
    fireEvent.click(screen.getByRole("button", { name: "恢复默认顺序" }));
    expect(onSaveLayout).toHaveBeenCalledTimes(1);
    expect(onSaveLayout.mock.calls[0][0].moduleOrder).toEqual(
      DEV_PROFILE.modules.map((module) => module.id),
    );
    unmount();

    render(<ProjectSettingsPanel {...props()} />);
    const section = screen.getByLabelText("界面布局");
    expect(within(section).getAllByRole("listitem")).toHaveLength(DEV_PROFILE.modules.length);
    expect(
      (within(section).getByRole("button", {
        name: "调整「研发管理」顺序，可按上下方向键移动",
      }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByRole("button", { name: "恢复默认顺序" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(section).getByText("布局保存未接入，当前仅展示模块顺序。")).toBeTruthy();
  });
});

describe("开发空间设置 · 编辑态与生命周期契约", () => {
  it("项目信息与目标资料编辑态保留输入与按钮，头部执行在左取消在右", async () => {
    render(<ProjectSettingsPanel {...props()} />);
    await screen.findByText("主工作区，含调度器与集成台账");

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const nameInput = screen.getByLabelText("项目名称") as HTMLInputElement;
    expect(nameInput.value).toBe("Task Dock 桌面端");
    const combobox = screen.getByRole("combobox", { name: "关联开发项目" });
    expect(combobox).toBeTruthy();

    const infoSection = document.getElementById("dev-settings-info") as HTMLElement;
    const infoActions = infoSection.querySelector(".ws-settings-dev-head-actions") as HTMLElement;
    const infoActionButtons = within(infoActions).getAllByRole("button");
    expect(infoActionButtons[0].textContent).toContain("保存");
    expect(infoActionButtons[infoActionButtons.length - 1].textContent).toBe("取消");

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByLabelText("项目名称")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: "编辑目标资料" }));
    expect(screen.getByLabelText("项目目标")).toBeTruthy();
    const goalSection = screen.getByLabelText("项目目标资料");
    const goalActions = goalSection.querySelector(".ws-settings-dev-head-actions") as HTMLElement;
    const goalActionButtons = within(goalActions).getAllByRole("button");
    expect(goalActionButtons[0].textContent).toContain("保存目标资料");
    expect(goalActionButtons[goalActionButtons.length - 1].textContent).toBe("取消");
    fireEvent.click(within(goalActions).getByRole("button", { name: "取消" }));
    expect(screen.queryByLabelText("项目目标")).toBeNull();
  });

  it("开发态归档直接调用写接口、删除弹确认框，能力瓷砖网格与完整清单保留", async () => {
    render(<ProjectSettingsPanel {...props()} />);

    fireEvent.click(screen.getByRole("button", { name: "归档项目" }));
    await waitFor(() => {
      expect(bridge.workspaceProjectSetStatus).toHaveBeenCalledWith("p-dev", "archived");
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "删除项目" }));
    const dialog = await screen.findByRole("dialog", { name: "永久删除项目？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const capSection = screen.getByLabelText("工作空间能力");
    expect(capSection.querySelectorAll(".ws-settings-dev-cap-item")).toHaveLength(
      DEV_PROFILE.capabilities.length,
    );
    fireEvent.click(within(capSection).getByRole("button", { name: /完整能力清单/ }));
    expect(within(capSection).getByText("4 项受限")).toBeTruthy();
  });
});
