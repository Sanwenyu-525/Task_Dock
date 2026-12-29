/**
 * @vitest-environment jsdom
 */
//! 开发 D1 前端测试。
//!
//! 覆盖：Git 风险降级与反馈、打开开发工作台走壳层回调、AgentsPanel 的
//! summary/handoff 独立状态与乱序保护、BuildTracePanel 的构建状态可信度、
//! 台账来源、排序、删除保护与输入校验、归档只读。
//! 只 mock 本目录 IPC 包装层，不 mock React/DOM。

import { readFileSync } from "node:fs";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CreativeModuleProps } from "../types";

const api = vi.hoisted(() => ({
  dwsDevelopmentSummary: vi.fn(),
  dwsTaskLinkSave: vi.fn(),
  dwsTaskLinkDelete: vi.fn(),
  dwsTaskHandoff: vi.fn(),
  dwsBuildTrace: vi.fn(),
  dwsGitRiskProbe: vi.fn(),
  dwsRevealPath: vi.fn(),
}));

vi.mock("./ipc", () => api);

import AgentsPanel from "./AgentsPanel";
import BuildTracePanel, { describeBuildStatus, resolveLedgerPath } from "./BuildTracePanel";
import GitRiskPanel from "./GitRiskPanel";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const base = {
  projectId: "p1",
  projectName: "开发 A",
  kind: "development" as const,
  rootPath: null as string | null,
  rootExists: false,
  devProjectId: null as string | null,
  switchModule: vi.fn(),
};

function props(over: Record<string, unknown> = {}): CreativeModuleProps {
  return {
    ...base,
    archived: false,
    onNotice: vi.fn(),
    ...over,
  } as unknown as CreativeModuleProps;
}

const okGit = {
  status: "ok" as const,
  branch: "main",
  detached: false,
  isWorktree: false,
  mainRepoPath: null,
  headSha: "abc1234567890",
  dirtyCount: 2,
  probedAt: "2026-11-16T09:00:00+00:00",
};

const notRepoGit = {
  status: "not_a_repo" as const,
  branch: null,
  detached: false,
  isWorktree: false,
  mainRepoPath: null,
  headSha: null,
  dirtyCount: null,
  probedAt: "2026-11-16T09:00:00+00:00",
};

const summaryTasks = {
  summary: {
    projectId: "p1",
    projectName: "开发 A",
    kind: "development",
    archived: false,
    weakDevProjectId: null,
    devProjects: [],
    tasks: [
      {
        taskId: "t1",
        title: "任务一",
        status: "open",
        priority: 1,
        dueAt: null,
        linkOrigin: "workspace_link",
      },
    ],
  },
};

const twoTasks = {
  summary: {
    ...summaryTasks.summary,
    tasks: [
      ...summaryTasks.summary.tasks,
      {
        taskId: "t2",
        title: "任务二",
        status: "open",
        priority: 1,
        dueAt: null,
        linkOrigin: "workspace_link",
      },
    ],
  },
};

const packV1 = {
  id: "pk1",
  taskId: "t1",
  title: "交接包 v1",
  version: 1,
  contentMd: "",
  sourceSummary: "",
  secretScan: "",
  createdAt: "2026-11-16T09:00:00+00:00",
  agentSourceId: null,
  agentSessionExternalId: null,
  agentSessionTitle: "会话 A",
  agentSessionAvailable: true,
};

const handoffV1 = {
  handoff: {
    taskId: "t1",
    taskTitle: "任务一",
    taskStatus: "open",
    packs: [packV1],
    agentCandidates: [
      {
        sourceId: "r1",
        sessionExternalId: "s1",
        sessionId: "sid",
        sessionTitle: "会话 A",
        sessionStatus: "running",
        linkOrigin: "handoff",
        runExternalId: "run1",
        runTaskTitle: "任务一",
        runStatus: "completed",
        endedAt: "2026-11-16T09:05:00+00:00",
        updatedAt: "2026-11-16T09:05:00+00:00",
        acceptedRecordId: null,
        acceptedVerdict: null,
        acceptedAt: null,
      },
    ],
    acceptanceRecords: [
      {
        id: "ar1",
        subjectKind: "task" as const,
        subjectId: "t1",
        verdict: "fail" as const,
        summary: "改动未通过",
        evidence: [],
        createdAt: "2026-11-16T09:10:00+00:00",
        agentSourceId: null,
        agentSessionExternalId: null,
        agentRunExternalId: null,
      },
    ],
    links: [],
    latestAcceptanceVerdict: "fail",
    acceptanceRecordCount: 1,
    agentSelfReportedCompleted: true,
  },
};

const handoffV2 = {
  handoff: {
    ...handoffV1.handoff,
    taskId: "t2",
    taskTitle: "任务二",
    packs: [{ ...packV1, id: "pk2", taskId: "t2", title: "交接包 v2", version: 2 }],
    agentCandidates: [],
    acceptanceRecords: [],
    latestAcceptanceVerdict: null,
    acceptanceRecordCount: 0,
    agentSelfReportedCompleted: false,
  },
};

const traceUnavailable = {
  trace: {
    ledgerAvailable: false,
    ledgerRoot: null,
    ledgerReason: "未找到台账目录",
    tasks: [],
    snapshots: [],
    builds: [],
    sources: [],
    links: [
      {
        id: "lk1",
        projectId: "p1",
        devProjectId: null,
        devProjectName: null,
        taskId: "t1",
        taskTitle: "任务一",
        handoffPackId: "",
        buildId: "b02-web-r1",
        acceptanceRecordId: "",
        acceptanceVerdict: null,
        note: "手工关联",
        createdAt: "2026-11-16T09:00:00+00:00",
        updatedAt: "2026-11-16T09:00:00+00:00",
      },
    ],
    acceptanceRecords: [],
    acceptanceError: null,
    acceptanceRecordsTruncated: false,
    acceptanceTasksCovered: 0,
    acceptanceTasksTotal: 0,
  },
};

function buildRow(over: Record<string, unknown>) {
  return {
    id: "bld-1",
    snapshot: "snap-1",
    commit: "0123456789ab",
    shortCommit: "01234567",
    dirty: false,
    platform: "windows",
    config: "release",
    status: "succeeded",
    exitCode: 0,
    startedAt: "2026-11-16T09:00:00+00:00",
    finishedAt: "2026-11-16T09:05:00+00:00",
    durationMs: 300000,
    tasks: [],
    logPath: "tmp/integration/builds/bld-1/build.log",
    artifacts: [],
    host: "ci",
    repoName: "repo-a",
    repoRoot: "D:\\repo-a",
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.dwsRevealPath.mockResolvedValue(undefined);
  api.dwsDevelopmentSummary.mockResolvedValue(summaryTasks);
  api.dwsTaskHandoff.mockResolvedValue(handoffV1);
  api.dwsBuildTrace.mockResolvedValue(traceUnavailable);
  api.dwsTaskLinkSave.mockResolvedValue({ link: traceUnavailable.trace.links[0] });
  api.dwsTaskLinkDelete.mockResolvedValue({ ok: true });
});

afterEach(() => cleanup());

