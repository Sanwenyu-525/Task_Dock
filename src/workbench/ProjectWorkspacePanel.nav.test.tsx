/**
 * @vitest-environment jsdom
 */
//! 小说工作空间导航（2026-11-20 分组；2026-11-21 无障碍改造）：
//! 一级/二级都是**页内导航**，不是 Tabs——`<nav aria-label>` + `aria-current="page"`，
//! 不再有 `role="tablist"` / `role="tab"` / `aria-selected`。
//! 七个模块 ID 不删减，只归并为 概览 / 正文 / 人物与世界观 / 推进 / 项目设置；
//! 其他类型保持平铺；模块切换仍统一走 switchModule（含正文 flush 门禁）；
//! moduleRequest 继续使用原有模块 ID。
//!
//! 键盘契约：Tab 逐个聚焦；Enter / Space 由原生按钮 click 激活；
//! 方向键 / Home / End 只在同一导航容器内移动焦点（循环），不激活模块。

import workbenchCss from "./workbench.css?raw";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appStylesCss as globalStyles } from "../test/stylesCssSource";
import panelStyles from "./ProjectWorkspacePanel.css?raw";
import settingsDevStyles from "./projectSettingsDev.css?raw";
import { WorkbenchDetailHostProvider } from "./pageDetail";
import { ProjectContextProvider } from "./ProjectContext";
import { __resetWindowHostForTests, setWindowHostRole } from "../lib/windowHost";
import { useUiStore } from "../store/useUiStore";
import { usePlanningStore } from "../store/usePlanningStore";
import { graphTemplate } from "../components/collab/editors/graph-types";
import type { VisualDocument } from "../lib/collab";
import { BuildFeatureReviews } from "./creative/development/BuildFeatureReviews";
import { lifecycleQuality } from "./creative/development/lifecycle/lifecycleFixtures.testHelpers";

const bridge = vi.hoisted(() => ({
  agentSnapshot: vi.fn(),
  planningListProjects: vi.fn(),
  planningListFeatures: vi.fn(),
  planningListMilestones: vi.fn<typeof import("../lib/bridge").planningListMilestones>(async () => []),
  planningArchiveProject: vi.fn<typeof import("../lib/bridge").planningArchiveProject>(),
  planningDeleteProject: vi.fn<typeof import("../lib/bridge").planningDeleteProject>(),
  planningPreviewPlanDelete: vi.fn<typeof import("../lib/bridge").planningPreviewPlanDelete>(),
  planningDeletePlanChecked: vi.fn<typeof import("../lib/bridge").planningDeletePlanChecked>(),
  projectHubPlanActivate: vi.fn<typeof import("../lib/bridge").projectHubPlanActivate>(),
  planningActivityPage: vi.fn(async () => ({ items: [], has_more: false })),
  projectHubPlanList: vi.fn(async () => []),
  // A2：开发概览会读取 Project Hub 快照；默认返回与入参 projectId 一致的空白快照，
  // 避免测试环境因缺失桥接函数产生未处理 rejection。
  projectHubGetProject: vi.fn(async (projectId: string) => ({
    project: {
      id: projectId,
      name: "测试项目",
      kind: "development",
      status: "active",
      description: "",
      goal: "",
      targetDate: null,
      activePlanId: null,
      createdAt: "",
      updatedAt: "",
      revision: 1,
      phaseCount: 0,
      taskCount: 0,
      completedTaskCount: 0,
      capabilityCount: 0,
      capabilityGapCount: 0,
      deliverableCount: 0,
    },
    planId: null,
    goals: [],
    phases: [],
    milestones: [],
    features: [],
    capabilities: [],
    tasks: [],
    deliverables: [],
    events: [],
    risks: [],
  })),
}));

const flushStore = vi.hoisted(() => ({
  flush: null as null | (() => Promise<boolean>),
}));

/** 数据层的写入口用 mock 暴露，便于断言「方向键没有触发模块切换/保存」。 */
const moduleApi = vi.hoisted(() => ({
  saveModule: vi.fn(),
  saveLayout: vi.fn(),
}));

/** 模拟一次被后发模块操作抢占的保存：用于验证请求撤回。 */
const saveGate = vi.hoisted(() => ({
  blockModule: null as string | null,
  pending: null as Promise<void> | null,
  release: null as (() => void) | null,
  seq: 0,
  projectGeneration: 0,
  staleCount: 0,
  /** 下一次指定模块的保存抛出意外异常（模拟事务内部 rejection）。 */
  rejectNextModule: null as string | null,
}));

const pickerApi = vi.hoisted(() => ({
  tasks: [] as Array<Record<string, unknown>>,
}));

/** 项目上下文重试入口：断言卡片复用 context.reload()，并可模拟重试成功。 */
const reloadApi = vi.hoisted(() => ({
  calls: 0,
  next: null as null | (() => void),
}));

/** 折叠偏好：真实 setter 需要已加载的设置 store，这里用可控替身断言写入路径。 */
const navLayoutApi = vi.hoisted(() => ({
  collapsed: false,
  navWidth: 200,
  setCollapsed: vi.fn(async (value: boolean) => {
    navLayoutApi.collapsed = value;
  }),
}));

vi.mock("../lib/workbenchLayout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/workbenchLayout")>();
  return {
    ...actual,
    // 只替换「读取偏好」与「写入偏好」，常量与纯函数保持真实实现。
    useWorkbenchLayout: () => ({
      ...actual.defaultWorkbenchLayout(),
      navWidth: navLayoutApi.navWidth,
      workspaceNavCollapsed: navLayoutApi.collapsed,
    }),
    setWorkbenchWorkspaceNavCollapsed: navLayoutApi.setCollapsed,
  };
});

const ctxStore = vi.hoisted(() => {
  let snapshot: Record<string, unknown> | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => snapshot as Record<string, unknown>,
    set: (next: Record<string, unknown>) => {
      snapshot = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset: (next: Record<string, unknown>) => {
      snapshot = next;
      listeners.clear();
    },
  };
});

vi.mock("../lib/bridge", async (original) => ({ ...await original<typeof import("../lib/bridge")>(), ...bridge }));

const devSourcesApi = vi.hoisted(() => ({ summary: vi.fn(), observe: vi.fn() }));
vi.mock("./creative/development/ipc", async (original) => ({
  ...await original<typeof import("./creative/development/ipc")>(),
  dwsDevelopmentSummary: devSourcesApi.summary,
}));
vi.mock("./ProjectTaskLinksPanel", async (original) => {
  const Actual = (await original<typeof import("./ProjectTaskLinksPanel")>()).default;
  return {
    default: (props: ComponentProps<typeof Actual>) => {
      devSourcesApi.observe(props.workspaceProjectId, props.sourceTasks?.map((task) => task.taskId), props.sourceStatus);
      return <Actual {...props} />;
    },
  };
});

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: vi.fn(async () => undefined),
}));

vi.mock("./NovelManuscriptPanel", () => ({
  default: ({ registerFlush }: { registerFlush?: (f: (() => Promise<boolean>) | null) => void }) => {
    // 稳定包装：测试可在不重渲染的情况下替换下一次 flush 的返回值。
    registerFlush?.(() => (flushStore.flush ? flushStore.flush() : Promise.resolve(true)));
    return <div data-testid="manuscript-stub" />;
  },
}));

const visualGuard = vi.hoisted(() => vi.fn(async () => true));
const visualIpc = vi.hoisted(() => ({
  realPanel: false,
  collabVisualScope: vi.fn(),
  collabVisualWorkspaceList: vi.fn(),
  collabVisualWorkspaceGet: vi.fn(),
  collabVisualLinks: vi.fn(),
  collabVisualLinkTargets: vi.fn(),
}));
vi.mock("../lib/collab", async (original) => ({ ...await original<typeof import("../lib/collab")>(), ...visualIpc }));
vi.mock("../lib/collabGraphRender", async (original) => ({
  ...await original<typeof import("../lib/collabGraphRender")>(),
  collabGraphRenderPreview: vi.fn(async () => '<svg width="720" height="420" xmlns="http://www.w3.org/2000/svg"/>'),
}));
vi.mock("../components/visual-workbench/VisualWorkbenchPanel", async (original) => {
  const React = await import("react");
  const Actual = (await original<typeof import("../components/visual-workbench/VisualWorkbenchPanel")>()).default;
  const Stub = ({
    registerLeaveGuard,
    onOpenWorkspaceItem,
    focusDocumentRequest,
  }: {
    registerLeaveGuard: (guard: (() => Promise<boolean>) | null) => void;
    onOpenWorkspaceItem: (itemId: string, documentId: string) => Promise<boolean>;
    focusDocumentRequest?: { token: number; documentId: string } | null;
  }) => {
    React.useEffect(() => {
      registerLeaveGuard(visualGuard);
      return () => registerLeaveGuard(null);
    }, [registerLeaveGuard]);
    return (
      <section aria-label="视觉守卫测试视图">
        <button type="button" onClick={() => void onOpenWorkspaceItem("i1", "original-visual")}>
          打开视觉关联事项
        </button>
        <span>{focusDocumentRequest?.documentId ?? "暂无聚焦"}</span>
      </section>
    );
  };
  return { default: (props: ComponentProps<typeof Actual>) => visualIpc.realPanel
    ? <Actual {...props} />
    : <Stub registerLeaveGuard={props.registerLeaveGuard!} onOpenWorkspaceItem={props.onOpenWorkspaceItem!}
        focusDocumentRequest={props.focusDocumentRequest} /> };
});

const buildReviewNav = vi.hoisted(() => ({ enabled: false, reviews: vi.fn(), quality: vi.fn() }));
vi.mock("../lib/developmentLifecycleDelivery", async (original) => {
  const actual = await original<typeof import("../lib/developmentLifecycleDelivery")>();
  return { ...actual,
    queryLifecycleBuildReviews: (...args: Parameters<typeof actual.queryLifecycleBuildReviews>) =>
      buildReviewNav.enabled ? buildReviewNav.reviews(...args) : actual.queryLifecycleBuildReviews(...args),
    queryLifecycleQuality: (...args: Parameters<typeof actual.queryLifecycleQuality>) =>
      buildReviewNav.enabled ? buildReviewNav.quality(...args) : actual.queryLifecycleQuality(...args),
  };
});
const creativeHost = vi.hoisted(() => ({
  props: null as null | {
    moduleId: string;
    navigationRequest?: { id: string; target: { moduleId: string } } | null;
    onNavigationConsumed?: (id: string) => void;
    navigateTo?: (target: import("./creative/types").CreativeNavigationTarget) => void;
  },
}));

vi.mock("./creative/CreativeModuleHost", () => ({
  default: (props: {
    moduleId: string;
    onOpenQualityFeature?: (ref: import("../lib/developmentLifecycle").EntityRef) => void;
    navigationRequest?: { id: string; target: { moduleId: string } } | null;
    onNavigationConsumed?: (id: string) => void;
    navigateTo?: (target: import("./creative/types").CreativeNavigationTarget) => void;
  }) => {
    creativeHost.props = props;
    return (
      <>
        <div data-testid="creative-stub">{props.moduleId}</div>
        {buildReviewNav.enabled && props.moduleId === "builds" && <BuildFeatureReviews workspaceProjectId="p1"
          devProjectId="dev-a" buildId="build-a" onOpenFeature={props.onOpenQualityFeature} />}
        <span data-testid="creative-nav-request">
          {props.navigationRequest?.target.moduleId ?? "none"}
        </span>
        <button
          type="button"
          onClick={() =>
            props.navigateTo?.({ moduleId: "shots", episodeId: "e1" })
          }
        >
          跳到镜头
        </button>
        <button
          type="button"
          onClick={() => props.onNavigationConsumed?.(props.navigationRequest?.id ?? "")}
        >
          消费导航
        </button>
      </>
    );
  },
}));

vi.mock("../workspace/ProjectWorkspaceExtras", () => ({
  ProjectProgressCard: () => <div data-testid="progress-stub" />,
  ProjectResourcesCard: () => <div data-testid="resources-stub" />,
}));

vi.mock("../workspace/useWorkspaceProjectContext", async () => {
  const React = await import("react");
  return {
    useWorkspaceProjectContext: () => {
      React.useSyncExternalStore(ctxStore.subscribe, ctxStore.get, ctxStore.get);
      const ctx = ctxStore.get();
      return {
        ...ctx,
        reload: async () => {
          reloadApi.calls += 1;
          reloadApi.next?.();
        },
        saveModule: async (module: string) => {
          const seq = ++saveGate.seq;
          const projectGeneration = saveGate.projectGeneration;
          moduleApi.saveModule(module);
          if (saveGate.rejectNextModule === module) {
            saveGate.rejectNextModule = null;
            throw new Error("saveModule 意外失败");
          }
          if (saveGate.blockModule === module && saveGate.pending) await saveGate.pending;
          // 与真实上下文一样，离开再回到同 ID 也作废旧项目代次。
          if (seq !== saveGate.seq || projectGeneration !== saveGate.projectGeneration) {
            saveGate.staleCount += 1;
            return "stale";
          }
          const layout = ctxStore.get().layout as Record<string, unknown>;
          ctxStore.set({ ...ctxStore.get(), layout: { ...layout, activeModule: module } });
          return "ok";
        },
        saveLayout: async (layout: Record<string, unknown>) => {
          moduleApi.saveLayout(layout);
          ctxStore.set({ ...ctxStore.get(), layout });
          return "ok";
        },
        addItem: async () => "ok",
        cycleItemStatus: async () => "ok",
        removeItem: async () => "ok",
        addTaskLink: async () => "ok",
        removeTaskLink: async () => "ok",
        lastStaleNotice: null,
        clearStaleNotice: () => undefined,
      };
    },
    useWorkspaceDevContext: () => ({
      status: "idle",
      devProject: null,
      probe: null,
      error: null,
      reason: null,
      refresh: async () => undefined,
    }),
    useWorkspaceTaskPicker: () => ({
      tasks: pickerApi.tasks,
      loading: false,
      error: null,
      query: "",
      setQuery: () => undefined,
      status: "all",
      setStatus: () => undefined,
      limit: 40,
      canLoadMore: false,
      atWindowLimit: false,
      loadMore: () => undefined,
      reload: () => undefined,
    }),
  };
});

import ProjectWorkspacePanel from "./ProjectWorkspacePanel";
import { registerModuleGuard } from "../lib/moduleGuard";
import type { WorkspaceKind } from "../lib/bridge";
import {
  WORKSPACE_PROFILES,
  defaultLayout,
  type WorkspaceLayoutConfig,
  type WorkspaceModuleId,
} from "../workspace/workspaceProfiles";

const project = (kind: WorkspaceKind) => ({
  id: "p1",
  revision: 1,
  name: "小说项目一",
  kind,
  status: "active" as const,
  rootPath: "D:\\写作\\长篇小说",
  rootExists: true,
  devProjectId: null,
  devProjectExists: false,
  devProjectName: null,
  note: "简介",
  itemCount: 1,
  taskLinkCount: 1,
  createdAt: "2026-11-20T08:00:00+00:00",
  updatedAt: "2026-11-20T09:00:00+00:00",
});

const item = {
  id: "i1",
  projectId: "p1",
  parentId: null,
  title: "第一章推进",
  stage: "章节",
  status: "doing" as const,
  sortOrder: 0,
  metadataJson: "{}",
  createdAt: "2026-11-20T08:00:00+00:00",
  updatedAt: "2026-11-20T08:00:00+00:00",
};

const link = {
  projectId: "p1",
  taskId: "t1",
  title: "写作任务",
  status: "pending",
  priority: 1,
  dueAt: null,
  createdAt: "2026-11-20T08:00:00+00:00",
};

function resetContext(layout: WorkspaceLayoutConfig, overrides?: Record<string, unknown>) {
  // 只覆写总 status 的旧用例按总状态同步各通道；显式给了分通道状态时以显式值为准。
  const syncChannels = overrides !== undefined && "status" in overrides;
  const status = (overrides?.status ?? "ready") as "ready" | "loading" | "error";
  const error = (overrides?.error ?? null) as string | null;
  ctxStore.reset({
    projectId: "p1",
    status: "ready",
    error: null,
    errorScope: null,
    errorSource: null,
    navError: null,
    instanceStatus: "ready",
    itemsStatus: "ready",
    linksStatus: "ready",
    instanceError: null,
    itemsError: null,
    linksError: null,
    items: [item],
    links: [link],
    instance: null,
    layout,
    layoutRepaired: false,
    ...(syncChannels
      ? { itemsStatus: status, linksStatus: status, itemsError: error, linksError: error }
      : {}),
    ...overrides,
  });
}

function DetailHostShell({ node }: { node: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <WorkbenchDetailHostProvider host={host}>
      <div data-testid="wb-detail-host" ref={setHost} />
      {node}
    </WorkbenchDetailHostProvider>
  );
}

function renderPanel(options?: {
  kind?: WorkspaceKind;
  layout?: WorkspaceLayoutConfig;
  context?: Record<string, unknown>;
  archived?: boolean;
  moduleRequest?: { token: number; module: WorkspaceModuleId } | null;
  immersiveMode?: boolean;
  withDetailHost?: boolean;
  registerDetailSuppressed?: (suppressed: boolean) => void;
  onNotice?: (kind: "ok" | "error" | "info", text: string) => void;
  registerProjectLeaveGuard?: (guard: (() => Promise<boolean>) | null) => void;
  wrap?: (node: ReactNode) => ReactNode;
}) {
  const kind = options?.kind ?? "novel";
  const profile = WORKSPACE_PROFILES[kind];
  resetContext(options?.layout ?? defaultLayout(profile), options?.context);
  const node = (
    <ProjectWorkspacePanel
      project={{
        ...project(kind),
        status: options?.archived ? "archived" : "active",
      }}
      devProjects={[]}
      onProjectsChanged={async () => []}
      onSelectProject={() => undefined}
      onRefreshDevProjects={async () => undefined}
      onNavigateWorkbench={() => "pending"}
      onOpenDevWorkbench={() => undefined}
      onCreateProject={() => undefined}
      moduleRequest={options?.moduleRequest ?? null}
      onNotice={options?.onNotice ?? (() => undefined)}
      registerProjectLeaveGuard={options?.registerProjectLeaveGuard}
      immersiveMode={options?.immersiveMode}
      registerDetailSuppressed={options?.registerDetailSuppressed}
    />
  );
  const content = options?.withDetailHost ? <DetailHostShell node={node} /> : node;
  const view = render(options?.wrap ? options.wrap(content) : content);
  return view;
}

function primaryNav() {
  return screen.getByRole("navigation", { name: "工作空间模块" });
}

