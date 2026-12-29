/**
 * @vitest-environment jsdom
 */
//! 浏览器页面组件测试：空白起始页、地址栏导航、边界同步、事件更新、下载侧栏与弹层隐藏。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import browserPanelCss from "./browser.css?raw";

const captured = vi.hoisted(() => ({
  handlers: null as null | {
    onTabUpdated: (payload: Record<string, unknown>) => void;
    onNewTabRequested: (payload: Record<string, unknown>) => void;
    onDownloadsChanged: (records: unknown[]) => void;
    onHistoryChanged: (entries: unknown[]) => void;
    onPageBlank: (payload: Record<string, unknown>) => void;
    onShortcutRequested: (payload: Record<string, unknown>) => void;
    onContextMenuAction: (payload: Record<string, unknown>) => void;
    onExternalOpen: (payload: Record<string, unknown>) => void;
  },
}));

vi.mock("../../lib/browser", () => ({
  browserResolveInput: vi.fn(async (input: string, engine = "google") => {
    const trimmed = input.trim();
    if (/^https?:\/\//i.test(trimmed)) return new URL(trimmed).toString();
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) throw new Error("仅支持 http/https 网址");
    const bases: Record<string, string> = {
      google: "https://www.google.com/search",
      bing: "https://www.bing.com/search",
      baidu: "https://www.baidu.com/s",
      duckduckgo: "https://duckduckgo.com/",
    };
    const param = engine === "baidu" ? "wd" : "q";
    return `${bases[engine] ?? bases.google}?${param}=${encodeURIComponent(trimmed).replace(/%20/g, "+")}`;
  }),
  browserOpenTab: vi.fn(async ({ tabId, url }: { tabId: string; url: string }) => ({
    tabId,
    url,
    title: "",
    loading: true,
    canGoBack: false,
    canGoForward: false,
  })),
  browserCloseTab: vi.fn(async () => undefined),
  browserActivateTab: vi.fn(async () => undefined),
  browserNavigate: vi.fn(async () => undefined),
  browserBack: vi.fn(async () => undefined),
  browserForward: vi.fn(async () => undefined),
  browserReload: vi.fn(async () => undefined),
  browserStop: vi.fn(async () => undefined),
  browserFocus: vi.fn(async () => undefined),
  browserFocusHost: vi.fn(async () => undefined),
  browserSetBounds: vi.fn(async () => undefined),
  browserHideAll: vi.fn(async () => undefined),
  browserListDownloads: vi.fn(async () => [
    {
      id: 1,
      url: "https://example.com/report.pdf",
      fileName: "report.pdf",
      path: "C:/Users/test/Downloads/report.pdf",
      state: "finished",
      startedAt: 1,
      finishedAt: 2,
    },
  ]),
  browserOpenDownload: vi.fn(async () => undefined),
  browserRevealDownload: vi.fn(async () => undefined),
  browserClearDownloads: vi.fn(async () => []),
  browserCancelDownload: vi.fn(async () => undefined),
  browserHistoryList: vi.fn(async () => []),
  browserHistoryClear: vi.fn(async () => []),
  browserSessionLoad: vi.fn(async () => ({
    version: 1,
    tabs: [],
    activeIndex: 0,
    updatedAt: "",
  })),
  browserSessionSave: vi.fn(async () => ({
    version: 1,
    tabs: [],
    activeIndex: 0,
    updatedAt: "",
  })),
  browserOpenDevtools: vi.fn(async () => undefined),
  browserCloseDevtools: vi.fn(async () => undefined),
  browserSetZoom: vi.fn(async (_tabId: string, factor: number) => factor),
  browserSetMuted: vi.fn(async (_tabId: string, muted: boolean) => muted),
  browserSearchEngineGet: vi.fn(async () => "google"),
  browserSearchEngineSet: vi.fn(async (engine: string) => engine),
  browserFindInPage: vi.fn(async () => ({ count: 0, active: -1 })),
  browserFindClear: vi.fn(async () => undefined),
  subscribeBrowserEvents: vi.fn(async (handlers: typeof captured.handlers) => {
    captured.handlers = handlers;
    return () => {
      captured.handlers = null;
    };
  }),
}));

vi.mock("../../lib/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/navigation")>();
  return {
    ...actual,
    navListTargets: vi.fn(async () => []),
    navBrowserGroupsList: vi.fn(async () => []),
    navSaveTarget: vi.fn(),
    navUpdateTarget: vi.fn(),
    navWebsiteFavicon: vi.fn(async (url: string) => ({
      data_url: "data:image/png;base64,FAVICON",
      mime: "image/png",
      source_url: `${url.replace(/\/+$/, "")}/favicon.ico`,
      fetched_at: new Date().toISOString(),
      cached: false,
    })),
    navBookmarkSources: vi.fn(async () => [
      { browser: "chrome", label: "Chrome", profile: "Default", path: "C:/Users/test/Chrome/Bookmarks" },
    ]),
    navImportBookmarks: vi.fn(async () => ({
      total: 3,
      imported: 3,
      created: 2,
      existing: 1,
      groupsCreated: 1,
      skippedInvalid: 0,
      truncated: false,
    })),
  };
});

import * as bridge from "../../lib/browser";
import * as navBridge from "../../lib/navigation";
import { WorkbenchPageActiveContext } from "../../lib/windowHost";
import { registerOverlay, resetOverlayStack } from "../../lib/overlayStack";
import { __resetBrowserStoreForTests, useBrowserStore } from "./browserStore";
import { resetFaviconCacheForTests } from "../ui/websiteFaviconCache";
import BrowserPanel from "./BrowserPanel";
import { GOOGLE_APPS } from "./googleApps";

const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;

beforeEach(() => {
  vi.clearAllMocks();
  captured.handlers = null;
  __resetBrowserStoreForTests();
  resetFaviconCacheForTests();
  resetOverlayStack();
  vi.mocked(navBridge.navWebsiteFavicon).mockImplementation(async (url: string) => ({
    data_url: "data:image/png;base64,FAVICON",
    mime: "image/png",
    source_url: `${url.replace(/\/+$/, "")}/favicon.ico`,
    fetched_at: new Date().toISOString(),
    cached: false,
  }));
  HTMLElement.prototype.getBoundingClientRect = function fakeRect() {
    return {
      x: 40,
      y: 90,
      left: 40,
      top: 90,
      width: 900,
      height: 600,
      right: 940,
      bottom: 690,
      toJSON: () => ({}),
    } as DOMRect;
  };
});

afterEach(() => {
  cleanup();
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
});

function makeUrlTarget(overrides: Record<string, unknown> = {}) {
  return {
    id: "target-example",
    display_name: "Example Site",
    target_type: "url",
    app_key: "",
    exe_path: "",
    launch_args: "",
    working_dir: "",
    app_user_model_id: "",
    url: "https://example.com/",
    path: "",
    agent_source_id: "",
    agent_session_id: "",
    window_title_hint: "",
    icon: "",
    category: "",
    favorite: true,
    hidden: false,
    last_used_at: null,
    use_count: 0,
    created_at: "",
    updated_at: "",
    ...overrides,
  };
}

function renderPanel(active = true) {
  return render(
    <WorkbenchPageActiveContext.Provider value={active}>
      <BrowserPanel />
    </WorkbenchPageActiveContext.Provider>,
  );
}