describe("GitRiskPanel", () => {
  it("展示仓库分支 / 提交 / 改动文件与风险建议", async () => {
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: {
        repos: [
          {
            devProjectId: "dp1",
            name: "repo-a",
            rootPath: "D:/repo-a",
            exists: true,
            git: okGit,
            changedFiles: [{ path: "src/a.ts", status: " M", group: "src" }],
            truncated: false,
            changedFilesKnown: true,
            risks: [],
          },
        ],
        risks: [],
        advice: "建议人工处理，不要自动清理。",
        persisted: true,
        history: [],
      },
    });

    render(<GitRiskPanel {...props()} />);

    await screen.findByText("repo-a");
    expect(screen.getByText("main")).toBeTruthy();
    expect(screen.getByText("abc12345")).toBeTruthy();
    expect(screen.getByText("改动文件（1）")).toBeTruthy();
    expect(screen.getByText("修改")).toBeTruthy();
    expect(screen.getAllByText("src/a.ts").length).toBeGreaterThan(0);
    expect(screen.getByText("建议人工处理，不要自动清理。")).toBeTruthy();
    expect(screen.getByText("本机探测快照（0）")).toBeTruthy();

    const tabList = screen.getByRole("tablist", { name: "Git 工作区视图" });
    const files = within(tabList).getByRole("tab", { name: "变更文件" });
    const branch = within(tabList).getByRole("tab", { name: "分支与 Worktree" });
    const filesPanel = screen.getByRole("tabpanel", { name: "变更文件" });
    expect(files.getAttribute("aria-selected")).toBe("true");
    expect(files.tabIndex).toBe(0);
    expect(branch.tabIndex).toBe(-1);
    expect(files.getAttribute("aria-controls")).toBe(filesPanel.id);
    expect(filesPanel.getAttribute("aria-labelledby")).toBe(files.id);

    files.focus();
    fireEvent.keyDown(files, { key: "ArrowRight" });
    const branchPanel = screen.getByRole("tabpanel", { name: "分支与 Worktree" });
    expect(document.activeElement).toBe(branch);
    expect(branch.getAttribute("aria-selected")).toBe("true");
    expect(branch.getAttribute("aria-controls")).toBe(branchPanel.id);
    expect(branchPanel.getAttribute("aria-labelledby")).toBe(branch.id);
    expect(within(branchPanel).getByText("当前分支")).toBeTruthy();
    expect(screen.queryByRole("tabpanel", { name: "变更文件" })).toBeNull();

    fireEvent.keyDown(branch, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(files);
    expect(screen.getByRole("tabpanel", { name: "变更文件" })).toBe(filesPanel);
    fireEvent.click(branch);
    expect(screen.getByRole("tabpanel", { name: "分支与 Worktree" })).toBe(branchPanel);
  });

  it("非 Git 目录如实降级，不伪造分支与提交", async () => {
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: {
        repos: [
          {
            devProjectId: "dp2",
            name: "plain-dir",
            rootPath: "D:/plain",
            exists: true,
            git: notRepoGit,
            changedFiles: [],
            truncated: false,
            changedFilesKnown: false,
            risks: [{ level: "info", severity: "info", code: "not_a_repo", message: "目录不是 Git 仓库", files: [] }],
          },
        ],
        risks: [],
        advice: "",
        persisted: false,
        history: [],
      },
    });

    render(<GitRiskPanel {...props()} />);

    await screen.findByText("plain-dir");
    expect(screen.getByText("非 Git 目录")).toBeTruthy();
    expect(screen.queryByText("分支：main")).toBeNull();
    // 改动清单未读取 ≠ 零改动。
    expect(screen.getByText("改动文件（未读取）")).toBeTruthy();
    expect(screen.queryByText("改动文件（0）")).toBeNull();
    // 严重程度由风险码映射（not_a_repo → info），不能直接拿旧 level 当「中风险」。
    expect(screen.getByText("提示")).toBeTruthy();
    expect(screen.queryByText("中")).toBeNull();
    // 探测成功但快照落库失败必须可见，且不能冒充验收历史。
    expect(await screen.findByText(/未能写入本机探测快照/)).toBeTruthy();
  });

  it("改动清单读取失败（超时）不显示为零改动", async () => {
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: {
        repos: [
          {
            devProjectId: "dp3",
            name: "slow-repo",
            rootPath: "D:/slow",
            exists: true,
            git: { ...okGit, dirtyCount: null },
            changedFiles: [],
            truncated: false,
            changedFilesKnown: false,
            risks: [
              {
                level: "warn",
                severity: "unknown",
                code: "git_status_timeout",
                message: "git status 超时，改动清单未读取；这不代表没有改动。",
                files: [],
              },
            ],
          },
        ],
        risks: [],
        advice: "",
        persisted: false,
        history: [],
      },
    });

    render(<GitRiskPanel {...props()} />);

    await screen.findByText("slow-repo");
    // 事实条：未提交数读不到时如实显示「未读取」，而不是 0。
    expect(screen.getByText("未读取")).toBeTruthy();
    expect(screen.getAllByText(/这不代表没有改动/).length).toBeGreaterThan(0);
    expect(screen.queryByText("改动文件（0）")).toBeNull();
  });

  it("探测失败可见错误与重试，重试后恢复", async () => {
    api.dwsGitRiskProbe.mockRejectedValueOnce(new Error("探测失败"));
    const onNotice = vi.fn();
    render(<GitRiskPanel {...props({ onNotice })} />);

    await waitFor(() => {
      expect(screen.getByText("探测失败")).toBeTruthy();
    });
    expect(onNotice).toHaveBeenCalledWith("error", "探测失败");

    api.dwsGitRiskProbe.mockResolvedValue({
      risk: { repos: [], risks: [], advice: "", persisted: false, history: [] },
    });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText(/尚未关联开发仓库/);
  });

  it("打开开发工作台走壳层回调，并传入 devProjectId", async () => {
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: { repos: [], risks: [], advice: "", persisted: false, history: [] },
    });
    const onOpenDevWorkbench = vi.fn();
    render(<GitRiskPanel {...props({ devProjectId: "dp-1", onOpenDevWorkbench })} />);

    await screen.findByText(/尚未关联开发仓库/);
    fireEvent.click(screen.getByRole("button", { name: "打开开发工作台" }));

    expect(onOpenDevWorkbench).toHaveBeenCalledTimes(1);
    expect(onOpenDevWorkbench).toHaveBeenCalledWith("dp-1");
  });

  it("未关联开发项目时提示并引导去项目设置", async () => {
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: { repos: [], risks: [], advice: "", persisted: false, history: [] },
    });
    const onNotice = vi.fn();
    const switchModule = vi.fn();
    render(<GitRiskPanel {...props({ onNotice, switchModule })} />);

    await screen.findByText(/尚未关联开发仓库/);
    expect(screen.queryByRole("button", { name: "打开开发工作台" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "去设置关联仓库" }));
    expect(switchModule).toHaveBeenCalledWith("settings");
    expect(switchModule).toHaveBeenCalledTimes(1);
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("壳层回调抛错时给出可见反馈", async () => {
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: { repos: [], risks: [], advice: "", persisted: false, history: [] },
    });
    const onNotice = vi.fn();
    const onOpenDevWorkbench = vi.fn(() => {
      throw new Error("导航事务失败");
    });
    render(<GitRiskPanel {...props({ devProjectId: "dp-1", onNotice, onOpenDevWorkbench })} />);

    await screen.findByText(/尚未关联开发仓库/);
    fireEvent.click(screen.getByRole("button", { name: "打开开发工作台" }));

    expect(onNotice).toHaveBeenCalledWith("error", "打开开发工作台失败：导航事务失败");
  });

  it("打开仓库目录失败时给出可见反馈", async () => {
    api.dwsRevealPath.mockRejectedValueOnce(new Error("拒绝访问"));
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: {
        repos: [
          {
            devProjectId: "dp1",
            name: "repo-a",
            rootPath: "D:/repo-a",
            exists: true,
            git: okGit,
            changedFiles: [],
            truncated: false,
            changedFilesKnown: true,
            risks: [],
          },
        ],
        risks: [],
        advice: "",
        persisted: false,
        history: [],
      },
    });
    const onNotice = vi.fn();
    render(<GitRiskPanel {...props({ onNotice })} />);

    await screen.findByText("repo-a");
    fireEvent.click(screen.getByRole("button", { name: "打开仓库目录" }));

    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith("error", "打开仓库目录失败：拒绝访问");
    });
  });

  it("目录失效时如实降级，按钮置灰且不展示假 Git 状态", async () => {
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: {
        repos: [
          {
            devProjectId: "dp4",
            name: "gone-repo",
            rootPath: "D:/gone",
            exists: false,
            git: { ...notRepoGit, status: "path_missing" },
            changedFiles: [],
            truncated: false,
            changedFilesKnown: false,
            risks: [
              { level: "warn", severity: "unknown", code: "path_missing", message: "仓库目录不存在", files: [] },
            ],
          },
        ],
        risks: [],
        advice: "",
        persisted: false,
        history: [],
      },
    });

    render(<GitRiskPanel {...props()} />);

    await screen.findByText("gone-repo");
    expect(screen.getByText("目录失效")).toBeTruthy();
    expect(screen.getByText("路径失效")).toBeTruthy();
    expect(screen.queryByText("分支：main")).toBeNull();
    expect(screen.queryByText(/未提交：/)).toBeNull();
    expect(screen.getByRole("button", { name: "打开仓库目录" })).toHaveProperty("disabled", true);
  });

  it.each([false, true])("仅合并连续相同的本机探测摘要，仍可查看每个时间（有仓库 %s）", async (linked) => {
    const base = {
      gitStatus: "ok", branch: "main", headSha: "abc1234567890", dirtyCount: 50, repoCount: 1, truncated: true,
    };
    const history = [base, base, { ...base, truncated: false }, base, { ...base, headSha: "abc1234ffff00" }]
      .map((snapshot, index) => ({
        ...snapshot, id: "probe-" + index, probedAt: "2026-12-11T10:0" + (5 - index) + ":00+00:00",
      }));
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: {
        repos: linked ? [{
          devProjectId: "dp1", name: "repo-a", rootPath: "D:/repo-a", exists: true, git: okGit,
          changedFiles: [], truncated: false, changedFilesKnown: true, risks: [],
        }] : [],
        risks: [], advice: "", persisted: true, history,
      },
    });

    render(<GitRiskPanel {...props()} />);
    await screen.findByText("本机探测快照（5）");
    const list = screen.getByRole("list", { name: "探测快照列表" });
    const rows = Array.from(list.children);
    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.querySelector("time")?.dateTime)).toEqual(
      [history[0].probedAt, history[2].probedAt, history[3].probedAt, history[4].probedAt],
    );
    const summary = within(list).getByText(/连续 2 次摘要相同/);
    const details = summary.closest("details");
    expect(details).toHaveProperty("open", false);
    await userEvent.click(summary);
    expect(details).toHaveProperty("open", true);
    const timestamps = within(list).getByRole("list", { name: "各次探测时间" });
    expect(Array.from(timestamps.querySelectorAll("time"), (time) => time.dateTime))
      .toEqual(history.slice(0, 2).map((snapshot) => snapshot.probedAt));
    expect(screen.getByText(/摘要相同不代表逐文件改动相同/)).toBeTruthy();
  });

  it("展示本机探测快照，并声明其口径", async () => {
    api.dwsGitRiskProbe.mockResolvedValue({
      risk: {
        repos: [],
        risks: [],
        advice: "",
        persisted: true,
        history: [
          {
            id: "ph1",
            probedAt: "2026-11-16T09:00:00+00:00",
            gitStatus: "ok",
            branch: "main",
            headSha: "abc1234567890",
            dirtyCount: 3,
            repoCount: 2,
            truncated: true,
          },
        ],
      },
    });

    render(<GitRiskPanel {...props()} />);

    await screen.findByText("本机探测快照（1）");
    expect(screen.getByText(/不跨机同步/)).toBeTruthy();
    expect(screen.getByText(/改动已截断/)).toBeTruthy();
    const snapshot = screen.getByRole("list", { name: "探测快照列表" });
    expect(within(snapshot).getAllByRole("listitem")).toHaveLength(1);
    expect(within(snapshot).getByText("已读取")).toBeTruthy();
    expect(within(snapshot).getByText(/收录仓库 2 个/)).toBeTruthy();
  });
});