function primaryItems() {
  return within(primaryNav()).getAllByRole("button");
}

function subNav(label: string) {
  return screen.getByRole("navigation", { name: label });
}

/** 沉浸态一级分组按钮（排除嵌套二级项）。 */
function groupButtons() {
  return within(screen.getByRole("navigation", { name: "工作空间分组" }))
    .getAllByRole("button")
    .filter((button) => button.hasAttribute("data-nav-group"));
}

function groupButton(name: string) {
  const button = groupButtons().find((item) => item.textContent === name);
  if (!button) throw new Error(`未找到分组按钮：${name}`);
  return button;
}

function currentOf(nav: HTMLElement) {
  return within(nav)
    .getAllByRole("button")
    .filter((item) => item.getAttribute("aria-current") === "page")
    .map((item) => item.textContent);
}

/** 分组容器只是「包含当前页面」：不写 aria-current，用 data-active-group 表达。 */
function activeGroupOf(nav: HTMLElement) {
  return within(nav)
    .getAllByRole("button")
    .filter((item) => item.getAttribute("data-active-group") === "true")
    .map((item) => item.textContent);
}

function containsActiveGroupOf(nav: HTMLElement) {
  return within(nav)
    .getAllByRole("button")
    .filter((item) => item.getAttribute("data-contains-active") === "true")
    .map((item) => item.textContent);
}

function activeModule() {
  return (ctxStore.get().layout as WorkspaceLayoutConfig).activeModule;
}

interface PendingNavWrite {
  value: boolean;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** 折叠写入可控队列：测试决定每次 Promise 何时成功/失败。 */
function deferNavCollapseWrites(): PendingNavWrite[] {
  const writes: PendingNavWrite[] = [];
  navLayoutApi.setCollapsed.mockImplementation(
    (value: boolean) =>
      new Promise<void>((resolve, reject) => {
        writes.push({
          value,
          resolve: () => {
            navLayoutApi.collapsed = value;
            resolve();
          },
          reject,
        });
      }),
  );
  return writes;
}

beforeEach(() => {
  vi.clearAllMocks();
  devSourcesApi.summary.mockReset().mockImplementation(async (projectId: string) => ({ summary: { projectId, tasks: [] } }));
  bridge.agentSnapshot.mockResolvedValue({
    live_summary: { running: 0, waiting: 0, failed: 0 },
    runs: [],
    sessions: [],
  });
  flushStore.flush = null;
  pickerApi.tasks = [];
  reloadApi.calls = 0;
  reloadApi.next = null;
  saveGate.blockModule = null;
  saveGate.pending = null;
  saveGate.release = null;
  saveGate.seq = 0;
  saveGate.projectGeneration = 0;
  saveGate.staleCount = 0;
  saveGate.rejectNextModule = null;
  navLayoutApi.collapsed = false;
  navLayoutApi.navWidth = 200;
  navLayoutApi.setCollapsed.mockImplementation(async (value: boolean) => {
    navLayoutApi.collapsed = value;
  });
});

afterEach(() => {
  cleanup();
  visualIpc.realPanel = false;
  buildReviewNav.enabled = false;
  __resetWindowHostForTests();
});

describe("小说工作空间导航分组（页内导航语义）", () => {
  it("一级导航固定十个入口，且不再使用 Tabs 语义", async () => {
    renderPanel();
    await waitFor(() =>
      expect(primaryItems().map((item) => item.textContent)).toEqual([
        "概览",
        // 2026-12-01（ADR-0027）：项目管理成为公共一级入口，紧跟概览
        "项目管理",
        "写作工作台",
        "修订与审校",
        "故事规划",
        "人物与世界观",
        "推进",
        "出版与交付",
        "项目推进",
        "项目设置",
      ]),
    );
    // 不是 Tabs：入口是普通导航按钮，内容区没有 tabpanel。
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("navigation", { name: /子模块$/ })).toBeNull();
  });

  it("选中态用 aria-current=page：默认概览，切到人物与世界观后一级/二级各只有一项", async () => {
    renderPanel();
    await waitFor(() => expect(currentOf(primaryNav())).toEqual(["概览"]));

    fireEvent.click(within(primaryNav()).getByRole("button", { name: "人物与世界观" }));

    await waitFor(() => expect(currentOf(primaryNav())).toEqual([]));
    expect(activeGroupOf(primaryNav())).toEqual(["人物与世界观"]);
    expect(currentOf(subNav("人物与世界观子模块"))).toEqual(["人物"]);
    expect(activeModule()).toBe("characters");
  });

  it("写作工作台的正文和场景共享外框、导航轨与通用上下文门禁", async () => {
    const registerDetailSuppressed = vi.fn();
    renderPanel({ layout: { ...defaultLayout(WORKSPACE_PROFILES.novel), activeModule: "manuscript" }, registerDetailSuppressed });
    await screen.findByTestId("manuscript-stub");
    const frame = screen.getByRole("region", { name: "项目工作空间" });
    const header = primaryNav().closest(".ws-tabs");
    const sub = subNav("写作工作台子模块");
    expect(frame.classList.contains("wb-project-novel-writing")).toBe(true);
    expect(header?.classList.contains("ws-tabs--novel-writing")).toBe(true);
    expect(header?.classList.contains("ws-tabs--novel")).toBe(true);
    expect(sub.classList.contains("ws-novel-writing-subnav")).toBe(true);
    expect(registerDetailSuppressed).toHaveBeenLastCalledWith(true);

    registerDetailSuppressed.mockClear();
    fireEvent.click(within(sub).getByRole("button", { name: "场景" }));
    await waitFor(() => expect(activeModule()).toBe("scenePlanning"));
    expect(screen.getByRole("region", { name: "项目工作空间" })).toBe(frame);
    expect(frame.classList.contains("wb-project-novel-writing")).toBe(true);
    expect(primaryNav().closest(".ws-tabs")).toBe(header);
    expect(header?.classList.contains("ws-tabs--novel-writing")).toBe(true);
    expect(subNav("写作工作台子模块")).toBe(sub);
    expect(registerDetailSuppressed).not.toHaveBeenCalled();

    fireEvent.click(within(primaryNav()).getByRole("button", { name: "概览" }));
    await waitFor(() => expect(activeModule()).toBe("overview"));
    expect(frame.classList.contains("wb-project-novel-writing")).toBe(false);
    expect(header?.classList.contains("ws-tabs--novel-writing")).toBe(false);
    expect(header?.classList.contains("ws-tabs--novel")).toBe(true);
    expect(registerDetailSuppressed).toHaveBeenLastCalledWith(false);
  });

  it("一级键盘：方向键/Home/End 只移动焦点并循环，不切换模块", async () => {
    renderPanel();
    await waitFor(() => expect(primaryItems()).toHaveLength(10));
    const nav = primaryNav();
    // 顺序由 resolveNavGroups 决定：概览 → 项目管理 → 写作工作台 → 修订与审校 → … → 项目设置。
    const overview = within(nav).getByRole("button", { name: "概览" });
    const management = within(nav).getByRole("button", { name: "项目管理" });
    const manuscript = within(nav).getByRole("button", { name: "写作工作台" });
    const revision = within(nav).getByRole("button", { name: "修订与审校" });
    const settings = within(nav).getByRole("button", { name: "项目设置" });

    overview.focus();
    fireEvent.keyDown(nav, { key: "ArrowRight" });
    expect(document.activeElement).toBe(management);
    fireEvent.keyDown(nav, { key: "ArrowRight" });
    expect(document.activeElement).toBe(manuscript);
    fireEvent.keyDown(nav, { key: "ArrowRight" });
    expect(document.activeElement).toBe(revision);
    fireEvent.keyDown(nav, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(manuscript);
    fireEvent.keyDown(nav, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(management);
    fireEvent.keyDown(nav, { key: "Home" });
    expect(document.activeElement).toBe(overview);
    fireEvent.keyDown(nav, { key: "End" });
    expect(document.activeElement).toBe(settings);
    // 循环：最后一项继续向右回到第一项。
    fireEvent.keyDown(nav, { key: "ArrowRight" });
    expect(document.activeElement).toBe(overview);

    // 方向键只移动焦点：模块与保存都没有变化，正文区也没有出现。
    expect(activeModule()).toBe("overview");
    expect(moduleApi.saveModule).not.toHaveBeenCalled();
    expect(screen.queryByTestId("creative-stub")).toBeNull();
  });

  it("二级键盘：方向键只移动焦点，Enter 真正激活当前按钮", async () => {
    const user = userEvent.setup();
    renderPanel();
    fireEvent.click(within(primaryNav()).getByRole("button", { name: "人物与世界观" }));
    const nav = await screen.findByRole("navigation", { name: "人物与世界观子模块" });
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("characters"));

    const [characters, characterArcs, worldview] = within(nav).getAllByRole("button");
    characters.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(characterArcs);
    // 焦点移动不等于激活：模块与保存都没变化。
    expect(activeModule()).toBe("characters");
    expect(moduleApi.saveModule).not.toHaveBeenCalledWith("characterArcs");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(worldview);
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(characterArcs);
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(characters);

    // 真正的键盘激活：焦点移回人物后按两次右移到世界观资料，再按 Enter（不派发 click）。
    await user.keyboard("{ArrowRight}");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(worldview);
    await user.keyboard("{Enter}");

    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("worldview"));
    expect(activeModule()).toBe("worldview");
    expect(moduleApi.saveModule).toHaveBeenCalledWith("worldview");
  });

  it("Space 真正激活当前按钮，且不触发重复模块切换", async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(primaryItems()).toHaveLength(10));
    const setting = within(primaryNav()).getByRole("button", { name: "人物与世界观" });
    setting.focus();
    expect(document.activeElement).toBe(setting);

    // Space 激活：一次按键只切换一次，saveModule 只记一次。
    await user.keyboard(" ");
    await waitFor(() => expect(activeModule()).toBe("characters"));
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("characters"));
    expect(moduleApi.saveModule).toHaveBeenCalledTimes(1);
    // 当前项再按 Enter 不应产生第二次切换（switchGroup 对已在组内的入口早退）。
    await user.keyboard("{Enter}");
    expect(moduleApi.saveModule).toHaveBeenCalledTimes(1);
  });

  it("方向键跳过 disabled 入口，Home/End 仍落在可用项", async () => {
    const user = userEvent.setup();
    // 归档等场景可能出现禁用入口：这里直接把「正文」置灰验证 moveNavFocus 的过滤。
    renderPanel();
    await waitFor(() => expect(primaryItems()).toHaveLength(10));
    const nav = primaryNav();
    const overview = within(nav).getByRole("button", { name: "概览" });
    const management = within(nav).getByRole("button", { name: "项目管理" });
    const manuscript = within(nav).getByRole("button", { name: "写作工作台" });
    const revision = within(nav).getByRole("button", { name: "修订与审校" });
    const settings = within(nav).getByRole("button", { name: "项目设置" });
    (manuscript as HTMLButtonElement).disabled = true;

    overview.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(management);
    await user.keyboard("{ArrowRight}");
    // 跳过禁用的「正文」，落到「修订与审校」。
    expect(document.activeElement).toBe(revision);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(overview);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(settings);
    expect(activeModule()).toBe("overview");
  });

  it("焦点环可见：键盘聚焦的导航按钮命中全局 :focus-visible outline 规则", () => {
    // jsdom 不计算样式，按仓库样式守卫惯例用 ?raw 读原文断言焦点环规则存在。
    expect(globalStyles).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
    renderPanel();
    const nav = primaryNav();
    const first = within(nav).getAllByRole("button")[0];
    first.focus();
    expect(document.activeElement).toBe(first);
    // 导航按钮不是被抑制 outline 的输入控件，也不是 self-closing 元素。
    expect(first.tagName).toBe("BUTTON");
  });

  it("点击人物与世界观显示 4 个子项（五个旧设定入口已并入世界观资料），切换二级模块仍走 saveModule", async () => {
    renderPanel();
    fireEvent.click(within(primaryNav()).getByRole("button", { name: "人物与世界观" }));

    const subtabs = await screen.findByRole("navigation", { name: "人物与世界观子模块" });
    // 2026-11-28 导航收敛（P2）：地点 / 势力 / 物品 / 规则 / 历史事件不再是独立一级入口。
    expect(within(subtabs).getAllByRole("button").map((item) => item.textContent)).toEqual([
      "人物",
      "弧光",
      "世界观资料",
      "关系图谱",
    ]);
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("characters"));
    expect(activeModule()).toBe("characters");
    expect(moduleApi.saveModule).toHaveBeenCalledWith("characters");

    fireEvent.click(within(subtabs).getByRole("button", { name: "世界观资料" }));
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("worldview"));
    expect(activeModule()).toBe("worldview");
    expect(currentOf(subtabs)).toEqual(["世界观资料"]);
  });

  it("隐藏除世界观资料外的人物与世界观子模块后：入口仍显示并直接进入世界观资料", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      // 2026-11-28：五个旧设定入口已并入 worldview，隐藏集合只剩四个真实子项。
      hiddenModules: [
        "characters" as const,
        "characterArcs" as const,
        "settingsGraph" as const,
      ],
    };
    renderPanel({ layout });

    await waitFor(() => expect(primaryItems().map((item) => item.textContent)).toContain("人物与世界观"));
    fireEvent.click(within(primaryNav()).getByRole("button", { name: "人物与世界观" }));

    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("worldview"));
    // 只剩一个可见子模块时不再渲染二级条，但入口本身仍然存在。
    expect(screen.queryByRole("navigation", { name: "人物与世界观子模块" })).toBeNull();
    expect(screen.queryByRole("button", { name: "人物" })).toBeNull();
  });

  it("整个分组隐藏后不显示入口", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      hiddenModules: [
        "characters" as const,
        "characterArcs" as const,
        "worldview" as const,
        "settingsGraph" as const,
      ],
    };
    renderPanel({ layout });

    await waitFor(() =>
      expect(primaryItems().map((item) => item.textContent)).toEqual([
        "概览",
        "项目管理",
        "写作工作台",
        "修订与审校",
        "故事规划",
        "推进",
        "出版与交付",
        "项目推进",
        "项目设置",
      ]),
    );
    expect(screen.queryByRole("button", { name: "人物与世界观" })).toBeNull();
  });

  it("推进分组下是写作事项 / 任务关联，任务关联沿用原模块 ID", async () => {
    renderPanel();
    fireEvent.click(within(primaryNav()).getByRole("button", { name: "推进" }));

    const subtabs = await screen.findByRole("navigation", { name: "推进子模块" });
    expect(within(subtabs).getAllByRole("button").map((item) => item.textContent)).toEqual([
      "写作事项",
      "任务关联",
    ]);
    fireEvent.click(within(subtabs).getByRole("button", { name: "任务关联" }));
    await waitFor(() => expect(activeModule()).toBe("links"));
  });

  it("离开正文前必须等 flush：失败则原模块与草稿保留，成功才切换", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      activeModule: "manuscript" as const,
    };
    renderPanel({ layout });
    await screen.findByTestId("manuscript-stub");

    flushStore.flush = vi.fn(async () => false);
    fireEvent.click(within(primaryNav()).getByRole("button", { name: "人物与世界观" }));
    await waitFor(() => expect(flushStore.flush).toHaveBeenCalled());
    expect(activeModule()).toBe("manuscript");
    expect(screen.queryByTestId("creative-stub")).toBeNull();

    flushStore.flush = vi.fn(async () => true);
    fireEvent.click(within(primaryNav()).getByRole("button", { name: "人物与世界观" }));
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("characters"));
    expect(activeModule()).toBe("characters");
  });

  it("moduleRequest 继续使用原有模块 ID：一级分组表达包含，二级唯一 aria-current", async () => {
    renderPanel({ moduleRequest: { token: 1, module: "worldview" } });

    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("worldview"));
    expect(currentOf(primaryNav())).toEqual([]);
    expect(activeGroupOf(primaryNav())).toEqual(["人物与世界观"]);
    expect(currentOf(subNav("人物与世界观子模块"))).toEqual(["世界观资料"]);
  });

  it("其他工作空间类型保持平铺导航，没有分组二级条", async () => {
    renderPanel({ kind: "general" });

    await waitFor(() =>
      expect(primaryItems().map((item) => item.textContent)).toEqual(
        WORKSPACE_PROFILES.general.modules.map((module) => module.label),
      ),
    );
    expect(screen.queryByRole("navigation", { name: /子模块$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "人物与世界观" })).toBeNull();
  });

  it("布局按钮是普通操作，位于导航容器之外", async () => {
    renderPanel();
    await waitFor(() => expect(primaryNav()).toBeTruthy());

    expect(within(primaryNav()).queryByRole("button", { name: "编辑模块布局" })).toBeNull();
    expect(screen.getByRole("button", { name: "编辑模块布局" })).toBeTruthy();
  });
});

// ── 沉浸模式专属导航（ADR-0013 P0）──────────────────────────────────────
//
// 只换导航呈现：纵向侧栏 + 隐藏横向模块条；切换事务、正文 flush、模块落库
// 仍必须走 ProjectWorkspacePanel 的 switchModule / switchGroup。

