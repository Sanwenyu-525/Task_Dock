// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AgentsPanel from "./AgentsPanel";
import GitRiskPanel from "./GitRiskPanel";

const api = vi.hoisted(() => ({
  dwsGitRiskProbe: vi.fn(),
  dwsDevelopmentSummary: vi.fn(),
  dwsTaskHandoff: vi.fn(),
}));
vi.mock("./ipc", () => api);
// 使用非受控输入检查搜索期间两个编辑器的挂载和草稿，表单本身在 devwork 中单测。
vi.mock("../../../components/devwork/DevHandoffSection", () => ({
  default: ({ taskId }: { taskId: string }) => <input aria-label={`交接包 ${taskId}`} />,
}));
vi.mock("../../../components/devwork/DevAcceptanceSection", () => ({
  default: ({ taskId }: { taskId: string }) => <input aria-label={`验收 ${taskId}`} />,
}));

const panel = {
  projectId: "p", projectName: "项目", kind: "development" as const, archived: false,
  rootPath: null, rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn(),
};
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("仓库探测结果", () => {
  it.each([
    ["not_a_repo", true, 0, true],
    ["git_unavailable", true, null, true],
    ["path_missing", false, 0, true],
    ["ok", true, null, true],
    ["ok", true, 0, false],
  ])("不可读时不推断工作区干净 (%s, exists=%s, dirtyCount=%s, known=%s)", async (status, exists, dirtyCount, known) => {
    api.dwsGitRiskProbe.mockResolvedValue({ risk: {
      repos: [{ name: "项目目录", exists, git: { status, dirtyCount }, changedFilesKnown: known,
        changedFiles: [], risks: [], truncated: false }],
      risks: [], persisted: true, history: [],
    } });
    render(<GitRiskPanel {...panel} />);
    await screen.findByText("改动文件（未读取）");
    expect(screen.queryByText(/0 个文件|当前没有未提交改动|已暂存 0|未暂存 0|未跟踪 0|没有高危命中/)).toBeNull();
  });

  it("已确认的空清单可以报告零改动，未接入功能不提供运行入口", async () => {
    api.dwsGitRiskProbe.mockResolvedValue({ risk: {
      repos: [{ name: "仓库", exists: true, git: { status: "ok", dirtyCount: 0 }, changedFilesKnown: true,
        changedFiles: [], risks: [], truncated: false }],
      risks: [], persisted: true, history: [],
    } });
    render(<GitRiskPanel {...panel} />);
    await screen.findByText("当前没有未提交改动。");
    expect(screen.getByText("0 个文件")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /提交历史|运行/ })).toBeNull();
  });

  it("只有一个仓库关联入口，连续空快照合并且不跨过有效记录", async () => {
    const onLinkDevProject = vi.fn();
    api.dwsGitRiskProbe.mockResolvedValue({ risk: {
      repos: [], risks: [], persisted: true,
      history: [0, 0, 1, 0, 0].map((repoCount, index) => ({
        id: String(index), probedAt: "2026-12-10T09:00:00Z", repoCount,
        gitStatus: repoCount ? "ok" : "unknown", branch: repoCount ? "main" : null, dirtyCount: null,
      })),
    } });
    render(<GitRiskPanel {...panel} onLinkDevProject={onLinkDevProject} />);
    const history = within(await screen.findByRole("region", { name: "探测记录" }));
    expect(history.getAllByText("未关联仓库")).toHaveLength(2);
    expect(within(history.getByText("main").closest("li")!).getByText(/收录仓库 1 个/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /设置/ }));
    expect(onLinkDevProject).toHaveBeenCalledTimes(1);
    expect(panel.switchModule).not.toHaveBeenCalled();
  });
});

it("搜索排除所选协作任务时暂停原任务操作，清空后恢复两个草稿", async () => {
  const tasks = ["t1", "t2"].map(taskId => ({ taskId, title: "同名任务", linkOrigin: "manual", status: "pending" }));
  api.dwsDevelopmentSummary.mockResolvedValue({ summary: { projectId: "p", kind: "development", archived: false, tasks } });
  api.dwsTaskHandoff.mockResolvedValue({ handoff: { packs: [], agentCandidates: [], acceptanceRecords: [] } });
  render(<AgentsPanel {...panel} />);
  const search = await screen.findByRole("searchbox", { name: "搜索协作任务" });
  const list = within(screen.getByRole("region", { name: "关联任务清单" }));
  expect(list.getByRole("button", { name: "同名任务 · t1" }).getAttribute("aria-pressed")).toBe("true");
  expect(list.getByRole("button", { name: "同名任务 · t2" })).toBeTruthy();
  expect(screen.getByText(/本页所选协作任务「同名任务 · t1」/)).toBeTruthy();
  for (const name of ["交接包 t1", "验收 t1"]) {
    fireEvent.change(screen.getByRole("textbox", { name }), { target: { value: name + "草稿" } });
  }
  for (const value of ["t2", "无匹配"]) {
    fireEvent.change(search, { target: { value } });
    expect(screen.getByRole("button", { name: /执行交接/ })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("textbox", { name: /t1/ })).toBeNull();
    expect(screen.getByText(/「同名任务 · t1」的交接和验收已暂停/)).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
  for (const name of ["交接包 t1", "验收 t1"]) {
    expect(screen.getByRole("textbox", { name })).toHaveProperty("value", name + "草稿");
  }
});

it("最近协作动态可以跳出搜索范围，交接动作跟随明确选择的同名任务", async () => {
  const tasks = ["t1", "t2"].map(taskId => ({ taskId, title: "验收", linkOrigin: "manual", status: "pending" }));
  api.dwsDevelopmentSummary.mockResolvedValue({ summary: { projectId: "p", kind: "development", archived: false, tasks } });
  api.dwsTaskHandoff.mockImplementation(async (_projectId: string, taskId: string) => ({ handoff: {
    taskId, agentCandidates: [], acceptanceRecords: [],
    packs: [{ id: "pack-" + taskId, title: "核对报告", version: 1, createdAt: "2026-12-10T09:00:00Z", contentMd: taskId }],
  } }));
  render(<AgentsPanel {...panel} />);
  const search = await screen.findByRole("searchbox", { name: "搜索协作任务" });
  fireEvent.change(search, { target: { value: "t1" } });
  const events = within(await screen.findByRole("list", { name: "动态列表" }));
  fireEvent.click(events.getByRole("button", { name: "验收 · t2 · 核对报告" }));
  expect(search).toHaveProperty("value", "");
  expect(screen.getByRole("textbox", { name: "交接包 t2" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "验收 t2" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /执行交接/ })).toHaveProperty("disabled", false);
});
