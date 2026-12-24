/**
 * @vitest-environment jsdom
 */
//! 任务胶囊第一批能力：分段计数与筛选（含今日完成）、自然语言解析预览、
//! 快速提醒（与完整页同一份表单逻辑）、失败保留输入与内联反馈。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const {
  listTasks,
  taskStats,
  fetchTask,
  devProjectList,
  devProjectProbe,
  parseQuickAdd,
  createFromQuickAdd,
  createTask,
} = vi.hoisted(() => ({
  listTasks: vi.fn(),
  taskStats: vi.fn(),
  fetchTask: vi.fn(),
  devProjectList: vi.fn(),
  devProjectProbe: vi.fn(),
  parseQuickAdd: vi.fn(),
  createFromQuickAdd: vi.fn(),
  createTask: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    listTasks,
    taskStats,
    fetchTask,
    devProjectList,
    devProjectProbe,
    parseQuickAdd,
    createFromQuickAdd,
    createTask,
  };
});

import TasksLite from "./TasksLite";
import { useTasksStore } from "../../store/useTasksStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import type { Task, TaskStats } from "../../lib/bridge";

const STORAGE_KEY = "taskdock.capsule.tasks.sub.v1";

function task(id: string, title: string, over: Partial<Task> = {}): Task {
  return {
    id,
    title,
    description: "",
    priority: 1,
    status: "pending",
    category: "",
    tags: [],
    due_at: null,
    remind_at: null,
    advance_minutes: 0,
    recurrence: null,
    created_at: "2026-12-15T02:00:00.000Z",
    updated_at: "2026-12-15T02:00:00.000Z",
    completed_at: null,
    linked_agents: 0,
    ...over,
  };
}

function plainParsed(text: string) {
  return {
    title: text,
    due_at: null,
    recurrence: null,
    advance_minutes: null,
    matched: [],
    has_explicit_time: false,
    date_only: false,
  };
}

