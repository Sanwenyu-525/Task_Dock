//! 内嵌浏览器 store 单元测试：会话恢复、标签生命周期、原生子 WebView 编排与会话落库。

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserSession, BrowserTabGroup } from "../../lib/browser";

vi.mock("../../lib/browser", () => ({
  browserResolveInput: vi.fn(),
  browserOpenTab: vi.fn(),
  browserCloseTab: vi.fn(),
  browserFindClear: vi.fn(),
  browserFindInPage: vi.fn(),
  browserActivateTab: vi.fn(),
  browserNavigate: vi.fn(),
  browserBack: vi.fn(),
  browserForward: vi.fn(),
  browserReload: vi.fn(),
  browserStop: vi.fn(),
  browserFocus: vi.fn(),
  browserFocusHost: vi.fn(),
  browserOpenDevtools: vi.fn(),
  browserCloseDevtools: vi.fn(),
  browserSetBounds: vi.fn(),
  browserHideAll: vi.fn(),
  browserListDownloads: vi.fn(),
  browserOpenDownload: vi.fn(),
  browserRevealDownload: vi.fn(),
  browserClearDownloads: vi.fn(),
  browserCancelDownload: vi.fn(),
  browserHistoryList: vi.fn(),
  browserHistoryClear: vi.fn(),
  browserSessionLoad: vi.fn(),
  browserSessionSave: vi.fn(),
  browserSearchEngineGet: vi.fn(),
  browserSearchEngineSet: vi.fn(),
  browserSetZoom: vi.fn(),
  browserSetMuted: vi.fn(),
}));

vi.mock("../../lib/clipboard", () => ({
  copyText: vi.fn(async () => true),
}));

import * as bridge from "../../lib/browser";
import * as clipboard from "../../lib/clipboard";
import {
  SESSION_SAVE_DEBOUNCE_MS,
  __resetBrowserStoreForTests,
  browserErrorMessage,
  flushBrowserSession,
  hostHintOf,
  useBrowserStore,
} from "./browserStore";

const bounds = { x: 40, y: 90, width: 900, height: 600 };

