/**
 * @vitest-environment jsdom
 */
//! D1 项目切换隔离专项测试（2026-12-03）。
//!
//! 覆盖：OverviewPanel 项目身份重挂、风险/构建/交接/计划旧数据首帧隔离、
//! 旧请求晚到不覆盖新项目、无关联任务清空交接、B 查询失败不伪装空数据；
//! ItemsPanel 项目身份重挂、选择/搜索/创建/编辑草稿清理。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  dwsDevelopmentSummary: vi.fn(),
  dwsTaskLinkSave: vi.fn(),
  dwsTaskLinkDelete: vi.fn(),
  dwsTaskHandoff: vi.fn(),
  dwsBuildTrace: vi.fn(),
  dwsGitRiskProbe: vi.fn(),
  dwsRevealPath: vi.fn(),
}));

const bridgeApi = vi.hoisted(() => ({
  projectHubGetProject: vi.fn(),
}));

vi.mock("./ipc", () => api);
vi.mock("../../../lib/bridge", () => bridgeApi);

import OverviewPanel from "./OverviewPanel";
import ItemsPanel from "./ItemsPanel";
import type { DevPageProps } from "./pageProps";
import type { WorkspaceItem, WorkspaceProject } from "../../../lib/bridge";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function project(id: string): WorkspaceProject {
  return {
    id,
    name: `项目 ${id}`,
    kind: "development",
    status: "active",
    rootPath: `D:\\repos\\${id}`,
    rootExists: true,
    devProjectId: `dp-${id}`,
    devProjectExists: true,
    devProjectName: `仓库 ${id}`,
    note: "",
    itemCount: 0,
    taskLinkCount: 0,
    createdAt: "2026-12-01T00:00:00+00:00",
    updatedAt: "2026-12-01T00:00:00+00:00",
  };
}

function devProject(id: string) {
  return {
    id: `dp-${id}`,
    name: `仓库 ${id}`,
    rootPath: `D:/repos/${id}`,
    note: "",
    exists: true,
    createdAt: "2026-12-01T00:00:00+00:00",
    updatedAt: "2026-12-01T00:00:00+00:00",
  };
}

function item(id: string, title: string, projectId = "p1"): WorkspaceItem {
  return {
    id,
    projectId,
    parentId: null,
    title,
    stage: "",
    status: "todo",
    sortOrder: 0,
    metadataJson: "{}",
    createdAt: "2026-12-01T00:00:00+00:00",
    updatedAt: "2026-12-01T00:00:00+00:00",
  };
}