const STATS: TaskStats = {
  pending: 3,
  overdue: 1,
  due_today: 2,
  completed_today: 4,
  next_due_at: null,
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(STORAGE_KEY, "all");
  listTasks.mockReset();
  taskStats.mockReset();
  fetchTask.mockReset();
  devProjectList.mockReset();
  devProjectProbe.mockReset();
  parseQuickAdd.mockReset();
  createFromQuickAdd.mockReset();
  createTask.mockReset();

  listTasks.mockResolvedValue([]);
  taskStats.mockResolvedValue(STATS);
  fetchTask.mockRejectedValue(new Error("not found"));
  devProjectList.mockResolvedValue({ projects: [] });
  devProjectProbe.mockResolvedValue({ status: "missing" });
  parseQuickAdd.mockImplementation(async (text: string) => plainParsed(text));
  createFromQuickAdd.mockImplementation(async (text: string) => task("new", text));
  createTask.mockImplementation(async (input: { title: string; remind_at?: string | null }) =>
    task("rem", input.title, { remind_at: input.remind_at ?? null }),
  );

  useSettingsStore.setState({ settings: null });
  useUiStore.setState({ toasts: [] });
  useTasksStore.setState({
    tasks: [],
    stats: null,
    statsError: null,
    error: null,
    loading: false,
    filter: { view: "today", status: "pending", sort: "due" },
    lite: null,
    liteScope: "all",
    liteTarget: "all",
    liteSearch: "",
    liteSearchTarget: "",
    liteLoading: false,
    liteError: null,
    liteLimited: false,
    exitHolds: [],
  } as never);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("任务分段计数与今日完成", () => {
  it("统计作为分段计数展示；未加载/失败时不显示假数字", async () => {
    useTasksStore.setState({ stats: STATS });
    const { unmount } = render(<TasksLite />);
    await screen.findByRole("tab", { name: "待办" });
    const counts = Array.from(document.querySelectorAll(".cap-seg-btn")).map(
      (btn) => btn.querySelector(".cap-seg-count")?.textContent ?? null,
    );
    expect(counts).toEqual([null, "3", "2", "4", null, "1", null, null]);
    unmount();

    useTasksStore.setState({ stats: { ...STATS }, statsError: "boom" });
    render(<TasksLite />);
    await screen.findByRole("tab", { name: "待办" });
    expect(document.querySelector(".cap-seg-count")).toBeNull();
  });

  it("点击今日完成走已完成查询并按本地今天过滤，不混入昨日完成", async () => {
    useTasksStore.setState({ stats: STATS });
    const now = new Date();
    const todayDone = task("d1", "今天完成的事", {
      status: "completed",
      completed_at: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9).toISOString(),
    });
    const yesterdayDone = task("d2", "昨天完成的事", {
      status: "completed",
      completed_at: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 9).toISOString(),
    });
    listTasks.mockImplementation(async (args: { status?: string }) => {
      if (args.status === "completed") return [todayDone, yesterdayDone];
      return [];
    });
    render(<TasksLite />);
    await screen.findByText("暂无任务");

    act(() => screen.getByRole("tab", { name: "今日完成" }).click());
    await screen.findByText("今天完成的事");
    expect(screen.queryByText("昨天完成的事")).toBeNull();
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "all",
      status: "completed",
      sort: "completed",
      limit: 12,
      search: undefined,
    });
  });

  it("今日完成超过 12 条时显示截断提示", async () => {
    useTasksStore.setState({ stats: { ...STATS, completed_today: 15 } });
    const now = new Date();
    const baseMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8).getTime();
    const many = Array.from({ length: 13 }, (_, i) =>
      task(`td${i}`, `今天完成 ${i}`, {
        status: "completed",
        completed_at: new Date(baseMs + i * 60_000).toISOString(),
      }),
    );
    listTasks.mockImplementation(async (args: { status?: string }) => {
      if (args.status === "completed") return many;
      return [];
    });
    render(<TasksLite />);
    await screen.findByRole("tab", { name: "今日完成" });
    act(() => screen.getByRole("tab", { name: "今日完成" }).click());
    await screen.findByText("今天完成 0");
    expect(screen.getByText("仅显示今天最近 12 条已完成")).toBeTruthy();
    expect(screen.queryByText("今天完成 12")).toBeNull();
  });

  it("长期待办分段走后端 view=undated，只展示无截止时间的任务", async () => {
    const undatedTask = task("u1", "整理旧照片");
    const datedTask = task("s1", "交房租", { due_at: "2026-12-20T09:00:00.000Z" });
    listTasks.mockImplementation(async (args: { view?: string }) => {
      if (args.view === "undated") return [undatedTask];
      return [datedTask, undatedTask];
    });
    render(<TasksLite />);
    await screen.findByText("交房租");

    act(() => screen.getByRole("tab", { name: "长期待办" }).click());
    await screen.findByText("整理旧照片");
    expect(screen.queryByText("交房租")).toBeNull();
    expect(listTasks).toHaveBeenLastCalledWith({
      view: "undated",
      status: "pending",
      sort: "due",
      limit: 12,
    });
  });

  it("长期待办为空时给出该分段的专用空态", async () => {
    listTasks.mockResolvedValue([]);
    render(<TasksLite />);
    await screen.findByRole("tab", { name: "长期待办" });
    act(() => screen.getByRole("tab", { name: "长期待办" }).click());
    await screen.findByText("暂无长期待办");
  });
});

