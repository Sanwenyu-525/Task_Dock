/**
 * @vitest-environment jsdom
 */
//! 四个胶囊面板的行为测试（真实 store + mock 后端命令）。
//!
//! 覆盖验收要求里的关键项：
//! - 任务完成：成功后有明确反馈并移出列表；失败必须回滚，不能伪装成已完成；
//! - 任务筛选：只对已取回的真实列表做本地过滤（今日 / 逾期 / 日程）；
//! - Agent：状态标签带文字、会话数与运行数来自快照；打开会话调用真实命令；
//! - 剪贴板：类型筛选、单项复制调用真实命令，且复制**不改变列表顺序**；
//! - 应用：搜索是真实过滤；启动失败如实显示后端 reason，不显示「已启动」。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";

const listTasks = vi.fn();
const toggleTask = vi.fn();
const undoTaskCompletion = vi.fn();
const taskStats = vi.fn();
const fetchTask = vi.fn();
const createFromQuickAdd = vi.fn();
const parseQuickAdd = vi.fn();
const clipboardView = vi.fn();
const clipboardGroup = vi.fn();
const clipboardCopyItem = vi.fn();
const clipboardCopyGroupRich = vi.fn();
const clipboardStatus = vi.fn();
const quickCaptureList = vi.fn();
const quickCaptureState = vi.fn();
const openAgentSession = vi.fn();
const agentSnapshot = vi.fn();
const navListTargets = vi.fn();
const navNavigate = vi.fn();
const navDeleteTarget = vi.fn();
const navAllTaskLinks = vi.fn();
const navBrowserGroupsList = vi.fn();
// 形态收敛（2026-11-14）：完整功能动作直达唯一工作台。mock 记录导航目标，
// 各用例按新契约断言「直达工作台」，不再断言主窗 tab/一次性意图。
const openWorkbench = vi.fn();

vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...a: unknown[]) => openWorkbench(...a),
  openWorkbenchHome: () => openWorkbench({ tab: "home", projectId: null }),
}));

const workbenchOk = async () => ({
  ok: true,
  pending: false,
  status: "succeeded" as const,
  error: null,
  requestId: 1,
  created: false,
  settled: Promise.resolve({
    ok: true,
    pending: false,
    status: "succeeded" as const,
    error: null,
    requestId: 1,
    created: false,
    settled: Promise.resolve(null) as unknown as Promise<never>,
  }),
});

vi.mock("../../lib/bridge", () => ({
  onClipboardChanged: async () => () => {},
  listTasks: (...a: unknown[]) => listTasks(...a),
  undoTaskCompletion: (...a: unknown[]) => undoTaskCompletion(...a),
  toggleTask: (...a: unknown[]) => toggleTask(...a),
  taskStats: (...a: unknown[]) => taskStats(...a),
  fetchTask: (...a: unknown[]) => fetchTask(...a),
  createFromQuickAdd: (...a: unknown[]) => createFromQuickAdd(...a),
  parseQuickAdd: (...a: unknown[]) => parseQuickAdd(...a),
  createTask: vi.fn(),
  updateTask: vi.fn(),
  deleteTask: vi.fn(),
  clipboardView: (...a: unknown[]) => clipboardView(...a),
  clipboardGroup: (...a: unknown[]) => clipboardGroup(...a),
  clipboardCopyItem: (...a: unknown[]) => clipboardCopyItem(...a),
  clipboardCopyGroupRich: (...a: unknown[]) => clipboardCopyGroupRich(...a),
  clipboardStatus: (...a: unknown[]) => clipboardStatus(...a),
  quickCaptureList: (...a: unknown[]) => quickCaptureList(...a),
  quickCaptureState: (...a: unknown[]) => quickCaptureState(...a),
  quickCaptureMarkHandled: vi.fn(),
  quickCaptureDelete: vi.fn(),
  quickCaptureConvertToTask: vi.fn(),
  clipboardThumb: async () => null,
  clipboardImage: async () => null,
  openAgentSession: (...a: unknown[]) => openAgentSession(...a),
  agentSnapshot: (...a: unknown[]) => agentSnapshot(...a),
  getUserPreferences: async () => ({
    version: 1,
    locale: null,
    widgets: null,
    app_grid_order: null,
    warnings: [],
    apply_restore: false,
    restore_id: null,
  }),
  setUserPreferences: async () => ({
    version: 1,
    locale: null,
    widgets: null,
    app_grid_order: null,
    warnings: [],
    apply_restore: false,
    restore_id: null,
  }),
  applyMode: async () => undefined,
}));

vi.mock("../../lib/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/navigation")>();
  return {
    ...actual,
    navNavigate: (...a: unknown[]) => navNavigate(...a),
    navListTargets: (...a: unknown[]) => navListTargets(...a),
    navDeleteTarget: (...a: unknown[]) => navDeleteTarget(...a),
    navAllTaskLinks: (...a: unknown[]) => navAllTaskLinks(...a),
    navBrowserGroupsList: (...a: unknown[]) => navBrowserGroupsList(...a),
    // AppIcon 统一请求真实图标；胶囊测试只关心名称/启动，图标直接回退字母
    navAppIcon: async () => null,
  };
});

import TasksLite, { FILTER_STORAGE_KEY } from "./TasksLite";
import AgentsLite from "./AgentsLite";
import ClipboardLite from "./ClipboardLite";
import AppsLite from "./AppsLite";
import {
  APP_ADD_KEY,
  clearAppGridOrder,
  readAppGridOrder,
  writeAppGridOrder,
} from "../../lib/appGridOrder";
import { useTasksStore } from "../../store/useTasksStore";
import { useAgentsStore } from "../../store/useAgentsStore";
import { useClipboardStore } from "../../store/useClipboardStore";
import { useLifecycleStore } from "../../store/useLifecycleStore";
import { useCaptureStore } from "../../store/useCaptureStore";
import { useNavigationStore } from "../../store/useNavigationStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import type { AgentSnapshot, Task } from "../../lib/bridge";

//! 固定到「今天中午」的时间锚点：今日/逾期/日程断言不再受跑测时刻影响
//! （凌晨或深夜 +/- 1 小时会跨日，曾经导致用例在特定时段必失败）。
const ANCHOR = new Date();
ANCHOR.setHours(12, 0, 0, 0);
const now = ANCHOR.getTime();
const iso = (ms: number) => new Date(ms).toISOString();

const EMPTY_SNAPSHOT: AgentSnapshot = { sources: [], instances: [], sessions: [], runs: [] };

function task(id: string, title: string, due: number | null, extra: Partial<Task> = {}): Task {
  return {
    id,
    title,
    description: "",
    priority: 0,
    status: "pending",
    category: "",
    tags: [],
    due_at: due === null ? null : iso(due),
    remind_at: null,
    advance_minutes: 0,
    recurrence: null,
    created_at: iso(now - 60_000),
    updated_at: iso(now - 60_000),
    completed_at: null,
    linked_agents: 0,
    ...extra,
  };
}

beforeEach(() => {
  listTasks.mockReset();
  toggleTask.mockReset();
  undoTaskCompletion.mockReset();
  taskStats.mockReset();
  fetchTask.mockReset();
  createFromQuickAdd.mockReset();
  parseQuickAdd.mockReset();
  parseQuickAdd.mockImplementation(async (text: string) => ({
    title: text,
    due_at: null,
    recurrence: null,
    advance_minutes: null,
    matched: [],
    has_explicit_time: false,
    date_only: false,
  }));
  clipboardView.mockReset();
  clipboardGroup.mockReset();
  clipboardCopyItem.mockReset();
  clipboardCopyGroupRich.mockReset();
  clipboardStatus.mockReset();
  quickCaptureList.mockReset();
  quickCaptureState.mockReset();
  openAgentSession.mockReset();
  agentSnapshot.mockReset();
  agentSnapshot.mockResolvedValue(EMPTY_SNAPSHOT);
  navListTargets.mockReset();
  navNavigate.mockReset();
  navDeleteTarget.mockReset();
  navAllTaskLinks.mockReset();
  navAllTaskLinks.mockResolvedValue([]);
  navBrowserGroupsList.mockReset();
  navBrowserGroupsList.mockResolvedValue([]);
  openWorkbench.mockReset();
  openWorkbench.mockImplementation(workbenchOk);
  taskStats.mockResolvedValue({
    pending: 0,
    overdue: 0,
    due_today: 0,
    completed_today: 0,
    next_due_at: null,
  });
  clipboardStatus.mockResolvedValue({
    enabled: true,
    paused: false,
    monitoring: true,
    activeJob: null,
    platform: "windows",
    configError: null,
    configOrigin: null,
    captureAllowed: true,
  });
  useTasksStore.setState({
    stats: null,
    lite: null,
    liteScope: "all",
    liteTarget: "all",
    liteLoading: false,
    liteError: null,
  });
  useAgentsStore.setState({ snapshot: null, snapshotError: null });
  useClipboardStore.setState({
    lite: null,
    liteLoading: false,
    liteStatus: "loading",
    liteError: null,
    liteActive: false,
    monitor: "checking",
  });
  useCaptureStore.setState({
    items: [],
    filter: "inbox",
    loading: false,
    error: null,
    inboxCount: 0,
    inboxCountLoaded: false,
    lite: null,
    liteLoading: false,
    liteError: null,
  });
  useNavigationStore.setState({
    targets: [],
    targetsLoaded: false,
    targetsError: null,
    browserGroups: [],
    browserGroupsLoaded: false,
    browserGroupsError: null,
  });
  useSettingsStore.setState({ settings: null });
  clearAppGridOrder();
  // 任务分段/滚动位置记忆是跨会话的（localStorage）：每个用例从默认分段开始
  localStorage.removeItem(FILTER_STORAGE_KEY);
  localStorage.removeItem("taskdock.capsule.tasks.scroll.v1");
});

afterEach(() => {
  cleanup();
});

