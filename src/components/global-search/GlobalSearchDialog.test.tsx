//! GlobalSearchDialog 组件测试：渲染 / 键盘导航 / Escape 弹层 / 分类切换 / 最近搜索。
/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const globalSearchMock = vi.fn();

vi.mock("../../lib/globalSearchBridge", () => ({
  GLOBAL_SEARCH_CATEGORIES: [
    "tasks",
    "clipboard",
    "capture",
    "shelf",
    "apps",
    "agents",
    "workspace",
    "planning",
  ],
  GLOBAL_SEARCH_SCOPE_CATEGORIES: ["tasks", "shelf", "workspace", "planning"],
  GLOBAL_SEARCH_CATEGORY_LABELS: {
    all: "全部",
    tasks: "任务",
    clipboard: "剪贴板",
    capture: "收集箱",
    shelf: "文件暂存",
    apps: "应用",
    agents: "Agent",
    workspace: "工作现场",
    planning: "规划中心",
  },
  GLOBAL_SEARCH_KIND_LABELS: { task: "任务", session: "会话" },
  globalSearch: (...args: unknown[]) => globalSearchMock(...args),
  RECENT_SEARCH_KEY: "taskdock.global_search.recent",
  RECENT_SEARCH_MAX: 10,
  loadRecentSearches: () => ["历史搜索词"],
  saveRecentSearch: (q: string, xs: string[]) => [q, ...xs],
  persistRecentSearches: () => {},
  clearRecentSearches: () => {},
}));

vi.mock("../../lib/navigation", () => ({ navNavigate: vi.fn(() => Promise.resolve({})) }));
vi.mock("../../lib/globalSearchComponents", () => ({
  COMPONENT_SEARCH_LIMIT: 6,
  searchBuiltinComponents: vi.fn(async () => []),
  mergeComponentSearchResults: (response: unknown) => response,
}));
vi.mock("../../hooks/useGlobalSearchShortcut", () => ({ useGlobalSearchShortcut: () => {} }));

import { GlobalSearchDialog } from "./GlobalSearchDialog";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { useUiStore } from "../../store/useUiStore";
import { useScenarioStore } from "../../store/useScenarioStore";
import { useWorkflowsStore } from "../../store/useWorkflowsStore";

beforeEach(() => {
  useGlobalSearchStore.setState({
    open: false,
    query: "",
    activeCategory: "all",
    scopeProjectId: null,
    scopeProjectName: null,
    scopeDefaultProjectId: null,
    scopeDefaultProjectName: null,
    results: null,
    loading: false,
    error: null,
    activeIndex: 0,
    recent: [],
    pendingLocate: null,
    notice: null,
    // R13: 清空按钮用例会走真实 setQuery → refreshCommands；命令组是本地过滤
    // 结果而不是用例间常量，必须在每个用例前归零，否则会污染键盘序与空态判定。
    commands: [],
    phrase: null,
    phraseArmed: null,
  });
});

afterEach(() => cleanup());

const openWithResults = () => {
  useGlobalSearchStore.setState({
    open: true,
    query: "登录",
    results: {
      query: "登录",
      total_returned: 2,
      groups: [
        {
          category: "tasks",
          has_more: false,
          items: [
            {
              id: "t1", category: "tasks", kind: "task", title: "修复登录页面异常",
              subtitle: "bug", snippet: "登录页 500", occurred_at: "2026-11-01T10:00:00Z",
              status: "pending", priority: 1, target_id: "t1", parent_id: null, workspace_project_id: null,
            },
            {
              id: "t2", category: "tasks", kind: "task", title: "登录模块优化",
              subtitle: "ui", snippet: "", occurred_at: null,
              status: "completed", priority: 2, target_id: "t2", parent_id: null, workspace_project_id: null,
            },
          ],
        },
      ],
    },
  });
};