beforeEach(() => {
  vi.clearAllMocks();
  __resetBrowserStoreForTests();
  vi.mocked(bridge.browserSessionLoad).mockResolvedValue({
    version: 1,
    tabs: [],
    activeIndex: 0,
    updatedAt: "",
  });
  vi.mocked(bridge.browserListDownloads).mockResolvedValue([]);
  vi.mocked(bridge.browserHistoryList).mockResolvedValue([]);
  vi.mocked(bridge.browserHistoryClear).mockResolvedValue([]);
  vi.mocked(bridge.browserOpenTab).mockImplementation(async ({ tabId, url }) => ({
    tabId,
    url,
    title: "",
    loading: true,
    canGoBack: false,
    canGoForward: false,
  }));
  vi.mocked(bridge.browserSessionSave).mockResolvedValue({
    version: 1,
    tabs: [],
    activeIndex: 0,
    updatedAt: "",
  });
  vi.mocked(bridge.browserHideAll).mockResolvedValue(undefined);
  vi.mocked(bridge.browserActivateTab).mockResolvedValue(undefined);
  vi.mocked(bridge.browserCloseTab).mockResolvedValue(undefined);
  vi.mocked(bridge.browserFindInPage).mockResolvedValue({ count: 0, active: -1 });
  vi.mocked(bridge.browserFindClear).mockResolvedValue(undefined);
  vi.mocked(bridge.browserFocus).mockResolvedValue(undefined);
  vi.mocked(bridge.browserNavigate).mockResolvedValue(undefined);
  vi.mocked(bridge.browserSetBounds).mockResolvedValue(undefined);
  vi.mocked(bridge.browserSetZoom).mockImplementation(async (_tabId, factor) => factor);
  vi.mocked(bridge.browserSetMuted).mockImplementation(async (_tabId, muted) => muted);
  vi.mocked(bridge.browserSearchEngineGet).mockResolvedValue("google");
  vi.mocked(bridge.browserSearchEngineSet).mockImplementation(async (engine) => engine);
  vi.mocked(bridge.browserResolveInput).mockImplementation(async (input) => {
    const trimmed = input.trim();
    if (!/^https?:\/\//i.test(trimmed)) throw new Error("仅支持 http/https 网址");
    return new URL(trimmed).toString();
  });
  vi.mocked(clipboard.copyText).mockResolvedValue(true);
});

describe("browserStore", () => {
  it("空会话初始化只创建一个空白起始页，不创建子 WebView", async () => {
    await useBrowserStore.getState().init();
    const state = useBrowserStore.getState();
    expect(state.initialized).toBe(true);
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBeNull();
    expect(state.tabs[0]!.hasWebview).toBe(false);
    expect(state.activeId).toBe(state.tabs[0]!.id);
    expect(bridge.browserOpenTab).not.toHaveBeenCalled();
    expect(bridge.browserSessionLoad).toHaveBeenCalledTimes(1);
    // 再次调用不重复加载
    await useBrowserStore.getState().init();
    expect(bridge.browserSessionLoad).toHaveBeenCalledTimes(1);
  });

  it("恢复会话：按 activeIndex 激活对应标签，子 WebView 等首次激活时再创建", async () => {
    vi.mocked(bridge.browserSessionLoad).mockResolvedValue({
      version: 1,
      tabs: [
        { url: "https://a.example/", title: "A" },
        { url: "https://b.example/", title: "" },
      ],
      activeIndex: 1,
      updatedAt: "",
    });
    await useBrowserStore.getState().init();
    const state = useBrowserStore.getState();
    expect(state.tabs.map((t) => t.url)).toEqual(["https://a.example/", "https://b.example/"]);
    expect(state.tabs[1]!.title).toBe("b.example");
    expect(state.activeId).toBe(state.tabs[1]!.id);
    expect(state.tabs.every((tab) => !tab.hasWebview)).toBe(true);
    expect(bridge.browserOpenTab).not.toHaveBeenCalled();
  });

  it("恢复会话后后台预热：跳过活动标签，按离活动标签由近到远预建隐藏子 WebView 并应用缩放", async () => {
    vi.mocked(bridge.browserSessionLoad).mockResolvedValue({
      version: 3,
      tabs: [
        { url: "https://a.example/", title: "A", zoom: 1 },
        { url: "https://b.example/", title: "B", zoom: 1 },
        { url: "https://c.example/", title: "C", zoom: 1 },
        { url: "https://d.example/", title: "D", zoom: 1.25 },
      ],
      groups: [],
      activeIndex: 1,
      updatedAt: "",
    });
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const activeId = useBrowserStore.getState().activeId!;
    vi.mocked(bridge.browserOpenTab).mockClear();
    vi.mocked(bridge.browserSetZoom).mockClear();
    await useBrowserStore.getState().prewarmRestoredTabs(bounds);
    const calls = vi.mocked(bridge.browserOpenTab).mock.calls.map(([args]) => args);
    // 只预建非活动标签；顺序按与活动标签的距离由近到远（等距按下标升序）：a、c、d
    expect(calls.every((args) => args.active === false && args.tabId !== activeId)).toBe(true);
    expect(calls.map((args) => args.url)).toEqual([
      "https://a.example/",
      "https://c.example/",
      "https://d.example/",
    ]);
    const tabs = useBrowserStore.getState().tabs;
    expect(tabs.every((tab) => tab.hasWebview)).toBe(true);
    // 恢复标签带非默认缩放：预建后同步应用
    expect(bridge.browserSetZoom).toHaveBeenCalledWith(tabs[3]!.id, 1.25);
    // 再次调用不会重复创建
    vi.mocked(bridge.browserOpenTab).mockClear();
    await useBrowserStore.getState().prewarmRestoredTabs(bounds);
    expect(bridge.browserOpenTab).not.toHaveBeenCalled();
  });

  it("stopPrewarm 中止后台预热：回收刚创建的隐藏 WebView 且不回写 hasWebview", async () => {
    vi.mocked(bridge.browserSessionLoad).mockResolvedValue({
      version: 3,
      tabs: [
        { url: "https://a.example/", title: "A", zoom: 1 },
        { url: "https://b.example/", title: "B", zoom: 1 },
        { url: "https://c.example/", title: "C", zoom: 1 },
      ],
      groups: [],
      activeIndex: 0,
      updatedAt: "",
    });
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().ensureActiveNative(bounds);
    vi.mocked(bridge.browserOpenTab).mockClear();
    vi.mocked(bridge.browserCloseTab).mockClear();
    let startedTabId = "";
    let resolveOpen: (() => void) | null = null;
    vi.mocked(bridge.browserOpenTab).mockImplementationOnce(({ tabId, url }) => {
      startedTabId = tabId;
      return new Promise((resolve) => {
        resolveOpen = () =>
          resolve({ tabId, url, title: "", loading: true, canGoBack: false, canGoForward: false });
      });
    });
    const run = useBrowserStore.getState().prewarmRestoredTabs(bounds);
    expect(startedTabId).not.toBe("");
    useBrowserStore.getState().stopPrewarm();
    resolveOpen!();
    await run;
    expect(bridge.browserOpenTab).toHaveBeenCalledTimes(1);
    expect(bridge.browserCloseTab).toHaveBeenCalledWith(startedTabId);
    expect(useBrowserStore.getState().tabs.find((tab) => tab.id === startedTabId)!.hasWebview).toBe(
      false,
    );
  });

  it("applyExternalOpen：Google 登录转交系统浏览器时写入提示（区分是否拉起成功）", async () => {
    useBrowserStore.getState().applyExternalOpen({
      tabId: "tab-1",
      url: "https://accounts.google.com/v3/signin/identifier",
      reason: "google-signin",
      opened: true,
    });
    expect(useBrowserStore.getState().notice).toBe(
      "Google 不允许在应用内浏览器登录账号，已在系统浏览器打开登录页",
    );
    useBrowserStore.getState().applyExternalOpen({
      tabId: "tab-1",
      url: "https://accounts.google.com/v3/signin/identifier",
      reason: "google-signin",
      opened: false,
    });
    expect(useBrowserStore.getState().notice).toBe(
      "Google 不允许在应用内浏览器登录账号，且无法打开系统浏览器",
    );
    useBrowserStore.getState().setNotice(null);
    useBrowserStore.getState().applyExternalOpen({
      tabId: "tab-1",
      url: "https://example.com/",
      reason: "other",
      opened: true,
    });
    expect(useBrowserStore.getState().notice).toBeNull();
  });

  it("会话加载失败回退到一个空白起始页", async () => {
    vi.mocked(bridge.browserSessionLoad).mockRejectedValue(new Error("db locked"));
    await useBrowserStore.getState().init();
    const state = useBrowserStore.getState();
    expect(state.initialized).toBe(true);
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBeNull();
  });

  it("空白标签首次导航：写入 URL 后由 ensureActiveNative 创建子 WebView；再次导航走 browserNavigate", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation("https://example.com");
    let state = useBrowserStore.getState();
    const tabId = state.activeId!;
    expect(state.tabs[0]!.url).toBe("https://example.com/");
    expect(state.tabs[0]!.loading).toBe(true);
    expect(state.tabs[0]!.hasWebview).toBe(false);

    await useBrowserStore.getState().ensureActiveNative(bounds);
    expect(bridge.browserOpenTab).toHaveBeenCalledWith({
      tabId,
      url: "https://example.com/",
      bounds,
      active: true,
    });
    state = useBrowserStore.getState();
    expect(state.tabs[0]!.hasWebview).toBe(true);
    // 页面创建后把键盘焦点交给子 WebView
    expect(bridge.browserFocus).toHaveBeenCalledWith(tabId);

    await useBrowserStore.getState().submitNavigation("https://second.example/page");
    expect(bridge.browserNavigate).toHaveBeenCalledWith(tabId, "https://second.example/page");
    expect(bridge.browserOpenTab).toHaveBeenCalledTimes(1);
  });

  it("地址栏输入非法时 submitNavigation 抛出校验错误且不修改标签", async () => {
    await useBrowserStore.getState().init();
    await expect(
      useBrowserStore.getState().submitNavigation("javascript:alert(1)"),
    ).rejects.toThrow("仅支持 http/https 网址");
    const state = useBrowserStore.getState();
    expect(state.tabs[0]!.url).toBeNull();
    expect(state.tabs[0]!.hasWebview).toBe(false);
  });

  it("ensureActiveNative：空白标签调用 hideAll，已有 WebView 的标签调用 activateTab", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().ensureActiveNative(bounds);
    expect(bridge.browserHideAll).toHaveBeenCalledTimes(1);
    // 空白起始页：活动页已不存在，其余后台标签一并请求挂起
    expect(bridge.browserHideAll).toHaveBeenCalledWith(true);
    expect(bridge.browserActivateTab).not.toHaveBeenCalled();

    await useBrowserStore.getState().submitNavigation("https://example.com/");
    await useBrowserStore.getState().ensureActiveNative(bounds);
    vi.mocked(bridge.browserActivateTab).mockClear();
    vi.mocked(bridge.browserFocus).mockClear();
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const tabId = useBrowserStore.getState().activeId!;
    expect(bridge.browserActivateTab).toHaveBeenCalledWith(tabId, bounds);
    expect(bridge.browserFocus).toHaveBeenCalledWith(tabId);
  });

  it("hideNative 透传挂起标记：默认只隐藏，传 true 时请求挂起", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().hideNative();
    expect(bridge.browserHideAll).toHaveBeenLastCalledWith(false);
    await useBrowserStore.getState().hideNative(true);
    expect(bridge.browserHideAll).toHaveBeenLastCalledWith(true);
  });

  it("applyTabUpdated 只更新对应标签的字段，忽略未知标签", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation("https://example.com/");
    const tabId = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().applyTabUpdated({
      tabId,
      url: "https://example.com/next",
      title: "Example",
      loading: false,
      canGoBack: true,
      canGoForward: false,
    });
    const tab = useBrowserStore.getState().tabs[0]!;
    expect(tab.url).toBe("https://example.com/next");
    expect(tab.title).toBe("Example");
    expect(tab.loading).toBe(false);
    expect(tab.canGoBack).toBe(true);
    expect(tab.canGoForward).toBe(false);

    useBrowserStore.getState().applyTabUpdated({ tabId: "missing", title: "X" });
    expect(useBrowserStore.getState().tabs[0]!.title).toBe("Example");
  });

  it("applyTabUpdated 写入/清空标签图标：未带 favicon 字段时保持原图标", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation("https://example.com/");
    const tabId = useBrowserStore.getState().activeId!;
    expect(useBrowserStore.getState().tabs[0]!.favicon).toBeNull();

    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
    useBrowserStore.getState().applyTabUpdated({ tabId, favicon: dataUrl });
    expect(useBrowserStore.getState().tabs[0]!.favicon).toBe(dataUrl);

    // 只有标题变化的事件不应把图标冲掉
    useBrowserStore.getState().applyTabUpdated({ tabId, title: "Example" });
    expect(useBrowserStore.getState().tabs[0]!.favicon).toBe(dataUrl);

    // null = 新页面没有图标，显式清空
    useBrowserStore.getState().applyTabUpdated({ tabId, favicon: null });
    expect(useBrowserStore.getState().tabs[0]!.favicon).toBeNull();
  });

  it("新标签 / 切换 / 关闭：关闭活动标签切到相邻标签，关掉最后一个自动补空白页", async () => {
    await useBrowserStore.getState().init();
    useBrowserStore.getState().newTab();
    const secondId = useBrowserStore.getState().activeId!;
    expect(useBrowserStore.getState().tabs).toHaveLength(2);

    await useBrowserStore.getState().closeTab(secondId);
    expect(bridge.browserCloseTab).toHaveBeenCalledWith(secondId);
    let state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.activeId).toBe(state.tabs[0]!.id);
    expect(state.tabs[0]!.url).toBeNull();

    await useBrowserStore.getState().closeTab(state.activeId!);
    state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBeNull();
    expect(state.activeId).toBe(state.tabs[0]!.id);
  });

  it("openRequestedTab 追加新标签并激活，等待页面 effect 创建子 WebView", async () => {
    await useBrowserStore.getState().init();
    useBrowserStore.getState().openRequestedTab("https://requested.example/a");
    const state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(2);
    const active = state.tabs.find((tab) => tab.id === state.activeId)!;
    expect(active.url).toBe("https://requested.example/a");
    expect(active.title).toBe("requested.example");
    expect(active.loading).toBe(true);
    expect(active.hasWebview).toBe(false);
  });

  it("openTab 失败：记录 notice 并把 loading 复位为 false", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation("https://example.com/");
    vi.mocked(bridge.browserOpenTab).mockRejectedValueOnce(new Error("WebView2 初始化失败"));
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const state = useBrowserStore.getState();
    expect(state.tabs[0]!.hasWebview).toBe(false);
    expect(state.tabs[0]!.loading).toBe(false);
    expect(state.notice).toBe("WebView2 初始化失败");
  });

  it("会话防抖保存只写有 URL 的标签，并把激活空白页映射到 0", async () => {
    vi.useFakeTimers();
    try {
      await useBrowserStore.getState().init();
      await useBrowserStore.getState().submitNavigation("https://a.example/");
      await useBrowserStore.getState().ensureActiveNative(bounds);
      useBrowserStore.getState().newTab();
      await useBrowserStore.getState().submitNavigation("https://b.example/");
      await useBrowserStore.getState().ensureActiveNative(bounds);
      // 新开一个空白标签并激活：保存时跳过空白页，activeIndex 归一为 0
      useBrowserStore.getState().newTab();
      await vi.advanceTimersByTimeAsync(SESSION_SAVE_DEBOUNCE_MS + 10);
      expect(bridge.browserSessionSave).toHaveBeenCalled();
      const lastCall = vi.mocked(bridge.browserSessionSave).mock.calls.at(-1)!;
      const [savedTabs, savedGroups, activeIndex] = lastCall;
      expect(savedTabs.map((tab) => tab.url)).toEqual([
        "https://a.example/",
        "https://b.example/",
      ]);
      expect(savedGroups).toEqual([]);
      expect(activeIndex).toBe(0);
      await flushBrowserSession();
    } finally {
      vi.useRealTimers();
    }
  });

  it("下载记录：列表刷新、清除与操作失败写入 notice", async () => {
    const records = [
      {
        id: 1,
        url: "https://example.com/a.zip",
        fileName: "a.zip",
        path: "C:/Downloads/a.zip",
        state: "finished" as const,
        startedAt: 1,
        finishedAt: 2,
      },
    ];
    vi.mocked(bridge.browserListDownloads).mockResolvedValue(records);
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().refreshDownloads();
    expect(useBrowserStore.getState().downloads).toEqual(records);

    vi.mocked(bridge.browserOpenDownload).mockRejectedValueOnce(new Error("文件不存在"));
    await useBrowserStore.getState().openDownload("C:/Downloads/a.zip");
    expect(useBrowserStore.getState().notice).toBe("文件不存在");

    vi.mocked(bridge.browserClearDownloads).mockResolvedValue([]);
    await useBrowserStore.getState().clearDownloads();
    expect(useBrowserStore.getState().downloads).toEqual([]);
  });

  it("取消下载：调用桥接；失败写入 notice", async () => {
    vi.mocked(bridge.browserCancelDownload).mockResolvedValue(undefined);
    await useBrowserStore.getState().cancelDownload(7);
    expect(bridge.browserCancelDownload).toHaveBeenCalledWith(7);
    expect(useBrowserStore.getState().notice).toBeNull();

    vi.mocked(bridge.browserCancelDownload).mockRejectedValueOnce(new Error("下载已结束，无法取消"));
    await useBrowserStore.getState().cancelDownload(7);
    expect(useBrowserStore.getState().notice).toBe("下载已结束，无法取消");
  });

  it("浏览历史：初始化加载、刷新、事件覆盖与清空；清空失败写入 notice", async () => {
    const entries = [
      {
        url: "https://example.com/",
        title: "Example",
        visitedAt: "2026-12-18T04:00:00Z",
      },
    ];
    vi.mocked(bridge.browserHistoryList).mockResolvedValue(entries);
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().refreshHistory();
    expect(useBrowserStore.getState().history).toEqual(entries);

    const updated = [
      { url: "https://second.example/", title: "Second", visitedAt: "2026-12-18T05:00:00Z" },
    ];
    useBrowserStore.getState().setHistory(updated);
    expect(useBrowserStore.getState().history).toEqual(updated);

    vi.mocked(bridge.browserHistoryClear).mockResolvedValue([]);
    await useBrowserStore.getState().clearHistory();
    expect(useBrowserStore.getState().history).toEqual([]);

    vi.mocked(bridge.browserHistoryClear).mockRejectedValueOnce(new Error("清空历史失败"));
    await useBrowserStore.getState().clearHistory();
    expect(useBrowserStore.getState().notice).toBe("清空历史失败");
  });

  it("辅助函数：hostHintOf 与 browserErrorMessage", () => {
    expect(hostHintOf("https://example.com:8080/x")).toBe("example.com:8080");
    expect(hostHintOf("not a url")).toBe("not a url");
    expect(browserErrorMessage(new Error("boom"))).toBe("boom");
    expect(browserErrorMessage("text")).toBe("text");
    expect(browserErrorMessage(null)).toBeTruthy();
  });

  it("缩放：空白标签只记录缩放，首次打开 WebView 时应用；限幅 0.5–2.0", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().setZoom(1.5);
    expect(useBrowserStore.getState().tabs[0]!.zoom).toBe(1.5);
    expect(bridge.browserSetZoom).not.toHaveBeenCalled();

    await useBrowserStore.getState().submitNavigation("https://example.com/");
    const tabId = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().ensureActiveNative(bounds);
    expect(bridge.browserSetZoom).toHaveBeenCalledWith(tabId, 1.5);

    vi.mocked(bridge.browserSetZoom).mockClear();
    await useBrowserStore.getState().setZoom(1.1);
    expect(useBrowserStore.getState().tabs[0]!.zoom).toBe(1.1);
    expect(bridge.browserSetZoom).toHaveBeenCalledWith(tabId, 1.1);
    await useBrowserStore.getState().setZoom(9);
    expect(useBrowserStore.getState().tabs[0]!.zoom).toBe(2);
    await useBrowserStore.getState().setZoom(0.01);
    expect(useBrowserStore.getState().tabs[0]!.zoom).toBe(0.5);
  });

  it("会话恢复读取缩放（缺省按 1.0、越界限幅），首次创建子 WebView 时应用，保存时写回 zoom", async () => {
    vi.mocked(bridge.browserSessionLoad).mockResolvedValue({
      version: 2,
      tabs: [
        { url: "https://a.example/", title: "A", zoom: 1.5 },
        { url: "https://b.example/", title: "B" },
        { url: "https://c.example/", title: "C", zoom: 9 },
      ],
      activeIndex: 0,
      updatedAt: "",
    });
    await useBrowserStore.getState().init();
    const state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.zoom)).toEqual([1.5, 1, 2]);
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const tabId = state.activeId!;
    expect(bridge.browserSetZoom).toHaveBeenCalledWith(tabId, 1.5);

    vi.mocked(bridge.browserSessionSave).mockClear();
    await flushBrowserSession();
    expect(bridge.browserSessionSave).toHaveBeenCalled();
    const [savedTabs] = vi.mocked(bridge.browserSessionSave).mock.calls.at(-1)!;
    expect(savedTabs).toEqual([
      { url: "https://a.example/", title: "A", zoom: 1.5 },
      { url: "https://b.example/", title: "B", zoom: 1 },
      { url: "https://c.example/", title: "C", zoom: 2 },
    ]);
  });

  it("标签排序、关闭右侧、关闭其他与按标签重新加载", async () => {
    await useBrowserStore.getState().init();
    const first = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().newTab();
    const second = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().newTab();
    const third = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().submitNavigation("https://third.example/");
    await useBrowserStore.getState().ensureActiveNative(bounds);
    expect(useBrowserStore.getState().tabs.map((tab) => tab.id)).toEqual([first, second, third]);

    // 把第三个标签拖到第一个位置
    useBrowserStore.getState().moveTab(third, first);
    expect(useBrowserStore.getState().tabs.map((tab) => tab.id)).toEqual([third, first, second]);

    // 关闭右侧（相对 first 右侧只有 second）
    vi.mocked(bridge.browserCloseTab).mockClear();
    await useBrowserStore.getState().closeTabsToRight(first);
    expect(useBrowserStore.getState().tabs.map((tab) => tab.id)).toEqual([third, first]);
    expect(bridge.browserCloseTab).toHaveBeenCalledWith(second);
    expect(useBrowserStore.getState().activeId).toBe(third);

    // 关闭其他（相对 first 关闭 third，first 成为活动标签）
    vi.mocked(bridge.browserCloseTab).mockClear();
    await useBrowserStore.getState().closeOtherTabs(first);
    expect(useBrowserStore.getState().tabs.map((tab) => tab.id)).toEqual([first]);
    expect(bridge.browserCloseTab).toHaveBeenCalledWith(third);
    expect(useBrowserStore.getState().activeId).toBe(first);

    // 非活动/无 WebView 标签 reloadTab 不调用桥接
    vi.mocked(bridge.browserReload).mockClear();
    await useBrowserStore.getState().reloadTab(first);
    expect(bridge.browserReload).not.toHaveBeenCalled();

    await useBrowserStore.getState().submitNavigation("https://reload.example/");
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const reloadId = useBrowserStore.getState().activeId!;
    vi.mocked(bridge.browserReload).mockClear();
    await useBrowserStore.getState().reloadTab(reloadId);
    expect(bridge.browserReload).toHaveBeenCalledWith(reloadId);
    expect(useBrowserStore.getState().tabs.find((tab) => tab.id === reloadId)?.loading).toBe(true);
  });

  it("空白页探测：仅匹配当前 URL 时置位，新导航/重新加载清除，可手动关闭", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation("https://blank.example/");
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const id = useBrowserStore.getState().activeId!;
    const tabOf = () => useBrowserStore.getState().tabs.find((tab) => tab.id === id)!;
    // 模拟页面加载完成：探测只在 loading=false 后生效
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: false });
    expect(tabOf().loading).toBe(false);
    expect(tabOf().blank).toBe(false);

    // URL 不匹配（旧页面的迟到探测）不置位
    useBrowserStore.getState().applyPageBlank({
      tabId: id,
      url: "https://other.example/",
      blank: true,
    });
    expect(tabOf().blank).toBe(false);

    useBrowserStore.getState().applyPageBlank({
      tabId: id,
      url: "https://blank.example/",
      blank: true,
    });
    expect(tabOf().blank).toBe(true);

    // 第二轮探测发现内容已渲染 → 清除提示
    useBrowserStore.getState().applyPageBlank({
      tabId: id,
      url: "https://blank.example/",
      blank: false,
    });
    expect(tabOf().blank).toBe(false);

    useBrowserStore.getState().applyPageBlank({
      tabId: id,
      url: "https://blank.example/",
      blank: true,
    });
    useBrowserStore.getState().dismissBlank(id);
    expect(tabOf().blank).toBe(false);

    // 再次空白后，新导航开始或重新加载都应先清除提示
    useBrowserStore.getState().applyPageBlank({
      tabId: id,
      url: "https://blank.example/",
      blank: true,
    });
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: true });
    expect(tabOf().blank).toBe(false);
    // 加载中迟到的空白报告不显示提示
    useBrowserStore.getState().applyPageBlank({
      tabId: id,
      url: "https://blank.example/",
      blank: true,
    });
    expect(tabOf().blank).toBe(false);
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: false });

    useBrowserStore.getState().applyPageBlank({
      tabId: id,
      url: "https://blank.example/",
      blank: true,
    });
    await useBrowserStore.getState().reloadTab(id);
    expect(tabOf().blank).toBe(false);
    expect(tabOf().loading).toBe(true);
  });
});

