/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import BuildTracePanel from "./BuildTracePanel";
import OverviewPanel from "./OverviewPanel";
import type { DevPageProps } from "./pageProps";
import type { DwsBuildTrace } from "./types";
import { buildGroup, summarizeBuilds } from "./buildSummary";

const api = vi.hoisted(() => ({
  dwsDevelopmentSummary: vi.fn(), dwsBuildTrace: vi.fn(), dwsGitRiskProbe: vi.fn(),
  dwsTaskLinkSave: vi.fn(), projectHubGetProject: vi.fn(), dwsTaskHandoff: vi.fn(), dwsRevealPath: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("../../../lib/bridge", () => api);

const props = {
  projectId: "p", projectName: "项目", kind: "development", archived: false, rootPath: null,
  rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn(),
} as const;

const build: DwsBuildTrace["builds"][number] = {
  id: "qa-ok", repoRoot: "a", repoName: "仓库甲", status: "succeeded", exitCode: 0,
  snapshot: null, commit: null, shortCommit: null, dirty: null, platform: "web", config: "test",
  finishedAt: null, logPath: null, host: "local",
  startedAt: "2026-12-12T00:00:00Z", tasks: [], artifacts: [], durationMs: null,
};
const record = {
  id: "review-1", verdict: "blocked", subjectKind: "task", subjectId: "t1",
  summary: "待核实", createdAt: "2026-12-12T02:00:00Z", evidence: [],
};
const trace = {
  ledgerAvailable: true, sources: [], tasks: [], snapshots: [], links: [],
  builds: [build, { ...build, id: "qa-bad", status: "failure", exitCode: 1 }],
  acceptanceRecords: [record, { ...record, id: "review-2", subjectId: "t2" }],
  acceptanceTasksTotal: 2, acceptanceTasksCovered: 2,
};

function associationTrace(repo: "a" | "b", buildId: string): { trace: DwsBuildTrace } {
  const repoRoot = `D:/repo-${repo}`;
  const ledgerDir = `${repoRoot}/tmp/integration`;
  const repoName = `仓库-${repo}`;
  return { trace: {
    ledgerAvailable: true, ledgerRoot: ledgerDir, ledgerReason: null,
    sources: [{ devProjectId: `dev-${repo}`, name: repoName, repoRoot, ledgerDir, available: true,
      reason: null, taskCount: 0, snapshotCount: 0, buildCount: 1, truncated: false }],
    tasks: [], snapshots: [], links: [],
    builds: [{ ...build, id: buildId, repoRoot, repoName, logPath: `${ledgerDir}/${buildId}.log` }],
    acceptanceRecords: [], acceptanceTasksTotal: 0, acceptanceTasksCovered: 0,
    acceptanceError: null, acceptanceRecordsTruncated: false,
  } };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.dwsBuildTrace.mockResolvedValue({ trace });
  api.dwsGitRiskProbe.mockResolvedValue({ risk: { repos: [], risks: [] } });
  api.dwsDevelopmentSummary.mockResolvedValue({ summary: {
    projectId: "p", tasks: ["t1", "t2"].map((taskId) => ({ taskId, title: "同名", linkOrigin: "plan" })),
  } });
  api.dwsTaskLinkSave.mockResolvedValue({});
  api.dwsRevealPath.mockResolvedValue(undefined);
  api.dwsTaskHandoff.mockResolvedValue({ handoff: { packs: [], agentCandidates: [], acceptanceRecords: [] } });
});
afterEach(cleanup);

it("同项目新主关联仓属性抵达后首帧不得打开旧构建日志或沿用旧关联草稿", async () => {
  const a = associationTrace("a", "build-A");
  const b = associationTrace("b", "build-B");
  let finishB!: (value: typeof b) => void;
  const pendingB = new Promise<typeof b>((resolve) => { finishB = resolve; });
  let probeCount = 0;
  api.dwsBuildTrace.mockImplementation(() => ++probeCount === 1 ? Promise.resolve(a) : pendingB);
  const view = render(<BuildTracePanel {...props} devProjectId="dev-a" />);
  try {
    fireEvent.click(await screen.findByRole("button", { name: "使用当前构建 build-A" }));
    expect(screen.getByLabelText("构建 buildId")).toHaveProperty("value", "build-A");
    expect(screen.getByRole("button", { name: "打开构建日志" })).toBeTruthy();
    // WorkbenchShell 重读项目列表；当前 projectId/module 不变，关联属性变为另一真实仓 ID。
    view.rerender(<BuildTracePanel {...props} devProjectId="dev-b" />);
    const oldLog = screen.queryByRole("button", { name: "打开构建日志" });
    if (oldLog) fireEvent.click(oldLog);
    expect(api.dwsRevealPath).not.toHaveBeenCalledWith(a.trace.builds[0].logPath);
    expect(oldLog).toBeNull();
    expect(screen.queryByLabelText("构建 buildId")).toBeNull();
    expect(api.dwsBuildTrace).toHaveBeenCalledTimes(2);
    await act(async () => { finishB(b); await pendingB; });
    expect(await screen.findByRole("button", { name: "使用当前构建 build-B" })).toBeTruthy();
    expect(screen.getByLabelText("构建 buildId")).toHaveProperty("value", "");
    fireEvent.click(screen.getByRole("button", { name: "打开构建日志" }));
    expect(api.dwsRevealPath).toHaveBeenLastCalledWith(b.trace.builds[0].logPath);
  } finally {
    view.unmount();
    finishB(b);
  }
});

it("同项目换仓时在途旧仓刷新迟到不能覆盖新关联仓构建及日志", async () => {
  const a = associationTrace("a", "build-A");
  const aLate = associationTrace("a", "build-A-late");
  const b = associationTrace("b", "build-B");
  let finishA!: (value: typeof aLate) => void;
  const pendingA = new Promise<typeof aLate>((resolve) => { finishA = resolve; });
  let probeCount = 0;
  api.dwsBuildTrace.mockImplementation(() => {
    probeCount += 1;
    return probeCount === 1 ? Promise.resolve(a) : probeCount === 2 ? pendingA : Promise.resolve(b);
  });
  const view = render(<BuildTracePanel {...props} devProjectId="dev-a" />);
  try {
    await screen.findByRole("button", { name: "使用当前构建 build-A" });
    fireEvent.click(screen.getByRole("button", { name: "刷新构建列表" }));
    await waitFor(() => expect(api.dwsBuildTrace).toHaveBeenCalledTimes(2));
    view.rerender(<BuildTracePanel {...props} devProjectId="dev-b" />);
    await act(async () => { finishA(aLate); await pendingA; });
    expect(screen.queryByRole("button", { name: "使用当前构建 build-A-late" })).toBeNull();
    expect(await screen.findByRole("button", { name: "使用当前构建 build-B" })).toBeTruthy();
    expect(api.dwsBuildTrace).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole("button", { name: "打开构建日志" }));
    expect(api.dwsRevealPath).toHaveBeenLastCalledWith(b.trace.builds[0].logPath);
  } finally {
    view.unmount();
    finishA(aLate);
  }
});

it("换主仓后新台账仍含合法手工关联旧仓，保留该历史与精确仓库操作", async () => {
  const a = associationTrace("a", "build-A");
  const b = associationTrace("b", "build-B");
  const combined = { trace: {
    ...b.trace, builds: [...b.trace.builds, ...a.trace.builds], sources: [...b.trace.sources, ...a.trace.sources],
    links: [{ id: "manual-a", projectId: "p", devProjectId: "dev-a", devProjectName: "仓库-a",
      taskId: "t1", taskTitle: "同名", handoffPackId: "", handoffTitle: null, buildId: "build-A",
      acceptanceRecordId: "", acceptanceVerdict: null, note: "合法保留的手工关联", createdAt: "2026-12-12T01:00:00Z", updatedAt: "2026-12-12T01:00:00Z" }],
    acceptanceTasksTotal: 1, acceptanceTasksCovered: 1,
  } } satisfies { trace: DwsBuildTrace };
  let probeCount = 0;
  api.dwsBuildTrace.mockImplementation(() => Promise.resolve(++probeCount === 1 ? a : combined));
  const view = render(<BuildTracePanel {...props} devProjectId="dev-a" />);
  await screen.findByRole("button", { name: "使用当前构建 build-A" });
  view.rerender(<BuildTracePanel {...props} devProjectId="dev-b" />);
  expect(await screen.findByRole("button", { name: "选择构建 build-B（仓库-b）" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "选择构建 build-A（仓库-a）" }));
  fireEvent.click(screen.getByRole("button", { name: "打开构建日志" }));
  expect(api.dwsRevealPath).toHaveBeenLastCalledWith(a.trace.builds[0].logPath);
  fireEvent.click(screen.getByRole("button", { name: "使用当前构建 build-A" }));
  expect(screen.getByLabelText("构建 buildId")).toHaveProperty("value", "build-A");
  // 工作空间目录而非开发仓库根的修改不改变当前后端台账来源；不得无谓丢掉合法草稿。
  view.rerender(<BuildTracePanel {...props} devProjectId="dev-b" rootPath="D:/new-workspace-folder" />);
  expect(screen.getByLabelText("构建 buildId")).toHaveProperty("value", "build-A");
  expect(api.dwsBuildTrace).toHaveBeenCalledTimes(2);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存关联" })); });
  expect(api.dwsTaskLinkSave).toHaveBeenCalledWith({ projectId: "p", taskId: null, devProjectId: "dev-a", buildId: "build-A", note: null });
});

it("成功、失败和无匹配筛选同步历史、流水线、详情与关联目标", async () => {
  render(<BuildTracePanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "成功 1" }));
  expect(screen.getByRole("list", { name: "构建历史列表" }).textContent).toContain("qa-ok");
  fireEvent.click(screen.getByRole("button", { name: "使用当前构建 qa-ok" }));
  fireEvent.click(screen.getByRole("button", { name: "失败 1" }));
  expect(screen.getByLabelText("构建 buildId")).toHaveProperty("value", "");
  expect(screen.getByRole("region", { name: "构建流水线" }).textContent).toContain("qa-bad");
  const details = screen.getByRole("region", { name: "构建详情" });
  expect(details.textContent).toContain("qa-bad");
  expect(within(details).getByText("1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "进行中 0" }));
  expect(details.textContent).not.toContain("qa-bad");
  expect(screen.queryByRole("button", { name: /使用当前构建/ })).toBeNull();
});

it("从记录带入同名任务，换任务后清除原记录，只提交明确选择的组合", async () => {
  render(<BuildTracePanel {...props} />);
  const picker = await screen.findByRole("combobox", { name: "验收记录" });
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: /review-1/ }));
  const tasks = screen.getByRole("combobox", { name: "关联任务" });
  expect(tasks.textContent).toContain("#t1");
  fireEvent.click(tasks);
  fireEvent.click(await screen.findByRole("option", { name: /#t2/ }));
  expect(picker.textContent).not.toContain("review-1");
  fireEvent.click(picker);
  expect(screen.queryByRole("option", { name: /review-1/ })).toBeNull();
  fireEvent.click(await screen.findByRole("option", { name: /review-2/ }));
  expect(api.dwsTaskLinkSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
  expect(api.dwsTaskLinkSave).toHaveBeenCalledWith({
    projectId: "p", taskId: "t2", buildId: null, acceptanceRecordId: "review-2", note: null,
  });
});

it.each([".", "..", "v1.2.", "x".repeat(129)])("阻止不可作为合法构建号保存的输入 %s", async (buildId) => {
  render(<BuildTracePanel {...props} />);
  const input = await screen.findByLabelText("构建 buildId");
  fireEvent.change(input, { target: { value: buildId } });
  fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
  expect(api.dwsTaskLinkSave).not.toHaveBeenCalled();
  expect(screen.getByText(/构建编号必须为 1–128 个 ASCII 字符/)).toBeTruthy();
  expect(input).toHaveProperty("value", buildId);
});

it("带点版本构建号可按真实来源仓库保存", async () => {
  const dotted = { ...build, id: "v1.2.3" };
  api.dwsBuildTrace.mockResolvedValue({ trace: {
    ...trace, builds: [dotted], sources: [{ repoRoot: "a", devProjectId: "dev-a", available: true }],
  } });
  render(<BuildTracePanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "使用当前构建 v1.2.3" }));
  fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
  expect(api.dwsTaskLinkSave).toHaveBeenCalledWith({ projectId: "p", taskId: null, devProjectId: "dev-a", buildId: "v1.2.3", note: null });
});