function blankSnapshot(id: string) {
  return {
    project: {
      id,
      name: `项目 ${id}`,
      kind: "development",
      status: "active",
      description: "",
      goal: "",
      targetDate: null,
      activePlanId: null,
      createdAt: "2026-12-01T00:00:00+00:00",
      updatedAt: "2026-12-01T00:00:00+00:00",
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
  };
}

function risk(id: string, branch: string) {
  return {
    risk: {
      repos: [
        {
          devProjectId: `dp-${id}`,
          name: `仓库 ${id}`,
          rootPath: `D:/repos/${id}`,
          exists: true,
          git: {
            status: "ok",
            branch,
            detached: false,
            isWorktree: false,
            mainRepoPath: null,
            headSha: `${id}abcdef123456`,
            dirtyCount: 1,
            probedAt: "2026-12-01T00:00:00+00:00",
          },
          changedFiles: [],
          truncated: false,
          changedFilesKnown: true,
          risks: [],
        },
      ],
      risks: [],
      advice: "",
    },
  };
}

function buildTrace(buildId: string, projectId = "p1") {
  return {
    trace: {
      ledgerAvailable: true,
      ledgerRoot: "tmp/integration",
      ledgerReason: null,
      tasks: [],
      snapshots: [],
      builds: [
        {
          id: buildId,
          snapshot: "snap-1",
          commit: "0123456789ab",
          shortCommit: "01234567",
          dirty: false,
          platform: "windows",
          config: "release",
          status: "succeeded",
          exitCode: 0,
          startedAt: "2026-12-01T00:00:00+00:00",
          finishedAt: "2026-12-01T00:05:00+00:00",
          durationMs: 300000,
          tasks: [],
          logPath: "tmp/integration/builds/bld-1/build.log",
          artifacts: [],
          host: "ci",
          repoName: `仓库 ${projectId}`,
          repoRoot: `D:\\repos\\${projectId}`,
        },
      ],
      sources: [],
      links: [],
      acceptanceRecords: [],
      acceptanceError: null,
      acceptanceRecordsTruncated: false,
      acceptanceTasksCovered: 0,
      acceptanceTasksTotal: 0,
    },
  };
}

function handoff(taskId: string, taskTitle: string) {
  return {
    handoff: {
      taskId,
      taskTitle,
      taskStatus: "open",
      packs: [
        {
          id: `pk-${taskId}`,
          taskId,
          title: `交接包 ${taskId}`,
          version: 1,
          contentMd: "",
          sourceSummary: "",
          secretScan: "",
          createdAt: "2026-12-01T00:00:00+00:00",
          agentSourceId: null,
          agentSessionExternalId: null,
          agentSessionTitle: null,
          agentSessionAvailable: false,
        },
      ],
      agentCandidates: [],
      acceptanceRecords: [],
      links: [],
      latestAcceptanceVerdict: null,
      acceptanceRecordCount: 0,
      agentSelfReportedCompleted: false,
    },
  };
}

function overviewProps(
  projectId: string,
  overrides: Partial<DevPageProps> & { links?: DevPageProps["links"]; items?: WorkspaceItem[] } = {},
): DevPageProps {
  return {
    project: project(projectId),
    projectId,
    archived: false,
    items: [],
    links: [],
    loadStatus: "ready",
    loadError: null,
    reload: vi.fn(async () => undefined),
    devProject: devProject(projectId),
    devProbe: null,
    devStatus: "ready",
    devError: null,
    refreshDev: vi.fn(),
    agents: null,
    agentLoading: false,
    agentError: null,
    reloadAgents: vi.fn(),
    switchModule: vi.fn(),
    onNotice: vi.fn(),
    onOpenDevWorkbench: vi.fn(),
    onNavigateWorkbench: vi.fn(),
    openFolder: vi.fn(async () => undefined),
    addItem: vi.fn(async () => "ok" as const),
    saveItem: vi.fn(async () => "ok" as const),
    updateItem: vi.fn(async () => "ok" as const),
    actionError: null,
    cycleItemStatus: vi.fn(async () => "ok" as const),
    removeItem: vi.fn(async () => "ok" as const),
    ...overrides,
  } as DevPageProps;
}

function linkedTask(projectId: string, taskId: string, title: string) {
  return {
    projectId,
    taskId,
    title,
    status: "open",
    priority: 1,
    dueAt: null,
    createdAt: "2026-12-01T00:00:00+00:00",
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  bridgeApi.projectHubGetProject.mockImplementation(async (id: string) => blankSnapshot(id));
  api.dwsRevealPath.mockResolvedValue(undefined);
});

afterEach(() => cleanup());

describe("OverviewPanel 项目切换隔离", () => {
  it("A → B 时首帧不展示 A 的风险/构建/交接，B 无任务不读取 handoff", async () => {
    const bRisk = deferred<ReturnType<typeof risk>>();
    const bTrace = deferred<ReturnType<typeof buildTrace>>();
    api.dwsGitRiskProbe.mockImplementation((id: string) =>
      id === "p1" ? Promise.resolve(risk("p1", "branch-A")) : bRisk.promise,
    );
    api.dwsBuildTrace.mockImplementation((id: string) =>
      id === "p1" ? Promise.resolve(buildTrace("build-A")) : bTrace.promise,
    );
    api.dwsTaskHandoff.mockResolvedValue(handoff("t1", "任务-A"));

    const view = render(
      <OverviewPanel
        key="dev-overview:p1"
        {...overviewProps("p1", {
          links: [linkedTask("p1", "t1", "任务-A")],
        })}
      />,
    );

    await screen.findByText("branch-A");
    await screen.findByText("build-A");
    await screen.findByRole("table", { name: "Agent 接续摘要" });
    expect(api.dwsTaskHandoff).toHaveBeenCalledTimes(1);

    view.rerender(
      <OverviewPanel
        key="dev-overview:p2"
        {...overviewProps("p2", {
          links: [],
        })}
      />,
    );

    expect(screen.queryByText("branch-A")).toBeNull();
    expect(screen.queryByText("build-A")).toBeNull();
    expect(screen.queryByRole("table", { name: "Agent 接续摘要" })).toBeNull();
    expect(api.dwsTaskHandoff).toHaveBeenCalledTimes(1);

    bRisk.resolve(risk("p2", "branch-B"));
    bTrace.resolve(buildTrace("build-B", "p2"));
    await screen.findByText("branch-B");
    await screen.findByText("build-B");
    expect(screen.queryByText("branch-A")).toBeNull();
    expect(screen.queryByText("build-A")).toBeNull();
  });

  it("A 旧请求晚于 B 完成时不覆盖 B，也不恢复 A 的交接", async () => {
    const aRisk = deferred<ReturnType<typeof risk>>();
    const aTrace = deferred<ReturnType<typeof buildTrace>>();
    const aHandoff = deferred<ReturnType<typeof handoff>>();
    api.dwsGitRiskProbe.mockImplementation((id: string) =>
      id === "p1" ? aRisk.promise : Promise.resolve(risk("p2", "branch-B")),
    );
    api.dwsBuildTrace.mockImplementation((id: string) =>
      id === "p1" ? aTrace.promise : Promise.resolve(buildTrace("build-B", "p2")),
    );
    api.dwsTaskHandoff.mockImplementation((id: string) =>
      id === "p1" ? aHandoff.promise : Promise.resolve(handoff("t2", "任务-B")),
    );

    const view = render(
      <OverviewPanel
        key="dev-overview:p1"
        {...overviewProps("p1", {
          links: [linkedTask("p1", "t1", "任务-A")],
        })}
      />,
    );
    view.rerender(
      <OverviewPanel
        key="dev-overview:p2"
        {...overviewProps("p2", {
          links: [linkedTask("p2", "t2", "任务-B")],
        })}
      />,
    );

    await screen.findByText("branch-B");
    await screen.findByText("build-B");
    await screen.findByRole("table", { name: "Agent 接续摘要" });

    aRisk.resolve(risk("p1", "branch-A"));
    aTrace.resolve(buildTrace("build-A"));
    aHandoff.resolve(handoff("t1", "任务-A"));
    await Promise.resolve();

    expect(screen.getByText("branch-B")).toBeTruthy();
    expect(screen.getByText("build-B")).toBeTruthy();
    expect(screen.queryByText("branch-A")).toBeNull();
    expect(screen.queryByText("build-A")).toBeNull();
    expect(screen.queryByText("任务-A")).toBeNull();
  });

  it("A → B → C 连续切换，C 稳定且 B/A 迟到响应不覆盖", async () => {
    const bRisk = deferred<ReturnType<typeof risk>>();
    api.dwsGitRiskProbe.mockImplementation((id: string) => {
      if (id === "p1") return Promise.resolve(risk("p1", "branch-A"));
      if (id === "p2") return bRisk.promise;
      return Promise.resolve(risk("p3", "branch-C"));
    });
    api.dwsBuildTrace.mockImplementation((id: string) =>
      Promise.resolve(buildTrace(`build-${id}`, id)),
    );
    api.dwsTaskHandoff.mockResolvedValue(handoff("t1", "任务-A"));

    const view = render(
      <OverviewPanel
        key="dev-overview:p1"
        {...overviewProps("p1", {
          links: [linkedTask("p1", "t1", "任务-A")],
        })}
      />,
    );
    await screen.findByText("branch-A");

    view.rerender(
      <OverviewPanel
        key="dev-overview:p2"
        {...overviewProps("p2", { links: [] })}
      />,
    );
    view.rerender(
      <OverviewPanel
        key="dev-overview:p3"
        {...overviewProps("p3", { links: [] })}
      />,
    );

    await screen.findByText("branch-C");
    expect(screen.queryByText("branch-A")).toBeNull();
    bRisk.resolve(risk("p2", "branch-B"));
    await Promise.resolve();
    expect(screen.getByText("branch-C")).toBeTruthy();
    expect(screen.queryByText("branch-B")).toBeNull();
    expect(screen.queryByText("branch-A")).toBeNull();
  });

  it("B 查询失败时显示失败原因，不用空数据或 A 数据兜底", async () => {
    api.dwsGitRiskProbe.mockImplementation((id: string) => {
      if (id === "p1") return Promise.resolve(risk("p1", "branch-A"));
      return Promise.reject(new Error("B 风险读取失败"));
    });
    api.dwsBuildTrace.mockImplementation((id: string) =>
      Promise.resolve(buildTrace(`build-${id}`, id)),
    );
    api.dwsTaskHandoff.mockResolvedValue(handoff("t1", "任务-A"));

    const view = render(
      <OverviewPanel
        key="dev-overview:p1"
        {...overviewProps("p1", {
          links: [linkedTask("p1", "t1", "任务-A")],
        })}
      />,
    );
    await screen.findByText("branch-A");

    view.rerender(
      <OverviewPanel
        key="dev-overview:p2"
        {...overviewProps("p2", { links: [] })}
      />,
    );

    await screen.findByText(/Git 探测失败：B 风险读取失败/);
    expect(screen.queryByText("branch-A")).toBeNull();
    expect(screen.queryByText("build-A")).toBeNull();
    expect(screen.queryByRole("table", { name: "Agent 接续摘要" })).toBeNull();
  });

  it("关联任务被移除时清空旧交接，不继续展示上一任务记录", async () => {
    api.dwsGitRiskProbe.mockResolvedValue(risk("p1", "branch-A"));
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));
    api.dwsTaskHandoff.mockResolvedValue(handoff("t1", "任务-A"));

    const view = render(
      <OverviewPanel
        key="dev-overview:p1"
        {...overviewProps("p1", {
          links: [linkedTask("p1", "t1", "任务-A")],
        })}
      />,
    );
    await screen.findByRole("table", { name: "Agent 接续摘要" });

    view.rerender(
      <OverviewPanel
        key="dev-overview:p1"
        {...overviewProps("p1", { links: [] })}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByRole("table", { name: "Agent 接续摘要" })).toBeNull();
    });
    expect(screen.getByText(/还没有关联任务/)).toBeTruthy();
    expect(api.dwsTaskHandoff).toHaveBeenCalledTimes(1);
  });
});