describe("BrowserPanel", () => {
  it("首次可见显示空白起始页并订阅后端事件，不预先创建子 WebView", async () => {
    renderPanel();
    expect(
      await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开"),
    ).toBeTruthy();
    expect(bridge.browserSessionLoad).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    // 空白起始页只有一个输入框（工具栏地址栏），且自动聚焦
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    const addressInput = screen.getByLabelText("地址栏");
    await waitFor(() => expect(document.activeElement).toBe(addressInput));
    // 空白起始页不应创建 WebView
    expect(bridge.browserOpenTab).not.toHaveBeenCalled();
  });

  it("在起始页提交网址：规范化后按测量边界创建子 WebView", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://example.com" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://example.com/",
          active: true,
          bounds: { x: 40, y: 90, width: 900, height: 600 },
        }),
      ),
    );
  });

  it("后端 tab-updated 事件更新标签标题；new-tab-requested 追加并激活新标签", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://example.com" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const created = vi.mocked(bridge.browserOpenTab).mock.calls[0]![0];

    act(() => {
      captured.handlers!.onTabUpdated({
        tabId: created.tabId,
        title: "Example Domain",
        loading: false,
        canGoBack: true,
      });
    });
    expect(await screen.findAllByText("Example Domain")).toBeTruthy();

    act(() => {
      captured.handlers!.onNewTabRequested({ url: "https://second.example/", sourceTabId: created.tabId });
    });
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
  });

  it("新建标签页聚焦地址栏；双击标签栏空白处也能新建", async () => {
    const { container } = renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("地址栏")));

    fireEvent.click(screen.getByRole("button", { name: "新建标签页" }));
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("地址栏")));

    const fill = container.querySelector(".browser-tabstrip-fill");
    expect(fill).toBeTruthy();
    fireEvent.doubleClick(fill!);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));
    // 标签栏使用 roving tabindex：仅活动标签及它的关闭按钮进入 Tab 顺序
    expect(screen.getAllByRole("tab").map((tab) => tab.tabIndex)).toEqual([-1, -1, 0]);
    expect(
      screen.getAllByRole("button", { name: /^关闭「/ }).map((btn) => btn.tabIndex),
    ).toEqual([-1, -1, 0]);
  });

  it("全局弹层出现时隐藏原生子 WebView，关闭后重新同步", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    vi.mocked(bridge.browserHideAll).mockClear();

    let release: (() => void) | null = null;
    act(() => {
      release = registerOverlay({ kind: "menu", onEscape: () => undefined });
    });
    await waitFor(() => expect(bridge.browserHideAll).toHaveBeenCalledWith(false));

    vi.mocked(bridge.browserHideAll).mockClear();
    act(() => release?.());
    // 恢复可见：空白起始页仍保持隐藏原生视图（再次调用 hideAll，并请求挂起后台标签）
    await waitFor(() => expect(bridge.browserHideAll).toHaveBeenCalledWith(true));
  });

  it("页面不可见（切到其他模块）时隐藏全部原生子 WebView", async () => {
    const { rerender } = renderPanel(true);
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    vi.mocked(bridge.browserHideAll).mockClear();
    rerender(
      <WorkbenchPageActiveContext.Provider value={false}>
        <BrowserPanel />
      </WorkbenchPageActiveContext.Provider>,
    );
    await waitFor(() => expect(bridge.browserHideAll).toHaveBeenCalledWith(true));
  });

  it("下载按钮打开侧栏并显示下载记录与状态", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(await screen.findByText("下载记录")).toBeTruthy();
    expect(await screen.findByText("report.pdf")).toBeTruthy();
    expect(screen.getByText("已完成")).toBeTruthy();
    // 打开文件 / 在文件夹中显示按钮可点击
    fireEvent.click(screen.getByRole("button", { name: "打开文件" }));
    await waitFor(() =>
      expect(bridge.browserOpenDownload).toHaveBeenCalledWith("C:/Users/test/Downloads/report.pdf"),
    );
  });

  it("地址栏无效输入（javascript: 被后端拒绝）显示错误提示条且不导航", async () => {
    renderPanel();
    const addressInput = await screen.findByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "javascript:alert(1)" } });
    fireEvent.submit(addressInput.closest("form")!);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(bridge.browserOpenTab).not.toHaveBeenCalled();
  });

  it("新标签页展示常用网站快捷入口，点击后在当前标签打开", async () => {
    vi.mocked(navBridge.navListTargets).mockResolvedValueOnce([
      makeUrlTarget() as never,
    ]);
    const { container } = renderPanel();
    const shortcut = await screen.findByRole("button", { name: "打开「Example Site」" });
    expect(shortcut).toBeTruthy();
    expect(screen.getByText("常用网站")).toBeTruthy();
    // 图标位显示站点真实 favicon，而不是通用地球占位
    await waitFor(() =>
      expect(shortcut.querySelector("img.website-favicon")?.getAttribute("src")).toBe(
        "data:image/png;base64,FAVICON",
      ),
    );
    expect(container.querySelector(".browser-newtab-shortcut-icon svg")).toBeNull();
    fireEvent.click(shortcut);
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://example.com/" }),
      ),
    );
  });

  it("起始页居中搜索框与地址栏并存：回车导航当前空白标签，Esc 清空输入", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    const addressInput = screen.getByLabelText("地址栏");
    const centerSearch = screen.getByRole("searchbox", { name: "新标签页搜索框" });
    expect(centerSearch).toBeTruthy();
    // 两处入口并存，但只有地址栏是 combobox（建议列表只挂在地址栏）
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    // 默认焦点仍在地址栏，居中搜索框不抢焦点
    await waitFor(() => expect(document.activeElement).toBe(addressInput));

    fireEvent.change(centerSearch, { target: { value: "https://example.com" } });
    fireEvent.keyDown(centerSearch, { key: "Escape" });
    expect((centerSearch as HTMLInputElement).value).toBe("");

    fireEvent.change(centerSearch, { target: { value: "https://example.com" } });
    fireEvent.submit(centerSearch.closest("form")!);
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://example.com/" }),
      ),
    );
    // 复用当前空白标签，不新增标签
    expect(useBrowserStore.getState().tabs).toHaveLength(1);
  });

  it("书签菜单卡片：图标 + 站名，收藏网址只出现一次（不再同时落在未分组）", async () => {
    vi.mocked(navBridge.navListTargets).mockResolvedValueOnce([
      makeUrlTarget() as never,
    ]);
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    fireEvent.click(screen.getByRole("button", { name: "书签" }));
    const menu = await screen.findByRole("menu", { name: "书签与网址分组" });
    await waitFor(() =>
      expect(menu.querySelectorAll(".browser-bookmark-card")).toHaveLength(1),
    );
    const card = menu.querySelector(".browser-bookmark-card")!;
    expect(card.querySelector(".browser-bookmark-card-name")?.textContent).toBe("Example Site");
    expect(card.querySelector(".browser-bookmark-card-icon .website-favicon")).toBeTruthy();
    expect(menu.textContent).not.toContain("未分组");
  });

  it("书签菜单可导入 Chrome/Edge 本地书签并显示导入结果", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    fireEvent.click(screen.getByRole("button", { name: "书签" }));
    const menu = await screen.findByRole("menu", { name: "书签与网址分组" });
    expect(await within(menu).findByText("导入浏览器书签")).toBeTruthy();
    const item = await within(menu).findByRole("menuitem", { name: "从 Chrome（Default）导入" });
    fireEvent.click(item);
    await waitFor(() =>
      expect(navBridge.navImportBookmarks).toHaveBeenCalledWith(
        "C:/Users/test/Chrome/Bookmarks",
        true,
      ),
    );
    // 导入结果直接显示在菜单里，并刷新网址库（书签/分组随即可见）
    expect(
      await within(menu).findByText("已导入 3 个网址（新增 2、已存在 1），新建 1 个分区"),
    ).toBeTruthy();
    await waitFor(() => expect(navBridge.navListTargets).toHaveBeenCalledTimes(2));
  });

  it("地址栏输入弹出建议，方向键+回车选择书签建议打开", async () => {
    vi.mocked(navBridge.navListTargets).mockResolvedValueOnce([
      makeUrlTarget() as never,
    ]);
    renderPanel();
    const addressInput = await screen.findByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "example" } });
    const listbox = await screen.findByRole("listbox", { name: "地址栏建议" });
    expect(listbox).toBeTruthy();
    expect(screen.getByRole("option", { name: /搜索「example」/ })).toBeTruthy();
    const bookmarkOption = screen.getByRole("option", { name: /Example Site/ });
    expect(bookmarkOption).toBeTruthy();

    fireEvent.keyDown(addressInput, { key: "ArrowDown" });
    fireEvent.keyDown(addressInput, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /Example Site/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(addressInput, { key: "Enter" });
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://example.com/" }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("listbox", { name: "地址栏建议" })).toBeNull(),
    );
  });

  it("已有页面输入时建议弹层隐藏原生视图，Esc 关闭后保持地址栏焦点", async () => {
    renderPanel();
    const addressInput = await screen.findByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://example.com" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    await waitFor(() => expect(useBrowserStore.getState().tabs[0]!.hasWebview).toBe(true));
    const tabId = useBrowserStore.getState().activeId!;
    vi.mocked(bridge.browserHideAll).mockClear();
    vi.mocked(bridge.browserActivateTab).mockClear();
    vi.mocked(bridge.browserFocus).mockClear();

    addressInput.focus();
    fireEvent.change(addressInput, { target: { value: "second" } });
    await waitFor(() => expect(bridge.browserHideAll).toHaveBeenCalled());
    fireEvent.keyDown(addressInput, { key: "Escape" });
    await waitFor(() => expect(bridge.browserActivateTab).toHaveBeenCalledWith(tabId, expect.any(Object)));
    expect(document.activeElement).toBe(addressInput);
    expect(bridge.browserFocus).not.toHaveBeenCalledWith(tabId);
  });

  it("缩放菜单显示百分比并放大；标签右键菜单提供操作项", async () => {
    renderPanel();
    const addressInput = await screen.findByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://example.com" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const tabId = vi.mocked(bridge.browserOpenTab).mock.calls[0]![0].tabId;
    await waitFor(() => expect(useBrowserStore.getState().tabs[0]!.hasWebview).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "缩放 100%" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "放大" }));
    await waitFor(() => expect(bridge.browserSetZoom).toHaveBeenCalledWith(tabId, 1.1));
    expect(screen.getByRole("button", { name: "缩放 110%" })).toBeTruthy();

    fireEvent.contextMenu(screen.getByRole("tab"));
    expect(screen.getByRole("menu", { name: "标签页操作" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "重新加载" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "复制网址" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "关闭其他标签" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "关闭右侧标签" })).toBeTruthy();
  });

  it("历史记录菜单显示访问记录，点击打开、后端推送更新列表并可清空", async () => {
    const entries = [
      {
        url: "https://history.example/",
        title: "Example History",
        visitedAt: "2026-12-18T04:00:00Z",
      },
    ];
    vi.mocked(bridge.browserHistoryList).mockResolvedValue(entries);
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "历史记录" }));
    expect(await screen.findByRole("menu", { name: "浏览历史" })).toBeTruthy();
    const item = await screen.findByRole("menuitem", { name: "打开历史记录「Example History」" });
    expect(screen.getByText("Example History")).toBeTruthy();
    fireEvent.click(item);
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://history.example/" }),
      ),
    );
    expect(screen.queryByRole("menu", { name: "浏览历史" })).toBeNull();

    act(() => {
      captured.handlers!.onHistoryChanged([
        { url: "https://pushed.example/", title: "Pushed Entry", visitedAt: "2026-12-18T05:00:00Z" },
      ]);
    });
    expect(useBrowserStore.getState().history[0]!.title).toBe("Pushed Entry");

    fireEvent.click(screen.getByRole("button", { name: "历史记录" }));
    const clearButton = await screen.findByRole("button", { name: "清空历史记录" });
    vi.mocked(bridge.browserHistoryClear).mockResolvedValue([]);
    fireEvent.click(clearButton);
    await waitFor(() => expect(bridge.browserHistoryClear).toHaveBeenCalled());
    expect(await screen.findByText("暂无历史记录")).toBeTruthy();
  });

  it("标签栏：图标服务不可用时回退到后端推送的站点图标，收到 null 后回退占位图标", async () => {
    vi.mocked(navBridge.navWebsiteFavicon).mockRejectedValueOnce(new Error("图标服务暂不可用"));
    renderPanel();
    const addressInput = await screen.findByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://example.com" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    const tabId = useBrowserStore.getState().activeId!;
    expect(document.querySelector(".browser-tab-favicon")).toBeNull();

    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, loading: false, favicon: dataUrl });
    });
    const icon = document.querySelector<HTMLImageElement>(".browser-tab-favicon");
    expect(icon).not.toBeNull();
    expect(icon!.getAttribute("src")).toBe(dataUrl);

    act(() => {
      captured.handlers!.onTabUpdated({ tabId, favicon: null });
    });
    expect(document.querySelector(".browser-tab-favicon")).toBeNull();
  });

  it("未点击的后台恢复标签也会主动加载站点图标，并优先于子 WebView 推送的图标", async () => {
    vi.mocked(bridge.browserSessionLoad).mockResolvedValueOnce({
      version: 1,
      tabs: [
        { url: "https://chatgpt.com/", title: "ChatGPT", zoom: 1 },
        { url: "https://mail.qq.com/", title: "QQ邮箱", zoom: 1 },
      ],
      activeIndex: 0,
      updatedAt: "",
    });
    vi.mocked(navBridge.navWebsiteFavicon).mockImplementation(async (url: string) => ({
      data_url: url.includes("mail.qq.com")
        ? "data:image/png;base64,QQICON"
        : "data:image/png;base64,GPTICON",
      mime: "image/png",
      source_url: `${url.replace(/\/+$/, "")}/favicon.ico`,
      fetched_at: new Date().toISOString(),
      cached: false,
    }));

    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    const chatGptId = useBrowserStore.getState().activeId!;
    const qqId = useBrowserStore.getState().tabs[1]!.id;
    // 后台恢复标签会被预热（预建隐藏子 WebView），与活动标签一样在加载完成前显示 spinner
    await waitFor(() => expect(useBrowserStore.getState().tabs[1]!.hasWebview).toBe(true));
    act(() => {
      captured.handlers!.onTabUpdated({ tabId: chatGptId, loading: false });
      captured.handlers!.onTabUpdated({ tabId: qqId, loading: false });
    });
    await waitFor(() => {
      const icons = Array.from(
        document.querySelectorAll<HTMLImageElement>(".browser-tab-favicon"),
      );
      expect(icons).toHaveLength(2);
    });

    const [chatGptTab, qqTab] = screen.getAllByRole("tab");
    expect(chatGptTab!.querySelector(".browser-tab-favicon")?.getAttribute("src")).toBe(
      "data:image/png;base64,GPTICON",
    );
    // 后台 QQ 邮箱标签未点击，同样通过全局图标服务拿到图标
    expect(qqTab!.querySelector(".browser-tab-favicon")?.getAttribute("src")).toBe(
      "data:image/png;base64,QQICON",
    );
    // 后台预热：QQ 邮箱标签未点击也以隐藏方式预建（active: false），但不会把原生视图切到它上面
    expect(bridge.browserOpenTab).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://mail.qq.com/", active: false }),
    );
    expect(bridge.browserActivateTab).not.toHaveBeenCalledWith(qqId, expect.anything());

    // 子 WebView 推送的白色变体图标不能盖掉全局图标服务返回的可见栅格图标
    act(() => {
      captured.handlers!.onTabUpdated({
        tabId: chatGptId,
        loading: false,
        favicon: "data:image/png;base64,WHITEICON",
      });
    });
    await waitFor(() =>
      expect(useBrowserStore.getState().tabs[0]!.favicon).toBe(
        "data:image/png;base64,WHITEICON",
      ),
    );
    expect(chatGptTab!.querySelector(".browser-tab-favicon")?.getAttribute("src")).toBe(
      "data:image/png;base64,GPTICON",
    );
  });

  it("页面加载完成但空白时显示提示条，可重新加载或关闭提示", async () => {
    renderPanel();
    const addressInput = await screen.findByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://blank.example/" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    await waitFor(() => expect(useBrowserStore.getState().tabs[0]!.hasWebview).toBe(true));
    const tabId = useBrowserStore.getState().activeId!;
    // 先模拟页面加载完成，空白探测只在非加载态生效
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, loading: false });
    });
    expect(screen.queryByRole("status")).toBeNull();

    act(() => {
      captured.handlers!.onPageBlank({
        tabId,
        url: "https://blank.example/",
        blank: true,
      });
    });
    const hint = await screen.findByRole("status");
    expect(hint.textContent).toContain("页面已加载完成，但没有显示任何内容");

    fireEvent.click(within(hint).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(bridge.browserReload).toHaveBeenCalledWith(tabId));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    // 重新加载完成后再次探测为空白
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, loading: false });
      captured.handlers!.onPageBlank({
        tabId,
        url: "https://blank.example/",
        blank: true,
      });
    });
    const hintAgain = await screen.findByRole("status");
    fireEvent.click(within(hintAgain).getByRole("button", { name: "关闭提示" }));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(useBrowserStore.getState().tabs[0]!.blank).toBe(false);
  });

  it("快捷键：子 WebView 事件与宿主 keydown 共用分发（新建/切换/关闭/聚焦地址栏）", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("地址栏")));
    const first = useBrowserStore.getState().activeId!;

    // 子 WebView 聚焦路径：browser://shortcut-requested 新建标签
    act(() => {
      captured.handlers!.onShortcutRequested({ action: "new-tab", tabId: first });
    });
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    const second = useBrowserStore.getState().activeId!;
    expect(second).not.toBe(first);

    // 宿主 keydown 路径：Ctrl+1 切回第一个、Ctrl+Tab 下一个
    fireEvent.keyDown(window, { key: "1", ctrlKey: true });
    expect(useBrowserStore.getState().activeId).toBe(first);
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    expect(useBrowserStore.getState().activeId).toBe(second);

    // Ctrl+L：请求宿主聚焦并全选地址栏
    const addressInput = screen.getByLabelText("地址栏");
    act(() => {
      (addressInput as HTMLInputElement).blur();
    });
    fireEvent.keyDown(window, { key: "l", ctrlKey: true });
    await waitFor(() => expect(bridge.browserFocusHost).toHaveBeenCalled());
    await waitFor(() => expect(document.activeElement).toBe(addressInput));

    // Ctrl+W：关闭当前活动标签
    vi.mocked(bridge.browserCloseTab).mockClear();
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    expect(bridge.browserCloseTab).toHaveBeenCalledWith(second);
  });

  it("页面内右键菜单事件：经 store 分发打开查找条并在新标签打开链接", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://example.com/" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const tabId = useBrowserStore.getState().activeId!;

    act(() => {
      captured.handlers!.onContextMenuAction({ tabId, action: "find" });
    });
    expect(await screen.findByLabelText("在页面中查找")).toBeTruthy();

    act(() => {
      captured.handlers!.onContextMenuAction({
        tabId,
        action: "open-link-new-tab",
        url: "https://example.com/link",
      });
    });
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    expect(useBrowserStore.getState().tabs[1]!.url).toBe("https://example.com/link");
  });

  it("快捷键：Esc 仅加载中停止；全局弹层打开时不抢键", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://example.com" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const tabId = useBrowserStore.getState().activeId!;
    vi.mocked(bridge.browserStop).mockClear();

    // 加载中 Esc → browserStop
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(bridge.browserStop).toHaveBeenCalledWith(tabId));

    // 加载完成后 Esc 不再调用
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, loading: false });
    });
    vi.mocked(bridge.browserStop).mockClear();
    fireEvent.keyDown(window, { key: "Escape" });
    await Promise.resolve();
    expect(bridge.browserStop).not.toHaveBeenCalled();

    // 全局弹层打开时不响应浏览器快捷键
    let release: (() => void) | null = null;
    act(() => {
      release = registerOverlay({ kind: "menu", onEscape: () => undefined });
    });
    await waitFor(() => expect(bridge.browserHideAll).toHaveBeenCalledWith(false));
    const beforeTabs = useBrowserStore.getState().tabs.length;
    fireEvent.keyDown(window, { key: "t", ctrlKey: true });
    await Promise.resolve();
    expect(useBrowserStore.getState().tabs.length).toBe(beforeTabs);
    act(() => release?.());
  });

  it("页面内查找：Ctrl+F 显示查找条并聚焦输入框；输入即查显示计数；Enter/Shift+Enter 切换；无结果与 Esc 关闭", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://example.com" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const tabId = useBrowserStore.getState().activeId!;
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, loading: false });
    });

    // Ctrl+F → 查找条出现；先把焦点交还宿主主 WebView，再聚焦并全选查找输入框
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 5, active: 0 });
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const input = await screen.findByLabelText("在页面中查找");
    expect(document.querySelector(".browser-find-bar")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(bridge.browserFocusHost).toHaveBeenCalled();

    // 输入即查：new 扫描并显示 1/5
    fireEvent.change(input, { target: { value: "needle" } });
    expect(await screen.findByText("1/5")).toBeTruthy();
    expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(tabId, "needle", "new");

    // Enter = 下一个，Shift+Enter = 上一个
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 5, active: 1 });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("2/5")).toBeTruthy();
    expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(tabId, "needle", "next");
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 5, active: 0 });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(await screen.findByText("1/5")).toBeTruthy();
    expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(tabId, "needle", "prev");

    // 无结果：显示「无结果」，上一个/下一个按钮禁用
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 0, active: -1 });
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(await screen.findByText("无结果")).toBeTruthy();
    expect((screen.getByRole("button", { name: "上一个" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole("button", { name: "下一个" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    // 再次 Ctrl+F：保持打开并全选当前查询文本，同时重搜刷新计数
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 5, active: 0 });
    vi.mocked(bridge.browserFindInPage).mockClear();
    fireEvent.change(input, { target: { value: "needle" } });
    expect(await screen.findByText("1/5")).toBeTruthy();
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 5, active: 0 });
    fireEvent.keyDown(input, { key: "f", ctrlKey: true });
    await waitFor(() => {
      const el = input as HTMLInputElement;
      expect(document.activeElement).toBe(el);
      expect(el.selectionStart).toBe(0);
      expect(el.selectionEnd).toBe("needle".length);
    });
    await waitFor(() =>
      expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(tabId, "needle", "new"),
    );

    // 查找条内 Esc：关闭查找条、清除高亮、焦点还给页面
    vi.mocked(bridge.browserFindClear).mockClear();
    vi.mocked(bridge.browserFocus).mockClear();
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("在页面中查找")).toBeNull());
    expect(bridge.browserFindClear).toHaveBeenCalledWith(tabId);
    await waitFor(() => expect(bridge.browserFocus).toHaveBeenCalledWith(tabId));
  });

  it("页面内查找：空白起始页忽略 Ctrl+F；Ctrl+G 切换；页面焦点 Esc 优先关闭查找条而非停止加载", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    // 空白起始页没有子 WebView：Ctrl+F 忽略
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    await Promise.resolve();
    expect(screen.queryByLabelText("在页面中查找")).toBeNull();
    expect(useBrowserStore.getState().findOpen).toBe(false);

    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://example.com" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const tabId = useBrowserStore.getState().activeId!;
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, loading: false });
    });

    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 3, active: 0 });
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const input = await screen.findByLabelText("在页面中查找");
    fireEvent.change(input, { target: { value: "needle" } });
    expect(await screen.findByText("1/3")).toBeTruthy();

    // Ctrl+G / Ctrl+Shift+G：输入框聚焦时同样生效（可编辑控件放行查找家族）
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 3, active: 1 });
    fireEvent.keyDown(input, { key: "g", ctrlKey: true });
    expect(await screen.findByText("2/3")).toBeTruthy();
    expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(tabId, "needle", "next");
    vi.mocked(bridge.browserFindInPage).mockResolvedValueOnce({ count: 3, active: 0 });
    fireEvent.keyDown(input, { key: "g", ctrlKey: true, shiftKey: true });
    expect(await screen.findByText("1/3")).toBeTruthy();
    expect(bridge.browserFindInPage).toHaveBeenLastCalledWith(tabId, "needle", "prev");

    // 页面加载中、查找条打开、焦点不在输入框（窗口级 keydown）按 Esc：关闭查找条、不停止加载
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, loading: true });
    });
    vi.mocked(bridge.browserStop).mockClear();
    vi.mocked(bridge.browserFocus).mockClear();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("在页面中查找")).toBeNull());
    expect(bridge.browserStop).not.toHaveBeenCalled();
    await waitFor(() => expect(bridge.browserFocus).toHaveBeenCalledWith(tabId));
  });

  it("下载进行中显示进度条与取消按钮，事件更新进度，点击取消调用取消命令", async () => {
    const active = {
      id: 7,
      url: "https://example.com/big.bin",
      fileName: "big.bin",
      path: "C:/Users/test/Downloads/big.bin",
      state: "requested" as const,
      startedAt: 1,
      finishedAt: null,
      receivedBytes: 512 * 1024,
      totalBytes: 2 * 1024 * 1024,
    };
    vi.mocked(bridge.browserListDownloads).mockResolvedValue([active]);
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(await screen.findByText("big.bin")).toBeTruthy();
    expect(screen.getByText("下载中")).toBeTruthy();

    const bar = screen.getByRole("progressbar", { name: "下载进度" });
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe(String(2 * 1024 * 1024));
    expect(bar.getAttribute("aria-valuenow")).toBe(String(512 * 1024));
    expect(screen.getByText("25% · 512.0 KB / 2.0 MB")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "打开文件" })).toBeNull();

    // 进度事件更新：百分比与 aria-valuenow 同步刷新
    act(() => {
      captured.handlers!.onDownloadsChanged([{ ...active, receivedBytes: 1024 * 1024 }]);
    });
    await waitFor(() =>
      expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
        String(1024 * 1024),
      ),
    );
    expect(screen.getByText("50% · 1.0 MB / 2.0 MB")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "取消下载" }));
    await waitFor(() => expect(bridge.browserCancelDownload).toHaveBeenCalledWith(7));
  });

  it("下载总量未知时显示不确定进度条与已下载字节", async () => {
    vi.mocked(bridge.browserListDownloads).mockResolvedValue([
      {
        id: 8,
        url: "https://example.com/chunked.bin",
        fileName: "chunked.bin",
        path: "C:/Users/test/Downloads/chunked.bin",
        state: "requested",
        startedAt: 1,
        finishedAt: null,
        receivedBytes: 300 * 1024,
        totalBytes: 0,
      },
    ]);
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(await screen.findByText("chunked.bin")).toBeTruthy();

    const bar = screen.getByRole("progressbar", { name: "下载进度" });
    expect(bar.className).toContain("is-indeterminate");
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(bar.getAttribute("aria-valuemax")).toBeNull();
    expect(screen.getByText("已下载 300.0 KB")).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消下载" })).toBeTruthy();
  });

  it("已取消与失败记录显示对应状态与原因，不显示进度条与取消按钮；已完成仍可打开/定位", async () => {
    vi.mocked(bridge.browserListDownloads).mockResolvedValue([
      {
        id: 11,
        url: "https://example.com/canceled.bin",
        fileName: "canceled.bin",
        path: "C:/Users/test/Downloads/canceled.bin",
        state: "canceled",
        startedAt: 1,
        finishedAt: 3,
        receivedBytes: 64,
        totalBytes: 128,
        interruptReason: "userCanceled",
      },
      {
        id: 12,
        url: "https://example.com/failed.bin",
        fileName: "failed.bin",
        path: "C:/Users/test/Downloads/failed.bin",
        state: "failed",
        startedAt: 2,
        finishedAt: 4,
        receivedBytes: 0,
        totalBytes: 128,
        interruptReason: "network",
      },
      {
        id: 13,
        url: "https://example.com/done.bin",
        fileName: "done.bin",
        path: "C:/Users/test/Downloads/done.bin",
        state: "finished",
        startedAt: 3,
        finishedAt: 5,
        receivedBytes: 100,
        totalBytes: 100,
        interruptReason: null,
      },
    ]);
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(await screen.findByText("canceled.bin")).toBeTruthy();
    expect(screen.getByText("已取消")).toBeTruthy();
    expect(screen.getByText("网络错误")).toBeTruthy();
    expect(screen.getByText("已完成")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("button", { name: "取消下载" })).toBeNull();

    const canceledItem = screen.getByText("canceled.bin").closest("li")!;
    expect(within(canceledItem).queryByRole("button")).toBeNull();
    const failedItem = screen.getByText("failed.bin").closest("li")!;
    expect(within(failedItem).queryByRole("button")).toBeNull();
    expect(screen.getAllByRole("button", { name: "打开文件" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "在文件夹中显示" })).toHaveLength(1);
  });

  it("重新打开已关闭标签：宿主 Ctrl+W 关闭后 Ctrl+Shift+T 恢复并重建子 WebView", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://reopen.example/path" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const oldTabId = useBrowserStore.getState().activeId!;
    act(() => {
      captured.handlers!.onTabUpdated({ tabId: oldTabId, loading: false, title: "Reopen Page" });
    });
    expect(await screen.findByRole("tab", { name: /Reopen Page/ })).toBeTruthy();

    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    await waitFor(() => {
      const state = useBrowserStore.getState();
      expect(state.tabs).toHaveLength(1);
      expect(state.tabs[0]!.url).toBeNull();
      expect(state.closedTabs).toHaveLength(1);
    });

    vi.mocked(bridge.browserOpenTab).mockClear();
    fireEvent.keyDown(window, { key: "t", ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      const state = useBrowserStore.getState();
      expect(state.tabs).toHaveLength(1);
      expect(state.tabs[0]!.url).toBe("https://reopen.example/path");
      expect(state.closedTabs).toHaveLength(0);
      expect(state.tabs[0]!.id).not.toBe(oldTabId);
    });
    const restoredId = useBrowserStore.getState().activeId!;
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({
          tabId: restoredId,
          url: "https://reopen.example/path",
          active: true,
        }),
      ),
    );
    expect(await screen.findByRole("tab", { name: /Reopen Page/ })).toBeTruthy();
  });

  it("重新打开已关闭标签：右键菜单入口有记录时可用，子 WebView 事件路径可恢复", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    // 初始无关闭记录：菜单项禁用
    fireEvent.contextMenu(screen.getByRole("tab"));
    expect(
      (screen.getByRole("menuitem", { name: "重新打开关闭的标签" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("menu", { name: "标签页操作" })).toBeNull());

    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://menu.example/" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const pageId = useBrowserStore.getState().activeId!;
    act(() => {
      captured.handlers!.onTabUpdated({ tabId: pageId, loading: false, title: "Menu Page" });
    });
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    await waitFor(() => expect(useBrowserStore.getState().closedTabs).toHaveLength(1));

    // 关闭后只剩空白页：右键该标签 → 菜单项可用 → 点击恢复
    fireEvent.contextMenu(screen.getByRole("tab"));
    const reopenItem = screen.getByRole("menuitem", {
      name: "重新打开关闭的标签",
    }) as HTMLButtonElement;
    expect(reopenItem.disabled).toBe(false);
    vi.mocked(bridge.browserOpenTab).mockClear();
    fireEvent.click(reopenItem);
    await waitFor(() => {
      const state = useBrowserStore.getState();
      expect(state.tabs).toHaveLength(1);
      expect(state.tabs[0]!.url).toBe("https://menu.example/");
      expect(state.closedTabs).toHaveLength(0);
    });
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://menu.example/", active: true }),
      ),
    );
    expect(screen.queryByRole("menu", { name: "标签页操作" })).toBeNull();

    // 再次关闭，走子 WebView 事件路径
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    await waitFor(() => expect(useBrowserStore.getState().tabs[0]!.url).toBeNull());
    const blankId = useBrowserStore.getState().activeId!;
    vi.mocked(bridge.browserOpenTab).mockClear();
    act(() => {
      captured.handlers!.onShortcutRequested({ action: "reopen-tab", tabId: blankId });
    });
    await waitFor(() => {
      const state = useBrowserStore.getState();
      expect(state.tabs).toHaveLength(1);
      expect(state.tabs[0]!.url).toBe("https://menu.example/");
    });
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://menu.example/", active: true }),
      ),
    );
  });

  it("标签音频状态：播放时显示喇叭按钮，点击切换静音；事件推送与播放结束正确显隐", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://audio.example/a" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const tabId = useBrowserStore.getState().activeId!;
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, loading: false, title: "Audio A" });
    });
    expect(await screen.findByRole("tab", { name: /Audio A/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "静音「Audio A」" })).toBeNull();

    // 后端推送正在播放音频 → 图标位变为未静音喇叭按钮
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, playingAudio: true });
    });
    const muteButton = await screen.findByRole("button", { name: "静音「Audio A」" });
    expect(muteButton.classList.contains("browser-tab-audio")).toBe(true);
    expect(muteButton.classList.contains("is-muted")).toBe(false);
    expect(muteButton.getAttribute("tabindex")).toBe("0");

    // 点击喇叭：调用后端并切换为已静音按钮（标签保持激活）
    vi.mocked(bridge.browserSetMuted).mockClear();
    fireEvent.click(muteButton);
    await waitFor(() => expect(useBrowserStore.getState().tabs[0]!.muted).toBe(true));
    expect(bridge.browserSetMuted).toHaveBeenCalledWith(tabId, true);
    const unmuteButton = await screen.findByRole("button", { name: "取消静音「Audio A」" });
    expect(unmuteButton.classList.contains("is-muted")).toBe(true);
    expect(useBrowserStore.getState().activeId).toBe(tabId);

    // 取消静音后播放结束：恢复普通图标，音频按钮消失
    vi.mocked(bridge.browserSetMuted).mockClear();
    fireEvent.click(unmuteButton);
    await waitFor(() => expect(useBrowserStore.getState().tabs[0]!.muted).toBe(false));
    expect(bridge.browserSetMuted).toHaveBeenCalledWith(tabId, false);
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, playingAudio: false });
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "静音「Audio A」" })).toBeNull(),
    );

    // 静音状态不依赖是否在播放：只收到 muted=true 也显示带斜杠喇叭
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, muted: true });
    });
    expect(await screen.findByRole("button", { name: "取消静音「Audio A」" })).toBeTruthy();
  });

  it("后台标签喇叭按钮只切静音不激活标签；右键菜单切换静音/取消静音", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://audio.example/a" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const firstId = useBrowserStore.getState().activeId!;
    act(() => {
      captured.handlers!.onTabUpdated({
        tabId: firstId,
        loading: false,
        title: "Audio A",
        playingAudio: true,
      });
    });
    expect(await screen.findByRole("tab", { name: /Audio A/ })).toBeTruthy();

    // 新建第二个标签并打开另一页，成为当前活动标签
    fireEvent.keyDown(window, { key: "t", ctrlKey: true });
    const secondInput = screen.getByLabelText("地址栏");
    fireEvent.change(secondInput, { target: { value: "https://audio.example/b" } });
    fireEvent.submit(secondInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalledTimes(2));
    const secondId = useBrowserStore.getState().activeId!;
    expect(secondId).not.toBe(firstId);
    act(() => {
      captured.handlers!.onTabUpdated({ tabId: secondId, loading: false, title: "Audio B" });
    });
    expect(await screen.findByRole("tab", { name: /Audio B/ })).toBeTruthy();

    // 点击后台标签喇叭：只静音该标签，不切换活动标签
    vi.mocked(bridge.browserSetMuted).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "静音「Audio A」" }));
    await waitFor(() => {
      const tab = useBrowserStore.getState().tabs.find((item) => item.id === firstId)!;
      expect(tab.muted).toBe(true);
    });
    expect(bridge.browserSetMuted).toHaveBeenCalledWith(firstId, true);
    expect(useBrowserStore.getState().activeId).toBe(secondId);
    expect(screen.getByRole("button", { name: "取消静音「Audio A」" })).toBeTruthy();

    // 右键后台标签菜单：已静音显示「取消静音」，点击恢复且不切标签
    fireEvent.contextMenu(screen.getByRole("tab", { name: /Audio A/ }));
    const unmuteItem = screen.getByRole("menuitem", { name: "取消静音" }) as HTMLButtonElement;
    expect(unmuteItem.disabled).toBe(false);
    fireEvent.click(unmuteItem);
    await waitFor(() => {
      const tab = useBrowserStore.getState().tabs.find((item) => item.id === firstId)!;
      expect(tab.muted).toBe(false);
    });
    expect(useBrowserStore.getState().activeId).toBe(secondId);
    expect(screen.queryByRole("menu", { name: "标签页操作" })).toBeNull();
  });

  it("标签右键菜单：空白起始页静音项禁用；网页标签显示静音项并可点击切换", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    fireEvent.contextMenu(screen.getByRole("tab"));
    const blankItem = screen.getByRole("menuitem", { name: "静音标签页" }) as HTMLButtonElement;
    expect(blankItem.disabled).toBe(true);
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("menu", { name: "标签页操作" })).toBeNull());

    const addressInput = screen.getByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "https://menu-audio.example/" } });
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserOpenTab).toHaveBeenCalled());
    const tabId = useBrowserStore.getState().activeId!;
    act(() => {
      captured.handlers!.onTabUpdated({ tabId, loading: false, title: "Menu Audio" });
    });
    expect(await screen.findByRole("tab", { name: /Menu Audio/ })).toBeTruthy();

    fireEvent.contextMenu(screen.getByRole("tab"));
    const muteItem = screen.getByRole("menuitem", { name: "静音标签页" }) as HTMLButtonElement;
    expect(muteItem.disabled).toBe(false);
    vi.mocked(bridge.browserSetMuted).mockClear();
    fireEvent.click(muteItem);
    await waitFor(() => expect(useBrowserStore.getState().tabs[0]!.muted).toBe(true));
    expect(bridge.browserSetMuted).toHaveBeenCalledWith(tabId, true);
    expect(screen.queryByRole("menu", { name: "标签页操作" })).toBeNull();

    fireEvent.contextMenu(screen.getByRole("tab"));
    const unmuteItem = screen.getByRole("menuitem", { name: "取消静音" }) as HTMLButtonElement;
    expect(unmuteItem.disabled).toBe(false);
    fireEvent.click(unmuteItem);
    await waitFor(() => expect(useBrowserStore.getState().tabs[0]!.muted).toBe(false));
    expect(bridge.browserSetMuted).toHaveBeenLastCalledWith(tabId, false);
  });

  it("搜索引擎默认 Google：触发器与菜单 4 项、Google 选中；Esc 与外部点击关闭菜单", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    const trigger = await screen.findByRole("button", { name: "搜索引擎：Google" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu", { name: "搜索引擎" });
    expect(menu).toBeTruthy();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(4);
    expect(screen.getByRole("menuitemradio", { name: "Google" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: "Bing" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(screen.getByRole("menuitemradio", { name: "百度" })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "DuckDuckGo" })).toBeTruthy();

    // Esc 经 overlayStack 关闭
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "搜索引擎" })).toBeNull());

    // 外部 pointerdown 关闭
    fireEvent.click(trigger);
    expect(await screen.findByRole("menu", { name: "搜索引擎" })).toBeTruthy();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("menu", { name: "搜索引擎" })).toBeNull());
  });

  it("切换搜索引擎为 Bing：菜单关闭、触发器/起始页提示/建议副标题同步，查询按 Bing 解析", async () => {
    renderPanel();
    const addressInput = await screen.findByLabelText("地址栏");
    const trigger = await screen.findByRole("button", { name: "搜索引擎：Google" });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Bing" }));
    await waitFor(() => expect(bridge.browserSearchEngineSet).toHaveBeenCalledWith("bing"));
    expect(await screen.findByRole("button", { name: "搜索引擎：Bing" })).toBeTruthy();
    expect(screen.queryByRole("menu", { name: "搜索引擎" })).toBeNull();
    expect(
      screen.getByText("在搜索框或地址栏输入网址、关键词（使用 Bing 搜索），回车打开"),
    ).toBeTruthy();

    fireEvent.change(addressInput, { target: { value: "task dock" } });
    const option = await screen.findByRole("option", { name: /搜索「task dock」/ });
    expect(within(option).getByText("Bing 搜索")).toBeTruthy();

    vi.mocked(bridge.browserResolveInput).mockClear();
    fireEvent.submit(addressInput.closest("form")!);
    await waitFor(() => expect(bridge.browserResolveInput).toHaveBeenCalledWith("task dock", "bing"));
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://www.bing.com/search?q=task+dock" }),
      ),
    );
    await waitFor(() =>
      expect((addressInput as HTMLInputElement).value).toBe("https://www.bing.com/search?q=task+dock"),
    );
  });

  it("启动时读取持久化搜索引擎（百度）：立即可见百度并用于提示、建议副标题与菜单选中", async () => {
    vi.mocked(bridge.browserSearchEngineGet).mockResolvedValueOnce("baidu");
    renderPanel();
    expect(await screen.findByRole("button", { name: "搜索引擎：百度" })).toBeTruthy();
    expect(
      screen.getByText("在搜索框或地址栏输入网址、关键词（使用 百度 搜索），回车打开"),
    ).toBeTruthy();

    const addressInput = await screen.findByLabelText("地址栏");
    fireEvent.change(addressInput, { target: { value: "测试" } });
    const option = await screen.findByRole("option", { name: /搜索「测试」/ });
    expect(within(option).getByText("百度 搜索")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "搜索引擎：百度" }));
    expect(screen.getByRole("menuitemradio", { name: "百度" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("新标签页右上角 Google 快捷入口（Google 引擎）：Gmail / 图片 / Google 应用，点击在当前标签打开", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    const links = screen.getByRole("navigation", { name: "Google 快捷入口" });
    expect(within(links).getByRole("button", { name: "Gmail" })).toBeTruthy();
    expect(within(links).getByRole("button", { name: "图片" })).toBeTruthy();
    expect(within(links).getByRole("button", { name: "Google 应用" })).toBeTruthy();

    fireEvent.click(within(links).getByRole("button", { name: "Gmail" }));
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://mail.google.com/" }),
      ),
    );
  });

  it("Google 应用九宫格面板：完整应用列表、焦点移入首项、Esc 关闭归还焦点、外部点击关闭、点击应用导航", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    const trigger = screen.getByRole("button", { name: "Google 应用" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu", { name: "Google 应用" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.length).toBeGreaterThanOrEqual(20);
    expect(within(menu).getByText("您的收藏")).toBeTruthy();
    expect(within(menu).getByRole("button", { name: "管理 Google 应用" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "地图" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "云端硬盘" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Gemini" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "相册" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Chrome" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Google Meet" })).toBeTruthy();
    // 应用图标为随前端打包的本地彩色图标（打开面板即出图，不依赖运行时抓取）
    const appImgs = Array.from(
      menu.querySelectorAll<HTMLImageElement>(
        ".browser-newtab-app-icon img.browser-newtab-app-img",
      ),
    );
    expect(appImgs).toHaveLength(GOOGLE_APPS.length);
    expect(appImgs.every((img) => Boolean(img.getAttribute("src")))).toBe(true);
    expect(new Set(appImgs.map((img) => img.getAttribute("src"))).size).toBe(GOOGLE_APPS.length);
    await waitFor(() => expect(document.activeElement).toBe(items[0]));

    // Esc 关闭面板并把焦点还给九宫格触发按钮
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Google 应用" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    // 外部 pointerdown 关闭
    fireEvent.click(trigger);
    expect(await screen.findByRole("menu", { name: "Google 应用" })).toBeTruthy();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Google 应用" })).toBeNull());

    // 点击应用后关闭面板并在当前空白标签打开
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: "地图" }));
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Google 应用" })).toBeNull());
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://maps.google.com/" }),
      ),
    );
  });

  it("非 Google 搜索引擎不显示右上角 Google 快捷入口", async () => {
    vi.mocked(bridge.browserSearchEngineGet).mockResolvedValueOnce("baidu");
    renderPanel();
    expect(await screen.findByRole("button", { name: "搜索引擎：百度" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Google 快捷入口" })).toBeNull();
  });

  it("Google 应用面板「管理 Google 应用」编辑按钮打开 Google 产品目录", async () => {
    renderPanel();
    await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
    fireEvent.click(screen.getByRole("button", { name: "Google 应用" }));
    fireEvent.click(await screen.findByRole("button", { name: "管理 Google 应用" }));
    await waitFor(() =>
      expect(bridge.browserOpenTab).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://www.google.com/intl/zh-CN/about/products",
        }),
      ),
    );
  });

  it(
    "Google 应用九宫格 26 项均为真实 https 网址，逐项点击都在当前空白标签打开对应页面",
    async () => {
      const urls = GOOGLE_APPS.map((app) => app.url);
      expect(GOOGLE_APPS).toHaveLength(26);
      expect(new Set(urls).size).toBe(urls.length);
      for (const url of urls) {
        expect(new URL(url).protocol).toBe("https:");
      }
      renderPanel();
      await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
      for (let index = 0; index < GOOGLE_APPS.length; index += 1) {
        vi.mocked(bridge.browserOpenTab).mockClear();
        fireEvent.click(screen.getByRole("button", { name: "Google 应用" }));
        const menu = await screen.findByRole("menu", { name: "Google 应用" });
        fireEvent.click(within(menu).getAllByRole("menuitem")[index]!);
        await waitFor(() =>
          expect(bridge.browserOpenTab).toHaveBeenCalledWith(
            expect.objectContaining({ url: GOOGLE_APPS[index]!.url }),
          ),
        );
        // 下一个应用：新建空白标签回到起始页继续点击
        fireEvent.click(screen.getByRole("button", { name: "新建标签页" }));
        await screen.findByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开");
      }
    },
    30000,
  );