describe("任务面板", () => {
  const items = [
    task("t1", "整理产品周报", now + 3600_000, { category: "工作" }),
    task("t2", "参加项目同步会", now - 3600_000, { category: "会议" }),
    task("t3", "准备评审材料", null),
  ];

  it("完成后有反馈并移出列表", async () => {
    listTasks.mockResolvedValue(items);
    toggleTask.mockResolvedValue({ ...items[0], status: "completed" });
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    act(() => {
      screen.getByRole("button", { name: "完成「整理产品周报」" }).click();
    });
    await waitFor(() => expect(toggleTask).toHaveBeenCalledWith("t1"));
    // 视觉反馈先行：先进入勾选态，再移出
    await waitFor(() => expect(screen.queryByText("整理产品周报")).toBeNull(), { timeout: 2000 });
  });

  it("完成并移出后切到「已完成」仍能看到该任务", async () => {
    const completed = { ...items[0], status: "completed", completed_at: iso(now) };
    listTasks.mockImplementation(async (args: { status?: string }) =>
      args.status === "completed" ? [completed] : items,
    );
    toggleTask.mockResolvedValue(completed);
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    act(() => {
      screen.getByRole("button", { name: "完成「整理产品周报」" }).click();
    });
    await waitFor(() => expect(screen.queryByText("整理产品周报")).toBeNull(), { timeout: 2000 });

    act(() => screen.getByRole("tab", { name: "已完成" }).click());
    await screen.findByText("整理产品周报");
  });

  it("完成后的移出动画不跨分段：320ms 内切到「已完成」也不会隐藏刚完成项", async () => {
    const completed = { ...items[0], status: "completed", completed_at: iso(now) };
    listTasks.mockImplementation(async (args: { status?: string }) =>
      args.status === "completed" ? [completed] : items,
    );
    toggleTask.mockResolvedValue(completed);
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    act(() => {
      screen.getByRole("button", { name: "完成「整理产品周报」" }).click();
    });
    act(() => screen.getByRole("tab", { name: "已完成" }).click());
    await screen.findByText("整理产品周报");

    // 等过原分段 320ms 的移出定时器，新分段不应被它追加 hidden
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(screen.getByText("整理产品周报")).toBeTruthy();
  });

  it("完成失败必须回滚：任务仍在列表且给出失败提示", async () => {
    listTasks.mockResolvedValue(items);
    toggleTask.mockRejectedValue(new Error("db locked"));
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    act(() => {
      screen.getByRole("button", { name: "完成「整理产品周报」" }).click();
    });
    await screen.findByText("完成失败，已回滚");
    expect(screen.getByText("整理产品周报")).toBeTruthy();
    // 失败后重新拉真实状态，不是本地猜测
    expect(listTasks.mock.calls.length).toBeGreaterThan(1);
  });

  it("快速添加走真实命令并清空输入，任务立即出现在当前列表", async () => {
    listTasks.mockResolvedValue(items);
    createFromQuickAdd.mockResolvedValue(task("t7", "买牛奶", null));
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    const input = screen.getByLabelText("快速添加任务") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "买牛奶" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(createFromQuickAdd).toHaveBeenCalledWith("买牛奶", null, null, null),
    );
    await waitFor(() => expect(input.value).toBe(""));
    // 成功添加后 store 会刷新当前分段，界面不需要本地伪造条目
    expect(listTasks.mock.calls.length).toBeGreaterThan(1);
  });

  it("快速添加输入挂内嵌输入类，并且输入法组合中的 Enter 不触发新增", async () => {
    listTasks.mockResolvedValue(items);
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    const input = screen.getByLabelText("快速添加任务") as HTMLInputElement;
    expect(input.classList.contains("input-embedded")).toBe(true);
    fireEvent.change(input, { target: { value: "买牛奶" } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(createFromQuickAdd).not.toHaveBeenCalled();

    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(createFromQuickAdd).toHaveBeenCalledWith("买牛奶", null, null, null),
    );
  });

  it("点开任务标题显示基础详情，并可直接进入完整页编辑", async () => {
    const detailed = task("t1", "整理产品周报", now + 3600_000, {
      description: "补充评审意见",
      category: "工作",
      tags: ["周报", "评审"],
      remind_at: iso(now + 1800_000),
      recurrence: {
        id: "r1",
        freq: "weekly",
        interval: 1,
        by_weekday: [5],
        by_monthday: null,
        until: null,
        anchor: iso(now),
      },
    });
    listTasks.mockResolvedValue([detailed]);
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    fireEvent.click(screen.getByRole("button", { name: "查看「整理产品周报」详情" }));
    expect(await screen.findByText("补充评审意见")).toBeTruthy();
    expect(screen.getByText("截止")).toBeTruthy();
    expect(screen.getByText("提醒")).toBeTruthy();
    expect(screen.getByText("周报 · 评审")).toBeTruthy();
    expect(screen.getByRole("button", { name: "编辑「整理产品周报」" })).toBeTruthy();

    act(() => {
      screen.getByRole("button", { name: "编辑「整理产品周报」" }).click();
    });
    // 编辑意图随工作台导航事务提交（主窗不再承载完整页，改为打开唯一工作台）。
    await waitFor(() => expect(openWorkbench).toHaveBeenCalledTimes(1));
    expect(openWorkbench.mock.calls[0][0]).toEqual({ tab: "tasks", sub: "edit-task", taskId: "t1" });
  });

  it("分段筛选按范围读取必要结果：今日/日程/已完成各用自己的真实查询", async () => {
    const completed = task("t4", "整理依赖清单", null, {
      status: "completed",
      completed_at: iso(now - 120_000),
    });
    const todayTask = task("t5", "今天要交的周报", now + 3600_000);
    const scheduled = task("t6", "安排在下周的评审", now + 3 * 86400_000);
    const undated = task("t7", "没有截止日期的长期事项", null);
    listTasks.mockImplementation(async (args: { view?: string; status?: string }) => {
      if (args.view === "due_today") return [todayTask];
      if (args.view === "scheduled") return [scheduled];
      if (args.view === "undated") return [undated];
      if (args.status === "completed") return [completed];
      return items;
    });
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    // 初始「全部」= 最近创建的真实任务，limit 与面板展示量一致
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "all",
      status: "all",
      sort: "created",
      limit: 12,
    });

    const tabs = screen
      .getAllByRole("tab")
      .map((el) => el.querySelector(".cap-seg-label")?.textContent ?? el.textContent);
    expect(tabs).toEqual(["全部", "待办", "今日", "今日完成", "日程", "逾期", "长期待办", "已完成"]);

    act(() => screen.getByRole("tab", { name: "待办" }).click());
    await screen.findByText("整理产品周报");
    expect(screen.queryByText("整理依赖清单")).toBeNull();
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "all",
      status: "pending",
      sort: "due",
      limit: 12,
    });

    // 今日：后端 due_today 先过滤再 LIMIT，不在前 12 条 pending 里本地筛
    act(() => screen.getByRole("tab", { name: "今日" }).click());
    await screen.findByText("今天要交的周报");
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "due_today",
      status: "pending",
      sort: "due",
      limit: 12,
    });
    expect(screen.queryByText("参加项目同步会")).toBeNull();

    // 日程：due_at 非空的未完成项，sort=scheduled 让未来/未逾期排在逾期之前
    act(() => screen.getByRole("tab", { name: "日程" }).click());
    await screen.findByText("安排在下周的评审");
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "scheduled",
      status: "pending",
      sort: "scheduled",
      limit: 12,
    });

    // 长期待办：没有截止时间的未完成项（后端 view=undated），与「日程」互为镜像
    act(() => screen.getByRole("tab", { name: "长期待办" }).click());
    await screen.findByText("没有截止日期的长期事项");
    expect(screen.queryByText("安排在下周的评审")).toBeNull();
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "undated",
      status: "pending",
      sort: "due",
      limit: 12,
    });

    // 已完成独立查询：不会被「最近 12 条待办」截断成误判为空
    act(() => screen.getByRole("tab", { name: "已完成" }).click());
    await screen.findByText("整理依赖清单");
    expect(screen.queryByText("整理产品周报")).toBeNull();
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "all",
      status: "completed",
      sort: "completed",
      limit: 12,
    });

    act(() => screen.getByRole("tab", { name: "全部" }).click());
    await screen.findByText("准备评审材料");
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "all",
      status: "all",
      sort: "created",
      limit: 12,
    });
    // 七次查询：初始 all / pending / due_today / scheduled / undated / completed / all
    expect(listTasks).toHaveBeenCalledTimes(7);

    // 同范围重复点击不重复请求
    act(() => screen.getByRole("tab", { name: "全部" }).click());
    expect(listTasks).toHaveBeenCalledTimes(7);
  });

  it("已完成的条目不提供「再点一次完成」的假入口，勾选圈只用于勾回", async () => {
    listTasks.mockResolvedValue([
      task("t4", "整理依赖清单", null, { status: "completed", completed_at: iso(now - 120_000) }),
    ]);
    render(<TasksLite />);
    await screen.findByText("整理依赖清单");
    expect(screen.queryByRole("button", { name: "完成「整理依赖清单」" })).toBeNull();
    expect(screen.getByRole("button", { name: "将「整理依赖清单」恢复为待办" })).toBeTruthy();
  });

  it("完成后可撤销：撤销后任务回到当前列表，而不是只撤掉视觉态", async () => {
    const original = items[0];
    let done = false;
    listTasks.mockImplementation(async () => [
      done ? { ...original, status: "completed" as const, completed_at: iso(now) } : original,
      ...items.slice(1),
    ]);
    toggleTask.mockImplementation(async () => {
      done = !done;
      return done
        ? { ...original, status: "completed" as const, completed_at: iso(now) }
        : original;
    });
    undoTaskCompletion.mockImplementation(async () => {
      done = false;
      return original;
    });
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    act(() => {
      screen.getByRole("button", { name: "完成「整理产品周报」" }).click();
    });
    const undoBtn = await screen.findByRole("button", { name: "撤销完成「整理产品周报」" });
    await waitFor(() => expect(screen.queryByText("整理产品周报")).toBeNull(), { timeout: 2000 });

    act(() => undoBtn.click());
    // 撤销携带完成时的版本并刷新：任务重新出现在列表，而底栏确认已撤销
    expect(await screen.findByText("整理产品周报")).toBeTruthy();
    await screen.findByText("已撤销完成");
    expect(toggleTask).toHaveBeenCalledTimes(1);
    expect(undoTaskCompletion).toHaveBeenCalledWith(expect.objectContaining({ id: original.id, updated_at: original.updated_at }));
    expect(screen.queryByRole("button", { name: "撤销完成「整理产品周报」" })).toBeNull();
  });

  it("已完成条目可直接勾回：点击勾选圈恢复为待办", async () => {
    const completed = task("t4", "整理依赖清单", null, {
      status: "completed",
      completed_at: iso(now - 120_000),
    });
    const pending = task("t4", "整理依赖清单", null);
    let done = true;
    listTasks.mockImplementation(async () => [done ? completed : pending]);
    toggleTask.mockImplementation(async () => {
      done = false;
      return pending;
    });
    render(<TasksLite />);
    await screen.findByText("整理依赖清单");

    act(() => {
      screen.getByRole("button", { name: "将「整理依赖清单」恢复为待办" }).click();
    });
    expect(await screen.findByRole("button", { name: "完成「整理依赖清单」" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "将「整理依赖清单」恢复为待办" })).toBeNull();
    await screen.findByText("已重新打开");
  });

  it("同一任务的完成在途时连点只发一次请求，其他任务仍可操作", async () => {
    // 独立 ID：本用例故意让 IPC 永不返回，不能污染后续用例的同一任务。
    listTasks.mockResolvedValue([task("hang1", "在途任务", null), task("hang2", "另一个任务", null)]);
    // 永不返回：模拟第一次 IPC 还没回来时的第二次点击。
    toggleTask.mockReturnValue(new Promise(() => {}));
    render(<TasksLite />);
    await screen.findByText("在途任务");

    const first = screen.getByRole("button", { name: "完成「在途任务」" });
    fireEvent.click(first);
    fireEvent.click(first);
    // 另一个任务不受该任务在途锁影响
    fireEvent.click(screen.getByRole("button", { name: "完成「另一个任务」" }));

    expect(toggleTask.mock.calls.map((call) => call[0])).toEqual(["hang1", "hang2"]);
  });

  it("完成失败后可直接重试：失败回滚，第二次成功才移出", async () => {
    listTasks.mockResolvedValue(items);
    let attempts = 0;
    toggleTask.mockImplementation(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("db locked");
      return { ...items[0], status: "completed" as const, completed_at: iso(now) };
    });
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    fireEvent.click(screen.getByRole("button", { name: "完成「整理产品周报」" }));
    await screen.findByText("完成失败，已回滚");
    expect(screen.getByText("整理产品周报")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "完成「整理产品周报」" }));
    await waitFor(() => expect(toggleTask).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("整理产品周报")).toBeNull(), { timeout: 2000 });
  });

  it("重复任务完成一期后显示下一期，不隐藏也不提供「撤销」", async () => {
    const recurring = task("r1", "每日样例", now, {
      recurrence: {
        id: "rule-r1",
        freq: "daily",
        interval: 1,
        by_weekday: [],
        by_monthday: null,
        until: null,
        anchor: iso(now),
      },
    });
    const next = { ...recurring, due_at: iso(now + 86_400_000) };
    let current = recurring;
    listTasks.mockImplementation(async () => [current]);
    toggleTask.mockImplementation(async () => {
      current = next;
      return next;
    });
    render(<TasksLite />);
    await screen.findByText("每日样例");

    act(() => {
      screen.getByRole("button", { name: "完成「每日样例」" }).click();
    });
    await waitFor(() => expect(toggleTask).toHaveBeenCalledTimes(1));

    // 仍是同一任务（期次推进），显示刷新后的下一期；不伪装成已完成。
    expect(await screen.findByText("明天 12:00")).toBeTruthy();
    expect(screen.getByText("每日样例")).toBeTruthy();
    expect(await screen.findByText(/已完成本期，下一期/)).toBeTruthy();
    // 第二次 toggle 会继续推进期次，绝不当作撤销入口。
    expect(screen.queryByRole("button", { name: /撤销完成/ })).toBeNull();
    expect(toggleTask).toHaveBeenCalledTimes(1);
  });

  it("提交期间输入的第二条不被旧响应清空", async () => {
    listTasks.mockResolvedValue(items);
    let finish!: (value: unknown) => void;
    createFromQuickAdd.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    const input = screen.getByLabelText("快速添加任务") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "第一条" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(createFromQuickAdd).toHaveBeenCalledTimes(1));

    fireEvent.change(input, { target: { value: "第二条" } });
    await act(async () => {
      finish(task("n1", "第一条", null));
    });
    expect(input.value).toBe("第二条");
  });

  it("提交期间处于输入法组合态时不清空输入", async () => {
    listTasks.mockResolvedValue(items);
    let finish!: (value: unknown) => void;
    createFromQuickAdd.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<TasksLite />);
    await screen.findByText("整理产品周报");

    const input = screen.getByLabelText("快速添加任务") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "第一条" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(createFromQuickAdd).toHaveBeenCalledTimes(1));
    // composition 期间 value 可能还没有新内容：不能按「未改动」清空旧文本
    fireEvent.compositionStart(input);
    await act(async () => {
      finish(task("n1", "第一条", null));
    });
    expect(input.value).toBe("第一条");
    fireEvent.compositionEnd(input);
  });

  it("当前任务不在轻量列表时只补取一次，列表加载前不重复请求", async () => {
    useSettingsStore.setState({
      settings: { workbench_current_task: "outside" } as never,
    });
    fetchTask.mockResolvedValue(task("outside", "列表之外的当前任务", null));
    listTasks.mockResolvedValue([task("t1", "普通待办", null)]);
    render(<TasksLite />);
    await screen.findByText("列表之外的当前任务");
    // 初始 items=null 时不得抢跑；列表落地后只补取一次
    await waitFor(() => expect(fetchTask).toHaveBeenCalledTimes(1));
    expect(fetchTask).toHaveBeenCalledWith("outside");
    expect(screen.getByText("普通待办")).toBeTruthy();
  });
});

