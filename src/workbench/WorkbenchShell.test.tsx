vi.mock("../components/onboarding/OnboardingOverlay", () => ({ default: () => null }));
// @vitest-environment jsdom
//! 工作台外壳：无项目启动、单一导航来源、路由切换与布局持久化。
//!
//! 业务面板全部用轻量替身：本测试只验证外壳契约，不重复测各页面自身行为。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const folderPicker = vi.hoisted(() => ({
  pickFolder: vi.fn(),
}));

const workspacePanel = vi.hoisted(() => ({
  receivedTarget: vi.fn<(projectId: string | undefined, documentId: string | undefined) => void>(),
  props: null as null | {
    project?: { id: string } | null;
    moduleRequest?: { module: string } | null;
    visualDocumentRequest?: { token: number; documentId: string } | null;
  },
}));

vi.mock("../lib/filesWorkspace/folderPicker", () => ({
  pickFolder: folderPicker.pickFolder,
}));

const bridge = vi.hoisted(() => ({
  workspaceProjectList: vi.fn(),
  devProjectList: vi.fn(),
  workspaceSetActiveProject: vi.fn(),
  workspaceProjectSave: vi.fn(),
  // 统一项目创建（工作台快速创建走同一个服务）。
  projectCreate: vi.fn(),
  onWorkbenchNavigate: vi.fn(),
  workbenchTakeNav: vi.fn(),
  workbenchNavAck: vi.fn(),
  workbenchUiReady: vi.fn(),
  onSettingsChanged: vi.fn(),
  onWorkspaceProjectsChanged: vi.fn(),
  // 第四轮窗口级实时订阅：只验证壳层注册/释放，事件链在 workbenchLiveSync 专项测试。
  onAgentChanged: vi.fn(),
  onReminderFired: vi.fn(),
  onNotification: vi.fn(),
  onQuickCaptureCreated: vi.fn(),
  // 外壳挂载时的一次性业务读取（不启动后台调度）。
  listTasks: vi.fn(),
  taskStats: vi.fn(),
  agentSnapshot: vi.fn(),
  actionsFeed: vi.fn(),
  // 底部状态栏的一次性资源快照（只读、失败即隐藏）。
  resourceSnapshot: vi.fn(),
  // taskId 不在当前列表时的权威读取（P1-02）。
  fetchTask: vi.fn(),
  workbenchOpenWindow: vi.fn(),
  // R13: 新建项目的工作目录校验（workspacePath 契约）。
  workspacePathCheck: vi.fn(),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return { ...actual, ...bridge };
});

vi.mock("../boot/bootProtocol", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../boot/bootProtocol")>();
  return { ...actual, bootStage: vi.fn(), bootReady: vi.fn() };
});

vi.mock("../lib/actionDataEvents", () => ({
  onActionsDataInvalidated: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../components/tasks/TasksPanel", () => ({
  default: () => <div data-testid="tasks-panel" />,
}));
vi.mock("../components/agents/AgentPanel", () => ({
  default: () => <div data-testid="agents-panel" />,
}));
vi.mock("../components/actions/ActionCenterPanel", () => ({ default: () => null }));
vi.mock("../components/clipboard/ClipboardPanel", () => ({ default: () => null }));
vi.mock("../components/clipboard/ClipboardDrawer", () => ({ default: () => null }));
vi.mock("../components/collection/CollectionPanel", () => ({ default: () => null }));
vi.mock("../components/workbench/DevWorkbenchPanel", () => ({ default: () => null }));
vi.mock("../components/apps/AppsPanel", () => ({ default: () => null }));
vi.mock("../components/widgets/WidgetsPanel", () => ({ default: () => null }));
vi.mock("../components/widgets/liveSources", () => ({ WIDGET_SOURCES: [] }));
vi.mock("../components/mobile/MobileTransferPanel", () => ({ default: () => null }));
vi.mock("../components/workflows/WorkflowsPanel", () => ({ default: () => null }));
vi.mock("../components/history/HistoryPanel", () => ({ default: () => null }));
vi.mock("../components/roadmap/PlanningCenterPanel", () => ({ default: () => null }));
vi.mock("../components/settings/SettingsPanel", () => ({ default: () => null }));
vi.mock("../components/help/HelpCenterPanel", () => ({ default: () => null }));
vi.mock("../components/diagnostics/DiagnosticsCenterPanel", () => ({ default: () => null }));
vi.mock("../components/resource/ResourceManagementPanel", () => ({ default: () => null }));
vi.mock("./ProjectWorkspacePanel", () => ({
  default: (props: typeof workspacePanel.props) => {
    workspacePanel.props = props;
    workspacePanel.receivedTarget(props?.project?.id, props?.visualDocumentRequest?.documentId);
    return null;
  },
}));
vi.mock("../components/global-search/GlobalSearchDialog", () => ({
  GlobalSearchDialog: () => null,
}));
vi.mock("../components/mobile/MobilePairingDialog", () => ({ default: () => null }));
vi.mock("../components/context/TaskContextDrawer", () => ({ default: () => null }));
vi.mock("../components/Toast", () => ({ default: () => null }));
vi.mock("../components/ui/TooltipLayer", () => ({ default: () => null }));
vi.mock("../store/useHotkeysStore", () => ({ useHotkeysRuntime: () => undefined }));

import WorkbenchShell from "./WorkbenchShell";
import { bootReady, bootStage } from "../boot/bootProtocol";
import { registerTabGuard } from "../lib/tabGuard";
import { useSettingsStore } from "../store/useSettingsStore";
import { useTasksStore } from "../store/useTasksStore";
import { useActionsStore } from "../store/useActionsStore";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { useCaptureStore } from "../store/useCaptureStore";
import { useUiStore } from "../store/useUiStore";
import { useGlobalSearchStore } from "../store/useGlobalSearchStore";
import { AppError } from "../lib/errors";
import { peekMobilePane, takeMobilePane } from "../lib/mobilePaneIntent";
import { getCurrentWindow } from "@tauri-apps/api/window";

const SETTINGS = {
  mode: "full",
  actions_paused: false,
  workbench_current_task: "",
  workbench_current_project: "",
  workspace_active_project: "",
  navigation_layout: undefined,
  workbench_layout: undefined,
};

function unlisten(): Promise<() => void> {
  return Promise.resolve(() => {});
}

beforeEach(() => {
  vi.mocked(bootReady).mockClear();
  vi.mocked(bootStage).mockClear();
  bridge.workspaceProjectList.mockResolvedValue({ projects: [] });
  bridge.devProjectList.mockResolvedValue({ projects: [] });
  bridge.workspaceSetActiveProject.mockResolvedValue({ ok: true });
  bridge.workspaceProjectSave.mockResolvedValue({ project: { id: "p1", name: "新项目" } });
  // R13: 新建项目用例会真实提交；调用记录不能跨用例累积（后置用例按「未调用」断言）。
  bridge.workspaceProjectSave.mockClear();
  bridge.workspaceSetActiveProject.mockClear();
  folderPicker.pickFolder.mockResolvedValue({ status: "cancelled" });
  bridge.onWorkbenchNavigate.mockImplementation(unlisten);
  bridge.workbenchTakeNav.mockResolvedValue(null);
  bridge.workbenchNavAck.mockResolvedValue(undefined);
  bridge.workbenchUiReady.mockReset().mockResolvedValue(undefined);
  bridge.fetchTask.mockRejectedValue(new Error("任务不存在"));
  bridge.workbenchOpenWindow.mockReset().mockRejectedValue(new Error("工作台只能由主窗口打开"));
  bridge.onSettingsChanged.mockImplementation(unlisten);
  bridge.onWorkspaceProjectsChanged.mockImplementation(unlisten);
  bridge.onAgentChanged.mockClear();
  bridge.onReminderFired.mockClear();
  bridge.onNotification.mockClear();
  bridge.onQuickCaptureCreated.mockClear();
  bridge.onAgentChanged.mockImplementation(unlisten);
  bridge.onReminderFired.mockImplementation(unlisten);
  bridge.onNotification.mockImplementation(unlisten);
  bridge.onQuickCaptureCreated.mockImplementation(unlisten);
  bridge.listTasks.mockResolvedValue([]);
  bridge.taskStats.mockResolvedValue({
    pending: 0,
    overdue: 0,
    due_today: 0,
    completed_today: 0,
    next_due_at: null,
  });
  bridge.agentSnapshot.mockResolvedValue({
    live: [],
    live_summary: { running: 0, waiting: 0, failed: 0, disconnected: 0 },
  });
  bridge.actionsFeed.mockResolvedValue({
    enabled: false,
    generated_at: "2026-11-14T00:00:00Z",
    counts: { total: 0, intervention: 0, running: 0, reminder: 0 },
    items: [],
  });
  bridge.resourceSnapshot.mockRejectedValue(new Error("IPC 不可用"));

  useSettingsStore.setState({
    settings: SETTINGS as never,
    loadError: null,
    load: vi.fn(async () => {}),
    update: vi.fn(async (patch: Record<string, unknown>) => ({
      ...SETTINGS,
      ...patch,
    })) as never,
  });
  useTasksStore.setState({ stats: null, tasks: [] });
  useActionsStore.setState({ feed: null });
  useCaptureStore.setState({ inboxCount: 0, refreshInboxCount: vi.fn() as never });
  useUiStore.setState({
    tab: "tasks",
    pendingTab: null,
    context: { open: false, task: null },
    workspaceVisualFocusRequest: null,
  });
  workspacePanel.props = null;
  workspacePanel.receivedTarget.mockClear();
  useGlobalSearchStore.setState({
    open: false,
    query: "",
    activeCategory: "all",
    scopeProjectId: null,
    scopeProjectName: null,
    scopeDefaultProjectId: null,
    scopeDefaultProjectName: null,
  });
});

