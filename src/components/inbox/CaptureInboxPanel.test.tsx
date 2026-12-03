/**
 * @vitest-environment jsdom
 */
//! CaptureInboxPanel 行为测试（jsdom）：
//! 列表加载与筛选、复制/转任务/标记已处理/删除（含就地二次确认）、空态与错误态。
//! bridge 命令与剪贴板复制均 mock，store 使用真实实现以覆盖计数联动。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import CaptureInboxPanel from "./CaptureInboxPanel";
import { useCaptureStore } from "../../store/useCaptureStore";
import { useUiStore } from "../../store/useUiStore";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { useNotesStore } from "../../store/useNotesStore";
import { __resetLocaleForTests, setLocalePreference } from "../../i18n";
import { WorkbenchDetailHostProvider } from "../../workbench/pageDetail";
import type { CaptureItem } from "../../lib/bridge";

const bridge = vi.hoisted(() => ({
  quickCaptureList: vi.fn(),
  quickCaptureState: vi.fn(),
  quickCaptureGet: vi.fn(),
  quickCaptureConvertToTask: vi.fn(),
  quickCaptureMarkHandled: vi.fn(),
  quickCaptureDelete: vi.fn(),
  quickCaptureBatchMarkHandled: vi.fn(),
  quickCaptureBatchConvertToTask: vi.fn(),
  quickCaptureShelfDeliver: vi.fn(),
  quickCaptureBatchDeliver: vi.fn(),
  shelfGroups: vi.fn(async () => []),
  quickCaptureFocusPage: vi.fn(),
  quickCaptureShow: vi.fn(async () => ({
    visible: true,
    focused: true,
    focusError: null as string | null,
  })),
  quickCaptureAttachmentThumb: vi.fn(async () => "data:image/png;base64,thumb"),
}));

const clipboard = vi.hoisted(() => ({
  copyText: vi.fn(async () => true),
}));

const shelfStore = vi.hoisted(() => ({
  addText: vi.fn(async () => ({ id: "shelf-1" })),
  addLink: vi.fn(async () => ({ id: "shelf-2" })),
}));

vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bridge")>()),
  ...bridge,
}));

vi.mock("../../lib/clipboard", () => clipboard);

vi.mock("../../store/useShelfStore", () => ({
  useShelfStore: (selector: (s: typeof shelfStore) => unknown) => selector(shelfStore),
}));

function makeItem(overrides: Partial<CaptureItem> = {}): CaptureItem {
  return {
    id: "cap-1",
    client_id: "client-1",
    kind: "task",
    content: "明天 10 点交周报",
    url: null,
    note: null,
    status: "inbox",
    task_id: null,
    source: "quick-capture",
    created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    attachments: [],
    ...overrides,
  };
}

const INBOX_ITEM = makeItem();
const DONE_ITEM = makeItem({
  id: "cap-2",
  client_id: "client-2",
  kind: "idea",
  content: "给收集箱加一个导出按钮",
  status: "converted",
});

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  shelfStore.addText.mockResolvedValue({ id: "shelf-1" });
  shelfStore.addLink.mockResolvedValue({ id: "shelf-2" });
  useGlobalSearchStore.setState({ pendingLocate: null });
  useUiStore.setState({ tab: "tasks", collectionSub: "inbox", toasts: [], toast: null });
  useCaptureStore.setState({
    items: [],
    filter: "inbox",
    kindFilter: "all",
    query: "",
    locateItem: null,
    loading: false,
    error: null,
    inboxCount: 0,
  });
  useNotesStore.setState({
    convertCapture: vi.fn(async () => ({
      note: {
        id: "note-1",
        title: "转换后的笔记",
        content: "正文",
        pinned: false,
        favorite: false,
        task_id: null,
        workspace_id: null,
        source_capture_id: "cap-1",
        revision: 1,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      duplicate: false,
    })) as never,
  });
  bridge.quickCaptureState.mockResolvedValue({
    draft: null,
    last_type: "task",
    inbox_count: 1,
  });
  bridge.quickCaptureList.mockImplementation(async (status: string) =>
    status === "inbox" ? [INBOX_ITEM] : [INBOX_ITEM, DONE_ITEM],
  );
});