describe("弹窗渲染", () => {
  it("open=false 不渲染面板", () => {
    render(<GlobalSearchDialog />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("清空按钮：清空关键词并把焦点留在输入框（R13）", () => {
    useGlobalSearchStore.setState({ open: true, query: "登录" });
    render(<GlobalSearchDialog />);
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(useGlobalSearchStore.getState().query).toBe("");
    expect(document.activeElement).toBe(input);
  });

  it("清空 = 回到默认浏览态：分类同时回到「全部」", () => {
    useGlobalSearchStore.setState({ open: true, query: "登录", activeCategory: "tasks" });
    render(<GlobalSearchDialog />);
    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(useGlobalSearchStore.getState().activeCategory).toBe("all");
    // 命令组随之回来（否则停在数据分类的空面板只剩一句「输入关键词开始搜索」）
    expect(document.querySelector(".gs-commands")).toBeTruthy();
  });

  it("重开保留关键词时整段选中：直接打字就是替换，不用先手动全选", async () => {
    useGlobalSearchStore.setState({ open: false, query: "登录" });
    render(<GlobalSearchDialog />);
    useGlobalSearchStore.setState({ open: true });
    const input = (await screen.findByRole("textbox", { name: "搜索关键词" })) as HTMLInputElement;
    await waitFor(() => {
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(2);
    });
  });

  it("输入框只保留右侧清除按钮：空内容不显示，不再有单独的关闭按钮", () => {
    useGlobalSearchStore.setState({ open: true, query: "" });
    render(<GlobalSearchDialog />);
    expect(screen.queryByRole("button", { name: "清空搜索" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭搜索" })).toBeNull();
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    fireEvent.change(input, { target: { value: "登录" } });
    // 输入行只有这一枚 X，点击即清空输入框内容
    expect(document.querySelectorAll(".gs-input-row .gs-iconbtn")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(useGlobalSearchStore.getState().query).toBe("");
    expect(screen.queryByRole("button", { name: "清空搜索" })).toBeNull();
  });

  it("模态形态关闭：点击遮罩空白处关闭弹窗（不再依赖输入行关闭按钮）", () => {
    useGlobalSearchStore.setState({ open: true, query: "" });
    render(<GlobalSearchDialog />);
    const mask = document.querySelector(".gs-mask")!;
    fireEvent.mouseDown(mask);
    expect(useGlobalSearchStore.getState().open).toBe(false);
  });

  it("打开后渲染输入框、分类行与结果分组", () => {
    openWithResults();
    render(<GlobalSearchDialog />);
    expect(screen.getByRole("dialog", { name: "全局搜索" })).toBeTruthy();
    expect(screen.getByRole("listbox", { name: "搜索结果" })).toBeTruthy();
    // portal 渲染到 document.body；标题被高亮拆分成多个文本节点，按结果 id 定位
    const row = document.querySelector('[data-gs-id="t1"]');
    expect(row).toBeTruthy();
    expect(row?.textContent).toContain("修复登录页面异常");
    expect(screen.getByText("任务", { selector: ".gs-group-head span" })).toBeTruthy();
    // 关键词高亮
    expect(document.querySelector(".gs-hit")).toBeTruthy();
  });

  it("项目作用域：只露出项目相关分类、显示范围并提供「搜索全部」退出", () => {
    useGlobalSearchStore.setState({
      open: true,
      scopeProjectId: "wp1",
      scopeProjectName: "群生纪",
      scopeDefaultProjectId: "wp1",
      scopeDefaultProjectName: "群生纪",
    });
    render(<GlobalSearchDialog />);
    const scope = screen.getByRole("status");
    expect(scope.textContent).toContain("当前项目内搜索");
    expect(scope.textContent).toContain("群生纪");
    // 无项目关联的分类不暴露（否则点击只会得到必然为空的列表）。
    expect(screen.queryByRole("tab", { name: "剪贴板" })).toBeNull();
    expect(screen.getByRole("tab", { name: "任务" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "文件暂存" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "规划中心" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "搜索全部" }));
    expect(useGlobalSearchStore.getState().scopeProjectId).toBeNull();
    expect(screen.getByRole("tab", { name: "剪贴板" })).toBeTruthy();
    // 暂停后残留默认作用域：可直接收回，不必关窗重开。
    const resume = screen.getByRole("button", { name: /仅当前项目/ });
    fireEvent.click(resume);
    expect(useGlobalSearchStore.getState().scopeProjectId).toBe("wp1");
    expect(screen.queryByRole("tab", { name: "剪贴板" })).toBeNull();
  });

  it("空结果与错误态、加载态分别展示", () => {
    useGlobalSearchStore.setState({ open: true, query: "xyz", results: { query: "xyz", groups: [], total_returned: 0 } });
    render(<GlobalSearchDialog />);
    expect(screen.getByText("没有匹配的结果")).toBeTruthy();
    cleanup();
    useGlobalSearchStore.setState({ open: true, query: "xyz", error: "boom" });
    render(<GlobalSearchDialog />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试搜索" })).toBeTruthy();
  });

  it("最近搜索：空查询时显示历史并可清除", () => {
    useGlobalSearchStore.setState({ open: true, query: "", recent: ["历史搜索词"] });
    render(<GlobalSearchDialog />);
    expect(screen.getByText("历史搜索词")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除最近搜索" }));
    expect(useGlobalSearchStore.getState().recent).toEqual([]);
  });
});

describe("键盘交互", () => {
  it("ArrowDown/ArrowUp 移动选中且循环", () => {
    openWithResults();
    render(<GlobalSearchDialog />);
    const mask = document.querySelector(".gs-mask")!;
    expect(useGlobalSearchStore.getState().activeIndex).toBe(0);
    fireEvent.keyDown(mask, { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(1);
    fireEvent.keyDown(mask, { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(0); // 循环
    fireEvent.keyDown(mask, { key: "ArrowUp" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(1);
  });

  it("Enter 打开当前选中结果（记录跳转意图）", () => {
    openWithResults();
    render(<GlobalSearchDialog />);
    const mask = document.querySelector(".gs-mask")!;
    fireEvent.keyDown(mask, { key: "Enter" });
    const s = useGlobalSearchStore.getState();
    expect(s.pendingLocate?.id).toBe("t1");
    expect(s.open).toBe(false);
  });

  it("Escape 经 overlay 栈关闭弹窗", () => {
    openWithResults();
    render(<GlobalSearchDialog />);
    const mask = document.querySelector(".gs-mask")!;
    // overlayStack 在 document 捕获阶段分发 Escape
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(useGlobalSearchStore.getState().open).toBe(false);
    void mask;
  });
  it("输入法组合中的 Enter 只确认候选，不打开结果；组合结束后 Enter 正常打开", () => {
    openWithResults();
    render(<GlobalSearchDialog />);
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    const mask = document.querySelector(".gs-mask")!;

    fireEvent.compositionStart(input);
    fireEvent.keyDown(mask, { key: "Enter", isComposing: true });
    expect(useGlobalSearchStore.getState().open).toBe(true);
    expect(useGlobalSearchStore.getState().pendingLocate).toBeNull();

    fireEvent.compositionEnd(input);
    // Safari 顺序：compositionend 后 keydown 只剩 keyCode 229，仍需拦住
    fireEvent.keyDown(mask, { key: "Enter", keyCode: 229 });
    expect(useGlobalSearchStore.getState().pendingLocate).toBeNull();

    fireEvent.keyDown(mask, { key: "Enter" });
    expect(useGlobalSearchStore.getState().pendingLocate?.id).toBe("t1");
  });

  it("输入法组合中的 Escape 取消候选，不关闭弹窗", () => {
    openWithResults();
    render(<GlobalSearchDialog />);
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    fireEvent.compositionStart(input);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true }),
    );
    expect(useGlobalSearchStore.getState().open).toBe(true);

    fireEvent.compositionEnd(input);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(useGlobalSearchStore.getState().open).toBe(false);
  });
});

describe("结果点击", () => {
  it("点击结果调用 openResult 并关闭弹窗", async () => {
    openWithResults();
    render(<GlobalSearchDialog />);
    const row = document.querySelector('[data-gs-id="t2"]') as HTMLElement | null;
    expect(row).toBeTruthy();
    fireEvent.click(row!);
    await waitFor(() => {
      const s = useGlobalSearchStore.getState();
      expect(s.pendingLocate?.id).toBe("t2");
      expect(s.open).toBe(false);
    });
  });
});

describe("命令面板（与数据结果同弹窗、独立分组）", () => {
  const scenarioSummary = {
    id: "s1", name: "开工场景", icon: null, appCount: 0, urlCount: 0,
    folderCount: 0, linkedWorkflowId: null, lastEnteredAt: null,
    createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
  };

  beforeEach(() => {
    // 动态实体数据源置为「已加载」，hydrate 不触发 IPC。
    useScenarioStore.setState({ summaries: [], loaded: true, loading: false, enteringId: null, error: null });
    useWorkflowsStore.setState({ workflows: [], workflowsLoading: false, workflowsError: null, activeRun: null });
    useUiStore.setState({ tab: "tasks", toasts: [], toast: null, quickAddToken: 0 });
  });

  it("空查询：最近搜索排在命令组之前（历史不必先滚过一整组命令）", () => {
    useGlobalSearchStore.setState({ open: true, query: "", recent: ["历史搜索词"] });
    useGlobalSearchStore.getState().refreshCommands();
    render(<GlobalSearchDialog />);
    expect(screen.getByRole("listbox", { name: "命令" })).toBeTruthy();
    // 默认列表：新建任务 / 创建提醒在列
    expect(document.querySelector('[data-gs-cmd-id="create.task"]')).toBeTruthy();
    expect(document.querySelector('[data-gs-cmd-id="create.reminder"]')).toBeTruthy();
    // DOM 顺序：最近搜索在命令组之前
    const body = document.querySelector(".gs-body")!;
    const recentFirst = body.querySelector(".gs-recent")!.compareDocumentPosition(
      body.querySelector(".gs-commands")!,
    );
    // eslint-disable-next-line no-bitwise
    expect(recentFirst & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("最近搜索进入 flat 键盘序：↑↓ 可选中，Enter 用该历史重新搜索", () => {
    useGlobalSearchStore.setState({
      open: true,
      query: "",
      recent: ["周报", "验收记录"],
    });
    useGlobalSearchStore.getState().refreshCommands();
    render(<GlobalSearchDialog />);
    const mask = document.querySelector(".gs-mask")!;
    // 序号 0 = 第一条历史（视觉上也是第一行）
    expect(useGlobalSearchStore.getState().activeIndex).toBe(0);
    expect(document.querySelector('[role="listbox"][aria-label="最近搜索"] [aria-selected="true"]')?.textContent).toBe("周报");
    fireEvent.keyDown(mask, { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(1);
    fireEvent.keyDown(mask, { key: "Enter" });
    expect(useGlobalSearchStore.getState().query).toBe("验收记录");
    // 填词后焦点留在输入框，直接接着编辑
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "搜索关键词" }));
  });

  it("命令组仍可从最近搜索之后继续移动（序号不串位）", () => {
    useGlobalSearchStore.setState({ open: true, query: "", recent: ["周报"] });
    useGlobalSearchStore.getState().refreshCommands();
    const cmdCount = useGlobalSearchStore.getState().commands.length;
    render(<GlobalSearchDialog />);
    const mask = document.querySelector(".gs-mask")!;
    useGlobalSearchStore.setState({ activeIndex: 1 }); // 第一条命令（最近搜索占 0）
    fireEvent.keyDown(mask, { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(2);
    // 回绕到头 = 最近搜索
    useGlobalSearchStore.setState({ activeIndex: cmdCount });
    fireEvent.keyDown(mask, { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(0);
  });

  it("空查询且存在命令/最近搜索时仍展示静息态建议行（可点，不占空态）", () => {
    useGlobalSearchStore.setState({ open: true, query: "", recent: ["历史搜索词"] });
    useGlobalSearchStore.getState().refreshCommands();
    render(<GlobalSearchDialog />);
    const suggest = document.querySelector(".gs-suggest");
    expect(suggest).toBeTruthy();
    expect(suggest!.querySelectorAll(".gs-suggest-row")).toHaveLength(4);
    expect(suggest!.textContent).toContain("今天要做什么");
    // 命令组与最近搜索仍在，建议行只是并列补充，不替代任何分组。
    expect(document.querySelector(".gs-commands")).toBeTruthy();
    expect(document.querySelector(".gs-recent")).toBeTruthy();
  });

  it("命令组固定置于数据结果之前，且不与数据分组混淆", () => {
    useGlobalSearchStore.setState({
      open: true,
      query: "剪贴",
      results: {
        query: "剪贴", total_returned: 1,
        groups: [{
          category: "clipboard", has_more: false,
          items: [{
            id: "c1", category: "clipboard", kind: "text", title: "剪贴片段",
            subtitle: "", snippet: "", occurred_at: null, status: null,
            priority: null, target_id: "c1", parent_id: null, workspace_project_id: null,
          }],
        }],
      },
    });
    useGlobalSearchStore.getState().refreshCommands();
    render(<GlobalSearchDialog />);
    const body = document.querySelector(".gs-body")!;
    const pos = body.querySelector(".gs-commands")!.compareDocumentPosition(
      body.querySelector(".gs-results")!,
    );
    // eslint-disable-next-line no-bitwise
    expect(pos & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 命令条目带专属 id（nav.clipboard），数据条目仍是 data-gs-id
    expect(document.querySelector('[data-gs-cmd-id="nav.clipboard"]')).toBeTruthy();
    expect(document.querySelector('[data-gs-id="c1"]')).toBeTruthy();
  });

  it("Enter 执行当前选中命令（quick-add → 任务页聚焦快速录入并关闭）", () => {
    useGlobalSearchStore.setState({ open: true, query: "" });
    useGlobalSearchStore.getState().refreshCommands();
    render(<GlobalSearchDialog />);
    const mask = document.querySelector(".gs-mask")!;
    expect(useGlobalSearchStore.getState().commands[0].id).toBe("create.task");
    fireEvent.keyDown(mask, { key: "Enter" });
    const s = useGlobalSearchStore.getState();
    expect(s.open).toBe(false);
    expect(useUiStore.getState().tab).toBe("tasks");
    expect(useUiStore.getState().quickAddToken).toBe(1);
    expect(s.pendingLocate).toBeNull(); // 命令不产生数据定位意图
  });

  it("键盘跨组移动：命令组之后继续进入数据结果并循环", () => {
    useGlobalSearchStore.setState({
      open: true,
      query: "剪贴",
      results: {
        query: "剪贴", total_returned: 2,
        groups: [{
          category: "clipboard", has_more: false,
          items: [
            {
              id: "c1", category: "clipboard", kind: "text", title: "片段一",
              subtitle: "", snippet: "", occurred_at: null, status: null,
              priority: null, target_id: "c1", parent_id: null, workspace_project_id: null,
            },
            {
              id: "c2", category: "clipboard", kind: "text", title: "片段二",
              subtitle: "", snippet: "", occurred_at: null, status: null,
              priority: null, target_id: "c2", parent_id: null, workspace_project_id: null,
            },
          ],
        }],
      },
    });
    useGlobalSearchStore.getState().refreshCommands();
    const cmdCount = useGlobalSearchStore.getState().commands.length;
    expect(cmdCount).toBeGreaterThanOrEqual(1);
    render(<GlobalSearchDialog />);
    const mask = document.querySelector(".gs-mask")!;
    fireEvent.keyDown(mask, { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(1);
    // 跳过剩余命令：直接定位到命令组末尾再下移一次应进入数据结果
    useGlobalSearchStore.setState({ activeIndex: cmdCount - 1 });
    fireEvent.keyDown(mask, { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(cmdCount); // 第一个数据结果
    fireEvent.keyDown(mask, { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(cmdCount + 1);
    // 循环回绕到命令组头部
    fireEvent.keyDown(mask, { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(0);
  });

  it("Enter 在数据结果上仍走 openResult（activeIndex 落在数据区）", () => {
    useGlobalSearchStore.setState({
      open: true,
      query: "剪贴",
      results: {
        query: "剪贴", total_returned: 1,
        groups: [{
          category: "clipboard", has_more: false,
          items: [{
            id: "c1", category: "clipboard", kind: "text", title: "片段一",
            subtitle: "", snippet: "", occurred_at: null, status: null,
            priority: null, target_id: "c1", parent_id: null, workspace_project_id: null,
          }],
        }],
      },
    });
    useGlobalSearchStore.getState().refreshCommands();
    const cmdCount = useGlobalSearchStore.getState().commands.length;
    useGlobalSearchStore.setState({ activeIndex: cmdCount });
    render(<GlobalSearchDialog />);
    const mask = document.querySelector(".gs-mask")!;
    fireEvent.keyDown(mask, { key: "Enter" });
    const s = useGlobalSearchStore.getState();
    expect(s.pendingLocate?.id).toBe("c1");
    expect(s.pendingLocate?.category).toBe("clipboard");
    expect(s.open).toBe(false);
  });

  it("动态实体命令：场景/工作流列表水合后出现；列表为空时降级缺席", async () => {
    useScenarioStore.setState({ summaries: [scenarioSummary] });
    useWorkflowsStore.setState({
      workflows: [{
        id: "w1", name: "晨间流程", description: "", enabled: true, sort_order: 0,
        step_count: 1, created_at: "", updated_at: "", last_run_at: null,
      }],
    });
    useGlobalSearchStore.setState({ open: true, query: "开工" });
    useGlobalSearchStore.getState().refreshCommands();
    render(<GlobalSearchDialog />);
    expect(document.querySelector('[data-gs-cmd-id="scenario.s1"]')).toBeTruthy();
    cleanup();
    // 列表清空 → 该动态命令降级缺席；关键词查无命令且无数据结果 → 空态
    useScenarioStore.setState({ summaries: [] });
    useGlobalSearchStore.getState().refreshCommands();
    render(<GlobalSearchDialog />);
    expect(document.querySelector('[data-gs-cmd-id="scenario.s1"]')).toBeNull();
    expect(screen.getByText("没有匹配的结果")).toBeTruthy();
    cleanup();
    // 清空查询 → 回到默认列表（静态命令始终可用）
    useGlobalSearchStore.setState({ query: "" });
    useGlobalSearchStore.getState().refreshCommands();
    render(<GlobalSearchDialog />);
    expect(document.querySelector('[data-gs-cmd-id="create.task"]')).toBeTruthy();
  });

  it("无命令且无数据结果时显示空态（不把命令缺席误判为有结果）", () => {
    useGlobalSearchStore.setState({
      open: true,
      query: "zzz不存在的关键词",
      commands: [],
      results: { query: "zzz不存在的关键词", groups: [], total_returned: 0 },
    });
    render(<GlobalSearchDialog />);
    expect(screen.getByText("没有匹配的结果")).toBeTruthy();
  });

  it("点击命令条目执行命令", () => {
    useGlobalSearchStore.setState({ open: true, query: "" });
    useGlobalSearchStore.getState().refreshCommands();
    render(<GlobalSearchDialog />);
    fireEvent.click(document.querySelector('[data-gs-cmd-id="nav.workflows"]')!);
    expect(useGlobalSearchStore.getState().open).toBe(false);
    expect(useUiStore.getState().tab).toBe("workflows");
  });
});

describe("下拉形态（工作台顶栏锚点）", () => {
  /** 锚点挂到 body：Popover 需要真实元素测量/定位，jsdom 下 rect 为 0 也能工作。 */
  function mountAnchor() {
    const anchor = document.createElement("button");
    anchor.textContent = "搜索";
    document.body.appendChild(anchor);
    return { current: anchor };
  }

  it("传入锚点时渲染锚定下拉层：无遮罩、输入框直接获得焦点", () => {
    openWithResults();
    const anchorRef = mountAnchor();
    render(<GlobalSearchDialog anchorRef={anchorRef} />);
    // 下拉形态不再有居中模态遮罩，面板挂在 .ui-popover 外壳内。
    expect(document.querySelector(".gs-mask")).toBeNull();
    expect(document.querySelector(".gs-dropdown-panel")).toBeTruthy();
    expect(document.querySelector(".ui-popover-host")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "全局搜索" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "搜索关键词" }));
  });

  it("Escape 一次收起下拉层（menu 层，不残留半截状态）", () => {
    openWithResults();
    const anchorRef = mountAnchor();
    render(<GlobalSearchDialog anchorRef={anchorRef} />);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(useGlobalSearchStore.getState().open).toBe(false);
  });

  it("武装态 Escape 先取消二次确认（不收起），再按一次才收起", () => {
    useGlobalSearchStore.setState({
      open: true,
      query: "把 交周报 标记完成",
      phrase: {
        kind: "complete",
        target: "交周报",
        candidates: [{ id: "t1", title: "交周报", dueAt: null, priority: 2 }],
        dueAt: null,
        dateOnly: false,
        priority: null,
      },
      phraseArmed: "t1",
    });
    const anchorRef = mountAnchor();
    render(<GlobalSearchDialog anchorRef={anchorRef} />);
    // 底部写的是「Esc 取消确认」：第一次 Escape 就必须只做这件事
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(useGlobalSearchStore.getState().open).toBe(true);
    expect(useGlobalSearchStore.getState().phraseArmed).toBeNull();
    // 输入与面板都还在原位（不用重打整句）
    expect(useGlobalSearchStore.getState().query).toBe("把 交周报 标记完成");
    expect(document.querySelector(".gs-dropdown-panel")).toBeTruthy();
    // 第二次才收起整层
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(useGlobalSearchStore.getState().open).toBe(false);
  });

  it("收起后焦点归还锚点字段（键盘用户不掉到 body）", async () => {
    openWithResults();
    const anchorRef = mountAnchor();
    render(<GlobalSearchDialog anchorRef={anchorRef} />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "搜索关键词" }));
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await waitFor(() => expect(document.activeElement).toBe(anchorRef.current));
  });

  it("点击层外收起；点击层内不收起", () => {
    openWithResults();
    const anchorRef = mountAnchor();
    render(<GlobalSearchDialog anchorRef={anchorRef} />);
    fireEvent.pointerDown(document.querySelector(".gs-dropdown-panel")!);
    expect(useGlobalSearchStore.getState().open).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(useGlobalSearchStore.getState().open).toBe(false);
  });

  it("提供输入宿主时：输入框搬进顶栏字段，面板不再重复搜索框", () => {
    openWithResults();
    const anchorRef = mountAnchor();
    const host = document.createElement("div");
    document.body.appendChild(host);
    render(<GlobalSearchDialog anchorRef={anchorRef} inputHost={host} />);
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    expect(host.contains(input)).toBe(true);
    // 面板里不再有第二份输入行
    expect(document.querySelector(".gs-dropdown-panel .gs-input-row")).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("输入行在字段里时 ↑↓ 仍走同一套键盘处理（事件不从弹层冒泡）", () => {
    openWithResults();
    const anchorRef = mountAnchor();
    const host = document.createElement("div");
    document.body.appendChild(host);
    render(<GlobalSearchDialog anchorRef={anchorRef} inputHost={host} />);
    const before = useGlobalSearchStore.getState().activeIndex;
    fireEvent.keyDown(screen.getByRole("textbox", { name: "搜索关键词" }), { key: "ArrowDown" });
    expect(useGlobalSearchStore.getState().activeIndex).toBe(before + 1);
  });
});

describe("焦点视觉只有一层（R13）", () => {
  it("内部 .gs-input 不再绘制 outline/box-shadow（顶栏与弹层共用同一条规则）", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/components/global-search/global-search.css"),
      "utf8",
    );
    // 内部输入框自身不画焦点环：否则与容器叠成双重描边。
    expect(css).toMatch(
      /\.gs-input:focus,[\s\S]*?\.gs-input:focus-visible \{[\s\S]*?outline: none;[\s\S]*?box-shadow: none;/,
    );
    // 弹层输入行的唯一焦点视觉是下边线变色，且只作用于面板首行
    // （下拉形态的输入行在顶栏字段里，由字段外圈负责）。
    expect(css).toMatch(
      /\.gs-panel > \.gs-input-row:focus-within \{[^}]*border-bottom-color: var\(--accent\)/,
    );
  });

  it("顶栏字段只保留外圈焦点：内部输入框的焦点环被清零", () => {
    const wbCss = readFileSync(resolve(process.cwd(), "src/workbench/workbench.css"), "utf8");
    expect(wbCss).toMatch(/\.wb-search-inline \.gs-input:focus,[\s\S]*?box-shadow: none;/);
    expect(wbCss).toContain(".wb-search-field:has(:focus-visible)");
  });

  it("输入挂 .input-embedded：components 层的通用输入默认值（边框/白底/聚焦光环）不生效", () => {
    // components 层高于 ui 层，靠 CSS 清零压不住它；唯一解法是按
    // 「内嵌输入由容器负责表面」的约定让通用规则不再匹配。
    useGlobalSearchStore.setState({ open: true, query: "" });
    render(<GlobalSearchDialog />);
    expect(screen.getByRole("textbox", { name: "搜索关键词" }).classList).toContain(
      "input-embedded",
    );
    cleanup();
  });

  it("模态形态的输入行是面板首行；下拉形态不在面板里重复输入行", () => {
    useGlobalSearchStore.setState({ open: true, query: "" });
    render(<GlobalSearchDialog />);
    const panel = document.querySelector(".gs-panel");
    expect(panel?.firstElementChild?.classList.contains("gs-input-row")).toBe(true);
    cleanup();

    openWithResults();
    const anchor = document.createElement("button");
    anchor.textContent = "搜索";
    document.body.appendChild(anchor);
    const anchorRef = { current: anchor };
    const host = document.createElement("div");
    document.body.appendChild(host);
    render(<GlobalSearchDialog anchorRef={anchorRef} inputHost={host} />);
    expect(document.querySelector(".gs-dropdown-panel > .gs-input-row")).toBeNull();
    expect(host.querySelector(".gs-input-row")).toBeTruthy();
  });
});

describe("降级三态：错误可重试 / 加载中 / 空结果互不混淆", () => {
  beforeEach(() => {
    useGlobalSearchStore.setState({
      open: true,
      query: "xyz",
      results: null,
      loading: false,
      error: null,
      commands: [],
      phrase: null,
      phraseLoading: false,
      recent: [],
    });
  });

  it("加载中：body 显示搜索中状态，不出现错误横幅或空结果文案", () => {
    useGlobalSearchStore.setState({ loading: true });
    render(<GlobalSearchDialog />);
    const bodyStatus = document.querySelector(".gs-body .gs-state[aria-label='搜索中']");
    expect(bodyStatus).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("没有匹配的结果")).toBeNull();
    cleanup();
  });

  it("错误态：展示可重试横幅，点击重试走 store retry", () => {
    const retrySpy = vi.spyOn(useGlobalSearchStore.getState(), "retry");
    useGlobalSearchStore.setState({ error: "boom" });
    render(<GlobalSearchDialog />);
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试搜索" }));
    expect(retrySpy).toHaveBeenCalled();
    retrySpy.mockRestore();
    cleanup();
  });

  it("空结果：展示空态文案，无错误横幅、无加载中状态", () => {
    useGlobalSearchStore.setState({
      results: { query: "xyz", groups: [], total_returned: 0 },
    });
    render(<GlobalSearchDialog />);
    expect(screen.getByText("没有匹配的结果")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector(".gs-body .gs-state[aria-label='搜索中']")).toBeNull();
    cleanup();
  });
});

describe("静息态（问候 + 大搜索胶囊 + 建议行）", () => {
  it("空关键词：面板进入 is-hero，渲染问候与 4 条分类型建议", () => {
    useGlobalSearchStore.setState({ open: true, query: "" });
    render(<GlobalSearchDialog />);
    const panel = document.querySelector(".gs-panel")!;
    expect(panel.classList.contains("is-hero")).toBe(true);
    // 问候语按本地时间段取值，只约束「给了一句开场」，不锁死具体时刻。
    expect(screen.getByTestId("gs-hero").textContent).toMatch(/好|夜深了/);
    const rows = Array.from(document.querySelectorAll(".gs-suggest-row"));
    expect(rows).toHaveLength(4);
    // 三条句式 + 一条组件库检索：类型各自可辨，点击走的链路不同。
    expect(rows.map((r) => r.querySelector(".gs-suggest-kind")?.textContent)).toEqual([
      "句式",
      "句式",
      "句式",
      "搜索",
    ]);
    expect(rows.map((r) => r.getAttribute("data-gs-suggest"))).toEqual([
      "today",
      "week",
      "overdue",
      "components",
    ]);
    cleanup();
  });

  it("点建议行：关键词写入输入框、焦点留在输入框，静息态随即让位", async () => {
    globalSearchMock.mockResolvedValue({ query: "Select", groups: [], total_returned: 0 });
    useGlobalSearchStore.setState({ open: true, query: "" });
    render(<GlobalSearchDialog />);
    fireEvent.click(document.querySelector('[data-gs-suggest="components"]')!);
    expect(useGlobalSearchStore.getState().query).toBe("Select");
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    expect(document.activeElement).toBe(input);
    await waitFor(() => expect(document.querySelector(".gs-hero")).toBeNull());
    expect(document.querySelector(".gs-suggest")).toBeNull();
    expect(document.querySelector(".gs-panel")?.classList.contains("is-hero")).toBe(false);
    cleanup();
  });

  it("下拉形态：问候与建议行照常出现，但不在面板里复制第二个输入框", () => {
    useGlobalSearchStore.setState({ open: true, query: "" });
    const anchor = document.createElement("button");
    anchor.textContent = "搜索";
    document.body.appendChild(anchor);
    const host = document.createElement("div");
    document.body.appendChild(host);
    render(<GlobalSearchDialog anchorRef={{ current: anchor }} inputHost={host} />);
    expect(document.querySelector(".gs-dropdown-panel.is-hero")).toBeTruthy();
    expect(screen.getByTestId("gs-hero")).toBeTruthy();
    expect(document.querySelectorAll(".gs-suggest-row")).toHaveLength(4);
    // 输入行仍在顶栏字段里，面板内没有 .gs-input-row（大胶囊形态只属于面板自有输入）。
    expect(document.querySelector(".gs-dropdown-panel .gs-input-row")).toBeNull();
    expect(host.querySelector(".gs-input-row")).toBeTruthy();
    cleanup();
  });
});

describe("请求竞态与重复 IPC", () => {
  it("晚到的旧响应不覆盖新查询结果（乱序竞态）", async () => {
    let resolveStale: (v: unknown) => void = () => {};
    globalSearchMock.mockImplementationOnce(
      () => new Promise((r) => { resolveStale = r; }),
    );
    globalSearchMock.mockResolvedValueOnce({
      query: "登录页",
      total_returned: 1,
      groups: [
        {
          category: "tasks",
          has_more: false,
          items: [{ id: "t1", category: "tasks", kind: "task", title: "新结果" }],
        },
      ],
    });

    useGlobalSearchStore.setState({ open: true, query: "登录" });
    void useGlobalSearchStore.getState().retry();
    useGlobalSearchStore.setState({ query: "登录页" });
    void useGlobalSearchStore.getState().retry();

    await waitFor(() =>
      expect(useGlobalSearchStore.getState().results?.total_returned).toBe(1),
    );
    // 迟到的旧查询响应必须被代际守卫丢弃，不得回写旧结果。
    resolveStale({
      query: "登录",
      total_returned: 99,
      groups: [
        { category: "tasks", has_more: false, items: [{ id: "old", category: "tasks", kind: "task", title: "旧结果" }] },
      ],
    });
    await waitFor(() =>
      expect(useGlobalSearchStore.getState().results?.total_returned).toBe(1),
    );
  });

  it("同一查询不重复发 IPC：相同 trim 输入不重查", async () => {
    globalSearchMock.mockResolvedValue({ query: "abc", groups: [], total_returned: 0 });
    useGlobalSearchStore.setState({ open: true, query: "" });
    vi.useFakeTimers();
    try {
      useGlobalSearchStore.getState().setQuery("abc");
      await vi.advanceTimersByTimeAsync(260);
      const calls = globalSearchMock.mock.calls.length;
      useGlobalSearchStore.getState().setQuery("abc");
      await vi.advanceTimersByTimeAsync(260);
      expect(globalSearchMock.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });
});
