/**
 * @vitest-environment jsdom
 */
//! 浏览器页面组件测试：空白起始页、地址栏导航、边界同步、事件更新、下载侧栏与弹层隐藏。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const captured = vi.hoisted(() => ({
  handlers: null as null | {
    onTabUpdated: (payload: Record<string, unknown>) => void;
    onNewTabRequested: (payload: Record<string, unknown>) => void;
    onDownloadsChanged: (records: unknown[]) => void;
    onHistoryChanged: (entries: unknown[]) => void;
  },
}));

vi.mock("../../lib/browser", () => ({
  browserResolveInput: vi.fn(async (input: string) => {
    const trimmed = input.trim();
    if (!/^https?:\/\//i.test(trimmed)) throw new Error("仅支持 http/https 网址");
    return new URL(trimmed).toString();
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

const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;

beforeEach(() => {
  vi.clearAllMocks();
  captured.handlers = null;
  __resetBrowserStoreForTests();
  resetFaviconCacheForTests();
  resetOverlayStack();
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
    await waitFor(() => expect(bridge.browserHideAll).toHaveBeenCalled());

    vi.mocked(bridge.browserHideAll).mockClear();
    act(() => release?.());
    // 恢复可见：空白起始页仍保持隐藏原生视图（再次调用 hideAll）
    await waitFor(() => expect(bridge.browserHideAll).toHaveBeenCalled());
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
    await waitFor(() => expect(bridge.browserHideAll).toHaveBeenCalled());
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
});