describe("CaptureInboxPanel", () => {
  it("批量选择只作用于当前列表，逐项报告并只保留失败项", async () => {
    const user = userEvent.setup();
    bridge.quickCaptureBatchMarkHandled.mockResolvedValueOnce({
      requested: 1,
      succeeded: 1,
      skipped: 0,
      succeeded_ids: ["cap-1"],
      failed: [],
    });
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "批量处理" }));
    await user.click(screen.getByText("明天 10 点交周报"));
    expect(screen.getByText("已选择 1 / 100")).toBeTruthy();
    const batchBar = screen.getByRole("toolbar", { name: "批量操作" });
    await user.click(within(batchBar).getByRole("button", { name: "标记已处理" }));

    await waitFor(() =>
      expect(bridge.quickCaptureBatchMarkHandled).toHaveBeenCalledWith(["cap-1"]),
    );
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(
        "批量标记已处理：成功 1，跳过 0，失败 0",
      ),
    );
    await waitFor(() => expect(screen.getByText("已选择 0 / 100")).toBeTruthy());
  });

  it("进入专注自动退出批量并清空选择，退出后焦点回到专注按钮", async () => {
    const user = userEvent.setup();
    bridge.quickCaptureFocusPage.mockResolvedValue({
      items: [makeItem({ id: "cap-focus", content: "专注条目" })],
      total: 1,
      next_cursor: null,
      has_more: false,
      session_token: "t-1",
    });
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "批量处理" }));
    await user.click(screen.getByText("明天 10 点交周报"));
    expect(screen.getByText("已选择 1 / 100")).toBeTruthy();

    // 进入专注：批量工具条隐藏，旧批量选择被清空。
    await user.click(screen.getByRole("button", { name: "进入专注处理" }));
    expect(await screen.findByText("专注条目")).toBeTruthy();
    expect(screen.queryByRole("toolbar", { name: "批量操作" })).toBeNull();

    // 退出专注：回到列表，焦点回到启动按钮；ref 为空/卸载时不抢焦点。
    await user.click(screen.getByRole("button", { name: /退出专注/ }));
    await screen.findByText("明天 10 点交周报");
    const focusBtn = screen.getByRole("button", { name: "进入专注处理" });
    await waitFor(() => expect(document.activeElement).toBe(focusBtn));
  });

  it("页内「+ 快速记录」打开既有快速捕获窗口（不另建保存系统）", async () => {
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    const btn = screen.getByRole("button", { name: "快速记录到收集箱" });
    expect(btn.textContent).toContain("快速记录");
    await user.click(btn);
    expect(bridge.quickCaptureShow).toHaveBeenCalledTimes(1);
  });

  it("快速捕获窗口打开失败：如实提示，不伪装成功", async () => {
    const user = userEvent.setup();
    bridge.quickCaptureShow.mockRejectedValueOnce(new Error("window missing"));
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "快速记录到收集箱" }));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(
        "无法打开快速捕获：window missing",
      ),
    );
  });

  it("快速捕获窗口已显示但系统拒绝聚焦：区分提示，不误报打开失败", async () => {
    const user = userEvent.setup();
    bridge.quickCaptureShow.mockResolvedValueOnce({
      visible: true,
      focused: false,
      focusError: "前台锁拒绝" as string | null,
    });
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "快速记录到收集箱" }));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(
        "快速捕获已打开，但系统未允许自动聚焦：前台锁拒绝",
      ),
    );
    expect(useUiStore.getState().toasts.map((t) => t.message)).not.toContain(
      "无法打开快速捕获：前台锁拒绝",
    );
  });

  it("进入收集箱加载未处理列表并渲染类型、内容与时间", async () => {
    render(<CaptureInboxPanel />);

    expect(await screen.findByText("明天 10 点交周报")).toBeTruthy();
    expect(bridge.quickCaptureList).toHaveBeenCalledWith("inbox", null, null, 51, 0);
    const list = screen.getByRole("list", { name: "捕获记录" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByText("任务")).toBeTruthy();
    expect(within(list).queryByText("已转任务")).toBeNull();
  });

  it("筛选切到全部时重新加载并显示状态标签", async () => {
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "全部" }));

    await waitFor(() => {
      expect(bridge.quickCaptureList).toHaveBeenLastCalledWith("all", null, null, 51, 0);
    });
    expect(await screen.findByText("给收集箱加一个导出按钮")).toBeTruthy();
    expect(screen.getByText("已转任务")).toBeTruthy();
    const list = screen.getByRole("list", { name: "捕获记录" });
    expect(within(list).getByText("未处理")).toBeTruthy();
  });

  it("复制按钮复制条目内容（链接优先复制 URL）", async () => {
    const linkItem = makeItem({
      id: "cap-link",
      client_id: "client-link",
      kind: "link",
      content: "https://example.com/a 参考文档",
      url: "https://example.com/a",
      note: "参考文档",
    });
    bridge.quickCaptureList.mockResolvedValue([linkItem]);
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);

    await user.click(await screen.findByRole("button", { name: "复制链接" }));

    expect(clipboard.copyText).toHaveBeenCalledWith("https://example.com/a");
  });

  it("转为任务后条目从未处理列表移除并递减徽标计数", async () => {
    bridge.quickCaptureConvertToTask.mockResolvedValue({
      ...INBOX_ITEM,
      status: "converted",
      task_id: "task-9",
    });
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "转为任务" }));

    await waitFor(() => {
      expect(bridge.quickCaptureConvertToTask).toHaveBeenCalledWith("cap-1");
    });
    await waitFor(() => {
      expect(screen.queryByText("明天 10 点交周报")).toBeNull();
    });
    expect(useCaptureStore.getState().inboxCount).toBe(0);
    const toast = useUiStore
      .getState()
      .toasts.find((t) => t.message.startsWith("已转为任务"));
    expect(toast?.action?.label).toBe("查看任务");
  });

  it("标记已处理：未处理列表移除条目", async () => {
    bridge.quickCaptureMarkHandled.mockResolvedValue({ ...INBOX_ITEM, status: "handled" });
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "标记已处理" }));

    await waitFor(() => {
      expect(bridge.quickCaptureMarkHandled).toHaveBeenCalledWith("cap-1");
    });
    await waitFor(() => {
      expect(screen.queryByText("明天 10 点交周报")).toBeNull();
    });
    const toast = useUiStore
      .getState()
      .toasts.find((t) => t.message === "已标记为已处理");
    expect(toast?.action?.label).toBe("查看全部");
  });

  it("已转任务条目不能再次转任务，也不能补标记已处理", async () => {
    bridge.quickCaptureList.mockResolvedValue([DONE_ITEM]);
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);

    await user.click(screen.getByRole("button", { name: "全部" }));
    const convert = (await screen.findByRole("button", {
      name: "转为任务",
    })) as HTMLButtonElement;
    const handled = screen.getByRole("button", {
      name: "标记已处理",
    }) as HTMLButtonElement;
    expect(convert.disabled).toBe(true);
    // converted 已由转任务落地；后端 mark_handled 保持原记录，不能展示假成功。
    expect(handled.disabled).toBe(true);
  });

  it("删除需要就地二次确认：取消保留，确认后调用删除", async () => {
    bridge.quickCaptureDelete.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "删除" }));
    expect(screen.getByRole("button", { name: "确认删除" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("button", { name: "确认删除" })).toBeNull();
    expect(bridge.quickCaptureDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => {
      expect(bridge.quickCaptureDelete).toHaveBeenCalledWith("cap-1");
    });
    await waitFor(() => {
      expect(screen.queryByText("明天 10 点交周报")).toBeNull();
    });
  });

  it("空态区分历史仍在与真正为空：未处理为空给出查看全部入口", async () => {
    bridge.quickCaptureState
      .mockResolvedValueOnce({
        draft: null,
        last_type: "task",
        inbox_count: 0,
        total_count: 3,
      })
      .mockResolvedValue({
        draft: null,
        last_type: "task",
        inbox_count: 0,
        total_count: 0,
      });
    bridge.quickCaptureList.mockResolvedValue([]);
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);

    expect(await screen.findByText("没有未处理记录")).toBeTruthy();
    expect(screen.getByText(/历史记录还在「全部」里（共 3 条）/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "查看全部" }));
    expect(await screen.findByText("还没有捕获记录")).toBeTruthy();
  });

  it("搜索输入防抖后把关键词交给后端并显示搜索空态", async () => {
    bridge.quickCaptureState.mockResolvedValue({
      draft: null,
      last_type: "task",
      inbox_count: 3,
      total_count: 3,
    });
    bridge.quickCaptureList.mockImplementation(
      async (_status: string, _kind: string | null, query: string | null) =>
        query ? [] : [INBOX_ITEM, DONE_ITEM],
    );
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.type(screen.getByLabelText("搜索捕获内容"), "不存在");
    await waitFor(() => {
      expect(bridge.quickCaptureList).toHaveBeenCalledWith(
        "inbox",
        null,
        "不存在",
        51,
        0,
      );
    });
    expect(await screen.findByText("没有匹配的捕获记录")).toBeTruthy();
    expect(screen.getByText(/没有找到包含「不存在」/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(await screen.findByText("明天 10 点交周报")).toBeTruthy();
  });

  it("加载失败显示错误与重试，重试成功后渲染列表", async () => {
    bridge.quickCaptureList
      .mockRejectedValueOnce(new Error("网络错误"))
      .mockResolvedValueOnce([INBOX_ITEM]);
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("加载失败：网络错误");
    await user.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByText("明天 10 点交周报")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("刷新按钮重新加载当前筛选", async () => {
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "刷新收集箱" }));

    await waitFor(() => {
      expect(bridge.quickCaptureList).toHaveBeenCalledTimes(2);
    });
  });

  it("类型筛选交给后端并只渲染该类型结果", async () => {
    const first = Array.from({ length: 51 }, (_, i) =>
      makeItem({
        id: `page1-${i}`,
        client_id: `page1-c-${i}`,
        kind: "task",
        content: `第一页任务 ${i}`,
      }),
    );
    const linkItem = makeItem({
      id: "page2-link",
      client_id: "page2-c-link",
      kind: "link",
      content: "第二页链接",
      url: "https://example.com/late",
    });
    bridge.quickCaptureList.mockReset();
    bridge.quickCaptureList.mockImplementation(
      async (_status: string, kind: string | null) => (kind === "link" ? [linkItem] : first),
    );
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("第一页任务 0");

    await user.click(screen.getByRole("button", { name: "链接" }));
    await waitFor(() => {
      expect(bridge.quickCaptureList).toHaveBeenCalledWith(
        "inbox",
        "link",
        null,
        51,
        0,
      );
    });
    expect(await screen.findByText("第二页链接")).toBeTruthy();
    expect(screen.queryByText("第一页任务 0")).toBeNull();
  });

  it("第一页没有图片附件，加载更多后出现的附件仍能展示缩略图", async () => {
    const first = Array.from({ length: 51 }, (_, i) =>
      makeItem({
        id: `noatt-${i}`,
        client_id: `noatt-c-${i}`,
        kind: "text",
        content: `无附件 ${i}`,
      }),
    );
    bridge.quickCaptureList.mockReset();
    bridge.quickCaptureList
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce([
        makeItem({
          id: "with-att",
          client_id: "with-att-c",
          kind: "text",
          content: "迟到附件条目",
          attachments: [
            {
              id: "att-late",
              mime: "image/png",
              byte_size: 2048,
              width: 640,
              height: 360,
              position: 0,
            },
          ],
        }),
      ]);
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("无附件 0");
    await user.click(screen.getByRole("button", { name: "加载更多捕获记录" }));
    expect(await screen.findByText("迟到附件条目")).toBeTruthy();
    expect(await screen.findByRole("group", { name: "图片附件（1 张）" })).toBeTruthy();
    await waitFor(() =>
      expect(bridge.quickCaptureAttachmentThumb).toHaveBeenCalledWith("att-late"),
    );
  });
});