describe("快捷键分发 handleShortcut 与 DevTools 开关", () => {
  it("新标签/切换/关闭/聚焦地址栏按动作分发，过期来源标签忽略", async () => {
    await useBrowserStore.getState().init();
    const first = useBrowserStore.getState().activeId!;

    // Ctrl+T：新增空白标签并激活
    useBrowserStore.getState().handleShortcut({ action: "new-tab", tabId: first });
    expect(useBrowserStore.getState().tabs).toHaveLength(2);
    const second = useBrowserStore.getState().activeId!;
    expect(second).not.toBe(first);

    // 第三个标签，随后 Ctrl+2 切到第二个
    useBrowserStore.getState().handleShortcut({ action: "new-tab", tabId: second });
    const third = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().handleShortcut({ action: "select-tab", index: 1, tabId: third });
    expect(useBrowserStore.getState().activeId).toBe(second);
    // Ctrl+9 → 最后一个标签（标签不足 9 个时同样成立）
    useBrowserStore.getState().handleShortcut({ action: "select-tab", index: 8, tabId: second });
    expect(useBrowserStore.getState().activeId).toBe(third);
    // 越界 Ctrl+8（index 7）忽略
    useBrowserStore.getState().handleShortcut({ action: "select-tab", index: 7, tabId: third });
    expect(useBrowserStore.getState().activeId).toBe(third);
    // Ctrl+Tab / Ctrl+Shift+Tab 循环
    useBrowserStore.getState().handleShortcut({ action: "next-tab", tabId: third });
    expect(useBrowserStore.getState().activeId).toBe(first);
    useBrowserStore.getState().handleShortcut({ action: "prev-tab", tabId: first });
    expect(useBrowserStore.getState().activeId).toBe(third);

    // 过期来源标签（事件来自后台标签）忽略
    useBrowserStore.getState().handleShortcut({ action: "new-tab", tabId: first });
    expect(useBrowserStore.getState().tabs).toHaveLength(3);

    // 聚焦地址栏请求递增
    const before = useBrowserStore.getState().focusAddressRequest;
    useBrowserStore.getState().handleShortcut({ action: "focus-address", tabId: third });
    expect(useBrowserStore.getState().focusAddressRequest).toBe(before + 1);

    // Ctrl+W 关闭当前活动标签
    vi.mocked(bridge.browserCloseTab).mockClear();
    useBrowserStore.getState().handleShortcut({ action: "close-tab", tabId: third });
    await vi.waitFor(() => {
      expect(useBrowserStore.getState().tabs).toHaveLength(2);
    });
    expect(bridge.browserCloseTab).toHaveBeenCalledWith(third);
  });

  it("缩放/停止/前进后退按活动标签分发，空白标签不触发原生桥接", async () => {
    await useBrowserStore.getState().init();
    const blank = useBrowserStore.getState().activeId!;
    vi.mocked(bridge.browserBack).mockClear();
    vi.mocked(bridge.browserStop).mockClear();
    useBrowserStore.getState().handleShortcut({ action: "back", tabId: blank });
    useBrowserStore.getState().handleShortcut({ action: "stop", tabId: blank });
    await Promise.resolve();
    expect(bridge.browserBack).not.toHaveBeenCalled();
    expect(bridge.browserStop).not.toHaveBeenCalled();

    await useBrowserStore.getState().submitNavigation("https://zoom.example/");
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const id = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: false });

    // Ctrl+= 两次 → 120%，Ctrl+0 → 100%，Ctrl+- → 90%
    useBrowserStore.getState().handleShortcut({ action: "zoom-in", tabId: id });
    await vi.waitFor(() =>
      expect(useBrowserStore.getState().tabs.find((t) => t.id === id)?.zoom).toBeCloseTo(1.1),
    );
    useBrowserStore.getState().handleShortcut({ action: "zoom-in", tabId: id });
    await vi.waitFor(() =>
      expect(useBrowserStore.getState().tabs.find((t) => t.id === id)?.zoom).toBeCloseTo(1.2),
    );
    useBrowserStore.getState().handleShortcut({ action: "zoom-reset", tabId: id });
    await vi.waitFor(() =>
      expect(useBrowserStore.getState().tabs.find((t) => t.id === id)?.zoom).toBe(1),
    );
    useBrowserStore.getState().handleShortcut({ action: "zoom-out", tabId: id });
    await vi.waitFor(() =>
      expect(useBrowserStore.getState().tabs.find((t) => t.id === id)?.zoom).toBeCloseTo(0.9),
    );

    // 非加载中 Esc 不调用 stop；加载中 Esc 调用 browserStop
    vi.mocked(bridge.browserStop).mockClear();
    useBrowserStore.getState().handleShortcut({ action: "stop", tabId: id });
    expect(bridge.browserStop).not.toHaveBeenCalled();
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: true });
    useBrowserStore.getState().handleShortcut({ action: "stop", tabId: id });
    await vi.waitFor(() => expect(bridge.browserStop).toHaveBeenCalledWith(id));

    vi.mocked(bridge.browserForward).mockClear();
    useBrowserStore.getState().handleShortcut({ action: "forward", tabId: id });
    await vi.waitFor(() => expect(bridge.browserForward).toHaveBeenCalledWith(id));
  });

  it("DevTools：open-devtools 动作打开当前活动标签，空白标签不调用", async () => {
    await useBrowserStore.getState().init();
    const blank = useBrowserStore.getState().activeId!;
    vi.mocked(bridge.browserOpenDevtools).mockClear();
    useBrowserStore.getState().handleShortcut({ action: "open-devtools", tabId: blank });
    await Promise.resolve();
    expect(bridge.browserOpenDevtools).not.toHaveBeenCalled();

    await useBrowserStore.getState().submitNavigation("https://devtools.example/");
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const id = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().handleShortcut({ action: "open-devtools", tabId: id });
    await vi.waitFor(() => expect(bridge.browserOpenDevtools).toHaveBeenCalledWith(id));
  });
});