describe("任务分段查询语义", () => {
  const dueTodayArgs = {
    view: "due_today",
    status: "pending",
    sort: "due",
    limit: 12,
  };

  it("今日分段使用 view=due_today，不依赖被截断的 pending 列表", async () => {
    // pending 结果被 12 条逾期占满，今天到期的任务根本不在其中（旧实现即误判为空）
    const overdue = Array.from({ length: 12 }, (_, i) =>
      task(`o${i}`, `逾期任务${i}`, now - (i + 1) * 3600_000),
    );
    const todayTask = task("td", "今天到期的任务", now + 3600_000);
    listTasks.mockImplementation(async (args: { view?: string }) => {
      if (args.view === "due_today") return [todayTask];
      return overdue;
    });
    render(<TasksLite />);
    await screen.findByText("逾期任务0");

    act(() => screen.getByRole("tab", { name: "今日" }).click());
    await screen.findByText("今天到期的任务");
    expect(listTasks).toHaveBeenLastCalledWith(dueTodayArgs);
    // 逾期任务不属于今日，不混入
    expect(screen.queryByText("逾期任务0")).toBeNull();
  });

  it("日程保留后端 sort=scheduled 的未来优先顺序，逾期仍属日程", async () => {
    // 20 条逾期会把今天/未来计划挤出 LIMIT：后端已按「未来优先、逾期置后」返回，
    // 面板不得再用本地逾期优先排序把它压回后面。
    const future = task("s1", "下周评审", now + 3 * 86400_000);
    const overdue = task("s2", "逾期跟进", now - 86400_000);
    listTasks.mockImplementation(async (args: { view?: string }) => {
      if (args.view === "scheduled") return [future, overdue];
      return [overdue];
    });
    render(<TasksLite />);
    await screen.findByText("逾期跟进");

    act(() => screen.getByRole("tab", { name: "日程" }).click());
    await screen.findByText("下周评审");
    const order = screen
      .getAllByText(/^(下周评审|逾期跟进)$/)
      .map((el) => el.textContent);
    expect(order).toEqual(["下周评审", "逾期跟进"]);
  });

  it("分段快速连续切换：旧响应不覆盖新筛选", async () => {
    const initial = [task("i1", "初始任务", now + 3600_000)];
    const pendingTask = task("p1", "待办分段的旧响应", now + 3600_000);
    const todayTask = task("d1", "今日分段的新响应", now + 1800_000);
    let resolvePending = (_v: Task[]) => {};
    let resolveToday = (_v: Task[]) => {};
    listTasks.mockImplementation((args: { view?: string; status?: string }) => {
      if (args.view === "due_today") {
        return new Promise<Task[]>((resolve) => {
          resolveToday = resolve;
        });
      }
      if (args.status === "pending") {
        return new Promise<Task[]>((resolve) => {
          resolvePending = resolve;
        });
      }
      return Promise.resolve(initial);
    });
    render(<TasksLite />);
    await screen.findByText("初始任务");

    act(() => screen.getByRole("tab", { name: "待办" }).click());
    act(() => screen.getByRole("tab", { name: "今日" }).click());

    // 后发的今日先返回
    await act(async () => {
      resolveToday([todayTask]);
      await Promise.resolve();
    });
    await screen.findByText("今日分段的新响应");

    // 先发的待办响应迟到，不得覆盖当前分段
    await act(async () => {
      resolvePending([pendingTask]);
      await Promise.resolve();
    });
    expect(useTasksStore.getState().liteScope).toBe("today");
    expect(screen.getByText("今日分段的新响应")).toBeTruthy();
    expect(screen.queryByText("待办分段的旧响应")).toBeNull();
  });

  it("切回刚离开的分段时重新确认，不被迟到响应清空", async () => {
    const initial = [task("i1", "初始任务", now + 3600_000)];
    const pendingTask = task("p1", "迟到的待办", now + 3600_000);
    let allCalls = 0;
    let resolvePending = (_v: Task[]) => {};
    let resolveSecondAll = (_v: Task[]) => {};
    listTasks.mockImplementation((args: { view?: string; status?: string }) => {
      if (args.view === "all" && args.status === "all") {
        allCalls += 1;
        if (allCalls === 1) return Promise.resolve(initial);
        return new Promise<Task[]>((resolve) => {
          resolveSecondAll = resolve;
        });
      }
      if (args.status === "pending") {
        return new Promise<Task[]>((resolve) => {
          resolvePending = resolve;
        });
      }
      return Promise.resolve([]);
    });
    render(<TasksLite />);
    await screen.findByText("初始任务");

    // all → pending → all：切回时必须重新发请求，不能让在途 pending 作废 all
    act(() => screen.getByRole("tab", { name: "待办" }).click());
    act(() => screen.getByRole("tab", { name: "全部" }).click());
    expect(allCalls).toBe(2);

    await act(async () => {
      resolveSecondAll(initial);
      await Promise.resolve();
    });
    await screen.findByText("初始任务");

    // 先发的 pending 响应迟到，不得覆盖当前全部范围
    await act(async () => {
      resolvePending([pendingTask]);
      await Promise.resolve();
    });
    expect(useTasksStore.getState().liteScope).toBe("all");
    expect(screen.getByText("初始任务")).toBeTruthy();
    expect(screen.queryByText("迟到的待办")).toBeNull();
  });

  it("请求失败保留旧数据并显示错误条，不显示空态、不冒充新分段", async () => {
    const pendingTask = task("p1", "旧待办", now + 3600_000);
    listTasks.mockResolvedValue([pendingTask]);
    render(<TasksLite />);
    await screen.findByText("旧待办");
    act(() => screen.getByRole("tab", { name: "待办" }).click());
    await screen.findByText("旧待办");

    // 当前分段刷新失败：旧列表保留 + 错误条，不显示「暂无待办任务」
    listTasks.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      await useTasksStore.getState().loadLite();
    });
    await screen.findByText("刷新失败，显示的是上次结果");
    expect(screen.getByText("旧待办")).toBeTruthy();
    expect(screen.queryByText("暂无待办任务")).toBeNull();

    // 切到今日失败：旧范围数据不得冒充今日，也不显示今日空态
    listTasks.mockRejectedValueOnce(new Error("boom"));
    act(() => screen.getByRole("tab", { name: "今日" }).click());
    await screen.findByText("任务列表读取失败");
    expect(screen.queryByText("旧待办")).toBeNull();
    expect(screen.queryByText("今天没有到期任务")).toBeNull();
  });

  it("新建/完成任务后保持当前分段刷新", async () => {
    const todayTask = task("d1", "今天到期", now + 3600_000);
    listTasks.mockImplementation(async (args: { view?: string }) => {
      if (args.view === "due_today") return [todayTask];
      return [];
    });
    toggleTask.mockResolvedValue({
      ...todayTask,
      status: "completed",
      completed_at: iso(now),
    });
    createFromQuickAdd.mockResolvedValue(task("n1", "临时任务", null));
    render(<TasksLite />);
    await screen.findByText("暂无任务");

    act(() => screen.getByRole("tab", { name: "今日" }).click());
    await screen.findByText("今天到期");
    const dueTodayCalls = () =>
      listTasks.mock.calls.filter(([args]) => (args as { view?: string }).view === "due_today")
        .length;
    expect(dueTodayCalls()).toBe(1);

    // 完成：store.toggle → refresh → loadLite() 必须仍查 due_today
    act(() => screen.getByRole("button", { name: "完成「今天到期」" }).click());
    await waitFor(() => expect(toggleTask).toHaveBeenCalledWith("d1"));
    await waitFor(() => expect(dueTodayCalls()).toBe(2));

    // 新建：quickCreate → refresh 同样保持今日范围
    const callsBeforeCreate = listTasks.mock.calls.length;
    fireEvent.change(screen.getByLabelText("快速添加任务"), {
      target: { value: "临时任务" },
    });
    fireEvent.keyDown(screen.getByLabelText("快速添加任务"), { key: "Enter" });
    await waitFor(() => expect(createFromQuickAdd).toHaveBeenCalled());
    await waitFor(() => expect(dueTodayCalls()).toBe(3));
    // refresh 没有把轻量列表退回「全部」范围
    expect(
      listTasks.mock.calls
        .slice(callsBeforeCreate)
        .some(([args]) => {
          const a = args as { view?: string; status?: string };
          return a.view === "all" && a.status === "all";
        }),
    ).toBe(false);
  });

  it("全部/待办/今日/日程/已完成各自的空态文案", async () => {
    listTasks.mockResolvedValue([]);
    render(<TasksLite />);
    await screen.findByText("暂无任务");

    act(() => screen.getByRole("tab", { name: "待办" }).click());
    await screen.findByText("暂无待办任务");

    act(() => screen.getByRole("tab", { name: "今日" }).click());
    await screen.findByText("今天没有到期任务");

    act(() => screen.getByRole("tab", { name: "日程" }).click());
    await screen.findByText("暂无日程任务");

    act(() => screen.getByRole("tab", { name: "逾期" }).click());
    await screen.findByText("暂无逾期任务");

    act(() => screen.getByRole("tab", { name: "已完成" }).click());
    await screen.findByText("暂无已完成任务");
  });

  it("逾期分段使用后端 view=overdue 的真实查询，不在本地从 pending 截断", async () => {
    const pool = [task("b1", "普通待办", now + 3600_000)];
    const overdueTask = task("ov1", "上周就该交的表", now - 86400_000);
    listTasks.mockImplementation(async (args: { view?: string }) =>
      args.view === "overdue" ? [overdueTask] : pool,
    );
    render(<TasksLite />);
    await screen.findByText("普通待办");

    act(() => screen.getByRole("tab", { name: "逾期" }).click());
    await screen.findByText("上周就该交的表");
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "overdue",
      status: "pending",
      sort: "due",
      limit: 12,
    });
  });

  it("分段记忆持久化：重开面板回到上次分段", async () => {
    const pool = [task("b1", "普通待办", now + 3600_000)];
    const completed = task("t9", "已收尾的部署", null, {
      status: "completed",
      completed_at: iso(now - 60_000),
    });
    listTasks.mockImplementation(async (args: { status?: string }) =>
      args.status === "completed" ? [completed] : pool,
    );
    const { unmount } = render(<TasksLite />);
    await screen.findByText("普通待办");

    act(() => screen.getByRole("tab", { name: "已完成" }).click());
    await screen.findByText("已收尾的部署");
    unmount();

    // 重开面板：初始查询直接按记住的「已完成」分段发起
    render(<TasksLite />);
    await screen.findByText("已收尾的部署");
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "all",
      status: "completed",
      sort: "completed",
      limit: 12,
    });
  });

  it("轻量搜索走后端 search 参数（250ms 防抖），与分段范围叠加", async () => {
    const pool = [task("b1", "普通待办", now + 3600_000)];
    const hit = task("q1", "周报归档", now + 3600_000);
    listTasks.mockImplementation(async (args: { search?: string }) =>
      args.search ? [hit] : pool,
    );
    render(<TasksLite />);
    await screen.findByText("普通待办");
    listTasks.mockClear();

    fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "周报" } });
    await waitFor(
      () =>
        expect(listTasks).toHaveBeenLastCalledWith(
          expect.objectContaining({ view: "all", status: "all", search: "周报" }),
        ),
      { timeout: 1000 },
    );
    await screen.findByText("周报归档");
  });

  it("滚动位置写入 localStorage（分段切换/重开恢复的数据来源）", async () => {
    const pool = [task("b1", "普通待办", now + 3600_000)];
    listTasks.mockResolvedValue(pool);
    render(<TasksLite />);
    await screen.findByText("普通待办");
    const list = document.querySelector(".cap-list") as HTMLElement;
    Object.defineProperty(list, "scrollTop", { value: 88, configurable: true, writable: true });
    fireEvent.scroll(list);
    expect(JSON.parse(localStorage.getItem("taskdock.capsule.tasks.scroll.v1") ?? "{}")).toEqual({
      all: 88,
    });
  });
});