afterEach(cleanup);

describe("WorkbenchShell", () => {
  it("workspace 真窗口标签下首页任务走本窗导航，不调用仅主窗可用的开窗 IPC", async () => {
    const original = Object.getOwnPropertyDescriptor(window, "__TAURI_INTERNALS__");
    Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: { metadata: { currentWindow: { label: "workspace" } } } });
    const target = { id: "local-task", title: "本窗任务", status: "pending", priority: 2, due_at: null, created_at: "2026-12-06T00:00:00Z", updated_at: "2026-12-06T00:00:00Z" };
    bridge.listTasks.mockResolvedValue([target]);
    bridge.fetchTask.mockResolvedValue(target);
    try {
      expect(getCurrentWindow().label).toBe("workspace");
      render(<WorkbenchShell />);
      const taskButton = await screen.findAllByRole("button", { name: /本窗任务/ });
      await act(async () => { fireEvent.click(taskButton[0]); });
      await waitFor(() => expect(useUiStore.getState().context.task?.id).toBe("local-task"));
      expect(bridge.fetchTask).toHaveBeenCalledWith("local-task");
      expect(bridge.workbenchOpenWindow).not.toHaveBeenCalled();
      expect(bridge.workbenchNavAck).not.toHaveBeenCalledWith(expect.objectContaining({ requestId: expect.any(Number) }));
    } finally {
      cleanup();
      if (original) Object.defineProperty(window, "__TAURI_INTERNALS__", original);
      else Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });

  it("启动占位等待设置恢复，不把已返回的项目列表当成工作台就绪", async () => {
    useSettingsStore.setState({ settings: null });
    render(<WorkbenchShell />);
    await waitFor(() => expect(bridge.workspaceProjectList).toHaveBeenCalled());
    expect(bootReady).not.toHaveBeenCalled();
    expect(bootStage).not.toHaveBeenCalledWith("workspace-ready");

    act(() => useSettingsStore.setState({ settings: SETTINGS as never }));
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    expect(bootStage).toHaveBeenCalledWith("workspace-ready");
    expect(bootReady).toHaveBeenCalledTimes(1);
  });

  it("启动占位等待项目与路由恢复，完成后按顺序交接且 StrictMode 不重复通知", async () => {
    let resolveProjects!: (value: { projects: [] }) => void;
    bridge.workspaceProjectList.mockReturnValue(new Promise<{ projects: [] }>((resolve) => {
      resolveProjects = resolve;
    }));
    useSettingsStore.setState({
      settings: {
        ...SETTINGS,
        workbench_layout: { version: 2, route: "agents" },
      } as never,
    });
    render(<StrictMode><WorkbenchShell /></StrictMode>);
    await waitFor(() => expect(bridge.workspaceProjectList).toHaveBeenCalled());
    expect(bootReady).not.toHaveBeenCalled();
    expect(bridge.workbenchUiReady).not.toHaveBeenCalled();

    await act(async () => resolveProjects({ projects: [] }));
    await screen.findByTestId("agents-panel");
    expect(bootStage).toHaveBeenCalledExactlyOnceWith("workspace-ready");
    expect(bootReady).toHaveBeenCalledTimes(1);
    expect(vi.mocked(bootStage).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(bootReady).mock.invocationCallOrder[0],
    );
    expect(bridge.workbenchUiReady).toHaveBeenCalledTimes(1);
  });

  it("启动占位在设置失败时交给恢复卡，不记录 workspace-ready 或重复交接", async () => {
    useSettingsStore.setState({ settings: null });
    render(<WorkbenchShell />);
    act(() => useSettingsStore.setState({ loadError: "读取设置失败" }));
    expect((await screen.findByRole("alert")).textContent).toContain("读取设置失败");
    expect(bootReady).toHaveBeenCalledTimes(1);
    expect(bootStage).not.toHaveBeenCalledWith("workspace-ready");
    expect(bridge.workbenchUiReady).not.toHaveBeenCalled();

    act(() => useSettingsStore.setState({ loadError: "仍无法读取设置" }));
    expect(bootReady).toHaveBeenCalledTimes(1);
  });

  it("启动占位在项目失败时交给原恢复卡，重试成功仍沿用 React 界面", async () => {
    bridge.workspaceProjectList.mockRejectedValueOnce(new Error("读取项目失败"));
    render(<WorkbenchShell />);
    expect((await screen.findByRole("alert")).textContent).toContain("读取项目失败");
    expect(bootReady).toHaveBeenCalledTimes(1);
    expect(bootStage).not.toHaveBeenCalledWith("workspace-ready");
    expect(bridge.workbenchUiReady).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    expect(bootReady).toHaveBeenCalledTimes(1);
    expect(bootStage).not.toHaveBeenCalledWith("workspace-ready");
    expect(bridge.workbenchUiReady).toHaveBeenCalledTimes(1);
  });

  it("没有项目也能启动到首页，并从唯一注册中心渲染侧栏", async () => {
    render(<WorkbenchShell />);
    expect(await screen.findByRole("heading", { name: "工作台首页", level: 2 })).toBeTruthy();

    const nav = screen.getByRole("navigation", { name: "工作台功能导航" });
    for (const label of ["任务", "Agent", "工作空间", "设置"]) {
      expect(within(nav).getByRole("button", { name: label })).toBeTruthy();
    }
    // 项目选择器降级为「未选择项目」，不是空白/假项目。
    expect(screen.getByRole("combobox").textContent).toContain("未选择项目");
    // 首页通用入口可用（不需要先建项目）：快速操作宫格含「新建任务」。
    expect(screen.getByText("新建任务", { selector: ".wb-quick-tile span" })).toBeTruthy();
  });

  // 2026-12-15 用户反馈：完整面板里「变成胶囊」的入口只有一枚混在窗口控制簇里的
  // 图标（和「右栏」同款、无文字），实际等于没有。入口现在常驻标题栏、带文字。
  it("标题栏常驻「收为胶囊」入口：紧邻窗口控制，不依赖选中项目与当前路由", async () => {
    render(<WorkbenchShell />);
    expect(await screen.findByRole("heading", { name: "工作台首页", level: 2 })).toBeTruthy();

    const capsule = screen.getByRole("button", { name: "收为胶囊" });
    const controls = screen.getByRole("group", { name: "窗口控制" });
    // 在标题栏动作区里，但不在窗口控制簇内部。
    expect(capsule.closest("header.wb-topbar")).toBeTruthy();
    expect(capsule.closest(".wb-topbar-actions")).toBeTruthy();
    expect(capsule.closest('[aria-label="窗口控制"]')).toBeNull();
    expect(within(controls).queryByRole("button", { name: "收为胶囊" })).toBeNull();
    // 控制簇回归纯窗口命令：不再有第二枚 PanelRight 图标冒充窗口按钮。
    expect(
      within(controls)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["最小化", "最大化", "关闭工作台"]);
  });

  it("工作台首页使用统一的 HomeChartIcon（与「工作台」入口区分）", async () => {
    render(<WorkbenchShell />);
    expect(await screen.findByRole("heading", { name: "工作台首页", level: 2 })).toBeTruthy();

    const nav = screen.getByRole("navigation", { name: "工作台功能导航" });
    const home = within(nav).getByRole("button", { name: "工作台首页" });
    expect(home.querySelector('[data-nav-icon="home-chart"]')).toBeTruthy();
  });

  it("挂载先建立窗口级实时订阅，再执行一次 Agent 初始读取", async () => {
    render(<WorkbenchShell />);
    expect(await screen.findByRole("heading", { name: "工作台首页", level: 2 })).toBeTruthy();

    await waitFor(() => expect(bridge.onAgentChanged).toHaveBeenCalledTimes(1));
    expect(bridge.onReminderFired).toHaveBeenCalledTimes(1);
    expect(bridge.onNotification).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(bridge.agentSnapshot).toHaveBeenCalled());
    // 壳层初始读取至少发起一次；首页组件自身的独立读取不计入重复调度。
    expect(bridge.agentSnapshot.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it("卸载工作台时释放窗口级事件监听", async () => {
    const stop = vi.fn();
    bridge.onAgentChanged.mockImplementation(() => Promise.resolve(stop));
    const { unmount } = render(<WorkbenchShell />);
    await waitFor(() => expect(bridge.onAgentChanged).toHaveBeenCalledTimes(1));
    unmount();
    await waitFor(() => expect(stop).toHaveBeenCalled());
  });

  it("外部入口新建项目后自动重读项目列表（workspace-projects-changed）", async () => {
    bridge.workspaceProjectList.mockResolvedValue({
      projects: [
        { id: "p1", name: "项目一" },
        { id: "p2", name: "外部新建项目" },
      ],
    });
    render(<WorkbenchShell />);
    expect(await screen.findByRole("heading", { name: "工作台首页", level: 2 })).toBeTruthy();
    // 调用记录跨用例累积：以挂载后的基线计数做相对断言。
    const reads = bridge.workspaceProjectList.mock.calls.length;

    // 外部来源（origin 非 workspace，如另一窗口）创建：触发重读。
    const handler = bridge.onWorkspaceProjectsChanged.mock.calls.at(-1)?.[0];
    expect(handler).toBeTypeOf("function");
    handler({ origin: "capsule" });
    await waitFor(() =>
      expect(bridge.workspaceProjectList.mock.calls.length).toBeGreaterThan(reads),
    );
  });

  it("活跃项目优先于旧布局快照：CLI 创建的活跃项目重启后直接选中", async () => {
    bridge.workspaceProjectList.mockResolvedValue({
      projects: [
        { id: "A", name: "旧布局项目" },
        { id: "B", name: "CLI 新建项目" },
      ],
    });
    useSettingsStore.setState({
      settings: {
        ...SETTINGS,
        workspace_active_project: "B",
        workbench_layout: {
          version: 2,
          route: "workspace",
          projectId: "A",
          detailOpen: true,
          navWidth: 224,
          detailWidth: 320,
          workspacePresentation: "global",
        },
      } as never,
    });
    render(<WorkbenchShell />);
    await waitFor(() =>
      expect(screen.getByRole("combobox").textContent).toContain("CLI 新建项目"),
    );
  });

  it("首挂排队的导航项目不被迟到的外部活跃项目同步覆盖", async () => {
    bridge.workspaceProjectList.mockResolvedValue({
      projects: [
        { id: "A", name: "导航目标项目" },
        { id: "B", name: "默认活跃项目" },
      ],
    });
    let finishA!: (value: { ok: boolean }) => void;
    bridge.workspaceSetActiveProject.mockImplementation((id: string) => {
      if (id === "A") {
        return new Promise<{ ok: boolean }>((resolve) => {
          finishA = resolve;
        });
      }
      return Promise.resolve({ ok: true });
    });
    bridge.workbenchTakeNav
      .mockResolvedValueOnce({ requestId: 9301, target: { tab: "workspace", projectId: "A" } })
      .mockResolvedValue(null);
    // 启动时设置尚未加载完：默认项目水合尚未选中 B，导航已先发起并等待 A 落库。
    useSettingsStore.setState({
      settings: null,
      load: vi.fn(async () => {
        useSettingsStore.setState({
          settings: { ...SETTINGS, workspace_active_project: "B" } as never,
        });
      }) as never,
    });
    useAgentOperationsStore.setState({ recent: [] });
    render(<WorkbenchShell />);
    await waitFor(() => expect(bridge.workspaceSetActiveProject).toHaveBeenCalledWith("A"));

    // CLI 创建默认活跃项目 B 的外部操作在导航提交在途时到达，触发活跃项目同步。
    act(() => {
      useAgentOperationsStore.setState({
        recent: [
          { id: "op-cli-create-b", projectId: "B", resourceKind: "project", status: "committed" } as never,
        ],
      });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    // 导航目标仍归 A：外部同步不得提交 B 抢占，也不得取消导航回执。
    expect(bridge.workspaceSetActiveProject).not.toHaveBeenCalledWith("B");

    await act(async () => {
      finishA({ ok: true });
    });
    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9301,
        status: "succeeded",
        error: null,
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("combobox").textContent).toContain("导航目标项目"),
    );
    useAgentOperationsStore.setState({ recent: [] });
  });

  it("同窗口直接 IPC 创建项目后首页重读，无须进入项目或重开窗口", async () => {
    bridge.workspaceProjectList.mockResolvedValue({ projects: [] });
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    const handler = bridge.onWorkspaceProjectsChanged.mock.calls.at(-1)?.[0];
    expect(handler).toBeTypeOf("function");
    bridge.workspaceProjectList.mockResolvedValue({ projects: [{ id: "direct-root", name: "原生同窗新项目", status: "active", kind: "development" }] });
    await act(async () => handler({ origin: "workspace", createdProjectId: "direct-root" }));
    expect(await screen.findByRole("button", { name: /原生同窗新项目/ })).toBeTruthy();
    const reads = bridge.workspaceProjectList.mock.calls.length;
    await act(async () => handler({ origin: "workspace", createdProjectId: "direct-root" }));
    expect(bridge.workspaceProjectList.mock.calls.length).toBe(reads);
  });

  it("本窗口非创建类通知不重复刷新项目列表", async () => {
    render(<WorkbenchShell />);
    expect(await screen.findByRole("heading", { name: "工作台首页", level: 2 })).toBeTruthy();
    const reads = bridge.workspaceProjectList.mock.calls.length;

    // 本窗口自己的创建已由中枢 onCreate 刷新，事件不重复触发。
    const handler = bridge.onWorkspaceProjectsChanged.mock.calls.at(-1)?.[0];
    expect(handler).toBeTypeOf("function");
    handler({ origin: "workspace" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bridge.workspaceProjectList.mock.calls.length).toBe(reads);
  });

  it("新建项目工作目录为可编辑输入框，目录选择后回填同一输入框", async () => {
    folderPicker.pickFolder.mockResolvedValue({
      status: "ok",
      path: "D:\\Projects\\demo",
    });
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    fireEvent.click(screen.getByRole("button", { name: "打开快速创建菜单" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "新建项目" }));

    const dialog = await screen.findByRole("dialog", { name: "新建项目" });
    // 宽度档位：md(520)，三行表单在窄窗内换行而不横向溢出。
    expect(dialog.classList.contains("size-md")).toBe(true);
    const rootInput = within(dialog).getByRole("textbox", {
      name: "工作目录",
    }) as HTMLInputElement;

    const pickButton = within(dialog)
      .getAllByRole("button")
      .find((button) => button.textContent === "选择目录");
    expect(pickButton).toBeTruthy();
    fireEvent.click(pickButton as HTMLButtonElement);
    await waitFor(() => expect(folderPicker.pickFolder).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(rootInput.value).toBe("D:\\Projects\\demo"));
    // 长路径完整值通过 data-tip 回显（输入框内按可视宽度截断）。
    expect(rootInput.getAttribute("data-tip")).toBe("D:\\Projects\\demo");
  });

  it("R13: 工作目录离线时先确认；取消不保存，确认后才放行", async () => {
    bridge.workspacePathCheck.mockResolvedValue({ status: "offline", path: "D:\\Missing" });
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    fireEvent.click(screen.getByRole("button", { name: "打开快速创建菜单" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "新建项目" }));
    const dialog = await screen.findByRole("dialog", { name: "新建项目" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "项目名称" }), {
      target: { value: "离线项目" },
    });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "工作目录" }), {
      target: { value: "D:\\Missing" },
    });
    // 输入路径时自动切到「关联已有目录」（不会自动切到 create_new）。
    fireEvent.click(within(dialog).getByRole("button", { name: "确认" }));

    // 目录不存在不是硬错误：先给出确认，取消则中止本次创建。
    const confirm = await screen.findByRole("dialog", { name: "工作目录不存在" });
    expect(within(confirm).getByText("工作目录当前不存在，仍要保存吗？")).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "工作目录不存在" })).toBeNull(),
    );
    expect(bridge.projectCreate).not.toHaveBeenCalled();
    // 新建项目弹层仍在，用户可以修改路径后重试。
    expect(screen.getByRole("dialog", { name: "新建项目" })).toBeTruthy();

    // 再次提交并确认「仍然保存」：按用户显式意图放行并带上原路径。
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "新建项目" })).getByRole("button", {
        name: "确认",
      }),
    );
    const reconfirm = await screen.findByRole("dialog", { name: "工作目录不存在" });
    fireEvent.click(within(reconfirm).getByRole("button", { name: "仍然保存" }));
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(1));
    expect(bridge.projectCreate.mock.calls[0][0]).toMatchObject({
      rootPath: "D:\\Missing",
    });
  });

  it("状态栏列出全部卷，并可主动刷新（复用 resource_snapshot）", async () => {
    bridge.resourceSnapshot
      .mockResolvedValueOnce({
        disks: [
          { volume: "D:", kind: "fixed", totalBytes: 100, availableBytes: 27 * 1024 ** 3 },
          { volume: "C:", kind: "fixed", totalBytes: 100, availableBytes: 91 * 1024 ** 3 },
          { volume: "E:", kind: "remote", totalBytes: null, availableBytes: null },
        ],
      })
      .mockResolvedValueOnce({
        disks: [
          { volume: "D:", kind: "fixed", totalBytes: 100, availableBytes: 27 * 1024 ** 3 },
          { volume: "C:", kind: "fixed", totalBytes: 100, availableBytes: 80 * 1024 ** 3 },
          { volume: "E:", kind: "remote", totalBytes: null, availableBytes: null },
        ],
      });
    // 前面的用例也会挂载外壳并读到默认拒绝；只统计本用例的调用。
    bridge.resourceSnapshot.mockClear();
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    const statusbar = screen.getByRole("contentinfo");
    await waitFor(() => {
      expect(
        within(statusbar).getByText(
          "C: 剩余 91.00 GB · D: 剩余 27.00 GB · E: 暂不可用",
        ),
      ).toBeTruthy();
    });
    expect(bridge.resourceSnapshot.mock.calls.length).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "刷新磁盘剩余空间" }));
    await waitFor(() => {
      expect(
        within(statusbar).getByText(
          "C: 剩余 80.00 GB · D: 剩余 27.00 GB · E: 暂不可用",
        ),
      ).toBeTruthy();
    });
    expect(bridge.resourceSnapshot).toHaveBeenCalledTimes(2);
  });

  it("渲染四边与四角缩放热区：Win32 圆角裁剪后仍可拖拽边框改变窗口大小", async () => {
    const { container } = render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    // 工作台窗口 decorations(false) + WebView2 铺满内容区 + SetWindowRgn 圆角裁剪，
    // 原生边框与 4×4 角热区都收不到命中；四条 8px 边热区与四个 12px 角热区
    // 必须随外壳一起渲染，角热区压在边热区之上。
    expect(container.querySelectorAll(".resize-grip")).toHaveLength(8);
    for (const grip of ["n", "s", "w", "e", "tl", "tr", "bl", "br"]) {
      expect(container.querySelector(`.grip-${grip}`)).toBeTruthy();
    }
  });

  it("顶栏是可拖区：deep 拖动语义 + 抓取手型类 + 视觉主题入口", async () => {
    const { container } = render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    const header = container.querySelector("header.wb-topbar");
    expect(header).toBeTruthy();
    expect(header!.getAttribute("data-tauri-drag-region")).toBe("deep");
    // `.ui-drag-surface` = 悬停 grab；`.ui-drag-session.is-dragging` = 拖动中 grabbing
    // （与主窗口标题栏、胶囊轨道同一套样式语义）。
    expect(header!.className).toContain("ui-drag-surface");
    expect(header!.className).toContain("ui-drag-session");
    expect(
      screen.getByRole("button", { name: "视觉主题（当前：柔光玻璃）" }),
    ).toBeTruthy();
  });

  it("顶栏按下进入 is-dragging（grabbing 语义），松开立即复位", async () => {
    const { container } = render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    const header = container.querySelector("header.wb-topbar") as HTMLElement;
    const brand = header.querySelector(".wb-brand-name") as HTMLElement;
    brand.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, composed: true }),
    );
    expect(header.classList.contains("is-dragging")).toBe(true);

    document.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, button: 0, buttons: 0, composed: true }),
    );
    expect(header.classList.contains("is-dragging")).toBe(false);
  });

  it("点击侧栏切换到任务页并持久化工作台路由", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    const nav = screen.getByRole("navigation", { name: "工作台功能导航" });
    fireEvent.click(within(nav).getByRole("button", { name: "任务" }));

    expect(await screen.findByTestId("tasks-panel")).toBeTruthy();
    await waitFor(() => {
      expect(useSettingsStore.getState().update).toHaveBeenCalledWith(
        expect.objectContaining({
          workbench_layout: expect.objectContaining({ route: "tasks" }),
        }),
      );
    });
  });

  it("切换路由不卸载已访问页面（保活以保留草稿与滚动位置）", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    const nav = screen.getByRole("navigation", { name: "工作台功能导航" });
    fireEvent.click(within(nav).getByRole("button", { name: "任务" }));
    expect(await screen.findByTestId("tasks-panel")).toBeTruthy();

    fireEvent.click(within(nav).getByRole("button", { name: "Agent" }));
    expect(await screen.findByTestId("agents-panel")).toBeTruthy();
    // 任务页仍在 DOM 中，只是被 hidden 槽位隐藏。
    const tasks = screen.getByTestId("tasks-panel");
    const slot = tasks.closest(".wb-route") as HTMLElement;
    expect(slot.hidden).toBe(true);
  });

  it("Tauri 事件丢失时，Rust 页面 ping 仍能拉取队列并回执", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    bridge.workbenchTakeNav.mockResolvedValue({
      requestId: 9001,
      target: { tab: "agents" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    expect(await screen.findByTestId("agents-panel")).toBeTruthy();
    expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
      requestId: 9001,
      status: "succeeded",
      error: null,
    });
  });

  it("跨窗搜索定位（locate）：切页后写入本窗口 pendingLocate，由目标模块精确落到条目", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    useGlobalSearchStore.setState({ pendingLocate: null });

    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9170,
      target: {
        tab: "tasks",
        locate: {
          category: "tasks",
          id: "t-42",
          kind: "task",
          parentId: null,
          workspaceProjectId: null,
          keyword: "报告",
        },
      },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9170,
        status: "succeeded",
        error: null,
      }),
    );
    expect(useUiStore.getState().tab).toBe("tasks");
    expect(useGlobalSearchStore.getState().pendingLocate).toMatchObject({
      category: "tasks",
      id: "t-42",
      kind: "task",
      parentId: null,
      keyword: "报告",
    });
  });

  it("跨窗搜索定位目标无效时明确拒绝，不悄悄只切页", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9171,
      target: { tab: "tasks", locate: { category: "unknown", id: "x" } },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9171,
        status: "failed",
        error: expect.stringContaining("搜索结果定位目标无效"),
      }),
    );
  });

  it("一次 ping 拉空积压队列：页面重载期间错过的请求也会被处理并回执", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    bridge.workbenchTakeNav
      .mockResolvedValueOnce({ requestId: 9101, target: { tab: "tasks" } })
      .mockResolvedValueOnce({ requestId: 9102, target: { tab: "agents" } })
      .mockResolvedValue(null);
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    expect(await screen.findByTestId("agents-panel")).toBeTruthy();
    expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
      requestId: 9101,
      status: "succeeded",
      error: null,
    });
    expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
      requestId: 9102,
      status: "succeeded",
      error: null,
    });
  });

  it("objectId（诊断操作链）：写入本窗口一次性意图并回执 succeeded", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9151,
      target: { tab: "diagnostics", objectId: "op-77" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9151,
        status: "succeeded",
        error: null,
      }),
    );
    // 意图写在**工作台窗口**的 store：DiagnosticsCenterPanel 消费 token 完成定位。
    expect(useUiStore.getState().diagnosticsOperationRequest?.operationId).toBe("op-77");
  });

  it("objectId（规划功能）缺项目上下文时明确拒绝，不悄悄丢弃 ID", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9152,
      target: { tab: "roadmap", objectId: "f1" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9152,
        status: "failed",
        error: expect.stringContaining("规划功能定位需要项目上下文"),
      }),
    );
    expect(useUiStore.getState().roadmapFocusRequest).toBeNull();
  });

  it("ADR-0027：带项目的 roadmap 深链适配到工作空间项目管理层，不指向已退役的项目中枢", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    useUiStore.setState({ roadmapFocusRequest: null });

    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9154,
      target: { tab: "roadmap", projectId: "p1", objectId: "f1" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9154,
        status: "succeeded",
        error: null,
      }),
    );
    // 旧深链不再打开 roadmap 页：路由落到工作空间，由公共「项目管理」模块承载。
    await waitFor(() => expect(useUiStore.getState().tab).toBe("workspace"));
    expect(useUiStore.getState().roadmapFocusRequest).toMatchObject({
      projectId: "p1",
      featureId: "f1",
    });
  });

  it.each([undefined, "feature-b"])("把指定计划及其可选功能交给项目工作空间定位（%s）", async (featureId) => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9160,
      target: { tab: "roadmap", projectId: "p1", sub: "plan:plan-b", objectId: featureId },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
      requestId: 9160, status: "succeeded", error: null,
    }));
    expect(useUiStore.getState().tab).toBe("workspace");
    expect(useUiStore.getState().roadmapFocusRequest).toMatchObject({
      projectId: "p1", planId: "plan-b", featureId,
    });
  });

  it("apps + objectId=add：真实导航成功后写入添加弹层意图（P1-1）", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    useUiStore.setState({ appsAddRequest: null });

    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9153,
      target: { tab: "apps", objectId: "add" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9153,
        status: "succeeded",
        error: null,
      }),
    );
    // 意图写在**工作台窗口**的 store：AppsPanel 消费 token 打开添加弹层；
    // 导航失败/取消不会走到这里，意图不残留。
    expect(useUiStore.getState().appsAddRequest).not.toBeNull();
  });

  it("apps 携带未知 objectId 时明确拒绝，不悄悄丢弃（P1-1）", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    useUiStore.setState({ appsAddRequest: null });

    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9154,
      target: { tab: "apps", objectId: "delete-app-1" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9154,
        status: "failed",
        error: expect.stringContaining("工作台暂不支持对象级定位"),
      }),
    );
    expect(useUiStore.getState().appsAddRequest).toBeNull();
  });

  // ── P0 / P1 导航事务回归 ─────────────────────────────────────────────

  const projects = [
    { id: "A", name: "项目 A", kind: "general", status: "active", itemCount: 0, taskLinkCount: 0 },
    { id: "B", name: "项目 B", kind: "general", status: "active", itemCount: 0, taskLinkCount: 0 },
  ];

  async function renderWithProjects(): Promise<void> {
    bridge.workspaceProjectList.mockResolvedValue({ projects });
    useSettingsStore.setState({
      settings: { ...SETTINGS, workspace_active_project: "A" } as never,
    });
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    await waitFor(() =>
      expect(screen.getByRole("combobox").textContent).toContain("项目 A"),
    );
  }

  function registerDirtyGuard(): { unregister: () => void; discarded: () => boolean } {
    let discarded = false;
    const unregister = registerTabGuard({
      id: "test-draft",
      label: () => "测试草稿",
      isDirty: () => true,
      isBusy: () => false,
      discard: () => {
        discarded = true;
      },
    });
    return { unregister, discarded: () => discarded };
  }

  it("场景 A：项目导航被草稿拦截，取消后仍停留项目 A 且不写活跃项目", async () => {
    await renderWithProjects();
    const guard = registerDirtyGuard();
    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9201,
      target: { tab: "workspace", projectId: "B" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9201,
        status: "pending",
        error: null,
      }),
    );
    expect(bridge.workspaceSetActiveProject).not.toHaveBeenCalled();

    useUiStore.getState().cancelPendingTab();
    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9201,
        status: "cancelled",
        error: null,
      }),
    );
    expect(bridge.workspaceSetActiveProject).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox").textContent).toContain("项目 A");
    guard.unregister();
  });

  it("场景 B：草稿确认后才提交项目 B，并对外回执 succeeded", async () => {
    await renderWithProjects();
    const guard = registerDirtyGuard();
    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9202,
      target: { tab: "workspace", projectId: "B" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9202,
        status: "pending",
        error: null,
      }),
    );

    useUiStore.getState().confirmPendingTab();
    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9202,
        status: "succeeded",
        error: null,
      }),
    );
    expect(guard.discarded()).toBe(true);
    expect(bridge.workspaceSetActiveProject).toHaveBeenCalledWith("B");
    await waitFor(() =>
      expect(screen.getByRole("combobox").textContent).toContain("项目 B"),
    );
    guard.unregister();
  });

  it("场景 C：taskId 不在列表时按 ID 读取并打开真实任务上下文", async () => {
    const hidden = { id: "t-hidden", title: "被筛选隐藏的任务" };
    bridge.fetchTask.mockResolvedValue(hidden as never);
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9301,
      target: { tab: "tasks", taskId: "t-hidden" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9301,
        status: "succeeded",
        error: null,
      }),
    );
    expect(bridge.fetchTask).toHaveBeenCalledWith("t-hidden");
    expect(useUiStore.getState().context.task?.id).toBe("t-hidden");
  });

  it("缓存中同名任务不会替代 ID 回读，缓存中已删除对象也不打开", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    useTasksStore.setState({ tasks: [{ id: "a", title: "同名" }, { id: "b", title: "同名" }] as never });
    bridge.fetchTask.mockRejectedValue(new AppError("目标不存在", { code: "NOT_FOUND" }));
    bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9303, target: { tab: "tasks", taskId: "b" } });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9303, status: "failed", error: "该任务已删除，无法打开" }));
    expect(bridge.fetchTask).toHaveBeenCalledWith("b");
    expect(useUiStore.getState().context.open).toBe(false);
    expect(screen.getByRole("heading", { name: "工作台首页", level: 2 }).closest("[hidden]")).toBeNull();
  });

  it("数据库失败保留原页面并回执真实原因，不误报删除", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.fetchTask.mockRejectedValue(new AppError("数据库暂时不可用", { code: "DATABASE_BUSY" }));
    bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9304, target: { tab: "tasks", taskId: "busy" } });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9304, status: "failed", error: expect.stringContaining("数据库暂时不可用") }));
    expect(useUiStore.getState().context.open).toBe(false);
    expect(screen.getByRole("heading", { name: "工作台首页", level: 2 }).closest("[hidden]")).toBeNull();
  });

  it("草稿确认期间任务被删除，恢复原页面而不打开旧缓存", async () => {
    bridge.fetchTask.mockResolvedValueOnce({ id: "gone-after-confirm", title: "待确认任务" });
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    const unregister = registerTabGuard({ id: "task-gone-guard", label: () => "草稿", isBusy: () => false, isDirty: () => true, discard: vi.fn() });
    try {
      bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9306, target: { tab: "tasks", taskId: "gone-after-confirm" } });
      window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
      await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9306, status: "pending", error: null }));
      bridge.fetchTask.mockRejectedValue(new AppError("目标不存在", { code: "NOT_FOUND" }));
      act(() => useUiStore.getState().confirmPendingTab());
      await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9306, status: "failed", error: "该任务已删除，无法打开" }));
      expect(useUiStore.getState().context.open).toBe(false);
      expect(screen.getByRole("heading", { name: "工作台首页", level: 2 }).closest("[hidden]")).toBeNull();
    } finally { unregister(); }
  });

  it("任务回读期间手动离开首页，迟到结果不会抢回任务页", async () => {
    let resolveTask!: (task: { id: string; title: string }) => void;
    bridge.fetchTask.mockReturnValue(new Promise((resolve) => { resolveTask = resolve; }));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9305, target: { tab: "tasks", taskId: "slow" } });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() => expect(bridge.fetchTask).toHaveBeenCalledWith("slow"));
    act(() => useUiStore.getState().setTab("agents", { force: true }));
    await act(async () => { resolveTask({ id: "slow", title: "迟到任务" }); });
    await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9305, status: "cancelled", error: null }));
    expect(useUiStore.getState().tab).toBe("agents");
    expect(useUiStore.getState().context.open).toBe(false);
  });

  it("连续导航的晚响应不会覆盖后来已打开的任务", async () => {
    let resolveFirst!: (task: { id: string; title: string }) => void;
    bridge.fetchTask.mockImplementation((id: string) => id === "first"
      ? new Promise((resolve) => { resolveFirst = resolve; })
      : Promise.resolve({ id: "second", title: "同名任务" }));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9307, target: { tab: "tasks", taskId: "first" } });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() => expect(bridge.fetchTask).toHaveBeenCalledWith("first"));
    bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9308, target: { tab: "tasks", taskId: "second" } });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() => expect(useUiStore.getState().context.task?.id).toBe("second"));
    await act(async () => { resolveFirst({ id: "first", title: "同名任务" }); });
    await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9307, status: "cancelled", error: null }));
    expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9308, status: "succeeded", error: null });
    expect(useUiStore.getState().context.task?.id).toBe("second");
  });

  it("任务编辑深链读取真实任务后在工作台打开编辑器", async () => {
    useUiStore.getState().closeEditor();
    bridge.fetchTask.mockResolvedValue({ id: "edit-hidden", title: "编辑目标" });
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9351, target: { tab: "tasks", taskId: "edit-hidden", sub: "edit-task" } });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9351, status: "succeeded", error: null }));
    expect(useUiStore.getState().editor.task?.id).toBe("edit-hidden");
    expect(useUiStore.getState().editor.open).toBe(true);
  });

  it("同页新建任务也保护草稿，取消不覆盖编辑器或留下创建意图", async () => {
    useUiStore.getState().closeEditor();
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    useUiStore.getState().setTab("tasks", { force: true });
    const unregister = registerTabGuard({ id: "new-task-guard", label: () => "草稿", isBusy: () => false, isDirty: () => true, discard: vi.fn() });
    try {
      bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9352, target: { tab: "tasks", sub: "new-task" } });
      window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
      await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9352, status: "pending", error: null }));
      expect(useUiStore.getState().editor.open).toBe(false);
      act(() => useUiStore.getState().cancelPendingTab());
      await waitFor(() => expect(bridge.workbenchNavAck).toHaveBeenCalledWith({ requestId: 9352, status: "cancelled", error: null }));
      expect(useUiStore.getState().editor.open).toBe(false);
    } finally { unregister(); }
  });

  it("Agent 通知和逐项粘贴深链在工作台保留精确意图", async () => {
    useUiStore.getState().clearAgentFocus();
    useUiStore.getState().clearClipboardPasteRequest();
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9353, target: { tab: "agents", sourceId: "s", sessionId: "session", refId: "run" } });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() => expect(useUiStore.getState().agentFocus).toMatchObject({ sourceId: "s", sessionId: "session", refId: "run" }));
    bridge.workbenchTakeNav.mockResolvedValueOnce({ requestId: 9354, target: { tab: "clipboard", sub: "paste-group", objectId: "group-8" } });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() => expect(useUiStore.getState().clipboardPasteRequest?.groupId).toBe("group-8"));
  });

  it("场景 C-失败：任务不存在时回执 failed，不伪装成定位成功", async () => {
    bridge.fetchTask.mockRejectedValue(new Error("任务不存在: t-gone"));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9302,
      target: { tab: "workbench", taskId: "t-gone" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9302,
        status: "failed",
        error: expect.stringContaining("无法定位任务 t-gone"),
      }),
    );
  });

  it("objectId/sub 无消费者或目标不支持时明确拒绝，不悄悄丢弃", async () => {
    bridge.workbenchTakeNav
      .mockResolvedValueOnce({
        requestId: 9401,
        target: { tab: "tasks", objectId: "obj-1" },
      })
      .mockResolvedValueOnce({
        requestId: 9402,
        target: { tab: "tasks", sub: "notes" },
      });
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9401,
        status: "failed",
        error: expect.stringContaining("对象级定位"),
      }),
    );
    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9402,
        status: "failed",
        error: expect.stringContaining("sub 仅支持"),
      }),
    );
  });

  it("场景 D：pending 旧请求被新导航取代时按 cancelled 收敛，新目标生效", async () => {
    await renderWithProjects();
    const guard = registerDirtyGuard();
    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9501,
      target: { tab: "agents" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9501,
        status: "pending",
        error: null,
      }),
    );

    // 用户先解决草稿（例如保存完成），随后发起新的导航。
    guard.unregister();
    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9502,
      target: { tab: "tasks" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9501,
        status: "cancelled",
        error: null,
      }),
    );
    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9502,
        status: "succeeded",
        error: null,
      }),
    );
  });
});