describe("AgentsPanel", () => {
  it("区分 Agent 自述完成与人工验收结论，不自动判通过", async () => {
    render(<AgentsPanel {...props()} />);

    await screen.findByText("交接包 v1");
    // Agent 轮次尚无验收记录 → 待人工验收，不显示通过。
    const selectedTask = screen.getByRole("region", { name: "当前任务接续详情" });
    const rounds = within(selectedTask).getByText(/轮次验收 · 1 条无人工验收记录/);
    fireEvent.click(rounds);
    const roundList = within(selectedTask).getByRole("list", { name: "当前任务轮次验收" });
    expect(within(roundList).getByText("待人工验收")).toBeTruthy();
    // 人工验收记录结论为未通过（子标题与记录徽标各一处）。
    expect(screen.getAllByText("未通过").length).toBeGreaterThan(0);
    expect(screen.getByText("改动未通过")).toBeTruthy();
    expect(screen.getByText(/不能替代人工验收|不等于验收通过/)).toBeTruthy();
  });

  it("无关联任务时展示空态并可直接进入「任务关联」", async () => {
    api.dwsDevelopmentSummary.mockResolvedValue({
      summary: { ...summaryTasks.summary, tasks: [] },
    });
    const switchModule = vi.fn();

    render(<AgentsPanel {...props({ switchModule })} />);

    await screen.findByText(/还没有关联任务/);
    expect(within(screen.getByRole("region", { name: "可核对会话" })).getByText("当前项目暂无可核对会话")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "最近协作动态" })).getByText("暂无交接或人工验收记录")).toBeTruthy();
    expect(api.dwsTaskHandoff).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关联现有任务" }));
    expect(switchModule).toHaveBeenCalledWith("links");
  });

  it("精简标题不重复项目路径，保留刷新、复制和完整统计口径", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const rootPath = "D:/projects/isolated-agent-console";
      const onNotice = vi.fn();
      render(<AgentsPanel {...props({ rootPath, rootExists: true, onNotice })} />);
      await screen.findByText("交接包 v1");
      expect(screen.getByRole("heading", { name: "Agent 接续", level: 2 })).toBeTruthy();
      expect(screen.queryByText(rootPath, { exact: true })).toBeNull();
      expect(screen.queryByText("开发 A", { exact: true })).toBeNull();
      const stats = screen.getByRole("group", { name: "接续统计" });
      expect(within(stats).getByText("未接入")).toBeTruthy();
      expect(stats.querySelector(".d1-stat-note")).toBeNull();
      const coverage = screen.getByText("统计口径").closest("details");
      expect(coverage?.open).toBe(false);
      const summary = coverage?.querySelector("summary");
      expect(summary?.firstElementChild?.classList.contains("d1-agent-coverage-chevron")).toBe(true);
      expect(summary?.children[1]?.textContent).toBe("统计口径");
      expect(coverage?.textContent).toContain("不代表项目实时运行状态");
      expect(coverage?.textContent).toContain("50 个交接包");
      fireEvent.click(screen.getByRole("button", { name: "复制工作目录" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(rootPath));
      expect(onNotice).toHaveBeenCalledWith("ok", "已复制工作目录");
      fireEvent.click(screen.getByRole("button", { name: "刷新" }));
      await waitFor(() => expect(api.dwsDevelopmentSummary).toHaveBeenCalledTimes(2));
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("summary 加载失败只重试 summary，成功后正常展示", async () => {
    api.dwsDevelopmentSummary.mockRejectedValueOnce(new Error("网络中断"));
    render(<AgentsPanel {...props()} />);

    await screen.findByText("关联任务加载失败：网络中断");
    expect(api.dwsTaskHandoff).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    await screen.findByText("交接包 v1");
    expect(api.dwsDevelopmentSummary).toHaveBeenCalledTimes(2);
  });

  it("handoff 加载失败只重试当前 taskId 的 handoff", async () => {
    api.dwsTaskHandoff.mockRejectedValueOnce(new Error("读取失败"));
    render(<AgentsPanel {...props()} />);

    await screen.findByText("接续记录加载失败（任务一）：读取失败");
    expect(api.dwsDevelopmentSummary).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    await screen.findByText("交接包 v1");
    expect(api.dwsTaskHandoff).toHaveBeenLastCalledWith("p1", "t1");
    expect(api.dwsDevelopmentSummary).toHaveBeenCalledTimes(1);
  });

  it("刷新时不从旧任务清单重试，已失败任务可在其他任务未返回时独立重试", async () => {
    const refreshedSummary = deferred<typeof twoTasks>();
    const refreshedT1 = deferred<typeof handoffV1>();
    const pendingT2 = deferred<typeof handoffV2>();
    api.dwsDevelopmentSummary.mockResolvedValueOnce(summaryTasks).mockReturnValueOnce(refreshedSummary.promise);
    let t1Reads = 0;
    api.dwsTaskHandoff.mockImplementation((_projectId: string, taskId: string) => {
      if (taskId === "t2") return pendingT2.promise;
      t1Reads += 1;
      if (t1Reads === 1) return Promise.reject(new Error("初次读取失败"));
      if (t1Reads === 2) return refreshedT1.promise;
      return Promise.resolve(handoffV1);
    });

    render(<AgentsPanel {...props()} />);
    await screen.findByText("接续记录加载失败（任务一）：初次读取失败");
    const refresh = screen.getByRole<HTMLButtonElement>("button", { name: "刷新" });
    await waitFor(() => expect(refresh.disabled).toBe(false));
    fireEvent.click(refresh);

    const oldRetry = screen.getByRole<HTMLButtonElement>("button", { name: "重试" });
    expect(oldRetry.disabled).toBe(true);
    fireEvent.click(oldRetry);
    expect(t1Reads).toBe(1);

    await act(async () => refreshedSummary.resolve(twoTasks));
    expect(t1Reads).toBe(2);
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();

    await act(async () => refreshedT1.reject(new Error("刷新读取失败")));
    const retry = screen.getByRole<HTMLButtonElement>("button", { name: "重试" });
    expect(retry.disabled).toBe(false);
    expect(refresh.disabled).toBe(true);
    fireEvent.click(retry);

    await screen.findByText("交接包 v1");
    expect(t1Reads).toBe(3);
    expect(api.dwsDevelopmentSummary).toHaveBeenCalledTimes(2);
    await act(async () => pendingT2.resolve(handoffV2));
    expect(refresh.disabled).toBe(false);
  });

  it("切换任务立即清空旧交接，不短暂展示旧记录", async () => {
    const pending = deferred<{ handoff: typeof handoffV2.handoff }>();
    api.dwsDevelopmentSummary.mockResolvedValue(twoTasks);
    api.dwsTaskHandoff.mockImplementation((_pid: string, taskId: string) =>
      taskId === "t1" ? Promise.resolve(handoffV1) : pending.promise,
    );

    render(<AgentsPanel {...props()} />);
    await screen.findByText("交接包 v1");

    fireEvent.click(screen.getByRole("button", { name: "任务二" }));
    expect(screen.queryByText("交接包 v1")).toBeNull();
    expect(screen.getByText("正在加载接续记录…")).toBeTruthy();

    pending.resolve(handoffV2);
    await screen.findByText("交接包 v2");
    expect(screen.queryByText("交接包 v1")).toBeNull();
  });

  it("刷新接管分页后可重新加载，旧回执不能解锁或覆盖新分页", async () => {
    const makePageResult = (title: string) => ({
      handoff: {
        ...handoffV1.handoff,
        taskId: "t7",
        taskTitle: "任务 7",
        packs: [{ ...packV1, id: title, taskId: "t7", title }],
      },
    });
    const initialPage = deferred<ReturnType<typeof makePageResult>>();
    const newPage = deferred<ReturnType<typeof makePageResult>>();
    const refresh = deferred<typeof summaryTasks>();
    const firstTask = summaryTasks.summary.tasks[0];
    const manyTasks = {
      summary: {
        ...summaryTasks.summary,
        tasks: Array.from({ length: 13 }, (_, i) => ({ ...firstTask, taskId: `t${i + 1}`, title: `任务 ${i + 1}` })),
      },
    };
    api.dwsDevelopmentSummary.mockResolvedValueOnce(manyTasks).mockReturnValueOnce(refresh.promise);
    let seventhCalls = 0;
    api.dwsTaskHandoff.mockImplementation((_projectId: string, taskId: string) => {
      if (taskId === "t7") return ++seventhCalls === 1 ? initialPage.promise : newPage.promise;
      return Promise.resolve(handoffV1);
    });

    render(<AgentsPanel {...props()} />);
    const loadMore = (count = 6) => screen.getByRole<HTMLButtonElement>("button", { name: `再加载 ${count} 个` });
    const reload = await screen.findByRole<HTMLButtonElement>("button", { name: "刷新" });
    await waitFor(() => expect(loadMore().disabled).toBe(false));
    const firstLoadButton = loadMore();
    act(() => {
      fireEvent.click(firstLoadButton);
      fireEvent.click(firstLoadButton);
    });
    expect(seventhCalls).toBe(1);
    expect(loadMore().disabled).toBe(true);

    fireEvent.click(reload);
    expect(loadMore(1).disabled).toBe(true);
    await act(async () => {
      refresh.resolve(manyTasks);
      await refresh.promise;
    });
    await waitFor(() => expect(loadMore().disabled).toBe(false));
    fireEvent.click(loadMore());
    expect(seventhCalls).toBe(2);
    expect(loadMore().disabled).toBe(true);

    await act(async () => {
      initialPage.resolve(makePageResult("旧分页交接包"));
      await initialPage.promise;
    });
    expect(loadMore().disabled).toBe(true);
    await act(async () => {
      newPage.resolve(makePageResult("新分页交接包"));
      await newPage.promise;
    });

    await waitFor(() => expect(loadMore(1).disabled).toBe(false));
    fireEvent.click(within(screen.getByRole("region", { name: "关联任务清单" })).getByRole("button", { name: "任务 7" }));
    expect(screen.getByText("新分页交接包")).toBeTruthy();
    expect(screen.queryByText("旧分页交接包")).toBeNull();
  });

  it("分页复用选中任务的在途补读，其他任务仍独立返回", async () => {
    const tasks = Array.from({ length: 8 }, (_, index) => ({
      ...summaryTasks.summary.tasks[0],
      taskId: `t${index + 1}`,
      title: `任务 ${index + 1}`,
    }));
    const refreshedT7 = deferred<typeof handoffV1>();
    const pagedT8 = deferred<typeof handoffV1>();
    const resultFor = (taskId: string, title: string) => ({
      handoff: {
        ...handoffV1.handoff,
        taskId,
        packs: [{ ...packV1, taskId, title }],
      },
    });
    api.dwsDevelopmentSummary.mockResolvedValue({ summary: { ...summaryTasks.summary, tasks } });
    let seventhCalls = 0;
    api.dwsTaskHandoff.mockImplementation((_projectId: string, taskId: string) => {
      if (taskId === "t7") {
        return ++seventhCalls === 1
          ? Promise.resolve(resultFor("t7", "刷新前第七项"))
          : refreshedT7.promise;
      }
      if (taskId === "t8") return pagedT8.promise;
      return Promise.resolve(handoffV1);
    });

    render(<AgentsPanel {...props()} />);
    const taskList = within(await screen.findByRole("region", { name: "关联任务清单" }));
    fireEvent.click(taskList.getByRole("button", { name: "任务 7" }));
    await screen.findByText("交接包：刷新前第七项");

    const refresh = screen.getByRole<HTMLButtonElement>("button", { name: "刷新" });
    await waitFor(() => expect(refresh.disabled).toBe(false));
    fireEvent.click(refresh);
    await waitFor(() => expect(seventhCalls).toBe(2));
    expect(screen.getByText("正在加载接续记录…")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "再加载 1 个" }));
    expect(seventhCalls).toBe(2);
    expect(api.dwsTaskHandoff).toHaveBeenCalledWith("p1", "t8");

    await act(async () => pagedT8.resolve(resultFor("t8", "第八项交接包")));
    expect(screen.getByText("正在加载接续记录…")).toBeTruthy();
    expect(screen.queryByText("交接包：第八项交接包")).toBeNull();

    await act(async () => refreshedT7.resolve(resultFor("t7", "刷新后第七项")));
    expect(screen.getByText("交接包：刷新后第七项")).toBeTruthy();
    expect(screen.queryByText("交接包：刷新前第七项")).toBeNull();
  });

  it("其他任务的延迟交接结果不会重置当前任务已选的包", async () => {
    const pending = deferred<typeof handoffV2>();
    const alternatePack = { ...packV1, id: "pk1-alt", title: "任务一第二交接包", version: 2 };
    api.dwsDevelopmentSummary.mockResolvedValue(twoTasks);
    api.dwsTaskHandoff.mockImplementation((_pid: string, taskId: string) =>
      taskId === "t1"
        ? Promise.resolve({ handoff: { ...handoffV1.handoff, packs: [packV1, alternatePack] } })
        : pending.promise,
    );

    render(<AgentsPanel {...props()} />);
    const alternateButton = () =>
      within(screen.getByRole("region", { name: "交接包清单" })).getByRole("button", { name: /任务一第二交接包/ });
    await waitFor(() => expect(alternateButton()).toBeTruthy());
    fireEvent.click(alternateButton());

    expect(alternateButton().getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("button", { name: "刷新" }) as HTMLButtonElement).disabled).toBe(true);

    pending.resolve(handoffV2);
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "刷新" }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(alternateButton().getAttribute("aria-pressed")).toBe("true");
    expect(within(screen.getByRole("region", { name: "交接包详情" })).getByText("交接包：任务一第二交接包")).toBeTruthy();

    const taskList = within(screen.getByRole("region", { name: "关联任务清单" }));
    fireEvent.click(taskList.getByRole("button", { name: "任务二" }));
    fireEvent.click(taskList.getByRole("button", { name: "任务一" }));
    expect(alternateButton().getAttribute("aria-pressed")).toBe("false");
    expect(within(screen.getByRole("region", { name: "交接包详情" })).getByText("交接包：交接包 v1")).toBeTruthy();
  });

  it("快速连续切换时旧请求返回不覆盖新任务数据", async () => {
    const slowT1 = deferred<{ handoff: typeof handoffV1.handoff }>();
    const fastT2 = deferred<{ handoff: typeof handoffV2.handoff }>();
    api.dwsDevelopmentSummary.mockResolvedValue(twoTasks);
    api.dwsTaskHandoff.mockImplementation((_pid: string, taskId: string) =>
      taskId === "t1" ? slowT1.promise : fastT2.promise,
    );

    render(<AgentsPanel {...props()} />);
    await screen.findByRole("button", { name: "任务二" });

    fireEvent.click(screen.getByRole("button", { name: "任务二" }));
    fastT2.resolve(handoffV2);
    await screen.findByText("交接包 v2");

    slowT1.resolve(handoffV1);
    await waitFor(() => {
      expect(screen.queryByText("交接包 v1")).toBeNull();
    });
    expect(screen.getByText("交接包 v2")).toBeTruthy();
  });

  it("当前任务被解除关联后不再显示其旧交接信息", async () => {
    api.dwsDevelopmentSummary
      .mockResolvedValueOnce(summaryTasks)
      .mockResolvedValueOnce({ summary: { ...summaryTasks.summary, tasks: [] } });

    render(<AgentsPanel {...props()} />);
    await screen.findByText("交接包 v1");

    fireEvent.click(screen.getByRole("button", { name: "刷新" }));

    await screen.findByText(/还没有关联任务/);
    expect(screen.queryByText("交接包 v1")).toBeNull();
    expect(screen.queryByText("改动未通过")).toBeNull();
  });

  it("任务被移除后自动选中列表中的第一个有效任务", async () => {
    api.dwsDevelopmentSummary
      .mockResolvedValueOnce(twoTasks)
      .mockResolvedValueOnce({
        summary: {
          ...twoTasks.summary,
          tasks: twoTasks.summary.tasks.filter((t) => t.taskId === "t2"),
        },
      });
    api.dwsTaskHandoff.mockImplementation((_pid: string, taskId: string) =>
      Promise.resolve(taskId === "t2" ? handoffV2 : handoffV1),
    );

    render(<AgentsPanel {...props()} />);
    await screen.findByText("交接包 v1");

    fireEvent.click(screen.getByRole("button", { name: "刷新" }));

    await screen.findByText("交接包 v2");
    expect(screen.queryByText("交接包 v1")).toBeNull();
    expect(api.dwsTaskHandoff).toHaveBeenLastCalledWith("p1", "t2");
  });

  it("卸载后旧请求不写入状态（不产生未处理异常）", async () => {
    const pending = deferred<{ handoff: typeof handoffV1.handoff }>();
    api.dwsTaskHandoff.mockReturnValue(pending.promise);

    const { unmount } = render(<AgentsPanel {...props()} />);
    await screen.findByText(/正在加载接续记录|正在加载关联任务/);
    unmount();

    pending.resolve(handoffV1);
    await Promise.resolve();
    expect(screen.queryByText("交接包 v1")).toBeNull();
  });
});