describe("Agent 面板", () => {
  const snapshot: AgentSnapshot = {
    sources: [],
    instances: [],
    sessions: [
      {
        id: "s1",
        source_id: "codex",
        external_id: "x",
        title: "重构登录",
        status: "running",
        first_seen_at: iso(now - 60_000),
        last_seen_at: iso(now - 1000),
        last_run_id: "r1",
      },
      {
        id: "s2",
        source_id: "codex",
        external_id: "y",
        title: "另一个会话",
        status: "idle",
        first_seen_at: iso(now - 60_000),
        last_seen_at: iso(now - 2000),
        last_run_id: null,
      },
    ],
    runs: [
      {
        id: "r1",
        session_id: "s1",
        source_id: "codex",
        external_run_id: null,
        task_title: "重构登录",
        status: "waiting",
        started_at: iso(now - 60_000),
        updated_at: iso(now - 1000),
        ended_at: null,
        pending_items: ["确认删除旧表"],
      },
    ],
  };

  it("关注优先级与完整页一致：等待介入排在失败之前", async () => {
    useAgentsStore.setState({
      snapshot: {
        sources: [],
        instances: [],
        sessions: [
          {
            id: "s-w", source_id: "codex", external_id: "ext-w", title: "等待会话",
            status: "waiting", first_seen_at: iso(now - 60_000), last_seen_at: iso(now - 1000),
            last_run_id: "r-w",
          },
          {
            id: "s-f", source_id: "codex", external_id: "ext-f", title: "失败会话",
            status: "failed", first_seen_at: iso(now - 60_000), last_seen_at: iso(now - 500),
            last_run_id: "r-f",
          },
        ],
        runs: [
          // 失败的时间更新，仍应排在等待之后：优先级高于时间排序。
          {
            // failed 只在近 1 小时窗口内计入实时列表，用真实当前时间而非测试锚点。
            id: "r-f", session_id: "s-f", source_id: "codex", external_run_id: null,
            task_title: "失败任务", status: "failed", started_at: iso(now - 60_000),
            updated_at: new Date(Date.now() - 500).toISOString(),
            ended_at: new Date(Date.now() - 500).toISOString(), pending_items: [],
          },
          {
            id: "r-w", session_id: "s-w", source_id: "codex", external_run_id: null,
            task_title: "等待任务", status: "waiting", started_at: iso(now - 60_000),
            updated_at: iso(now - 1000), ended_at: null, pending_items: [],
          },
        ],
      },
    });
    const { container } = render(<AgentsLite />);
    await screen.findByText("等待任务");
    const names = Array.from(container.querySelectorAll(".cap-agent-name"))
      .map((el) => el.textContent);
    expect(names).toEqual(["等待任务", "失败任务"]);
  });

  it("状态标签带文字，会话数/运行数来自快照", async () => {
    useAgentsStore.setState({ snapshot });
    const { container } = render(<AgentsLite />);
    await screen.findByText("重构登录");
    // 等待确认不是「只有颜色」：必须有可读文字
    expect(screen.getByText("等待处理")).toBeTruthy();
    expect(screen.getByText(/会话\s*2/)).toBeTruthy();
    expect(screen.getByText(/待确认 1 项/)).toBeTruthy();
    // 待确认摘要直接取快照里的第一条，不再只有数量
    expect(screen.getByText("确认删除旧表")).toBeTruthy();
    // 摘要行按真实状态分列（不把实例/会话总数算成「运行中」）
    const summary = container.querySelector(".cap-summary")?.textContent ?? "";
    expect(summary).toContain("运行中");
    expect(summary).toContain("等待");
    expect(summary).toContain("失败");
  });

  it("胶囊概览使用后端全量实时计数并提示分页", async () => {
    const counts = {
      active_session_total: 201,
      session_total: 201,
      run_total: 301,
      running: 17,
      waiting: 250,
      failed: 34,
      disconnected: 0,
    };
    useAgentsStore.setState({
      snapshot: {
        ...snapshot,
        live_summary: {
          ...counts,
          by_source: { codex: counts },
          sessions_truncated: true,
          runs_truncated: true,
          next_cursor: "next-live-page",
        },
      },
    });
    const { container } = render(<AgentsLite />);

    await screen.findByText("重构登录");
    const summary = container.querySelector(".cap-summary")?.textContent ?? "";
    expect(summary).toContain("运行中 17");
    expect(summary).toContain("等待 250");
    expect(summary).toContain("失败 34");
    expect(summary).toContain("更多实时项请到 Agent 页分页");
    expect(screen.getByText(/会话\s*201/)).toBeTruthy();
    expect(screen.getByText(/运行\s*301/)).toBeTruthy();
  });

  it("状态筛选分段：对实时集合客户端过滤，不新增后端调用", async () => {
    const mkRun = (
      id: string,
      status: "running" | "waiting" | "failed" | "disconnected",
      title: string,
    ) => ({
      id,
      session_id: `s-${id}`,
      source_id: "codex",
      external_run_id: null,
      task_title: title,
      status,
      started_at: iso(now - 60_000),
      updated_at: new Date(Date.now() - 1000).toISOString(),
      ended_at: null,
      pending_items: [],
    });
    useAgentsStore.setState({
      snapshot: {
        sources: [],
        instances: [],
        sessions: [],
        runs: [
          mkRun("r-w", "waiting", "等待中的任务"),
          mkRun("r-f", "failed", "失败的任务"),
          mkRun("r-r", "running", "运行中的任务"),
          mkRun("r-d", "disconnected", "失联的任务"),
        ],
      },
    });
    const { container } = render(<AgentsLite />);
    await screen.findByText("等待中的任务");
    expect(container.querySelectorAll(".cap-agent-row").length).toBe(4);
    const callsBefore = agentSnapshot.mock.calls.length;

    // 等待分段：只剩等待轮次；快照来自本地事件流，切分段不发 IPC
    act(() => screen.getByRole("tab", { name: "等待" }).click());
    expect(screen.getByText("等待中的任务")).toBeTruthy();
    expect(screen.queryByText("失败的任务")).toBeNull();
    expect(container.querySelectorAll(".cap-agent-row").length).toBe(1);
    expect(agentSnapshot.mock.calls.length).toBe(callsBefore);

    // 失败分段
    act(() => screen.getByRole("tab", { name: "失败" }).click());
    await screen.findByText("失败的任务");
    expect(screen.queryByText("等待中的任务")).toBeNull();

    // 失联分段
    act(() => screen.getByRole("tab", { name: "失联" }).click());
    await screen.findByText("失联的任务");
    expect(screen.queryByText("运行中的任务")).toBeNull();

    // 该状态下没有的（运行中分段被上一条排除校验过）→ 分段空态，不冒充全局空态
    act(() => screen.getByRole("tab", { name: "运行中" }).click());
    await screen.findByText("运行中的任务");
    expect(container.querySelectorAll(".cap-agent-row").length).toBe(1);
  });

  it("首次读取失败显示错误空态并重试，不永久停在「读取中…」", async () => {
    agentSnapshot.mockRejectedValueOnce(new Error("ipc broken"));
    render(<AgentsLite />);

    await screen.findByText("Agent 状态读取失败");
    expect(screen.queryByText("读取中…")).toBeNull();
    // 失败不是空数据：不能显示「暂无运行中」这种正常空态文案
    expect(screen.queryByText("未检测到运行中的 Agent")).toBeNull();

    // 重试成功后恢复真实快照，错误空态消失
    act(() => screen.getByRole("button", { name: "重试" }).click());
    await waitFor(() =>
      expect(useAgentsStore.getState().snapshotError).toBeNull(),
    );
    expect(screen.queryByText("Agent 状态读取失败")).toBeNull();
  });

  it("打开会话调用真实命令并传外部会话 ID；失败时如实提示", async () => {
    useAgentsStore.setState({ snapshot });
    openAgentSession.mockRejectedValueOnce(new Error("no capability"));
    render(<AgentsLite />);
    await screen.findByText("重构登录");
    act(() => screen.getByRole("button", { name: "打开 重构登录 的会话" }).click());
    await screen.findByText("打开会话失败");
    // 后端按 external_id 校验会话；run.session_id（s1）是本地行 ID，传它必然失败。
    // 第三参数是诊断链路 ID（16 位小写 hex），只做关联，不参与鉴权、不改变失败提示语义。
    expect(openAgentSession).toHaveBeenCalledWith(
      "codex",
      "x",
      expect.stringMatching(/^[0-9a-f]{16}$/),
    );
  });

  it("打开会话成功时携带合法 16-hex traceId，trace 不影响返回结果与提示行为", async () => {
    useAgentsStore.setState({ snapshot });
    openAgentSession.mockResolvedValueOnce({ ok: true, navigated: true, reason: null });
    render(<AgentsLite />);
    await screen.findByText("重构登录");

    act(() => screen.getByRole("button", { name: "打开 重构登录 的会话" }).click());

    await waitFor(() => expect(openAgentSession).toHaveBeenCalledTimes(1));
    expect(openAgentSession).toHaveBeenCalledWith(
      "codex",
      "x",
      expect.stringMatching(/^[0-9a-f]{16}$/),
    );
  });

  it("会话不在快照明细时不提供必然失败的「打开」，改为进完整页", async () => {
    useAgentsStore.setState({ snapshot: { ...snapshot, sessions: [] } });
    useUiStore.setState({ tab: "tasks", pendingTab: null });
    render(<AgentsLite />);
    await screen.findByText("重构登录");

    expect(screen.queryByRole("button", { name: "打开 重构登录 的会话" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看 重构登录" }));
    // 完整页入口统一改走工作台导航事务（打开工作台的 Agent 页）。
    await waitFor(() => expect(openWorkbench).toHaveBeenCalledTimes(1));
    expect(openWorkbench.mock.calls[0][0]).toEqual({ tab: "agents", projectId: null });
    expect(openAgentSession).not.toHaveBeenCalled();
  });

  it("底栏提供「行动」入口：只导航到完整行动页，不在胶囊内加载聚合 feed", async () => {
    useSettingsStore.setState({ settings: { actions_enabled: true } as never });
    useAgentsStore.setState({ snapshot });
    useUiStore.setState({ tab: "tasks", pendingTab: null });
    render(<AgentsLite />);
    await screen.findByText("重构登录");

    fireEvent.click(screen.getByRole("button", { name: "行动" }));
    // 完整页入口统一改走工作台导航事务（打开工作台的行动页）。
    await waitFor(() => expect(openWorkbench).toHaveBeenCalledTimes(1));
    expect(openWorkbench.mock.calls[0][0]).toEqual({ tab: "actions", projectId: null });
    // 入口只做导航：不额外请求 Agent 快照/行动聚合（面板自身的补快照除外）
    expect(agentSnapshot.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("行动中心被用户关闭时不显示「行动」入口（避免死入口）", async () => {
    useSettingsStore.setState({ settings: { actions_enabled: false } as never });
    useAgentsStore.setState({ snapshot });
    render(<AgentsLite />);
    await screen.findByText("重构登录");

    expect(screen.queryByRole("button", { name: "行动" })).toBeNull();
    // Agent 页入口仍在，面板核心能力不受影响
    expect(screen.getByRole("button", { name: "Agent 页" })).toBeTruthy();
  });
});

describe("剪贴板面板", () => {
  const view = {
    items: [
      {
        id: "c1",
        kind: "text",
        text: "液态融合翼片是一种更自然的边栏形态",
        html: "",
        preview: "液态融合翼片是一种更自然的边栏形态",
        title: "",
        title_source: "auto",
        byte_size: 240,
        source_app: "VS Code",
        source_title: "",
        image_width: null,
        image_height: null,
        file_paths: [],
        favorite: false,
        pinned: false,
        copy_count: 1,
        created_at: iso(now),
        last_seen_at: iso(now),
        has_image: false,
        has_thumb: false,
      },
      {
        id: "c2",
        kind: "image",
        text: "",
        html: "",
        preview: "",
        title: "界面设计方案",
        title_source: "manual",
        byte_size: 2_800_000,
        source_app: "Snipaste",
        source_title: "",
        image_width: 1920,
        image_height: 1080,
        file_paths: [],
        favorite: false,
        pinned: false,
        copy_count: 1,
        created_at: iso(now - 1000),
        last_seen_at: iso(now - 1000),
        has_image: true,
        has_thumb: false,
      },
    ],
    groups: [],
    stats: {},
    total_items: 2,
  };

  it("类型筛选由后端查询表达（kind 参数 + 每类上限），复制后顺序不变", async () => {
    // mock 后端真实行为：按 kind 过滤、limit=30，面板不再「先取再筛」
    clipboardView.mockImplementation((filter: { kind?: string | null; limit?: number | null }) =>
      Promise.resolve({
        items: view.items.filter((i) => !filter.kind || i.kind === filter.kind),
        groups: [],
        stats: {},
        total_items: view.items.filter((i) => !filter.kind || i.kind === filter.kind).length,
      }),
    );
    clipboardCopyItem.mockResolvedValue({ mode: "text", bytes: 1, warnings: [], sequence: 1 });
    const { container } = render(<ClipboardLite />);
    await screen.findByText("界面设计方案");
    const firstBefore = container.querySelector(".cap-item .cap-item-title")?.textContent;

    act(() => screen.getByRole("tab", { name: "图片" }).click());
    await waitFor(() =>
      expect(clipboardView).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "image", limit: 30 }),
      ),
    );
    await waitFor(() => expect(screen.queryByText(/液态融合翼片/)).toBeNull());
    expect(screen.getByText("界面设计方案")).toBeTruthy();

    act(() => screen.getByRole("tab", { name: "全部" }).click());
    await screen.findByText(/液态融合翼片/);
    const callsBeforeCopy = clipboardView.mock.calls.length;
    act(() => screen.getByRole("button", { name: "复制「界面设计方案」" }).click());
    await waitFor(() => expect(clipboardCopyItem).toHaveBeenCalledWith("c2"));
    // 复制不触发重新拉取：历史顺序不因复制而跳动
    expect(clipboardView).toHaveBeenCalledTimes(callsBeforeCopy);
    expect(container.querySelector(".cap-item .cap-item-title")?.textContent).toBe(firstBefore);
  });

  it("搜索走后端 search 参数（250ms 防抖后发起查询）", async () => {
    clipboardView.mockResolvedValue(view);
    render(<ClipboardLite />);
    await screen.findByText("界面设计方案");
    clipboardView.mockClear();
    clipboardView.mockResolvedValue(view);

    fireEvent.change(screen.getByLabelText("搜索剪贴板记录"), {
      target: { value: "方案" },
    });
    await waitFor(
      () =>
        expect(clipboardView).toHaveBeenCalledWith(
          expect.objectContaining({ search: "方案", limit: 30 }),
        ),
      { timeout: 1000 },
    );
  });

  it("暂停/恢复走生命周期适配层（同一意图源），写库成功后回读监听状态", async () => {
    clipboardView.mockResolvedValue(view);
    const setPaused = vi
      .spyOn(useLifecycleStore.getState(), "setPaused")
      .mockResolvedValue("ok");
    render(<ClipboardLite />);
    await screen.findByText("界面设计方案");

    act(() => screen.getByRole("button", { name: "暂停监听" }).click());
    await waitFor(() => expect(setPaused).toHaveBeenCalledWith("clipboard", true));
    // 回读真实状态（loadMonitor → clipboardStatus），不把「配置已写入」冒充「已暂停」
    await waitFor(() => expect(clipboardStatus).toHaveBeenCalled());
    setPaused.mockRestore();
  });

  it("暂停失败给出错误提示，不伪装成功", async () => {
    clipboardView.mockResolvedValue(view);
    const setPaused = vi
      .spyOn(useLifecycleStore.getState(), "setPaused")
      .mockResolvedValue("failed");
    render(<ClipboardLite />);
    await screen.findByText("界面设计方案");

    act(() => screen.getByRole("button", { name: "暂停监听" }).click());
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((t) => t.kind === "error")).toBe(true),
    );
    setPaused.mockRestore();
  });

  it("复制失败给出明确提示，且不显示成功勾选", async () => {
    clipboardView.mockResolvedValue(view);
    // 条目已不存在：提示刷新，而不是静默失败
    clipboardCopyItem.mockRejectedValueOnce({
      code: "NOT_FOUND",
      message: "clipboard item not found",
    });
    const { container } = render(<ClipboardLite />);
    await screen.findByText("界面设计方案");

    act(() => screen.getByRole("button", { name: "复制「界面设计方案」" }).click());
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(
        "条目已不存在，正在刷新列表",
      ),
    );
    // 刷新列表是恢复动作（不是把失败当成功）
    await waitFor(() => expect(clipboardView.mock.calls.length).toBeGreaterThan(1));
    expect(container.querySelector(".cap-mini.is-ok")).toBeNull();
  });

  it("剪贴板被占用时提示稍后重试", async () => {
    clipboardView.mockResolvedValue(view);
    clipboardCopyItem.mockRejectedValueOnce("剪贴板被其他程序占用，请稍后重试");
    render(<ClipboardLite />);
    await screen.findByText("界面设计方案");

    act(() => screen.getByRole("button", { name: "复制「界面设计方案」" }).click());
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(
        "剪贴板被其他程序占用，请稍后重试",
      ),
    );
  });
});

