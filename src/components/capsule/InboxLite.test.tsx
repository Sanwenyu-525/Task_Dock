const navigate = vi.hoisted(() => vi.fn());
vi.mock("../../lib/workbenchNav", () => ({ openWorkbench: navigate }));
/**
 * @vitest-environment jsdom
 */
//! 收集箱胶囊面板（B4）：真实 store + mock 后端命令。
//!
//! 覆盖：
//! - 列表来自 useCaptureStore 的 lite 切片（quickCaptureList("inbox", 8, 0)），
//!   未处理数来自 quickCaptureState()；
//! - 读取失败绝不伪装成「没有未处理记录」：无旧数据 → 错误空态 + 重试；
//!   有旧数据 → 旧列表 + 错误条；
//! - 面板卸载释放 lite 切片（作废在途响应，不多付 IPC）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";

const quickCaptureList = vi.fn();
const quickCaptureState = vi.fn();
const quickCaptureShow = vi.fn();
const quickCaptureDelete = vi.fn();
const markHandled = vi.fn();
const convertToTask = vi.fn();
const batchMarkHandled = vi.fn();
const batchConvertToTask = vi.fn();
const dropTargets = vi.fn();
const shelfAddText = vi.fn();
const shelfAddLink = vi.fn();
const shelfGroups = vi.fn();
const shelfStats = vi.fn();
const notesConvert = vi.fn();
const clipboardCopy = vi.fn();

vi.mock("../../lib/bridge", () => ({
  quickCaptureList: (...a: unknown[]) => quickCaptureList(...a),
  quickCaptureState: (...a: unknown[]) => quickCaptureState(...a),
  quickCaptureShow: (...a: unknown[]) => quickCaptureShow(...a),
  quickCaptureMarkHandled: (...a: unknown[]) => markHandled(...a),
  quickCaptureDelete: (...a: unknown[]) => quickCaptureDelete(...a),
  quickCaptureConvertToTask: (...a: unknown[]) => convertToTask(...a),
  quickCaptureBatchMarkHandled: (...a: unknown[]) => batchMarkHandled(...a),
  quickCaptureBatchConvertToTask: (...a: unknown[]) => batchConvertToTask(...a),
  quickCaptureSaveDraft: vi.fn(),
  quickCaptureClearDraft: vi.fn(),
  quickCaptureSetLastType: vi.fn(),
  quickCaptureSubmit: vi.fn(),
  quickCaptureHide: vi.fn(),
  shelfAddText: (...a: unknown[]) => shelfAddText(...a),
  shelfAddLink: (...a: unknown[]) => shelfAddLink(...a),
  shelfGroups: (...a: unknown[]) => shelfGroups(...a),
  shelfStats: (...a: unknown[]) => shelfStats(...a),
  shelfUpdate: vi.fn(),
  shelfRevealItem: vi.fn(async () => undefined),
  shelfDragOut: vi.fn(async () => ({ effect: "none", count: 0, missing_ids: [] })),
  applyMode: async () => undefined,
  // 文件子页（默认不挂载，仍补齐导出，避免 mock 缺导出报错）
  shelfDropTargets: (...a: unknown[]) => dropTargets(...a),
  shelfDropTargetCreate: vi.fn(),
  shelfDropTargetUpdate: vi.fn(),
  shelfDropTargetDelete: vi.fn(),
  shelfDropTargetMove: vi.fn(),
  shelfDropTargetOpen: vi.fn(),
  shelfDropToDirectory: vi.fn(),
  // 最近暂存
  shelfList: vi.fn(async () => ({ items: [], total: 0 })),
  shelfCheckExists: vi.fn(async () => []),
  shelfOpenItem: vi.fn(async () => undefined),
  shelfCopyFiles: vi.fn(async () => 1),
  shelfCopyPaths: vi.fn(async () => 1),
  shelfAddPaths: vi.fn(async () => ({ added: [], failed: [] })),
  SHELF_KIND_LABELS: {
    file: "文件",
    image: "图片",
    folder: "文件夹",
    link: "链接",
    text: "文本",
  },
}));

