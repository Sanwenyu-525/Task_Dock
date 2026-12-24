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
vi.mock("../GameContentDialog", () => ({
  default: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-modal="true" aria-label="游戏内容对象">内容对象弹窗</div> : null),
}));

const project: WorkspaceProject = {
  id: "game-1", name: "示例游戏", kind: "game", status: "active", rootPath: "", rootExists: false,
  devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0,
  taskLinkCount: 0, createdAt: "2026-12-06", updatedAt: "2026-12-06",
};
const snapshot: Lifecycle = {
  projectId: project.id, stage: "release", iteration: 2, revision: 9, readOnly: false,
  stages: [{ id: "release", label: "RC / 正式发行" }],
  gate: {
    nextStage: "release",
    ready: false,
    reviewLabel: "批准发布候选",
    requirements: [
      {
        kind: "workspace_item", label: "待补齐事项 A", met: false, reason: "设计依据待补充",
        evidenceIds: [], blockers: [{ id: "item-1", objectId: "", objectTitle: "对象 A", title: "待补齐事项 A", severity: "P1" }],
      },
      { kind: "design_version", label: "已满足事项 B", met: true, reason: "", evidenceIds: [], blockers: [] },
    ],
  },
  evidence: [], activity: [],
};
afterEach(() => { cleanup(); vi.resetAllMocks(); });

function baseCtx(overrides: Partial<WorkspaceProjectContext> = {}): WorkspaceProjectContext {
  return {
    items: [], links: [], itemsStatus: "ready", linksStatus: "ready", reload: vi.fn(),
    ...overrides,
  } as unknown as WorkspaceProjectContext;
}

function heroHeading(name: string) {
  return screen.getByRole("heading", { name, level: 2 });
}

it("驾驶舱展示当前阶段、门禁分数与待补齐要求，待补齐阻塞项可打开事项", async () => {
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot);
  const onOpenItem = vi.fn();
  render(<GameOverview project={project} ctx={baseCtx()} onSwitchModule={vi.fn()} onOpenItem={onOpenItem} onOpenDevWorkbench={vi.fn()} />);

  expect(await screen.findByRole("heading", { name: "RC / 正式发行", level: 2 })).toBeTruthy();
  expect(screen.getByText("当前研发阶段")).toBeTruthy();
  expect(screen.getByText("第 2 轮")).toBeTruthy();
  expect(screen.getByText("下一阶段")).toBeTruthy();
  expect(screen.getByText("评审：批准发布候选")).toBeTruthy();
  expect(withinText(document.querySelector(".gate-fraction")!, "1 / 2")).toBeTruthy();
  expect(screen.getByText("还有 1 项待补齐，全部满足后可申请阶段评审")).toBeTruthy();

  const pendingRow = screen.getByRole("button", { name: /待补齐事项 A/ });
  expect(withinText(pendingRow, "设计依据待补充")).toBeTruthy();
  fireEvent.click(pendingRow);
  expect(onOpenItem).toHaveBeenCalledWith("item-1");
});

it("预发评审仍在同一阶段，刷新失败时保留并标明最近一次成功结果", async () => {
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error("读取超时"));
  const ctx = baseCtx();
  const navigate = vi.fn();
  render(<GameOverview project={project} ctx={ctx} onSwitchModule={navigate} onOpenItem={vi.fn()} onOpenDevWorkbench={vi.fn()} />);
  expect(await screen.findByText("评审：批准发布候选")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "查看研发阶段" }));
  expect(navigate).toHaveBeenCalledWith("gameLifecycle");
  fireEvent.click(screen.getByRole("button", { name: "刷新概览" }));
  expect(ctx.reload).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("仍显示上次读取的阶段"));
  expect(heroHeading("RC / 正式发行")).toBeTruthy();
});