describe("ItemsPanel 项目切换隔离", () => {
  function itemsProps(projectId: string, items: WorkspaceItem[]): DevPageProps {
    return overviewProps(projectId, { items });
  }

  it("切项目清空搜索、选中与编辑草稿，B 默认展示自己的第一条事项", async () => {
    const aItems = [item("a1", "A 事项一"), item("a2", "A 事项二")];
    const bItems = [item("b1", "B 事项一", "p2"), item("b2", "B 事项二", "p2")];
    const view = render(
      <ItemsPanel key="dev-items:p1" {...itemsProps("p1", aItems)} />,
    );

    await screen.findByRole("button", { name: "事项 A 事项一" });
    fireEvent.click(screen.getByRole("button", { name: "事项 A 事项二" }));
    const drawerA = screen.getByLabelText("事项详情");
    expect(within(drawerA).getByText("A 事项二")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value: "A 事项二" } });
    fireEvent.click(within(drawerA).getByRole("button", { name: "编辑事项" }));
    const editTitle = screen.getByLabelText("事项标题") as HTMLInputElement;
    fireEvent.change(editTitle, { target: { value: "A 编辑草稿" } });
    expect((screen.getByLabelText("搜索事项") as HTMLInputElement).value).toBe("A 事项二");

    view.rerender(<ItemsPanel key="dev-items:p2" {...itemsProps("p2", bItems)} />);

    expect((screen.getByLabelText("搜索事项") as HTMLInputElement).value).toBe("");
    expect(screen.queryByLabelText("事项标题")).toBeNull();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    expect(screen.queryByDisplayValue("A 编辑草稿")).toBeNull();
    const drawerB = screen.getByLabelText("事项详情");
    expect(within(drawerB).getByText("B 事项一")).toBeTruthy();
    expect(screen.queryByText("A 编辑草稿")).toBeNull();
    expect(api.dwsDevelopmentSummary).not.toHaveBeenCalled();
  });

  it("切项目清空创建草稿，B 没有事项时显示真实空态且不写入 A 草稿", async () => {
    const view = render(
      <ItemsPanel key="dev-items:p1" {...itemsProps("p1", [item("a1", "A 事项一")])} />,
    );
    await screen.findByRole("button", { name: "事项 A 事项一" });

    fireEvent.click(screen.getByRole("button", { name: /新建事项/ }));
    fireEvent.change(screen.getByLabelText("新事项标题"), { target: { value: "A 创建草稿" } });
    expect((screen.getByLabelText("新事项标题") as HTMLInputElement).value).toBe("A 创建草稿");

    view.rerender(<ItemsPanel key="dev-items:p2" {...itemsProps("p2", [])} />);

    expect(screen.queryByDisplayValue("A 创建草稿")).toBeNull();
    expect(screen.queryByLabelText("新事项标题")).toBeNull();
    expect(screen.getAllByText(/本轮筛选下没有事项/).length).toBeGreaterThan(0);
    expect(api.dwsDevelopmentSummary).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: /新建事项/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});