// ── 沉浸式工作空间 P0（ADR-0013）──────────────────────────────────────────
//
// 壳层职责只有三件事：算有效沉浸态、在顶栏提供模式开关与「全局功能」召回、
// 把有效态传给项目工作空间。偏好写库失败时不得显示假成功。

describe("沉浸式工作空间（P0 / ADR-0013）", () => {
  const PROJECT = {
    id: "A",
    name: "项目 A",
    kind: "novel",
    status: "active",
    itemCount: 0,
    taskLinkCount: 0,
  };

  function root(): HTMLElement {
    const element = document.querySelector(".wb-root");
    expect(element).toBeTruthy();
    return element as HTMLElement;
  }

  function layoutPatch(): Record<string, unknown> {
    const update = useSettingsStore.getState().update as unknown as {
      mock: { calls: Array<[{ workbench_layout?: Record<string, unknown> }]> };
    };
    const call = update.mock.calls.at(-1)?.[0];
    return (call?.workbench_layout ?? {}) as Record<string, unknown>;
  }

  /**
   * 直接以「已选中项目 + workspace 路由」启动。
   * `presentation` 传 null 模拟 v1 老配置（没有 workspacePresentation 字段）。
   */
  async function renderWorkspace(presentation: "global" | "immersive" | null): Promise<void> {
    bridge.workspaceProjectList.mockResolvedValue({ projects: [PROJECT] });
    useSettingsStore.setState({
      settings: {
        ...SETTINGS,
        workspace_active_project: "A",
        workbench_layout: {
          version: presentation === null ? 1 : 2,
          route: "workspace",
          projectId: "A",
          detailOpen: true,
          navWidth: 224,
          detailWidth: 320,
          ...(presentation === null ? {} : { workspacePresentation: presentation }),
        },
      } as never,
      // 真实设置 store 的 update 会写库并回填完整快照：这里用同语义替身，
      // 让「点按钮 → 偏好落库 → 有效态变化」整条链路可断言。
      update: vi.fn(async (patch: Record<string, unknown>) => {
        const current = (useSettingsStore.getState().settings ?? {}) as Record<string, unknown>;
        const next = { ...current, ...patch };
        useSettingsStore.setState({ settings: next as never });
        return next;
      }) as never,
    });
    render(<WorkbenchShell />);
    // 项目上下文恢复完成后再断言，避免与启动读竞态。
    await waitFor(() =>
      expect(screen.getByRole("combobox").textContent).toContain("项目 A"),
    );
  }

  it("默认（global）停在项目工作空间也不进入沉浸：只出现入口按钮", async () => {
    await renderWorkspace("global");
    expect(root().hasAttribute("data-workspace-immersive")).toBe(false);
    expect(screen.queryByRole("button", { name: "打开全局功能菜单" })).toBeNull();
    // 全局导航仍在（Global 模式不改导航结构）。
    expect(screen.getByRole("navigation", { name: "工作台功能导航" })).toBeTruthy();
  });

  it("点击入口：写入 workspacePresentation 并进入有效沉浸态", async () => {
    await renderWorkspace("global");
    fireEvent.click(screen.getByRole("button", { name: "沉浸模式" }));

    await waitFor(() => expect(root().getAttribute("data-workspace-immersive")).toBe("true"));
    // 只改模式，不动 route / 项目 / 分栏（否则进出沉浸会顺带改布局）。
    await waitFor(() => {
      const patch = layoutPatch();
      expect(patch.workspacePresentation).toBe("immersive");
      expect(patch.route).toBe("workspace");
      expect(patch.projectId).toBe("A");
      expect(patch.navWidth).toBe(224);
      expect(patch.detailWidth).toBe(320);
    });
    // 隐藏全局导航后仍有等价召回入口。
    expect(screen.getByRole("button", { name: "打开全局功能菜单" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "退出沉浸" })).toBeTruthy();
    // 模式开关固定在组内第一位：沉浸态的「全部功能」只能排在它后面，
    // 否则 Global / Immersive 切换时按钮会被前置菜单推着横向跳动。
    const exit = screen.getByRole("button", { name: "退出沉浸" });
    const features = screen.getByRole("button", { name: "打开全局功能菜单" });
    expect(exit.parentElement).toBe(features.parentElement);
    expect(exit.parentElement?.firstElementChild).toBe(exit);
  });

  it("v1 老配置（无 workspacePresentation）按 global 处理，界面不变", async () => {
    await renderWorkspace(null);
    expect(root().hasAttribute("data-workspace-immersive")).toBe(false);
    // 迁移不制造噪音：没有写入失败/回退提示，只是按默认呈现。
    expect(screen.getByRole("button", { name: "沉浸模式" })).toBeTruthy();
  });

  it("离开 workspace 自动回退全局导航，但偏好保留（回到项目再恢复）", async () => {
    await renderWorkspace("immersive");
    await waitFor(() => expect(root().getAttribute("data-workspace-immersive")).toBe("true"));

    fireEvent.click(screen.getByRole("button", { name: "任务" }));
    expect(await screen.findByTestId("tasks-panel")).toBeTruthy();

    await waitFor(() => expect(root().hasAttribute("data-workspace-immersive")).toBe(false));
    expect(screen.queryByRole("button", { name: "打开全局功能菜单" })).toBeNull();
    // 偏好没被改写：回到工作空间仍按沉浸呈现。
    const settings = useSettingsStore.getState().settings as {
      workbench_layout: { workspacePresentation: string };
    };
    expect(settings.workbench_layout.workspacePresentation).toBe("immersive");
    // 入口本身不随路由消失：用户在任务页也能看到并再次进入。
    expect(screen.getByRole("button", { name: "沉浸模式" })).toBeTruthy();
  });

  it("非 workspace 路由点入口：既落偏好也把用户带到项目工作空间", async () => {
    await renderWorkspace("global");
    fireEvent.click(screen.getByRole("button", { name: "任务" }));
    expect(await screen.findByTestId("tasks-panel")).toBeTruthy();

    // 文件/任务/首页这类页面同样能看到切换入口（否则用户找不到开关）。
    fireEvent.click(screen.getByRole("button", { name: "沉浸模式" }));

    await waitFor(() => expect(root().getAttribute("data-workspace-immersive")).toBe("true"));
    expect(screen.getByRole("button", { name: "退出沉浸" })).toBeTruthy();
    expect(layoutPatch().workspacePresentation).toBe("immersive");
  });

  it("沉浸态「全局功能」菜单复用注册中心，可直接召回并撤销沉浸", async () => {
    await renderWorkspace("immersive");
    await waitFor(() => expect(root().getAttribute("data-workspace-immersive")).toBe("true"));

    fireEvent.click(screen.getByRole("button", { name: "打开全局功能菜单" }));
    const menu = await screen.findByRole("menu");
    const labels = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(labels).toEqual(expect.arrayContaining(["任务", "Agent"]));

    fireEvent.click(within(menu).getByRole("menuitem", { name: "任务" }));
    expect(await screen.findByTestId("tasks-panel")).toBeTruthy();
    await waitFor(() => expect(root().hasAttribute("data-workspace-immersive")).toBe(false));
  });

  it("写入失败：不显示假成功，仍是 Global 呈现", async () => {
    await renderWorkspace("global");
    const update = useSettingsStore.getState().update as unknown as ReturnType<typeof vi.fn>;
    update.mockRejectedValueOnce(new Error("数据库繁忙"));

    fireEvent.click(screen.getByRole("button", { name: "沉浸模式" }));
    await waitFor(() => expect(update).toHaveBeenCalled());

    expect(root().hasAttribute("data-workspace-immersive")).toBe(false);
    expect(screen.getByRole("button", { name: "沉浸模式" })).toBeTruthy();
  });

  it("全局菜单提供 Profile 专属快速创建，并预选当前项目类型", async () => {
    await renderWorkspace("immersive");
    await waitFor(() => expect(root().getAttribute("data-workspace-immersive")).toBe("true"));

    fireEvent.click(screen.getByRole("button", { name: "打开全局功能菜单" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "新建「小说」项目" }));

    const dialog = await screen.findByRole("dialog", { name: "新建项目" });
    // 预选不等于锁定：类型仍可改，但默认就是当前 Profile，避免从通用入口重选。
    expect(within(dialog).getByRole("combobox", { name: "项目类型" }).textContent).toContain("小说");
  });

  it("全局菜单「最近访问」显示本机记录过的入口", async () => {
    window.localStorage.setItem(
      "taskdock.workbench.recentFeatures.v1",
      JSON.stringify(["agents"]),
    );
    await renderWorkspace("immersive");
    await waitFor(() => expect(root().getAttribute("data-workspace-immersive")).toBe("true"));

    fireEvent.click(screen.getByRole("button", { name: "打开全局功能菜单" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "最近访问 · Agent" })).toBeTruthy();
  });

  it("快捷键事件走同一条 togglePresentation 路径", async () => {
    await renderWorkspace("global");
    window.dispatchEvent(new CustomEvent("taskdock:workbench-immersive-toggle"));
    await waitFor(() => expect(layoutPatch().workspacePresentation).toBe("immersive"));
    await waitFor(() => expect(root().getAttribute("data-workspace-immersive")).toBe("true"));
  });

  it("沉浸态把全局搜索收敛到当前项目；退出沉浸自动回到全局", async () => {
    await renderWorkspace("immersive");
    await waitFor(() => expect(root().getAttribute("data-workspace-immersive")).toBe("true"));
    await waitFor(() =>
      expect(useGlobalSearchStore.getState().scopeProjectId).toBe("A"),
    );
    expect(useGlobalSearchStore.getState().scopeProjectName).toBe("项目 A");
    // 未点开搜索前也能看出范围，避免用户误以为仍是全局搜索。
    expect(screen.getByRole("search").textContent).toContain("当前项目");

    // 退出沉浸只改呈现偏好：搜索作用域必须同步清空，避免全局入口被静默限制。
    fireEvent.click(screen.getByRole("button", { name: "退出沉浸" }));
    await waitFor(() => expect(root().hasAttribute("data-workspace-immersive")).toBe(false));
    await waitFor(() => expect(useGlobalSearchStore.getState().scopeProjectId).toBeNull());
  });
});