it("允许 128 字符的构建编号，仅限制新保存，不截断输入", async () => {
  const buildId = "a".repeat(128);
  render(<BuildTracePanel {...props} />);
  fireEvent.change(await screen.findByLabelText("构建 buildId"), { target: { value: buildId } });
  fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
  expect(api.dwsTaskLinkSave).toHaveBeenCalledWith({ projectId: "p", taskId: null, buildId, note: null });
});

it("跨仓库重号或任务不匹配的关联不产生通过结论", () => {
  const link = { taskId: "t1", buildId: "qa-ok", acceptanceRecordId: record.id };
  for (const [builds, taskId] of [[[build, { ...build, repoRoot: "b" }], "t1"], [[build], "t2"]] as const) {
    const data = summarizeBuilds({ ...trace, builds, links: [{ ...link, taskId }],
      acceptanceRecords: [{ ...record, verdict: "pass" }] } as unknown as DwsBuildTrace);
    expect(data.latest).toBeNull();
    expect(data.acceptanceLabel(data.builds[0])).toBe(builds.length > 1 ? "编号重复，验收未确认" : "待核对");
  }
  expect(buildGroup({ ...build, exitCode: 2 })).toBe("conflict");
});

it("同号构建使用当前行的仓库和已核对记录，切换仓库后不沿用前一条验收", async () => {
  api.dwsBuildTrace.mockResolvedValue({ trace: {
    ...trace, builds: [build, { ...build, repoName: "仓库乙", repoRoot: "b" }],
    sources: ["a", "b"].map((repoRoot) => ({ repoRoot, devProjectId: "dev-" + repoRoot, available: true })),
  } });
  render(<BuildTracePanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "选择构建 qa-ok（仓库甲）" }));
  const picker = screen.getByRole("combobox", { name: "验收记录" });
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: /review-1/ }));
  fireEvent.click(screen.getByRole("button", { name: "选择构建 qa-ok（仓库乙）" }));
  expect(picker.textContent).not.toContain("review-1");
  fireEvent.click(screen.getByRole("button", { name: "使用当前构建 qa-ok" }));
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: /review-1/ }));
  expect(api.dwsTaskLinkSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
  expect(api.dwsTaskLinkSave).toHaveBeenCalledWith({
    projectId: "p", taskId: "t1", devProjectId: "dev-b", buildId: "qa-ok", acceptanceRecordId: "review-1", note: null,
  });
});