describe("应用面板", () => {
  const target = (id: string, name: string, extra = {}) => ({
    id,
    display_name: name,
    target_type: "application" as const,
    app_key: name.toLowerCase(),
    exe_path: "",
    launch_args: "",
    working_dir: "",
    app_user_model_id: "",
    url: "",
    path: "",
    agent_source_id: "",
    agent_session_id: "",
    window_title_hint: "",
    icon: "",
    category: "dev",
    favorite: false,
    hidden: false,
    last_used_at: null,
    use_count: 0,
    created_at: iso(now),
    updated_at: iso(now),
    ...extra,
  });

  it("搜索是真实过滤", async () => {
    useNavigationStore.setState({
      targets: [target("a", "微信"), target("b", "Obsidian")],
      targetsLoaded: true,
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    const input = screen.getByLabelText("搜索快捷应用");
    fireEvent.change(input, { target: { value: "obs" } });
    await waitFor(() => expect(screen.queryByText("微信")).toBeNull());
    expect(screen.getByText("Obsidian")).toBeTruthy();
  });

  it("启动失败显示后端 reason，不显示成功文案", async () => {
    useNavigationStore.setState({
      targets: [target("a", "Obsidian")],
      targetsLoaded: true,
    });
    navNavigate.mockResolvedValue({
      success: false,
      requested_action: "launch",
      actual_action: null,
      fallback_used: false,
      target_id: "a",
      reason: "找不到可执行文件",
      verification_level: "none",
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    act(() => screen.getByRole("button", { name: "启动 Obsidian" }).click());
    // 与完整面板共用 resultMessage：失败同样带目标名，不拼第二套文案。
    await screen.findByText("「Obsidian」跳转失败：找不到可执行文件");
  });

  it("读取失败且从未成功 → 错误空态 + 重试，不伪装成「尚未配置快捷应用」", async () => {
    useNavigationStore.setState({ targets: [], targetsLoaded: false, targetsError: "ipc broken" });
    navListTargets.mockRejectedValueOnce(new Error("ipc broken"));
    render(<AppsLite />);
    await screen.findByText("快捷应用读取失败");
    expect(screen.queryByText("尚未配置快捷应用")).toBeNull();
    // 重试成功后回到正常列表（空清单 → 真正的「尚未配置」空态）
    navListTargets.mockResolvedValueOnce([target("a", "Obsidian")]);
    act(() => screen.getByRole("button", { name: "重试" }).click());
    await screen.findByText("Obsidian");
    expect(screen.queryByText("快捷应用读取失败")).toBeNull();
  });

  it("读取失败但有旧清单 → 旧清单保留 + 错误提示条（可重试）", async () => {
    useNavigationStore.setState({
      targets: [target("a", "Obsidian")],
      targetsLoaded: true,
      targetsError: "refresh failed",
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    await screen.findByText("刷新失败，显示的是上次结果");
    expect(screen.queryByText("尚未配置快捷应用")).toBeNull();
  });

  it("添加按钮始终可见（列表占满也不消失），点击直达工作台应用页而不是设置页", async () => {
    useNavigationStore.setState({
      targets: Array.from({ length: 8 }, (_, i) => target(`a${i}`, `应用${i}`)),
      targetsLoaded: true,
    });
    useUiStore.setState({ appConfig: null, appsAddRequest: null });
    render(<AppsLite />);
    await screen.findByText("应用0");
    const add = screen.getByRole("button", { name: "添加应用" });
    // 添加入口与普通应用共享网格单元结构，下方显示「添加」
    expect(add.textContent).toContain("添加");
    expect(add.querySelector(".cap-app-name")).toBeTruthy();
    expect(add.querySelector("svg")).toBeTruthy();
    expect(screen.queryByText("添加应用")).toBeNull();
    fireEvent.click(add);
    // 形态收敛 + P1-1：添加应用直达工作台应用页并携带 objectId="add"（添加弹层
    // 一次性意图，工作台真实切换成功后才写入工作台窗口的 store）；主窗 store 不写。
    await waitFor(() => expect(openWorkbench).toHaveBeenCalledTimes(1));
    expect(openWorkbench.mock.calls[0][0]).toEqual({ tab: "apps", objectId: "add" });
    expect(useUiStore.getState().appsAddRequest).toBeNull();
    expect(useUiStore.getState().appConfig).toBeNull();
  });

  it("Lite 不再重复展示「最近使用」：同一应用只在网格出现一次", async () => {
    useNavigationStore.setState({
      targets: [
        target("a", "Obsidian", { use_count: 3, last_used_at: iso(now) }),
        target("b", "微信", { use_count: 1, last_used_at: iso(now - 86_400_000) }),
      ],
      targetsLoaded: true,
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    expect(screen.queryByText("最近使用")).toBeNull();
    expect(screen.getAllByRole("button", { name: "启动 Obsidian" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "启动 微信" })).toHaveLength(1);
  });

  it("默认网格按「收藏优先 → 最近使用 → 名称」排序", async () => {
    useNavigationStore.setState({
      targets: [
        target("a", "Obsidian", { favorite: true }),
        target("b", "Chrome", { last_used_at: iso(now) }),
        target("c", "网易云", { last_used_at: iso(now - 3_600_000) }),
        target("d", "微信"),
      ],
      targetsLoaded: true,
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    const order = screen
      .getAllByRole("button", { name: /^启动 / })
      .map((el) => el.getAttribute("aria-label"));
    expect(order).toEqual(["启动 Obsidian", "启动 Chrome", "启动 网易云", "启动 微信"]);
  });

  it("应用数量不再截断：50 个应用全部可滚动访问，添加入口仍在列表末尾", async () => {
    useNavigationStore.setState({
      targets: Array.from({ length: 50 }, (_, i) => target(`a${i}`, `应用${i}`)),
      targetsLoaded: true,
    });
    render(<AppsLite />);
    await screen.findByText("应用0");
    // 不做虚拟列表：完整列表都渲染在同一个滚动容器里
    const appButtons = screen.getAllByRole("button", { name: /^启动 / });
    expect(appButtons).toHaveLength(50);
    expect(screen.getByText("应用49")).toBeTruthy();
    expect(screen.getByRole("button", { name: "添加应用" })).toBeTruthy();
    // 管理入口在固定底栏，不随内容滚走
    expect(screen.getByRole("button", { name: "管理" })).toBeTruthy();
  });

  it("搜索结果不限于前 7 条：第 7 个之后的匹配目标也能命中", async () => {
    useNavigationStore.setState({
      targets: Array.from({ length: 20 }, (_, i) => target(`a${i}`, `工具${i}`)),
      targetsLoaded: true,
    });
    render(<AppsLite />);
    await screen.findByText("工具0");
    const input = screen.getByLabelText("搜索快捷应用");
    fireEvent.change(input, { target: { value: "工具15" } });
    await waitFor(() => expect(screen.queryByText("工具0")).toBeNull());
    expect(screen.getByText("工具15")).toBeTruthy();
    expect(screen.getByRole("button", { name: "添加应用" })).toBeTruthy();
  });

  it("网址/文件夹/文件超过 4 个也完整展示，并参与搜索", async () => {
    useNavigationStore.setState({
      targets: [
        ...Array.from({ length: 6 }, (_, i) =>
          target(`u${i}`, `站点${i}`, {
            target_type: "url" as const,
            url: `https://example.com/really/long/path/that/should/not/break/layout/${i}`,
          }),
        ),
        target("f", "项目目录", { target_type: "directory" as const, path: "D:\\Projects\\Demo" }),
        target("doc", "说明文档", { target_type: "file" as const, path: "D:\\Docs\\readme.md" }),
      ],
      targetsLoaded: true,
    });
    render(<AppsLite />);
    // 按类型分区（2026-12-14）：不再是一条混合的「网址 / 文件夹 / 文件」，
    // 每个分区用自己的类型名做小标题。
    expect(screen.getByText("网址")).toBeTruthy();
    expect(screen.getByText("目录")).toBeTruthy();
    expect(screen.getByText("文件")).toBeTruthy();
    for (let i = 0; i < 6; i += 1) {
      expect(screen.getByRole("button", { name: `打开 站点${i}` })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "打开 项目目录" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开 说明文档" })).toBeTruthy();
    const input = screen.getByLabelText("搜索快捷应用");
    fireEvent.change(input, { target: { value: "站点5" } });
    await waitFor(() => expect(screen.queryByText("站点0")).toBeNull());
    expect(screen.getByText("站点5")).toBeTruthy();
  });

  it("只展示普通应用：网址/文件夹单独分区，Agent 会话不混入应用网格", async () => {
    useNavigationStore.setState({
      targets: [
        target("a", "Obsidian"),
        target("u", "项目官网", { target_type: "url", url: "https://example.com" }),
        target("s", "Agent 会话", { target_type: "agent_session", agent_source_id: "codex" }),
      ],
      targetsLoaded: true,
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    // 普通应用网格：启动语义
    expect(screen.getByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
    // 网址/文件夹单独分区：打开语义，不进入 4 列应用网格
    expect(screen.getByText("网址")).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开 项目官网" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "启动 项目官网" })).toBeNull();
    expect(screen.queryByText("Agent 会话")).toBeNull();
  });

  it("空状态提示「尚未配置」时加号仍在网格内；点加号/底部「管理」都直达工作台应用页", async () => {
    useNavigationStore.setState({ targets: [], targetsLoaded: true, targetsError: null });
    useUiStore.setState({ appConfig: null, appsAddRequest: null, tab: "tasks" });
    render(<AppsLite />);
    await screen.findByText("尚未配置快捷应用");
    const add = screen.getByRole("button", { name: "添加应用" });
    // 未配置时空态提供唯一添加入口，不再额外渲染网格加号。
    expect(add.closest(".cap-empty")).toBeTruthy();
    fireEvent.click(add);
    await waitFor(() => expect(openWorkbench).toHaveBeenCalledTimes(1));
    expect(openWorkbench.mock.calls[0][0]).toEqual({ tab: "apps", objectId: "add" });

    // 顶部重复的管理图标已删除，只保留底部「管理」；管理同样直达工作台应用页。
    useUiStore.setState({ appConfig: null, appsAddRequest: null, tab: "tasks" });
    expect(screen.queryByRole("button", { name: "管理快捷应用" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "管理" }));
    await waitFor(() => expect(openWorkbench).toHaveBeenCalledTimes(2));
    // 「管理」是页面级落点（不携带添加意图）。
    expect(openWorkbench.mock.calls[1][0]).toEqual({ tab: "apps", projectId: null });
  });

  it("启动成功后刷新共享目标（最近使用排序反映真实计数）", async () => {
    useNavigationStore.setState({ targets: [target("a", "Obsidian")], targetsLoaded: true });
    navNavigate.mockResolvedValue({
      success: true,
      requested_action: "focus",
      actual_action: "focus_window",
      fallback_used: false,
      target_id: "a",
      verification_level: "window-confirmed",
    });
    navListTargets.mockResolvedValue([
      target("a", "Obsidian", { use_count: 1, last_used_at: iso(now) }),
    ]);
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "启动 Obsidian" }));
    await screen.findByText("「Obsidian」已确认窗口");
    await waitFor(() => expect(navListTargets).toHaveBeenCalledWith(true));
  });

  it("启动只收到 requested-unverified 时显示「已请求，未核实」，不冒充确认成功", async () => {
    navNavigate.mockResolvedValueOnce({
      success: true,
      message: "requested",
      requested_action: "open",
      actual_action: null,
      fallback_used: true,
      reason: "WA_INACTIVE",
      target_id: "a",
      verification_level: "requested-unverified",
    });
    navListTargets.mockResolvedValue([
      target("a", "Obsidian", { use_count: 1, last_used_at: iso(now) }),
    ]);
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "启动 Obsidian" }));
    const msg = await screen.findByText("「Obsidian」已请求，未核实（WA_INACTIVE）");
    expect(msg.textContent).not.toContain("已确认");
  });

  it("启动失败不触发成功后刷新，也不显示成功文案", async () => {
    navNavigate.mockResolvedValueOnce({
      success: false,
      message: "not found",
      requested_action: "open",
      actual_action: null,
      fallback_used: false,
      reason: "找不到可执行文件",
      target_id: "a",
      verification_level: "none",
    });
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    const loadCalls = navListTargets.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "启动 Obsidian" }));
    await screen.findByText("「Obsidian」跳转失败：找不到可执行文件");
    expect(navListTargets.mock.calls.length).toBe(loadCalls);
  });

  it("胶囊搜索框复用共享 SearchField：容器与输入类名符合内嵌输入规范", async () => {
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    const input = screen.getByLabelText("搜索快捷应用");
    const container = input.closest(".ui-search");
    expect(container?.classList.contains("search-box")).toBe(true);
    expect(container?.classList.contains("ui-search--capsule")).toBe(true);
    expect(input.classList.contains("input-embedded")).toBe(true);
  });

  it("删除按钮与启动按钮是并列兄弟，不存在 button 嵌套", async () => {
    navListTargets.mockResolvedValue([target("a", "Obsidian"), target("b", "Notion")]);
    const { container } = render(<AppsLite />);
    await screen.findByText("Obsidian");
    const slots = container.querySelectorAll(".cap-app-slot");
    expect(slots.length).toBe(2);
    for (const slot of Array.from(slots)) {
      const launch = slot.querySelector(".cap-app");
      // 启动按钮内部不允许再嵌任何按钮
      expect(launch?.querySelector("button")).toBeNull();
      // 删除是启动按钮的并列兄弟（同一 slot 内），不是嵌套
      const del = slot.querySelector(".cap-app-del");
      expect(del?.tagName).toBe("BUTTON");
      expect(launch?.parentElement).toBe(del?.parentElement);
    }
  });

  it("点击删除不会启动应用；取消不调用删除命令且保留应用项", async () => {
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "从快捷列表删除 Obsidian" }));
    expect(navNavigate).not.toHaveBeenCalled();
    await screen.findByText(/从快捷列表删除「Obsidian」/);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(navDeleteTarget).not.toHaveBeenCalled();
    expect(screen.getByText("Obsidian")).toBeTruthy();
  });

  it("确认删除调用 nav_delete_target，成功后移除并刷新任务关联", async () => {
    navListTargets.mockResolvedValueOnce([target("a", "Obsidian")]);
    navListTargets.mockResolvedValue([]);
    navDeleteTarget.mockResolvedValue(undefined);
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "从快捷列表删除 Obsidian" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除" }));
    await waitFor(() => expect(navDeleteTarget).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(screen.queryByText("Obsidian")).toBeNull());
    expect(navAllTaskLinks).toHaveBeenCalled();
    expect(navNavigate).not.toHaveBeenCalled();
    await screen.findByText("目标已删除");
  });

  it("删除失败保留应用项并显示具体原因", async () => {
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    navDeleteTarget.mockRejectedValue(new Error("database is locked"));
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "从快捷列表删除 Obsidian" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除" }));
    await screen.findByText(/删除失败/);
    expect(screen.getByText("Obsidian")).toBeTruthy();
  });

  it("删除成功但刷新失败：本地隐藏并提示部分成功，不误报删除失败", async () => {
    navListTargets.mockRejectedValue(new Error("ipc broken"));
    navDeleteTarget.mockResolvedValue(undefined);
    useNavigationStore.setState({
      targets: [target("a", "Obsidian")],
      targetsLoaded: true,
      targetsError: null,
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "从快捷列表删除 Obsidian" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.queryByText("Obsidian")).toBeNull());
    await screen.findByText("目标已删除，但列表刷新失败");
    expect(screen.queryByText(/删除失败/)).toBeNull();
  });

  it("目标已不存在（NOT_FOUND）按删除完成处理并刷新", async () => {
    navListTargets.mockResolvedValue([]);
    navDeleteTarget.mockRejectedValue({ code: "NOT_FOUND", message: "目标不存在" });
    useNavigationStore.setState({
      targets: [target("a", "Obsidian")],
      targetsLoaded: true,
      targetsError: null,
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "从快捷列表删除 Obsidian" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除" }));
    await screen.findByText("该快捷目标已不存在，列表已刷新");
    await waitFor(() => expect(screen.queryByText("Obsidian")).toBeNull());
  });

  it("启动进行中删除按钮禁用：不打开确认、不重复启动", async () => {
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    let resolveNavigate!: (value: Record<string, unknown>) => void;
    navNavigate.mockReturnValue(new Promise((resolve) => { resolveNavigate = resolve; }));
    render(<AppsLite />);
    await screen.findByText("Obsidian");

    fireEvent.click(screen.getByRole("button", { name: "启动 Obsidian" }));
    const del = screen.getByRole("button", {
      name: "从快捷列表删除 Obsidian",
    }) as HTMLButtonElement;
    await waitFor(() => expect(del.disabled).toBe(true));

    fireEvent.click(del);
    expect(screen.queryByText(/从快捷列表删除「Obsidian」/)).toBeNull();
    expect(navDeleteTarget).not.toHaveBeenCalled();
    expect(navNavigate).toHaveBeenCalledTimes(1);

    resolveNavigate({
      success: true,
      requested_action: "launch",
      actual_action: "launch",
      fallback_used: false,
      target_id: "a",
      verification_level: "launched",
    });
  });

  it("确认删除重复点击只调用一次后端命令", async () => {
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    let resolveDelete!: () => void;
    navDeleteTarget.mockReturnValue(new Promise<void>((resolve) => { resolveDelete = resolve; }));
    render(<AppsLite />);
    await screen.findByText("Obsidian");

    fireEvent.click(screen.getByRole("button", { name: "从快捷列表删除 Obsidian" }));
    const confirm = await screen.findByRole("button", { name: "删除" });
    fireEvent.click(confirm);
    await waitFor(() => expect(navDeleteTarget).toHaveBeenCalledTimes(1));

    // 删除进行中按钮禁用，重复点击不会再发一次请求
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirm);
    expect(navDeleteTarget).toHaveBeenCalledTimes(1);

    resolveDelete();
  });

  it.each([0, 1, 3, 4, 5, 7, 8, 11, 12, 16, 20])(
    "应用数量 %i 时加号参与网格布局：默认在末尾，与普通项共用同一单元结构",
    async (count) => {
      const list = Array.from({ length: count }, (_, i) => target(`a${i}`, `应用${i}`));
      useNavigationStore.setState({ targets: list, targetsLoaded: true, targetsError: null });
      render(<AppsLite />);
      if (count > 0) await screen.findByText("应用0");
      else await screen.findByText("尚未配置快捷应用");

      if (count === 0) {
        expect(screen.getByRole("button", { name: "添加应用" })).toBeTruthy();
        return;
      }

      const grid = document.querySelector(".cap-app-grid") as HTMLElement;
      expect(grid).toBeTruthy();
      // 普通应用各占一个 slot，加号是网格里的正式项（不是空态按钮/占位格）
      expect(document.querySelectorAll(".cap-app-slot")).toHaveLength(count);
      expect(grid.children.length).toBe(count + 1);

      const add = screen.getByRole("button", { name: "添加应用" });
      expect(grid.lastElementChild).toBe(add);
      // 与普通项共用 `.cap-app` 单元尺寸规范；纯图标，不靠文字撑高
      expect(add.className.split(/\s+/)).toEqual(
        expect.arrayContaining(["cap-app", "cap-app-add"]),
      );
      expect(add.textContent).toContain("添加");
      expect(add.querySelector(".cap-app-name")).toBeTruthy();
      expect(add.querySelector(".cap-app-avatar.is-add")).toBeTruthy();
    },
  );

  it("加号可排序：拖到第一个应用之前并持久化，重新挂载后位置保持", async () => {
    useNavigationStore.setState({
      targets: [target("a0", "应用0"), target("a1", "应用1"), target("a2", "应用2")],
      targetsLoaded: true,
    });
    const first = render(<AppsLite />);
    await screen.findByText("应用0");
    const grid = document.querySelector(".cap-app-grid") as HTMLElement;
    const add = screen.getByRole("button", { name: "添加应用" });
    const firstApp = screen.getByRole("button", { name: "启动 应用0" });

    const dataTransfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
    fireEvent.dragStart(add, { dataTransfer });
    fireEvent.dragOver(firstApp, { dataTransfer, clientX: 0 });
    fireEvent.drop(firstApp, { dataTransfer, clientX: 0 });

    expect((grid.firstElementChild as HTMLElement).dataset.gridId).toBe(APP_ADD_KEY);
    expect(readAppGridOrder()?.[0]).toBe(APP_ADD_KEY);

    first.unmount();
    render(<AppsLite />);
    const gridAgain = document.querySelector(".cap-app-grid") as HTMLElement;
    expect((gridAgain.firstElementChild as HTMLElement).dataset.gridId).toBe(APP_ADD_KEY);
  });

  it("加号可键盘排序：Alt+左方向键把它移到前一项之前并持久化", async () => {
    useNavigationStore.setState({
      targets: [target("a0", "应用0"), target("a1", "应用1")],
      targetsLoaded: true,
    });
    render(<AppsLite />);
    await screen.findByText("应用0");
    const add = screen.getByRole("button", { name: "添加应用" });
    fireEvent.keyDown(add, { key: "ArrowLeft", altKey: true });

    const order = readAppGridOrder() ?? [];
    expect(order).toEqual(["a0", APP_ADD_KEY, "a1"]);
    const grid = document.querySelector(".cap-app-grid") as HTMLElement;
    expect(
      Array.from(grid.children).map((el) => (el as HTMLElement).dataset.gridId),
    ).toEqual(["a0", APP_ADD_KEY, "a1"]);
  });

  it("搜索过滤不让加号无故跳到末尾：仍位于它前面匹配项之后", async () => {
    useNavigationStore.setState({
      targets: [target("a0", "应用0"), target("a1", "应用1"), target("a2", "应用2")],
      targetsLoaded: true,
    });
    // 手动顺序：加号在两个应用之间
    writeAppGridOrder(["a0", APP_ADD_KEY, "a1", "a2"]);
    render(<AppsLite />);
    await screen.findByText("应用0");

    fireEvent.change(screen.getByLabelText("搜索快捷应用"), { target: { value: "应用1" } });
    await waitFor(() => expect(screen.queryByText("应用0")).toBeNull());
    const grid = document.querySelector(".cap-app-grid") as HTMLElement;
    // 前面的 a0 被过滤掉，加号自然前移，而不是固定跳到匹配项之后
    expect(
      Array.from(grid.children).map((el) => (el as HTMLElement).dataset.gridId),
    ).toEqual([APP_ADD_KEY, "a1"]);
  });

  it("应用增删不让加号跳位：新增项追加在末尾，删除项被剪掉", async () => {
    useNavigationStore.setState({
      targets: [target("a0", "应用0"), target("a1", "应用1")],
      targetsLoaded: true,
    });
    writeAppGridOrder(["a0", APP_ADD_KEY, "a1"]);
    render(<AppsLite />);
    await screen.findByText("应用0");

    const readGrid = () =>
      Array.from(document.querySelector(".cap-app-grid")!.children).map(
        (el) => (el as HTMLElement).dataset.gridId,
      );
    expect(readGrid()).toEqual(["a0", APP_ADD_KEY, "a1"]);

    act(() => {
      useNavigationStore.setState({
        targets: [
          target("a0", "应用0"),
          target("a1", "应用1"),
          target("a2", "应用2"),
        ],
      });
    });
    await waitFor(() => expect(readGrid()).toEqual(["a0", APP_ADD_KEY, "a1", "a2"]));

    act(() => {
      useNavigationStore.setState({
        targets: [target("a1", "应用1"), target("a2", "应用2")],
      });
    });
    await waitFor(() => expect(readGrid()).toEqual([APP_ADD_KEY, "a1", "a2"]));
  });
});

describe("错误状态（读取失败绝不伪装成空态）", () => {
  it("任务列表读取失败且无旧数据 → 错误空态 + 重试（不是「暂无待办」）", async () => {
    listTasks.mockRejectedValue(new Error("db locked"));
    render(<TasksLite />);
    await screen.findByText("任务列表读取失败");
    expect(screen.queryByText("暂无任务")).toBeNull();

    listTasks.mockResolvedValueOnce([task("t1", "重试后拿到的任务", null)]);
    act(() => screen.getByRole("button", { name: "重试" }).click());
    await screen.findByText("重试后拿到的任务");
  });

  it("任务列表读取失败但有旧数据 → 旧列表保留 + 错误条", async () => {
    listTasks.mockResolvedValueOnce([task("t1", "先拿到的任务", null)]);
    render(<TasksLite />);
    await screen.findByText("先拿到的任务");
    // 模拟一次失败的实时刷新（store.refresh 顺带刷 lite）
    listTasks.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      await useTasksStore.getState().loadLite();
    });
    await screen.findByText("刷新失败，显示的是上次结果");
    expect(screen.getByText("先拿到的任务")).toBeTruthy();
    // 错误条上的重试可再次拉取
    listTasks.mockResolvedValueOnce([task("t1", "重试拿到的任务", null)]);
    act(() => screen.getByRole("button", { name: "重试读取任务列表" }).click());
    await screen.findByText("重试拿到的任务");
  });

  it("零任务不渲染完成进度条（无意义的 0% 不出现）", async () => {
    listTasks.mockResolvedValue([]);
    const { container } = render(<TasksLite />);
    await screen.findByText("暂无任务");
    expect(container.querySelector(".cap-progress")).toBeNull();
    // 有任务时进度条存在
    cleanup();
    listTasks.mockResolvedValue([task("t1", "有任务", null)]);
    const second = render(<TasksLite />);
    await screen.findByText("有任务");
    expect(second.container.querySelector(".cap-progress")).toBeTruthy();
  });
});