describe("describeBuildStatus", () => {
  it("failed + exitCode=0 判为状态冲突，绝不显示成功", () => {
    const view = describeBuildStatus("failed", 0);
    expect(view.tone).toBe("bad");
    expect(view.label).toContain("状态冲突");
    expect(view.label).not.toContain("成功");
  });

  it("succeeded + 非 0 退出码判为状态冲突", () => {
    const view = describeBuildStatus("succeeded", 2);
    expect(view.tone).toBe("bad");
    expect(view.label).toContain("状态冲突");
  });

  it("unknown + exitCode=0 不显示为成功", () => {
    const view = describeBuildStatus("unknown", 0);
    expect(view.tone).toBe("warn");
    expect(view.label).toBe("未知（退出码 0）");
    expect(view.tone).not.toBe("ok");
  });

  it("成功但缺退出码只给琥珀色证据不足提示", () => {
    const view = describeBuildStatus("succeeded", null);
    expect(view.tone).toBe("warn");
    expect(view.label).toBe("成功（退出码未记录）");
  });

  it("成功且退出码为 0 才是绿色成功", () => {
    const view = describeBuildStatus("succeeded", 0);
    expect(view.tone).toBe("ok");
    expect(view.label).toBe("成功");
  });

  it("成功/失败别名都参与退出码冲突判定", () => {
    const cases = [
      ["succeeded", 0, "ok"],
      ["success", 0, "ok"],
      ["succeeded", 2, "bad"],
      ["success", 2, "bad"],
      ["failed", 0, "bad"],
      ["failure", 0, "bad"],
      ["failed", 1, "bad"],
      ["failure", 1, "bad"],
      ["unknown", 0, "warn"],
      ["", 0, "warn"],
    ] as const;
    for (const [status, exitCode, tone] of cases) {
      const view = describeBuildStatus(status, exitCode);
      expect(view.tone, `${status || "空状态"} + exitCode=${exitCode}`).toBe(tone);
      if (tone !== "ok") expect(view.label).not.toBe("成功");
    }
    expect(describeBuildStatus("success", 0).label).toBe("成功");
    expect(describeBuildStatus("success", 2).label).toContain("状态冲突");
    expect(describeBuildStatus("failure", 0).label).toContain("状态冲突");
  });

  it("中文状态映射与未知状态原样回显", () => {
    expect(describeBuildStatus("running", null).label).toBe("进行中");
    expect(describeBuildStatus("CANCELLED", null).label).toBe("已取消");
    expect(describeBuildStatus("weird", null).label).toBe("weird");
  });
});

