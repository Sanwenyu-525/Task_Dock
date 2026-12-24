/**
 * @vitest-environment jsdom
 */
//! 胶囊面板 · 全局搜索视图测试（真实最近搜索存取 + mock 搜索/跨窗导航）。
//!
//! 覆盖：
//! - 空查询展示最近搜索、点击立即检索、清除最近搜索；
//! - 输入防抖 220ms 后调用 `global_search`，分类切换立即带分类重查；
//! - 结果渲染复用 GlobalSearchResults；点击任务结果发出跨窗 locate 载荷；
//! - 应用结果直接启动，失败在面板内如实提示；Agent 轮次带 source/session/ref；
//! - ↑↓ + Enter 键盘打开当前选中结果；错误重试与空结果态；
//! - 返回按钮退出搜索视图。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const globalSearchMock = vi.fn();
const navNavigateMock = vi.fn();
const openWorkbenchMock = vi.fn();

vi.mock("../../lib/globalSearchBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/globalSearchBridge")>()),
  globalSearch: (...args: unknown[]) => globalSearchMock(...args),
}));

vi.mock("../../lib/globalSearchComponents", () => ({
  COMPONENT_SEARCH_LIMIT: 6,
  searchBuiltinComponents: vi.fn(async () => []),
  mergeComponentSearchResults: (response: unknown) => response,
}));

vi.mock("../../lib/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/navigation")>()),
  navNavigate: (...args: unknown[]) => navNavigateMock(...args),
}));

vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...args: unknown[]) => openWorkbenchMock(...args),
}));

import CapsuleSearchLite from "./CapsuleSearchLite";
import { RECENT_SEARCH_KEY, type GlobalSearchResult } from "../../lib/globalSearchBridge";

const workbenchOutcome = (status: "succeeded" | "pending" | "failed", error: string | null = null) => ({
  ok: status === "succeeded",
  pending: status === "pending",
  status,
  error,
  requestId: 1,
  created: false,
  settled: Promise.resolve(null),
});

const item = (over: Partial<GlobalSearchResult> = {}): GlobalSearchResult => ({
  id: "t1",
  category: "tasks",
  kind: "task",
  title: "修复登录页面异常",
  subtitle: "bug",
  snippet: "登录页 500",
  occurred_at: "2026-11-01T10:00:00Z",
  status: "pending",
  priority: 1,
  target_id: "t1",
  parent_id: null,
  workspace_project_id: null,
  ...over,
});

const tasksResponse = () => ({
  query: "登录",
  total_returned: 2,
  groups: [
    {
      category: "tasks",
      has_more: false,
      items: [
        item(),
        item({ id: "t2", target_id: "t2", title: "登录模块优化", status: "completed" }),
      ],
    },
  ],
});

function getInput(): HTMLInputElement {
  return screen.getByLabelText("搜索关键词") as HTMLInputElement;
}