describe("重新打开已关闭标签（v19）", () => {
  /** 在当前空白/新标签里打开一个网页并设置标题、缩放、图标。 */
  async function pageTab(
    url: string,
    title: string,
    options: { zoom?: number; favicon?: string | null } = {},
  ): Promise<string> {
    await useBrowserStore.getState().init();
    const state = useBrowserStore.getState();
    const active = state.tabs.find((tab) => tab.id === state.activeId);
    if (!active || active.url !== null) useBrowserStore.getState().newTab();
    await useBrowserStore.getState().submitNavigation(url);
    const id = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().applyTabUpdated({
      tabId: id,
      loading: false,
      title,
      favicon: options.favicon ?? null,
    });
    if (options.zoom && options.zoom !== 1) {
      await useBrowserStore.getState().setZoom(options.zoom);
    }
    return id;
  }

  it("关闭网页标签入栈，恢复时沿用 URL/标题/缩放/图标并以新 id 激活", async () => {
    const favicon = "data:image/png;base64,iVBORw0KGgo=";
    const first = await pageTab("https://a.example/", "Page A", { zoom: 1.2, favicon });
    await useBrowserStore.getState().closeTab(first);

    let state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBeNull();
    expect(state.closedTabs).toEqual([
      { url: "https://a.example/", title: "Page A", zoom: 1.2, favicon, muted: false },
    ]);

    const reopened = useBrowserStore.getState().reopenClosedTab();
    expect(reopened).toBeTruthy();
    expect(reopened).not.toBe(first);
    state = useBrowserStore.getState();
    expect(state.closedTabs).toEqual([]);
    expect(state.tabs).toHaveLength(1);
    expect(state.activeId).toBe(reopened);
    const restored = state.tabs[0]!;
    expect(restored).toMatchObject({
      id: reopened,
      url: "https://a.example/",
      title: "Page A",
      zoom: 1.2,
      favicon,
      hasWebview: false,
      loading: true,
      blank: false,
    });
  });

  it("连续关闭按后进先出恢复；空栈静默无操作", async () => {
    const a = await pageTab("https://a.example/", "Page A");
    const b = await pageTab("https://b.example/", "Page B");
    const c = await pageTab("https://c.example/", "Page C");
    await useBrowserStore.getState().closeTab(c);
    await useBrowserStore.getState().closeTab(b);
    await useBrowserStore.getState().closeTab(a);
    expect(useBrowserStore.getState().closedTabs.map((entry) => entry.title)).toEqual([
      "Page C",
      "Page B",
      "Page A",
    ]);

    const order: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const id = useBrowserStore.getState().reopenClosedTab();
      expect(id).toBeTruthy();
      order.push(useBrowserStore.getState().tabs.find((tab) => tab.id === id)!.title);
    }
    expect(order).toEqual(["Page A", "Page B", "Page C"]);
    let state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(3);
    expect(state.activeId).toBe(state.tabs[2]!.id);
    expect(state.tabs.map((tab) => tab.title)).toEqual(["Page A", "Page B", "Page C"]);

    const before = useBrowserStore.getState();
    expect(useBrowserStore.getState().reopenClosedTab()).toBeNull();
    state = useBrowserStore.getState();
    expect(state.tabs).toEqual(before.tabs);
    expect(state.activeId).toBe(before.activeId);
    expect(state.notice).toBeNull();
  });

  it("关闭空白起始页不入栈；栈为空时恢复无操作", async () => {
    await useBrowserStore.getState().init();
    const blank = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().closeTab(blank);
    const state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBeNull();
    expect(state.tabs[0]!.id).not.toBe(blank);
    expect(state.closedTabs).toEqual([]);
    expect(useBrowserStore.getState().reopenClosedTab()).toBeNull();
    expect(useBrowserStore.getState().tabs).toHaveLength(1);
  });

  it("关闭栈上限 20 条，超出后淘汰最旧记录", async () => {
    for (let i = 0; i < 21; i += 1) {
      await pageTab(`https://p${i}.example/`, `P${i}`);
      await useBrowserStore.getState().closeTab(useBrowserStore.getState().activeId!);
    }
    const entries = useBrowserStore.getState().closedTabs;
    expect(entries).toHaveLength(20);
    expect(entries[0]!.url).toBe("https://p1.example/");
    expect(entries[19]!.url).toBe("https://p20.example/");
  });

  it("批量关闭从左到右入栈：关闭右侧/关闭其他后按最右到左恢复", async () => {
    await pageTab("https://a.example/", "Page A");
    const b = await pageTab("https://b.example/", "Page B");
    await pageTab("https://c.example/", "Page C");
    await pageTab("https://d.example/", "Page D");

    await useBrowserStore.getState().closeTabsToRight(b);
    let state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.title)).toEqual(["Page A", "Page B"]);
    expect(state.closedTabs.map((entry) => entry.title)).toEqual(["Page C", "Page D"]);
    // 重复触发不会重复入栈
    await useBrowserStore.getState().closeTabsToRight(b);
    expect(useBrowserStore.getState().closedTabs).toHaveLength(2);
    expect(state.tabs.map((tab) => tab.title)).toEqual(["Page A", "Page B"]);

    useBrowserStore.getState().reopenClosedTab();
    expect(useBrowserStore.getState().tabs.map((tab) => tab.title)).toEqual(["Page A", "Page B", "Page D"]);
    useBrowserStore.getState().reopenClosedTab();
    expect(useBrowserStore.getState().tabs.map((tab) => tab.title)).toEqual([
      "Page A",
      "Page B",
      "Page D",
      "Page C",
    ]);

    // 现在标签为 A/B/D/C：关闭 B 之外的标签按 A→D→C 入栈，恢复顺序 C→D→A，且 B 保持原对象
    await useBrowserStore.getState().closeOtherTabs(b);
    state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.title)).toEqual(["Page B"]);
    expect(state.tabs[0]!.id).toBe(b);
    expect(state.closedTabs.map((entry) => entry.title)).toEqual(["Page A", "Page D", "Page C"]);
    await useBrowserStore.getState().closeOtherTabs(b);
    expect(useBrowserStore.getState().closedTabs).toHaveLength(3);
    useBrowserStore.getState().reopenClosedTab();
    expect(useBrowserStore.getState().tabs.at(-1)!.title).toBe("Page C");
    useBrowserStore.getState().reopenClosedTab();
    expect(useBrowserStore.getState().tabs.at(-1)!.title).toBe("Page D");
    useBrowserStore.getState().reopenClosedTab();
    expect(useBrowserStore.getState().tabs.at(-1)!.title).toBe("Page A");
  });

  it("关闭 IPC 未返回时：重复关闭只入栈一次，恢复的新标签保持激活", async () => {
    const a = await pageTab("https://a.example/", "Page A");
    const b = await pageTab("https://b.example/", "Page B");
    let releaseClose!: () => void;
    vi.mocked(bridge.browserCloseTab).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseClose = resolve;
        }),
    );
    vi.mocked(bridge.browserCloseTab).mockClear();
    const firstClose = useBrowserStore.getState().closeTab(b);
    const secondClose = useBrowserStore.getState().closeTab(b);
    await Promise.resolve();
    expect(bridge.browserCloseTab).toHaveBeenCalledTimes(1);
    expect(useBrowserStore.getState().closedTabs.map((entry) => entry.title)).toEqual(["Page B"]);

    // 慢关闭未完成时立刻恢复：新标签激活；关闭返回后不得把 active 改回旧邻居。
    const reopened = useBrowserStore.getState().reopenClosedTab();
    expect(reopened).toBeTruthy();
    expect(useBrowserStore.getState().activeId).toBe(reopened);
    releaseClose();
    await firstClose;
    await secondClose;
    const state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.id)).toEqual([a, reopened]);
    expect(state.activeId).toBe(reopened);
    expect(state.closedTabs).toEqual([]);
  });

  it("handleShortcut 分发 reopen-tab，过期来源标签忽略", async () => {
    await useBrowserStore.getState().init();
    const blank = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().handleShortcut({ action: "reopen-tab", tabId: blank });
    expect(useBrowserStore.getState().tabs).toHaveLength(1);

    const a = await pageTab("https://a.example/", "Page A");
    await useBrowserStore.getState().closeTab(a);
    const currentBlank = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().handleShortcut({ action: "reopen-tab", tabId: "stale-tab" });
    expect(useBrowserStore.getState().tabs).toHaveLength(1);
    expect(useBrowserStore.getState().tabs[0]!.url).toBeNull();

    useBrowserStore.getState().handleShortcut({ action: "reopen-tab", tabId: currentBlank });
    const state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.title).toBe("Page A");
    expect(state.tabs[0]!.url).toBe("https://a.example/");
  });
});