describe("WorkbenchShell 创建幂等（§九 参数摘要派生 requestId）", () => {
  beforeEach(() => {
    bridge.projectCreate.mockClear();
  });

  const created = (id: string) => ({
    project: { id, name: "项目" },
    activePlan: { id: `plan-${id}` },
    provisioningStatus: "metadata_only",
  });

  async function openCreateDialog(name: string): Promise<HTMLElement> {
    fireEvent.click(screen.getByRole("button", { name: "打开快速创建菜单" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "新建项目" }));
    const dialog = await screen.findByRole("dialog", { name: "新建项目" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "项目名称" }), {
      target: { value: name },
    });
    return dialog;
  }

  function submit(dialog: HTMLElement) {
    fireEvent.click(within(dialog).getByRole("button", { name: "确认" }));
  }

  function requestIdOf(call: number): string {
    return bridge.projectCreate.mock.calls[call][0].clientRequestId;
  }

  const chooseKind = async (dialog: HTMLElement, kind: string) => {
    fireEvent.click(within(dialog).getByRole("combobox", { name: "项目类型" }));
    fireEvent.click(await screen.findByRole("option", { name: kind }));
  };

  const generateIdea = (dialog: HTMLElement, idea: string) => {
    fireEvent.change(within(dialog).getByRole("textbox", { name: "项目想法" }), { target: { value: idea } });
    fireEvent.click(within(dialog).getByRole("button", { name: "生成草案" }));
  };

  it("生成游戏草案后锁定类型与重复生成，取消项保留，提交和失败重试都按游戏草案", async () => {
    bridge.projectCreate.mockRejectedValueOnce(new Error("超时")).mockResolvedValueOnce(created("p-game"));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    const dialog = await openCreateDialog("游戏垂直切片");
    await chooseKind(dialog, "游戏");
    generateIdea(dialog, "我想开发一款 2D Roguelike 游戏，先完成试玩版本。");
    const preview = within(dialog).getByLabelText("创建草案预览");
    expect(preview.textContent).toMatch(/类型\s*游戏/);
    const excluded = within(preview).getAllByRole("checkbox")[0] as HTMLInputElement;
    fireEvent.click(excluded);
    expect(excluded.checked).toBe(false);
    const kind = within(dialog).getByRole("combobox", { name: "项目类型" }) as HTMLButtonElement;
    expect(kind.disabled || kind.getAttribute("aria-disabled") === "true").toBe(true);
    expect((within(dialog).getByRole("button", { name: "生成草案" }) as HTMLButtonElement).disabled).toBe(true);
    expect(excluded.checked).toBe(false);
    submit(dialog);
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(1));
    const sent = bridge.projectCreate.mock.calls[0][0];
    expect(sent.kind).toBe("game");
    expect(sent.phases.length).toBeGreaterThan(0);
    expect(sent.phases.map((phase: { name: string }) => phase.name)).not.toContain("世界观");
    await waitFor(() => expect((within(dialog).getByRole("button", { name: "确认" }) as HTMLButtonElement).disabled).toBe(false));
    submit(dialog);
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(2));
    expect(bridge.projectCreate.mock.calls[1][0]).toEqual(sent);
  });

  it("显式清除游戏草案后可以改选小说，并提交小说的阶段", async () => {
    bridge.projectCreate.mockResolvedValueOnce(created("p-novel"));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    const dialog = await openCreateDialog("跨类型测试");
    await chooseKind(dialog, "游戏");
    generateIdea(dialog, "做一个单机游戏的关卡原型。");
    fireEvent.click(within(dialog).getByRole("button", { name: "清除草案" }));
    expect(within(dialog).queryByLabelText("创建草案预览")).toBeNull();
    await chooseKind(dialog, "小说");
    generateIdea(dialog, "我想写一部以世界观和人物塑造为重点的长篇小说。");
    expect(within(dialog).getByLabelText("创建草案预览").textContent).toMatch(/类型\s*小说/);
    submit(dialog);
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(1));
    const request = bridge.projectCreate.mock.calls[0][0];
    expect(request.kind).toBe("novel");
    expect(request.phases.map((phase: { name: string }) => phase.name)).toContain("世界观");
    expect(request.goal).toContain("长篇小说");
    expect(request.goals[0].title).toBe(request.goal);
  });

  it("清除草案仅移除预填的资料，保留用户手工填写和改过的目标", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    const dialog = await openCreateDialog("手工项目名称");
    await chooseKind(dialog, "游戏");
    generateIdea(dialog, "开发一款冒险游戏，先完成可玩原型。");
    const goal = within(dialog).getByPlaceholderText("一句话说明这个项目要达成什么");
    fireEvent.change(goal, { target: { value: "保持范围可验收" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "清除草案" }));
    expect((goal as HTMLInputElement).value).toBe("保持范围可验收");
    expect(within(dialog).getByDisplayValue("手工项目名称")).toBeTruthy();
  });

  it("锁定已生成草案的想法；清除后使用更新后的文本生成并提交", async () => {
    bridge.projectCreate.mockResolvedValueOnce(created("p-idea"));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    const dialog = await openCreateDialog("手填项目");
    const idea = within(dialog).getByRole("textbox", { name: "项目想法" }) as HTMLTextAreaElement;
    generateIdea(dialog, "第一版：写一本关于山城旅行的小说原型。");
    expect(idea.disabled).toBe(true);
    expect(within(dialog).getByText("先清除草案，再修改原始想法。")).toBeTruthy();
    expect(idea.value).toContain("第一版");
    fireEvent.click(within(dialog).getByRole("button", { name: "清除草案" }));
    expect(idea.disabled).toBe(false);
    expect(within(dialog).getByDisplayValue("手填项目")).toBeTruthy();
    generateIdea(dialog, "第二版：搭建山区气象资料的检索网站。");
    expect(idea.disabled).toBe(true);
    submit(dialog);
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(1));
    const request = bridge.projectCreate.mock.calls[0][0];
    expect(request.goal).toContain("第二版");
    expect(request.goal).not.toContain("第一版");
    expect(request.goals[0].title).toBe(request.goal);
  });

  it("失败后原参数重试 → 两次调用 clientRequestId 相同（后端幂等返回原项目）", async () => {
    bridge.projectCreate
      .mockRejectedValueOnce(new Error("超时"))
      .mockResolvedValueOnce(created("p1"));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    submit(await openCreateDialog("幂等项目"));
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(1));
    // 失败：弹层保留，参数未变，直接重试。
    submit(await screen.findByRole("dialog", { name: "新建项目" }));
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(2));

    expect(requestIdOf(1)).toBe(requestIdOf(0));
  });

  it("失败后修改项目名称再提交 → clientRequestId 变化", async () => {
    bridge.projectCreate
      .mockRejectedValueOnce(new Error("失败"))
      .mockResolvedValueOnce(created("p2"));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    const dialog = await openCreateDialog("初稿名称");
    submit(dialog);
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(1));

    const retry = await screen.findByRole("dialog", { name: "新建项目" });
    fireEvent.change(within(retry).getByRole("textbox", { name: "项目名称" }), {
      target: { value: "改后名称" },
    });
    submit(retry);
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(2));

    expect(requestIdOf(1)).not.toBe(requestIdOf(0));
  });

  it("创建成功后再创建另一个项目 → clientRequestId 变化（成功清空缓存）", async () => {
    bridge.projectCreate
      .mockResolvedValueOnce(created("p1"))
      .mockResolvedValueOnce(created("p2"));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    submit(await openCreateDialog("第一个项目"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新建项目" })).toBeNull(),
    );

    submit(await openCreateDialog("第二个项目"));
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(2));

    expect(requestIdOf(1)).not.toBe(requestIdOf(0));
  });

  it("处理中名称输入 disabled（防改参数破坏幂等重试）", async () => {
    let resolveCreate!: (value: unknown) => void;
    bridge.projectCreate.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    submit(await openCreateDialog("进行中项目"));
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(1));

    const busy = await screen.findByRole("dialog", { name: "新建项目" });
    const nameInput = within(busy).getByRole("textbox", {
      name: "项目名称",
    }) as HTMLInputElement;
    expect(nameInput.disabled).toBe(true);

    // 收尾放行，避免悬挂 promise 干扰后续用例。
    resolveCreate(created("p9"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新建项目" })).toBeNull(),
    );
  });

  it("取消关闭弹窗后重开：参数未变时 requestId 保持（缓存只在成功后清空）", async () => {
    bridge.projectCreate
      .mockRejectedValueOnce(new Error("第一次失败"))
      .mockResolvedValueOnce(created("p3"));
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });

    submit(await openCreateDialog("取消重试项目"));
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(1));

    // 取消关闭弹窗（非成功路径，不清缓存），重新打开后名称仍保留。
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "新建项目" })).getByRole("button", {
        name: "取消",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新建项目" })).toBeNull(),
    );
    // 重新打开并填入同一名称 → 参数摘要不变 → 复用同一 requestId。
    submit(await openCreateDialog("取消重试项目"));
    await waitFor(() => expect(bridge.projectCreate).toHaveBeenCalledTimes(2));

    expect(requestIdOf(1)).toBe(requestIdOf(0));
  });
});