const projectB: WorkspaceProject = { ...project, id: "game-2", name: "示例游戏 B" };
const snapshotB: Lifecycle = {
  ...snapshot, projectId: projectB.id, stage: "prototype",
  stages: [{ id: "prototype", label: "山海原型阶段" }],
  gate: { ...snapshot.gate, nextStage: null, requirements: [] },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function view(target: WorkspaceProject) {
  return <GameOverview project={target} ctx={baseCtx()} onSwitchModule={vi.fn()} onOpenItem={vi.fn()} onOpenDevWorkbench={vi.fn()} />;
}

it("切换到 B 时立即隔离 A 的成功结果；B 首次失败仍不回显 A", async () => {
  const pendingB = deferred<Lifecycle>();
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot).mockReturnValueOnce(pendingB.promise);
  const { rerender } = render(view(project));
  await screen.findByRole("heading", { name: "RC / 正式发行", level: 2 });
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
  await screen.findByRole("heading", { name: "山海原型阶段", level: 2 });
  await act(async () => { pendingA.resolve(snapshot); });
  expect(screen.getByRole("heading", { name: "山海原型阶段", level: 2 })).toBeTruthy();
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
  await screen.findByRole("heading", { name: "RC / 正式发行", level: 2 });
  const refresh = screen.getByRole("button", { name: "刷新概览" });
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  expect(heroHeading("RC / 正式发行")).toBeTruthy();
  expect(screen.getByText("正在刷新研发阶段…")).toBeTruthy();
  const updated = { ...snapshotB, projectId: project.id };
  await act(async () => { latest.resolve(updated); });
  await act(async () => { middle.reject(new Error("过期失败")); early.resolve(snapshot); });
  expect(screen.getByRole("heading", { name: "山海原型阶段", level: 2 })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "RC / 正式发行" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("阶段轨道节点弹出气泡，Esc 与点击外部关闭，气泡内跳转研发阶段", async () => {
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot);
  const navigate = vi.fn();
  render(<GameOverview project={project} ctx={baseCtx()} onSwitchModule={navigate} onOpenItem={vi.fn()} onOpenDevWorkbench={vi.fn()} />);
  await screen.findByRole("heading", { name: "RC / 正式发行", level: 2 });

  const node = screen.getByRole("button", { name: "RC / 正式发行，当前阶段" });
  fireEvent.click(node);
  const pop = await screen.findByRole("dialog", { name: "研发阶段信息" });
  expect(withinText(pop, "当前阶段")).toBeTruthy();
  expect(withinText(pop, "01 / 1")).toBeTruthy();
  expect(withinText(pop, "阶段证据 0 项 · 活动记录 0 条")).toBeTruthy();

  fireEvent.click(withinTextNode(pop, "查看研发阶段")!);
  expect(navigate).toHaveBeenCalledWith("gameLifecycle");

  fireEvent.keyDown(pop, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "研发阶段信息" })).toBeNull();

  fireEvent.click(node);
  await screen.findByRole("dialog", { name: "研发阶段信息" });
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole("dialog", { name: "研发阶段信息" })).toBeNull();
});

it("快捷栏：游戏内容对象打开既有弹窗，关联任务跳转 links", async () => {
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot);
  const navigate = vi.fn();
  const ctx = baseCtx({
    links: [
      { projectId: project.id, taskId: "t1", title: "任务一", status: "completed", priority: 0, dueAt: null, createdAt: "2026-12-06T00:00:00Z" },
      { projectId: project.id, taskId: "t2", title: "任务二", status: "open", priority: 0, dueAt: null, createdAt: "2026-12-06T00:00:00Z" },
    ],
    linksStatus: "ready",
  });
  render(<GameOverview project={project} ctx={ctx} onSwitchModule={navigate} onOpenItem={vi.fn()} onOpenDevWorkbench={vi.fn()} />);
  await screen.findByRole("heading", { name: "RC / 正式发行", level: 2 });

  expect(screen.getByText("已完成 1 / 2 · 1 项仍在推进")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "查看关联任务" }));
  expect(navigate).toHaveBeenCalledWith("links");

  fireEvent.click(screen.getByRole("button", { name: "游戏内容对象" }));
  expect(await screen.findByRole("dialog", { name: "游戏内容对象" })).toBeTruthy();
});

function withinText(node: HTMLElement, text: string): boolean {
  return node.textContent?.includes(text) ?? false;
}

function withinTextNode(node: HTMLElement, text: string): HTMLElement | null {
  return Array.from(node.querySelectorAll("button")).find((button) => button.textContent?.includes(text)) ?? null;
}