describe("沉浸模式专属导航", () => {
  function sidebar() {
    return screen.getByRole("complementary", { name: "项目专属导航" });
  }

  it("小说沉浸态：纵向分组侧栏替代横向模块条", async () => {
    renderPanel({ immersiveMode: true });

    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    // 侧栏与全局导航同构：不设工作空间头部，首行直接是入口。
    expect(within(aside).queryByText("小说工作空间")).toBeNull();
    // 横向一级模块条整体收起，不出现双导航。
    expect(screen.queryByRole("navigation", { name: "工作空间模块" })).toBeNull();
    // 一级分组仍固定在十个入口，默认概览。
    const groups = within(sidebar()).getByRole("navigation", { name: "工作空间分组" });
    expect(within(groups).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "概览",
      "项目管理",
      "写作工作台",
      "修订与审校",
      "故事规划",
      "人物与世界观",
      "推进",
      "出版与交付",
      "项目推进",
      "项目设置",
    ]);
    expect(currentOf(groups)).toEqual(["概览"]);
    // 专属侧栏的 nav 仍是纵向轨道（SectionNavigation vertical 契约）。
    expect(screen.queryByRole("navigation", { name: /子模块$/ })).toBeNull();
  });

  it("沉浸态展开宽度跟随全局导航宽度偏好", async () => {
    navLayoutApi.navWidth = 186;
    renderPanel({ immersiveMode: true });
    const section = await screen.findByLabelText("项目工作空间");
    expect(section.style.getPropertyValue("--ws-nav-width")).toBe("186px");
  });

  it("沉浸态展开宽度收敛在 180–216px，不跟随全局导航收成不可读的窄轨", async () => {
    navLayoutApi.navWidth = 72;
    renderPanel({ immersiveMode: true });
    let section = await screen.findByLabelText("项目工作空间");
    expect(section.style.getPropertyValue("--ws-nav-width")).toBe("180px");

    cleanup();
    navLayoutApi.navWidth = 320;
    renderPanel({ immersiveMode: true });
    section = await screen.findByLabelText("项目工作空间");
    expect(section.style.getPropertyValue("--ws-nav-width")).toBe("216px");
  });

  it("NAV-2026-01：父子选中不叠加，分组用 contains-active，叶子全导航唯一 current", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      activeModule: "worldview" as const,
    };
    renderPanel({ immersiveMode: true, layout });
    await screen.findByRole("complementary", { name: "项目专属导航" });

    const groups = screen.getByRole("navigation", { name: "工作空间分组" });
    // 分组容器永远不是「当前页」：不写 aria-current。
    expect(groupButtons().filter((button) => button.hasAttribute("aria-current"))).toEqual([]);
    expect(containsActiveGroupOf(groups)).toEqual(["人物与世界观"]);
    expect(groupButton("人物与世界观").getAttribute("data-expanded")).toBe("true");
    expect(groupButton("人物与世界观").getAttribute("aria-expanded")).toBe("true");

    // 叶子是唯一明确选中项；父级不再复用同一套选中背景语义（无 is-active 类）。
    expect(currentOf(subNav("人物与世界观子模块"))).toEqual(["世界观资料"]);
    expect(
      within(sidebar())
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-current") === "page"),
    ).toHaveLength(1);
    expect(groupButton("人物与世界观").className).not.toContain("is-active");
  });

  it("NAV-2026-02：展开与选中分离；收起当前分组不改路由，再点只展开", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      activeModule: "manuscript" as const,
    };
    renderPanel({ immersiveMode: true, layout });
    await screen.findByTestId("manuscript-stub");

    const parent = groupButton("写作工作台");
    expect(parent.getAttribute("aria-expanded")).toBe("true");
    expect(parent.getAttribute("data-contains-active")).toBe("true");

    // 收起当前分组：只改展开状态，不切模块、不写布局。
    fireEvent.click(parent);
    await waitFor(() => expect(parent.getAttribute("aria-expanded")).toBe("false"));
    expect(parent.getAttribute("data-expanded")).toBe("false");
    expect(parent.getAttribute("data-contains-active")).toBe("true");
    expect(activeModule()).toBe("manuscript");
    expect(moduleApi.saveModule).not.toHaveBeenCalled();
    expect(screen.queryByRole("navigation", { name: "写作工作台子模块" })).toBeNull();

    // 再点当前分组只展开，仍不改变路由。
    fireEvent.click(parent);
    await waitFor(() => expect(parent.getAttribute("aria-expanded")).toBe("true"));
    expect(activeModule()).toBe("manuscript");
    expect(moduleApi.saveModule).not.toHaveBeenCalled();
    expect(currentOf(subNav("写作工作台子模块"))).toEqual(["正文"]);
  });

  it("NAV-2026-03：切到其他分组后手风琴只展开新组，两个组不同时铺选中底", async () => {
    renderPanel({ immersiveMode: true });
    await screen.findByRole("complementary", { name: "项目专属导航" });

    fireEvent.click(groupButton("修订与审校"));
    await waitFor(() => expect(activeModule()).toBe("revisions"));
    expect(groupButton("修订与审校").getAttribute("data-expanded")).toBe("true");
    expect(groupButton("修订与审校").getAttribute("data-contains-active")).toBe("true");

    const groups = screen.getByRole("navigation", { name: "工作空间分组" });
    expect(containsActiveGroupOf(groups)).toEqual(["修订与审校"]);
    expect(currentOf(subNav("修订与审校子模块"))).toEqual(["版本"]);
    // 收起/不是当前的组不得保留展开状态（单开手风琴）。
    expect(groupButton("写作工作台").getAttribute("data-expanded")).not.toBe("true");
  });

  it("NAV-2026-04：路由恢复（刷新后 activeModule）自动展开当前分组并恢复唯一选中", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      activeModule: "timeline" as const,
    };
    renderPanel({ immersiveMode: true, layout });
    await screen.findByRole("complementary", { name: "项目专属导航" });

    await waitFor(() => expect(groupButton("故事规划").getAttribute("data-expanded")).toBe("true"));
    expect(containsActiveGroupOf(screen.getByRole("navigation", { name: "工作空间分组" }))).toEqual([
      "故事规划",
    ]);
    expect(currentOf(subNav("故事规划子模块"))).toEqual(["时间线"]);
    expect(
      within(sidebar())
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-current") === "page"),
    ).toHaveLength(1);
  });

  it("NAV-2026-08：项目切换后按新项目布局重置展开与唯一选中", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      activeModule: "manuscript" as const,
    };
    const view = renderPanel({ immersiveMode: true, layout });
    await screen.findByTestId("manuscript-stub");

    const manuscriptGroup = groupButton("写作工作台");
    expect(manuscriptGroup.getAttribute("data-expanded")).toBe("true");
    fireEvent.click(manuscriptGroup);
    await waitFor(() => expect(manuscriptGroup.getAttribute("data-expanded")).toBe("false"));

    resetContext(
      {
        ...defaultLayout(WORKSPACE_PROFILES.novel),
        activeModule: "storyPlanning" as const,
      },
      { projectId: "p2" },
    );
    view.rerender(
      <ProjectWorkspacePanel
        project={{ ...project("novel"), id: "p2", name: "小说项目二" }}
        devProjects={[]}
        onProjectsChanged={async () => []}
        onSelectProject={() => undefined}
        onRefreshDevProjects={async () => undefined}
        onNavigateWorkbench={() => "pending"}
        onOpenDevWorkbench={() => undefined}
        onCreateProject={() => undefined}
        moduleRequest={null}
        onNotice={() => undefined}
        immersiveMode
      />,
    );

    // 同一工作空间类型、不同项目：展开状态不能沿用上一个项目的收起结果。
    await waitFor(() => expect(groupButton("故事规划").getAttribute("data-expanded")).toBe("true"));
    expect(groupButton("写作工作台").getAttribute("data-expanded")).not.toBe("true");
    expect(currentOf(subNav("故事规划子模块"))).toEqual(["规划总览"]);
    expect(
      within(sidebar())
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-current") === "page"),
    ).toHaveLength(1);
  });

  it("NAV-2026-05：导航读取中保留入口并显示明确 loading 状态", async () => {
    renderPanel({ immersiveMode: true, context: { status: "loading" } });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });

    expect(within(aside).getByRole("navigation", { name: "工作空间分组" })).toBeTruthy();
    expect(groupButtons()).toHaveLength(10);
    expect(screen.getByTestId("workspace-nav-loading")).toBeTruthy();
    expect(within(screen.getByTestId("workspace-nav-loading")).getByText("正在读取项目数据…")).toBeTruthy();
    // 加载中不能把导航换成空白骨架。
    expect(within(aside).queryByTestId("workspace-nav-state")).toBeNull();
  });

  it("NAV-2026-06：导航读取失败保留降级入口，并提供可重试的错误条", async () => {
    renderPanel({ immersiveMode: true, context: { status: "error", error: "layout boom" } });
    await screen.findByRole("complementary", { name: "项目专属导航" });

    const error = await screen.findByTestId("workspace-nav-error");
    expect(within(error).getByText("项目工作空间数据读取失败")).toBeTruthy();
    expect(within(error).getByText("layout boom")).toBeTruthy();
    expect(groupButtons()).toHaveLength(10);

    fireEvent.click(within(error).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(reloadApi.calls).toBe(1));
  });

  it("NAV-2026-07：解析为空时显示明确空态与「打开导航布局」恢复入口，不留整块空白", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      hiddenModules: WORKSPACE_PROFILES.novel.modules.map((module) => module.id),
    };
    renderPanel({ immersiveMode: true, layout });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });

    const state = await screen.findByTestId("workspace-nav-state");
    expect(within(state).getByText("没有可用的导航入口")).toBeTruthy();
    expect(within(state).getByText(/隐藏了全部模块/)).toBeTruthy();
    // 不是静默空白：有解释 + 一个真正可执行的恢复入口。
    const recover = within(state).getByRole("button", { name: "打开导航布局" });
    expect((recover as HTMLButtonElement).disabled).toBe(false);
    expect(within(aside).queryByRole("navigation")).toBeNull();
  });

  it("沉浸态点击分组仍走 switchGroup：人物与世界观展开二级并落到人物", async () => {
    renderPanel({ immersiveMode: true });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });

    fireEvent.click(within(aside).getByRole("button", { name: "人物与世界观" }));
    await waitFor(() => expect(activeModule()).toBe("characters"));
    expect(moduleApi.saveModule).toHaveBeenCalledWith("characters");

    const sub = await screen.findByRole("navigation", { name: "人物与世界观子模块" });
    expect(sub.getAttribute("data-orientation")).toBe("vertical");
    expect(currentOf(sub)).toEqual(["人物"]);
  });

  it("沉浸态二级子模块点击走 switchModule 并保存 activeModule", async () => {
    renderPanel({ immersiveMode: true });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    fireEvent.click(within(aside).getByRole("button", { name: "人物与世界观" }));
    const sub = await screen.findByRole("navigation", { name: "人物与世界观子模块" });

    fireEvent.click(within(sub).getByRole("button", { name: "世界观资料" }));
    await waitFor(() => expect(activeModule()).toBe("worldview"));
    expect(moduleApi.saveModule).toHaveBeenCalledWith("worldview");
  });

  it("沉浸态离开正文仍需先 flush：失败则停留在正文", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      activeModule: "manuscript" as const,
    };
    renderPanel({ immersiveMode: true, layout });
    await screen.findByTestId("manuscript-stub");

    flushStore.flush = vi.fn(async () => false);
    fireEvent.click(within(sidebar()).getByRole("button", { name: "人物与世界观" }));
    await waitFor(() => expect(flushStore.flush).toHaveBeenCalled());
    // 失败保留原模块与草稿，不写入 activeModule。
    expect(activeModule()).toBe("manuscript");
    expect(screen.queryByTestId("creative-stub")).toBeNull();

    flushStore.flush = vi.fn(async () => true);
    fireEvent.click(within(sidebar()).getByRole("button", { name: "人物与世界观" }));
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("characters"));
  });

  it("沉浸态布局入口在侧栏底部，且不是导航项", async () => {
    renderPanel({ immersiveMode: true });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    const layoutButton = within(aside).getByRole("button", { name: "编辑模块布局" });
    expect(layoutButton.className).toContain("ws-nav-layout");
    // 导航容器里不该出现业务操作按钮。
    const groups = within(aside).getByRole("navigation", { name: "工作空间分组" });
    expect(within(groups).queryByRole("button", { name: "编辑模块布局" })).toBeNull();
  });

  it("沉浸态沿用 moduleOrder 与 hiddenModules：隐藏人物与世界观后八组、自定义顺序生效", async () => {
    const layout = {
      ...defaultLayout(WORKSPACE_PROFILES.novel),
      hiddenModules: [
        "characters" as const,
        "characterArcs" as const,
        "worldview" as const,
        "location" as const,
        "faction" as const,
        "settingItem" as const,
        "settingAbility" as const,
        "historyEvent" as const,
        "settingsGraph" as const,
      ],
      moduleOrder: [
        "settings" as const,
        "overview" as const,
        "manuscript" as const,
        "items" as const,
        "links" as const,
      ],
    };
    renderPanel({ immersiveMode: true, layout });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    const groups = within(aside).getByRole("navigation", { name: "工作空间分组" });

    await waitFor(() =>
      expect(within(groups).getAllByRole("button").map((b) => b.textContent)).toEqual([
        "项目设置",
        "概览",
        "写作工作台",
        "推进",
        // moduleOrder 未覆盖的新组按默认顺序追加在末尾
        "项目管理",
        "修订与审校",
        "故事规划",
        // moduleOrder 未覆盖的新组按默认顺序追加在末尾
        "出版与交付",
        "项目推进",
      ]),
    );
    expect(within(groups).queryByRole("button", { name: "人物与世界观" })).toBeNull();
  });

  it("平铺 Profile（通用）沉浸态：一条纵向模块列表，无分组二级条", async () => {
    renderPanel({ kind: "general", immersiveMode: true });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    // 与分组侧栏同一构图：不设工作空间头部，首行直接是模块入口。
    expect(within(aside).queryByText("通用工作空间")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "工作空间分组" })).toBeNull();

    const list = within(aside).getByRole("navigation", { name: "通用工作空间模块" });
    expect(list.getAttribute("data-orientation")).toBe("vertical");
    expect(within(list).getAllByRole("button").map((b) => b.textContent)).toEqual(
      WORKSPACE_PROFILES.general.modules.map((module) => module.label),
    );
  });

  it("Global 模式（默认）不渲染专属侧栏，横向模块条方向仍是 horizontal", async () => {
    renderPanel();
    await waitFor(() => expect(primaryNav()).toBeTruthy());
    expect(screen.queryByRole("complementary", { name: "项目专属导航" })).toBeNull();
    expect(primaryNav().getAttribute("data-orientation")).toBe("horizontal");
  });

  it("项目类型变化后专属侧栏不再显示旧 Profile 的模块", async () => {
    const view = renderPanel({ immersiveMode: true, kind: "novel" });
    await screen.findByRole("complementary", { name: "项目专属导航" });
    expect(screen.getByRole("navigation", { name: "工作空间分组" })).toBeTruthy();

    // 同一项目从小说切成通用：Profile 与导航必须整体重算。
    const generalProfile = WORKSPACE_PROFILES.general;
    resetContext(defaultLayout(generalProfile));
    view.rerender(
      <ProjectWorkspacePanel
        project={{ ...project("general"), id: "p2", name: "通用项目" }}
        devProjects={[]}
        onProjectsChanged={async () => []}
        onSelectProject={() => undefined}
        onRefreshDevProjects={async () => undefined}
        onNavigateWorkbench={() => "pending"}
        onOpenDevWorkbench={() => undefined}
        onCreateProject={() => undefined}
        moduleRequest={null}
        onNotice={() => undefined}
        immersiveMode
      />,
    );

    await waitFor(() =>
      expect(screen.queryByRole("navigation", { name: "工作空间分组" })).toBeNull(),
    );
    expect(
      within(sidebar()).getByRole("navigation", { name: "通用工作空间模块" }).getAttribute(
        "data-orientation",
      ),
    ).toBe("vertical");
  });

  it("moduleRequest 在沉浸态仍有效：包含分组与唯一叶子同步", async () => {
    renderPanel({ immersiveMode: true, moduleRequest: { token: 1, module: "worldview" } });
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("worldview"));
    const groups = within(sidebar()).getByRole("navigation", { name: "工作空间分组" });
    const sub = screen.getByRole("navigation", { name: "人物与世界观子模块" });
    // 分组容器不是当前页：不得有 aria-current；只标 data-contains-active。
    const groupButtons = within(groups)
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("data-nav-group"));
    expect(groupButtons.filter((button) => button.hasAttribute("aria-current"))).toEqual([]);
    expect(containsActiveGroupOf(groups)).toEqual(["人物与世界观"]);
    expect(currentOf(sub)).toEqual(["世界观资料"]);
  });

  // ── 折叠为图标轨（2026-11-29 NAV-STATE）────────────────────────────────
  //
  // 折叠只改宽度变量与 ARIA：不切模块、不写 layout、不重挂页面。
  // 紧凑态才给 `data-tip`（展开态名称已可见，重复气泡是噪声）；空白按钮为 0。

  it("NAV-STATE-01/02：折叠保留名称与图标，给出 tip，不触发模块切换", async () => {
    renderPanel({ immersiveMode: true });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    const groups = within(aside).getByRole("navigation", { name: "工作空间分组" });
    const groupButtons = within(groups)
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("data-nav-group"));
    expect(groupButtons).toHaveLength(10);
    // 每个一级入口都必须有图标（缺图标 + 隐藏文字 = 空白按钮）。
    for (const button of groupButtons) expect(button.querySelector("svg")).not.toBeNull();
    // 展开态不弹重复提示。
    expect(groupButtons[0].getAttribute("data-tip")).toBeNull();

    fireEvent.click(within(aside).getByRole("button", { name: "收起导航" }));
    await waitFor(() => expect(aside.getAttribute("data-collapsed")).toBe("true"));
    expect(navLayoutApi.setCollapsed).toHaveBeenCalledWith(true);
    const expand = within(aside).getByRole("button", { name: "展开导航" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    expect(expand.getAttribute("aria-controls")).toBe("ws-nav-body");

    // 名称仍在无障碍树里（视觉隐藏，不是删除），紧凑态补完整名称提示。
    const overview = within(groups).getByRole("button", { name: "概览" });
    expect(overview.getAttribute("data-tip")).toBe("概览");
    expect(overview.querySelector("svg")).not.toBeNull();
    // 折叠不是导航：模块与布局保存都没变化。
    expect(activeModule()).toBe("overview");
    expect(moduleApi.saveModule).not.toHaveBeenCalled();

    // 再点一次回到展开态：偏好写入 false，提示撤掉。
    fireEvent.click(within(aside).getByRole("button", { name: "展开导航" }));
    await waitFor(() => expect(aside.getAttribute("data-collapsed")).toBeNull());
    expect(navLayoutApi.setCollapsed).toHaveBeenLastCalledWith(false);
    expect(within(groups).getByRole("button", { name: "概览" }).getAttribute("data-tip")).toBeNull();
  });

  it("NAV-STATE-01：紧凑态二级子模块同样有图标与完整名称提示", async () => {
    renderPanel({ immersiveMode: true });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    fireEvent.click(within(aside).getByRole("button", { name: "人物与世界观" }));
    const sub = await screen.findByRole("navigation", { name: "人物与世界观子模块" });
    const items = within(sub).getAllByRole("button");
    expect(items.map((item) => item.textContent)).toEqual(["人物", "弧光", "世界观资料", "关系图谱"]);
    for (const item of items) expect(item.querySelector("svg")).not.toBeNull();
    expect(items[0].getAttribute("data-tip")).toBeNull();

    fireEvent.click(within(aside).getByRole("button", { name: "收起导航" }));
    await waitFor(() =>
      expect(within(sub).getAllByRole("button")[0].getAttribute("data-tip")).toBe("人物"),
    );
    // 紧凑态点击仍走 switchModule（点第二项切到弧光）。
    fireEvent.click(within(sub).getByRole("button", { name: "弧光" }));
    await waitFor(() => expect(activeModule()).toBe("characterArcs"));
    expect(moduleApi.saveModule).toHaveBeenCalledWith("characterArcs");
  });

  it("NAV-STATE-03：折叠偏好写入失败时回滚界面并提示（不假成功）", async () => {
    navLayoutApi.setCollapsed.mockRejectedValueOnce(new Error("数据库繁忙"));
    const notices: string[] = [];
    render(
      <ProjectWorkspacePanel
        project={project("novel")}
        devProjects={[]}
        onProjectsChanged={async () => []}
        onSelectProject={() => undefined}
        onRefreshDevProjects={async () => undefined}
        onNavigateWorkbench={() => "pending"}
        onOpenDevWorkbench={() => undefined}
        onCreateProject={() => undefined}
        moduleRequest={null}
        onNotice={(_kind, text) => notices.push(text)}
        immersiveMode
      />,
    );
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    fireEvent.click(within(aside).getByRole("button", { name: "收起导航" }));
    await waitFor(() => expect(notices.some((text) => text.includes("数据库繁忙"))).toBe(true));
    // 失败后回到展开态，折叠按钮名称复原。
    expect(aside.getAttribute("data-collapsed")).toBeNull();
    expect(within(aside).getByRole("button", { name: "收起导航" })).toBeTruthy();
  });
});