describe("WorkbenchShell 快速捕获事件（P1-01）", () => {
  type CreatedPayload = {
    kind: "task" | "todo" | "text" | "link" | "idea";
    id: string;
    task_id: string | null;
    status: string;
  };
  let handler: ((payload: CreatedPayload) => void) | undefined;
  let unlisten: ReturnType<typeof vi.fn>;
  const refreshTasks = vi.fn(async () => {});
  const refreshAfterCreated = vi.fn(async () => {});

  beforeEach(() => {
    handler = undefined;
    unlisten = vi.fn();
    refreshTasks.mockClear();
    refreshAfterCreated.mockClear();
    bridge.onQuickCaptureCreated.mockImplementation((cb: (payload: CreatedPayload) => void) => {
      handler = cb;
      return Promise.resolve(unlisten);
    });
    useTasksStore.setState({ refresh: refreshTasks as never });
    useCaptureStore.setState({ refreshAfterCreated: refreshAfterCreated as never });
  });

  async function mountShell() {
    const view = render(<WorkbenchShell />);
    await waitFor(() => expect(handler).toBeTruthy());
    // 挂载期自身会做一次任务首读；等它发生后再清零，事件用例只统计事件触发的刷新。
    await waitFor(() => expect(refreshTasks).toHaveBeenCalled());
    refreshTasks.mockClear();
    refreshAfterCreated.mockClear();
    return view;
  }

  it("捕获普通文字：不刷新任务列表，只走收集箱刷新策略", async () => {
    useUiStore.setState({ tab: "tasks", collectionSub: "inbox" });
    await mountShell();
    handler!({ kind: "text", id: "cap-text", task_id: null, status: "inbox" });

    expect(refreshTasks).not.toHaveBeenCalled();
    expect(refreshAfterCreated).toHaveBeenCalledWith(false);
  });

  it("捕获任务：按 payload.task_id 刷新本窗口任务 Store", async () => {
    useUiStore.setState({ tab: "tasks", collectionSub: "inbox" });
    await mountShell();
    handler!({ kind: "task", id: "cap-task", task_id: "task-1", status: "inbox" });

    await waitFor(() => expect(refreshTasks).toHaveBeenCalledTimes(1));
    expect(refreshAfterCreated).toHaveBeenCalledWith(false);
  });

  it("捕获待办：同样按 task_id 刷新任务列表", async () => {
    useUiStore.setState({ tab: "tasks", collectionSub: "inbox" });
    await mountShell();
    handler!({ kind: "todo", id: "cap-todo", task_id: "task-2", status: "inbox" });

    await waitFor(() => expect(refreshTasks).toHaveBeenCalledTimes(1));
  });

  it("收集箱可见：refreshAfterCreated 收到 true，刷新完整列表", async () => {
    useUiStore.setState({ tab: "inbox", collectionSub: "inbox" });
    await mountShell();
    handler!({ kind: "idea", id: "cap-idea", task_id: null, status: "inbox" });

    expect(refreshAfterCreated).toHaveBeenCalledWith(true);
  });

  it("收集箱不可见：refreshAfterCreated 收到 false，只刷新计数/切片", async () => {
    useUiStore.setState({ tab: "tasks", collectionSub: "inbox" });
    await mountShell();
    handler!({ kind: "link", id: "cap-link", task_id: null, status: "inbox" });

    expect(refreshAfterCreated).toHaveBeenCalledWith(false);
  });

  it("多次事件不产生重复监听，卸载时释放唯一监听", async () => {
    useUiStore.setState({ tab: "tasks", collectionSub: "inbox" });
    const view = await mountShell();
    handler!({ kind: "task", id: "a", task_id: "t-a", status: "inbox" });
    handler!({ kind: "task", id: "b", task_id: "t-b", status: "inbox" });
    handler!({ kind: "text", id: "c", task_id: null, status: "inbox" });

    expect(bridge.onQuickCaptureCreated).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(refreshTasks).toHaveBeenCalledTimes(2));
    expect(refreshAfterCreated).toHaveBeenCalledTimes(3);

    view.unmount();
    await waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1));
  });
});