beforeEach(() => {
  globalSearchMock.mockReset();
  navNavigateMock.mockReset();
  openWorkbenchMock.mockReset();
  localStorage.clear();
  globalSearchMock.mockResolvedValue({ query: "", groups: [], total_returned: 0 });
  navNavigateMock.mockResolvedValue({ success: true, requested_action: "launch" });
  openWorkbenchMock.mockResolvedValue(workbenchOutcome("succeeded"));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("CapsuleSearchLite · 入口与最近搜索", () => {
  it("打开即聚焦输入框；空查询展示最近搜索，点击立即检索并回填输入", async () => {
    localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(["历史词"]));
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    expect(document.activeElement).toBe(getInput());
    expect(screen.getByText("最近搜索")).toBeTruthy();
    expect(screen.getByRole("button", { name: "历史词" }).classList.contains("cap-card")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "历史词" }));
    expect(getInput().value).toBe("历史词");
    await waitFor(() => expect(globalSearchMock).toHaveBeenCalledWith("历史词", null, null, null));
  });

  it("清除最近搜索：清空本地记录并移除列表", () => {
    localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(["历史词"]));
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "清除" }));
    expect(screen.queryByText("历史词")).toBeNull();
    expect(localStorage.getItem(RECENT_SEARCH_KEY)).toBeNull();
    expect(screen.getByText("输入关键词开始搜索")).toBeTruthy();
  });

  it("返回按钮退出搜索视图", () => {
    const onBack = vi.fn();
    render(<CapsuleSearchLite onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "返回面板" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe("CapsuleSearchLite · 查询、分类与结果渲染", () => {
  it("输入防抖 220ms 后查询并渲染分组结果；点击任务结果发出跨窗 locate 载荷", async () => {
    globalSearchMock.mockResolvedValue(tasksResponse());
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "登录" } });
    // 防抖期间不发请求
    expect(globalSearchMock).not.toHaveBeenCalled();
    await waitFor(() => expect(globalSearchMock).toHaveBeenCalledWith("登录", null, null, null));
    const hit = await screen.findByRole("option", { name: /修复登录页面异常/ });
    expect(hit.classList.contains("cap-card")).toBe(true);
    expect(hit.classList.contains("is-interactive")).toBe(true);
    expect(screen.getByRole("option", { name: /登录模块优化/ })).toBeTruthy();

    fireEvent.click(hit);
    await waitFor(() =>
      expect(openWorkbenchMock).toHaveBeenCalledWith({
        tab: "tasks",
        locate: {
          category: "tasks",
          id: "t1",
          kind: "task",
          parentId: null,
          workspaceProjectId: null,
          keyword: "登录",
        },
      }),
    );
    // 打开结果即记入最近搜索（与完整工作台同一份本地记录语义）
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) ?? "[]")).toEqual(["登录"]);
  });

  it("切换分类 chip 立即按该分类重查", async () => {
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "登录" } });
    await waitFor(() => expect(globalSearchMock).toHaveBeenCalledWith("登录", null, null, null));

    fireEvent.click(screen.getByRole("tab", { name: "任务" }));
    await waitFor(() => expect(globalSearchMock).toHaveBeenLastCalledWith("登录", ["tasks"], null, null));
  });

  it("分类条支持鼠标滚轮横向滚动，并按可滚动方向显示两侧渐隐收边", () => {
    const { container } = render(<CapsuleSearchLite onBack={vi.fn()} />);
    const scroller = container.querySelector(".cap-seg--scroll") as HTMLElement;
    const wrap = container.querySelector(".cap-gs-cats") as HTMLElement;
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 600 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 252 });
    let scrollLeft = 0;
    Object.defineProperty(scroller, "scrollLeft", {
      configurable: true,
      get: () => scrollLeft,
      set: (v: number) => {
        scrollLeft = v;
      },
    });
    // 挂载时几何为 0（不可滚）→ 模拟布局完成后的一次滚动同步出右侧可滚提示
    fireEvent.scroll(scroller);
    expect(wrap.getAttribute("data-fade-right")).toBe("true");
    expect(wrap.getAttribute("data-fade-left")).toBeNull();

    const wheel = new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true });
    scroller.dispatchEvent(wheel);
    expect(scrollLeft).toBe(60);
    expect(wheel.defaultPrevented).toBe(true);

    fireEvent.scroll(scroller);
    expect(wrap.getAttribute("data-fade-left")).toBe("true");
    expect(wrap.getAttribute("data-fade-right")).toBe("true");
  });

  it("无匹配结果时显示空态", async () => {
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "不存在" } });
    expect(await screen.findByText("没有匹配的结果")).toBeTruthy();
  });

  it("查询失败显示原因并可重试", async () => {
    globalSearchMock
      .mockRejectedValueOnce(new Error("数据库繁忙"))
      .mockResolvedValueOnce(tasksResponse());
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "登录" } });
    expect(await screen.findByText(/搜索失败：数据库繁忙/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(globalSearchMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("option", { name: /修复登录页面异常/ })).toBeTruthy();
  });

  it("↑↓ 移动选中项，Enter 打开当前选中结果", async () => {
    globalSearchMock.mockResolvedValue(tasksResponse());
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "登录" } });
    await screen.findByRole("option", { name: /修复登录页面异常/ });

    const input = getInput();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(openWorkbenchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          tab: "tasks",
          locate: expect.objectContaining({ id: "t2" }),
        }),
      ),
    );
  });
});

