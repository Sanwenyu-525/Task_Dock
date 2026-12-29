/**
 * @vitest-environment jsdom
 */
//! D1 项目切换隔离专项测试（2026-12-03）。
//!
//! 覆盖：OverviewPanel 项目身份重挂、风险/构建/交接/计划旧数据首帧隔离、
//! 旧请求晚到不覆盖新项目、无关联任务清空交接、B 查询失败不伪装空数据；
//! ItemsPanel 项目身份重挂、选择/搜索/创建/编辑草稿清理。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  it("最近构建的状态与退出码矛盾时不显示成功色，退出码吻合才确认成功", async () => {
    const fixture = buildTrace("build-conflict");
    const build = fixture.trace.builds[0];
    api.dwsGitRiskProbe.mockResolvedValue(risk("p1", "main"));
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...fixture.trace,
        builds: [
          { ...build, status: "success", exitCode: 1 },
          { ...build, id: "build-success", status: "succeeded", exitCode: 0 },
          { ...build, id: "build-unverified", status: "success", exitCode: null },
        ],
      },
    });

    render(<OverviewPanel {...overviewProps("p1")} />);
    const table = within(await screen.findByRole("table", { name: "最近构建" }));
    const conflict = table.getByText("成功（退出码 1，状态冲突）");
    const success = table.getByText("成功");
    const unverified = table.getByText("成功（退出码未记录）");
    expect(conflict.getAttribute("data-tone")).toBe("danger");
    expect(success.getAttribute("data-tone")).toBe("success");
    expect(unverified.getAttribute("data-tone")).toBe("warning");
  });

  it.each([
    { scenario: "仅有未完成功能", includeCompleted: true, includePending: true, expected: "功能仍待推进" },
    { scenario: "已有事项均完成", includeCompleted: true, includePending: false, expected: null },
    { scenario: "仅有空阶段", includeCompleted: false, includePending: false, expected: null },
  ])("根据真实任务与功能数量展示当前推进阶段：$scenario", async ({ includeCompleted, includePending, expected }) => {
    const empty = {
      id: "empty", revision: 1, name: "未安排内容", description: "", targetDate: null, startDate: null,
      sortOrder: 0, taskCount: 0, completedTaskCount: 0, featureCount: 0, completedFeatureCount: 0,
    };
    const phases = [
      empty,
      ...(includeCompleted ? [{
        ...empty, id: "completed", name: "已完阶段", sortOrder: 1,
        taskCount: 1, completedTaskCount: 1, featureCount: 1, completedFeatureCount: 1,
      }] : []),
      ...(includePending ? [{
        ...empty, id: "pending", name: "功能仍待推进", sortOrder: 2,
        taskCount: 1, completedTaskCount: 1, featureCount: 1,
      }] : []),
    ];
    const snapshot = blankSnapshot("p1");
    bridgeApi.projectHubGetProject.mockResolvedValue({
      ...snapshot,
      planId: "plan-p1",
      project: { ...snapshot.project, activePlanId: "plan-p1", phaseCount: phases.length },
      phases,
    });
    api.dwsGitRiskProbe.mockResolvedValue(risk("p1", "main"));
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));

    render(<OverviewPanel {...overviewProps("p1")} />);
    const plan = within(screen.getByRole("region", { name: "研发计划快照" }));
    await plan.findByText("当前计划");
    // 原型分段结构：.d1-plan-next-k（当前推进）+ .d1-plan-next-v（阶段名与任务/功能计数）。
    // 不使用条件包裹断言：三种场景统一用三条严格 expect 校验存在性与文本。
    const label = plan.queryByText("当前推进");
    expect(label !== null).toBe(expected !== null);
    const item = label?.closest(".d1-plan-next-item") ?? null;
    expect(item === null).toBe(expected === null);
    expect(item ? item.textContent?.replace(/\s+/g, "") : null).toBe(
      expected ? `当前推进${expected}任务1/1·功能0/1` : null,
    );
  });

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

  it("关联通道刷新失败时不把保留的旧关联及交接记录冒充当前事实；恢复同任务后重新读取", async () => {
    api.dwsGitRiskProbe.mockResolvedValue(risk("p1", "main"));
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));
    api.dwsTaskHandoff
      .mockResolvedValueOnce(handoff("t1", "旧的交接摘要"))
      .mockResolvedValueOnce(handoff("t1", "重新读取的交接摘要"));
    const links = [linkedTask("p1", "t1", "当前关联任务")];
    const view = render(<OverviewPanel {...overviewProps("p1", { links, linksStatus: "ready" })} />);
    await screen.findByText("旧的交接摘要");
    expect(api.dwsTaskHandoff).toHaveBeenCalledTimes(1);

    // useWorkspaceProjectContext 的错误刷新保留上次 links；不能因为数组非空就继续展示旧结论。
    view.rerender(<OverviewPanel {...overviewProps("p1", { links, linksStatus: "error", linksError: "连接读取失败" })} />);
    const card = within(screen.getByRole("region", { name: "Agent 接续" }));
    expect(card.getByText(/关联任务读取失败/)).toBeTruthy();
    expect(card.queryByRole("table", { name: "Agent 接续摘要" })).toBeNull();
    expect(screen.queryByText("旧的交接摘要")).toBeNull();
    expect(api.dwsTaskHandoff).toHaveBeenCalledTimes(1);

    view.rerender(<OverviewPanel {...overviewProps("p1", { links, linksStatus: "loading" })} />);
    expect(card.getByText("正在加载关联任务…")).toBeTruthy();
    expect(api.dwsTaskHandoff).toHaveBeenCalledTimes(1);
    view.rerender(<OverviewPanel {...overviewProps("p1", { links, linksStatus: "ready" })} />);
    await card.findByText("重新读取的交接摘要");
    expect(api.dwsTaskHandoff).toHaveBeenCalledTimes(2);
    expect(api.dwsTaskHandoff).toHaveBeenLastCalledWith("p1", "t1");
  });

  it("关联任务的交接应答身份错误时不展示另一任务的验收记录", async () => {
    api.dwsGitRiskProbe.mockResolvedValue(risk("p1", "main"));
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));
    api.dwsTaskHandoff.mockResolvedValue(handoff("unrelated-task", "其它任务的交接摘要"));
    render(<OverviewPanel {...overviewProps("p1", {
      links: [linkedTask("p1", "t1", "当前关联任务")], linksStatus: "ready",
    })} />);
    const card = within(screen.getByRole("region", { name: "Agent 接续" }));
    await card.findByText(/交接记录与当前关联任务不一致/);
    expect(card.queryByRole("table", { name: "Agent 接续摘要" })).toBeNull();
    expect(screen.queryByText("其它任务的交接摘要")).toBeNull();
  });

  it.each(["loading", "error"] as const)("事项通道%s时旧缓存不得产生当前待办和阻塞建议", async (itemsStatus) => {
    api.dwsGitRiskProbe.mockResolvedValue(risk("p1", "main"));
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));
    const blocked = { ...item("i1", "缓存的受阻事项"), status: "blocked" as const };
    render(<OverviewPanel {...overviewProps("p1", {
      items: [blocked], itemsStatus, itemsError: itemsStatus === "error" ? "读取失败" : null,
    })} />);
    await screen.findByText("main");
    const next = within(screen.getByRole("region", { name: "下一步" }));
    expect(next.getByText("查看开发事项")).toBeTruthy();
    expect(next.queryByText(/待办 0 · 进行中 0 · 受阻 1/)).toBeNull();
    expect(next.queryByText(/解除 1 项受阻事项/)).toBeNull();
    const recent = within(screen.getByRole("region", { name: "最近开发事项" }));
    expect(recent.getByText("上次读取")).toBeTruthy();
    expect(recent.getByText("缓存的受阻事项")).toBeTruthy();
  });

  it("同一 workspace 重新关联仓库时重新探测并隔离旧仓库快照及迟到响应", async () => {
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));
    const oldRefresh = deferred<ReturnType<typeof risk>>();
    const newProbe = deferred<ReturnType<typeof risk>>();
    api.dwsGitRiskProbe
      .mockResolvedValueOnce(risk("p1", "branch-A"))
      .mockReturnValueOnce(oldRefresh.promise)
      .mockReturnValueOnce(newProbe.promise);
    const oldProps = overviewProps("p1");
    const view = render(<OverviewPanel {...oldProps} />);
    await screen.findByText("branch-A");
    fireEvent.click(screen.getByRole("button", { name: "刷新仓库状态" }));
    expect(api.dwsGitRiskProbe).toHaveBeenCalledTimes(2);

    // 同一 workspace ID 不触发 remount；关联的开发仓库 ID 和目录才改变。
    const nextRepo = devProject("p2");
    view.rerender(<OverviewPanel {...oldProps}
      project={{ ...oldProps.project, devProjectId: nextRepo.id, devProjectName: nextRepo.name }}
      devProject={nextRepo} />);
    expect(screen.queryByText("branch-A")).toBeNull();
    expect(screen.getByText("正在读取仓库状态")).toBeTruthy();
    expect(api.dwsGitRiskProbe).toHaveBeenCalledTimes(3);

    newProbe.resolve(risk("p2", "branch-B"));
    await screen.findByText("branch-B");
    await act(async () => {
      oldRefresh.resolve(risk("p1", "branch-A-late"));
      await oldRefresh.promise;
    });
    expect(screen.queryByText("branch-A-late")).toBeNull();
    expect(screen.getByText("branch-B")).toBeTruthy();
    expect(api.dwsGitRiskProbe).toHaveBeenLastCalledWith("p1");
  });

  it("关联仓库 ID 不变但根路径改变时，旧分支与风险不能冒充新目录", async () => {
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));
    const nextProbe = deferred<ReturnType<typeof risk>>();
    api.dwsGitRiskProbe
      .mockResolvedValueOnce(risk("p1", "original-branch"))
      .mockReturnValueOnce(nextProbe.promise);
    const oldProps = overviewProps("p1");
    const view = render(<OverviewPanel {...oldProps} />);
    await screen.findByText("original-branch");

    const newRoot = "D:/repos/replaced";
    view.rerender(<OverviewPanel {...oldProps}
      devProject={{ ...devProject("p1"), rootPath: newRoot }} />);
    expect(screen.queryByText("original-branch")).toBeNull();
    expect(api.dwsGitRiskProbe).toHaveBeenCalledTimes(2);
    const next = risk("p1", "new-root-branch");
    next.risk.repos[0].rootPath = newRoot;
    nextProbe.resolve(next);
    await screen.findByText("new-root-branch");
  });

  it("共享路径风险未能核对时，概览不把未知状态表示为无风险", async () => {
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));
    const known = risk("p1", "working-branch");
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: {
        ...known.risk,
        risks: [{
          code: "public_paths_unverified", level: "warn", severity: "unknown",
          message: "共享路径读取不完整", files: [],
        }],
      },
    });
    render(<OverviewPanel {...overviewProps("p1")} />);
    await screen.findByText("1 项 Git 风险待核对");
    expect(screen.getByText(/不代表没有风险/)).toBeTruthy();
    expect(screen.getByText(/待核对 1/)).toBeTruthy();
  });

  it("刷新 Git 探测失败时保留上次结果并在卡片内提示重试，不退回空态", async () => {
    api.dwsGitRiskProbe
      .mockResolvedValueOnce(risk("p1", "branch-A"))
      .mockRejectedValueOnce(new Error("刷新失败"))
      .mockResolvedValueOnce(risk("p1", "branch-B"));
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));
    api.dwsTaskHandoff.mockResolvedValue(handoff("t1", "任务-A"));

    render(
      <OverviewPanel
        key="dev-overview:p1"
        {...overviewProps("p1", { links: [linkedTask("p1", "t1", "任务-A")] })}
      />,
    );
    await screen.findByText("branch-A");

    fireEvent.click(screen.getByRole("button", { name: "刷新仓库状态" }));

    await screen.findByText("Git 探测失败：刷新失败。下方保留上次探测结果。");
    // 上次探测结果仍在，字段不退回「未读取」空态。
    expect(screen.getByText("branch-A")).toBeTruthy();
    expect(screen.getByText("1 处")).toBeTruthy();
    expect(screen.queryByText(/仓库状态暂未读取/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("branch-B");
    expect(screen.queryByText(/Git 探测失败/)).toBeNull();
  });

  it("仓库目录不存在时提示路径失效、不展示过期探测值，恢复后重读分支", async () => {
    const base = risk("p1", "branch-A");
    const missing = {
      ...base,
      risk: {
        ...base.risk,
        repos: [{
          ...base.risk.repos[0],
          exists: false,
          changedFilesKnown: false,
          git: {
            status: "path_missing", branch: null, detached: false, isWorktree: false,
            mainRepoPath: null, headSha: null, dirtyCount: null, probedAt: "2026-12-01T00:05:00+00:00",
          },
        }],
      },
    };
    api.dwsGitRiskProbe
      .mockResolvedValueOnce(risk("p1", "branch-A"))
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(risk("p1", "branch-B"));
    api.dwsBuildTrace.mockResolvedValue(buildTrace("build-A"));
    api.dwsTaskHandoff.mockResolvedValue(handoff("t1", "任务-A"));
    const props = overviewProps("p1", {
      links: [linkedTask("p1", "t1", "任务-A")],
      devProbe: { headSha: "p1abcdef123456", isWorktree: false } as never,
    });
    render(<OverviewPanel key="dev-overview:p1" {...props} />);
    await screen.findByText("branch-A");

    fireEvent.click(screen.getByRole("button", { name: "刷新仓库状态" }));

    await screen.findByText(/仓库目录不存在或已失效，Git 状态暂未读取/);
    expect(screen.queryByText("p1abcdef")).toBeNull();
    expect(screen.getAllByText("未读取").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("branch-A")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("branch-B");
    expect(screen.queryByText(/仓库目录不存在或已失效/)).toBeNull();
  });
});