describe("CaptureInboxPanel 跨模块转存（v0.8）", () => {
  async function renderWithItem(overrides: Partial<CaptureItem>) {
    render(<CaptureInboxPanel />);
    // 等初始加载完成（beforeEach 已 mock quickCaptureList 返回 INBOX_ITEM：task 类型）
    await waitFor(() => expect(screen.getByLabelText(/任务：/)).toBeTruthy());
    const target = makeItem(overrides);
    useCaptureStore.setState({ items: [target] });
    const item = await screen.findByLabelText(new RegExp(`^${overrides.kind === "link" ? "链接" : "文字"}：`));
    return { item, btn: within(item).getByRole("button", { name: `添加到暂存架：${overrides.kind === "link" ? "链接" : "文字"}` }) };
  }

  it("文本条目「添加到暂存架」调用 addText，成功后原条目保留", async () => {
    const user = userEvent.setup();
    const { btn } = await renderWithItem({ kind: "text", content: "转存文本样例" });
    await user.click(btn);
    await waitFor(() => expect(shelfStore.addText).toHaveBeenCalledWith("转存文本样例"));
    expect(shelfStore.addText).toHaveBeenCalledTimes(1);
  });

  it("链接条目转存调用 addLink（携带 URL），原条目保留", async () => {
    shelfStore.addText.mockClear();
    const user = userEvent.setup();
    const { btn } = await renderWithItem({ kind: "link", content: "示例站", url: "https://example.com/a" });
    await user.click(btn);
    await waitFor(() => expect(shelfStore.addLink).toHaveBeenCalledWith("https://example.com/a"));
    expect(shelfStore.addText).not.toHaveBeenCalled();
  });

  it("失败时提示错误且原条目状态不变", async () => {
    shelfStore.addText.mockRejectedValueOnce(new Error("配额不足"));
    const user = userEvent.setup();
    const { btn } = await renderWithItem({ kind: "text", content: "转存失败样例" });
    await user.click(btn);
    // Toast 渲染在应用外壳（App），此处断言 ui store 的队列与原条目保留
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((t) => t.message.includes("配额不足"))).toBe(true),
    );
    expect(screen.getByText(/转存失败样例/)).toBeTruthy();
  });

  it("在途守卫：转存进行中按钮禁用，连点不重复创建", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    shelfStore.addText.mockImplementationOnce(() => gate.then(() => ({ id: "shelf-9" })));
    const user = userEvent.setup();
    const { btn } = await renderWithItem({ kind: "text", content: "在途守卫样例" });
    await user.click(btn);
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    release();
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    expect(shelfStore.addText).toHaveBeenCalledTimes(1);
  });
});

  it("计数查询失败时保留上次服务端总数", async () => {
    useCaptureStore.setState({ inboxCount: 87, inboxCountLoaded: true });
    bridge.quickCaptureState.mockRejectedValueOnce(new Error("unavailable"));
    await useCaptureStore.getState().load();
    expect(useCaptureStore.getState().items).toHaveLength(1);
    expect(useCaptureStore.getState().inboxCount).toBe(87);
  });

