// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkspaceProject } from "../../../../lib/bridge";
import type { WorkspaceProjectContext } from "../../../../workspace/workspaceProjectContextTypes";
import { getLifecycle, type Lifecycle } from "../lifecycle/api";
import GameOverview from "./GameOverview";

vi.mock("../lifecycle/api", async (load) => ({
  ...(await load<typeof import("../lifecycle/api")>()), getLifecycle: vi.fn(),
}));
vi.mock("./GameQualityOverview", () => ({ default: () => null }));

const project: WorkspaceProject = {
  id: "game-1", name: "潮汐", kind: "game", status: "active", rootPath: "", rootExists: false,
  devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0,
  taskLinkCount: 0, createdAt: "2026-12-06", updatedAt: "2026-12-06",
};
const snapshot: Lifecycle = {
  projectId: project.id, stage: "release", iteration: 2, revision: 9, readOnly: false,
  stages: [{ id: "release", label: "RC / 正式发行" }],
  gate: { nextStage: "release", ready: false, reviewLabel: "批准发布候选", requirements: [] },
  evidence: [], activity: [],
};
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("制作事项的可访问描述包含状态与可见阶段，不重复标题中的阶段", async () => {
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot);
  const ctx = {
    items: [
      { id: "combat", title: "战斗手感", stage: "原型", status: "blocked", sortOrder: 0 },
      { id: "level", title: "原型：关卡布局", stage: "原型", status: "doing", sortOrder: 1 },
    ],
    links: [], itemsStatus: "ready", linksStatus: "ready", reload: vi.fn(),
  } as unknown as WorkspaceProjectContext;
  render(<GameOverview project={project} ctx={ctx} onSwitchModule={vi.fn()} onOpenItem={vi.fn()} onOpenDevWorkbench={vi.fn()} />);
  await screen.findByRole("heading", { name: "RC / 正式发行" });

  expect(screen.getByRole("button", { name: "打开制作事项：战斗手感", description: "受阻 原型" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "打开制作事项：原型：关卡布局", description: "进行中" })).toBeTruthy();
});

it("预发评审仍在同一阶段，刷新失败时保留并标明最近一次成功结果", async () => {
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error("读取超时"));
  const ctx = { items: [], links: [], itemsStatus: "ready", linksStatus: "ready", reload: vi.fn() } as unknown as WorkspaceProjectContext;
  const navigate = vi.fn();
  render(<GameOverview project={project} ctx={ctx} onSwitchModule={navigate} onOpenItem={vi.fn()} onOpenDevWorkbench={vi.fn()} />);
  expect(await screen.findByText("批准发布候选")).toBeTruthy();
  expect(screen.queryByText("下一阶段")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看研发生命周期" }));
  expect(navigate).toHaveBeenCalledWith("gameLifecycle");
  fireEvent.click(screen.getByRole("button", { name: "刷新概览" }));
  expect(ctx.reload).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("仍显示上次读取的阶段"));
  expect(screen.getByRole("heading", { name: "RC / 正式发行" })).toBeTruthy();
});

const projectB: WorkspaceProject = { ...project, id: "game-2", name: "山海" };
const snapshotB: Lifecycle = {
  ...snapshot, projectId: projectB.id, stage: "prototype",
  stages: [{ id: "prototype", label: "山海原型阶段" }],
  gate: { ...snapshot.gate, nextStage: null },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function view(target: WorkspaceProject) {
  const ctx = { items: [], links: [], itemsStatus: "ready", linksStatus: "ready", reload: vi.fn() } as unknown as WorkspaceProjectContext;
  return <GameOverview project={target} ctx={ctx} onSwitchModule={vi.fn()} onOpenItem={vi.fn()} onOpenDevWorkbench={vi.fn()} />;
}

it("切换到 B 时立即隔离 A 的成功结果；B 首次失败仍不回显 A", async () => {
  const pendingB = deferred<Lifecycle>();
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot).mockReturnValueOnce(pendingB.promise);
  const { rerender } = render(view(project));
  await screen.findByRole("heading", { name: "RC / 正式发行" });
  rerender(view(projectB));
  expect(screen.queryByRole("heading", { name: "RC / 正式发行" })).toBeNull();
  expect(screen.getByText("正在读取研发阶段…")).toBeTruthy();
  await act(async () => { pendingB.reject(new Error("B 读取超时")); });
  expect(screen.getByRole("alert").textContent).toContain("阶段读取失败");
  expect(screen.getByRole("alert").textContent).not.toContain("上次");
  expect(screen.queryByRole("heading", { name: "RC / 正式发行" })).toBeNull();
});

it("B 已成功后，A 迟到的请求不得覆盖 B", async () => {
  const pendingA = deferred<Lifecycle>();
  vi.mocked(getLifecycle).mockReturnValueOnce(pendingA.promise).mockResolvedValueOnce(snapshotB);
  const { rerender } = render(view(project));
  rerender(view(projectB));
  await screen.findByRole("heading", { name: "山海原型阶段" });
  await act(async () => { pendingA.resolve(snapshot); });
  expect(screen.getByRole("heading", { name: "山海原型阶段" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "RC / 正式发行" })).toBeNull();
});

it("请求 B 但结果标记为 A 时拒绝使用该数据", async () => {
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot);
  render(view(projectB));
  expect((await screen.findByRole("alert")).textContent).toContain("研发阶段数据与当前项目不匹配");
  expect(screen.queryByRole("heading", { name: "RC / 正式发行" })).toBeNull();
});

it("同项目连续刷新时只采纳最新请求，旧失败与旧成功均忽略", async () => {
  const early = deferred<Lifecycle>();
  const middle = deferred<Lifecycle>();
  const latest = deferred<Lifecycle>();
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot).mockReturnValueOnce(early.promise)
    .mockReturnValueOnce(middle.promise).mockReturnValueOnce(latest.promise);
  render(view(project));
  await screen.findByRole("heading", { name: "RC / 正式发行" });
  const refresh = screen.getByRole("button", { name: "刷新概览" });
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  expect(screen.getByRole("heading", { name: "RC / 正式发行" })).toBeTruthy();
  expect(screen.getByText("正在刷新研发阶段…")).toBeTruthy();
  const updated = { ...snapshotB, projectId: project.id };
  await act(async () => { latest.resolve(updated); });
  await act(async () => { middle.reject(new Error("过期失败")); early.resolve(snapshot); });
  expect(screen.getByRole("heading", { name: "山海原型阶段" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "RC / 正式发行" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