describe("ItemsPanel 项目切换隔离", () => {
  function itemsProps(projectId: string, items: WorkspaceItem[]): DevPageProps {
    return overviewProps(projectId, { items });
  }

  it("完整阶段和分拆标签都正确筛选，统计使用相同口径", async () => {
    const compoundStage = "前端 / 工作空间";
    render(<ItemsPanel {...itemsProps("p1", [
      { ...item("compound", "复合阶段事项"), stage: ` ${compoundStage} ` },
      { ...item("frontend", "单标签事项"), stage: "前端" },
      { ...item("backend", "无关阶段事项"), stage: "后端" },
    ])} />);

    const filter = screen.getByRole("combobox", { name: "事项阶段筛选" });
    fireEvent.click(filter);
    fireEvent.click(await screen.findByRole("option", { name: `阶段：${compoundStage}` }));
    expect(screen.getByRole("button", { name: "事项 复合阶段事项" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "事项 单标签事项" })).toBeNull();
    expect(screen.queryByRole("button", { name: "事项 无关阶段事项" })).toBeNull();

    fireEvent.click(filter);
    fireEvent.click(await screen.findByRole("option", { name: "阶段：前端" }));
    expect(screen.getByRole("button", { name: "事项 复合阶段事项" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "事项 单标签事项" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "事项 无关阶段事项" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "统计" }));
    const distribution = within(screen.getByRole("region", { name: "事项阶段分布" }));
    const compoundRow = distribution.getByText(compoundStage).closest(".d1-donut-row") as HTMLElement;
    const tagRow = distribution.getByText("前端").closest(".d1-donut-row") as HTMLElement;
    expect(compoundRow).not.toBeNull();
    expect(tagRow).not.toBeNull();
    expect(within(compoundRow).getByText("1 项 · 50%")).toBeTruthy();
    expect(within(tagRow).getByText("2 项 · 100%")).toBeTruthy();
  });

  it("切项目清空搜索、选中与编辑草稿，B 不残留 A 的详情与草稿", async () => {
    const aItems = [item("a1", "A 事项一"), item("a2", "A 事项二")];
    const bItems = [item("b1", "B 事项一", "p2"), item("b2", "B 事项二", "p2")];
    const view = render(
      <ItemsPanel key="dev-items:p1" {...itemsProps("p1", aItems)} />,
    );

    await screen.findByRole("button", { name: "事项 A 事项一" });
    expect(screen.queryByLabelText("事项详情")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "事项 A 事项二" }));
    const drawerA = screen.getByLabelText("事项详情");
    expect(within(drawerA).getByRole("heading", { name: "A 事项二" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value: "A 事项二" } });
    fireEvent.click(within(drawerA).getByRole("button", { name: "编辑事项" }));
    const editTitle = screen.getByLabelText("事项标题") as HTMLInputElement;
    fireEvent.change(editTitle, { target: { value: "A 编辑草稿" } });
    expect((screen.getByLabelText("搜索事项") as HTMLInputElement).value).toBe("A 事项二");

    view.rerender(<ItemsPanel key="dev-items:p2" {...itemsProps("p2", bItems)} />);

    expect((screen.getByLabelText("搜索事项") as HTMLInputElement).value).toBe("");
    expect(screen.queryByLabelText("事项详情")).toBeNull();
    expect(screen.queryByLabelText("事项标题")).toBeNull();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    expect(screen.queryByDisplayValue("A 编辑草稿")).toBeNull();
    expect(screen.queryByText("A 编辑草稿")).toBeNull();
    expect(screen.queryByText("A 事项二")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "事项 B 事项一" }));
    const drawerB = screen.getByLabelText("事项详情");
    expect(within(drawerB).getByRole("heading", { name: "B 事项一" })).toBeTruthy();
    expect(within(drawerB).queryByRole("heading", { name: "A 事项二" })).toBeNull();
    expect(screen.queryByText("A 编辑草稿")).toBeNull();
    expect(api.dwsDevelopmentSummary).not.toHaveBeenCalled();
  });

  it.each(["看板", "列表", "统计"])("%s 视图的新建入口都展示同一表单", async (mode) => {
    render(<ItemsPanel {...itemsProps("p1", [])} />);
    fireEvent.click(screen.getByRole("button", { name: mode }));
    fireEvent.click(screen.getByRole("button", { name: "新建事项" }));
    const title = screen.getByRole("textbox", { name: "新事项标题" });
    await waitFor(() => expect(document.activeElement).toBe(title));
    fireEvent.change(title, { target: { value: "新事项草稿" } });
    fireEvent.keyDown(title, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "新事项标题" })).toBeNull();
  });

  it("空清单保留五列表头和五格空白表体，不生成操作按钮", () => {
    render(<ItemsPanel {...itemsProps("p1", [])} />);
    fireEvent.click(screen.getByRole("button", { name: "列表" }));
    const table = screen.getByRole("table", { name: "开发事项列表" });
    const headers = within(table).getAllByRole("columnheader");
    expect(headers).toHaveLength(5);
    expect(headers.map((header) => header.textContent)).toEqual(["事项", "阶段", "状态", "子任务", "更新时间"]);
    const row = within(table).getAllByRole("row")[1];
    expect(within(row).getAllByRole("cell")).toHaveLength(5);
    expect(within(row).getByText(/还没有开发事项/)).toBeTruthy();
    expect(within(row).queryByRole("button")).toBeNull();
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
    expect(screen.getAllByText("此列暂无事项").length).toBeGreaterThan(0);
    expect(api.dwsDevelopmentSummary).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: /新建事项/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});