function mockThreeTabSession() {
    vi.mocked(bridge.browserSessionLoad).mockResolvedValueOnce({
      version: 3,
      tabs: [
        { url: "https://a.example/", title: "Alpha", zoom: 1 },
        { url: "https://b.example/", title: "Beta", zoom: 1 },
        { url: "https://c.example/", title: "Gamma", zoom: 1 },
      ],
      groups: [],
      activeIndex: 0,
      updatedAt: "",
    });
  }

  function assignSequentialRects(tabs: HTMLElement[]) {
    tabs.forEach((el, index) => {
      el.getBoundingClientRect = () =>
        ({
          x: 40 + index * 180,
          y: 90,
          left: 40 + index * 180,
          top: 90,
          width: 180,
          height: 34,
          right: 220 + index * 180,
          bottom: 124,
          toJSON: () => ({}),
        }) as DOMRect;
    });
  }

  const makeDragPointer = (name: string, clientX: number, clientY: number, key?: string) =>
    Object.assign(new Event(name, { bubbles: true, cancelable: true }), {
      clientX,
      clientY,
      pointerId: 7,
      button: 0,
      pointerType: "mouse",
      key,
    });

  it("标签拖拽 B 方案：越过阈值浮起留占位槽，实时换位，松手提交顺序且不误触发切换", async () => {
    mockThreeTabSession();
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));
    const tabs = screen.getAllByRole("tab");
    assignSequentialRects(tabs);

    // 小于阈值的抖动不进入拖拽
    fireEvent(tabs[0]!, makeDragPointer("pointerdown", 100, 100));
    fireEvent(window, makeDragPointer("pointermove", 102, 101));
    expect(document.body.classList.contains("browser-tab-dragging")).toBe(false);

    // 越过阈值：进入拖拽，源标签留占位槽，body 挂浮影
    fireEvent(window, makeDragPointer("pointermove", 600, 100));
    await waitFor(() =>
      expect(document.body.classList.contains("browser-tab-dragging")).toBe(true),
    );
    expect(document.querySelector(".drag-ghost")).toBeTruthy();
    expect(tabs[0]!.className).toContain("is-placeholder");

    // 实时换位：Alpha 被拖到标签末尾
    await waitFor(() =>
      expect(useBrowserStore.getState().tabs.map((tab) => tab.title)).toEqual([
        "Beta",
        "Gamma",
        "Alpha",
      ]),
    );

    fireEvent(window, makeDragPointer("pointerup", 600, 100));
    expect(useBrowserStore.getState().tabs.map((tab) => tab.title)).toEqual([
      "Beta",
      "Gamma",
      "Alpha",
    ]);
    expect(document.body.classList.contains("browser-tab-dragging")).toBe(false);
    expect(document.querySelector(".drag-ghost")).toBeNull();
    // 拖拽结束后的补发 click 不切换活动标签（此时第一个标签是 Beta，原本非活动）
    const activeAfterDrag = useBrowserStore.getState().activeId;
    fireEvent.click(screen.getAllByRole("tab")[0]!);
    expect(useBrowserStore.getState().activeId).toBe(activeAfterDrag);
  });

  it("拖拽中按 Esc 取消：浮影移除并回退到拖拽起始顺序", async () => {
    mockThreeTabSession();
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));
    const tabs = screen.getAllByRole("tab");
    assignSequentialRects(tabs);

    fireEvent(tabs[0]!, makeDragPointer("pointerdown", 100, 100));
    fireEvent(window, makeDragPointer("pointermove", 600, 100));
    await waitFor(() =>
      expect(document.body.classList.contains("browser-tab-dragging")).toBe(true),
    );
    await waitFor(() =>
      expect(useBrowserStore.getState().tabs.map((tab) => tab.title)).toEqual([
        "Beta",
        "Gamma",
        "Alpha",
      ]),
    );

    fireEvent(window, makeDragPointer("keydown", 0, 0, "Escape"));
    expect(useBrowserStore.getState().tabs.map((tab) => tab.title)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);
    expect(document.body.classList.contains("browser-tab-dragging")).toBe(false);
    expect(document.querySelector(".drag-ghost")).toBeNull();
  });

  it("未越过阈值松手：不触发换位，普通点击仍可切换标签", async () => {
    mockThreeTabSession();
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));
    const tabs = screen.getAllByRole("tab");
    assignSequentialRects(tabs);

    fireEvent(tabs[1]!, makeDragPointer("pointerdown", 100, 100));
    fireEvent(window, makeDragPointer("pointermove", 104, 102));
    fireEvent(window, makeDragPointer("pointerup", 104, 102));
    expect(useBrowserStore.getState().tabs.map((tab) => tab.title)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);
    expect(document.body.classList.contains("browser-tab-dragging")).toBe(false);

    // 非拖拽手势的 click 正常切换到 Beta
    fireEvent.click(tabs[1]!);
    expect(useBrowserStore.getState().activeId).toBe(
      useBrowserStore.getState().tabs.find((tab) => tab.title === "Beta")!.id,
    );
  });

  it("标签关闭按钮与标签点击互不干扰：拖拽手势不会拦截关闭", async () => {
    mockThreeTabSession();
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));
    const tabs = screen.getAllByRole("tab");
    assignSequentialRects(tabs);

    // 点 × 关闭 Gamma：不进入拖拽手势
    fireEvent.click(within(tabs[2]!).getByLabelText(/关闭/));
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    expect(useBrowserStore.getState().tabs.map((tab) => tab.title)).toEqual([
      "Alpha",
      "Beta",
    ]);
    expect(document.body.classList.contains("browser-tab-dragging")).toBe(false);
  });

  it("Google 账号登录被转交系统浏览器时显示提示条（拉起失败有对应提示）", async () => {
    renderPanel();
    await waitFor(() => expect(captured.handlers).not.toBeNull());
    act(() => {
      captured.handlers!.onExternalOpen({
        tabId: "tab-1",
        url: "https://accounts.google.com/v3/signin/identifier",
        reason: "google-signin",
        opened: true,
      });
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "Google 不允许在应用内浏览器登录账号，已在系统浏览器打开登录页",
    );
    act(() => {
      captured.handlers!.onExternalOpen({
        tabId: "tab-1",
        url: "https://accounts.google.com/v3/signin/identifier",
        reason: "google-signin",
        opened: false,
      });
    });
    expect(screen.getByRole("alert").textContent).toContain("无法打开系统浏览器");
  });
});