describe("CapsuleSearchLite · 各类结果的打开方式", () => {
  it("应用结果直接启动（不经工作台）；失败在面板内提示真实原因", async () => {
    globalSearchMock.mockResolvedValue({
      query: "计算器",
      total_returned: 1,
      groups: [{ category: "apps", has_more: false, items: [item({ id: "nav-1", target_id: "nav-1", category: "apps", kind: "application", title: "计算器" })] }],
    });
    navNavigateMock.mockResolvedValueOnce({ success: false, reason: "找不到目标程序" });
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "计算器" } });
    const hit = await screen.findByRole("option", { name: /计算器/ });
    fireEvent.click(hit);

    await waitFor(() =>
      expect(navNavigateMock).toHaveBeenCalledWith("nav-1", { action: "focus_or_launch" }),
    );
    expect(await screen.findByText(/启动失败：找不到目标程序/)).toBeTruthy();
    expect(openWorkbenchMock).not.toHaveBeenCalled();
  });

  it("Agent 轮次结果带 sourceId / sessionId / refId 打开工作台", async () => {
    globalSearchMock.mockResolvedValue({
      query: "登录",
      total_returned: 1,
      groups: [{
        category: "agents",
        has_more: false,
        items: [item({
          id: "run-1", category: "agents", kind: "run", title: "修复登录",
          target_id: "sess-1", parent_id: "codex",
        })],
      }],
    });
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "登录" } });
    const hit = await screen.findByRole("option", { name: /修复登录/ });
    fireEvent.click(hit);
    await waitFor(() =>
      expect(openWorkbenchMock).toHaveBeenCalledWith({
        tab: "agents",
        sourceId: "codex",
        sessionId: "sess-1",
        refId: "run-1",
      }),
    );
  });

  it("工作台导航失败时如实提示，不假装已打开", async () => {
    globalSearchMock.mockResolvedValue(tasksResponse());
    openWorkbenchMock.mockResolvedValueOnce(workbenchOutcome("failed", "工作台窗口不可用"));
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "登录" } });
    const hit = await screen.findByRole("option", { name: /修复登录页面异常/ });
    fireEvent.click(hit);
    expect(await screen.findByText("工作台窗口不可用")).toBeTruthy();
  });

  it("不支持跳转的结果类型给出提示且不发起跨窗导航", async () => {
    globalSearchMock.mockResolvedValue({
      query: "x",
      total_returned: 1,
      groups: [{ category: "mystery", has_more: false, items: [item({ id: "m1", target_id: "m1", category: "mystery", kind: "odd", title: "未知条目" })] }],
    });
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "x" } });
    const hit = await screen.findByRole("option", { name: /未知条目/ });
    fireEvent.click(hit);
    expect(await screen.findByText("该结果类型暂不支持跳转")).toBeTruthy();
    expect(openWorkbenchMock).not.toHaveBeenCalled();
  });
});