describe("页面内查找（v17）", () => {
  async function openWebviewTab(url = "https://find.example/"): Promise<string> {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation(url);
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const id = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: false });
    return id;
  }

  it("openFind：空白起始页忽略；有子 WebView 时打开并递增聚焦请求；已有查询时重搜刷新", async () => {
    await useBrowserStore.getState().init();
    useBrowserStore.getState().openFind();
    expect(useBrowserStore.getState().findOpen).toBe(false);
    expect(useBrowserStore.getState().findFocusRequest).toBe(0);

    await useBrowserStore.getState().submitNavigation("https://find.example/");
    await useBrowserStore.getState().ensureActiveNative(bounds);
    const id = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: false });

    const before = useBrowserStore.getState().findFocusRequest;
    useBrowserStore.getState().openFind();
    expect(useBrowserStore.getState().findOpen).toBe(true);
    expect(useBrowserStore.getState().findFocusRequest).toBe(before + 1);
    expect(bridge.browserFindInPage).not.toHaveBeenCalled();

    vi.mocked(bridge.browserFindInPage).mockClear();
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 5, active: 0 });
    useBrowserStore.getState().setFindQuery("needle");
    await vi.waitFor(() => expect(useBrowserStore.getState().findCount).toBe(5));
    expect(bridge.browserFindInPage).toHaveBeenCalledWith(id, "needle", "new");
    expect(useBrowserStore.getState().findActive).toBe(0);

    // 再次 Ctrl+F：聚焦请求递增，并沿用当前查询重新扫描
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 5, active: 1 });
    useBrowserStore.getState().openFind();
    expect(useBrowserStore.getState().findFocusRequest).toBe(before + 2);
    await vi.waitFor(() => expect(useBrowserStore.getState().findActive).toBe(1));
    expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(id, "needle", "new");
  });

  it("setFindQuery：只采纳最新一次请求的响应；空查询清除高亮并清零", async () => {
    const id = await openWebviewTab();
    useBrowserStore.getState().openFind();
    let resolveOld!: (value: { count: number; active: number }) => void;
    let resolveNew!: (value: { count: number; active: number }) => void;
    vi.mocked(bridge.browserFindInPage)
      .mockImplementationOnce(() => new Promise((resolve) => (resolveOld = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveNew = resolve)));

    useBrowserStore.getState().setFindQuery("nee");
    useBrowserStore.getState().setFindQuery("needle");
    resolveNew({ count: 3, active: 1 });
    await vi.waitFor(() => expect(useBrowserStore.getState().findCount).toBe(3));
    expect(useBrowserStore.getState().findActive).toBe(1);

    // 先发后到的旧响应被序号校验丢弃
    resolveOld({ count: 99, active: 0 });
    await Promise.resolve();
    await Promise.resolve();
    expect(useBrowserStore.getState().findCount).toBe(3);
    expect(useBrowserStore.getState().findQuery).toBe("needle");

    vi.mocked(bridge.browserFindClear).mockClear();
    useBrowserStore.getState().setFindQuery("");
    expect(useBrowserStore.getState().findQuery).toBe("");
    expect(useBrowserStore.getState().findCount).toBe(0);
    expect(useBrowserStore.getState().findActive).toBe(-1);
    expect(bridge.browserFindClear).toHaveBeenCalledWith(id);
  });

  it("findNext/findPrev 守卫与分发；Esc（stop 动作）在查找条打开时优先关闭并还原焦点", async () => {
    const id = await openWebviewTab();
    vi.mocked(bridge.browserFindInPage).mockClear();
    // 查找条未打开 / 查询为空：不发起请求
    useBrowserStore.getState().findNext();
    useBrowserStore.getState().openFind();
    useBrowserStore.getState().findPrev();
    expect(bridge.browserFindInPage).not.toHaveBeenCalled();

    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 4, active: 0 });
    useBrowserStore.getState().setFindQuery("ab");
    await vi.waitFor(() => expect(useBrowserStore.getState().findCount).toBe(4));

    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 4, active: 2 });
    useBrowserStore.getState().handleShortcut({ action: "find-next", tabId: id });
    await vi.waitFor(() => expect(useBrowserStore.getState().findActive).toBe(2));
    expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(id, "ab", "next");

    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 4, active: 1 });
    useBrowserStore.getState().handleShortcut({ action: "find-prev", tabId: id });
    await vi.waitFor(() => expect(useBrowserStore.getState().findActive).toBe(1));
    expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(id, "ab", "prev");

    // 加载中按 Esc：查找条打开 → 关查找条、清高亮、焦点还给页面，不调用 stop
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: true });
    vi.mocked(bridge.browserStop).mockClear();
    vi.mocked(bridge.browserFocus).mockClear();
    vi.mocked(bridge.browserFindClear).mockClear();
    useBrowserStore.getState().handleShortcut({ action: "stop", tabId: id });
    expect(useBrowserStore.getState().findOpen).toBe(false);
    expect(useBrowserStore.getState().findCount).toBe(0);
    expect(useBrowserStore.getState().findActive).toBe(-1);
    expect(useBrowserStore.getState().findQuery).toBe("ab");
    expect(bridge.browserFindClear).toHaveBeenCalledWith(id);
    expect(bridge.browserStop).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(bridge.browserFocus).toHaveBeenCalledWith(id));

    // 查找条已关：Esc 恢复「加载中停止」原行为
    useBrowserStore.getState().handleShortcut({ action: "stop", tabId: id });
    await vi.waitFor(() => expect(bridge.browserStop).toHaveBeenCalledWith(id));
  });

  it("切换标签 / 新建标签 / 关闭活动标签：清除旧标签高亮并重置查找条", async () => {
    const first = await openWebviewTab("https://first.example/");
    useBrowserStore.getState().openFind();
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 3, active: 0 });
    useBrowserStore.getState().setFindQuery("needle");
    await vi.waitFor(() => expect(useBrowserStore.getState().findCount).toBe(3));

    // 新建标签：清旧标签高亮、重置查找条
    vi.mocked(bridge.browserFindClear).mockClear();
    useBrowserStore.getState().handleShortcut({ action: "new-tab", tabId: first });
    const second = useBrowserStore.getState().activeId!;
    expect(second).not.toBe(first);
    expect(bridge.browserFindClear).toHaveBeenCalledWith(first);
    expect(useBrowserStore.getState().findOpen).toBe(false);
    expect(useBrowserStore.getState().findQuery).toBe("");
    expect(useBrowserStore.getState().findCount).toBe(0);
    expect(useBrowserStore.getState().findActive).toBe(-1);

    // 切回第一个标签再打开查找并输入 → 切换到第二标签时同样清理
    useBrowserStore.getState().activateTab(first);
    useBrowserStore.getState().openFind();
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 3, active: 0 });
    useBrowserStore.getState().setFindQuery("abc");
    await vi.waitFor(() => expect(useBrowserStore.getState().findCount).toBe(3));
    vi.mocked(bridge.browserFindClear).mockClear();
    useBrowserStore.getState().activateTab(second);
    expect(bridge.browserFindClear).toHaveBeenCalledWith(first);
    expect(useBrowserStore.getState().findOpen).toBe(false);
    expect(useBrowserStore.getState().findQuery).toBe("");

    // 切回第一个标签，打开查找后关闭当前活动标签 → 清理
    useBrowserStore.getState().activateTab(first);
    useBrowserStore.getState().openFind();
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 2, active: 0 });
    useBrowserStore.getState().setFindQuery("xyz");
    await vi.waitFor(() => expect(useBrowserStore.getState().findCount).toBe(2));
    vi.mocked(bridge.browserFindClear).mockClear();
    await useBrowserStore.getState().closeTab(first);
    expect(bridge.browserFindClear).toHaveBeenCalledWith(first);
    expect(useBrowserStore.getState().findOpen).toBe(false);
    expect(useBrowserStore.getState().findQuery).toBe("");
    expect(useBrowserStore.getState().findCount).toBe(0);
  });

  it("页面更新：导航开始/URL 变化清零计数并作废旧响应，loading=false 后按当前查询自动重跑", async () => {
    const id = await openWebviewTab("https://find.example/one");
    useBrowserStore.getState().openFind();
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 5, active: 0 });
    useBrowserStore.getState().setFindQuery("needle");
    await vi.waitFor(() => expect(useBrowserStore.getState().findCount).toBe(5));

    // 开始新导航：计数清零
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: true });
    expect(useBrowserStore.getState().findCount).toBe(0);
    expect(useBrowserStore.getState().findActive).toBe(-1);

    // URL 变化（不触发重跑，只清零）
    vi.mocked(bridge.browserFindInPage).mockClear();
    useBrowserStore.getState().applyTabUpdated({ tabId: id, url: "https://find.example/two" });
    expect(useBrowserStore.getState().findCount).toBe(0);
    expect(bridge.browserFindInPage).not.toHaveBeenCalled();

    // 加载完成：按当前查询自动重跑并写回计数
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 2, active: 0 });
    useBrowserStore.getState().applyTabUpdated({ tabId: id, loading: false });
    await vi.waitFor(() => expect(useBrowserStore.getState().findCount).toBe(2));
    expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(id, "needle", "new");

    // 非活动标签的加载完成事件不影响当前查找
    vi.mocked(bridge.browserFindInPage).mockClear();
    useBrowserStore.getState().applyTabUpdated({ tabId: "other-tab", loading: false });
    await Promise.resolve();
    expect(bridge.browserFindInPage).not.toHaveBeenCalled();
  });
});

describe("标签音频状态与静音（v20）", () => {
  it("applyTabUpdated 增量更新 playingAudio/muted，不影响其他字段并忽略未知标签", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation("https://audio.example/");
    const tabId = useBrowserStore.getState().activeId!;
    useBrowserStore.getState().applyTabUpdated({
      tabId,
      title: "Audio Page",
      favicon: "data:image/png;base64,AAAA",
    });
    useBrowserStore.getState().applyTabUpdated({ tabId, playingAudio: true, muted: true });
    let tab = useBrowserStore.getState().tabs[0]!;
    expect(tab.playingAudio).toBe(true);
    expect(tab.muted).toBe(true);
    expect(tab.title).toBe("Audio Page");
    expect(tab.favicon).toBe("data:image/png;base64,AAAA");

    // 仅更新静音或仅更新播放态时保留另一字段
    useBrowserStore.getState().applyTabUpdated({ tabId, playingAudio: false });
    tab = useBrowserStore.getState().tabs[0]!;
    expect(tab.playingAudio).toBe(false);
    expect(tab.muted).toBe(true);
    useBrowserStore.getState().applyTabUpdated({ tabId, muted: false });
    tab = useBrowserStore.getState().tabs[0]!;
    expect(tab.playingAudio).toBe(false);
    expect(tab.muted).toBe(false);

    useBrowserStore.getState().applyTabUpdated({ tabId: "missing", playingAudio: true, muted: true });
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(false);
  });

  it("无 WebView 标签先静音只记期望状态，创建 WebView 时应用；空白标签忽略", async () => {
    await useBrowserStore.getState().init();
    const blank = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().toggleTabMuted(blank);
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(false);
    expect(bridge.browserSetMuted).not.toHaveBeenCalled();

    await useBrowserStore.getState().submitNavigation("https://audio.example/");
    const tabId = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().toggleTabMuted(tabId);
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(true);
    expect(bridge.browserSetMuted).not.toHaveBeenCalled();

    await useBrowserStore.getState().ensureActiveNative(bounds);
    expect(bridge.browserSetMuted).toHaveBeenCalledWith(tabId, true);
    expect(useBrowserStore.getState().tabs[0]!.hasWebview).toBe(true);
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(true);
  });

  it("有 WebView 标签切换静音：乐观更新、后端校准，失败回滚并写 notice", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation("https://audio.example/");
    const tabId = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().ensureActiveNative(bounds);

    vi.mocked(bridge.browserSetMuted).mockClear();
    vi.mocked(bridge.browserSetMuted).mockResolvedValueOnce(true);
    await useBrowserStore.getState().setTabMuted(tabId, true);
    expect(bridge.browserSetMuted).toHaveBeenCalledWith(tabId, true);
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(true);
    expect(useBrowserStore.getState().notice).toBeNull();

    // 同值重复设置 no-op
    vi.mocked(bridge.browserSetMuted).mockClear();
    await useBrowserStore.getState().setTabMuted(tabId, true);
    expect(bridge.browserSetMuted).not.toHaveBeenCalled();

    // 后端返回的实际状态与期望不同：以返回值为准
    vi.mocked(bridge.browserSetMuted).mockResolvedValueOnce(true);
    await useBrowserStore.getState().setTabMuted(tabId, false);
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(true);

    // 失败：回滚乐观状态并写入 notice
    vi.mocked(bridge.browserSetMuted).mockRejectedValueOnce(new Error("设置标签静音失败"));
    await useBrowserStore.getState().setTabMuted(tabId, false);
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(true);
    expect(useBrowserStore.getState().notice).toBe("设置标签静音失败");
  });

  it("关闭栈保留静音偏好，Ctrl+Shift+T 恢复并在重建 WebView 时应用", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation("https://muted.example/");
    const tabId = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().ensureActiveNative(bounds);
    vi.mocked(bridge.browserSetMuted).mockClear();
    await useBrowserStore.getState().setTabMuted(tabId, true);
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(true);

    await useBrowserStore.getState().closeTab(tabId);
    expect(useBrowserStore.getState().closedTabs[0]!.muted).toBe(true);
    const reopened = useBrowserStore.getState().reopenClosedTab();
    expect(reopened).toBeTruthy();
    const restored = useBrowserStore.getState().tabs[0]!;
    expect(restored).toMatchObject({ id: reopened, muted: true, hasWebview: false });

    vi.mocked(bridge.browserSetMuted).mockClear();
    await useBrowserStore.getState().ensureActiveNative(bounds);
    expect(bridge.browserSetMuted).toHaveBeenCalledWith(reopened, true);
  });

  it("快速连续切换静音：请求串行化并按最后意图落地，不被旧响应覆盖", async () => {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation("https://audio.example/");
    const tabId = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().ensureActiveNative(bounds);

    let resolveFirst!: (value: boolean) => void;
    vi.mocked(bridge.browserSetMuted).mockClear();
    vi.mocked(bridge.browserSetMuted)
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => (resolveFirst = resolve)))
      .mockImplementation(async (_id, muted) => muted);

    const first = useBrowserStore.getState().setTabMuted(tabId, true);
    await vi.waitFor(() => expect(bridge.browserSetMuted).toHaveBeenCalledWith(tabId, true));
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(true);
    const second = useBrowserStore.getState().setTabMuted(tabId, false);
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(false);

    resolveFirst(true);
    await first;
    await second;
    expect(useBrowserStore.getState().tabs[0]!.muted).toBe(false);
    expect(bridge.browserSetMuted).toHaveBeenLastCalledWith(tabId, false);
  });
});