describe("标签组（v24）UI", () => {
  function mockGroupedSession(options?: { collapsed?: boolean; activeIndex?: number }) {
    vi.mocked(bridge.browserSessionLoad).mockResolvedValueOnce({
      version: 3,
      tabs: [
        { url: "https://a.example/", title: "Alpha", zoom: 1, groupId: "g1" },
        { url: "https://b.example/", title: "Beta", zoom: 1, groupId: "g1" },
        { url: "https://c.example/", title: "Gamma", zoom: 1 },
      ],
      groups: [
        {
          id: "g1",
          name: "工作",
          color: "blue",
          collapsed: options?.collapsed ?? false,
        },
      ],
      activeIndex: options?.activeIndex ?? 0,
      updatedAt: "",
    });
  }

  function tabByTitle(title: string): HTMLElement {
    const tab = screen
      .getAllByRole("tab")
      .find((candidate) => within(candidate).queryByText(title) !== null);
    expect(tab, `未找到标签 ${title}`).toBeTruthy();
    return tab!;
  }

  it("组头展示彩色组带与成员标签；点击组头收起只留组头，再点展开恢复成员", async () => {
    mockGroupedSession();
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));

    const groupEl = document.querySelector<HTMLElement>(".browser-tabgroup")!;
    expect(groupEl).not.toBeNull();
    expect(groupEl.getAttribute("data-group-color")).toBe("blue");
    expect(within(groupEl).getAllByRole("tab")).toHaveLength(2);
    expect(within(groupEl).getByText("工作")).toBeTruthy();
    const head = within(groupEl).getByRole("button", { name: "标签组「工作」，2 个标签页" });
    expect(head.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".browser-tabgroup.is-collapsed")).not.toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(screen.queryByText("Beta")).toBeNull();
    // 折叠不改变活动标签（Alpha 仍为活动），组头带 is-active 标记
    expect(useBrowserStore.getState().activeId).toBe(useBrowserStore.getState().tabs[0]!.id);
    expect(document.querySelector(".browser-tabgroup.is-active")).not.toBeNull();

    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".browser-tabgroup.is-collapsed")).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    expect(within(document.querySelector<HTMLElement>(".browser-tabgroup")!).getAllByRole("tab")).toHaveLength(2);
  });

  it("恢复折叠态标签组：只渲染组头，点击组头展开恢复组内标签", async () => {
    mockGroupedSession({ collapsed: true });
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    expect(screen.getByRole("tab", { name: /Gamma/ })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Alpha/ })).toBeNull();
    const head = screen.getByRole("button", { name: "标签组「工作」，2 个标签页" });
    expect(head.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(head);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));
    expect(head.getAttribute("aria-expanded")).toBe("true");
  });

  it("标签右键菜单：添加到已有标签组、从标签组移除、添加到新标签组", async () => {
    mockGroupedSession();
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));

    // 未分组标签 Gamma：可加入已有组「工作」或新建标签组
    fireEvent.contextMenu(tabByTitle("Gamma"));
    const addMenu = screen.getByRole("menu", { name: "标签页操作" });
    expect(within(addMenu).getByRole("menuitem", { name: "添加到新标签组" })).toBeTruthy();
    fireEvent.click(within(addMenu).getByRole("menuitem", { name: "添加到「工作」" }));
    expect(screen.queryByRole("menu", { name: "标签页操作" })).toBeNull();
    let state = useBrowserStore.getState();
    expect(state.groups).toHaveLength(1);
    expect(state.tabs.every((tab) => tab.groupId === "g1")).toBe(true);
    expect(document.querySelectorAll(".browser-tabgroup .browser-tab")).toHaveLength(3);

    // 已分组标签 Alpha：菜单改为「从『工作』中移除」，不再提供「添加到新标签组」
    fireEvent.contextMenu(tabByTitle("Alpha"));
    const groupedMenu = screen.getByRole("menu", { name: "标签页操作" });
    expect(within(groupedMenu).queryByRole("menuitem", { name: "添加到新标签组" })).toBeNull();
    expect(within(groupedMenu).queryByRole("menuitem", { name: "添加到「工作」" })).toBeNull();
    fireEvent.click(within(groupedMenu).getByRole("menuitem", { name: "从「工作」中移除" }));
    state = useBrowserStore.getState();
    expect(state.groups).toHaveLength(1);
    expect(state.tabs.find((tab) => tab.title === "Alpha")?.groupId).toBeNull();
    expect(state.tabs.filter((tab) => tab.groupId === "g1")).toHaveLength(2);
    expect(screen.queryByText("Alpha")).toBeTruthy();

    // 散标签 Alpha：新建标签组（命名为「标签组 1」、使用下一个未占用颜色 grey）
    fireEvent.contextMenu(tabByTitle("Alpha"));
    const newGroupMenu = screen.getByRole("menu", { name: "标签页操作" });
    expect(within(newGroupMenu).getByRole("menuitem", { name: "添加到「工作」" })).toBeTruthy();
    fireEvent.click(within(newGroupMenu).getByRole("menuitem", { name: "添加到新标签组" }));
    state = useBrowserStore.getState();
    expect(state.groups).toHaveLength(2);
    const created = state.groups.find((item) => item.id !== "g1")!;
    expect(created).toMatchObject({ name: "标签组 1", color: "grey", collapsed: false });
    expect(state.tabs.find((tab) => tab.title === "Alpha")?.groupId).toBe(created.id);
    expect(document.querySelectorAll(".browser-tabgroup")).toHaveLength(2);
  });

  it("组头右键菜单：重命名（Enter 提交、Esc 取消）与切换颜色", async () => {
    mockGroupedSession();
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));

    const openGroupMenu = () => {
      fireEvent.contextMenu(screen.getByRole("button", { name: /标签组「/ }));
      return screen.getByRole("menu", { name: "标签组操作" });
    };

    // 颜色色板：9 个 menuitemradio，当前颜色蓝色选中；点击粉色立即生效
    let menu = openGroupMenu();
    expect(within(menu).getByRole("menuitem", { name: "重命名" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "收起标签组" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "取消编组" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "关闭标签组" })).toBeTruthy();
    const radios = within(menu).getAllByRole("menuitemradio");
    expect(radios).toHaveLength(9);
    expect(within(menu).getByRole("menuitemradio", { name: "蓝色" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(within(menu).getByRole("menuitemradio", { name: "粉色" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "粉色" }));
    expect(screen.queryByRole("menu", { name: "标签组操作" })).toBeNull();
    expect(useBrowserStore.getState().groups[0]!.color).toBe("pink");
    expect(document.querySelector(".browser-tabgroup")?.getAttribute("data-group-color")).toBe(
      "pink",
    );

    // 重命名：Enter 提交并清洗空白
    menu = openGroupMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "重命名" }));
    const input = screen.getByRole("textbox", { name: "重命名标签组「工作」" }) as HTMLInputElement;
    expect(input.value).toBe("工作");
    fireEvent.change(input, { target: { value: "  项目   甲  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useBrowserStore.getState().groups[0]!.name).toBe("项目 甲");
    expect(screen.queryByRole("textbox", { name: /重命名标签组/ })).toBeNull();
    expect(screen.getByRole("button", { name: "标签组「项目 甲」，2 个标签页" })).toBeTruthy();

    // 重命名：Esc 取消，不改名
    fireEvent.contextMenu(screen.getByRole("button", { name: "标签组「项目 甲」，2 个标签页" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
    const cancelInput = screen.getByRole("textbox", {
      name: "重命名标签组「项目 甲」",
    }) as HTMLInputElement;
    fireEvent.change(cancelInput, { target: { value: "不改名" } });
    fireEvent.keyDown(cancelInput, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: /重命名标签组/ })).toBeNull();
    expect(useBrowserStore.getState().groups[0]!.name).toBe("项目 甲");
  });

  it("组头右键菜单：收起/展开、取消编组与关闭标签组", async () => {
    mockGroupedSession();
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));

    // 展开态组菜单提供「收起标签组」，点击后只留组头
    fireEvent.contextMenu(screen.getByRole("button", { name: "标签组「工作」，2 个标签页" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "收起标签组" }));
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(true);
    expect(screen.getAllByRole("tab")).toHaveLength(1);

    // 折叠态组菜单提供「展开标签组」
    fireEvent.contextMenu(screen.getByRole("button", { name: "标签组「工作」，2 个标签页" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "展开标签组" }));
    expect(useBrowserStore.getState().groups[0]!.collapsed).toBe(false);
    expect(screen.getAllByRole("tab")).toHaveLength(3);

    // 取消编组：成员变回散标签，组消失
    fireEvent.contextMenu(screen.getByRole("button", { name: "标签组「工作」，2 个标签页" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "取消编组" }));
    expect(useBrowserStore.getState().groups).toEqual([]);
    expect(useBrowserStore.getState().tabs.every((tab) => tab.groupId === null)).toBe(true);
    expect(document.querySelector(".browser-tabgroup")).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(3);

    // 重新载入带组会话验证关闭标签组：批量关闭成员、活动标签回退右侧邻居
    cleanup();
    __resetBrowserStoreForTests();
    resetOverlayStack();
    vi.clearAllMocks();
    mockGroupedSession();
    renderPanel();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));
    const tabsBeforeClose = screen.getAllByRole("tab");
    fireEvent.contextMenu(screen.getByRole("button", { name: "标签组「工作」，2 个标签页" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "关闭标签组" }));
    await waitFor(() => expect(useBrowserStore.getState().groups).toEqual([]));
    const state = useBrowserStore.getState();
    expect(state.tabs.map((tab) => tab.url)).toEqual(["https://c.example/"]);
    expect(state.tabs[0]!.title).toBe("Gamma");
    expect(state.activeId).toBe(state.tabs[0]!.id);
    expect(state.closedTabs.map((entry) => entry.url)).toEqual([
      "https://a.example/",
      "https://b.example/",
    ]);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(document.querySelector(".browser-tabgroup")).toBeNull();
    // 两个组成员标签都必须请求关闭后端子 WebView（后台预热可能额外回收一次刚创建的隐藏视图）
    const closedIds = vi.mocked(bridge.browserCloseTab).mock.calls.map(([id]) => id);
    for (const closedTab of tabsBeforeClose.slice(0, 2)) {
      expect(closedIds).toContain(closedTab.getAttribute("data-browser-tab-id"));
    }
  });
});

describe("内嵌浏览器样式隔离", () => {
  it("data-browser-panel 限定内容区抵消网址库页 .browser-body 的留白与纵向布局", () => {
    const selector = ".browser-panel[data-browser-panel] > .browser-body {";
    const start = browserPanelCss.indexOf(selector);
    expect(start).toBeGreaterThanOrEqual(0);
    const block = browserPanelCss.slice(start, browserPanelCss.indexOf("}", start));
    expect(block).toMatch(/flex-direction:\s*row\s*;/);
    expect(block).toMatch(/gap:\s*0\s*;/);
    expect(block).toMatch(/padding:\s*0\s*;/);
  });
});