describe("分段条横向滚动（8 段溢出的收边）", () => {
  /** jsdom 无布局：给滚动容器钉上 500/300 的可滚范围。 */
  function pinScrollRange(scroller: HTMLElement) {
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 500 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 300 });
  }
  function rectOf(left: number, right: number): DOMRect {
    return {
      left,
      right,
      top: 0,
      bottom: 32,
      width: right - left,
      height: 32,
      x: left,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  }

  it("可滚的一侧才显示渐隐：起点淡右、滚到头淡左、中间两侧都淡", async () => {
    listTasks.mockResolvedValue([]);
    render(<TasksLite />);
    const tab = await screen.findByRole("tab", { name: "长期待办" });
    const scroller = tab.closest(".cap-seg--scroll") as HTMLElement;
    const wrap = scroller.parentElement as HTMLElement;
    pinScrollRange(scroller);

    fireEvent.scroll(scroller);
    await waitFor(() => expect(wrap.dataset.fadeRight).toBe("true"));
    expect(wrap.dataset.fadeLeft).toBeUndefined();

    scroller.scrollLeft = 200; // 滚到最右
    fireEvent.scroll(scroller);
    await waitFor(() => expect(wrap.dataset.fadeLeft).toBe("true"));
    expect(wrap.dataset.fadeRight).toBeUndefined();

    scroller.scrollLeft = 100; // 中间
    fireEvent.scroll(scroller);
    await waitFor(() => expect(wrap.dataset.fadeRight).toBe("true"));
    expect(wrap.dataset.fadeLeft).toBe("true");
  });

  it("鼠标滚轮在分段条上直接横滑，不按 Shift；Ctrl+滚轮不拦截", async () => {
    listTasks.mockResolvedValue([]);
    render(<TasksLite />);
    const tab = await screen.findByRole("tab", { name: "长期待办" });
    const scroller = tab.closest(".cap-seg--scroll") as HTMLElement;
    pinScrollRange(scroller);
    scroller.scrollLeft = 0;

    const allowed = fireEvent.wheel(scroller, { deltaY: 60 });
    expect(allowed).toBe(false); // preventDefault 已调用：不让纵向滚轮带着列表滚
    expect(scroller.scrollLeft).toBe(60);

    const ctrlAllowed = fireEvent.wheel(scroller, { deltaY: 60, ctrlKey: true });
    expect(ctrlAllowed).toBe(true);
    expect(scroller.scrollLeft).toBe(60);
  });

  it("切换分段时选中药丸两侧留出渐隐带（30px）；已完整可见就不动", async () => {
    listTasks.mockResolvedValue([]);
    render(<TasksLite />);
    const scheduledTab = await screen.findByRole("tab", { name: "日程" });
    const scroller = scheduledTab.closest(".cap-seg--scroll") as HTMLElement;
    const scrollBy = vi.fn();
    scroller.scrollBy = scrollBy;
    pinScrollRange(scroller);
    scroller.getBoundingClientRect = () => rectOf(0, 300);

    // 「日程」右缘在 320（超出可视区右侧 20px）→ 向右滚 20 + 30 的渐隐带
    scheduledTab.getBoundingClientRect = () => rectOf(240, 320);
    fireEvent.click(scheduledTab);
    await waitFor(() => expect(scrollBy).toHaveBeenCalledWith({ left: 50, behavior: "smooth" }));

    // 再点已经舒适可见的「全部」（8..48，离两侧都 > 30px）→ 不再滚动
    scrollBy.mockClear();
    const allTab = screen.getByRole("tab", { name: "全部" });
    allTab.getBoundingClientRect = () => rectOf(8, 48);
    fireEvent.click(allTab);
    await waitFor(() => expect(screen.getByRole("tab", { name: "全部" }).getAttribute("aria-selected")).toBe("true"));
    expect(scrollBy).not.toHaveBeenCalled();
  });
});