describe("搜索引擎切换（v21）", () => {
  it("init 读取持久化引擎（合法采用、非法/读取失败回退 Google）", async () => {
    vi.mocked(bridge.browserSearchEngineGet).mockResolvedValueOnce("baidu");
    await useBrowserStore.getState().init();
    expect(useBrowserStore.getState().searchEngine).toBe("baidu");

    __resetBrowserStoreForTests();
    vi.mocked(bridge.browserSearchEngineGet).mockResolvedValueOnce("yahoo");
    await useBrowserStore.getState().init();
    expect(useBrowserStore.getState().searchEngine).toBe("google");

    __resetBrowserStoreForTests();
    vi.mocked(bridge.browserSearchEngineGet).mockRejectedValueOnce(new Error("读取设置失败"));
    await useBrowserStore.getState().init();
    expect(useBrowserStore.getState().searchEngine).toBe("google");
  });

  it("submitNavigation 将当前搜索引擎传给 browserResolveInput", async () => {
    await useBrowserStore.getState().init();
    vi.mocked(bridge.browserResolveInput).mockClear();
    await useBrowserStore.getState().submitNavigation("https://example.com/");
    expect(bridge.browserResolveInput).toHaveBeenLastCalledWith("https://example.com/", "google");

    await useBrowserStore.getState().setSearchEngine("bing");
    expect(useBrowserStore.getState().searchEngine).toBe("bing");
    vi.mocked(bridge.browserResolveInput).mockResolvedValueOnce(
      "https://www.bing.com/search?q=task+dock",
    );
    await useBrowserStore.getState().submitNavigation("task dock");
    expect(bridge.browserResolveInput).toHaveBeenLastCalledWith("task dock", "bing");
    expect(useBrowserStore.getState().tabs[0]!.url).toBe("https://www.bing.com/search?q=task+dock");
  });

  it("setSearchEngine：同值 no-op、后端校准、失败回滚并写 notice", async () => {
    await useBrowserStore.getState().init();
    vi.mocked(bridge.browserSearchEngineSet).mockClear();
    await useBrowserStore.getState().setSearchEngine("google");
    expect(bridge.browserSearchEngineSet).not.toHaveBeenCalled();

    vi.mocked(bridge.browserSearchEngineSet).mockResolvedValueOnce("bing");
    await useBrowserStore.getState().setSearchEngine("bing");
    expect(bridge.browserSearchEngineSet).toHaveBeenCalledWith("bing");
    expect(useBrowserStore.getState().searchEngine).toBe("bing");

    vi.mocked(bridge.browserSearchEngineSet).mockClear();
    await useBrowserStore.getState().setSearchEngine("bing");
    expect(bridge.browserSearchEngineSet).not.toHaveBeenCalled();

    vi.mocked(bridge.browserSearchEngineSet).mockRejectedValueOnce(new Error("不支持的搜索引擎"));
    await useBrowserStore.getState().setSearchEngine("baidu");
    expect(useBrowserStore.getState().searchEngine).toBe("bing");
    expect(useBrowserStore.getState().notice).toBe("不支持的搜索引擎");
  });

  it("快速连续切换引擎：旧响应不覆盖最后选择，后端最终写入最后意图", async () => {
    await useBrowserStore.getState().init();
    let resolveFirst!: (value: string) => void;
    vi.mocked(bridge.browserSearchEngineSet).mockClear();
    vi.mocked(bridge.browserSearchEngineSet)
      .mockImplementationOnce(() => new Promise<string>((resolve) => (resolveFirst = resolve)))
      .mockImplementation(async (engine) => engine);

    const first = useBrowserStore.getState().setSearchEngine("bing");
    await vi.waitFor(() => expect(bridge.browserSearchEngineSet).toHaveBeenCalledWith("bing"));
    const second = useBrowserStore.getState().setSearchEngine("baidu");
    expect(useBrowserStore.getState().searchEngine).toBe("baidu");

    resolveFirst("bing");
    await first;
    await second;
    expect(useBrowserStore.getState().searchEngine).toBe("baidu");
    expect(bridge.browserSearchEngineSet).toHaveBeenLastCalledWith("baidu");
  });

  it("非法引擎 id 不更新状态也不调用后端", async () => {
    await useBrowserStore.getState().init();
    vi.mocked(bridge.browserSearchEngineSet).mockClear();
    await useBrowserStore.getState().setSearchEngine("yahoo" as never);
    expect(useBrowserStore.getState().searchEngine).toBe("google");
    expect(bridge.browserSearchEngineSet).not.toHaveBeenCalled();
  });
});

describe("页面内右键菜单（v23）", () => {
  async function openPage(url = "https://example.com/page") {
    await useBrowserStore.getState().init();
    await useBrowserStore.getState().submitNavigation(url);
    const tabId = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().ensureActiveNative(bounds);
    return tabId;
  }

  it("back/forward/reload/find 委托到现有快捷键分发；非当前 tabId 事件忽略", async () => {
    const tabId = await openPage();
    vi.mocked(bridge.browserBack).mockClear();
    vi.mocked(bridge.browserForward).mockClear();
    vi.mocked(bridge.browserReload).mockClear();

    await useBrowserStore.getState().handleContextMenuAction({ tabId, action: "back" });
    expect(bridge.browserBack).toHaveBeenCalledWith(tabId);
    await useBrowserStore.getState().handleContextMenuAction({ tabId, action: "forward" });
    expect(bridge.browserForward).toHaveBeenCalledWith(tabId);
    await useBrowserStore.getState().handleContextMenuAction({ tabId, action: "reload" });
    expect(bridge.browserReload).toHaveBeenCalledWith(tabId);
    expect(useBrowserStore.getState().findOpen).toBe(false);
    await useBrowserStore.getState().handleContextMenuAction({ tabId, action: "find" });
    expect(useBrowserStore.getState().findOpen).toBe(true);

    vi.mocked(bridge.browserBack).mockClear();
    const findFocus = useBrowserStore.getState().findFocusRequest;
    await useBrowserStore.getState().handleContextMenuAction({ tabId: "stale-tab", action: "back" });
    await useBrowserStore.getState().handleContextMenuAction({ tabId: "stale-tab", action: "find" });
    expect(bridge.browserBack).not.toHaveBeenCalled();
    expect(useBrowserStore.getState().findFocusRequest).toBe(findFocus);
  });

  it("在新标签页打开链接/图片：追加并激活新标签", async () => {
    const tabId = await openPage();
    await useBrowserStore.getState().handleContextMenuAction({
      tabId,
      action: "open-link-new-tab",
      url: "https://example.com/link",
    });
    let state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(2);
    expect(state.activeId).not.toBe(tabId);
    expect(state.tabs[1]).toMatchObject({ url: "https://example.com/link", hasWebview: false });

    const firstTab = tabId;
    await useBrowserStore.getState().handleContextMenuAction({
      tabId: firstTab,
      action: "open-link-new-tab",
      url: "https://example.com/ignored",
    });
    // 已经切到新标签，旧 tabId 事件被忽略
    expect(useBrowserStore.getState().tabs).toHaveLength(2);

    const active = useBrowserStore.getState().activeId!;
    await useBrowserStore.getState().handleContextMenuAction({
      tabId: active,
      action: "open-image-new-tab",
      url: " http://127.0.0.1:8080/pixel.png ",
    });
    state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(3);
    expect(state.tabs[2]!.url).toBe("http://127.0.0.1:8080/pixel.png");
  });

  it("复制页面/链接/图片地址：走受控 copyText，失败写 browser.copyFailed notice；危险协议忽略", async () => {
    const tabId = await openPage("https://example.com/page");
    vi.mocked(clipboard.copyText).mockClear();

    await useBrowserStore.getState().handleContextMenuAction({ tabId, action: "copy-page-url" });
    expect(clipboard.copyText).toHaveBeenCalledWith("https://example.com/page");

    await useBrowserStore.getState().handleContextMenuAction({
      tabId,
      action: "copy-link",
      url: "https://example.com/link",
    });
    expect(clipboard.copyText).toHaveBeenLastCalledWith("https://example.com/link");

    await useBrowserStore.getState().handleContextMenuAction({
      tabId,
      action: "copy-image-url",
      url: "http://127.0.0.1:8080/pixel.png",
    });
    expect(clipboard.copyText).toHaveBeenLastCalledWith("http://127.0.0.1:8080/pixel.png");

    vi.mocked(clipboard.copyText).mockClear();
    await useBrowserStore.getState().handleContextMenuAction({
      tabId,
      action: "copy-link",
      url: "javascript:alert(1)",
    });
    await useBrowserStore.getState().handleContextMenuAction({
      tabId,
      action: "open-link-new-tab",
      url: "javascript:alert(1)",
    });
    await useBrowserStore.getState().handleContextMenuAction({
      tabId,
      action: "unknown-action" as never,
    });
    expect(clipboard.copyText).not.toHaveBeenCalled();
    expect(useBrowserStore.getState().tabs).toHaveLength(1);

    vi.mocked(clipboard.copyText).mockResolvedValueOnce(false);
    await useBrowserStore.getState().handleContextMenuAction({ tabId, action: "copy-page-url" });
    expect(useBrowserStore.getState().notice).toBe("复制网址失败");
  });
});