describe("协作中心 → 工作空间可视化（P0-C）", () => {
  const PROJECTS = [
    {
      id: "WS-A",
      name: "项目 A",
      kind: "novel",
      status: "active",
      itemCount: 0,
      taskLinkCount: 0,
      workspace_project_id: null,
    },
    {
      id: "WS-B",
      name: "项目 B",
      kind: "novel",
      status: "active",
      itemCount: 0,
      taskLinkCount: 0,
      workspace_project_id: null,
    },
  ];

  it("一次性请求切到目标项目根、打开 workspace 路由并携带 documentId", async () => {
    bridge.workspaceProjectList.mockResolvedValue({ projects: PROJECTS });
    render(<WorkbenchShell />);
    await waitFor(() => expect(bridge.workspaceProjectList).toHaveBeenCalled());

    useUiStore.getState().requestWorkspaceVisualFocus("WS-B", "DOC-9");

    await waitFor(() => expect(useUiStore.getState().tab).toBe("workspace"));
    await waitFor(() => expect(workspacePanel.props?.project?.id).toBe("WS-B"));
    expect(workspacePanel.props?.moduleRequest?.module).toBe("visuals");
    expect(workspacePanel.props?.visualDocumentRequest?.documentId).toBe("DOC-9");
    expect(bridge.workspaceSetActiveProject).toHaveBeenCalledWith("WS-B");
  });

  it("未消费的设计画布定位在手动 A→B→A 切换后不向新项目传递或回到原项目重派", async () => {
    bridge.workspaceProjectList.mockResolvedValue({ projects: PROJECTS.map(project => ({ ...project, kind: "development" })) });
    render(<WorkbenchShell />);
    const sourceFeature = { workspaceProjectId: "WS-A", planningProjectId: "plan-a", featureId: "feature-a" };
    act(() => useUiStore.getState().requestWorkspaceVisualFocus("WS-A", "DOC-A", sourceFeature));
    await waitFor(() => expect(workspacePanel.props?.visualDocumentRequest).toMatchObject({ documentId: "DOC-A", sourceFeature }));
    expect(workspacePanel.props?.project?.id).toBe("WS-A");
    // 模拟画布仍在载入，尚未回调 onVisualDocumentConsumed，用户先在顶栏改选。
    for (const [projectId, title] of [["WS-B", "项目 B"], ["WS-A", "项目 A"]]) {
      workspacePanel.receivedTarget.mockClear();
      fireEvent.click(screen.getByRole("combobox", { name: "工作空间项目" }));
      fireEvent.click(await screen.findByRole("option", { name: new RegExp(title) }));
      await waitFor(() => expect(workspacePanel.props?.project?.id).toBe(projectId));
      await waitFor(() => expect(bridge.workspaceSetActiveProject).toHaveBeenLastCalledWith(projectId));
      const renders = workspacePanel.receivedTarget.mock.calls.filter(([root]) => root === projectId);
      expect(renders.length).toBeGreaterThan(0);
      expect(renders.every(([, documentId]) => documentId == null)).toBe(true);
    }
    act(() => useUiStore.getState().requestWorkspaceVisualFocus("WS-A", "DOC-NEW", sourceFeature));
    await waitFor(() => expect(workspacePanel.props?.visualDocumentRequest).toMatchObject({ documentId: "DOC-NEW", sourceFeature }));
  });
});

