// @vitest-environment jsdom
//! 工作台首页 v2：无项目可用、真实数据区块、快速操作分发与项目卡打开。
//! 不依赖任何主窗口状态；不测具体问候语（随时间变化）。
//!
//! 2026-11-24 响应式专项补充：
//! - 页头 / 卡片标题行的判据必须是 `.wb-content` **容器查询**，不是窗口宽度
//!   （jsdom 不求值 CSS，这里用 CSS 文本契约锁规则；真实几何由 Playwright 取证）；
//! - 被省略号截断的名称要能查看全文（悬停 + 键盘聚焦，复用全局 `data-tip`）；
//! - 日期走 i18n 格式化，跨午夜后「今日」判定必须重算。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ComponentProps } from "react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** 可变的 store 状态：新用例需要真实任务/工作流行来验证提示与跨日筛选。 */
const h = vi.hoisted(() => ({
  tasks: [] as unknown[],
  stats: { pending: 4, overdue: 1 },
  workflows: [] as unknown[],
  activeRunDetail: null,
  loadWorkflows: vi.fn(async () => {}),
  refreshActive: vi.fn(async () => {}),
  openWorkbench: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  h.tasks = [];
  h.workflows = [];
  h.openWorkbench.mockReset().mockResolvedValue({ ok: true, pending: false, status: "succeeded" });
});

vi.mock("../store/useTasksStore", () => ({
  useTasksStore: (selector: (state: unknown) => unknown) => selector(h),
}));
vi.mock("../store/useAgentsStore", () => ({
  useAgentsStore: (selector: (state: unknown) => unknown) =>
    selector({
      snapshot: {
        live_summary: { running: 2, waiting: 1, failed: 0 },
        runs: [],
        sessions: [],
      },
      snapshotError: null,
      load: vi.fn(),
    }),
}));
vi.mock("../store/useWorkflowsStore", () => ({
  useWorkflowsStore: (selector: (state: unknown) => unknown) => selector(h),
}));

import WorkbenchHome from "./WorkbenchHome";
import { formatLocalizedDate } from "../i18n/format";
import * as bridge from "../lib/bridge";
import type { WorkspaceProject } from "../lib/bridge";
import { useShelfStore } from "../store/useShelfStore";
import { TaskNavigationContext } from "./taskNavigation";
import { WorkbenchPageActiveContext } from "../lib/windowHost";
import { WorkbenchDetailHostProvider } from "./pageDetail";

function project(overrides: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return {
    id: "p1",
    name: "示例项目",
    kind: "development",
    status: "active",
    rootPath: "D:\\Projects\\demo",
    rootExists: true,
    devProjectId: null,
    devProjectExists: false,
    devProjectName: null,
    note: "",
    itemCount: 3,
    taskLinkCount: 2,
    createdAt: "2026-11-14T00:00:00Z",
    updatedAt: "2026-11-14T00:00:00Z",
    ...overrides,
  };
}

function renderHome({ active = true, ...overrides }: Partial<ComponentProps<typeof WorkbenchHome>> & { active?: boolean } = {}) {
  const page = (visible: boolean) => (
    <WorkbenchPageActiveContext.Provider value={visible}>
      <TaskNavigationContext.Provider value={(taskId) => {
        const initial = h.openWorkbench({ tab: "tasks", taskId });
        return { initial, settled: initial, acknowledge: () => {} };
      }}>
        <WorkbenchDetailHostProvider host={document.body}>
          <WorkbenchHome
            projects={[]}
            projectsLoading={false}
            onNavigate={vi.fn()}
            onSelectProjectAndOpen={vi.fn()}
            onCreateProject={vi.fn()}
            onQuickAddTask={vi.fn()}
            {...overrides}
          />
        </WorkbenchDetailHostProvider>
      </TaskNavigationContext.Provider>
    </WorkbenchPageActiveContext.Provider>
  );
  const view = render(page(active));
  return (visible: boolean) => view.rerender(page(visible));
}

describe("WorkbenchHome", () => {
  it("同名同状态的今日与最近任务显示不同描述，唯一标题不增加辨识行", () => {
    const due_at = "2026-01-01T00:00:00Z";
    h.tasks = [task({ id: "a", title: "同名任务", description: "检查导出结果", due_at }), task({ id: "b", title: "同名任务", description: "复查移动端回执", due_at }), task({ id: "unique", title: "唯一任务", due_at })];
    renderHome();
    for (const title of ["今日重点", "最近任务"]) {
      const section = screen.getByRole("region", { name: title });
      expect(within(section).getByRole("button", { name: /同名任务 检查导出结果/ })).toBeTruthy();
      expect(within(section).getByRole("button", { name: /同名任务 复查移动端回执/ })).toBeTruthy();
      expect(within(section).getByRole("button", { name: /唯一任务/ }).querySelector(".wb-row-hint")).toBeNull();
    }
  });

  it("同名任务没有可区分的简短描述时显示不同任务 ID", () => {
    h.tasks = [task({ id: "a", title: "同名任务", description: "相同描述" }), task({ id: "b", title: "同名任务", description: "相同描述" })];
    renderHome();
    const section = screen.getByRole("region", { name: "最近任务" });
    expect(within(section).getByRole("button", { name: /同名任务 任务 ID：a/ })).toBeTruthy();
    expect(within(section).getByRole("button", { name: /同名任务 任务 ID：b/ })).toBeTruthy();
  });

  it("今日重点与最近任务中的同名行都按各自 ID 打开", async () => {
    h.tasks = [task({ id: "same-a", title: "同名任务", due_at: "2026-01-01T00:00:00Z" }), task({ id: "same-b", title: "同名任务" })];
    renderHome();
    const focus = screen.getByRole("region", { name: "今日重点" });
    await act(async () => { fireEvent.click(within(focus).getAllByRole("button", { name: /同名任务/ })[0]); });
    expect(h.openWorkbench).toHaveBeenLastCalledWith({ tab: "tasks", taskId: "same-a" });
    const recent = screen.getByRole("region", { name: "最近任务" });
    await act(async () => { fireEvent.click(within(recent).getAllByRole("button", { name: /同名任务/ })[1]); });
    expect(h.openWorkbench).toHaveBeenLastCalledWith({ tab: "tasks", taskId: "same-b" });
  });

  it("任务打开失败时首页保留可见原因，按钮可重试", async () => {
    h.tasks = [task()];
    h.openWorkbench.mockResolvedValue({ ok: false, pending: false, status: "failed", error: "该任务已删除，无法打开" });
    const onNavigate = vi.fn();
    renderHome({ onNavigate });
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /示例任务/ })[0]); });
    expect(screen.getByRole("status").textContent).toBe("该任务已删除，无法打开");
    expect(onNavigate).not.toHaveBeenCalled();
    expect((screen.getAllByRole("button", { name: /示例任务/ })[0] as HTMLButtonElement).disabled).toBe(false);
  });

  it("没有项目也能渲染问候、空态与真实 Agent 计数", () => {
    renderHome();

    expect(screen.getByText(/上午好|下午好|晚上好/)).toBeTruthy();
    expect(screen.getByText(/还没有工作空间项目/)).toBeTruthy();
    expect(screen.getByText(/等待 1/)).toBeTruthy();
    expect(screen.getByText(/失败 0/)).toBeTruthy();
    expect(screen.getByText(/今天没有待办任务/)).toBeTruthy();
    expect(screen.getByText(/还没有登记工作流/)).toBeTruthy();
  });

  it("项目卡点击后交给 shell 选择并打开项目页", () => {
    const onSelectProjectAndOpen = vi.fn();
    renderHome({ onSelectProjectAndOpen, projects: [project()] });

    expect(screen.getByText("示例项目")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /示例项目/ }));
    expect(onSelectProjectAndOpen).toHaveBeenCalledWith("p1");
  });

  it("首页右栏标明今日重点详情，区分全局当前任务和同页列表", () => {
    h.tasks = [task({ due_at: "2026-01-01T00:00:00Z" })];
    renderHome();
    const detail = screen.getByRole("region", { name: "今日重点详情" });
    expect(within(detail).getByText("示例任务")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "当前任务详情" })).toBeNull();
  });

  const counts = {
    total: 3, file_count: 2, image_count: 1, folder_count: 0, link_count: 0, text_count: 0,
    managed_bytes: 0, disk_bytes: 0, quota_mb: 0,
  };

  it("仅在进入首页时读工作流，快照变化不重读，离开后不再追查活动运行", async () => {
    let finish!: () => void;
    h.loadWorkflows.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const show = renderHome({ active: false });
    expect(h.loadWorkflows).not.toHaveBeenCalled();
    show(true);
    show(true);
    expect(h.loadWorkflows).toHaveBeenCalledTimes(1);
    show(false);
    await act(async () => finish());
    expect(h.refreshActive).not.toHaveBeenCalled();
    await act(async () => show(true));
    expect(h.refreshActive).toHaveBeenCalledTimes(1);
  });

  it("资源概览随首页恢复重读，失败后恢复，旧请求不覆盖新计数", async () => {
    let finish!: (value: typeof counts) => void;
    const stats = vi.spyOn(bridge, "shelfStats")
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValueOnce(counts);
    const show = renderHome({ active: false });
    expect(stats).not.toHaveBeenCalled();
    show(true);
    show(false);
    await act(async () => show(true));
    expect(screen.getByText(/资源统计暂不可用/)).toBeTruthy();
    show(false);
    await act(async () => show(true));
    await act(async () => finish({ ...counts, file_count: 0 }));
    expect(screen.getByRole("button", { name: "文件 2" })).toBeTruthy();
  });

  it("资源概览五行打开对应实际暂存分类，计数为零也可访问", async () => {
    const onNavigate = vi.fn();
    vi.spyOn(bridge, "shelfStats").mockResolvedValue(counts);
    const shelfList = vi.spyOn(bridge, "shelfList").mockResolvedValue({ items: [], total: 0 });
    const original = useShelfStore.getState();
    try {
      renderHome({ onNavigate });
      const overview = await screen.findByRole("region", { name: "资源概览" });
      for (const [label, kind, count] of [
        ["文件", "file", 2], ["图片", "image", 1], ["文件夹", "folder", 0],
        ["链接", "link", 0], ["文本", "text", 0],
      ] as const) {
        useShelfStore.setState({
          filter: { search: "old", group_id: "old-group", kind: "all", favorite_only: true },
          selectedIds: ["old"], detailId: "old",
        });
        const button = await within(overview).findByRole("button", { name: new RegExp("^" + label + "\\s+" + count + "$") });
        await act(async () => { fireEvent.click(button); });
        expect(onNavigate).toHaveBeenLastCalledWith("shelf");
        expect(useShelfStore.getState().filter).toEqual({
          kind, search: "", group_id: "all", favorite_only: false,
        });
        expect(useShelfStore.getState().detailId).toBeNull();
        expect(useShelfStore.getState().selectedIds).toEqual([]);
        expect(shelfList).toHaveBeenLastCalledWith(expect.objectContaining({
          kind, search: undefined, group_id: "all", favorite_only: false, offset: 0,
        }));
      }
      expect(shelfList).toHaveBeenCalledTimes(5);
    } finally {
      useShelfStore.setState(original);
    }
  });

  it.each([
    ["新建任务", "onQuickAddTask", []],
    ["新建项目", "onCreateProject", []],
    ["查看工作流", "onNavigate", ["workflows"]],
    ["查看 Agent", "onNavigate", ["agents"]],
    ["打开暂存架", "onNavigate", ["shelf"]],
  ] as const)("快速操作「%s」分发到 %s", (name, action, args) => {
    const handler = vi.fn();
    renderHome({ [action]: handler });
    fireEvent.click(screen.getByRole("button", { name }));
    expect(handler).toHaveBeenCalledExactlyOnceWith(...args);
  });
});