describe("任务快速添加解析预览", () => {
  it("普通标题直接创建；识别到截止时间/重复时先进入预览，确认后才落库", async () => {
    render(<TasksLite />);
    await screen.findByRole("tab", { name: "全部" });
    const input = screen.getByLabelText("快速添加任务") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "买牛奶" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(createFromQuickAdd).toHaveBeenCalledWith("买牛奶", null, null, null),
    );
    await waitFor(() => expect(input.value).toBe(""));

    const due = new Date();
    const dueIso = new Date(due.getTime() + 3600_000).toISOString();
    const rule = { freq: "daily", interval: 1, by_weekday: [], by_monthday: null };
    parseQuickAdd.mockResolvedValueOnce({
      title: "交周报",
      due_at: dueIso,
      recurrence: rule,
      advance_minutes: 15,
      matched: ["明天"],
      has_explicit_time: true,
      date_only: false,
    });
    createFromQuickAdd.mockResolvedValueOnce(task("n2", "交周报", { due_at: dueIso }));
    fireEvent.change(input, { target: { value: "明天下午3点交周报 每天提前15分钟" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const preview = await screen.findByRole("region", { name: "解析预览" });
    expect(preview.textContent).toContain("交周报");
    expect(preview.textContent).toContain("重复：每天");
    expect(preview.textContent).toContain("提前 15 分钟提醒");
    expect(createFromQuickAdd).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    await waitFor(() =>
      expect(createFromQuickAdd).toHaveBeenLastCalledWith(
        "交周报",
        expect.any(String),
        rule,
        15,
      ),
    );
    await waitFor(() => expect(screen.queryByRole("region", { name: "解析预览" })).toBeNull());
    expect(input.value).toBe("");
  });

  it("预览期间改写输入立即作废预览，不创建旧内容", async () => {
    parseQuickAdd.mockResolvedValueOnce({
      title: "交周报",
      due_at: new Date(Date.now() + 3600_000).toISOString(),
      recurrence: null,
      advance_minutes: null,
      matched: ["明天"],
      has_explicit_time: true,
      date_only: true,
    });
    render(<TasksLite />);
    await screen.findByRole("tab", { name: "全部" });
    const input = screen.getByLabelText("快速添加任务") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "明天交周报" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByRole("region", { name: "解析预览" });
    expect(createFromQuickAdd).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "明天交周报（改）" } });
    await waitFor(() => expect(screen.queryByRole("region", { name: "解析预览" })).toBeNull());
    expect(createFromQuickAdd).not.toHaveBeenCalled();
  });

  it("解析失败保留输入并内联报错；创建失败保留预览可重试", async () => {
    parseQuickAdd.mockRejectedValueOnce(new Error("解析服务不可用"));
    render(<TasksLite />);
    await screen.findByRole("tab", { name: "全部" });
    const input = screen.getByLabelText("快速添加任务") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "明天交周报" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("解析服务不可用")).toBeTruthy();
    expect(input.value).toBe("明天交周报");
    expect(createFromQuickAdd).not.toHaveBeenCalled();

    parseQuickAdd.mockResolvedValueOnce({
      title: "交周报",
      due_at: new Date(Date.now() + 3600_000).toISOString(),
      recurrence: null,
      advance_minutes: null,
      matched: ["明天"],
      has_explicit_time: true,
      date_only: true,
    });
    createFromQuickAdd.mockRejectedValueOnce(new Error("db locked"));
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByRole("region", { name: "解析预览" });
    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    expect(await screen.findByText("db locked")).toBeTruthy();
    expect(screen.getByRole("region", { name: "解析预览" })).toBeTruthy();
    expect(input.value).toBe("明天交周报");
  });
});

describe("任务快速提醒", () => {
  it("预设时长创建提醒并内联提示，失败不写全局 toast", async () => {
    render(<TasksLite />);
    await screen.findByRole("tab", { name: "全部" });
    fireEvent.click(screen.getByRole("button", { name: "快速提醒" }));
    const panel = await screen.findByRole("region", { name: "快速提醒" });
    expect(panel).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "10 分钟" }));
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    const arg = createTask.mock.calls[0][0];
    expect(arg.title).toBe("快速提醒");
    expect(new Date(arg.remind_at).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(await screen.findByText(/已创建提醒「快速提醒」/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("region", { name: "快速提醒" })).toBeNull());
    expect(useUiStore.getState().toasts.some((t) => (t.message ?? "").includes("已创建提醒"))).toBe(false);
  });

  it("自定义 0 时 0 分就地报错不发请求", async () => {
    render(<TasksLite />);
    await screen.findByRole("tab", { name: "全部" });
    fireEvent.click(screen.getByRole("button", { name: "快速提醒" }));
    await screen.findByRole("region", { name: "快速提醒" });
    fireEvent.click(screen.getByRole("button", { name: "自定义…" }));
    const hour = screen.getByLabelText("自定义小时");
    const minute = screen.getByLabelText("自定义分钟");
    fireEvent.change(hour, { target: { value: "0" } });
    fireEvent.change(minute, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "开始" }));
    expect(await screen.findByText("至少 1 分钟后提醒")).toBeTruthy();
    expect(createTask).not.toHaveBeenCalled();
  });
});