describe("标签组（v24）", () => {
  async function loadSession(session: {
    tabs: Array<{ url: string; title?: string; groupId?: string | null }>;
    groups?: BrowserTabGroup[];
    activeIndex?: number;
    version?: number;
  }) {
    const payload: BrowserSession = {
      version: session.version ?? 3,
      tabs: session.tabs.map((tab) => ({
        url: tab.url,
        title: tab.title ?? tab.url,
        ...(tab.groupId !== undefined ? { groupId: tab.groupId } : {}),
      })),
      groups: session.groups ?? [],
      activeIndex: session.activeIndex ?? 0,
      updatedAt: "",
    };
    vi.mocked(bridge.browserSessionLoad).mockResolvedValueOnce(payload);
    await useBrowserStore.getState().init();
    return useBrowserStore.getState();
  }

  function group(overrides: Partial<BrowserTabGroup> & { id: string }): BrowserTabGroup {
    return { name: overrides.id, color: "blue", collapsed: false, ...overrides };
  }

  it("会话恢复：还原标签组与 groupId，非连续成员收拢后仍按 id 保留活动标签", async () => {
    const restored = await loadSession({
      tabs: [
        { url: "https://a.example/", groupId: "g1" },
        { url: "https://b.example/" },
        { url: "https://c.example/", groupId: "g1" },
      ],
      groups: [group({ id: "g1", name: "工作", color: "green", collapsed: true })],
      activeIndex: 1,
    });
    expect(restored.tabs.map((tab) => tab.url)).toEqual([
      "https://a.example/",
      "https://c.example/",
      "https://b.example/",
    ]);
    expect(restored.tabs.map((tab) => tab.groupId)).toEqual(["g1", "g1", null]);
    expect(restored.groups).toEqual([
      { id: "g1", name: "工作", color: "green", collapsed: true },
    ]);
    // 活动标签按 id 保留（原 index 1 = b.example，归一化后位于末尾）
    expect(restored.tabs.find((tab) => tab.id === restored.activeId)?.url).toBe(
      "https://b.example/",
    );

    vi.mocked(bridge.browserSessionSave).mockClear();
    await flushBrowserSession();
    const [savedTabs, savedGroups, activeIndex] =
      vi.mocked(bridge.browserSessionSave).mock.calls.at(-1)!;
    expect(savedTabs).toEqual([
      { url: "https://a.example/", title: "https://a.example/", zoom: 1, groupId: "g1" },
      { url: "https://c.example/", title: "https://c.example/", zoom: 1, groupId: "g1" },
      { url: "https://b.example/", title: "https://b.example/", zoom: 1 },
    ]);
    expect(savedGroups).toEqual([
      { id: "g1", name: "工作", color: "green", collapsed: true },
    ]);
    expect(activeIndex).toBe(2);
  });

  it("旧版 v2 会话缺 groups 时正常恢复，悬空 groupId 与非法组被清理", async () => {
    const legacy = await loadSession({
      version: 2,
      tabs: [
        { url: "https://a.example/", groupId: "ghost" },
        { url: "https://b.example/" },
      ],
      groups: [],
    });
    expect(legacy.groups).toEqual([]);
    expect(legacy.tabs.map((tab) => tab.groupId)).toEqual([null, null]);

    vi.clearAllMocks();
    __resetBrowserStoreForTests();
    vi.mocked(bridge.browserSessionLoad).mockResolvedValueOnce({
      version: 3,
      tabs: [
        { url: "https://a.example/", title: "A", groupId: "g1" },
        { url: "https://b.example/", title: "B", groupId: "missing" },
      ],
      groups: [{ id: "g1", name: "   ", color: "magenta" as never, collapsed: false }],
      activeIndex: 0,
      updatedAt: "",
    });
    await useBrowserStore.getState().init();
    const state = useBrowserStore.getState();
    expect(state.groups).toEqual([
      { id: "g1", name: "标签组", color: "grey", collapsed: false },
    ]);
    expect(state.tabs.map((tab) => tab.groupId)).toEqual(["g1", null]);
  });

  it("创建/加入/移出/取消编组：成员收拢为连续块，空组自动回收", async () => {
    let state = await loadSession({
      tabs: [
        { url: "https://a.example/" },
        { url: "https://b.example/" },
        { url: "https://c.example/" },
      ],
      activeIndex: 1,
    });
    const [tabA, tabB, tabC] = state.tabs;
    const activeUrl = state.tabs.find((tab) => tab.id === state.activeId)!.url;

    const groupId = useBrowserStore.getState().createTabGroup(tabA!.id)!;
    expect(groupId).toBeTruthy();
    state = useBrowserStore.getState();
    expect(state.groups).toHaveLength(1);
    expect(state.groups[0]).toMatchObject({
      name: "标签组 1",
      color: "grey",
      collapsed: false,
    });
    expect(state.tabs.find((tab) => tab.id === tabA!.id)?.groupId).toBe(groupId);

    // 把 c 加入组后收拢为连续块 [a, c] 在前、b 在后；活动标签仍按 id 保留为 b
    useBrowserStore.getState().addTabToGroup(tabC!.id, groupId);
    state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.url)).toEqual([
      "https://a.example/",
      "https://c.example/",
      "https://b.example/",
    ]);
    expect(state.tabs.map((tab) => tab.groupId)).toEqual([groupId, groupId, null]);
    expect(state.tabs.find((tab) => tab.id === state.activeId)?.url).toBe(activeUrl);

    // 对不存在/已是成员的目标为 no-op
    useBrowserStore.getState().addTabToGroup(tabB!.id, "missing");
    useBrowserStore.getState().addTabToGroup(tabA!.id, groupId);
    expect(useBrowserStore.getState().tabs.map((tab) => tab.id)).toEqual(
      state.tabs.map((tab) => tab.id),
    );

    // 移出 a：组仍剩 c；移出唯一成员后空组回收
    useBrowserStore.getState().removeTabFromGroup(tabA!.id);
    state = useBrowserStore.getState();
    expect(state.groups).toHaveLength(1);
    expect(state.tabs.find((tab) => tab.id === tabA!.id)?.groupId).toBeNull();
    expect(state.tabs.find((tab) => tab.id === tabC!.id)?.groupId).toBe(groupId);

    useBrowserStore.getState().removeTabFromGroup(tabC!.id);
    state = useBrowserStore.getState();
    expect(state.groups).toEqual([]);
    expect(state.tabs.every((tab) => tab.groupId === null)).toBe(true);

    // 取消编组：成员全部变回散标签且删除组
    const secondGroupId = useBrowserStore.getState().createTabGroup(tabB!.id)!;
    useBrowserStore.getState().addTabToGroup(tabC!.id, secondGroupId);
    useBrowserStore.getState().ungroupTabGroup(secondGroupId);
    state = useBrowserStore.getState();
    expect(state.groups).toEqual([]);
    expect(state.tabs.every((tab) => tab.groupId === null)).toBe(true);
    await flushBrowserSession();
  });

  it("组上限 12：第 13 个组被拒绝并写 notice；默认名称与颜色按序分配", async () => {
    const tabs = Array.from({ length: 13 }, (_, index) => ({
      url: `https://t${index}.example/`,
    }));
    const state = await loadSession({ tabs });
    for (let index = 0; index < 12; index += 1) {
      expect(useBrowserStore.getState().createTabGroup(state.tabs[index]!.id)).toBeTruthy();
    }
    const created = useBrowserStore.getState();
    expect(created.groups.map((item) => item.name)).toEqual(
      Array.from({ length: 12 }, (_, index) => `标签组 ${index + 1}`),
    );
    // 前 9 组依次用尽九个色名，第 10 组起按组数循环：第 10 组 grey、第 11 组 blue、第 12 组 red
    expect(created.groups[8]!.color).toBe("orange");
    expect(created.groups[9]!.color).toBe("grey");
    expect(created.groups[11]!.color).toBe("red");

    const extra = useBrowserStore.getState().createTabGroup(state.tabs[12]!.id);
    expect(extra).toBeNull();
    expect(useBrowserStore.getState().groups).toHaveLength(12);
    expect(useBrowserStore.getState().notice).toBe("最多只能创建 12 个标签组");
    await flushBrowserSession();
  });

  it("重命名/颜色/折叠：清洗输入、忽略非法值并随会话保存", async () => {
    const state = await loadSession({
      tabs: [{ url: "https://a.example/", groupId: "g1" }],
      groups: [group({ id: "g1", name: "原组", color: "blue" })],
    });
    const groupId = state.groups[0]!.id;

    useBrowserStore.getState().renameTabGroup(groupId, "  新   名字  ");
    expect(useBrowserStore.getState().groups[0]!.name).toBe("新 名字");
    useBrowserStore.getState().renameTabGroup(groupId, "   ");
    expect(useBrowserStore.getState().groups[0]!.name).toBe("新 名字");
    useBrowserStore.getState().renameTabGroup(groupId, "组".repeat(40));
    expect(useBrowserStore.getState().groups[0]!.name).toHaveLength(24);
    useBrowserStore.getState().renameTabGroup("missing", "忽略");
    expect(useBrowserStore.getState().groups[0]!.name).toHaveLength(24);

    useBrowserStore.getState().setTabGroupColor(groupId, "pink");
    expect(useBrowserStore.getState().groups[0]!.color).toBe("pink");
    useBrowserStore.getState().setTabGroupColor(groupId, "magenta" as never);
    expect(useBrowserStore.getState().groups[0]!.color).toBe("pink");

    useBrowserStore.getState().toggleTabGroupCollapsed(groupId);
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(true);
    useBrowserStore.getState().toggleTabGroupCollapsed(groupId);
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(false);
    useBrowserStore.getState().toggleTabGroupCollapsed(groupId);
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(true);

    vi.mocked(bridge.browserSessionSave).mockClear();
    await flushBrowserSession();
    const [, savedGroups] = vi.mocked(bridge.browserSessionSave).mock.calls.at(-1)!;
    expect(savedGroups).toEqual([
      { id: groupId, name: "组".repeat(24), color: "pink", collapsed: true },
    ]);
  });

  it("激活折叠组内标签自动展开；activateGroupTab 展开并激活指定成员", async () => {
    const state = await loadSession({
      tabs: [
        { url: "https://a.example/", groupId: "g1" },
        { url: "https://b.example/", groupId: "g1" },
      ],
      groups: [group({ id: "g1", name: "工作", collapsed: true })],
      activeIndex: 0,
    });
    const [tabA, tabB] = state.tabs;
    expect(state.groups[0]!.collapsed).toBe(true);
    expect(state.activeId).toBe(tabA!.id);

    // 点击组头折叠/展开不改活动标签
    useBrowserStore.getState().toggleTabGroupCollapsed("g1");
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(false);
    expect(useBrowserStore.getState().activeId).toBe(tabA!.id);
    useBrowserStore.getState().toggleTabGroupCollapsed("g1");
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(true);

    // 激活已在折叠组内且原本就是活动的标签：也会展开组
    useBrowserStore.getState().activateTab(tabA!.id);
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(false);
    expect(useBrowserStore.getState().activeId).toBe(tabA!.id);

    // 折叠后经 activateGroupTab 选择另一成员：展开并激活
    useBrowserStore.getState().toggleTabGroupCollapsed("g1");
    useBrowserStore.getState().activateGroupTab("g1", tabB!.id);
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(false);
    expect(useBrowserStore.getState().activeId).toBe(tabB!.id);

    // 折叠状态下 activateTab 另一成员同样自动展开
    useBrowserStore.getState().toggleTabGroupCollapsed("g1");
    useBrowserStore.getState().activateTab(tabA!.id);
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(false);
    expect(useBrowserStore.getState().activeId).toBe(tabA!.id);

    // 非本组标签 / 不存在的组被忽略
    useBrowserStore.getState().activateGroupTab("g1", "missing");
    useBrowserStore.getState().activateGroupTab("missing", tabB!.id);
    expect(useBrowserStore.getState().activeId).toBe(tabA!.id);
    await flushBrowserSession();
  });

  it("Ctrl+Tab 按扁平顺序；Ctrl+1…9 按可视槽位，折叠组整体占一槽并自动展开", async () => {
    const state = await loadSession({
      tabs: [
        { url: "https://a.example/" },
        { url: "https://b.example/", groupId: "g1" },
        { url: "https://c.example/" },
        { url: "https://d.example/", groupId: "g2" },
        { url: "https://e.example/", groupId: "g2" },
      ],
      groups: [
        group({ id: "g1", name: "工作", collapsed: true }),
        group({ id: "g2", name: "阅读", collapsed: true }),
      ],
      activeIndex: 0,
    });
    const byUrl = (url: string) => state.tabs.find((tab) => tab.url === url)!;
    const activeUrl = () =>
      useBrowserStore.getState().tabs.find((tab) => tab.id === useBrowserStore.getState().activeId)
        ?.url;
    const g2 = () => useBrowserStore.getState().groups.find((item) => item.id === "g2")!;
    const send = (request: { action: "next-tab" | "prev-tab" | "select-tab"; index?: number }) =>
      useBrowserStore
        .getState()
        .handleShortcut({ ...request, tabId: useBrowserStore.getState().activeId });

    // Ctrl+Tab 仍走扁平顺序：a → b（折叠组 g1 自动展开）
    send({ action: "next-tab" });
    expect(activeUrl()).toBe("https://b.example/");
    expect(useBrowserStore.getState().groups.find((item) => item.id === "g1")!.collapsed).toBe(
      false,
    );
    send({ action: "prev-tab" });
    expect(activeUrl()).toBe("https://a.example/");

    // 可视槽位：a(1)、b(2，g1 已展开)、c(3)、g2 折叠占一槽(4)
    send({ action: "select-tab", index: 3 });
    expect(activeUrl()).toBe("https://d.example/");
    expect(g2().collapsed).toBe(false);

    // g2 展开后 d/e 各占一槽：Ctrl+9 定位最后一个槽位 e
    send({ action: "select-tab", index: 8 });
    expect(activeUrl()).toBe("https://e.example/");

    // 重新折叠 g2 后槽位只有 4 个：Ctrl+5 越界忽略
    useBrowserStore.getState().toggleTabGroupCollapsed("g2");
    send({ action: "select-tab", index: 4 });
    expect(activeUrl()).toBe("https://e.example/");
    // 折叠槽位指向 g2 当前活动成员 e：折叠态下跳转同样展开 g2
    send({ action: "select-tab", index: 3 });
    expect(activeUrl()).toBe("https://e.example/");
    expect(g2().collapsed).toBe(false);

    // 直接跳到第 2 槽 b
    send({ action: "select-tab", index: 1 });
    expect(activeUrl()).toBe(byUrl("https://b.example/").url);
    await flushBrowserSession();
  });

  it("moveTab 只允许同组内或散标签之间，跨组边界忽略", async () => {
    const state = await loadSession({
      tabs: [
        { url: "https://a.example/" },
        { url: "https://b.example/", groupId: "g1" },
        { url: "https://c.example/", groupId: "g1" },
        { url: "https://d.example/", groupId: "g2" },
        { url: "https://e.example/" },
      ],
      groups: [group({ id: "g1" }), group({ id: "g2" })],
    });
    const id = (url: string) => state.tabs.find((tab) => tab.url === url)!.id;
    const urls = () => useBrowserStore.getState().tabs.map((tab) => tab.url);

    // 散标签之间可移动
    useBrowserStore.getState().moveTab(id("https://e.example/"), id("https://a.example/"));
    expect(urls()).toEqual([
      "https://e.example/",
      "https://a.example/",
      "https://b.example/",
      "https://c.example/",
      "https://d.example/",
    ]);
    // 同组内可移动
    useBrowserStore.getState().moveTab(id("https://c.example/"), id("https://b.example/"));
    expect(urls()).toEqual([
      "https://e.example/",
      "https://a.example/",
      "https://c.example/",
      "https://b.example/",
      "https://d.example/",
    ]);
    // 跨组/跨边界忽略
    useBrowserStore.getState().moveTab(id("https://b.example/"), id("https://a.example/"));
    useBrowserStore.getState().moveTab(id("https://d.example/"), id("https://a.example/"));
    useBrowserStore.getState().moveTab(id("https://b.example/"), id("https://d.example/"));
    expect(urls()).toEqual([
      "https://e.example/",
      "https://a.example/",
      "https://c.example/",
      "https://b.example/",
      "https://d.example/",
    ]);
    expect(useBrowserStore.getState().groups).toHaveLength(2);
    await flushBrowserSession();
  });

  it("moveTabAtIndex 按下标换位：不改变活动标签，越界下标收敛到两端", async () => {
    const state = await loadSession({
      tabs: [
        { url: "https://a.example/" },
        { url: "https://b.example/" },
        { url: "https://c.example/" },
      ],
      groups: [],
    });
    const id = (url: string) => state.tabs.find((tab) => tab.url === url)!.id;
    const urls = () => useBrowserStore.getState().tabs.map((tab) => tab.url);
    const activeBefore = useBrowserStore.getState().activeId;

    useBrowserStore.getState().moveTabAtIndex(id("https://c.example/"), 0);
    expect(urls()).toEqual(["https://c.example/", "https://a.example/", "https://b.example/"]);
    // 越界下标收敛：目标下标 -1 落到 0，超过末尾落到末尾
    useBrowserStore.getState().moveTabAtIndex(id("https://b.example/"), -1);
    expect(urls()).toEqual(["https://b.example/", "https://c.example/", "https://a.example/"]);
    useBrowserStore.getState().moveTabAtIndex(id("https://c.example/"), 99);
    expect(urls()).toEqual(["https://b.example/", "https://a.example/", "https://c.example/"]);
    expect(useBrowserStore.getState().activeId).toBe(activeBefore);
    await flushBrowserSession();
  });

  it("closeTab：关闭组内成员保留组，关掉最后一个成员回收组；回退到折叠组成员时展开", async () => {
    let state = await loadSession({
      tabs: [
        { url: "https://a.example/" },
        { url: "https://b.example/", groupId: "g1" },
        { url: "https://c.example/", groupId: "g1" },
        { url: "https://d.example/" },
      ],
      groups: [group({ id: "g1", collapsed: false })],
      activeIndex: 2,
    });
    const byUrl = (url: string) => state.tabs.find((tab) => tab.url === url)!.id;

    await useBrowserStore.getState().closeTab(byUrl("https://c.example/"));
    state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.url)).toEqual([
      "https://a.example/",
      "https://b.example/",
      "https://d.example/",
    ]);
    expect(state.groups).toHaveLength(1);
    expect(state.tabs.find((tab) => tab.id === state.activeId)?.url).toBe("https://d.example/");

    // 关掉组内最后一个成员 b：组被回收
    await useBrowserStore.getState().closeTab(byUrl("https://b.example/"));
    state = useBrowserStore.getState();
    expect(state.groups).toEqual([]);
    expect(state.tabs.map((tab) => tab.url)).toEqual([
      "https://a.example/",
      "https://d.example/",
    ]);

    // 回退到折叠组内成员：新活动标签所在组自动展开
    vi.clearAllMocks();
    __resetBrowserStoreForTests();
    state = await loadSession({
      tabs: [
        { url: "https://x.example/", groupId: "g1" },
        { url: "https://y.example/", groupId: "g1" },
        { url: "https://z.example/" },
      ],
      groups: [group({ id: "g1", collapsed: true })],
      activeIndex: 2,
    });
    const x = state.tabs.find((tab) => tab.url === "https://x.example/")!.id;
    const y = state.tabs.find((tab) => tab.url === "https://y.example/")!.id;
    const z = state.tabs.find((tab) => tab.url === "https://z.example/")!.id;
    // 关闭散标签 z 后回退到左侧折叠组内的 y：组自动展开
    await useBrowserStore.getState().closeTab(z);
    expect(useBrowserStore.getState().tabs.map((tab) => tab.url)).toEqual([
      "https://x.example/",
      "https://y.example/",
    ]);
    expect(useBrowserStore.getState().activeId).toBe(y);
    expect(x).not.toBe(y);
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(false);
    await flushBrowserSession();
  });

  it("closeTabGroup：批量关闭并压入关闭栈（不恢复分组），活动标签回退右侧→左侧→空白页", async () => {
    // 1) 活动标签在组内：回退到组块右侧的散标签，关闭栈按从左到右压入（恢复顺序从右到左），不恢复分组
    let state = await loadSession({
      tabs: [
        { url: "https://a.example/" },
        { url: "https://b.example/", groupId: "g1" },
        { url: "https://c.example/", groupId: "g1" },
        { url: "https://d.example/" },
      ],
      groups: [group({ id: "g1", name: "工作", collapsed: false })],
      activeIndex: 1,
    });
    const ids = Object.fromEntries(state.tabs.map((tab) => [tab.url, tab.id]));
    vi.mocked(bridge.browserCloseTab).mockClear();
    await useBrowserStore.getState().closeTabGroup("g1");
    state = useBrowserStore.getState();
    expect(bridge.browserCloseTab).toHaveBeenCalledTimes(2);
    expect(bridge.browserCloseTab).toHaveBeenCalledWith(ids["https://b.example/"]);
    expect(bridge.browserCloseTab).toHaveBeenCalledWith(ids["https://c.example/"]);
    expect(state.tabs.map((tab) => tab.url)).toEqual([
      "https://a.example/",
      "https://d.example/",
    ]);
    expect(state.groups).toEqual([]);
    expect(state.tabs.find((tab) => tab.id === state.activeId)?.url).toBe("https://d.example/");
    expect(state.closedTabs.map((entry) => entry.url)).toEqual([
      "https://b.example/",
      "https://c.example/",
    ]);
    // 重新打开关闭的标签：照常恢复网页标签，但不带分组
    const reopenedFirst = useBrowserStore.getState().reopenClosedTab()!;
    expect(
      useBrowserStore.getState().tabs.find((tab) => tab.id === reopenedFirst)?.url,
    ).toBe("https://c.example/");
    const reopenedSecond = useBrowserStore.getState().reopenClosedTab()!;
    expect(
      useBrowserStore.getState().tabs.find((tab) => tab.id === reopenedSecond)?.url,
    ).toBe("https://b.example/");
    expect(useBrowserStore.getState().groups).toEqual([]);
    expect(useBrowserStore.getState().tabs.every((tab) => tab.groupId === null)).toBe(true);
    await flushBrowserSession();

    // 2) 组块右侧没有散标签：回退到左侧
    vi.clearAllMocks();
    __resetBrowserStoreForTests();
    state = await loadSession({
      tabs: [
        { url: "https://a.example/" },
        { url: "https://b.example/", groupId: "g1" },
        { url: "https://c.example/", groupId: "g1" },
      ],
      groups: [group({ id: "g1", collapsed: true })],
      activeIndex: 2,
    });
    await useBrowserStore.getState().closeTabGroup("g1");
    state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.url)).toEqual(["https://a.example/"]);
    expect(state.activeId).toBe(state.tabs[0]!.id);
    expect(state.groups).toEqual([]);
    await flushBrowserSession();

    // 3) 组覆盖全部标签：关闭后留下空白起始页
    vi.clearAllMocks();
    __resetBrowserStoreForTests();
    state = await loadSession({
      tabs: [
        { url: "https://a.example/", groupId: "g1" },
        { url: "https://b.example/", groupId: "g1" },
      ],
      groups: [group({ id: "g1" })],
      activeIndex: 0,
    });
    await useBrowserStore.getState().closeTabGroup("g1");
    state = useBrowserStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]!.url).toBeNull();
    expect(state.groups).toEqual([]);
    expect(state.activeId).toBe(state.tabs[0]!.id);
    expect(state.closedTabs).toHaveLength(2);
    await flushBrowserSession();
  });

  it("closeOtherTabs / closeTabsToRight 与组并存时清理空组并收拢剩余块", async () => {
    let state = await loadSession({
      tabs: [
        { url: "https://a.example/", groupId: "g1" },
        { url: "https://b.example/", groupId: "g1" },
        { url: "https://c.example/" },
      ],
      groups: [group({ id: "g1" })],
      activeIndex: 0,
    });
    // 只留 c：组内成员全被关闭，组回收
    await useBrowserStore.getState().closeOtherTabs(state.tabs[2]!.id);
    state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.url)).toEqual(["https://c.example/"]);
    expect(state.groups).toEqual([]);
    await flushBrowserSession();

    vi.clearAllMocks();
    __resetBrowserStoreForTests();
    state = await loadSession({
      tabs: [
        { url: "https://a.example/", groupId: "g1" },
        { url: "https://b.example/", groupId: "g1" },
      ],
      groups: [group({ id: "g1", collapsed: true })],
      activeIndex: 0,
    });
    // 关闭右侧 b 后组只剩 a，组保留
    await useBrowserStore.getState().closeTabsToRight(state.tabs[0]!.id);
    state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.url)).toEqual(["https://a.example/"]);
    expect(state.groups).toHaveLength(1);
    expect(state.groups[0]!.id).toBe("g1");
    await flushBrowserSession();
  });
});