describe("CaptureInboxPanel 来源定位（P1-02）", () => {
  function intent(id: string, token = 1) {
    return {
      category: "capture",
      id,
      kind: "capture",
      parentId: null as string | null,
      keyword: "",
      token,
    };
  }

  async function expectLocateFlash(id: string) {
    await waitFor(() => {
      const row = document.querySelector<HTMLElement>(`[data-capture-id="${id}"]`);
      expect(row).toBeTruthy();
      expect(row!.classList.contains("gs-locate-flash")).toBe(true);
    });
  }

  it("来源状态 inbox：复位全部筛选并选中高亮", async () => {
    const inbox = makeItem({
      id: "cap-inbox-locate",
      client_id: "client-inbox-locate",
      kind: "text",
      content: "未处理来源记录",
      status: "inbox",
    });
    bridge.quickCaptureList.mockResolvedValue([inbox]);
    useGlobalSearchStore.setState({ pendingLocate: intent("cap-inbox-locate") });
    render(<CaptureInboxPanel />);

    expect(await screen.findByText("未处理来源记录")).toBeTruthy();
    expect(useCaptureStore.getState().filter).toBe("all");
    await expectLocateFlash("cap-inbox-locate");
  });

  it("来源状态 handled：复位全部筛选并选中高亮", async () => {
    const handled = makeItem({
      id: "cap-handled",
      client_id: "client-handled",
      kind: "idea",
      content: "已处理想法",
      status: "handled",
    });
    bridge.quickCaptureList.mockResolvedValue([handled]);
    useGlobalSearchStore.setState({ pendingLocate: intent("cap-handled") });
    render(<CaptureInboxPanel />);

    expect(await screen.findByText("已处理想法")).toBeTruthy();
    expect(useCaptureStore.getState().filter).toBe("all");
    await expectLocateFlash("cap-handled");
  });

  it("来源状态 converted：不因已转任务而无法定位", async () => {
    const converted = makeItem({
      id: "cap-converted",
      client_id: "client-converted",
      kind: "task",
      content: "已转任务记录",
      status: "converted",
      task_id: "task-77",
    });
    bridge.quickCaptureList.mockResolvedValue([converted]);
    useGlobalSearchStore.setState({ pendingLocate: intent("cap-converted") });
    render(<CaptureInboxPanel />);

    expect(await screen.findByText("已转任务记录")).toBeTruthy();
    expect(useCaptureStore.getState().filter).toBe("all");
    await expectLocateFlash("cap-converted");
  });

  it("来源位于第 51 条以后：用 quick_capture_get 补齐并正确定位", async () => {
    const first = Array.from({ length: 51 }, (_, i) =>
      makeItem({
        id: `first-${i}`,
        client_id: `first-c-${i}`,
        kind: "text",
        content: `首屏记录 ${i}`,
      }),
    );
    const late = makeItem({
      id: "late-51",
      client_id: "late-c-51",
      kind: "text",
      content: "第 52 条迟到记录",
    });
    bridge.quickCaptureList.mockResolvedValue(first);
    bridge.quickCaptureGet.mockResolvedValue(late);
    useGlobalSearchStore.setState({ pendingLocate: intent("late-51") });
    render(<CaptureInboxPanel />);

    expect(await screen.findByText("第 52 条迟到记录")).toBeTruthy();
    expect(bridge.quickCaptureGet).toHaveBeenCalledWith("late-51");
    expect(useCaptureStore.getState().items).toHaveLength(50);
    expect(useCaptureStore.getState().locateItem?.id).toBe("late-51");
    await expectLocateFlash("late-51");
  });

  it("来源已删除：给出明确提示并清掉幽灵选中", async () => {
    bridge.quickCaptureList.mockResolvedValue([]);
    bridge.quickCaptureGet.mockRejectedValue({
      code: "NOT_FOUND",
      message: "捕获记录不存在",
    });
    useGlobalSearchStore.setState({ pendingLocate: intent("gone") });
    render(<CaptureInboxPanel />);

    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(
        "来源捕获已删除，可能已被清理",
      ),
    );
    expect(document.querySelector('[data-capture-id="gone"]')).toBeNull();
  });

  it("页面切页与首屏加载同时发生：旧 load 迟到不会清掉定位", async () => {
    const handled = makeItem({
      id: "cap-race",
      client_id: "client-race",
      kind: "text",
      content: "竞争中仍可见",
      status: "handled",
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    bridge.quickCaptureList
      .mockImplementationOnce(async () => {
        await gate;
        return [];
      })
      .mockResolvedValue([handled]);
    useGlobalSearchStore.setState({ pendingLocate: intent("cap-race") });
    render(<CaptureInboxPanel />);

    await waitFor(() => expect(bridge.quickCaptureList).toHaveBeenCalledTimes(2));
    release();
    expect(await screen.findByText("竞争中仍可见")).toBeTruthy();
    expect(useCaptureStore.getState().filter).toBe("all");
    expect(useCaptureStore.getState().locateItem?.id ?? "cap-race").toBe("cap-race");
    await expectLocateFlash("cap-race");
  });

  it("连续点击来源入口：只让最新定位落地", async () => {
    const a = makeItem({ id: "a", client_id: "c-a", content: "目标 A", status: "handled" });
    const b = makeItem({ id: "b", client_id: "c-b", content: "目标 B", status: "handled" });
    bridge.quickCaptureList.mockResolvedValue([a, b]);
    render(<CaptureInboxPanel />);
    await screen.findByText("目标 A");

    useGlobalSearchStore.getState().requestLocate(intent("a", 1));
    useGlobalSearchStore.getState().requestLocate(intent("b", 2));

    await waitFor(() =>
      expect(
        document.querySelector('[data-capture-id="b"]')?.classList.contains("is-selected"),
      ).toBe(true),
    );
    expect(useCaptureStore.getState().filter).toBe("all");
  });
});

describe("CaptureInboxPanel 国际化（P2-01）", () => {
  afterEach(() => __resetLocaleForTests());

  it("en-US 下筛选、搜索、操作与空态全部使用词条", async () => {
    setLocalePreference("en-US");
    bridge.quickCaptureList.mockResolvedValue([
      makeItem({ kind: "text", content: "English text capture" }),
    ]);
    render(<CaptureInboxPanel />);

    expect(await screen.findByText("English text capture")).toBeTruthy();
    expect(screen.getByRole("button", { name: "All" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "All types" })).toBeTruthy();
    expect(screen.getByLabelText("Search captures")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Convert to task" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark handled" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add to shelf: Text" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(screen.queryByText(/^inbox\./)).toBeNull();
  });

  it("en-US 搜索空态使用英文文案，不混入中文", async () => {
    setLocalePreference("en-US");
    bridge.quickCaptureState.mockResolvedValue({
      draft: null,
      last_type: "text",
      inbox_count: 0,
      total_count: 0,
    });
    bridge.quickCaptureList.mockResolvedValue([]);
    render(<CaptureInboxPanel />);

    expect(await screen.findByText("No captures yet")).toBeTruthy();
    expect(screen.queryByText("还没有捕获记录")).toBeNull();
  });
});

describe("CaptureInboxPanel 转换反馈（P2-02）", () => {
  it("转任务成功：原记录保留、Toast 提供查看任务且不自动改状态", async () => {
    const converted = { ...INBOX_ITEM, status: "converted", task_id: "task-9" };
    bridge.quickCaptureConvertToTask.mockResolvedValue(converted);
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await user.click(screen.getByRole("button", { name: "全部" }));
    await screen.findByText("明天 10 点交周报");

    const row = within(screen.getByRole("list", { name: "捕获记录" })).getAllByRole("listitem")[0];
    await user.click(within(row).getByRole("button", { name: "转为任务" }));

    await waitFor(() =>
      expect(useCaptureStore.getState().items.find((i) => i.id === "cap-1")?.status).toBe(
        "converted",
      ),
    );
    const toast = useUiStore
      .getState()
      .toasts.find((t) => t.message.startsWith("已转为任务"));
    expect(toast?.action?.label).toBe("查看任务");
    toast!.action!.run();
    expect(useGlobalSearchStore.getState().pendingLocate).toMatchObject({
      category: "tasks",
      id: "task-9",
      kind: "task",
    });
    expect(useUiStore.getState().tab).toBe("tasks");
  });

  it("转笔记：原记录保留，查看操作定位新笔记", async () => {
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    const row = within(screen.getByRole("list", { name: "捕获记录" })).getAllByRole("listitem")[0];
    await user.click(within(row).getByRole("button", { name: "转为笔记" }));

    await waitFor(() =>
      expect(useNotesStore.getState().convertCapture).toHaveBeenCalledWith("cap-1"),
    );
    expect(useCaptureStore.getState().items.find((i) => i.id === "cap-1")?.status).toBe(
      "inbox",
    );
    const toast = useUiStore
      .getState()
      .toasts.find((t) => t.message.includes("已转为笔记"));
    expect(toast?.message).toContain("原记录保留");
    expect(toast?.action?.label).toBe("查看");
    toast!.action!.run();
    expect(useGlobalSearchStore.getState().pendingLocate).toMatchObject({
      category: "notes",
      id: "note-1",
      kind: "note",
    });
    expect(useUiStore.getState().tab).toBe("inbox");
    expect(useUiStore.getState().collectionSub).toBe("notes");
  });

  it("转笔记后原记录保留，卡片仍提供标记已处理后续操作", async () => {
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    const row = within(screen.getByRole("list", { name: "捕获记录" })).getAllByRole("listitem")[0];
    await user.click(within(row).getByRole("button", { name: "转为笔记" }));

    await waitFor(() =>
      expect(useNotesStore.getState().convertCapture).toHaveBeenCalledWith("cap-1"),
    );
    expect(useCaptureStore.getState().items.find((i) => i.id === "cap-1")?.status).toBe(
      "inbox",
    );
    const handledButton = within(row).getByRole("button", { name: "标记已处理" });
    await user.click(handledButton);

    await waitFor(() =>
      expect(bridge.quickCaptureMarkHandled).toHaveBeenCalledWith("cap-1"),
    );
  });

  it("转笔记重复：明确说明未重复创建且原记录保留", async () => {
    (useNotesStore.getState().convertCapture as ReturnType<typeof vi.fn>).mockResolvedValue({
      note: {
        id: "note-1",
        title: "已有笔记",
        content: "",
        pinned: false,
        favorite: false,
        task_id: null,
        workspace_id: null,
        source_capture_id: "cap-1",
        revision: 1,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      duplicate: true,
    });
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    const row = within(screen.getByRole("list", { name: "捕获记录" })).getAllByRole("listitem")[0];
    await user.click(within(row).getByRole("button", { name: "转为笔记" }));

    await waitFor(() => {
      const toast = useUiStore.getState().toasts.find((t) => t.message.includes("已存在对应笔记"));
      expect(toast?.message).toContain("未重复创建");
      expect(toast?.message).toContain("原记录保留");
    });
  });

  it("转存架成功：原记录保留，查看操作定位暂存条目", async () => {
    bridge.quickCaptureList.mockResolvedValue([
      makeItem({ id: "cap-text", client_id: "client-text", kind: "text", content: "转存文本" }),
    ]);
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("转存文本");

    const row = within(screen.getByRole("list", { name: "捕获记录" })).getAllByRole("listitem")[0];
    await user.click(within(row).getByRole("button", { name: "添加到暂存架：文字" }));

    await waitFor(() => {
      const toast = useUiStore.getState().toasts.find((t) => t.message.includes("已添加到文件暂存"));
      expect(toast?.message).toContain("原记录保留");
    });
    const toast = useUiStore
      .getState()
      .toasts.find((t) => t.message.includes("已添加到文件暂存"));
    toast!.action!.run();
    expect(useGlobalSearchStore.getState().pendingLocate).toMatchObject({
      category: "shelf",
      id: "shelf-1",
      kind: "shelf",
    });
    expect(useUiStore.getState().tab).toBe("shelf");
    expect(useCaptureStore.getState().items.some((i) => i.id === "cap-text")).toBe(true);
  });

  it("转任务失败：原记录不变并如实提示", async () => {
    bridge.quickCaptureConvertToTask.mockRejectedValue(new Error("数据库忙"));
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await screen.findByText("明天 10 点交周报");

    await user.click(screen.getByRole("button", { name: "转为任务" }));

    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((t) => t.message.includes("数据库忙"))).toBe(
        true,
      ),
    );
    expect(useCaptureStore.getState().items.find((i) => i.id === "cap-1")?.status).toBe(
      "inbox",
    );
  });

  it("已转任务记录不再提供标记已处理：行内与详情栏都禁用且不发 IPC", async () => {
    const converted = makeItem({
      id: "cap-converted",
      client_id: "client-converted",
      kind: "task",
      content: "已转任务记录",
      status: "converted",
      task_id: "task-77",
    });
    bridge.quickCaptureList.mockResolvedValue([converted]);
    bridge.quickCaptureMarkHandled.mockResolvedValue(converted);
    const user = userEvent.setup();
    const detailHost = document.createElement("div");
    document.body.appendChild(detailHost);
    render(
      <WorkbenchDetailHostProvider host={detailHost}>
        <CaptureInboxPanel />
      </WorkbenchDetailHostProvider>,
    );
    await user.click(screen.getByRole("button", { name: "全部" }));
    await screen.findByText("已转任务记录");

    const row = within(screen.getByRole("list", { name: "捕获记录" })).getAllByRole("listitem")[0];
    const inline = within(row).getByRole("button", { name: "标记已处理" }) as HTMLButtonElement;
    expect(inline.disabled).toBe(true);
    await user.click(inline);
    expect(bridge.quickCaptureMarkHandled).not.toHaveBeenCalled();

    // 打开详情栏：同一判断，不能只修列表行。
    await user.click(row.querySelector(".inbox-select") as HTMLElement);
    const detail = (await screen.findByRole("button", {
      name: "标记已处理（详情栏）",
    })) as HTMLButtonElement;
    expect(detail.disabled).toBe(true);
    await user.click(detail);
    expect(bridge.quickCaptureMarkHandled).not.toHaveBeenCalled();
    expect(
      useUiStore
        .getState()
        .toasts.some((t) => t.kind === "success" && t.message.includes("已标记为已处理")),
    ).toBe(false);
    expect(
      useCaptureStore.getState().items.find((i) => i.id === "cap-converted")?.status,
    ).toBe("converted");
    detailHost.remove();
  });

  it("已处理记录不能重复标记", async () => {
    const handled = makeItem({
      id: "cap-handled",
      client_id: "client-handled",
      content: "已处理记录",
      status: "handled",
    });
    bridge.quickCaptureList.mockResolvedValue([handled]);
    bridge.quickCaptureMarkHandled.mockResolvedValue(handled);
    const user = userEvent.setup();
    render(<CaptureInboxPanel />);
    await user.click(screen.getByRole("button", { name: "全部" }));
    await screen.findByText("已处理记录");

    const row = within(screen.getByRole("list", { name: "捕获记录" })).getAllByRole("listitem")[0];
    const mark = within(row).getByRole("button", { name: "标记已处理" }) as HTMLButtonElement;
    expect(mark.disabled).toBe(true);
    await user.click(mark);
    expect(bridge.quickCaptureMarkHandled).not.toHaveBeenCalled();
  });
});

describe("CaptureInboxPanel · 定位 Token 并发", () => {
  type PendingGet = {
    resolve: (value: CaptureItem) => void;
    reject: (error: unknown) => void;
  };

  function installPendingGets() {
    const pending = new Map<string, PendingGet>();
    bridge.quickCaptureGet.mockImplementation(
      (id: string) =>
        new Promise<CaptureItem>((resolve, reject) => {
          pending.set(id, { resolve, reject });
        }),
    );
    return pending;
  }

  function requestCapture(id: string) {
    useGlobalSearchStore.getState().requestLocate({
      category: "capture",
      id,
      kind: "capture",
      parentId: null,
      keyword: "",
    });
    return useGlobalSearchStore.getState().pendingLocate?.token ?? 0;
  }

  beforeEach(() => {
    bridge.quickCaptureList.mockResolvedValue([]);
    useUiStore.setState({ toasts: [], toast: null });
  });

  it("A 已消费且请求在途，B 后发完成，A 迟到不得覆盖 B", async () => {
    const pending = installPendingGets();
    const tokenA = requestCapture("cap-a");
    render(<CaptureInboxPanel />);
    await waitFor(() => expect(pending.has("cap-a")).toBe(true));

    // A 的意图已被 consumeLocate 清空；B 仍必须拿到更大的全局 Token。
    expect(useGlobalSearchStore.getState().pendingLocate).toBeNull();
    const tokenB = requestCapture("cap-b");
    expect(tokenB).toBeGreaterThan(tokenA);
    await waitFor(() => expect(pending.has("cap-b")).toBe(true));

    await act(async () => {
      pending.get("cap-b")!.resolve(makeItem({ id: "cap-b", content: "B 目标" }));
      await Promise.resolve();
    });
    await waitFor(() => expect(useCaptureStore.getState().locateItem?.id).toBe("cap-b"));
    expect(screen.getByText("B 目标")).toBeTruthy();

    // A 最后返回：ensureItem 的 token guard 必须丢弃，不能写回 locateItem/选中。
    await act(async () => {
      pending.get("cap-a")!.resolve(makeItem({ id: "cap-a", content: "A 迟到目标" }));
      await Promise.resolve();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useCaptureStore.getState().locateItem?.id).toBe("cap-b");
    expect(screen.queryByText("A 迟到目标")).toBeNull();
  });

  it("A 迟到失败不得覆盖 B 的成功状态，也不弹 A 的错误 Toast", async () => {
    const pending = installPendingGets();
    requestCapture("cap-a-fail");
    render(<CaptureInboxPanel />);
    await waitFor(() => expect(pending.has("cap-a-fail")).toBe(true));
    requestCapture("cap-b-success");
    await waitFor(() => expect(pending.has("cap-b-success")).toBe(true));

    await act(async () => {
      pending
        .get("cap-b-success")!
        .resolve(makeItem({ id: "cap-b-success", content: "B 成功目标" }));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(useCaptureStore.getState().locateItem?.id).toBe("cap-b-success"),
    );
    await act(async () => {
      pending.get("cap-a-fail")!.reject(new Error("A 旧请求失败"));
      await Promise.resolve();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(useCaptureStore.getState().locateItem?.id).toBe("cap-b-success");
    expect(
      useUiStore
        .getState()
        .toasts.some((t) => t.message.includes("A 旧请求失败")),
    ).toBe(false);
  });
});

