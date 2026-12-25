/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import BuildTracePanel from "./BuildTracePanel";
import OverviewPanel from "./OverviewPanel";
import type { DevPageProps } from "./pageProps";
import type { DwsBuildTrace } from "./types";
import { buildGroup, summarizeBuilds } from "./buildSummary";

const api = vi.hoisted(() => ({
  dwsDevelopmentSummary: vi.fn(), dwsBuildTrace: vi.fn(), dwsGitRiskProbe: vi.fn(),
  dwsTaskLinkSave: vi.fn(), projectHubGetProject: vi.fn(),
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

beforeEach(() => {
  vi.clearAllMocks();
  api.dwsBuildTrace.mockResolvedValue({ trace });
  api.dwsGitRiskProbe.mockResolvedValue({ risk: { repos: [], risks: [] } });
  api.dwsDevelopmentSummary.mockResolvedValue({ summary: {
    projectId: "p", tasks: ["t1", "t2"].map((taskId) => ({ taskId, title: "同名", linkOrigin: "plan" })),
  } });
  api.dwsTaskLinkSave.mockResolvedValue({});
});
afterEach(cleanup);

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