/* ── 响应式判据：容器查询（2026-11-24） ─────────────────────────────── */

const HOME_CSS = readFileSync(
  resolve(process.cwd(), "src/workbench/workbench.css"),
  "utf8",
);
const HOME_SRC = readFileSync(
  resolve(process.cwd(), "src/workbench/WorkbenchHome.tsx"),
  "utf8",
);

/** 取 `@media/@container` 指令的整块（花括号配对，含嵌套规则）。 */
function directiveBlock(css: string, at: number): string {
  const start = css.indexOf("{", at);
  let depth = 0;
  for (let i = start; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  return "";
}

function blocksOf(css: string, prelude: string): string[] {
  const out: string[] = [];
  let at = css.indexOf(prelude);
  while (at >= 0) {
    out.push(directiveBlock(css, at));
    at = css.indexOf(prelude, at + prelude.length);
  }
  return out;
}

/** 去掉注释再扫描指令块：说明文字里会引用 `@media (max-width: 560px)` 本身。 */
const HOME_CSS_RULES = HOME_CSS.replace(/\/\*[\s\S]*?\*\//g, "");

describe("首页页头与卡片标题按内容容器响应", () => {
  const containerBlocks = blocksOf(HOME_CSS_RULES, "@container wb-content (max-width: 560px)");
  const windowBlocks = blocksOf(HOME_CSS_RULES, "@media (max-width: 560px)");

  it("首页专属规则在 wb-content 容器查询里，断点沿用 560", () => {
    expect(containerBlocks.length).toBeGreaterThan(0);
    const joined = containerBlocks.join("\n");
    for (const selector of [
      ".wb-home-head",
      ".wb-home-head-main",
      ".wb-home-date",
      ".wb-home-greeting",
      ".wb-panel-head",
      ".wb-panel-head h3",
      ".wb-panel-more",
    ]) {
      expect(joined, `${selector} 应随内容区宽度响应`).toContain(selector);
    }
  });

  it("窗口级媒体查询不再判断首页（顶栏/搜索/窗口控制仍属窗口级）", () => {
    for (const block of windowBlocks) {
      expect(block).not.toContain(".wb-home-head");
      expect(block).not.toContain(".wb-home-greeting");
      expect(block).not.toContain(".wb-home-date");
      expect(block).not.toContain(".wb-panel-head");
    }
    const last = windowBlocks[windowBlocks.length - 1] ?? "";
    expect(last).toContain(".wb-topbar");
    expect(last).toContain(".wb-window-controls");
    expect(last).toContain(".wb-search-field");
  });

  it("标题可换行、日期可压缩，不用固定宽度硬撑", () => {
    expect(HOME_CSS).toMatch(/\.wb-panel-head h3 \{[^}]*min-width: 0;/);
    expect(containerBlocks.join("\n")).toMatch(
      /\.wb-panel-head h3 \{[^}]*white-space: normal;/,
    );
    expect(HOME_CSS).toMatch(/\.wb-home-date \{[^}]*max-width: 100%;/);
    expect(HOME_CSS).toMatch(/\.wb-home-date-text \{[^}]*overflow-wrap: anywhere;/);
    expect(HOME_CSS).not.toMatch(/\.wb-home-date \{[^}]*width: \d+px/);
    // 窄内容区日期换到第二行（order: 2），不与问候语抢宽度。
    expect(containerBlocks.join("\n")).toMatch(/\.wb-home-date \{[^}]*order: 2;/);
  });

  it("保留首页网格架构，不用 ResizeObserver 代替容器查询", () => {
    expect(HOME_SRC).toContain('className="wb-home-grid ui-adaptive-grid"');
    expect(HOME_SRC).toContain("wb-panel wb-panel--");
    expect(HOME_SRC).not.toContain("ResizeObserver");
    expect(HOME_CSS).toContain("@container wb-content");
    // 宽内容区仍是六列构图（容器 ≥940px）。
    expect(HOME_CSS).toMatch(/@container wb-content \(min-width: 940px\)/);
    expect(HOME_CSS).toMatch(
      /@container wb-content \(max-width: 560px\)[\s\S]*?\.wb-home-grid \{/,
    );
  });
});

/* ── 长内容可查看：截断名称给完整提示 ─────────────────────────────── */

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: "t1",
    title: "示例任务",
    description: "",
    status: "pending",
    priority: 2,
    due_at: null,
    created_at: "2026-11-20T02:00:00Z",
    updated_at: "2026-11-20T02:00:00Z",
    ...overrides,
  };
}

/** jsdom 没有布局：显式模拟「省略号真的截断了」的几何。 */
function fakeClipped(el: HTMLElement, scroll = 480, client = 140) {
  Object.defineProperty(el, "scrollWidth", { value: scroll, configurable: true });
  Object.defineProperty(el, "clientWidth", { value: client, configurable: true });
}

function fakeFits(el: HTMLElement, width = 140) {
  Object.defineProperty(el, "scrollWidth", { value: width, configurable: true });
  Object.defineProperty(el, "clientWidth", { value: width, configurable: true });
}

describe("首页名称截断提示", () => {
  const LONG = "跨模块对齐的超长名称 / English / C:\\deep\\path\\to\\file.md";

  it("任务行：悬停与键盘聚焦都能看到全名，点击携带精确任务 ID", async () => {
    h.tasks = [task({ id: "t-long", title: LONG })];
    const onNavigate = vi.fn();
    renderHome({ onNavigate });

    const row = document.querySelector(".wb-row") as HTMLButtonElement;
    expect(row).toBeTruthy();
    fakeClipped(row.querySelector(".wb-row-title") as HTMLElement);

    fireEvent.mouseOver(row);
    expect(row.getAttribute("data-tip")).toBe(LONG);

    fireEvent.mouseOut(row);
    expect(row.hasAttribute("data-tip")).toBe(false);

    act(() => row.focus());
    expect(row.getAttribute("data-tip")).toBe(LONG);
    act(() => row.blur());
    expect(row.hasAttribute("data-tip")).toBe(false);

    fireEvent.click(row);
    await waitFor(() => expect(h.openWorkbench).toHaveBeenCalledWith({ tab: "tasks", taskId: "t-long" }));
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("项目卡与工作流：同一套提示，不新增固定宽度", () => {
    h.workflows = [
      {
        id: "w1",
        name: "每日构建与发布流水线（含多环境校验）",
        last_run_at: "2026-11-23T10:00:00Z",
      },
    ];
    renderHome({ projects: [project({ name: LONG })] });

    const card = document.querySelector(".wb-pcard") as HTMLButtonElement;
    fakeClipped(card.querySelector(".wb-pcard-name span") as HTMLElement);
    fireEvent.mouseOver(card);
    expect(card.getAttribute("data-tip")).toBe(LONG);

    const wf = document.querySelector(".wb-wf-row") as HTMLButtonElement;
    fakeClipped(wf.querySelector(".wb-wf-name") as HTMLElement);
    act(() => wf.focus());
    expect(wf.getAttribute("data-tip")).toBe("每日构建与发布流水线（含多环境校验）");
  });

  it("名称完整显示时不挂提示（避免浮层噪声）", () => {
    h.tasks = [task({ id: "t-short", title: "短标题" })];
    renderHome();
    const row = document.querySelector(".wb-row") as HTMLButtonElement;
    fakeFits(row.querySelector(".wb-row-title") as HTMLElement);
    fireEvent.mouseOver(row);
    expect(row.hasAttribute("data-tip")).toBe(false);
  });
});

/* ── 日期本地化与跨午夜 ─────────────────────────────────────────── */

describe("首页日期", () => {
  it("走 Task Dock 的 i18n 格式化，而不是系统默认语言", () => {
    renderHome();
    const text = document.querySelector(".wb-home-date-text")?.textContent ?? "";
    expect(text).toBe(
      formatLocalizedDate(new Date(), {
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "long",
      }),
    );
    // 组件源码不再直接调用系统 locale 版本。
    expect(HOME_SRC).not.toContain("toLocaleDateString");
  });

  it.each([false, true])("跨午夜后日期与「今日」判定更新，期间切出首页 %s", (leave) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T23:59:00+08:00"));
    h.tasks = [
      task({ id: "t-tonight", title: "今晚交付", due_at: "2026-11-24T18:00:00+08:00" }),
    ];
    const show = renderHome();

    const before = document.querySelector(".wb-home-date-text")?.textContent ?? "";
    expect(before).toContain("2026");
    expect(screen.getByText("今天")).toBeTruthy();
    if (leave) {
      show(false);
      expect(vi.getTimerCount()).toBe(0);
    }

    // 跨过午夜：系统时钟前进 2 分钟，同时触发到下一个整点的 timeout。
    act(() => {
      vi.setSystemTime(new Date("2026-11-25T00:01:00+08:00"));
      vi.advanceTimersByTime(90_000);
    });

    if (leave) show(true);
    const after = document.querySelector(".wb-home-date-text")?.textContent ?? "";
    expect(after).not.toBe(before);
    expect(after).toContain("25");
    expect(screen.getByText("已逾期")).toBeTruthy();
    expect(screen.queryByText("今天")).toBeNull();
  });
});