it.each([6, 1, 0])("按项目任务计算完成数，并按台账可用性给出下一步，共 %i 项", async (count) => {
  api.projectHubGetProject.mockResolvedValue({
    project: { id: "p", name: "项目" }, planId: "plan", phases: [], deliverables: [], features: [], risks: [],
    tasks: Array.from({ length: count }, (_, i) => ({ status: i ? "pending" : "completed" })),
  });
  if (!count) api.dwsBuildTrace.mockResolvedValueOnce({ trace: { ...trace, ledgerAvailable: false, builds: [] } });
  const onCreateItem = vi.fn();
  render(<OverviewPanel {...({ ...props, project: {}, items: [], links: [], devStatus: "idle", loadStatus: "ready",
    onCreateItem } as unknown as DevPageProps)} />);
  await screen.findByText(`${count ? 1 : 0} / ${count} 完成`);
  expect(screen.queryByText("Git 工作区无警告")).toBeNull();
  expect(screen.getByText(count ? "复核 1 个待人工验收构建" : "构建台账不可用")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "新建开发事项" }));
  expect(onCreateItem).toHaveBeenCalledOnce();
});

it("概览把研发计划与构建验收接到研发管理的对应视图", async () => {
  api.projectHubGetProject.mockResolvedValue({
    project: { id: "p", name: "项目" }, planId: null, phases: [], deliverables: [], features: [], risks: [],
    tasks: [],
  });
  const onOpenManagementView = vi.fn();
  render(<OverviewPanel {...({ ...props, project: {}, items: [], links: [], devStatus: "idle", loadStatus: "ready",
    onOpenManagementView } as unknown as DevPageProps)} />);
  await screen.findByText(/当前项目没有活动计划/);

  for (const label of ["目标与计划", "工作项", "质量与验收", "版本与发布"]) {
    fireEvent.click(screen.getByRole("button", { name: label }));
  }
  expect(onOpenManagementView.mock.calls.map(([view]) => view))
    .toEqual(["plan", "workItems", "quality", "releases"]);

  fireEvent.click(screen.getByRole("button", { name: "核对功能验收" }));
  fireEvent.click(screen.getByRole("button", { name: "登记版本发布" }));
  expect(onOpenManagementView.mock.calls.slice(-2).map(([view]) => view)).toEqual(["quality", "releases"]);
});