describe("workspace new-project 导航意图（胶囊工作空间面板新建入口）", () => {
  it("从其他页导航到 workspace + new-project：切页并自动打开既有新建项目弹层", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9401,
      target: { tab: "workspace", sub: "new-project" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    expect(await screen.findByRole("dialog", { name: "新建项目" })).toBeTruthy();
    expect(useUiStore.getState().tab).toBe("workspace");
    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9401,
        status: "succeeded",
        error: null,
      }),
    );
  });

  it("已在 workspace 页再次请求也打开弹层并回执成功", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    act(() => useUiStore.getState().setTab("workspace", { force: true }));
    await waitFor(() => expect(useUiStore.getState().tab).toBe("workspace"));
    expect(screen.queryByRole("dialog", { name: "新建项目" })).toBeNull();

    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9402,
      target: { tab: "workspace", sub: "new-project" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    expect(await screen.findByRole("dialog", { name: "新建项目" })).toBeTruthy();
    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9402,
        status: "succeeded",
        error: null,
      }),
    );
  });

  it("被未保存草稿拦截并取消时不打开新建弹层、不切页", async () => {
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    const unregister = registerTabGuard({
      id: "ws-new-project-guard",
      label: () => "草稿",
      isDirty: () => true,
      isBusy: () => false,
      discard: vi.fn(),
    });
    try {
      bridge.workbenchTakeNav.mockResolvedValueOnce({
        requestId: 9403,
        target: { tab: "workspace", sub: "new-project" },
      });
      window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));
      await waitFor(() =>
        expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
          requestId: 9403,
          status: "pending",
          error: null,
        }),
      );
      expect(screen.queryByRole("dialog", { name: "新建项目" })).toBeNull();
      act(() => useUiStore.getState().cancelPendingTab());
      await waitFor(() =>
        expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
          requestId: 9403,
          status: "cancelled",
          error: null,
        }),
      );
      expect(screen.queryByRole("dialog", { name: "新建项目" })).toBeNull();
      expect(useUiStore.getState().tab).toBe("tasks");
    } finally {
      unregister();
    }
  });
});

describe("mobile sub 深链意图（胶囊手机互传面板「查看投屏画面 / 屏幕控制」）", () => {
  it("导航到 mobile + cast：切到手机互传页并写入 pane 定位意图，回执成功", async () => {
    takeMobilePane();
    render(<WorkbenchShell />);
    await screen.findByRole("heading", { name: "工作台首页", level: 2 });
    bridge.workbenchTakeNav.mockResolvedValueOnce({
      requestId: 9411,
      target: { tab: "mobile", sub: "cast" },
    });
    window.dispatchEvent(new Event("taskdock-workbench-nav-ping"));

    await waitFor(() =>
      expect(bridge.workbenchNavAck).toHaveBeenCalledWith({
        requestId: 9411,
        status: "succeeded",
        error: null,
      }),
    );
    expect(useUiStore.getState().tab).toBe("mobile");
    expect(peekMobilePane()).toBe("cast");
    takeMobilePane();
  });
});