describe("resolveLedgerPath", () => {
  it("绝对路径原样返回，相对路径按仓库根拼接", () => {
    expect(resolveLedgerPath("D:\\repo", "C:\\logs\\build.log")).toBe("C:\\logs\\build.log");
    expect(resolveLedgerPath("D:\\repo", "/var/log/build.log")).toBe("/var/log/build.log");
    expect(resolveLedgerPath("D:\\repo\\", "tmp/integration/builds/b1/build.log")).toBe(
      "D:\\repo\\tmp\\integration\\builds\\b1\\build.log",
    );
  });

  it("无路径或无仓库根时返回 null，不猜路径", () => {
    expect(resolveLedgerPath("D:\\repo", null)).toBeNull();
    expect(resolveLedgerPath("", "tmp/a.log")).toBeNull();
  });
});

describe("BuildTracePanel", () => {
  it.each([
    { exitCodes: [null], passed: 0, total: 1, missing: 1 },
    { exitCodes: [0, null], passed: 1, total: 2, missing: 1 },
  ])("缺失退出码时不把检查认定为通过（$passed/$total）", async ({ exitCodes, passed, total, missing }) => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace,
        tasks: [{
          id: "task-missing-code",
          module: "test",
          repoRoot: "D:/repo-a",
          checks: exitCodes.map((exitCode) => ({ cmd: "npm test", exitCode, at: "", logPath: null })),
        }],
      },
    });
    render(<BuildTracePanel {...props()} />);

    expect(await screen.findByText(`已确认通过 ${passed} / ${total} · ${missing} 项缺少退出码`)).toBeTruthy();
    const records = screen.getByRole("region", { name: "检查记录" });
    expect(within(records).getByText("证据不足")).toBeTruthy();
    expect(within(records).getByText(`${passed}/${total}`)).toBeTruthy();
    expect(screen.queryByText("无检查记录")).toBeNull();
    expect(screen.queryByText("100%")).toBeNull();
  });

  it("台账不可用时可见降级，同时展示本地显式关联", async () => {
    const onLinkDevProject = vi.fn();
    render(<BuildTracePanel {...props({ devProjectId: null })} onLinkDevProject={onLinkDevProject} />);

    await screen.findByText(/集成台账暂不可用/);
    expect(screen.queryByRole("region", { name: "构建历史" })).toBeNull();
    expect(screen.queryByText("构建成功率")).toBeNull();
    expect(screen.queryByRole("button", { name: /重新构建/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "去设置关联仓库" }));
    expect(onLinkDevProject).toHaveBeenCalledOnce();
    expect(screen.getByText(/b02-web-r1/)).toBeTruthy();
    expect(screen.getByText("手工关联")).toBeTruthy();
  });

  it("归档项目不渲染关联表单，写入口置灰", async () => {
    render(<BuildTracePanel {...props({ archived: true })} />);

    await screen.findByText(/b02-web-r1/);
    expect(screen.queryByRole("button", { name: "保存关联" })).toBeNull();
    expect(screen.queryByRole("button", { name: "移除" })).toBeNull();
    expect(screen.getByText(/项目已归档/)).toBeTruthy();
  });

  it("同项目转为归档后锁定关联任务选择并保留草稿", async () => {
    const { rerender } = render(<BuildTracePanel {...props()} />);
    const task = await screen.findByRole<HTMLButtonElement>("combobox", { name: "关联任务" });
    await waitFor(() => expect(task.disabled).toBe(false));
    fireEvent.click(task);
    fireEvent.click(await screen.findByRole("option", { name: "任务一" }));
    fireEvent.change(screen.getByLabelText("关联备注"), { target: { value: "还没保存" } });

    rerender(<BuildTracePanel {...props({ archived: true })} />);
    const archivedTask = screen.getByRole<HTMLButtonElement>("combobox", { name: "关联任务" });
    expect(archivedTask.disabled).toBe(true);
    fireEvent.click(archivedTask);
    expect(screen.queryByRole("option", { name: "任务一" })).toBeNull();
    expect(screen.queryByRole("button", { name: "保存关联" })).toBeNull();
    expect(api.dwsTaskLinkSave).not.toHaveBeenCalled();

    rerender(<BuildTracePanel {...props()} />);
    const activeTask = screen.getByRole<HTMLButtonElement>("combobox", { name: "关联任务" });
    expect(activeTask.disabled).toBe(false);
    expect(activeTask.textContent).toContain("任务一");
    expect(screen.getByLabelText<HTMLInputElement>("关联备注").value).toBe("还没保存");
  });

  it("summary 加载失败不再静默：错误可见且可重试", async () => {
    api.dwsDevelopmentSummary.mockRejectedValueOnce(new Error("任务接口超时"));
    render(<BuildTracePanel {...props()} />);

    await screen.findByText("关联任务清单加载失败：任务接口超时");

    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    await waitFor(() => {
      expect(screen.queryByText(/关联任务清单加载失败/)).toBeNull();
    });
    const taskSelect = screen.getByRole("combobox", { name: "关联任务" });
    fireEvent.click(taskSelect);
    expect(await screen.findByRole("option", { name: "任务一" })).toBeTruthy();
  });

  it("构建状态冲突与未知状态在界面上按异常 / 未知展示", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace,
        ledgerAvailable: true,
        ledgerRoot: "D:/repo-a/tmp/integration",
        ledgerReason: null,
        sources: [
          {
            devProjectId: "dp1",
            name: "repo-a",
            repoRoot: "D:\\repo-a",
            ledgerDir: "D:\\repo-a\\tmp\\integration",
            available: true,
            reason: null,
            taskCount: 0,
            snapshotCount: 0,
            buildCount: 2,
            truncated: false,
          },
        ],
        builds: [
          buildRow({ id: "bld-failed-0", status: "failed", exitCode: 0 }),
          buildRow({ id: "bld-unknown-0", status: "unknown", exitCode: 0 }),
        ],
      },
    });

    render(<BuildTracePanel {...props()} />);

    const history = within(await screen.findByRole("region", { name: "构建历史" }));
    const details = within(screen.getByRole("region", { name: "构建详情" }));
    const conflict = "失败（退出码 0，状态冲突）";
    const unknown = "未知（退出码 0）";
    expect(history.getByText(conflict)).toBeTruthy();
    expect(details.getByText(conflict)).toBeTruthy();
    expect(history.getByText(unknown)).toBeTruthy();
    const other = history.getByRole("button", { name: /选择构建 bld-unknown-0/ });
    fireEvent.click(other);
    expect(other.getAttribute("aria-pressed")).toBe("true");
    expect(details.getByText(unknown)).toBeTruthy();
    expect(details.queryByText(conflict)).toBeNull();
    expect(history.getByText(conflict)).toBeTruthy();
    expect(screen.queryByText("成功")).toBeNull();
    expect(screen.getByText("台账来源（1）")).toBeTruthy();
    expect(screen.getByText("可读")).toBeTruthy();
  });

  it.each([
    ["相对路径缺仓库根", "", "logs/build.log", null],
    ["绝对路径缺仓库根", "", "D:/logs/build.log", "D:/logs/build.log"],
    ["相对路径有仓库根", "D:/repo-a", "build.log", "D:/repo-a\\build.log"],
  ])("构建日志按钮共用路径解析：%s", async (_case, repoRoot, logPath, target) => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: { ...traceUnavailable.trace, ledgerAvailable: true, ledgerReason: null,
        builds: [buildRow({ repoRoot, logPath })] },
    });
    render(<BuildTracePanel {...props()} />);
    const pipelineLog = await screen.findByRole<HTMLButtonElement>("button", { name: "打开构建日志" });
    const detailLog = screen.getByRole<HTMLButtonElement>("button", { name: "打开日志" });
    expect(pipelineLog.disabled).toBe(target === null);
    expect(detailLog.disabled).toBe(target === null);
    fireEvent.click(pipelineLog);
    fireEvent.click(detailLog);
    if (target === null) {
      expect(api.dwsRevealPath).not.toHaveBeenCalled();
    } else {
      expect(api.dwsRevealPath.mock.calls).toEqual([[target], [target]]);
    }
  });

  it("有效构建日志路径打开失败时显示实际错误", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: { ...traceUnavailable.trace, ledgerAvailable: true, ledgerReason: null,
        builds: [buildRow({ repoRoot: "D:/repo-a", logPath: "build.log" })] },
    });
    api.dwsRevealPath.mockRejectedValueOnce(new Error("拒绝访问"));
    const onNotice = vi.fn();
    render(<BuildTracePanel {...props({ onNotice })} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开构建日志" }));
    expect(api.dwsRevealPath).toHaveBeenCalledExactlyOnceWith("D:/repo-a\\build.log");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("error", "打开日志目录失败：拒绝访问"));
  });

  it("构建历史和默认详情沿用后端的真实时间顺序，不按时区字符串排序", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace,
        ledgerAvailable: true,
        ledgerReason: null,
        builds: [
          buildRow({ id: "latest-utc", startedAt: "2026-12-12T04:00:00Z" }),
          buildRow({ id: "older-local", startedAt: "2026-12-12T10:00:00+08:00" }),
          buildRow({ id: "unknown-time", startedAt: "not-a-timestamp" }),
        ],
      },
    });

    render(<BuildTracePanel {...props()} />);
    const history = await screen.findByRole("region", { name: "构建历史" });
    const list = within(history).getByRole("list", { name: "构建历史列表" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "选择构建 latest-utc（repo-a）", "选择构建 older-local（repo-a）", "选择构建 unknown-time（repo-a）",
    ]);
    expect(rows[0].getAttribute("aria-pressed")).toBe("true");
    const details = within(screen.getByRole("region", { name: "构建详情" }));
    expect(details.getByText("构建详情 latest-utc")).toBeTruthy();
  });

  it("构建历史成功与失败筛选和计数使用相同的核实口径", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace,
        ledgerAvailable: true,
        ledgerReason: null,
        builds: [
          buildRow({ id: "confirmed-success", status: "succeeded", exitCode: 0 }),
          buildRow({ id: "confirmed-failure", status: "failure", exitCode: 1 }),
          buildRow({ id: "success-conflict", status: "success", exitCode: 1 }),
          buildRow({ id: "failure-conflict", status: "failed", exitCode: 0 }),
          buildRow({ id: "unverified-success", status: "success", exitCode: null }),
          buildRow({ id: "unknown-status", status: "unknown", exitCode: 0 }),
        ],
      },
    });

    render(<BuildTracePanel {...props()} />);
    const card = within(await screen.findByRole("region", { name: "构建历史" }));
    const list = within(await card.findByRole("list", { name: "构建历史列表" }));
    const visibleBuilds = () => within(card.getByRole("list", { name: "构建历史列表" })).getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(visibleBuilds()).toHaveLength(6);
    const filters = within(card.getByRole("group", { name: "构建状态筛选" }));
    const expectActiveFilter = (name: string) => {
      expect(filters.getAllByRole("button", { pressed: true })).toEqual([filters.getByRole("button", { name })]);
      expect(filters.getAllByRole("button", { pressed: false })).toHaveLength(4);
    };
    expectActiveFilter("全部 6");

    fireEvent.click(filters.getByRole("button", { name: "成功 1" }));
    expectActiveFilter("成功 1");
    expect(visibleBuilds()).toEqual(["选择构建 confirmed-success（repo-a）"]);

    fireEvent.click(filters.getByRole("button", { name: "失败 1" }));
    expectActiveFilter("失败 1");
    expect(visibleBuilds()).toEqual(["选择构建 confirmed-failure（repo-a）"]);
    const details = within(screen.getByRole("region", { name: "构建详情" }));
    expect(details.getByText("构建详情 confirmed-failure")).toBeTruthy();
    expect(list.getByRole("button", { name: "选择构建 confirmed-failure（repo-a）" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(filters.getByRole("button", { name: "进行中 0" }));
    expectActiveFilter("进行中 0");
    expect(details.getByText("选择一条构建查看详情。")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "构建流水线" })).getByText("没有符合当前筛选的构建。")).toBeTruthy();

    fireEvent.click(filters.getByRole("button", { name: "全部 6" }));
    expectActiveFilter("全部 6");
    expect(visibleBuilds()).toEqual(expect.arrayContaining([
      "选择构建 success-conflict（repo-a）", "选择构建 failure-conflict（repo-a）",
      "选择构建 unverified-success（repo-a）", "选择构建 unknown-status（repo-a）",
    ]));
  });

  it("可用 Tab 和 Enter / Space 选择构建历史，整行点击仍可用", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace,
        ledgerAvailable: true,
        ledgerReason: null,
        builds: [
          buildRow({ id: "bld-shared", repoName: "repo-recent", repoRoot: "D:/repo-recent", startedAt: "2026-12-01T09:00:00Z" }),
          buildRow({ id: "bld-shared", repoName: "repo-old", repoRoot: "D:/repo-old", startedAt: "2026-11-30T09:00:00Z" }),
        ],
      },
    });

    const user = userEvent.setup();
    render(<BuildTracePanel {...props()} />);
    const history = await screen.findByRole("region", { name: "构建历史" });
    const recent = within(history).getByRole("button", { name: "选择构建 bld-shared（repo-recent）" });
    const old = within(history).getByRole("button", { name: "选择构建 bld-shared（repo-old）" });
    const pipeline = within(screen.getByRole("region", { name: "构建流水线" }));
    expect(recent.getAttribute("aria-pressed")).toBe("true");
    expect(old.getAttribute("aria-pressed")).toBe("false");

    screen.getByRole("button", { name: "验收通过 0" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(recent);
    await user.tab();
    expect(document.activeElement).toBe(old);
    await user.keyboard("{Enter}");
    expect(old.getAttribute("aria-pressed")).toBe("true");
    expect(recent.getAttribute("aria-pressed")).toBe("false");
    expect(pipeline.getByText(/当前选中 bld-shared · repo-old/)).toBeTruthy();

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(recent);
    await user.keyboard(" ");
    expect(recent.getAttribute("aria-pressed")).toBe("true");
    expect(pipeline.getByText(/当前选中 bld-shared · repo-recent/)).toBeTruthy();

    fireEvent.click(within(history).getByText("repo-old"));
    expect(old.getAttribute("aria-pressed")).toBe("true");
  });

  it.each(["dev-a", "dev-b"] as const)("只加载一行时仍核对明确关联的仓库：%s", async (linkedRepo) => {
    const repoRoot = "D:/repo-a";
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace, ledgerAvailable: true, ledgerReason: null,
        builds: [buildRow({ id: "same", repoRoot })],
        sources: [{
          devProjectId: "dev-a", repoRoot, name: "repo-a", available: true, ledgerDir: null,
          reason: null, taskCount: 0, snapshotCount: 0, buildCount: 1, truncated: false,
        }],
        links: [{
          ...traceUnavailable.trace.links[0],
          buildId: "same", devProjectId: linkedRepo, acceptanceRecordId: "pass-record",
        }],
        acceptanceRecords: [{
          id: "pass-record", subjectKind: "task", subjectId: "t1", verdict: "pass",
          summary: "", evidence: [], createdAt: "2026-11-16T09:10:00+00:00",
          agentSourceId: null, agentSessionExternalId: null, agentRunExternalId: null,
        }],
      },
    });
    render(<BuildTracePanel {...props()} />);
    const history = within(await screen.findByRole("region", { name: "构建历史" }));
    const accepted = linkedRepo === "dev-a";
    fireEvent.click(history.getByRole("button", { name: accepted ? "验收通过 1" : "验收通过 0" }));
    expect(history.queryByRole("button", { name: "选择构建 same（repo-a）" }) !== null).toBe(accepted);
  });

  it.each([null, "dev-a"] as const)("跨仓同编号的验收只在归属明确时计入：%s", async (scope) => {
    const buildA = buildRow({ id: "same", repoRoot: "D:/repo-a" });
    const buildB = buildRow({ id: "same", repoName: "repo-b", repoRoot: "D:/repo-b", status: "failed", exitCode: 1 });
    const unique = buildRow({ id: "unique" });
    const source = (devProjectId: string, repoRoot: string) => ({
      devProjectId, repoRoot, name: devProjectId, ledgerDir: null, available: true, reason: null,
      taskCount: 0, snapshotCount: 0, buildCount: 1, truncated: false,
    });
    const link = (buildId: string, devProjectId: string | null) => ({
      ...traceUnavailable.trace.links[0], id: buildId, buildId, devProjectId, acceptanceRecordId: "pass-record",
    });
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace, ledgerAvailable: true, ledgerReason: null,
        builds: [buildA, buildB, unique],
        sources: [source("dev-a", "D:/repo-a"), source("dev-b", "D:/repo-b")],
        links: [link("same", scope), link("unique", null)],
        acceptanceRecords: [{
          id: "pass-record", subjectKind: "task", subjectId: "t1", verdict: "pass",
          summary: "", evidence: [], createdAt: "2026-11-16T09:10:00+00:00",
          agentSourceId: null, agentSessionExternalId: null, agentRunExternalId: null,
        }],
      },
    });
    render(<BuildTracePanel {...props()} />);
    const history = within(await screen.findByRole("region", { name: "构建历史" }));
    const accepted = history.getByRole("button", { name: scope ? "验收通过 2" : "验收通过 1" });
    fireEvent.click(history.getByRole("button", { name: "失败 1" }));
    expect(history.queryByRole("button", { name: "选择构建 same（repo-a）" })).toBeNull();
    expect(history.getByRole("button", { name: "选择构建 same（repo-b）" })).toBeTruthy();
    expect(history.getByText("编号重复，验收未确认")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("构建 buildId"), { target: { value: "same" } });
    fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
    expect(screen.getByRole("alert").textContent).toContain("不能仅凭编号保存关联");
    expect(api.dwsTaskLinkSave).not.toHaveBeenCalled();

    fireEvent.click(accepted);
    expect(history.getByRole("button", { name: "选择构建 unique（repo-a）" })).toBeTruthy();
    expect(history.queryByRole("button", { name: "选择构建 same（repo-a）" }) !== null).toBe(scope !== null);
    expect(history.queryByRole("button", { name: "选择构建 same（repo-b）" })).toBeNull();
  });

  it("构建统计 KPI 卡移除后仍完整呈现全部构建列表", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-16T09:00:00.000Z"));
    try {
      api.dwsBuildTrace.mockResolvedValue({
        trace: {
          ...traceUnavailable.trace, ledgerAvailable: true, ledgerReason: null,
          builds: [
            buildRow({ id: "current", startedAt: "2026-11-16T09:00:00.000Z" }),
            buildRow({ id: "seven-days", startedAt: "2026-11-09T09:00:00.000Z" }),
            buildRow({ id: "too-old", startedAt: "2026-11-09T08:59:59.999Z" }),
            buildRow({ id: "future", startedAt: "2026-11-16T09:00:00.001Z" }),
            buildRow({ id: "invalid", startedAt: "not-a-timestamp" }),
            buildRow({ id: "missing", startedAt: null }),
          ],
        },
      });
      render(<BuildTracePanel {...props()} />);
      expect(screen.queryByRole("region", { name: "构建统计" })).toBeNull();
      expect(screen.queryByText("构建成功率")).toBeNull();
      await screen.findByRole("button", { name: "全部 6" });
      expect(within(screen.getByRole("list", { name: "构建历史列表" })).getAllByRole("button")).toHaveLength(6);
    } finally {
      clock.mockRestore();
    }
  });

  it("快照按 createdAt 倒序展示", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace,
        ledgerAvailable: true,
        ledgerReason: null,
        snapshots: [
          {
            id: "snap-old",
            branch: "main",
            base: null,
            commit: "aaa",
            tasks: [],
            note: "",
            createdAt: "2026-11-10T09:00:00+00:00",
            repoName: "repo-a",
            repoRoot: "D:\\repo-a",
          },
          {
            id: "snap-new",
            branch: "main",
            base: null,
            commit: "bbb",
            tasks: [],
            note: "",
            createdAt: "2026-11-20T09:00:00+00:00",
            repoName: "repo-a",
            repoRoot: "D:\\repo-a",
          },
        ],
      },
    });

    render(<BuildTracePanel {...props()} />);

    await screen.findByText("集成快照（2）");
    const text = document.body.textContent ?? "";
    expect(text.indexOf("snap-new")).toBeLessThan(text.indexOf("snap-old"));
  });

  it("没有任务的构建关联也显示明确标题，不留空白行", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace,
        links: [
          {
            ...traceUnavailable.trace.links[0],
            id: "lk2",
            taskId: "",
            taskTitle: null,
            handoffPackId: "",
            buildId: "bld-9",
            note: "",
          },
        ],
      },
    });

    render(<BuildTracePanel {...props()} />);

    await screen.findByText("未关联任务");
    expect(screen.getByText("构建 bld-9")).toBeTruthy();
  });

  it("保存关联后刷新失败保留旧台账和筛选，重试只读取", async () => {
    const ledger = (failureId: string) => ({
      trace: { ...traceUnavailable.trace, ledgerAvailable: true, ledgerReason: null,
        builds: [
          buildRow({ id: "successful-build" }),
          buildRow({ id: failureId, status: "failed", exitCode: 1 }),
        ],
        sources: [{
          devProjectId: "dev-a", name: "repo-a", repoRoot: "D:\\repo-a",
          ledgerDir: null, reason: null, available: true, taskCount: 0, snapshotCount: 0, buildCount: 2, truncated: false,
        }] },
    });
    const pendingRetry = deferred<ReturnType<typeof ledger>>();
    api.dwsBuildTrace.mockResolvedValueOnce(ledger("old-failure"))
      .mockRejectedValueOnce(new Error("台账读取超时"))
      .mockReturnValueOnce(pendingRetry.promise);
    render(<BuildTracePanel {...props()} />);
    const history = within(await screen.findByRole("region", { name: "构建历史" }));
    fireEvent.click(history.getByRole("button", { name: "失败 1" }));
    const task = screen.getByRole<HTMLButtonElement>("combobox", { name: "关联任务" });
    await waitFor(() => expect(task.disabled).toBe(false));
    fireEvent.click(task);
    fireEvent.click(await screen.findByRole("option", { name: "任务一" }));
    fireEvent.change(screen.getByLabelText("构建 buildId"), { target: { value: "old-failure" } });
    fireEvent.click(screen.getByRole("button", { name: "保存关联" }));

    const retry = await screen.findByRole("button", { name: "重试读取台账" });
    expect(screen.getByText("台账刷新失败，正在显示上次读取的数据。")).toBeTruthy();
    expect(screen.getByText("台账读取超时")).toBeTruthy();
    expect(history.getByRole("button", { name: "选择构建 old-failure（repo-a）" })).toBeTruthy();
    expect(history.queryByRole("button", { name: "选择构建 successful-build（repo-a）" })).toBeNull();

    fireEvent.click(retry);
    const pendingMessage = "正在刷新台账，当前仍显示上次读取的数据。";
    expect(screen.getByText(pendingMessage).getAttribute("role")).toBe("status");
    expect(history.getByRole("button", { name: "选择构建 old-failure（repo-a）" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试读取台账" })).toBeNull();
    const oldBuild = history.getByRole("button", { name: "选择构建 old-failure（repo-a）" });
    oldBuild.focus();
    expect(document.activeElement).toBe(oldBuild);
    await act(async () => pendingRetry.resolve(ledger("new-failure")));
    await history.findByRole("button", { name: "选择构建 new-failure（repo-a）" });
    expect(oldBuild.isConnected).toBe(false);
    expect(document.activeElement).toBe(history.getByRole("button", { name: "失败 1", pressed: true }));
    expect(screen.queryByText(pendingMessage)).toBeNull();
    expect(history.queryByRole("button", { name: "选择构建 successful-build（repo-a）" })).toBeNull();
    expect(screen.queryByText("台账刷新失败，正在显示上次读取的数据。")).toBeNull();
    expect(api.dwsBuildTrace).toHaveBeenCalledTimes(3);
    expect(api.dwsTaskLinkSave).toHaveBeenCalledTimes(1);
  });

  it("显式选择同编号构建时，保存使用该行的非默认仓库", async () => {
    const rootA = "D:\\repo-a";
    const rootB = "D:\\repo-b";
    const source = (repoRoot: string, devProjectId: string) => ({
      repoRoot, devProjectId, name: devProjectId, available: true,
      ledgerDir: null, reason: null, taskCount: 0, snapshotCount: 0, buildCount: 1, truncated: false,
    });
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace, ledgerAvailable: true, ledgerReason: null,
        builds: [
          buildRow({ id: "same" }),
          buildRow({ id: "same", repoName: "repo-b", repoRoot: rootB }),
        ],
        sources: [source(rootA, "dev-a"), source(rootB, "dev-b")],
      },
    });
    render(<BuildTracePanel {...props({ devProjectId: "dev-a" })} />);
    fireEvent.click(await screen.findByRole("button", { name: "选择构建 same（repo-b）" }));
    expect(screen.getByLabelText<HTMLInputElement>("构建 buildId").value).toBe("same");
    fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
    await waitFor(() => expect(api.dwsTaskLinkSave).toHaveBeenCalledExactlyOnceWith({
      projectId: "p1", taskId: null, buildId: "same", devProjectId: "dev-b", note: null,
    }));
  });

  it("已读构建没有可确认的仓库时，不退回默认仓库", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace, ledgerAvailable: true, ledgerReason: null,
        builds: [buildRow({ id: "manual-build", repoRoot: "", repoName: "手工指定台账" })],
      },
    });
    render(<BuildTracePanel {...props({ devProjectId: "dev-a" })} />);
    await screen.findByRole("button", { name: "选择构建 manual-build（手工指定台账）" });
    fireEvent.change(screen.getByLabelText("构建 buildId"), { target: { value: "manual-build" } });
    fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
    expect(screen.getByRole("alert").textContent).toContain("无法确认这个构建的来源仓库");
    expect(api.dwsTaskLinkSave).not.toHaveBeenCalled();
  });

  it("保存关联给出输入校验反馈", async () => {
    render(<BuildTracePanel {...props()} />);

    await screen.findByRole("button", { name: "保存关联" });
    fireEvent.click(screen.getByRole("button", { name: "保存关联" }));

    expect(screen.getByRole("alert").textContent).toContain("请填写构建编号或选择验收记录。");
    expect(api.dwsTaskLinkSave).not.toHaveBeenCalled();

    const buildInput = screen.getByLabelText("构建 buildId");
    for (const value of ["非法 id/../x", "build.", "b".repeat(129)]) {
      fireEvent.change(buildInput, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
      expect(screen.getByRole("alert").textContent).toContain("构建编号必须为 1–128 个 ASCII 字符");
      expect(api.dwsTaskLinkSave).not.toHaveBeenCalled();
    }

    fireEvent.change(buildInput, { target: { value: "b02-web-r1" } });
    fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
    await waitFor(() => {
      expect(api.dwsTaskLinkSave).toHaveBeenCalledTimes(1);
    });
    expect(api.dwsTaskLinkSave).toHaveBeenCalledWith({
      projectId: "p1",
      taskId: null,
      buildId: "b02-web-r1",
      note: null,
    });
  });

  function mockTaskAcceptance() {
    api.dwsBuildTrace.mockResolvedValue({ trace: {
      ...traceUnavailable.trace,
      acceptanceRecords: handoffV1.handoff.acceptanceRecords,
      acceptanceTasksCovered: 1,
      acceptanceTasksTotal: 1,
    } });
  }

  it("选择任务不能代替构建或验收凭据；只选验收记录也可保存", async () => {
    mockTaskAcceptance();
    render(<BuildTracePanel {...props()} />);
    const save = await screen.findByRole("button", { name: "保存关联" });
    const task = screen.getByRole<HTMLButtonElement>("combobox", { name: "关联任务" });
    await waitFor(() => expect(task.disabled).toBe(false));
    fireEvent.click(task);
    fireEvent.click(await screen.findByRole("option", { name: "任务一" }));

    fireEvent.click(save);
    expect(screen.getByRole("alert").textContent).toContain("请填写构建编号或选择验收记录。");
    expect(api.dwsTaskLinkSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("combobox", { name: "验收记录" }));
    fireEvent.click(await screen.findByRole("option", { name: /#ar1/ }));
    fireEvent.click(save);
    await waitFor(() => expect(api.dwsTaskLinkSave).toHaveBeenCalledExactlyOnceWith({
      projectId: "p1", taskId: "t1", buildId: null, acceptanceRecordId: "ar1", note: null,
    }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["失败", "成功"] as const)("保存构建关联%s：在途锁定字段，结束后恢复", async (result) => {
    const pending = deferred<{ link: typeof traceUnavailable.trace.links[number] }>();
    mockTaskAcceptance();
    api.dwsTaskLinkSave.mockReturnValueOnce(pending.promise);
    const onNotice = vi.fn();
    render(<BuildTracePanel {...props({ onNotice })} />);

    const save = await screen.findByRole<HTMLButtonElement>("button", { name: "保存关联" });
    const task = screen.getByRole<HTMLButtonElement>("combobox", { name: "关联任务" });
    await waitFor(() => expect(task.disabled).toBe(false));
    fireEvent.click(task);
    fireEvent.click(await screen.findByRole("option", { name: "任务一" }));

    const build = screen.getByLabelText<HTMLInputElement>("构建 buildId");
    const acceptance = screen.getByRole<HTMLButtonElement>("combobox", { name: "验收记录" });
    const note = screen.getByLabelText<HTMLInputElement>("关联备注");
    const fields = [task, build, acceptance, note];
    fireEvent.change(build, { target: { value: "b02-web-r1" } });
    fireEvent.click(acceptance);
    fireEvent.click(await screen.findByRole("option", { name: /#ar1/ }));
    fireEvent.change(note, { target: { value: "尚未提交前的备注" } });
    expect(fields.every((field) => !field.disabled)).toBe(true);

    fireEvent.click(save);
    expect(fields.every((field) => field.disabled)).toBe(true);
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(api.dwsTaskLinkSave).toHaveBeenCalledExactlyOnceWith({
      projectId: "p1", taskId: "t1", buildId: "b02-web-r1",
      acceptanceRecordId: "ar1", note: "尚未提交前的备注",
    });

    if (result === "失败") {
      pending.reject(new Error("关联写入失败"));
    } else {
      pending.resolve({ link: traceUnavailable.trace.links[0] });
    }
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(fields.every((field) => !field.disabled)).toBe(true);
    expect(task.textContent).toContain("任务一");
    expect(acceptance.textContent).toContain(result === "失败" ? "#ar1" : "选择人工验收记录（可留空）");
    expect([build.value, note.value]).toEqual(
      result === "失败" ? ["b02-web-r1", "尚未提交前的备注"] : ["", ""],
    );
    expect(onNotice).toHaveBeenCalledWith(result === "失败" ? "error" : "ok",
      result === "失败" ? expect.stringContaining("关联写入失败") : expect.stringContaining("已保存关联"));
  });

  it("重复点击移除按钮只发一次删除请求，并按原型置灰", async () => {
    const pending = deferred<{ ok: boolean }>();
    api.dwsTaskLinkDelete.mockReturnValue(pending.promise);

    render(<BuildTracePanel {...props()} />);

    const remove = await screen.findByRole("button", { name: "移除" });
    fireEvent.click(remove);
    fireEvent.click(remove);

    expect(api.dwsTaskLinkDelete).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "移除中…" })).toHaveProperty("disabled", true);
  });

  it("台账读取失败可见错误与重试", async () => {
    api.dwsBuildTrace.mockRejectedValueOnce(new Error("台账读取失败"));
    const onNotice = vi.fn();
    render(<BuildTracePanel {...props({ onNotice })} />);

    await screen.findByText("台账读取失败");
    expect(onNotice).toHaveBeenCalledWith("error", "台账读取失败");

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText(/集成台账暂不可用/);
  });

  it("人工验收记录读取失败时保留台账数据并给出原因与重试", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace,
        ledgerAvailable: true,
        acceptanceRecords: [],
        acceptanceError: "task-1：数据库只读",
        acceptanceTasksCovered: 0,
        acceptanceTasksTotal: 1,
      },
    });

    render(<BuildTracePanel {...props()} />);

    await screen.findByText(/人工验收记录读取失败：task-1：数据库只读/);
    expect(screen.queryByText("暂无人工验收记录")).toBeNull();
    expect(screen.getByText("验收记录未全部读取，暂不展示「暂无记录」结论。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("验收记录截断时展示覆盖任务数与部分数据说明", async () => {
    api.dwsBuildTrace.mockResolvedValue({
      trace: {
        ...traceUnavailable.trace,
        ledgerAvailable: true,
        acceptanceRecords: [handoffV1.handoff.acceptanceRecords[0]],
        acceptanceTasksCovered: 20,
        acceptanceTasksTotal: 25,
        acceptanceRecordsTruncated: true,
      },
    });

    render(<BuildTracePanel {...props()} />);

    await screen.findByText("覆盖 20/25 个任务");
    expect(screen.getByText(/验收记录超过读取上限：单任务最多读取 100 条/)).toBeTruthy();
    expect(screen.getByText("改动未通过")).toBeTruthy();
  });
});

describe("D1 视觉层主题契约", () => {
  const css = readFileSync("src/workbench/creative/development/d1.css", "utf8");

  it("只用语义 Token，不写死颜色（浅色/深色共用同一套规则）", () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/rgba?\(/);
  });

  it("不为某一套明暗/材质/预设写分支覆盖", () => {
    expect(css).not.toMatch(/html\[data-theme=/);
    expect(css).not.toMatch(/html\[data-material=/);
    expect(css).not.toMatch(/html\[data-preset=/);
  });
});