vi.mock("../../store/useNotesStore", () => ({
  useNotesStore: {
    getState: () => ({
      convertCapture: (...a: unknown[]) => notesConvert(...a),
    }),
  },
}));

vi.mock("../../lib/clipboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/clipboard")>();
  return {
    ...actual,
    copyText: (...a: unknown[]) => clipboardCopy(...a),
  };
});

import InboxLite from "./InboxLite";
import { useCaptureStore } from "../../store/useCaptureStore";
import { useUiStore } from "../../store/useUiStore";
import { registerTabGuard } from "../../lib/tabGuard";

function item(id: string, content: string, extra = {}) {
  return {
    id,
    client_id: `${id}-cid`,
    kind: "text" as const,
    content,
    url: null,
    note: null,
    status: "inbox" as const,
    task_id: null,
    source: "manual",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...extra,
  };
}

beforeEach(() => {
  navigate.mockReset();
  navigate.mockResolvedValue({ ok: true, status: "succeeded" });
  localStorage.clear();
  quickCaptureList.mockReset();
  quickCaptureState.mockReset();
  quickCaptureShow.mockReset();
  quickCaptureDelete.mockReset();
  markHandled.mockReset();
  convertToTask.mockReset();
  batchMarkHandled.mockReset();
  batchConvertToTask.mockReset();
  dropTargets.mockReset();
  shelfAddText.mockReset();
  shelfAddLink.mockReset();
  shelfGroups.mockReset();
  shelfStats.mockReset();
  notesConvert.mockReset();
  clipboardCopy.mockReset();
  dropTargets.mockResolvedValue([]);
  quickCaptureShow.mockResolvedValue({ visible: true, focused: true });
  quickCaptureDelete.mockResolvedValue(undefined);
  shelfGroups.mockResolvedValue([]);
  shelfStats.mockResolvedValue({
    total: 0,
    file_count: 0,
    image_count: 0,
    folder_count: 0,
    link_count: 0,
    text_count: 0,
    managed_bytes: 0,
    disk_bytes: 0,
    quota_mb: 2048,
  });
  shelfAddText.mockResolvedValue({
    id: "shelf-text",
    kind: "text",
    display_name: "暂存文本",
    pinned: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  shelfAddLink.mockResolvedValue({
    id: "shelf-link",
    kind: "link",
    display_name: "暂存链接",
    pinned: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  notesConvert.mockResolvedValue({ duplicate: false });
  clipboardCopy.mockResolvedValue(true);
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
  useUiStore.setState({
    tab: "tasks",
    collectionSub: "inbox",
    pendingTab: null,
    toasts: [],
  });
});

afterEach(() => {
  cleanup();
});

describe("InboxLite", () => {
  it("打开面板取未处理切片与计数，列出内容预览", async () => {
    quickCaptureList.mockResolvedValue([item("c1", "周一提醒我修登录页"), item("c2", "产品灵感：深色主题")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 2 });
    render(<InboxLite />);
    await screen.findByText("周一提醒我修登录页");
    expect(quickCaptureList).toHaveBeenCalledWith("inbox", null, null, 30, 0);
    expect(screen.getByText("产品灵感：深色主题")).toBeTruthy();
    expect(screen.getByText(/未处理 2 条/)).toBeTruthy();
  });

  it("快捷转为任务：调用既有命令并立即移出未处理列表", async () => {
    quickCaptureList
      .mockResolvedValueOnce([item("c1", "周一提醒我修登录页")])
      .mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    convertToTask.mockResolvedValue(item("c1", "周一提醒我修登录页", { status: "converted", task_id: "t1" }));
    render(<InboxLite />);
    await screen.findByText("周一提醒我修登录页");

    fireEvent.click(screen.getByRole("button", { name: "将「周一提醒我修登录页」转为任务" }));
    await waitFor(() => expect(convertToTask).toHaveBeenCalledWith("c1"));
    await waitFor(() => expect(screen.queryByText("周一提醒我修登录页")).toBeNull());
    expect(screen.getByText("已转为任务")).toBeTruthy();
  });

  it("标记已处理失败：记录保留并给出可重试提示", async () => {
    quickCaptureList.mockResolvedValue([item("c2", "产品灵感：深色主题")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    markHandled.mockRejectedValue(new Error("db locked"));
    render(<InboxLite />);
    await screen.findByText("产品灵感：深色主题");

    fireEvent.click(screen.getByRole("button", { name: "标记「产品灵感：深色主题」已处理" }));
    await screen.findByText("标记失败，请重试");
    expect(markHandled).toHaveBeenCalledWith("c2");
    expect(screen.getByText("产品灵感：深色主题")).toBeTruthy();
  });

  it("没有未处理记录 → 空态 + 完整收集箱入口（不显示错误）", async () => {
    quickCaptureList.mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "task", inbox_count: 0 });
    render(<InboxLite />);
    await screen.findByText("没有未处理的记录");
    // 头部与空态各有一个完整收集箱入口
    expect(screen.getAllByRole("button", { name: "打开完整收集箱" }).length).toBeGreaterThanOrEqual(2);
  });

  it("读取失败且无旧数据 → 错误空态，重试重新拉取", async () => {
    quickCaptureList.mockRejectedValueOnce(new Error("db locked"));
    render(<InboxLite />);
    await screen.findByText("收集箱读取失败");
    expect(screen.queryByText("没有未处理的记录")).toBeNull();
    // 面板计数不冒充：读取失败时未处理数保持未确认（0 只是初始值，不作为结论展示）
    expect(screen.getByText("读取失败")).toBeTruthy();

    quickCaptureList.mockResolvedValueOnce([item("c3", "重试后拿到的记录")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    act(() => screen.getByRole("button", { name: "重试" }).click());
    await screen.findByText("重试后拿到的记录");
    expect(quickCaptureList).toHaveBeenCalledTimes(2);
  });

  it("读取失败但有旧数据 → 旧列表保留 + 错误条（不清空已成功数据）", async () => {
    quickCaptureList.mockResolvedValueOnce([item("c1", "第一次成功的记录")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    render(<InboxLite />);
    await screen.findByText("第一次成功的记录");

    // 模拟一次失败的实时刷新（App 的 quick-capture-created → store.load → lite 顺带刷新）
    quickCaptureList.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      await useCaptureStore.getState().loadInboxLite();
    });
    await screen.findByText("读取失败，显示的是上次结果");
    expect(screen.getByText("第一次成功的记录")).toBeTruthy();
    // 错误条上的重试按钮可再次拉取
    quickCaptureList.mockResolvedValueOnce([item("c2", "重试成功的记录")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    act(() => screen.getByRole("button", { name: "重试读取收集箱" }).click());
    await screen.findByText("重试成功的记录");
    expect(screen.queryByText("读取失败，显示的是上次结果")).toBeNull();
  });

  it("面板卸载释放 lite 切片（作废在途响应）", async () => {
    quickCaptureList.mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
    const { unmount } = render(<InboxLite />);
    await screen.findByText("没有未处理的记录");
    unmount();
    expect(useCaptureStore.getState().lite).toBeNull();
  });

  it("完整收集箱入口走既有 Tab 导航（openFullApp('inbox')）", async () => {
    quickCaptureList.mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
    const { container } = render(<InboxLite />);
    await screen.findByText("没有未处理的记录");
    // 头部与底栏各有一个进入完整收集箱的按钮
    const links = Array.from(container.querySelectorAll("button")).filter((b) =>
      (b.getAttribute("aria-label") ?? b.textContent ?? "").includes("完整收集箱"),
    );
    expect(links.length).toBeGreaterThanOrEqual(2);
  });

  it("切到「文件」：保留快速收集列表，投递子页读取目标配置", async () => {
    quickCaptureList.mockResolvedValue([item("c1", "未处理的一条")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    render(<InboxLite />);
    await screen.findByText("未处理的一条");

    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    await screen.findByText("还没有文件投递目标");
    expect(dropTargets).toHaveBeenCalledTimes(1);
    // 切换是卸载而不是叠加：快速收集的列表不再渲染
    expect(screen.queryByText("未处理的一条")).toBeNull();
    expect(screen.getByText(/拖文件到卡片即可投递|把文件拖到目标卡片/)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "快速收集" }));
    await screen.findByText("未处理的一条");
  });

  it("方向键切换真实子页并同步焦点、面板关联和记忆", async () => {
    quickCaptureList.mockResolvedValue([item("c1", "键盘切换前的记录")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    render(<InboxLite />);
    await screen.findByText("键盘切换前的记录");

    const captureTab = screen.getByRole("tab", { name: "快速收集" });
    const filesTab = screen.getByRole("tab", { name: "文件" });
    captureTab.focus();
    fireEvent.keyDown(captureTab, { key: "ArrowRight" });
    await screen.findByText("还没有文件投递目标");
    expect(document.activeElement).toBe(filesTab);
    expect(filesTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(filesTab.id);
    expect(filesTab.getAttribute("aria-controls")).toBe(screen.getByRole("tabpanel").id);
    expect(localStorage.getItem("taskdock.capsule.inbox.sub.v1")).toBe("drop");
    expect(screen.queryByText("键盘切换前的记录")).toBeNull();

    fireEvent.keyDown(filesTab, { key: "Home" });
    await screen.findByText("键盘切换前的记录");
    expect(document.activeElement).toBe(captureTab);
    expect(captureTab.getAttribute("aria-selected")).toBe("true");
    expect(localStorage.getItem("taskdock.capsule.inbox.sub.v1")).toBe("capture");
  });

  it("记住上次使用的子页（localStorage），下次打开直达文件子页", async () => {
    quickCaptureList.mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
    const first = render(<InboxLite />);
    await screen.findByText("没有未处理的记录");
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    await screen.findByText("还没有文件投递目标");
    expect(localStorage.getItem("taskdock.capsule.inbox.sub.v1")).toBe("drop");
    first.unmount();

    render(<InboxLite />);
    // 重新打开直接落在文件子页
    await screen.findByText("还没有文件投递目标");
    expect(screen.getByRole("tab", { name: "文件" }).getAttribute("aria-selected")).toBe("true");
  });

  it("读取 localStorage 失败时回落到快速收集（不因偏好存储异常白屏）", async () => {
    const spy = vi.spyOn(window.localStorage, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    quickCaptureList.mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
    render(<InboxLite />);
    await screen.findByText("没有未处理的记录");
    expect(screen.getByRole("tab", { name: "快速收集" }).getAttribute("aria-selected")).toBe("true");
    spy.mockRestore();
  });

  it("「快速笔记」入口：导航成功后打开完整收集箱的笔记子页", async () => {
    quickCaptureList.mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
    render(<InboxLite />);
    await screen.findByText("没有未处理的记录");

    fireEvent.click(screen.getByRole("button", { name: "快速笔记" }));
    expect(navigate).toHaveBeenCalledWith({ tab: "inbox", sub: "notes" });
    expect(useUiStore.getState().tab).toBe("tasks");
    expect(useUiStore.getState().collectionSub).toBe("inbox");
  });
  it("「快速笔记」导航保存中被拒绝：不提前改子页、不残留意图", async () => {
    const unregister = registerTabGuard({
      id: "inbox-lite-quick-notes-busy",
      label: () => "笔记",
      isDirty: () => false,
      isBusy: () => true,
      discard: vi.fn(),
    });
    try {
      quickCaptureList.mockResolvedValue([]);
      quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
      render(<InboxLite />);
      await screen.findByText("没有未处理的记录");

      fireEvent.click(screen.getByRole("button", { name: "快速笔记" }));
      expect(useUiStore.getState().tab).toBe("tasks");
      expect(useUiStore.getState().collectionSub).toBe("inbox");
      expect(useUiStore.getState().pendingTab).toBeNull();
    } finally {
      unregister();
    }
  });

  it("「快速笔记」导航被未保存草稿拦截：取消不残留、确认后才切到笔记子页", async () => {
    const discard = vi.fn();
    const unregister = registerTabGuard({
      id: "inbox-lite-quick-notes-dirty",
      label: () => "笔记",
      isDirty: () => true,
      isBusy: () => false,
      discard,
    });
    try {
      quickCaptureList.mockResolvedValue([]);
      quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
      render(<InboxLite />);
      await screen.findByText("没有未处理的记录");

      fireEvent.click(screen.getByRole("button", { name: "快速笔记" }));
      expect(navigate).toHaveBeenCalledWith({ tab: "inbox", sub: "notes" });
      expect(useUiStore.getState().collectionSub).toBe("inbox");
      expect(useUiStore.getState().pendingTab).toBeNull();
      expect(discard).not.toHaveBeenCalled();
    } finally { unregister(); }
  });
  it("「快速笔记」只在快速收集子页出现，不干扰文件子页", async () => {
    quickCaptureList.mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
    render(<InboxLite />);
    await screen.findByText("没有未处理的记录");
    expect(screen.getByRole("button", { name: "快速笔记" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    await screen.findByText("还没有文件投递目标");
    expect(screen.queryByRole("button", { name: "快速笔记" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "快速收集" }));
    await screen.findByText("没有未处理的记录");
    expect(screen.getByRole("button", { name: "快速笔记" })).toBeTruthy();
  });

  it("头部「快速记录」打开既有快速捕获窗口", async () => {
    quickCaptureList.mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
    render(<InboxLite />);
    await screen.findByText("没有未处理的记录");

    fireEvent.click(screen.getByRole("button", { name: "快速记录" }));
    await waitFor(() => expect(quickCaptureShow).toHaveBeenCalledTimes(1));
  });

  it("更多菜单复制内容，记录保留", async () => {
    quickCaptureList.mockResolvedValue([item("c9", "待办：写周报")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    render(<InboxLite />);
    await screen.findByText("待办：写周报");

    fireEvent.click(screen.getByRole("button", { name: "「待办：写周报」更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "复制内容" }));

    await waitFor(() => expect(clipboardCopy).toHaveBeenCalledWith("待办：写周报"));
    expect(await screen.findByText("已复制")).toBeTruthy();
    expect(screen.getByText("待办：写周报")).toBeTruthy();
  });

  it("更多菜单转为笔记，保留捕获记录", async () => {
    quickCaptureList.mockResolvedValue([item("c9", "待办：写周报")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    render(<InboxLite />);
    await screen.findByText("待办：写周报");

    fireEvent.click(screen.getByRole("button", { name: "「待办：写周报」更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "转为笔记" }));

    await waitFor(() => expect(notesConvert).toHaveBeenCalledWith("c9"));
    expect(await screen.findByText("已转为笔记（保留本条）")).toBeTruthy();
    expect(screen.getByText("待办：写周报")).toBeTruthy();
  });

  it("更多菜单发送到暂存架，保留捕获记录", async () => {
    quickCaptureList.mockResolvedValue([item("c9", "待办：写周报")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    render(<InboxLite />);
    await screen.findByText("待办：写周报");

    fireEvent.click(screen.getByRole("button", { name: "「待办：写周报」更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "发送到暂存架" }));

    await waitFor(() =>
      expect(shelfAddText).toHaveBeenCalledWith("待办：写周报", null),
    );
    expect(await screen.findByText("已发送到暂存架（保留本条）")).toBeTruthy();
    expect(screen.getByText("待办：写周报")).toBeTruthy();
  });

  it("删除需要面板内二次确认，确认后移出列表", async () => {
    quickCaptureList
      .mockResolvedValueOnce([item("c9", "待办：写周报")])
      .mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    render(<InboxLite />);
    await screen.findByText("待办：写周报");

    fireEvent.click(screen.getByRole("button", { name: "「待办：写周报」更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "确认删除捕获记录",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() => expect(quickCaptureDelete).toHaveBeenCalledWith("c9"));
    expect(await screen.findByText("已删除记录")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("待办：写周报")).toBeNull());
  });

  it("搜索防抖 + 类型/状态组合走后端查询", async () => {
    quickCaptureList.mockResolvedValue([item("c1", "记录 A")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    render(<InboxLite />);
    await screen.findByText("记录 A");
    expect(quickCaptureList).toHaveBeenLastCalledWith("inbox", null, null, 30, 0);

    fireEvent.click(screen.getByRole("button", { name: "任务" }));
    await waitFor(() =>
      expect(quickCaptureList).toHaveBeenLastCalledWith("inbox", "task", null, 30, 0),
    );
    await screen.findByText("记录 A");

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() =>
      expect(quickCaptureList).toHaveBeenLastCalledWith("all", "task", null, 30, 0),
    );
    await screen.findByText("记录 A");

    fireEvent.change(screen.getByPlaceholderText("搜索收集箱记录…"), {
      target: { value: "周报" },
    });
    await waitFor(
      () => expect(quickCaptureList).toHaveBeenLastCalledWith("all", "task", "周报", 30, 0),
      { timeout: 1500 },
    );
  });

  it("全部筛选下标记已处理：记录保留并显示真实状态，不再给重复动作", async () => {
    const raw = item("c1", "周一提醒我修登录页");
    const handled = { ...raw, status: "handled" as const };
    quickCaptureList.mockResolvedValueOnce([raw]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    render(<InboxLite />);
    await screen.findByText("周一提醒我修登录页");

    quickCaptureList.mockResolvedValueOnce([raw]);
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() =>
      expect(quickCaptureList).toHaveBeenLastCalledWith("all", null, null, 30, 0),
    );
    await screen.findByText("周一提醒我修登录页");

    markHandled.mockResolvedValue(handled);
    quickCaptureList.mockResolvedValueOnce([handled]);
    fireEvent.click(screen.getByRole("button", { name: "标记「周一提醒我修登录页」已处理" }));
    await waitFor(() => expect(markHandled).toHaveBeenCalledWith("c1"));
    await screen.findByText("已标记为已处理");
    expect(screen.getByText("已处理", { selector: ".cap-tag" })).toBeTruthy();
    expect(screen.getByText("周一提醒我修登录页")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "标记「周一提醒我修登录页」已处理" }),
    ).toBeNull();
  });

  it("批量标记已处理：二次确认后只按回执移除成功项并退出批量", async () => {
    quickCaptureList.mockResolvedValue([
      item("c1", "记录一"),
      item("c2", "记录二"),
    ]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 2 });
    batchMarkHandled.mockResolvedValue({
      requested: 2,
      succeeded: 2,
      skipped: 0,
      succeeded_ids: ["c1", "c2"],
      failed: [],
    });
    render(<InboxLite />);
    await screen.findByText("记录一");

    fireEvent.click(screen.getByRole("button", { name: "批量选择" }));
    fireEvent.click(screen.getByRole("button", { name: "选择「记录一」" }));
    fireEvent.click(screen.getByRole("button", { name: "选择「记录二」" }));
    expect(screen.getByText("已选 2 条")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "标记已处理" }));
    const dialog = await screen.findByRole("alertdialog", { name: "确认批量操作" });
    quickCaptureList.mockResolvedValue([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "确认" }));

    await waitFor(() =>
      expect(batchMarkHandled).toHaveBeenCalledWith(["c1", "c2"]),
    );
    expect(await screen.findByText("已标记 2 条为已处理")).toBeTruthy();
    expect(screen.getByRole("button", { name: "批量选择" })).toBeTruthy();
  });

  it("批量部分失败：失败项留在选中集，不假称全部成功", async () => {
    quickCaptureList.mockResolvedValue([
      item("c1", "记录一"),
      item("c2", "记录二"),
    ]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 2 });
    batchConvertToTask.mockResolvedValue({
      requested: 2,
      succeeded: 1,
      skipped: 0,
      succeeded_ids: ["c1"],
      failed: [{ id: "c2", error: "db busy" }],
    });
    render(<InboxLite />);
    await screen.findByText("记录一");
    fireEvent.click(screen.getByRole("button", { name: "批量选择" }));
    fireEvent.click(screen.getByRole("button", { name: "全选当前" }));
    fireEvent.click(screen.getByRole("button", { name: "转任务" }));
    const dialog = await screen.findByRole("alertdialog", { name: "确认批量操作" });
    quickCaptureList.mockResolvedValue([item("c2", "记录二")]);
    fireEvent.click(within(dialog).getByRole("button", { name: "确认" }));

    await waitFor(() => expect(batchConvertToTask).toHaveBeenCalledWith(["c1", "c2"]));
    expect(await screen.findByText(/失败 1/)).toBeTruthy();
    expect(screen.getByText("已选 1 条")).toBeTruthy();
    expect(screen.getByText("记录二")).toBeTruthy();
  });

  it("批量命令抛错：不显示成功，保留记录与提示", async () => {
    quickCaptureList.mockResolvedValue([item("c1", "记录一")]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 1 });
    batchMarkHandled.mockRejectedValue(new Error("boom"));
    render(<InboxLite />);
    await screen.findByText("记录一");
    fireEvent.click(screen.getByRole("button", { name: "批量选择" }));
    fireEvent.click(screen.getByRole("button", { name: "选择「记录一」" }));
    fireEvent.click(screen.getByRole("button", { name: "标记已处理" }));
    const dialog = await screen.findByRole("alertdialog", { name: "确认批量操作" });
    fireEvent.click(within(dialog).getByRole("button", { name: "确认" }));

    expect(await screen.findByText("批量操作失败，请重试")).toBeTruthy();
    expect(screen.queryByText(/已标记 \d+ 条/)).toBeNull();
    expect(screen.getByText("记录一")).toBeTruthy();
    expect(screen.getByText("已选 1 条")).toBeTruthy();
  });

  it("筛选无结果给出可清空筛选的空态，不冒充收集箱为空", async () => {
    quickCaptureList.mockResolvedValue([]);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 0 });
    render(<InboxLite />);
    await screen.findByText("没有未处理的记录");
    quickCaptureList.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole("button", { name: "想法" }));
    await screen.findByText("没有匹配的记录");
    expect(screen.queryByText("没有未处理的记录")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    await waitFor(() =>
      expect(quickCaptureList).toHaveBeenLastCalledWith("inbox", null, null, 30, 0),
    );
    await screen.findByText("没有未处理的记录");
  });

  it("达到 30 条上限时显示截断说明", async () => {
    const many = Array.from({ length: 30 }, (_, i) => item(`c${i}`, `记录 ${i}`));
    quickCaptureList.mockResolvedValue(many);
    quickCaptureState.mockResolvedValue({ draft: null, last_type: "text", inbox_count: 30 });
    render(<InboxLite />);
    await screen.findByText("记录 0");
    expect(screen.getByText("仅显示最近 30 条")).toBeTruthy();
  });
});