describe("对象级跨模块导航（P2-2）", () => {
  const comicLayout = {
    ...defaultLayout(WORKSPACE_PROFILES.ai_comic),
    activeModule: "episodes" as const,
  };

  it("请求先投递到目标模块，消费后清除且只清匹配 id", async () => {
    renderPanel({ kind: "ai_comic", layout: comicLayout });
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toContain("episodes"));
    expect(screen.getByTestId("creative-nav-request").textContent).toBe("none");

    fireEvent.click(screen.getByRole("button", { name: "跳到镜头" }));
    await waitFor(() => expect(activeModule()).toBe("shots"));
    await waitFor(() => expect(screen.getByTestId("creative-nav-request").textContent).toBe("shots"));
    expect(creativeHost.props?.navigationRequest?.target).toEqual({
      moduleId: "shots",
      episodeId: "e1",
    });

    // 迟到/错误的消费 id 不得清掉当前请求。
    act(() => creativeHost.props?.onNavigationConsumed?.("stale-id"));
    expect(screen.getByTestId("creative-nav-request").textContent).toBe("shots");

    fireEvent.click(screen.getByRole("button", { name: "消费导航" }));
    await waitFor(() => expect(screen.getByTestId("creative-nav-request").textContent).toBe("none"));
  });

  it("对象级导航被后发模块切换抢占时，撤回请求而不是迟到落地", async () => {
    saveGate.blockModule = "shots";
    saveGate.pending = new Promise<void>((resolve) => {
      saveGate.release = resolve;
    });
    renderPanel({ kind: "ai_comic", layout: comicLayout });
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toContain("episodes"));

    fireEvent.click(screen.getByRole("button", { name: "跳到镜头" }));
    await waitFor(() => expect(screen.getByTestId("creative-nav-request").textContent).toBe("shots"));

    // 第一次切换仍停在保存 Promise 上；用户随后点角色与场景，序号抢占。
    fireEvent.click(within(primaryNav()).getByRole("button", { name: "角色与场景" }));
    await waitFor(() => expect(activeModule()).toBe("characters"));
    saveGate.release?.();

    await waitFor(() => expect(screen.getByTestId("creative-nav-request").textContent).toBe("none"));
    expect(screen.getByTestId("creative-stub").textContent).toBe("characters");
  });

  it("切换项目立即作废旧请求，不把旧对象 ID 带到新项目", async () => {
    const view = renderPanel({ kind: "ai_comic", layout: comicLayout });
    await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toContain("episodes"));
    fireEvent.click(screen.getByRole("button", { name: "跳到镜头" }));
    await waitFor(() => expect(screen.getByTestId("creative-nav-request").textContent).toBe("shots"));

    resetContext(comicLayout);
    view.rerender(
      <ProjectWorkspacePanel
        project={{ ...project("ai_comic"), id: "p2", name: "另一部漫剧" }}
        devProjects={[]}
        onProjectsChanged={async () => []}
        onSelectProject={() => undefined}
        onRefreshDevProjects={async () => undefined}
        onNavigateWorkbench={() => "pending"}
        onOpenDevWorkbench={() => undefined}
        onCreateProject={() => undefined}
        moduleRequest={null}
        onNotice={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("creative-nav-request").textContent).toBe("none"));
  });

  it("20 秒内没有模块消费时自动过期，避免请求无限期驻留", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPanel({ kind: "ai_comic", layout: comicLayout });
      await waitFor(() =>
        expect(screen.getByTestId("creative-stub").textContent).toContain("episodes"),
      );
      fireEvent.click(screen.getByRole("button", { name: "跳到镜头" }));
      await waitFor(() =>
        expect(screen.getByTestId("creative-nav-request").textContent).toBe("shots"),
      );

      await act(async () => {
        vi.advanceTimersByTime(20_001);
      });
      await waitFor(() =>
        expect(screen.getByTestId("creative-nav-request").textContent).toBe("none"),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("开发工作空间（D1）文案、空态与设置顺序", () => {
  const devLayout = (activeModule: WorkspaceModuleId) => ({
    ...defaultLayout(WORKSPACE_PROFILES.development),
    activeModule,
  });

  it.each([
    [false, false, "feature"], [true, false, "feature"], [false, true, "feature"],
    [true, false, "kanban"], [false, true, "kanban"],
    [true, false, "milestone-create"], [false, true, "milestone-create"],
    [false, true, "milestone-edit"], [false, true, "milestone-delete"],
    [false, false, "milestone-edit-archive"], [false, false, "milestone-delete-archive"],
    [true, false, "overview-edit"], [true, false, "overview-archive"],
    [true, true, "overview-restore"], [true, false, "overview-delete"],
    [false, true, "overview-edit"], [false, false, "overview-edit-archive"],
    [false, false, "overview-delete-archive"], [false, true, "overview-restore-allowed"],
    [false, true, "overview-delete-allowed"], [false, false, "overview-save-in-flight-archive"],
    [false, false, "overview-archive-in-flight-archive"],
  ] as const)("真实构建验收反查打开历史计划功能与标准，项目归档=%s计划归档=%s子页=%s", async (rootArchived, planArchived, extra) => {
    const archived = rootArchived || planArchived;
    const probeLocked = archived || extra.endsWith("-archive");
    const root = { ...project("development"), status: rootArchived ? "archived" as const : "active" as const };
    const planId = "build-review-old-plan";
    const featureId = "build-review-feature";
    const featureName = "构建历史功能";
    const ref = { workspaceProjectId: root.id, kind: "feature" as const, id: featureId, planningProjectId: planId };
    const oldPlan = {
      id: planId, name: "构建关联历史计划", workspace_project_id: root.id, status: "in_progress" as const, archived: planArchived, revision: 3, project_revision: 7,
      description: "", target_date: null, sort_order: 0,
      created_at: "2026-12-04T00:00:00Z", updated_at: "2026-12-04T00:00:00Z",
      stats: { feature_total: 1, feature_completed: 0, feature_in_progress: 0, feature_blocked: 0,
        feature_planned: 1, feature_review: 0, feature_paused: 0, has_features: true, progress_percent: 0 },
    };
    const activePlan = { ...oldPlan, id: "active-other-plan", archived: false, name: "当前日常计划" };
    const oldMilestone = { id: "build-review-milestone", project_id: planId, name: "历史计划节点", description: "历史里程碑",
      target_date: "2026-12-30", sort_order: 0, feature_total: 1, feature_completed: 0,
      created_at: "2026-12-04T00:00:00Z", updated_at: "2026-12-04T00:00:00Z" };
    const previousMilestones = bridge.planningListMilestones.getMockImplementation();
    bridge.planningListMilestones.mockImplementation(async (id: string) => id === planId ? [oldMilestone] : []);
    bridge.planningListProjects.mockResolvedValue([activePlan, oldPlan]);
    bridge.planningListFeatures.mockImplementation(async (id: string) => id === planId ? [{
      id: featureId, project_id: planId, title: featureName, description: "历史计划来源",
      acceptance_criteria: "旧计划的真实标准", status: "planned", priority: "P1", milestone_id: oldMilestone.id, milestone_name: oldMilestone.name,
      target_date: null, created_at: "2026-12-04T00:00:00Z", updated_at: "2026-12-04T00:00:00Z",
      steps: [{ id: "step-1", feature_id: featureId, title: "检查旧计划标准", done: false, sort_order: 0,
        created_at: "2026-12-04T00:00:00Z", updated_at: "2026-12-04T00:00:00Z", completed_at: null }], step_total: 1, step_done: 0,
    }] : []);
    buildReviewNav.enabled = true;
    buildReviewNav.reviews.mockResolvedValue({ reviews: [{ ref, title: featureName, featureRevision: 3, currentRevision: 3, reviewId: "historical-review",
      reviewedAt: "2026-12-12T02:00:00Z", actor: "human", verdict: "pass", artifactName: "app.exe", runId: "run-1", buildLinkId: "link-a",
      reviewCount: 1, revisionMatches: true, criteriaMatches: true }], truncated: false, unreadable: false });
    buildReviewNav.quality.mockResolvedValue({ ...lifecycleQuality(), featureId, title: featureName, criteria: "旧计划的真实标准", readOnly: archived });
    setWindowHostRole("workbench");
    useUiStore.setState({ tab: "workspace", roadmapFocusRequest: null });
    usePlanningStore.setState({ plans: [], activePlanId: activePlan.id, loadedForPlan: null, features: [], milestones: [] });
    const key = `task-dock:lifecycle:${root.id}:managementView`;
    localStorage.setItem(key, "workItems");
    const selectProject = vi.fn(async () => true);
    const store = usePlanningStore.getState();
    const writes = { updateFeature: store.updateFeature, createFeature: store.createFeature, deleteFeature: store.deleteFeature,
      addStep: store.addStep, updateStep: store.updateStep, deleteStep: store.deleteStep, reorderSteps: store.reorderSteps, addNote: store.addNote,
      createMilestone: store.createMilestone, updateMilestone: store.updateMilestone, deleteMilestone: store.deleteMilestone,
      updatePlan: store.updatePlan, updateProjectRoot: store.updateProjectRoot, updateProjectAndPlan: store.updateProjectAndPlan,
      archivePlan: store.archivePlan, deletePlan: store.deletePlan, deletePlanChecked: store.deletePlanChecked };
    const blockedWrite = vi.fn(async () => { throw new Error("归档不应触发此写入"); });
    if (probeLocked) usePlanningStore.setState({ updateFeature: blockedWrite, createFeature: blockedWrite, deleteFeature: blockedWrite,
      addStep: blockedWrite, updateStep: blockedWrite, deleteStep: blockedWrite, reorderSteps: blockedWrite, addNote: blockedWrite,
      createMilestone: blockedWrite, updateMilestone: blockedWrite, deleteMilestone: blockedWrite,
      updatePlan: blockedWrite, updateProjectRoot: blockedWrite, updateProjectAndPlan: blockedWrite,
      archivePlan: extra === "overview-restore-allowed" || extra === "overview-archive-in-flight-archive" ? writes.archivePlan : blockedWrite,
      deletePlan: blockedWrite,
      deletePlanChecked: extra === "overview-delete-allowed" ? writes.deletePlanChecked : blockedWrite });
    // 当前 Shell 的项目根状态刷新（不改变项目身份及已经打开的历史计划）。
    let setScopeArchived: (value: boolean) => void = () => { throw new Error("项目上下文尚未挂载"); };
    function RootScope({ children }: { children: ReactNode }) {
      const [currentRoot, setCurrentRoot] = useState(root);
      setScopeArchived = value => setCurrentRoot(previous => ({ ...previous, status: value ? "archived" : "active" }));
      return <ProjectContextProvider value={{ projectId: currentRoot.id, selectedProject: currentRoot, projects: [currentRoot], selectProject,
        projectsLoading: false, projectsError: null, refreshProjects: async () => [currentRoot] }}>{children}</ProjectContextProvider>;
    }
    const view = renderPanel({ kind: "development", layout: devLayout("builds"), archived: rootArchived,
      wrap: node => <RootScope>{node}</RootScope> });
    try {
      fireEvent.click(await screen.findByRole("button", { name: `在质量与验收中核对：${featureName}` }));
      expect(await screen.findByRole("region", { name: "功能质量与验收" })).toBeTruthy();
      expect(buildReviewNav.quality).toHaveBeenCalledWith(root.id, featureId);
      if (archived) expect(screen.queryByRole("button", { name: "登记人工验收" })).toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: "打开功能与标准" }));
      await waitFor(() => expect(screen.getByRole("tab", { name: "计划与资源" }).getAttribute("aria-selected")).toBe("true"));
      await waitFor(() => expect(usePlanningStore.getState().loadedForPlan).toBe(planId), { timeout: 10_000 });
      const feature = await screen.findByRole("button", { name: new RegExp("^" + featureName + "（") }, { timeout: 10_000 });
      await waitFor(() => expect(feature.getAttribute("aria-expanded")).toBe("true"));
      expect(bridge.planningListFeatures).toHaveBeenCalledWith(planId);
      if (archived) {
        expect(screen.queryByRole("button", { name: `编辑功能 ${featureName}` })).toBeNull();
        expect(screen.queryByRole("button", { name: "新增功能" })).toBeNull();
        const detail = within(screen.getByRole("region", { name: `${featureName} 详情` }));
        expect(detail.getByText("旧计划的真实标准")).toBeTruthy();
        const status = detail.getByRole("combobox", { name: `修改 ${featureName} 的开发状态` });
        const priority = detail.getByRole("combobox", { name: `修改 ${featureName} 的优先级` });
        const milestone = detail.getByRole("combobox", { name: `修改 ${featureName} 关联的里程碑` });
        const date = detail.getByRole("textbox", { name: `修改 ${featureName} 的目标日期` });
        const step = detail.getByRole("checkbox", { name: "完成步骤：检查旧计划标准" });
        for (const field of [status, priority, milestone, date, step]) expect(field).toHaveProperty("disabled", true);
        fireEvent.keyDown(status, { key: "ArrowDown" }); fireEvent.keyDown(status, { key: "Enter" });
        fireEvent.click(step); fireEvent.keyDown(step, { key: " " });
        fireEvent.change(date, { target: { value: "2026-12-31" } }); fireEvent.blur(date);
        expect(detail.queryByRole("button", { name: "添加步骤" })).toBeNull();
        expect(detail.queryByRole("button", { name: "提交开发日志" })).toBeNull();
        expect(detail.queryByRole("button", { name: `删除功能 ${featureName}` })).toBeNull();
        expect(blockedWrite).not.toHaveBeenCalled();
      }
      if (extra === "kanban") {
        fireEvent.click(screen.getByRole("tab", { name: "功能看板" }));
        const status = await screen.findByRole("combobox", { name: `修改 ${featureName} 的状态` });
        // 红证走真实控件；若错误开放，则实际变更状态并记录被调用的写入。
        if (!(status as HTMLButtonElement).disabled) {
          fireEvent.click(status); fireEvent.click(await screen.findByRole("option", { name: "已完成" }));
        }
        expect(blockedWrite).not.toHaveBeenCalled();
        expect(status).toHaveProperty("disabled", true);
        fireEvent.keyDown(status, { key: "ArrowDown" }); fireEvent.keyDown(status, { key: "Enter" });
        expect(blockedWrite).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: `打开功能详情：${featureName}` }));
        expect(await screen.findByRole("region", { name: `${featureName} 详情` })).toBeTruthy();
      }
      if (extra.startsWith("milestone-")) {
        fireEvent.click(screen.getByRole("tab", { name: "里程碑" }));
        const timeline = await screen.findByRole("list", { name: "里程碑时间轴" });
        expect(within(timeline).getByText(oldMilestone.name)).toBeTruthy();
        expect(within(timeline).getByRole("button", { name: "查看关联功能" })).toBeTruthy();
        if (extra === "milestone-create") {
          const create = screen.queryByRole("button", { name: "新建里程碑" });
          if (create && !(create as HTMLButtonElement).disabled) {
            fireEvent.click(create);
            const editor = within(await screen.findByRole("region", { name: "新建里程碑" }));
            fireEvent.change(editor.getByRole("textbox", { name: "里程碑名称" }), { target: { value: "归档外不应新增" } });
            fireEvent.click(editor.getByRole("button", { name: "创建" }));
          }
        } else if (extra === "milestone-edit" || extra === "milestone-edit-archive") {
          const edit = within(timeline).queryByRole("button", { name: `编辑计划节点 ${oldMilestone.name}` });
          if (edit && !(edit as HTMLButtonElement).disabled) {
            fireEvent.click(edit);
            const editor = within(await screen.findByRole("region", { name: "编辑计划节点" }));
            const name = editor.getByRole("textbox", { name: "节点名称" });
            fireEvent.change(name, { target: { value: "先前输入的节点草稿" } });
            if (extra === "milestone-edit-archive") {
              // 非激活历史计划初始可写，在编辑中另一个窗口完成归档。
              act(() => usePlanningStore.setState(state => ({ plans: state.plans.map(plan => plan.id === planId ? { ...plan, archived: true } : plan) })));
              expect(name).toHaveProperty("value", "先前输入的节点草稿");
            }
            const save = editor.getByRole("button", { name: "保存" });
            fireEvent.click(save); fireEvent.keyDown(save, { key: "Enter" });
            if (extra === "milestone-edit-archive") {
              expect(blockedWrite).not.toHaveBeenCalled();
              expect(save).toHaveProperty("disabled", true);
              expect(editor.getByText(/草稿仍保留，暂不能保存/)).toBeTruthy();
            }
          }
        } else if (extra === "milestone-delete" || extra === "milestone-delete-archive") {
          const remove = within(timeline).queryByRole("button", { name: `删除计划节点 ${oldMilestone.name}` });
          if (remove && !(remove as HTMLButtonElement).disabled) {
            fireEvent.click(remove);
            const dialog = within(await screen.findByRole("dialog", { name: "删除计划节点" }));
            if (extra === "milestone-delete-archive") act(() => usePlanningStore.setState(state => ({ plans: state.plans.map(plan => plan.id === planId ? { ...plan, archived: true } : plan) })));
            const confirm = dialog.queryByRole("button", { name: "删除计划节点" });
            if (confirm) fireEvent.click(confirm);
            if (extra === "milestone-delete-archive") {
              expect(screen.queryByRole("dialog", { name: "删除计划节点" })).toBeNull();
              act(() => usePlanningStore.setState(state => ({ plans: state.plans.map(plan => plan.id === planId ? { ...plan, archived: false } : plan) })));
              expect(screen.queryByRole("dialog", { name: "删除计划节点" })).toBeNull();
            }
          }
        }
        expect(blockedWrite).not.toHaveBeenCalled();
        if (archived) {
          expect(screen.queryByRole("button", { name: "新建里程碑" })).toBeNull();
          expect(within(timeline).queryByRole("button", { name: `编辑计划节点 ${oldMilestone.name}` })).toBeNull();
          expect(within(timeline).queryByRole("button", { name: `删除计划节点 ${oldMilestone.name}` })).toBeNull();
          fireEvent.click(within(timeline).getByRole("button", { name: "查看关联功能" }));
          expect((await screen.findByRole("tab", { name: "功能列表" })).getAttribute("aria-selected")).toBe("true");
        }
      }
      if (extra.startsWith("overview-")) {
        fireEvent.click(screen.getByRole("tab", { name: "项目总览" }));
        expect(await screen.findByRole("heading", { name: /构建关联历史计划/, level: 3 })).toBeTruthy();
        const attempt = (button: HTMLElement) => {
          fireEvent.click(button);
          fireEvent.keyDown(button, { key: "Enter" });
        };
        if (extra === "overview-edit") {
          const edit = screen.getByRole("button", { name: "编辑计划" });
          if (!(edit as HTMLButtonElement).disabled) {
            fireEvent.click(edit);
            const editor = within(await screen.findByRole("region", { name: "编辑计划" }));
            fireEvent.click(editor.getByRole("combobox", { name: "计划执行状态" }));
            fireEvent.click(await screen.findByRole("option", { name: "已完成" }));
            fireEvent.click(editor.getByRole("button", { name: "保存" }));
          } else {
            attempt(edit);
            expect(screen.queryByRole("region", { name: "编辑计划" })).toBeNull();
          }
          expect(blockedWrite).not.toHaveBeenCalled();
          expect(edit).toHaveProperty("disabled", true);
        } else if (extra === "overview-edit-archive" || extra === "overview-save-in-flight-archive") {
          const inFlight = extra === "overview-save-in-flight-archive";
          let rejectSave: (error: Error) => void = () => { throw new Error("保存未发起"); };
          const saveStarted = vi.fn<typeof store.updatePlan>(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
          if (inFlight) usePlanningStore.setState({ updatePlan: saveStarted });
          fireEvent.click(screen.getByRole("button", { name: "编辑计划" }));
          const editor = within(await screen.findByRole("region", { name: "编辑计划" }));
          const status = editor.getByRole("combobox", { name: "计划执行状态" });
          fireEvent.click(status);
          fireEvent.click(await screen.findByRole("option", { name: "已完成" }));
          const save = editor.getByRole("button", { name: "保存" });
          if (inFlight) {
            fireEvent.click(save);
            expect(saveStarted).toHaveBeenCalledWith(planId, { status: "completed", expected_revision: 3 });
          }
          act(() => setScopeArchived(true));
          if (inFlight) await act(async () => rejectSave(new Error("项目已归档")));
          expect(status.textContent).toContain("已完成");
          fireEvent.click(save);
          fireEvent.keyDown(save, { key: "Enter" });
          expect(blockedWrite).not.toHaveBeenCalled();
          expect(saveStarted).toHaveBeenCalledTimes(inFlight ? 1 : 0);
          expect(save).toHaveProperty("disabled", true);
          expect(status).toHaveProperty("disabled", true);
          expect(editor.getByText(/草稿仍保留，暂不能保存/)).toBeTruthy();
          if (inFlight) expect(editor.getByText(/保存失败：.*项目已归档/)).toBeTruthy();
          act(() => setScopeArchived(false));
          expect(save).toHaveProperty("disabled", false);
          expect(status.textContent).toContain("已完成");
          expect(blockedWrite).not.toHaveBeenCalled();
          expect(saveStarted).toHaveBeenCalledTimes(inFlight ? 1 : 0);
          if (inFlight) {
            saveStarted.mockResolvedValueOnce({ ...oldPlan, status: "completed", revision: 4 });
            fireEvent.click(save);
            await waitFor(() => expect(screen.queryByRole("region", { name: "编辑计划" })).toBeNull());
            expect(saveStarted).toHaveBeenCalledTimes(2);
            expect(saveStarted).toHaveBeenLastCalledWith(planId, { status: "completed", expected_revision: 3 });
          }
        } else if (extra === "overview-delete" || extra === "overview-delete-archive" || extra === "overview-delete-allowed") {
          const allowed = extra === "overview-delete-allowed";
          const previewHash = "a".repeat(64);
          // Actual R40 preview schema: complete impact records, historical target
          // is not the active backend plan, so it cannot select a successor.
          const impactKeys = [
            "milestonesDeleted", "featuresDeleted", "stepsDeleted", "activityDeleted", "issuesDeleted",
            "evidenceDeleted", "collabPlansDeleted", "visualDocsDeleted", "visualAssetsDeleted", "aiJobsDeleted",
            "issueLinksDeleted", "collabPlanLinksDeleted", "visualVersionsDeleted", "visualLinksDeleted",
            "issueFeatureLinksDeleted", "issueTaskLinksDeleted", "issueItemLinksDeleted", "issueCapabilityLinksDeleted",
            "importRecordsDeleted", "collabPlansDetached", "visualDocsDetached", "visualAssetsDetached",
            "aiJobsDetached", "releaseRetrosDetached", "taskScheduleLinksDeleted", "planDependenciesDeleted",
            "capabilityRequirementsDetached", "deliverablesDetached", "planVersionsPreserved",
            "tasksPreserved", "workspaceTaskMembershipsAdded",
          ];
          const impact = impactKeys.map((key, index) => ({
            key, count: ["milestonesDeleted", "featuresDeleted", "stepsDeleted"].includes(key) ? 1 : 0,
            requiresChecked: index >= 4 && index <= 23,
          }));
          const confirmation = { projectId: root.id, planId, expectedPlanRevision: oldPlan.revision,
            expectedRootRevision: oldPlan.project_revision, previewHash, confirm: true } as const;
          if (allowed) bridge.planningDeletePlanChecked.mockImplementationOnce(async () => {
            // Simulated committed backend: authoritative reload excludes the
            // deleted historical plan and preserves the actual current plan.
            bridge.planningListProjects.mockResolvedValue([activePlan]);
            return { projectId: root.id, planId, deleted: true, impact, successorId: null };
          });
          const button = screen.getByRole("button", { name: "删除计划" });
          if (!(button as HTMLButtonElement).disabled) {
            bridge.planningPreviewPlanDelete.mockResolvedValueOnce({
              projectId: root.id, planId, planRevision: oldPlan.revision, rootRevision: oldPlan.project_revision,
              title: oldPlan.name, archived: oldPlan.archived, isActive: false, successorId: null,
              blocked: null, impact, requiresChecked: false, previewHash,
            });
            fireEvent.click(button);
            const dialog = within(await screen.findByRole("dialog", { name: "删除计划" }));
            // Confirm must actually be enabled after the asynchronous preview.
            const loadedConfirm = dialog.getByRole("button", { name: "删除计划" });
            await waitFor(() => expect(loadedConfirm).toHaveProperty("disabled", false));
            expect(bridge.planningPreviewPlanDelete).toHaveBeenCalledExactlyOnceWith(root.id, planId);
            if (extra === "overview-delete-archive") act(() => setScopeArchived(true));
            const confirm = dialog.queryByRole("button", { name: "删除计划" });
            if (confirm) attempt(confirm);
          } else {
            attempt(button);
          }
          if (allowed) {
            await waitFor(() => expect(usePlanningStore.getState().plans.some(plan => plan.id === planId)).toBe(false));
            expect(bridge.planningDeletePlanChecked).toHaveBeenCalledExactlyOnceWith(confirmation);
            expect(bridge.planningDeleteProject).not.toHaveBeenCalled();
            expect(usePlanningStore.getState().plans.some(plan => plan.id === activePlan.id)).toBe(true);
          } else {
            expect(blockedWrite).not.toHaveBeenCalled();
            expect(bridge.planningDeletePlanChecked).not.toHaveBeenCalled();
            expect(bridge.planningDeleteProject).not.toHaveBeenCalled();
            expect(screen.queryByRole("dialog", { name: "删除计划" })).toBeNull();
            expect(button).toHaveProperty("disabled", true);
            if (extra === "overview-delete-archive") {
              act(() => setScopeArchived(false));
              expect(button).toHaveProperty("disabled", false);
              expect(screen.queryByRole("dialog", { name: "删除计划" })).toBeNull();
              expect(blockedWrite).not.toHaveBeenCalled();
            }
          }
        } else if (extra === "overview-archive-in-flight-archive") {
          // 真实 store → bridge：归档请求已提交时，不伪装取消，也不允许第二次归档、编辑或删除。
          let finishArchive: () => void = () => { throw new Error("归档未发起"); };
          const archivedPlan = { ...oldPlan, archived: true, revision: 4 };
          bridge.planningArchiveProject.mockImplementationOnce(() => new Promise(resolve => {
            finishArchive = () => resolve(archivedPlan);
          }));
          const archive = screen.getByRole("button", { name: "归档计划" });
          const edit = screen.getByRole("button", { name: "编辑计划" });
          const remove = screen.getByRole("button", { name: "删除计划" });
          attempt(archive);
          expect(bridge.planningArchiveProject).toHaveBeenCalledExactlyOnceWith(planId, true);
          for (const button of [archive, edit, remove]) {
            expect(button).toHaveProperty("disabled", true);
            attempt(button);
          }
          act(() => setScopeArchived(true));
          await act(async () => finishArchive());
          const restore = screen.getByRole("button", { name: "恢复计划" });
          expect(restore).toHaveProperty("disabled", true);
          attempt(restore);
          expect(bridge.planningArchiveProject).toHaveBeenCalledExactlyOnceWith(planId, true);
          expect(blockedWrite).not.toHaveBeenCalled();
          expect(screen.queryByRole("dialog", { name: "删除计划" })).toBeNull();
          expect(screen.queryByRole("region", { name: "编辑计划" })).toBeNull();
          act(() => setScopeArchived(false));
          expect(restore).toHaveProperty("disabled", false);
          expect(bridge.planningArchiveProject).toHaveBeenCalledExactlyOnceWith(planId, true);
        } else {
          const allowed = extra === "overview-restore-allowed";
          if (allowed) bridge.planningArchiveProject.mockResolvedValue({ ...oldPlan, archived: false, revision: 4 });
          const button = screen.getByRole("button", { name: planArchived ? "恢复计划" : "归档计划" });
          attempt(button);
          if (allowed) {
            await waitFor(() => expect(usePlanningStore.getState().plans.find(plan => plan.id === planId)?.archived).toBe(false));
            expect(bridge.planningArchiveProject).toHaveBeenCalledExactlyOnceWith(planId, false);
            expect(screen.getByRole("button", { name: "编辑计划" })).toHaveProperty("disabled", false);
          } else {
            expect(blockedWrite).not.toHaveBeenCalled();
            expect(bridge.planningArchiveProject).not.toHaveBeenCalled();
            expect(button).toHaveProperty("disabled", true);
          }
        }
        expect(bridge.projectHubPlanActivate).not.toHaveBeenCalled();
      }
      expect(selectProject).not.toHaveBeenCalled();
      expect(localStorage.getItem(key)).toBe("workItems");
    } finally {
      view.unmount();
      if (probeLocked) usePlanningStore.setState(writes);
      if (previousMilestones) bridge.planningListMilestones.mockImplementation(previousMilestones);
      localStorage.removeItem(key);
      useUiStore.setState({ roadmapFocusRequest: null });
      buildReviewNav.enabled = false;
    }
  }, 20_000);

  it("概览的流程入口切到研发管理并定位对应视图", async () => {
    renderPanel({ kind: "development", layout: devLayout("overview") });
    const flow = await screen.findByRole("group", { name: "研发管理流程入口" });
    fireEvent.click(within(flow).getByRole("button", { name: "工作项" }));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true"),
    );
  });

  it("概览临时打开版本页后，主动选择计划并离开研发管理，普通返回不重播旧深链", async () => {
    const preferenceKey = "task-dock:lifecycle:p1:managementView";
    localStorage.setItem(preferenceKey, "workItems");
    const panel = renderPanel({ kind: "development", layout: devLayout("overview") });
    try {
      const flow = await screen.findByRole("group", { name: "研发管理流程入口" });
      fireEvent.click(within(flow).getByRole("button", { name: "版本与发布" }));
      await waitFor(() => expect(screen.getByRole("tab", { name: "版本与发布" }).getAttribute("aria-selected")).toBe("true"));
      expect(localStorage.getItem(preferenceKey)).toBe("workItems");

      fireEvent.click(screen.getByRole("tab", { name: "计划与资源" }));
      await waitFor(() => expect(screen.getByRole("tab", { name: "计划与资源" }).getAttribute("aria-selected")).toBe("true"));
      expect(localStorage.getItem(preferenceKey)).toBe("plan");

      fireEvent.click(within(primaryNav()).getByRole("button", { name: "概览" }));
      await waitFor(() => expect(activeModule()).toBe("overview"));
      expect(screen.queryByRole("tablist", { name: "研发管理视图" })).toBeNull();
      fireEvent.click(within(primaryNav()).getByRole("button", { name: "研发管理" }));
      await waitFor(() => expect(screen.getByRole("tab", { name: "计划与资源" }).getAttribute("aria-selected")).toBe("true"));
      expect(screen.getByRole("tab", { name: "版本与发布" }).getAttribute("aria-selected")).toBe("false");
      expect(localStorage.getItem(preferenceKey)).toBe("plan");
    } finally {
      panel.unmount();
      localStorage.removeItem(preferenceKey);
    }
  });

  it("慢布局保存期间 A→B→新A 后，旧版本深链不能在普通进入研发管理时复活", async () => {
    const preferenceKey = "task-dock:lifecycle:p1:managementView";
    localStorage.setItem(preferenceKey, "workItems");
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    saveGate.blockModule = "projectManagement";
    saveGate.pending = pending;
    const panel = renderPanel({ kind: "development", layout: devLayout("overview") });
    const renderProject = (id: string) => {
      // useWorkspaceProjectContext 的实际 generation 在每次项目访问变化时递增。
      saveGate.projectGeneration += 1;
      resetContext(devLayout("overview"), { projectId: id });
      panel.rerender(<ProjectWorkspacePanel
        project={{ ...project("development"), id }}
        devProjects={[]}
        onProjectsChanged={async () => []}
        onSelectProject={() => undefined}
        onRefreshDevProjects={async () => undefined}
        onNavigateWorkbench={() => "pending"}
        onOpenDevWorkbench={() => undefined}
        onCreateProject={() => undefined}
        onNotice={() => undefined}
      />);
    };
    try {
      const flow = await screen.findByRole("group", { name: "研发管理流程入口" });
      fireEvent.click(within(flow).getByRole("button", { name: "版本与发布" }));
      await waitFor(() => expect(moduleApi.saveModule).toHaveBeenCalledWith("projectManagement"));
      expect(saveGate.staleCount).toBe(0);
      renderProject("p2");
      await screen.findByRole("group", { name: "研发管理流程入口" });
      renderProject("p1");
      await screen.findByRole("group", { name: "研发管理流程入口" });

      // 旧 A 布局写入迟到，实际 context 契约为 stale，且不写入新 A 布局。
      saveGate.blockModule = null;
      await act(async () => { release(); await pending; });
      expect(saveGate.staleCount).toBe(1);
      expect(activeModule()).toBe("overview");
      fireEvent.click(within(primaryNav()).getByRole("button", { name: "研发管理" }));
      await waitFor(() => expect(screen.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true"));
      expect(screen.getByRole("tab", { name: "版本与发布" }).getAttribute("aria-selected")).toBe("false");
      expect(localStorage.getItem(preferenceKey)).toBe("workItems");

      // 新 A 的主动选择仍持久化，新发临时定位仍有效，不能一律屏蔽 A 的后续请求。
      fireEvent.click(screen.getByRole("tab", { name: "计划与资源" }));
      await waitFor(() => expect(localStorage.getItem(preferenceKey)).toBe("plan"));
      fireEvent.click(within(primaryNav()).getByRole("button", { name: "概览" }));
      const currentFlow = await screen.findByRole("group", { name: "研发管理流程入口" });
      fireEvent.click(within(currentFlow).getByRole("button", { name: "版本与发布" }));
      await waitFor(() => expect(screen.getByRole("tab", { name: "版本与发布" }).getAttribute("aria-selected")).toBe("true"));
      expect(localStorage.getItem(preferenceKey)).toBe("plan");
    } finally {
      release();
      panel.unmount();
      localStorage.removeItem(preferenceKey);
    }
  });

  it("开发概览 loading 时统计显示占位，事项与接续卡不落空态", async () => {
    renderPanel({
      kind: "development",
      context: { status: "loading", items: [], links: [] },
    });
    const stats = await screen.findByLabelText("开发统计");
    expect(within(stats).getAllByText("—")).toHaveLength(4);
    expect(within(stats).queryByText("0")).toBeNull();
    const itemsCard = screen.getByLabelText("最近开发事项");
    const agentCard = screen.getByLabelText("Agent 接续");
    expect(within(itemsCard).getByText(/正在加载开发事项/)).toBeTruthy();
    // 加载占位放在预留三行高度的表体容器内居中，不能直接顶在表头左下角。
    expect(itemsCard.querySelector(".d1-overview-items-loading .ui-loading")).toBeTruthy();
    expect(itemsCard.querySelector(".d1-table > .ui-loading")).toBeNull();
    expect(within(agentCard).getByText(/正在加载关联任务/)).toBeTruthy();
    expect(within(itemsCard).queryByText(/还没有开发事项/)).toBeNull();
    expect(within(agentCard).queryByText(/还没有关联任务/)).toBeNull();
    // 加载态表体整块可点击，与加载后的行保持同一跳转语义。
    fireEvent.click(within(itemsCard).getByRole("button", { name: "查看全部开发事项" }));
    await waitFor(() => expect(activeModule()).toBe("items"));
  });

  it("关联任务通道慢时不拖住开发事项与统计，只占位自身", async () => {
    renderPanel({
      kind: "development",
      context: {
        status: "loading",
        error: null,
        itemsStatus: "ready",
        linksStatus: "loading",
        items: [item],
        links: [],
      },
    });
    const stats = await screen.findByLabelText("开发统计");
    expect(within(stats).getAllByText("—")).toHaveLength(1);
    expect(within(stats).getAllByText("1").length).toBeGreaterThan(0);
    const itemsCard = screen.getByLabelText("最近开发事项");
    expect(within(itemsCard).getByText("第一章推进")).toBeTruthy();
    expect(itemsCard.querySelector(".d1-overview-items-loading")).toBeNull();
    const agentCard = screen.getByLabelText("Agent 接续");
    expect(within(agentCard).getByText(/正在加载关联任务/)).toBeTruthy();
  });

  it("开发概览 error 时统计仍为占位，并明确提示读取失败", async () => {
    renderPanel({
      kind: "development",
      context: { status: "error", error: "db unavailable", items: [], links: [] },
    });
    const stats = await screen.findByLabelText("开发统计");
    expect(within(stats).getAllByText("—")).toHaveLength(4);
    expect(
      screen.getByText(/项目数据读取失败：db unavailable；统计保持「—」，不显示为 0/),
    ).toBeTruthy();
  });

  it("开发概览首次读取失败时事项/关联卡显示原因，不显示空态", async () => {
    renderPanel({
      kind: "development",
      context: { status: "error", error: "db unavailable", items: [], links: [] },
    });
    await screen.findByText(/项目数据读取失败：db unavailable/);
    const itemsCard = screen.getByLabelText("最近开发事项");
    const agentCard = screen.getByLabelText("Agent 接续");

    expect(within(itemsCard).getByText(/开发事项读取失败：db unavailable/)).toBeTruthy();
    expect(within(agentCard).getByText(/关联任务读取失败：db unavailable/)).toBeTruthy();
    expect(within(itemsCard).queryByText(/还没有开发事项/)).toBeNull();
    expect(within(agentCard).queryByText(/还没有关联任务/)).toBeNull();
  });

  it("开发概览错误态重试复用 context.reload 并恢复真实数据", async () => {
    renderPanel({
      kind: "development",
      context: { status: "error", error: "db unavailable", items: [], links: [] },
    });
    await screen.findByText(/项目数据读取失败：db unavailable/);
    reloadApi.next = () => {
      ctxStore.set({
        ...ctxStore.get(),
        status: "ready",
        error: null,
        itemsStatus: "ready",
        linksStatus: "ready",
        itemsError: null,
        linksError: null,
        items: [item],
        links: [link],
      });
    };

    fireEvent.click(
      within(
        screen
          .getByText(/项目数据读取失败：db unavailable/)
          .closest(".d1-note") as HTMLElement,
      ).getByRole("button", { name: "重试" }),
    );

    await waitFor(() => expect(reloadApi.calls).toBe(1));
    await waitFor(() => {
      expect(within(screen.getByLabelText("最近开发事项")).getByText("第一章推进")).toBeTruthy();
    });
    expect(screen.queryByText(/开发事项读取失败/)).toBeNull();
    expect(screen.queryByText(/关联任务读取失败/)).toBeNull();
  });

  it("开发概览刷新失败但保留旧数据时保留内容，不翻成空态", async () => {
    renderPanel({
      kind: "development",
      context: { status: "ready", error: null, items: [item], links: [link] },
    });
    await screen.findByText("第一章推进");

    act(() => {
      ctxStore.set({
        ...ctxStore.get(),
        status: "error",
        error: "refresh failed",
        itemsStatus: "error",
        linksStatus: "error",
        itemsError: "refresh failed",
        linksError: "refresh failed",
      });
    });

    const itemsCard = screen.getByLabelText("最近开发事项");
    expect(within(itemsCard).getByText("第一章推进")).toBeTruthy();
    expect(within(itemsCard).queryByText(/开发事项读取失败/)).toBeNull();
    expect(within(itemsCard).queryByText(/还没有开发事项/)).toBeNull();
    expect(screen.getByLabelText("Agent 接续")).toBeTruthy();
    expect(screen.queryByText(/还没有关联任务/)).toBeNull();
    const stats = screen.getByLabelText("开发统计");
    expect(within(stats).getAllByText("—")).toHaveLength(4);
    expect(screen.getByText(/项目数据读取失败：refresh failed/)).toBeTruthy();
  });

  it("开发概览 ready 且集合确实为空时仍显示真实空态", async () => {
    renderPanel({
      kind: "development",
      context: { status: "ready", error: null, items: [], links: [] },
    });
    await screen.findByLabelText("开发统计");
    expect(within(screen.getByLabelText("最近开发事项")).getByText(/还没有开发事项/)).toBeTruthy();
    expect(within(screen.getByLabelText("Agent 接续")).getByText(/还没有关联任务/)).toBeTruthy();
  });

  it("开发概览 ready 空项目显示真实 0 与开发事项引导", async () => {
    renderPanel({
      kind: "development",
      context: { status: "ready", items: [], links: [] },
    });
    const stats = await screen.findByLabelText("开发统计");
    expect(within(stats).getAllByText("0")).toHaveLength(4);
    expect(screen.getByText(/从「新建开发事项」开始记录/)).toBeTruthy();
  });

  it("从概览新建直接打开事项表单，取消后从查看全部返回不再重放", async () => {
    const user = userEvent.setup();
    renderPanel({ kind: "development" });
    await user.click(await screen.findByRole("button", { name: "新建开发事项" }));
    const dialog = await screen.findByRole("dialog", { name: "新建事项" });
    expect(within(dialog).getByRole("textbox", { name: "新事项标题" })).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await user.click(within(primaryNav()).getByRole("button", { name: "概览" }));
    await user.click(await screen.findByRole("button", { name: "查看全部事项" }));
    await waitFor(() => expect(currentOf(primaryNav())).toEqual(["开发事项"]));
    expect(screen.queryByRole("dialog", { name: "新建事项" })).toBeNull();
  });

  it("开发概览页头只保留工作目录，关联仓库直达选择框，普通设置仍打开只读摘要", async () => {
    const user = userEvent.setup();
    renderPanel({ kind: "development" });
    const header = screen.getByText("工作目录").closest(".wb-page-header") as HTMLElement;
    expect(within(header).getByText("工作目录")).toBeTruthy();
    expect(within(header).queryByText("项目描述")).toBeNull();
    await user.click(await screen.findByRole("button", { name: "去设置关联仓库" }));
    const picker = await screen.findByRole("combobox", { name: "关联开发项目" });
    await waitFor(() => expect(document.activeElement).toBe(picker));
    await user.click(within(primaryNav()).getByRole("button", { name: "概览" }));
    await waitFor(() => expect(currentOf(primaryNav())).toEqual(["概览"]));
    await user.click(within(primaryNav()).getByRole("button", { name: "设置" }));
    expect(await screen.findByRole("button", { name: "编辑" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "关联开发项目" })).toBeNull();
  });

  it("开发事项空态使用开发文案，不落到写作分支", async () => {
    renderPanel({
      kind: "development",
      layout: devLayout("items"),
      context: { status: "ready", items: [], links: [] },
    });
    fireEvent.click(await screen.findByRole("button", { name: "列表" }));
    expect(await screen.findByText(/还没有开发事项.*新建事项/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建事项/ }).hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText(/写作事项/)).toBeNull();
    expect(screen.queryByText(/还没有写作事项/)).toBeNull();
  });

  it("开发任务来源在切项目首帧隔离；旧请求迟到不能替换当前来源", async () => {
    const fixture = (projectId: string, title: string) => ({
      summary: {
        projectId,
        tasks: [{
          taskId: `source-${projectId}`, title, status: "pending", priority: 1, dueAt: null,
          linkOrigin: "plan", linkOrigins: ["plan"], planPhaseId: null, planPhaseCurrent: false,
        }],
      },
    });
    let finishB!: (value: ReturnType<typeof fixture>) => void;
    const responseB = new Promise<ReturnType<typeof fixture>>((resolve) => { finishB = resolve; });
    devSourcesApi.summary.mockResolvedValueOnce(fixture("p1", "A 的计划任务"))
      .mockReturnValueOnce(responseB)
      .mockResolvedValueOnce(fixture("p1", "A 重新加载的计划任务"));

    const view = renderPanel({ kind: "development", layout: devLayout("links") });
    await screen.findByText("A 的计划任务");
    const renderProject = (projectId: string) => {
      resetContext(devLayout("links"), { projectId });
      view.rerender(
        <ProjectWorkspacePanel
          project={{ ...project("development"), id: projectId }}
          devProjects={[]}
          onProjectsChanged={async () => []}
          onSelectProject={() => undefined}
          onRefreshDevProjects={async () => undefined}
          onNavigateWorkbench={() => "pending"}
          onOpenDevWorkbench={() => undefined}
          onCreateProject={() => undefined}
          onNotice={() => undefined}
        />,
      );
    };
    renderProject("p2");
    const bRenders = devSourcesApi.observe.mock.calls.filter(([id]) => id === "p2");
    expect(bRenders.length).toBeGreaterThan(0);
    expect(bRenders.every(([, ids, status]) => ids?.length === 0 && status === "loading")).toBe(true);
    expect(screen.queryByText("A 的计划任务")).toBeNull();

    renderProject("p1");
    await screen.findByText("A 重新加载的计划任务");
    await act(async () => {
      finishB(fixture("p2", "迟到的 B 计划任务"));
      await responseB;
    });
    expect(screen.queryByText("迟到的 B 计划任务")).toBeNull();
    expect(screen.getByText("A 重新加载的计划任务")).toBeTruthy();
  });

  it("开发任务关联页渲染双任务卡，不出现写作空提示", async () => {
    renderPanel({
      kind: "development",
      layout: devLayout("links"),
      context: { status: "ready", items: [], links: [] },
    });
    expect(await screen.findByTestId("links-stat-available")).toBeTruthy();
    expect(screen.getByRole("region", { name: "已关联任务" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "可关联任务" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "任务关联统计" })).toBeTruthy();
    expect(screen.getByText("来源分布")).toBeTruthy();
    expect(screen.queryByText("关联规则")).toBeNull();
    expect(screen.queryByText(/将写作与/)).toBeNull();
  });

  it("归档项目禁用事项新增、状态切换和删除，保留只读浏览", async () => {
    renderPanel({
      kind: "development",
      archived: true,
      layout: devLayout("items"),
    });
    expect(await screen.findByText(/该项目已归档，事项、任务关联和项目信息只读/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /新建事项/ }) as HTMLButtonElement).disabled).toBe(true);
    const addButtons = screen.getAllByRole("button", { name: /新建事项/ }) as HTMLButtonElement[];
    expect(addButtons.length).toBeGreaterThan(0);
    for (const button of addButtons) expect(button.disabled).toBe(true);
    // 看板卡只负责打开详情；状态切换与删除在列表视图的按钮上，切过去验禁用。
    fireEvent.click(screen.getByRole("button", { name: "列表" }));
    expect(
      (screen.getByRole("button", { name: /切换「第一章推进」状态/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: /删除事项「第一章推进」/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getAllByText("第一章推进").length).toBeGreaterThan(0);
  });

  it("归档项目禁用任务关联的新增与解除，仍展示已关联任务", async () => {
    pickerApi.tasks = [
      {
        id: "t2",
        title: "可关联任务",
        status: "pending",
        priority: 1,
        due_at: null,
        updated_at: "2026-11-20T08:00:00+00:00",
      },
    ];
    renderPanel({
      kind: "development",
      archived: true,
      layout: devLayout("links"),
    });
    expect(await screen.findByTestId("links-stat-linked")).toBeTruthy();
    expect(screen.getByText("写作任务")).toBeTruthy();
    expect((screen.getByRole("button", { name: "解除关联" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "关联" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("归档项目禁用项目信息编辑，但保留恢复为进行中的生命周期入口", async () => {
    renderPanel({
      kind: "development",
      archived: true,
      layout: devLayout("settings"),
    });
    expect(await screen.findByText(/该项目已归档，事项、任务关联和项目信息只读/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "编辑" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "恢复为进行中" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("项目设置原型单列分节的 DOM 顺序与左侧导航一致，CSS 不再用 order 重排", async () => {
    renderPanel({
      kind: "development",
      layout: devLayout("settings"),
    });
    expect(await screen.findByText(/资源与开发流程的协同/)).toBeTruthy();
    const settings = document.querySelector(".ws-settings-dev-proto");
    expect(settings).not.toBeNull();
    expect(document.querySelector(".ws-settings")).toBeNull();

    // 左侧吸顶导航卡：8 个真实 button 导航项 + 当前工作空间摘要块。
    const nav = screen.getByRole("complementary", { name: "设置导航" });
    expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "项目信息",
      "目标资料",
      "工作空间能力",
      "仓库与目录配置",
      "成员与权限",
      "数据与安全",
      "界面布局",
      "项目生命周期",
    ]);
    expect(within(nav).getByText("当前工作空间")).toBeTruthy();

    // 右侧 stack 分节顺序 = 左侧导航顺序（DOM 自然顺序，无 order 重排）。
    const ids = [
      "dev-settings-info",
      "dev-settings-goal",
      "dev-settings-cap",
      "dev-settings-repo",
      "dev-settings-members",
      "dev-settings-security",
      "dev-settings-config",
      "dev-settings-lifecycle",
    ];
    const sections = ids.map((id) => document.getElementById(id)!);
    for (let i = 0; i < sections.length - 1; i += 1) {
      expect(
        sections[i].compareDocumentPosition(sections[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }

    // 原有 aria-label 与只读/可写 data-mode 契约保留；项目资源卡仍在页内。
    expect(screen.getByLabelText("项目目标资料").id).toBe("dev-settings-goal");
    expect(screen.getByLabelText("工作空间能力").id).toBe("dev-settings-cap");
    expect(screen.getByLabelText("仓库与目录配置").id).toBe("dev-settings-repo");
    expect(screen.getByLabelText("工作空间配置").getAttribute("data-mode")).toBe("readonly");
    expect(screen.getByLabelText("成员与权限").getAttribute("data-mode")).toBe("readonly");
    expect(screen.getByLabelText("数据与安全").getAttribute("data-mode")).toBe("readonly");
    expect(screen.getByLabelText("项目生命周期").getAttribute("data-mode")).toBe("editable");
    expect(screen.getByLabelText("界面布局").getAttribute("data-mode")).toBeNull();
    expect(screen.getByTestId("resources-stub")).toBeTruthy();

    // DOM 顺序即视觉与键盘顺序；旧的小屏 order 重排不得回归。
    expect(panelStyles).not.toMatch(/\.ws-settings-(?:info|cap|danger)[^{]*\{[^}]*[;{\s]order\s*:/);
    expect(settingsDevStyles).not.toMatch(/(?:^|[;{\s])order\s*:/);
  });
});

describe("小说概览：事项状态按独立通道接入（P1）", () => {
  it("Panel 传 itemsStatus / itemsError 给概览，不用整体 ctx.status 冒充事项状态", async () => {
    renderPanel({
      immersiveMode: true,
      context: {
        status: "ready",
        error: null,
        itemsStatus: "error",
        itemsError: "事项读取失败：事项表读取失败",
        items: [item],
        links: [link],
      },
    });
    await waitFor(() =>
      expect(screen.getByLabelText("下一步重点")).toBeTruthy(),
    );
    const focus = screen.getByLabelText("下一步重点");
    expect(within(focus).getAllByText(/写作事项读取失败/).length).toBeGreaterThan(0);
    // 旧实现会把整体 ctx.status=ready 或无来源状态传进来，导致这里落成「暂无事项」。
    expect(within(focus).queryByText(/暂无事项/)).toBeNull();
  });
});

describe("右侧上下文栏（P1）", () => {
  it("沉浸态把当前模块的专业信息投送到详情宿主", async () => {
    renderPanel({ immersiveMode: true, withDetailHost: true });
    // 详情卡是 <section aria-label>，在 jsdom 下按 aria-label 定位。
    const card = await screen.findByLabelText("小说工作空间");
    expect(within(card).getByText("项目类型")).toBeTruthy();
    expect(within(card).getByText("当前模块")).toBeTruthy();
    expect(within(card).getAllByText(/^概览$/).length).toBeGreaterThan(0);
    expect(within(card).getByRole("button", { name: "编辑模块布局" })).toBeTruthy();
  });

  it("全局模式不投送详情卡，右栏保持原样", async () => {
    renderPanel({ immersiveMode: false, withDetailHost: true });
    await waitFor(() => expect(screen.getByRole("navigation", { name: "工作空间模块" })).toBeTruthy());
    expect(screen.queryByText("项目类型")).toBeNull();
  });
});


// ── 第二轮：分组事务回滚 / ARIA / 一级键盘 ─────────────────────────────

describe("导航分组切换事务回滚（NAV-GUARD）", () => {
  let unregister: (() => void) | null = null;

  afterEach(() => {
    unregister?.();
    unregister = null;
  });

  function novelLayout(activeModule: WorkspaceLayoutConfig["activeModule"]) {
    return { ...defaultLayout(WORKSPACE_PROFILES.novel), activeModule };
  }

  function installDirtyGuard() {
    unregister = registerModuleGuard({
      id: "nav-guard-dirty-form",
      label: () => "正文草稿表单",
      isDirty: () => true,
      discard: () => undefined,
    });
  }

  it("NAV-GUARD-01：其他分组被未保存守卫取消后，恢复原分组展开", async () => {
    installDirtyGuard();
    renderPanel({ immersiveMode: true, layout: novelLayout("worldview") });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    const setting = groupButton("人物与世界观");
    const revision = groupButton("修订与审校");
    expect(setting.getAttribute("data-expanded")).toBe("true");

    fireEvent.click(revision);
    const dialog = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "继续编辑" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).toBeNull(),
    );
    expect(activeModule()).toBe("worldview");
    await waitFor(() => {
      expect(groupButton("人物与世界观").getAttribute("data-expanded")).toBe("true");
      expect(groupButton("修订与审校").getAttribute("data-expanded")).toBe("false");
    });
    expect(screen.queryByRole("navigation", { name: "修订与审校子模块" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "人物与世界观子模块" })).toBeTruthy();
  });

  it("NAV-GUARD-02：正文 flush 失败后，原分组展开与当前页保持", async () => {
    renderPanel({ immersiveMode: true, layout: novelLayout("manuscript") });
    await screen.findByTestId("manuscript-stub");
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    flushStore.flush = vi.fn(async () => false);
    const manuscript = groupButton("写作工作台");
    const setting = groupButton("人物与世界观");
    expect(manuscript.getAttribute("data-expanded")).toBe("true");

    fireEvent.click(setting);
    await waitFor(() => expect(flushStore.flush).toHaveBeenCalled());

    expect(activeModule()).toBe("manuscript");
    await waitFor(() => {
      expect(groupButton("写作工作台").getAttribute("data-expanded")).toBe("true");
      expect(groupButton("人物与世界观").getAttribute("data-expanded")).toBe("false");
    });
    expect(screen.queryByRole("navigation", { name: "人物与世界观子模块" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "写作工作台子模块" })).toBeTruthy();
  });

  it("NAV-GUARD-03：确认放弃并成功切换后，新分组保持展开", async () => {
    installDirtyGuard();
    renderPanel({ immersiveMode: true, layout: novelLayout("worldview") });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    fireEvent.click(groupButton("修订与审校"));
    const dialog = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "放弃并离开" }));

    await waitFor(() => expect(activeModule()).toBe("revisions"));
    expect(groupButton("修订与审校").getAttribute("data-expanded")).toBe("true");
    expect(groupButton("人物与世界观").getAttribute("data-expanded")).toBe("false");
    expect(screen.getByRole("navigation", { name: "修订与审校子模块" })).toBeTruthy();
  });

  it("NAV-GUARD-04：快速连续切组，迟到请求不得覆盖最新展开", async () => {
    renderPanel({ immersiveMode: true, layout: novelLayout("worldview") });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    let releaseFirst!: () => void;
    saveGate.blockModule = "storyPlanning";
    saveGate.pending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    fireEvent.click(groupButton("故事规划"));
    await waitFor(() => expect(moduleApi.saveModule).toHaveBeenCalledWith("storyPlanning"));
    expect(groupButton("故事规划").getAttribute("data-expanded")).toBe("true");

    fireEvent.click(groupButton("修订与审校"));
    await waitFor(() => expect(activeModule()).toBe("revisions"));
    expect(groupButton("修订与审校").getAttribute("data-expanded")).toBe("true");

    // 第一个请求此时才落地，必须被序号判为过期，不能把界面回滚到旧展开。
    releaseFirst();
    await waitFor(() => {
      expect(groupButton("修订与审校").getAttribute("data-expanded")).toBe("true");
      expect(groupButton("故事规划").getAttribute("data-expanded")).toBe("false");
    });
    expect(activeModule()).toBe("revisions");
    expect(screen.getByRole("navigation", { name: "修订与审校子模块" })).toBeTruthy();
  });

  it("NAV-GUARD-05：成功切换后当前叶子唯一，当前页与展开分组一致", async () => {
    installDirtyGuard();
    renderPanel({ immersiveMode: true, layout: novelLayout("worldview") });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    fireEvent.click(groupButton("修订与审校"));
    const dialog = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "放弃并离开" }));
    await waitFor(() => expect(activeModule()).toBe("revisions"));

    const sidebarCurrent = within(
      screen.getByRole("complementary", { name: "项目专属导航" }),
    )
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-current") === "page");
    expect(sidebarCurrent.map((button) => button.textContent)).toEqual(["版本"]);
    expect(currentOf(subNav("修订与审校子模块"))).toEqual(["版本"]);
    expect(groupButton("修订与审校").getAttribute("data-expanded")).toBe("true");
    expect(groupButton("人物与世界观").getAttribute("data-expanded")).toBe("false");
  });
});

// ── 第三轮：导航事务异常兜底（NAV-EXC）────────────────────────────────
//
// 契约：`onSelectGroup` 必须稳定返回 Promise<boolean>；意外 rejection 由事务
// 所有者（switchModule）统一转为 false + 可追踪提示，导航层只按 false 回滚。
// 任何调用路径都不得留下未处理的 Promise rejection。

describe("导航事务异常兜底（NAV-EXC）", () => {
  function novelLayout(activeModule: WorkspaceLayoutConfig["activeModule"]) {
    return { ...defaultLayout(WORKSPACE_PROFILES.novel), activeModule };
  }

  /** 运行场景并收集未处理拒绝：异常必须在事务层被消费。 */
  async function collectUnhandled(run: () => Promise<void>): Promise<unknown[]> {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await run();
      // 未处理拒绝在微任务队列清空后才上报，留一个宏任务窗口再判定。
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    return unhandled;
  }

  it("NAV-EXC-01：多模块切组 rejection 回滚展开并提示，不留下未处理拒绝", async () => {
    const notices: Array<[string, string]> = [];
    const unhandled = await collectUnhandled(async () => {
      renderPanel({
        immersiveMode: true,
        layout: novelLayout("worldview"),
        onNotice: (kind, text) => notices.push([kind, text]),
      });
      await waitFor(() => expect(groupButtons()).toHaveLength(10));

      saveGate.rejectNextModule = "revisions";
      fireEvent.click(groupButton("修订与审校"));

      await waitFor(() =>
        expect(
          notices.some(([kind, text]) => kind === "error" && text.includes("模块切换失败")),
        ).toBe(true),
      );
      // 原页面与展开状态不变：仍停在人物与世界观。
      expect(activeModule()).toBe("worldview");
      await waitFor(() => {
        expect(groupButton("人物与世界观").getAttribute("data-expanded")).toBe("true");
        expect(groupButton("修订与审校").getAttribute("data-expanded")).toBe("false");
      });
      expect(screen.queryByRole("navigation", { name: "修订与审校子模块" })).toBeNull();
    });
    expect(unhandled).toHaveLength(0);
  });

  it("NAV-EXC-02：单模块分组 rejection 不留未处理拒绝，后续正常切换仍可用", async () => {
    const unhandled = await collectUnhandled(async () => {
      renderPanel({ immersiveMode: true, layout: novelLayout("worldview") });
      await waitFor(() => expect(groupButtons()).toHaveLength(10));

      saveGate.rejectNextModule = "overview";
      fireEvent.click(groupButton("概览"));
      await waitFor(() => expect(moduleApi.saveModule).toHaveBeenCalledWith("overview"));
      // 页面保持原模块；单模块分组不产生乐观展开。
      expect(activeModule()).toBe("worldview");
      expect(groupButton("概览").getAttribute("data-expanded")).toBeNull();

      // 事务所有者已恢复：下一次正常切换仍然成功。
      fireEvent.click(groupButton("概览"));
      await waitFor(() => expect(activeModule()).toBe("overview"));
      expect(moduleApi.saveModule).toHaveBeenCalledTimes(2);
    });
    expect(unhandled).toHaveLength(0);
  });
});

describe("导航 ARIA 与一级键盘（第二轮）", () => {
  function novelLayout(activeModule: WorkspaceLayoutConfig["activeModule"]) {
    return { ...defaultLayout(WORKSPACE_PROFILES.novel), activeModule };
  }

  it("NAV-ARIA-01：二级卸载时移除 aria-controls，展开后恢复真实引用", async () => {
    renderPanel({ immersiveMode: true, layout: novelLayout("worldview") });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    const setting = groupButton("人物与世界观");
    expect(setting.getAttribute("aria-expanded")).toBe("true");
    expect(setting.getAttribute("aria-controls")).toBe("ws-nav-sub-setting");
    expect(document.getElementById("ws-nav-sub-setting")).not.toBeNull();

    fireEvent.click(setting);
    await waitFor(() => expect(setting.getAttribute("aria-expanded")).toBe("false"));
    expect(setting.getAttribute("aria-controls")).toBeNull();
    expect(document.getElementById("ws-nav-sub-setting")).toBeNull();

    fireEvent.click(setting);
    await waitFor(() => expect(setting.getAttribute("aria-expanded")).toBe("true"));
    expect(setting.getAttribute("aria-controls")).toBe("ws-nav-sub-setting");
    expect(document.getElementById("ws-nav-sub-setting")).not.toBeNull();
    expect(activeModule()).toBe("worldview");
  });

  it("NAV-KBD-01：一级分组 ↑/↓/Home/End 只移动焦点，不切模块", async () => {
    renderPanel({ immersiveMode: true, layout: novelLayout("worldview") });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));
    const groups = groupButtons();

    groups[0].focus();
    fireEvent.keyDown(groups[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(groups[1]);
    fireEvent.keyDown(groups[1], { key: "End" });
    expect(document.activeElement).toBe(groups[groups.length - 1]);
    fireEvent.keyDown(groups[groups.length - 1], { key: "Home" });
    expect(document.activeElement).toBe(groups[0]);
    fireEvent.keyDown(groups[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(groups[groups.length - 1]);

    expect(activeModule()).toBe("worldview");
    expect(moduleApi.saveModule).not.toHaveBeenCalled();

    // 二级键盘继续由 SectionNavigation 处理，不冒泡触发一级焦点移动。
    const sub = subNav("人物与世界观子模块");
    const subItems = within(sub).getAllByRole("button");
    subItems[0].focus();
    fireEvent.keyDown(subItems[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(subItems[1]);
    expect(moduleApi.saveModule).not.toHaveBeenCalled();
  });

  it("NAV-KBD-02：一级分组点击仍由鼠标/键盘激活，键盘移动本身不展开", async () => {
    renderPanel({ immersiveMode: true, layout: novelLayout("overview") });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    const setting = groupButton("人物与世界观");
    setting.focus();
    fireEvent.keyDown(setting, { key: "ArrowDown" });
    expect(setting.getAttribute("data-expanded")).toBe("false");
    expect(activeModule()).toBe("overview");

    fireEvent.click(setting);
    await waitFor(() => expect(activeModule()).toBe("characters"));
    expect(groupButton("人物与世界观").getAttribute("data-expanded")).toBe("true");
  });
});

// ── 折叠并发（第二轮）────────────────────────────────────────────────

describe("导航折叠并发保护（NAV-COLLAPSE）", () => {
  it("连续两次切换：前一次写入完成不能清除后发乐观状态", async () => {
    const writes = deferNavCollapseWrites();
    renderPanel({ immersiveMode: true });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    fireEvent.click(within(aside).getByRole("button", { name: "收起导航" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(aside.getAttribute("data-collapsed")).toBe("true");

    fireEvent.click(within(aside).getByRole("button", { name: "展开导航" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(aside.getAttribute("data-collapsed")).toBeNull();

    await act(async () => {
      writes[0].resolve();
    });
    expect(aside.getAttribute("data-collapsed")).toBeNull();

    await act(async () => {
      writes[1].resolve();
    });
    expect(aside.getAttribute("data-collapsed")).toBeNull();
    expect(navLayoutApi.collapsed).toBe(false);
  });

  it("连续三次切换：最终 UI 与最后落库值一致", async () => {
    const writes = deferNavCollapseWrites();
    renderPanel({ immersiveMode: true });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    fireEvent.click(within(aside).getByRole("button", { name: "收起导航" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    fireEvent.click(within(aside).getByRole("button", { name: "展开导航" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    fireEvent.click(within(aside).getByRole("button", { name: "收起导航" }));
    await waitFor(() => expect(writes).toHaveLength(3));

    await act(async () => {
      writes[0].resolve();
      writes[1].resolve();
    });
    expect(aside.getAttribute("data-collapsed")).toBe("true");

    await act(async () => {
      writes[2].resolve();
    });
    expect(aside.getAttribute("data-collapsed")).toBe("true");
    expect(navLayoutApi.collapsed).toBe(true);
  });

  it("写入失败后再次操作：过期失败不回滚，最新失败只回滚到已落库值", async () => {
    const writes = deferNavCollapseWrites();
    const notices: string[] = [];
    renderPanel({
      immersiveMode: true,
      onNotice: (_kind, text) => notices.push(text),
    });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    fireEvent.click(within(aside).getByRole("button", { name: "收起导航" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    fireEvent.click(within(aside).getByRole("button", { name: "展开导航" }));
    await waitFor(() => expect(writes).toHaveLength(2));

    // 第一次失败晚于第二次操作开始：不得回滚当前（展开）草稿。
    await act(async () => {
      writes[0].reject(new Error("第一次写入失败"));
    });
    expect(aside.getAttribute("data-collapsed")).toBeNull();

    await act(async () => {
      writes[1].reject(new Error("第二次写入失败"));
    });
    // 两次都没有落库，最终回到初始展开；只有当前失败提示一次。
    expect(aside.getAttribute("data-collapsed")).toBeNull();
    expect(navLayoutApi.collapsed).toBe(false);
    expect(notices.filter((text) => text.includes("导航折叠状态未保存"))).toHaveLength(1);
  });

  it("重新挂载后恢复最终持久化折叠状态", async () => {
    const writes = deferNavCollapseWrites();
    const view = renderPanel({ immersiveMode: true });
    const aside = await screen.findByRole("complementary", { name: "项目专属导航" });
    await waitFor(() => expect(groupButtons()).toHaveLength(10));

    fireEvent.click(within(aside).getByRole("button", { name: "收起导航" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    await act(async () => {
      writes[0].resolve();
    });
    expect(aside.getAttribute("data-collapsed")).toBe("true");

    view.unmount();
    renderPanel({ immersiveMode: true });
    const remounted = await screen.findByRole("complementary", { name: "项目专属导航" });
    expect(remounted.getAttribute("data-collapsed")).toBe("true");
    expect(within(remounted).getByRole("button", { name: "展开导航" })).toBeTruthy();
  });
});

// ── 错误来源归属（第二轮）────────────────────────────────────────────

describe("导航错误来源归属（NAV-ERROR-SOURCE）", () => {
  function renderWithContext(context: Record<string, unknown>) {
    renderPanel({ immersiveMode: true, context });
  }

  it("项目实例读取失败：导航错误指向项目实例，不冒充导航配置", async () => {
    renderWithContext({
      status: "error",
      navStatus: "error",
      navError: "项目实例读取失败：db unavailable",
      errorSource: "instance",
      error: "项目实例读取失败：db unavailable",
    });
    await screen.findByRole("complementary", { name: "项目专属导航" });

    const error = await screen.findByTestId("workspace-nav-error");
    expect(within(error).getByText("项目工作空间数据读取失败")).toBeTruthy();
    expect(within(error).getByText("项目实例读取失败：db unavailable")).toBeTruthy();
    expect(screen.getAllByText(/项目实例读取失败：db unavailable/).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/导航配置读取失败/)).toBeNull();
  });

  it("事项读取失败：导航仍可用，页面错误准确归到事项", async () => {
    renderWithContext({
      status: "error",
      navStatus: "ready",
      navError: null,
      errorSource: "items",
      error: "事项读取失败：items db unavailable",
    });
    await screen.findByRole("complementary", { name: "项目专属导航" });

    expect(screen.getByRole("navigation", { name: "工作空间分组" })).toBeTruthy();
    expect(groupButtons()).toHaveLength(10);
    expect(screen.queryByTestId("workspace-nav-error")).toBeNull();
    expect(screen.getByText(/事项读取失败：items db unavailable/)).toBeTruthy();
    expect(screen.queryByText(/导航配置读取失败/)).toBeNull();
  });

  it("任务关联读取失败：导航仍可用，页面错误准确归到任务关联", async () => {
    renderWithContext({
      status: "error",
      navStatus: "ready",
      navError: null,
      errorSource: "links",
      error: "任务关联读取失败：links db unavailable",
    });
    await screen.findByRole("complementary", { name: "项目专属导航" });

    expect(screen.getByRole("navigation", { name: "工作空间分组" })).toBeTruthy();
    expect(groupButtons()).toHaveLength(10);
    expect(screen.queryByTestId("workspace-nav-error")).toBeNull();
    expect(screen.getByText(/任务关联读取失败：links db unavailable/)).toBeTruthy();
  });

  it("正常导航但其他项目数据失败：默认入口保留，不提示改导航布局", async () => {
    renderWithContext({
      status: "error",
      navStatus: "ready",
      navError: null,
      errorSource: "items",
      error: "事项读取失败：部分事项未加载",
    });
    await screen.findByRole("complementary", { name: "项目专属导航" });

    expect(groupButtons()).toHaveLength(10);
    expect(screen.queryByTestId("workspace-nav-error")).toBeNull();
    expect(screen.queryByText(/打开导航布局/)).toBeNull();
    expect(screen.getByText(/事项读取失败：部分事项未加载/)).toBeTruthy();
  });

  // 契约（01 §14.3-4，2026-12-01 收敛为「默认入口降级」）：实例读取失败时，
  // Profile 默认模块入口是真实模块，不是伪造配置；点击仍走同一保存事务，
  // 事务所有者会重读实例并在成功后恢复导航状态。
  it("NAV-ERROR-DEGRADE：实例失败时的默认入口仍可切换并落库，不是假入口", async () => {
    renderWithContext({
      status: "error",
      navStatus: "error",
      navError: "项目实例读取失败：db unavailable",
      errorSource: "instance",
      error: "项目实例读取失败：db unavailable",
    });
    await screen.findByRole("complementary", { name: "项目专属导航" });
    expect(groupButtons()).toHaveLength(10);

    fireEvent.click(groupButton("故事规划"));
    await waitFor(() => expect(moduleApi.saveModule).toHaveBeenCalledWith("storyPlanning"));
    await waitFor(() => expect(activeModule()).toBe("storyPlanning"));
    // 导航错误条保留到实例重读成功为止；这里只证明入口真实可用。
    expect(screen.getByTestId("workspace-nav-error")).toBeTruthy();
  });
});

// ── 模块级未保存离开保护（P0）──────────────────────────────────────────
//
// 非正文模块是显式保存表单：切模块 / 切项目会直接卸载。面板通过
// `registerModuleGuard` 声明脏状态，壳层统一弹确认，取消则中止切换。

describe("模块级未保存离开保护", () => {
  let unregister: (() => void) | null = null;

  afterEach(() => {
    unregister?.();
    unregister = null;
  });

  function renderPanelWithLeaveGuard(
    onRegister: (guard: (() => Promise<boolean>) | null) => void,
  ) {
    resetContext(defaultLayout(WORKSPACE_PROFILES.novel));
    return render(
      <ProjectWorkspacePanel
        project={project("novel")}
        devProjects={[]}
        onProjectsChanged={async () => []}
        onSelectProject={() => undefined}
        onRefreshDevProjects={async () => undefined}
        onNavigateWorkbench={() => "pending"}
        onOpenDevWorkbench={() => undefined}
        onCreateProject={() => undefined}
        moduleRequest={null}
        onNotice={() => undefined}
        registerProjectLeaveGuard={onRegister}
      />,
    );
  }

  it("脏时 switchModule 被拦截：取消保留原模块，确认后丢弃并放行", async () => {
    const discard = vi.fn();
    renderPanel();
    await waitFor(() => expect(primaryItems()).toHaveLength(10));
    // 概览挂载后再注册待编辑表单，确保断言命中当前活动的脏守卫。
    unregister = registerModuleGuard({
      id: "novel-character-form",
      label: () => "人物编辑表单",
      isDirty: () => true,
      discard,
    });

    fireEvent.click(within(primaryNav()).getByRole("button", { name: "人物与世界观" }));
    const dialog = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    expect(screen.getByText(/「人物编辑表单」还有未保存的修改/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "继续编辑" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).toBeNull(),
    );
    // 取消：模块、布局保存与草稿都保持原状。
    expect(activeModule()).toBe("overview");
    expect(moduleApi.saveModule).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();

    fireEvent.click(within(primaryNav()).getByRole("button", { name: "人物与世界观" }));
    const again = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(again).getByRole("button", { name: "放弃并离开" }));

    await waitFor(() => expect(activeModule()).toBe("characters"));
    expect(discard).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).toBeNull();
  });

  it("项目切换前同样询问脏模块：取消返回 false，确认丢弃后返回 true", async () => {
    const discard = vi.fn();
    let leaveGuard: (() => Promise<boolean>) | null = null;
    renderPanelWithLeaveGuard((guard) => {
      leaveGuard = guard;
    });
    await waitFor(() => expect(leaveGuard).not.toBeNull());
    // 概览挂载后再注册待编辑表单，确保断言命中当前活动的脏守卫。
    unregister = registerModuleGuard({
      id: "novel-worldview-form",
      label: () => "世界观设定表单",
      isDirty: () => true,
      discard,
    });

    const cancelled = leaveGuard!();
    const dialog = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "继续编辑" }));
    await expect(cancelled).resolves.toBe(false);
    expect(discard).not.toHaveBeenCalled();

    const confirmed = leaveGuard!();
    const again = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(again).getByRole("button", { name: "放弃并离开" }));
    await expect(confirmed).resolves.toBe(true);
    expect(discard).toHaveBeenCalledTimes(1);
  });
});

describe("小说专注写作导航", () => {
  it("保留唯一项目导航、可展开折叠，不覆盖既有双列", async () => {
    renderPanel({
      immersiveMode: true,
      layout: { ...defaultLayout(WORKSPACE_PROFILES.novel), activeModule: "manuscript" },
    });
    const section = await screen.findByLabelText("项目工作空间");
    expect(section.classList.contains("wb-project-focus-novel")).toBe(true);
    const nav = screen.getByRole("complementary", { name: "项目专属导航" });
    expect(within(nav).getByRole("navigation", { name: "工作空间分组" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "工作空间模块" })).toBeNull();
    expect(workbenchCss).not.toMatch(/\.wb-project-focus-novel\s*\.ws-nav\s*[,\{]/);
    expect(workbenchCss).not.toMatch(/\.wb-project-focus-novel\s*\{[^}]*grid-template-columns/);
    expect(workbenchCss).toMatch(/\.wb-project-focus-novel\s*\.wb-page-header\s*\{\s*display:\s*none/);
    expect(workbenchCss).toMatch(/\.wb-project-focus-novel\s*>\s*\.wb-project-main\s*\{\s*grid-column:\s*2/);
    fireEvent.click(within(nav).getByRole("button", { name: "收起导航" }));
    await waitFor(() => expect(section.style.getPropertyValue("--ws-nav-width")).toBe("72px"));
    expect(navLayoutApi.setCollapsed).toHaveBeenLastCalledWith(true);
    const overview = within(nav).getByRole("button", { name: "概览" });
    expect(overview.getAttribute("data-tip")).toBe("概览");
    fireEvent.click(overview);
    await waitFor(() => expect(activeModule()).toBe("overview"));
    expect(nav.getAttribute("data-collapsed")).toBe("true");
    fireEvent.click(within(nav).getByRole("button", { name: "展开导航" }));
    await waitFor(() => expect(nav.getAttribute("data-collapsed")).toBeNull());
    expect(navLayoutApi.setCollapsed).toHaveBeenLastCalledWith(false);
  });
});
describe("可视化草稿接入项目离开与对象返回", () => {
  it("拒绝可视化守卫时，不提交模块导航或项目离开", async () => {
    visualGuard.mockResolvedValue(false);
    let canLeave: (() => Promise<boolean>) | null = null;
    renderPanel({
      kind: "general",
      layout: { ...defaultLayout(WORKSPACE_PROFILES.general), activeModule: "visuals" },
      registerProjectLeaveGuard: (guard) => { canLeave = guard; },
    });
    await screen.findByRole("region", { name: "视觉守卫测试视图" });
    await waitFor(() => expect(canLeave).not.toBeNull());
    const leave = canLeave as (() => Promise<boolean>) | null;
    if (!leave) throw new Error("项目守卫未注册");
    await expect(leave()).resolves.toBe(false);
    fireEvent.click(within(primaryNav()).getByRole("button", { name: "概览" }));
    await waitFor(() => expect(visualGuard).toHaveBeenCalledTimes(2));
    expect(activeModule()).toBe("visuals");
    expect(moduleApi.saveModule).not.toHaveBeenCalled();
    visualGuard.mockResolvedValue(true);
    await expect(leave()).resolves.toBe(true);
    fireEvent.click(within(primaryNav()).getByRole("button", { name: "概览" }));
    await waitFor(() => expect(activeModule()).toBe("overview"));
  });

  it("从画布打开缓存中尚不存在的事项时，先重读同项目真实列表再定位", async () => {
    visualGuard.mockResolvedValue(true);
    renderPanel({
      kind: "general",
      layout: { ...defaultLayout(WORKSPACE_PROFILES.general), activeModule: "visuals" },
      context: { status: "ready", items: [] },
    });
    reloadApi.next = () => ctxStore.set({ ...ctxStore.get(), status: "ready", items: [item] });
    fireEvent.click(await screen.findByRole("button", { name: "打开视觉关联事项" }));
    await screen.findByRole("button", { name: "返回关联画布" });
    expect(reloadApi.calls).toBe(1);
    const matching = screen.getAllByRole("listitem").filter((row) =>
      within(row).queryByText("第一章推进", { exact: true }),
    );
    expect(matching).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(matching[0]));
  });

  it("打开真实事项模块后可回到同一个画布，不丢定位", async () => {
    visualGuard.mockResolvedValue(true);
    renderPanel({
      kind: "general",
      layout: { ...defaultLayout(WORKSPACE_PROFILES.general), activeModule: "visuals" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "打开视觉关联事项" }));
    const back = await screen.findByRole("button", { name: "返回关联画布" });
    expect(activeModule()).toBe("items");
    const matching = screen.getAllByRole("listitem").filter((row) =>
      within(row).queryByText("第一章推进", { exact: true }),
    );
    expect(matching).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(matching[0]));
    fireEvent.click(back);
    await waitFor(() => expect(activeModule()).toBe("visuals"));
    expect(await screen.findByText("original-visual")).toBeTruthy();
  });
});

describe("可视化关联功能：真实 WorkbenchHost 导航", () => {
  const featureId = "precise-feature";
  const planId = "nonactive-plan";
  const rootId = "p1";
  const title = "原画布";
  const featureName = "精确关联功能";
  const canvas: VisualDocument = {
    id: "origin-canvas", title, kind: "flowchart", workspaceProjectId: rootId, projectId: planId,
    planId: null, description: "", sourceFormat: "json", sourceContent: JSON.stringify(graphTemplate("flowchart", "blank")),
    schemaVersion: 1, authoringMode: "manual", renderer: "graph", previewAsset: null, status: "draft",
    revision: 2, version: 1, createdBy: "ui", updatedBy: "ui", createdAt: "2026-12-04", updatedAt: "2026-12-04",
  };

  function setupFeatureNavigation() {
    visualIpc.realPanel = true;
    setWindowHostRole("workbench");
    useUiStore.setState({ tab: "workspace", roadmapFocusRequest: null });
    usePlanningStore.setState({ plans: [], activePlanId: null, loadedForPlan: null, features: [], milestones: [] });
    const root = project("general");
    const selectProject = vi.fn(async () => true);
    const linkedPlan = {
      id: planId, name: "历史计划", workspace_project_id: rootId, status: "in_progress", archived: false,
      description: "", target_date: null, sort_order: 0,
      created_at: "2026-12-04T00:00:00Z", updated_at: "2026-12-04T00:00:00Z",
      stats: { feature_total: 1, feature_completed: 0, feature_in_progress: 0, feature_blocked: 0,
        feature_planned: 1, feature_review: 0, feature_paused: 0, has_features: true, progress_percent: 0 },
    };
    bridge.planningListProjects.mockResolvedValue([linkedPlan]);
    bridge.planningListFeatures.mockResolvedValue([{
      id: featureId, project_id: planId, title: featureName, description: "",
      acceptance_criteria: "精确详情验收项", status: "planned", priority: "P1", milestone_id: null,
      target_date: null, created_at: "2026-12-04T00:00:00Z", updated_at: "2026-12-04T00:00:00Z",
      steps: [], step_total: 0, step_done: 0,
    }]);
    visualIpc.collabVisualScope.mockResolvedValue({ workspaceProjectId: rootId, planningProjectId: planId, archived: false });
    visualIpc.collabVisualWorkspaceList.mockResolvedValue({ items: [canvas], total: 1 });
    visualIpc.collabVisualWorkspaceGet.mockResolvedValue(canvas);
    visualIpc.collabVisualLinkTargets.mockResolvedValue([]);
    visualIpc.collabVisualLinks.mockResolvedValue([{
      id: "link-1", workspaceProjectId: rootId, documentId: canvas.id,
      targetKind: "planning_feature", targetId: featureId, relation: "related",
      target: { id: featureId, kind: "planning_feature", name: featureName, status: "planned", planningProjectId: planId },
    }]);
    renderPanel({
      kind: "general",
      layout: { ...defaultLayout(WORKSPACE_PROFILES.general), activeModule: "visuals" },
      wrap: (node) => <ProjectContextProvider value={{
        projectId: rootId, selectedProject: root, projects: [root], selectProject,
        projectsLoading: false, projectsError: null, refreshProjects: async () => [root],
      }}>{node}</ProjectContextProvider>,
    });
    return { selectProject, linkedPlan };
  }

  async function showSummary() {
    fireEvent.click(await screen.findByRole("button", { name: /原画布/ }));
    fireEvent.click(await screen.findByRole("button", { name: "打开 精确关联功能 详情" }));
    const summary = within(screen.getByRole("dialog", { name: "关联对象详情" }));
    expect(summary.getByText(featureName)).toBeTruthy();
    return summary;
  }

  it("保护真实草稿，进入原始功能的精确详情，再返回同一画布", async () => {
    const { selectProject } = setupFeatureNavigation();
    fireEvent.click(await screen.findByRole("button", { name: /原画布/ }));
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    fireEvent.click(await screen.findByRole("button", { name: "添加判断节点" }));
    fireEvent.click(await screen.findByRole("button", { name: "打开 精确关联功能 详情" }));
    const summary = within(screen.getByRole("dialog", { name: "关联对象详情" }));
    expect(summary.getByText(featureName)).toBeTruthy();
    fireEvent.click(summary.getByRole("button", { name: "前往原始详情" }));
    const confirmation = within(await screen.findByRole("dialog", { name: "当前画布有未保存修改" }));
    fireEvent.click(confirmation.getByRole("button", { name: "取消" }));
    await waitFor(() => expect((summary.getByRole("button", { name: "前往原始详情" }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByRole("button", { name: /^保存 \*$/ })).toBeTruthy();
    expect(activeModule()).toBe("visuals");

    fireEvent.click(summary.getByRole("button", { name: "前往原始详情" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "当前画布有未保存修改" }))
      .getByRole("button", { name: "放弃修改并继续" }));
    const management = within(await screen.findByRole("region", { name: "项目管理" }));
    const preciseFeature = await management.findByRole("button", { name: new RegExp("^" + featureName + "（") }, { timeout: 12_000 });
    await waitFor(() => expect(preciseFeature.getAttribute("aria-expanded")).toBe("true"));
    expect(usePlanningStore.getState().loadedForPlan).toBe(planId);
    expect(activeModule()).toBe("projectManagement");
    expect(selectProject).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole("button", { name: "返回关联画布" }));
    const sidebar = within(await screen.findByRole("complementary", { name: "画布与资源" }));
    await waitFor(() => expect(sidebar.getByRole("button", { name: /原画布/ }).getAttribute("aria-current")).toBe("page"));
    expect(visualIpc.collabVisualWorkspaceGet).toHaveBeenLastCalledWith(rootId, canvas.id);
    expect(activeModule()).toBe("visuals");
  }, 20_000);

  it.each(["other-root", "missing", "read-error"])("定位失败时不离开画布：%s", async (mode) => {
    const { linkedPlan, selectProject } = setupFeatureNavigation();
    const summary = await showSummary();
    if (mode === "other-root") bridge.planningListProjects.mockResolvedValue([{ ...linkedPlan, workspace_project_id: "p2" }]);
    if (mode === "missing") bridge.planningListFeatures.mockResolvedValue([]);
    if (mode === "read-error") bridge.planningListFeatures.mockRejectedValue(new Error("读取功能失败"));
    fireEvent.click(summary.getByRole("button", { name: "前往原始详情" }));
    const expected = mode === "other-root" ? /不属于当前项目/ : mode === "missing" ? /关联功能已不存在/ : /读取功能失败/;
    expect(await summary.findByText(expected)).toBeTruthy();
    if (mode === "other-root") expect(bridge.planningListFeatures).not.toHaveBeenCalled();
    expect(useUiStore.getState().roadmapFocusRequest).toBeNull();
    expect(activeModule()).toBe("visuals");
    expect(selectProject).not.toHaveBeenCalled();
  });
});

// ── M-3：小说「推进」组页头只在沉浸态隐藏，Global 非沉浸保留页头与旧布局 ─────
describe("小说「推进」组页头：仅沉浸态隐藏（M-3）", () => {
  const novelLayout = (activeModule: WorkspaceLayoutConfig["activeModule"]) => ({
    ...defaultLayout(WORKSPACE_PROFILES.novel),
    activeModule,
  });

  it("沉浸态 novel items / links 隐藏项目页头并挂 wb-project-novel-progress；其他模块保留页头", async () => {
    const itemsView = renderPanel({ immersiveMode: true, layout: novelLayout("items") });
    await waitFor(() =>
      expect(itemsView.container.querySelector(".wb-project.wb-project-novel-progress")).toBeTruthy(),
    );
    expect(itemsView.container.querySelector(".wb-page-header")).toBeNull();
    itemsView.unmount();

    const linksView = renderPanel({ immersiveMode: true, layout: novelLayout("links") });
    await waitFor(() =>
      expect(linksView.container.querySelector(".wb-project.wb-project-novel-progress")).toBeTruthy(),
    );
    expect(linksView.container.querySelector(".wb-page-header")).toBeNull();
    linksView.unmount();

    const otherView = renderPanel({
      immersiveMode: true,
      layout: novelLayout("worldview"),
    });
    await waitFor(() => expect(otherView.container.querySelector(".wb-page-header")).toBeTruthy());
    expect(otherView.container.querySelector(".wb-project-novel-progress")).toBeNull();
    otherView.unmount();
  });

  it("Global 非沉浸模式保留页头与旧布局：不隐藏页头，也不挂 wb-project-novel-progress", async () => {
    const view = renderPanel({ immersiveMode: false, layout: novelLayout("items") });
    await waitFor(() => expect(view.container.querySelector(".wb-page-header")).toBeTruthy());
    const root = view.container.querySelector(".wb-project");
    expect(root).toBeTruthy();
    expect(root?.className).not.toContain("wb-project-novel-progress");
  });
});

it("世界观与场景的往返只切当前显示，不改变已保存模块；主动点击仍保存", async () => {
  renderPanel({ immersiveMode: true, layout: { ...defaultLayout(WORKSPACE_PROFILES.novel), activeModule: "worldview" } });
  await waitFor(() => expect(activeModule()).toBe("worldview"));
  const source = { moduleId: "worldview" as const, entryId: "setting-1",
    sceneReturn: { projectId: "p1", sceneId: "scene-2", kindFilter: "location" as const, search: "渡口", referenceOffset: 25 } };
  act(() => creativeHost.props?.navigateTo?.({ moduleId: "scenePlanning", sceneId: "scene-2", returnTo: source }));
  await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("scenePlanning"));
  expect(activeModule()).toBe("worldview");
  expect(moduleApi.saveModule).not.toHaveBeenCalled();
  act(() => creativeHost.props?.navigateTo?.(source));
  await waitFor(() => expect(screen.getByTestId("creative-stub").textContent).toBe("worldview"));
  expect(activeModule()).toBe("worldview");
  expect(creativeHost.props?.navigationRequest?.target).toEqual(source);
  expect(moduleApi.saveModule).not.toHaveBeenCalled();
  const sub = await screen.findByRole("navigation", { name: "人物与世界观子模块" });
  fireEvent.click(within(sub).getByRole("button", { name: "人物" }));
  await waitFor(() => expect(activeModule()).toBe("characters"));
  expect(moduleApi.saveModule).toHaveBeenCalledWith("characters");
});

it("小说非沉浸二级导航溢出时滚轮只横滚、不切路由，抵达边缘后恢复原生滚动", async () => {
  renderPanel({ layout: { ...defaultLayout(WORKSPACE_PROFILES.novel), activeModule: "worldview" } });
  const sub = await screen.findByRole("navigation", { name: "人物与世界观子模块" });
  expect(currentOf(sub)).toEqual(["世界观资料"]);
  Object.defineProperties(sub, {
    clientWidth: { value: 120, configurable: true },
    scrollWidth: { value: 240, configurable: true },
  });
  sub.scrollLeft = 0;
  expect(fireEvent.wheel(sub, { deltaY: 40, cancelable: true })).toBe(false);
  expect(sub.scrollLeft).toBe(40);
  expect(fireEvent.wheel(sub, { deltaY: 120, cancelable: true })).toBe(false);
  expect(sub.scrollLeft).toBe(120);
  expect(fireEvent.wheel(sub, { deltaY: 40, cancelable: true })).toBe(true);
  expect(fireEvent.wheel(sub, { deltaY: -20, ctrlKey: true, cancelable: true })).toBe(true);
  expect(sub.scrollLeft).toBe(120);
  expect(currentOf(sub)).toEqual(["世界观资料"]);
  expect(activeModule()).toBe("worldview");
  expect(moduleApi.saveModule).not.toHaveBeenCalled();
});