describe("CapsuleSearchLite · 交互细节", () => {
  it("鼠标点分类 chip 后焦点回到输入框，选完分类可直接继续输入", () => {
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    const input = getInput();
    expect(document.activeElement).toBe(input);
    fireEvent.click(screen.getByRole("tab", { name: "任务" }));
    expect(document.activeElement).toBe(input);
  });

  it("连续输入保留上一份结果做淡化刷新占位；刷新中 Enter 不打开旧条目", async () => {
    globalSearchMock.mockResolvedValueOnce(tasksResponse());
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "登录" } });
    expect(await screen.findByRole("option", { name: /修复登录页面异常/ })).toBeTruthy();

    let resolveSecond: (value: unknown) => void = () => {};
    globalSearchMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSecond = resolve; }),
    );
    fireEvent.change(getInput(), { target: { value: "登录优化" } });

    // 旧结果仍在（变淡占位），不整块闪成「搜索中…」（inert 后不再按可访问树查询）
    expect(screen.queryByText("搜索中…")).toBeNull();
    const wrap = document.querySelector(".cap-gs-results") as HTMLElement;
    expect(wrap.textContent).toContain("修复登录页面异常");
    expect(wrap.getAttribute("data-stale")).toBe("true");
    expect(wrap.getAttribute("aria-busy")).toBe("true");
    expect(wrap.hasAttribute("inert")).toBe(true);
    // 刷新中按 Enter 不得打开上一份结果的条目
    fireEvent.keyDown(getInput(), { key: "Enter" });
    expect(openWorkbenchMock).not.toHaveBeenCalled();

    await waitFor(() => expect(globalSearchMock).toHaveBeenCalledWith("登录优化", null, null, null));
    resolveSecond({
      query: "登录优化",
      total_returned: 1,
      groups: [{
        category: "tasks",
        has_more: false,
        items: [item({ id: "t9", target_id: "t9", title: "登录优化项" })],
      }],
    });
    expect(await screen.findByRole("option", { name: /登录优化项/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /修复登录页面异常/ })).toBeNull();
    expect((document.querySelector(".cap-gs-results") as HTMLElement).getAttribute("data-stale")).toBeNull();
    expect((document.querySelector(".cap-gs-results") as HTMLElement).hasAttribute("inert")).toBe(false);
    // 读屏播报结果数（sr-only status）
    expect(screen.getByText("共 1 条结果")).toBeTruthy();
  });

  it("新结果 / 切分类后结果区滚回顶部", async () => {
    globalSearchMock.mockResolvedValue(tasksResponse());
    const { container } = render(<CapsuleSearchLite onBack={vi.fn()} />);
    fireEvent.change(getInput(), { target: { value: "登录" } });
    await screen.findByRole("option", { name: /修复登录页面异常/ });

    const body = container.querySelector(".cap-gs-body") as HTMLElement;
    body.scrollTop = 96;
    expect(body.scrollTop).toBe(96);
    fireEvent.click(screen.getByRole("tab", { name: "任务" }));
    await waitFor(() => expect(globalSearchMock).toHaveBeenLastCalledWith("登录", ["tasks"], null, null));
    await waitFor(() => expect(body.scrollTop).toBe(0));
  });

  it("输入法组合期间不发请求也不打开条目，落字后立即用最终文本检索", async () => {
    globalSearchMock.mockResolvedValue(tasksResponse());
    render(<CapsuleSearchLite onBack={vi.fn()} />);
    const input = getInput();

    fireEvent.compositionStart(input, { bubbles: true });
    fireEvent.change(input, { target: { value: "denglu" } });
    // 拼音中间态在防抖窗口过去后也不得发请求
    await new Promise((r) => setTimeout(r, 300));
    expect(globalSearchMock).not.toHaveBeenCalled();

    // 确认候选的 Enter（229 / 组合态）不触发打开
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(openWorkbenchMock).not.toHaveBeenCalled();

    // 落字：compositionend 后立即检索最终文本（不等 220ms 防抖）
    fireEvent.change(input, { target: { value: "登录" } });
    fireEvent.compositionEnd(input, { bubbles: true, data: "登录" });
    await waitFor(() => expect(globalSearchMock).toHaveBeenCalledWith("登录", null, null, null), {
      timeout: 180,
    });
    expect(await screen.findByRole("option", { name: /修复登录页面异常/ })).toBeTruthy();
  });
});