it("未关联开发仓库时不探测 Git，直接提示关联而不是正在读取仓库状态", async () => {
  api.projectHubGetProject.mockResolvedValue({
    project: { id: "p", name: "项目" }, planId: null, phases: [], deliverables: [], features: [], risks: [],
    tasks: [],
  });
  render(<OverviewPanel {...({
    ...props, project: {}, items: [], links: [], devProject: null, devStatus: "ready", loadStatus: "ready",
  } as unknown as DevPageProps)} />);

  await screen.findByText("关联开发仓库");
  expect(api.dwsGitRiskProbe).not.toHaveBeenCalled();
  expect(screen.queryByText("正在读取仓库状态")).toBeNull();
  expect(screen.queryByText("仓库状态未完整读取")).toBeNull();
  expect(screen.getByText(/未关联开发仓库/)).toBeTruthy();
  expect(screen.getByText(/只读检查项目工作目录/)).toBeTruthy();
  expect(screen.queryByText("关联后可检查 Git 风险")).toBeNull();
});

it("概览首帧就显示各卡片加载态，不先闪空态或未找到文案", () => {
  const pending = new Promise(() => undefined);
  api.projectHubGetProject.mockReturnValue(pending);
  api.dwsBuildTrace.mockReturnValue(pending);
  api.dwsGitRiskProbe.mockReturnValue(pending);
  api.dwsTaskHandoff.mockReturnValue(pending);
  const devProject = {
    id: "dp-1", name: "仓库", rootPath: "D:/repo", note: "", exists: true, createdAt: "", updatedAt: "",
  };
  render(<OverviewPanel {...({
    ...props, project: { devProjectId: "dp-1" }, items: [], devStatus: "ready", loadStatus: "ready", devProject,
    links: [{ projectId: "p", taskId: "t1", title: "任务", status: "open", priority: 1, dueAt: null, createdAt: "" }],
  } as unknown as DevPageProps)} />);

  expect(screen.getByText("正在读取项目计划…")).toBeTruthy();
  expect(screen.getByText("正在解析集成台账…")).toBeTruthy();
  expect(screen.getByText("正在读取接续记录…")).toBeTruthy();
  expect(screen.getByText("正在读取仓库状态")).toBeTruthy();
  expect(screen.queryByText("未读取到项目快照；不会用开发事项或关联任务推算计划阶段。")).toBeNull();
  expect(screen.queryByText("暂无接续记录。")).toBeNull();
  expect(screen.queryByText("未完整读取")).toBeNull();
});
