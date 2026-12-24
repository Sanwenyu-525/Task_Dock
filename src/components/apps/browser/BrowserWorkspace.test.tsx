// @vitest-environment jsdom
//! 浏览器工作页：列表/搜索/打开/新增/收藏/删除的真实业务行为。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavTarget } from "../../../lib/navigation";
import browserCss from "./browser-page.css?raw";
import BrowserWorkspace from "./BrowserWorkspace";
import { resetFaviconCacheForTests } from "../../ui/websiteFaviconCache";

const navMock = vi.hoisted(() => ({
  navWebsiteFavicon: vi.fn(),
  navNavigate: vi.fn(),
  navUpdateTarget: vi.fn(),
  navDeleteTarget: vi.fn(),
  navSaveTarget: vi.fn(),
  navTargetRunningStates: vi.fn(),
  navBrowserGroupsList: vi.fn(),
  navBrowserGroupCreate: vi.fn(),
  navBrowserGroupRename: vi.fn(),
  navBrowserGroupUpdateAppearance: vi.fn(),
  navBrowserGroupDelete: vi.fn(),
  navBrowserGroupsReorder: vi.fn(),
  navBrowserUrlsAssign: vi.fn(),
  navBrowserUrlsReorder: vi.fn(),
  navUpdateUrl: vi.fn(),
  resultMessage: (result: { success: boolean }, name: string) =>
    result.success ? `「${name}」已打开` : `「${name}」跳转失败`,
}));
const storeMock = vi.hoisted(() => ({
  state: {
    targets: [] as NavTarget[],
    targetsLoaded: true,
    targetsError: null as string | null,
    loadTargets: vi.fn(async () => "ok"),
    browserGroups: [] as Array<{
      id: string;
      name: string;
      sort_order: number;
      icon_key: string;
      color_token: string;
      item_count: number;
    }>,
    browserGroupsLoaded: true,
    browserGroupsError: null as string | null,
    loadBrowserGroups: vi.fn(async () => "ok"),
  },
}));
const uiMock = vi.hoisted(() => ({ showToast: vi.fn() }));
const clipboardMock = vi.hoisted(() => ({ copyText: vi.fn(async () => true) }));

vi.mock("../../../lib/navigation", () => navMock);
vi.mock("../../../store/useNavigationStore", () => ({
  useNavigationStore: Object.assign(
    (selector?: (state: typeof storeMock.state) => unknown) =>
      selector ? selector(storeMock.state) : storeMock.state,
    { getState: () => storeMock.state },
  ),
}));
vi.mock("../../../store/useUiStore", () => ({
  useUiStore: (selector: (state: typeof uiMock) => unknown) => selector(uiMock),
}));
vi.mock("../../../lib/clipboard", () => clipboardMock);

afterEach(() => {
  cleanup();
});

function navTarget(overrides: Partial<NavTarget>): NavTarget {
  return {
    id: "t1",
    display_name: "示例",
    target_type: "url",
    app_key: "https://example.com",
    exe_path: "",
    launch_args: "",
    working_dir: "",
    app_user_model_id: "",
    url: "https://example.com",
    path: "",
    agent_source_id: "",
    agent_session_id: "",
    window_title_hint: "",
    icon: "",
    category: "",
    favorite: false,
    hidden: false,
    last_used_at: null,
    use_count: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    browser_target_id: null,
    browser_group_id: null,
    browser_sort_order: 0,
    ...overrides,
  };
}

const chrome = navTarget({
  id: "chrome",
  display_name: "Chrome",
  target_type: "application",
  category: "browser",
  url: "",
});
const github = navTarget({
  id: "gh",
  display_name: "GitHub",
  url: "https://github.com",
  favorite: true,
  last_used_at: "2026-12-01T09:00:00Z",
  browser_target_id: "chrome",
});
const docs = navTarget({
  id: "docs",
  display_name: "内部文档",
  url: "https://docs.example.com/guide",
});

function dispatchWebsitePointer(handle: HTMLElement, name: string, clientX: number, clientY = 20) {
  fireEvent(handle, Object.assign(new Event(name, { bubbles: true, cancelable: true }), {
    clientX, clientY, pointerId: 1, isPrimary: true, button: 0,
  }));
}

function withPointerDropTarget(target: HTMLElement, action: () => void) {
  const previous = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
  try {
    action();
  } finally {
    if (previous) Object.defineProperty(document, "elementFromPoint", previous);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
}

beforeEach(() => {
  resetFaviconCacheForTests();
  navMock.navWebsiteFavicon.mockReset().mockResolvedValue({
    data_url: "data:image/png;base64,AAAA", mime: "image/png", source_url: "",
    fetched_at: new Date().toISOString(), cached: false,
  });
  navMock.navNavigate.mockReset().mockResolvedValue({
    success: true,
    requested_action: "open_url",
    actual_action: "open_url",
    fallback_used: false,
    target_id: "gh",
    verification_level: "process-spawned",
  });
  navMock.navUpdateTarget.mockReset().mockResolvedValue(undefined);
  navMock.navDeleteTarget.mockReset().mockResolvedValue(undefined);
  navMock.navSaveTarget.mockReset().mockResolvedValue(github);
  navMock.navTargetRunningStates.mockReset().mockResolvedValue({});
  navMock.navBrowserUrlsAssign.mockReset().mockResolvedValue({
    group_id: "dev",
    moved: 1,
    unchanged: 0,
  });
  navMock.navBrowserGroupsReorder.mockReset().mockResolvedValue(undefined);
  navMock.navBrowserUrlsReorder.mockReset().mockResolvedValue(undefined);
  navMock.navBrowserGroupCreate.mockReset();
  navMock.navBrowserGroupRename.mockReset().mockResolvedValue(undefined);
  navMock.navBrowserGroupUpdateAppearance.mockReset().mockResolvedValue(undefined);
  navMock.navBrowserGroupDelete.mockReset().mockResolvedValue(undefined);
  navMock.navUpdateUrl.mockReset().mockResolvedValue(github);
  storeMock.state.targets = [chrome, github, docs];
  storeMock.state.targetsLoaded = true;
  storeMock.state.targetsError = null;
  storeMock.state.loadTargets.mockClear();
  storeMock.state.browserGroups = [];
  storeMock.state.browserGroupsLoaded = true;
  storeMock.state.browserGroupsError = null;
  storeMock.state.loadBrowserGroups.mockReset().mockResolvedValue("ok");
  uiMock.showToast.mockClear();
  clipboardMock.copyText.mockClear();
});

describe("BrowserWorkspace", () => {
  function dragWebsite(from: HTMLElement, to: HTMLElement, clientX: number) {
    const handle = within(from).getByRole("button", { name: "移动到分区" });
    vi.spyOn(to, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, width: 100, height: 60, top: 0, right: 100, bottom: 60, left: 0,
      toJSON: () => ({}),
    });
    withPointerDropTarget(to, () => {
      const capture = vi.fn();
      Object.defineProperty(handle, "setPointerCapture", { value: capture });
      dispatchWebsitePointer(handle, "pointerdown", 0);
      dispatchWebsitePointer(handle, "pointermove", 4);
      expect(capture).toHaveBeenCalledWith(1);
      expect(to.classList.contains("is-drop-before")).toBe(false);
      dispatchWebsitePointer(handle, "pointermove", clientX);
      expect(to.classList.contains(clientX > 50 ? "is-drop-after" : "is-drop-before")).toBe(true);
      expect(navMock.navBrowserUrlsReorder).not.toHaveBeenCalled();
      dispatchWebsitePointer(handle, "pointerup", clientX);
    });
  }

  it("同组网址可落到末张卡片之后，并按新顺序重新读取", async () => {
    storeMock.state.targets = [{ ...github, browser_sort_order: 1 }, { ...docs, browser_sort_order: 2 }];
    navMock.navBrowserUrlsReorder.mockImplementationOnce(async () => {
      storeMock.state.targets = [{ ...github, browser_sort_order: 2 }, { ...docs, browser_sort_order: 1 }];
    });
    const view = render(<BrowserWorkspace onBack={() => undefined} />);
    const card = (name: string) => screen.getByRole("button", { name: `打开 ${name}` }).closest("article")!;
    dragWebsite(card("GitHub"), card("内部文档"), 75);
    await waitFor(() => expect(navMock.navBrowserUrlsReorder).toHaveBeenCalledExactlyOnceWith(null, ["docs", "gh"]));
    await waitFor(() => expect(storeMock.state.loadTargets).toHaveBeenCalledWith(true));
    expect(navMock.navBrowserUrlsAssign).not.toHaveBeenCalled();
    view.rerender(<BrowserWorkspace onBack={() => undefined} />);
    expect(Array.from(view.container.querySelectorAll("[data-card-id]")).map((item) => item.getAttribute("data-card-id")))
      .toEqual(["docs", "gh"]);
  });

  it("单列按指针上下半区排序，横向位置不改变落点", async () => {
    storeMock.state.targets = [{ ...github, browser_sort_order: 1 }, { ...docs, browser_sort_order: 2 }];
    render(<BrowserWorkspace onBack={() => undefined} />);
    const card = (name: string) => screen.getByRole("button", { name: `打开 ${name}` }).closest("article")!;
    const handle = within(card("GitHub")).getByRole("button", { name: "移动到分区" });
    const to = card("内部文档");
    Object.defineProperty(to.closest(".browser-grid"), "clientWidth", { value: 100 });
    vi.spyOn(to, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, width: 100, height: 60, top: 0, right: 100, bottom: 60, left: 0, toJSON: () => ({}),
    });
    withPointerDropTarget(to, () => {
      dispatchWebsitePointer(handle, "pointerdown", 20, 0);
      dispatchWebsitePointer(handle, "pointermove", 80, 15);
      expect(to.classList.contains("is-drop-column")).toBe(true);
      expect(to.classList.contains("is-drop-before")).toBe(true);
      dispatchWebsitePointer(handle, "pointermove", 20, 45);
      expect(to.classList.contains("is-drop-after")).toBe(true);
      expect(to.classList.contains("is-drop-before")).toBe(false);
      expect(navMock.navBrowserUrlsReorder).not.toHaveBeenCalled();
      dispatchWebsitePointer(handle, "pointerup", 20, 45);
    });
    await waitFor(() => expect(navMock.navBrowserUrlsReorder).toHaveBeenCalledExactlyOnceWith(null, ["docs", "gh"]));
    expect(declarationBlock(browserCss, ".browser-card.is-drop-column::before")).toContain("block-size: 2px");
    expect(declarationBlock(browserCss, ".browser-group-section-head::after")).toContain("inset-inline: calc(var(--space-3) + var(--space-1))");
  });

  it("网址拖动取消后清除落位提示，不提交排序", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const card = (name: string) => screen.getByRole("button", { name: `打开 ${name}` }).closest("article")!;
    const handle = within(card("GitHub")).getByRole("button", { name: "移动到分区" });
    const destination = card("内部文档");
    withPointerDropTarget(destination, () => {
      dispatchWebsitePointer(handle, "pointerdown", 0);
      dispatchWebsitePointer(handle, "pointermove", 30);
      expect(destination.classList.contains("is-drop-after")).toBe(true);
      dispatchWebsitePointer(handle, "pointercancel", 30);
      dispatchWebsitePointer(handle, "pointerup", 30);
    });
    expect(destination.classList.contains("is-drop-after")).toBe(false);
    expect(navMock.navBrowserUrlsReorder).not.toHaveBeenCalled();
    expect(navMock.navBrowserUrlsAssign).not.toHaveBeenCalled();
  });

  it("同组批量网址重排保持原有显示顺序，不采用数据读取顺序", async () => {
    const third = navTarget({ id: "third", display_name: "第三张", browser_sort_order: 3 });
    storeMock.state.targets = [{ ...docs, browser_sort_order: 2 }, third, { ...github, browser_sort_order: 1 }];
    render(<BrowserWorkspace onBack={() => undefined} />);
    const open = (name: string) => screen.getByRole("button", { name: `打开 ${name}` });
    fireEvent.click(open("内部文档"), { ctrlKey: true });
    fireEvent.click(open("GitHub"), { ctrlKey: true });
    dragWebsite(open("GitHub").closest("article")!, open("第三张").closest("article")!, 75);
    await waitFor(() => expect(navMock.navBrowserUrlsReorder).toHaveBeenCalledExactlyOnceWith(null, ["third", "gh", "docs"]));
    expect(navMock.navBrowserUrlsAssign).not.toHaveBeenCalled();
  });
  it("从一张卡片的菜单强刷图标，同域两张卡片共同更新", async () => {
    storeMock.state.targets = [github, { ...docs, url: "https://github.com/docs" }];
    const { container } = render(<BrowserWorkspace onBack={() => undefined} />);
    await waitFor(() => expect(container.querySelectorAll("img.website-favicon")).toHaveLength(2));
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(1);
    const updated = "data:image/png;base64,BBBB";
    navMock.navWebsiteFavicon.mockResolvedValueOnce({
      data_url: updated, mime: "image/png", source_url: "https://github.com/favicon.ico",
      fetched_at: new Date().toISOString(), cached: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "GitHub 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "刷新图标" }));
    await waitFor(() => expect(container.querySelectorAll(`img.website-favicon[src="${updated}"]`)).toHaveLength(2));
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
    expect(navMock.navWebsiteFavicon).toHaveBeenLastCalledWith(github.url, true);
    expect(uiMock.showToast).toHaveBeenCalledWith("图标已刷新", { kind: "success" });
    const search = screen.getByRole("textbox", { name: "搜索网址" });
    fireEvent.change(search, { target: { value: "不存在" } });
    fireEvent.change(search, { target: { value: "" } });
    expect(container.querySelectorAll(`img.website-favicon[src="${updated}"]`)).toHaveLength(2);
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
    expect(uiMock.showToast.mock.calls.filter(([message]) => message === "图标已刷新")).toHaveLength(1);
  });

  it("同源卡片重复点击刷新合并在途请求与结果提示", async () => {
    storeMock.state.targets = [github, { ...docs, url: "https://github.com/docs" }];
    const { container } = render(<BrowserWorkspace onBack={() => undefined} />);
    await waitFor(() => expect(container.querySelectorAll("img.website-favicon")).toHaveLength(2));
    let finish!: (result: {
      data_url: string; mime: string; source_url: string; fetched_at: string; cached: boolean;
    }) => void;
    navMock.navWebsiteFavicon.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    for (const name of ["GitHub 的更多操作", "内部文档 的更多操作"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "刷新图标" }));
    }
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
    expect(uiMock.showToast.mock.calls.filter(([message]) => message === "正在刷新图标…")).toHaveLength(1);
    await act(async () => finish({
      data_url: "data:image/png;base64,CCCC", mime: "image/png", source_url: "",
      fetched_at: new Date().toISOString(), cached: false,
    }));
    await waitFor(() => expect(container.querySelectorAll('img.website-favicon[src="data:image/png;base64,CCCC"]')).toHaveLength(2));
    expect(uiMock.showToast.mock.calls.filter(([message]) => message === "图标已刷新")).toHaveLength(1);
  });

  it("菜单刷新失败给出一次错误提示并保留已有图标", async () => {
    storeMock.state.targets = [github];
    const { container } = render(<BrowserWorkspace onBack={() => undefined} />);
    await waitFor(() => expect(container.querySelector("img.website-favicon")).toBeTruthy());
    navMock.navWebsiteFavicon.mockRejectedValueOnce(new Error("连接失败"));
    fireEvent.click(screen.getByRole("button", { name: "GitHub 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "刷新图标" }));
    await waitFor(() => expect(uiMock.showToast).toHaveBeenCalledWith("图标刷新失败，可稍后重试", { kind: "error" }));
    expect(container.querySelector("img.website-favicon")?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(navMock.navWebsiteFavicon).toHaveBeenCalledTimes(2);
    expect(navMock.navWebsiteFavicon).toHaveBeenLastCalledWith(github.url, true);
    expect(uiMock.showToast.mock.calls.filter(([message]) => message === "图标刷新失败，可稍后重试")).toHaveLength(1);
  });
  it("只显示网址目标，左栏计数来自真实字段", () => {
    const onBack = vi.fn();
    render(<BrowserWorkspace onBack={onBack} />);
    expect(screen.getByRole("button", { name: "打开 GitHub" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开 内部文档" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "打开 Chrome" })).toBeNull();
    expect(screen.getAllByText("2 个网址").length).toBeGreaterThan(0);
    const favorite = screen.getByRole("button", { name: /收藏网址/ });
    expect(within(favorite).getByText("1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回应用库" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("搜索仅按实际标题过滤并显示空结果", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const search = screen.getByRole("textbox", { name: "搜索网址" });
    fireEvent.change(search, { target: { value: "docs.example" } });
    expect(screen.queryByRole("button", { name: "打开 GitHub" })).toBeNull();
    expect(screen.queryByRole("button", { name: "打开 内部文档" })).toBeNull();
    fireEvent.change(search, { target: { value: "文档" } });
    expect(screen.getByRole("button", { name: "打开 内部文档" })).toBeTruthy();
    fireEvent.change(search, { target: { value: "不存在" } });
    expect(screen.getByText("当前筛选下没有网址")).toBeTruthy();
  });

  it("点击卡片用统一导航打开并给出反馈", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 GitHub" }));
    await waitFor(() => expect(navMock.navNavigate).toHaveBeenCalledWith("gh"));
    await waitFor(() =>
      expect(uiMock.showToast).toHaveBeenCalledWith("「GitHub」已打开", { kind: "success" }),
    );
  });

  it("新增网址：自动生成名称并提交所选浏览器", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "添加网址" }));
    fireEvent.change(screen.getByLabelText("网址"), {
      target: { value: "example.com/docs" },
    });
    expect((screen.getByLabelText("网站名称") as HTMLInputElement).value).toBe("docs");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(navMock.navSaveTarget).toHaveBeenCalledWith(
        expect.objectContaining({
          target_type: "url",
          url: "https://example.com/docs",
          display_name: "docs",
        }),
      ),
    );
    await waitFor(() => expect(storeMock.state.loadTargets).toHaveBeenCalled());
  });

  it("非法网址就地提示且不提交", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "添加网址" }));
    fireEvent.change(screen.getByLabelText("网址"), {
      target: { value: "file:///C:/secret.txt" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("只支持 http/https 网址")).toBeTruthy();
    expect(navMock.navSaveTarget).not.toHaveBeenCalled();
  });

  it("收藏按钮走同一补丁，不打开网址", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "取消收藏 GitHub" }));
    await waitFor(() =>
      expect(navMock.navUpdateTarget).toHaveBeenCalledWith("gh", { favorite: false }),
    );
    expect(navMock.navNavigate).not.toHaveBeenCalled();
  });

  it("删除需要确认，确认后调用后端并刷新", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "GitHub 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    expect(
      await screen.findByText("确定删除「GitHub」？该操作不会影响浏览器本身的收藏。"),
    ).toBeTruthy();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(navMock.navDeleteTarget).toHaveBeenCalledWith("gh"));
  });
});

describe("BrowserWorkspace 分区与批量", () => {
  const devGroup = {
    id: "dev",
    name: "开发工具",
    sort_order: 1,
    icon_key: "code",
    color_token: "blue",
    item_count: 0,
  };
  const emptyGroup = {
    id: "study",
    name: "学习资料",
    sort_order: 2,
    icon_key: "book",
    color_token: "green",
    item_count: 0,
  };

  beforeEach(() => {
    storeMock.state.browserGroups = [devGroup, emptyGroup];
    storeMock.state.targets = [
      chrome,
      { ...github, browser_group_id: "dev" },
      docs,
    ];
  });

  it("全部视图按分区看板分组，空分区保留且未分组固定最后", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    expect(screen.getAllByText("开发工具").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("button", { name: "查看分区 开发工具" }),
    ).toBeTruthy();
    expect(screen.getByText("这个分区还没有网址")).toBeTruthy();
    expect(screen.getAllByText("未分组").length).toBeGreaterThan(0);
  });

  it("每个分区是一张独立的卡：卡面走全局 surface-card，卡内只留一条标题分隔线", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    for (const name of ["开发工具", "学习资料", "未分组"]) {
      const section = screen.getByRole("region", { name: `分区：${name}` });
      expect(section.classList.contains("surface-card"), `${name} 缺少 surface-card`).toBe(true);
    }
    // 卡面 / 圆角 / 边缘来自全局卡 Token，页面不再自己画一遍。
    expect(declarationBlock(browserCss, ".browser-group-section")).not.toContain("border-radius");
    // 折叠后标题分隔线隐藏，避免贴着卡片下边缘留一道残线。
    expect(declarationBlock(
      browserCss,
      ".browser-group-section.is-collapsed .browser-group-section-head::after",
    )).toContain("display: none");
    expect(declarationBlock(browserCss, ".browser-group-section-content:not([hidden])"))
      .toContain("padding: var(--space-3)");
  });

  it("未分组的左栏、看板与单分区标题统一显示收件箱图标", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const rail = document.querySelector<HTMLElement>(".browser-rail-group-list")!;
    const ungrouped = within(rail).getByRole("button", { name: /未分组/ });
    const board = screen.getByRole("region", { name: "分区：未分组" });
    expect(ungrouped.querySelector(".browser-group-dot.is-neutral .lucide-inbox")).toBeTruthy();
    expect(board.querySelector(".browser-group-color-dot.is-neutral .lucide-inbox")).toBeTruthy();

    fireEvent.click(ungrouped);
    const scopeHead = screen.getByRole("heading", { name: "未分组" }).parentElement!;
    expect(scopeHead.querySelector(".browser-group-dot.is-neutral .lucide-inbox")).toBeTruthy();
    expect(scopeHead.querySelector(".lucide-inbox")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("旧分区默认图标与自定义图标在左栏、看板和标题保持一致", () => {
    storeMock.state.browserGroups = [
      devGroup,
      { ...emptyGroup, icon_key: "", color_token: "" },
    ];
    render(<BrowserWorkspace onBack={() => undefined} />);
    for (const [name, icon, color] of [
      ["开发工具", "code", "blue"],
      ["学习资料", "folder", "neutral"],
    ]) {
      const rail = screen.getByRole("button", { name: `查看分区 ${name}` });
      const board = screen.getByRole("region", { name: `分区：${name}` });
      expect(rail.querySelector(`.browser-group-dot.is-${color} .lucide-${icon}`)).toBeTruthy();
      expect(board.querySelector(`.browser-group-color-dot.is-${color} .lucide-${icon}`)).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "查看分区 学习资料" }));
    expect(screen.getByRole("heading", { name: "学习资料" }).parentElement!
      .querySelector(".browser-group-dot.is-neutral .lucide-folder")).toBeTruthy();
    expect(document.querySelector(".browser-body .empty-icon .lucide-folder.is-neutral")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看分区 开发工具" }));
    expect(screen.getByRole("heading", { name: "开发工具" }).parentElement!
      .querySelector(".browser-group-dot.is-blue .lucide-code")).toBeTruthy();
  });

  it("全部和实际分区可拖动排序，收藏与最近仍可通过菜单移动", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const grip = () => within(
      screen.getByRole("button", { name: "打开 GitHub" }).closest("article")!,
    ).queryByRole("button", { name: "移动到分区" });

    expect(grip()).toBeTruthy();
    for (const scope of [/收藏网址/, /最近打开/]) {
      fireEvent.click(screen.getByRole("button", { name: scope }));
      expect(grip()).toBeNull();
      const more = screen.getByRole("button", { name: "GitHub 的更多操作" });
      fireEvent.click(more);
      expect(await screen.findByRole("menuitem", { name: "移动到「学习资料」" })).toBeTruthy();
      fireEvent.click(more);
    }
    expect(navMock.navBrowserUrlsAssign).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "查看分区 开发工具" }));
    expect(grip()).toBeTruthy();
  });

  it("网址总览、收藏与最近标题使用对应的装饰图标", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const expectScopeIcon = (name: string, icon: string) => {
      const scopeHead = screen.getByRole("heading", { name }).parentElement!;
      const svg = scopeHead.querySelector(`:scope > svg.browser-scope-icon.lucide-${icon}`);
      expect(svg).toBeTruthy();
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(scopeHead.querySelector(".browser-group-dot")).toBeNull();
    };
    expectScopeIcon("全部网址", "earth");
    fireEvent.click(screen.getByRole("button", { name: /收藏网址/ }));
    expectScopeIcon("收藏网址", "star");
    fireEvent.click(screen.getByRole("button", { name: /最近打开/ }));
    expectScopeIcon("最近打开", "clock3");
  });

  it("全库没有网址时仍能访问和折叠空分区", () => {
    storeMock.state.targets = [chrome];
    render(<BrowserWorkspace onBack={() => undefined} />);
    const group = screen.getByRole("region", { name: "分区：学习资料" });
    expect(screen.queryByText(/还没有打开记录/)).toBeNull();
    expect(within(group).getByRole("button", { name: /^添加网址$/ })).toBeTruthy();
    const toggle = within(group).getByRole("button", { name: /学习资料/, expanded: true });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
  });

  it("已有分区时侧栏仍可新建，输入法回车选词后再回车才提交", async () => {
    const created = { ...devGroup, id: "new", name: "工作资料" };
    navMock.navBrowserGroupCreate.mockReset().mockResolvedValue(created);
    storeMock.state.loadBrowserGroups.mockImplementationOnce(async () => {
      storeMock.state.browserGroups = [...storeMock.state.browserGroups, created];
      return "ok";
    });
    const { rerender } = render(<BrowserWorkspace onBack={() => undefined} />);
    const rail = document.querySelector<HTMLElement>(".browser-rail-groups")!;
    fireEvent.click(within(rail).getByRole("button", { name: "新建分区" }));
    const dialog = screen.getByRole("dialog", { name: "分区管理" });
    const input = within(dialog).getByRole("textbox", { name: /新分区名称/ });
    const add = dialog.querySelector(".browser-group-manager-add")!;
    const rows = dialog.querySelector(".browser-group-manager-rows")!;
    expect(add.nextElementSibling).toBe(rows);
    expect(within(add as HTMLElement).getByRole("button", { name: "创建分区" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "工作资料" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(navMock.navBrowserGroupCreate).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(navMock.navBrowserGroupCreate).toHaveBeenCalledWith("工作资料"));
    expect(navMock.navBrowserGroupCreate).toHaveBeenCalledTimes(1);
    rerender(<BrowserWorkspace onBack={() => undefined} />);
    await waitFor(() => expect(within(dialog).getByDisplayValue("工作资料"))
      .toBe(dialog.querySelector(".browser-group-manager-name-edit input")));
    for (const color of ["neutral", "accent", "green", "amber", "red", "blue"]) {
      const choice = within(dialog).getByRole("button", { name: `选择颜色 ${color}` });
      expect(choice.querySelector(`.browser-group-manager-color-dot.is-${color}`)).toBeTruthy();
      fireEvent.click(choice);
      expect(dialog.querySelector(`.browser-group-manager-icon-grid.is-${color}`)).toBeTruthy();
    }
  });

  it("零分区可先选外观，首次创建会保存外观且重开后仍一致", async () => {
    storeMock.state.browserGroups = [];
    storeMock.state.targets = [];
    const created = { ...devGroup, id: "first", name: "工作资料", icon_key: "globe", color_token: "neutral" };
    navMock.navBrowserGroupCreate.mockResolvedValue(created);
    storeMock.state.loadBrowserGroups.mockImplementationOnce(async () => {
      storeMock.state.browserGroups = [created];
      return "ok";
    });
    navMock.navBrowserGroupUpdateAppearance.mockImplementation(async (id, icon, color) => {
      storeMock.state.browserGroups = [{ ...created, id, icon_key: icon, color_token: color }];
    });
    const { rerender } = render(<BrowserWorkspace onBack={() => undefined} />);
    expect(screen.getAllByRole("button", { name: "添加网址" }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole("button", { name: "新建分区" })[0]);
    const dialog = screen.getByRole("dialog", { name: "分区管理" });
    expect(within(dialog).getByText("先选择图标和颜色，再在左侧输入名称创建首个分区。")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "选择图标 globe" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(dialog).getByRole("button", { name: "选择图标 star" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "选择颜色 amber" }));
    expect(navMock.navBrowserGroupCreate).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByRole("textbox", { name: /新分区名称/ }), { target: { value: "工作资料" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "创建分区" }));
    await waitFor(() => expect(navMock.navBrowserGroupUpdateAppearance).toHaveBeenCalledWith("first", "star", "amber"));
    rerender(<BrowserWorkspace onBack={() => undefined} />);
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "保存外观" }).hasAttribute("disabled")).toBe(true));
    expect(dialog.querySelector(".browser-group-manager-row.is-active .is-amber .lucide-star")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    fireEvent.click(screen.getAllByRole("button", { name: "新建分区" })[0]);
    const reopened = screen.getByRole("dialog", { name: "分区管理" });
    expect(within(reopened).getByRole("button", { name: "选择图标 star" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(reopened).getByRole("button", { name: "选择颜色 amber" }).getAttribute("aria-pressed")).toBe("true");
    expect(navMock.navBrowserGroupCreate).toHaveBeenCalledTimes(1);
  });

  it("首区已创建但刷新与外观保存失败时保留草稿，只重试同一分区外观", async () => {
    storeMock.state.browserGroups = [];
    const created = { ...devGroup, id: "first", name: "资料", icon_key: "globe", color_token: "neutral" };
    navMock.navBrowserGroupCreate.mockResolvedValue(created);
    storeMock.state.loadBrowserGroups.mockImplementationOnce(async () => "error");
    navMock.navBrowserGroupUpdateAppearance.mockRejectedValueOnce(new Error("外观暂时无法保存"));
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getAllByRole("button", { name: "新建分区" })[0]);
    const dialog = screen.getByRole("dialog", { name: "分区管理" });
    fireEvent.click(within(dialog).getByRole("button", { name: "选择图标 star" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "选择颜色 red" }));
    const input = within(dialog).getByRole("textbox", { name: /新分区名称/ });
    fireEvent.change(input, { target: { value: "资料" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "创建分区" }));
    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("外观暂时无法保存"));
    expect((input as HTMLInputElement).value).toBe("");
    expect(dialog.querySelector(".browser-group-manager-row.is-active .is-red .lucide-star")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "保存外观" }));
    await waitFor(() => expect(navMock.navBrowserGroupUpdateAppearance).toHaveBeenCalledTimes(2));
    expect(navMock.navBrowserGroupUpdateAppearance).toHaveBeenLastCalledWith("first", "star", "red");
    expect(navMock.navBrowserGroupCreate).toHaveBeenCalledTimes(1);
  });

  it("左侧行实时预览外观，取消与切换恢复已保存值且不串分区", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getAllByRole("button", { name: "新建分区" })[0]);
    const dialog = screen.getByRole("dialog", { name: "分区管理" });
    const devRow = within(dialog).getByText("开发工具").closest(".browser-group-manager-row")!;
    const studyRow = within(dialog).getByText("学习资料").closest(".browser-group-manager-row")!;
    fireEvent.change(within(dialog).getByRole("textbox", { name: "分区名称" }), { target: { value: "未保存名称" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "选择图标 star" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "选择颜色 red" }));
    expect(devRow.querySelector(".is-red .lucide-star")).toBeTruthy();
    expect(studyRow.querySelector(".is-green .lucide-book")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消修改" }));
    expect(devRow.querySelector(".is-blue .lucide-code")).toBeTruthy();
    expect((within(dialog).getByRole("textbox", { name: "分区名称" }) as HTMLInputElement).value).toBe("开发工具");
    fireEvent.click(within(dialog).getByRole("button", { name: "选择颜色 red" }));
    fireEvent.click(studyRow);
    expect(within(dialog).getByRole("button", { name: "选择颜色 green" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(devRow);
    expect(within(dialog).getByRole("button", { name: "选择颜色 blue" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(dialog).getByRole("button", { name: "选择图标 wrench" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "保存外观" }));
    await waitFor(() => expect(navMock.navBrowserGroupUpdateAppearance).toHaveBeenCalledWith("dev", "wrench", "blue"));
    expect(navMock.navBrowserGroupRename).not.toHaveBeenCalled();
  });

  it("保存外观期间不能切换分区或关闭，完成后关闭会丢弃草稿", async () => {
    let finishSave!: () => void;
    navMock.navBrowserGroupUpdateAppearance.mockImplementation(() => new Promise<void>((resolve) => {
      finishSave = resolve;
    }));
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getAllByRole("button", { name: "新建分区" })[0]);
    const dialog = screen.getByRole("dialog", { name: "分区管理" });
    fireEvent.click(within(dialog).getByRole("button", { name: "选择颜色 red" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "保存外观" }));
    fireEvent.click(within(dialog).getByText("学习资料"));
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    expect(screen.getByRole("dialog", { name: "分区管理" })).toBe(dialog);
    expect((within(dialog).getByRole("textbox", { name: "分区名称" }) as HTMLInputElement).value).toBe("开发工具");
    expect(navMock.navBrowserGroupUpdateAppearance).toHaveBeenCalledWith("dev", "code", "red");
    finishSave();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "选择颜色 green" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    fireEvent.click(screen.getAllByRole("button", { name: "新建分区" })[0]);
    const reopened = screen.getByRole("dialog", { name: "分区管理" });
    expect(within(reopened).getByRole("button", { name: "选择颜色 blue" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("区分未命中的分区与真正空的分区，并保留搜索时的分区入口", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const search = screen.getByRole("textbox", { name: "搜索网址" });
    fireEvent.change(search, { target: { value: "没有这个网址" } });
    const dev = screen.getByRole("region", { name: "分区：开发工具" });
    const study = screen.getByRole("region", { name: "分区：学习资料" });
    expect(within(dev).getByText("此分区没有匹配的网址")).toBeTruthy();
    expect(within(dev).queryByText("这个分区还没有网址")).toBeNull();
    expect(within(study).getByText("这个分区还没有网址")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看分区 开发工具" }));
    expect(screen.getByText("没有匹配「没有这个网址」的网址。")).toBeTruthy();
    expect(screen.queryByText("这个分区还没有网址")).toBeNull();
  });

  it("可以将网址放到折叠的空分区标题，预览与重复 drop 不写库", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const group = screen.getByRole("region", { name: "分区：学习资料" });
    const title = within(group).getByRole("button", { name: /学习资料/, expanded: true });
    fireEvent.click(title);
    const card = screen.getByRole("button", { name: "打开 GitHub" }).closest("article")!;
    const handle = within(card).getByRole("button", { name: "移动到分区" });
    withPointerDropTarget(title, () => {
      dispatchWebsitePointer(handle, "pointerdown", 0);
      dispatchWebsitePointer(handle, "pointermove", 30);
      expect(group.classList.contains("is-drop-target")).toBe(true);
      expect(navMock.navBrowserUrlsAssign).not.toHaveBeenCalled();
      dispatchWebsitePointer(handle, "pointerup", 30);
      dispatchWebsitePointer(handle, "pointerup", 30);
    });
    await waitFor(() => expect(navMock.navBrowserUrlsAssign).toHaveBeenCalledWith(["gh"], "study"));
    expect(navMock.navBrowserUrlsAssign).toHaveBeenCalledTimes(1);
    expect(group.classList.contains("is-drop-target")).toBe(false);
    expect(title.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(title);
  });

  it("过滤状态下删除分区仍提示全量成员数，只调用删分区命令", async () => {
    storeMock.state.targets.push(navTarget({
      id: "hidden", display_name: "隐藏网址", browser_group_id: "dev", hidden: true,
    }));
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索网址" }), { target: { value: "GitHub" } });
    const group = screen.getByRole("region", { name: "分区：开发工具" });
    fireEvent.click(within(group).getByRole("button", { name: "开发工具 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除分区" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toMatch(/2 个网址.*未分组.*不会删除网址/);
    expect(navMock.navBrowserGroupDelete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "删除分区" }));
    await waitFor(() => expect(navMock.navBrowserGroupDelete).toHaveBeenCalledWith("dev"));
    expect(navMock.navDeleteTarget).not.toHaveBeenCalled();
  });

  it("分区写入成功但刷新失败时，可重试读取且不重复删除", async () => {
    storeMock.state.loadBrowserGroups.mockResolvedValueOnce("error");
    render(<BrowserWorkspace onBack={() => undefined} />);
    const group = screen.getByRole("region", { name: "分区：开发工具" });
    fireEvent.click(within(group).getByRole("button", { name: "开发工具 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除分区" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "删除分区" }));

    await waitFor(() => expect(uiMock.showToast).toHaveBeenLastCalledWith(
      "分区已删除，网址已移到未分组，但列表刷新失败",
      { kind: "warning", action: { label: "重试刷新", run: expect.any(Function) } },
    ));
    expect(uiMock.showToast).not.toHaveBeenCalledWith("分区已删除，网址已移到未分组", { kind: "success" });
    expect(screen.queryByRole("dialog")).toBeNull();

    uiMock.showToast.mock.lastCall?.[1].action.run();
    await waitFor(() => expect(uiMock.showToast).toHaveBeenLastCalledWith("列表已刷新", { kind: "success" }));
    expect(storeMock.state.loadBrowserGroups).toHaveBeenCalledTimes(2);
    expect(storeMock.state.loadTargets).toHaveBeenCalledTimes(2);
    expect(navMock.navBrowserGroupDelete).toHaveBeenCalledTimes(1);
    expect(navMock.navDeleteTarget).not.toHaveBeenCalled();
  });

  it("进入分区视图只显示该分区网址并可返回全部", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "查看分区 开发工具" }));
    expect(screen.getByRole("button", { name: "打开 GitHub" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "打开 内部文档" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "返回全部网址" }));
    expect(screen.getByRole("button", { name: "打开 内部文档" })).toBeTruthy();
  });

  it("Ctrl 多选后批量复制使用未脱敏完整网址", async () => {
    storeMock.state.targets = [
      chrome,
      { ...github, url: "https://github.com/owner/task-dock?token=abc#readme" },
      { ...docs, url: "https://docs.example.com/guide?x=1" },
    ];
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 GitHub" }), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "打开 内部文档" }), { ctrlKey: true });
    const bar = screen.getByRole("toolbar", { name: "已选 2 个" });
    fireEvent.click(within(bar).getByRole("button", { name: "复制网址" }));
    await waitFor(() =>
      expect(clipboardMock.copyText).toHaveBeenCalledWith(
        "https://github.com/owner/task-dock?token=abc#readme\nhttps://docs.example.com/guide?x=1",
      ),
    );
  });

  it("卡片菜单移动到分区复用批量归组服务", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "内部文档 的更多操作" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "移动到「开发工具」" }),
    );
    await waitFor(() =>
      expect(navMock.navBrowserUrlsAssign).toHaveBeenCalledWith(["docs"], "dev"),
    );
    await waitFor(() => expect(storeMock.state.loadTargets).toHaveBeenCalled());
  });
});

/** 取选择器后的第一个声明块（本文件守卫的选择器为平铺声明）。 */
function declarationBlock(css: string, selector: string): string {
  const index = css.indexOf(selector);
  expect(index, `缺少选择器 ${selector}`).toBeGreaterThanOrEqual(0);
  const start = css.indexOf("{", index);
  const end = css.indexOf("}", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return css.slice(start + 1, end);
}

describe("BROWSER-TOOLBAR-01：搜索框吃满整行、结果计数内嵌最右", () => {
  it("计数是搜索框的尾随槽，不再单独占一行右侧的列", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const box = screen.getByRole("textbox", { name: "搜索网址" }).closest(".ui-search");
    expect(box).toBeTruthy();
    const count = within(box as HTMLElement).getByText("2 个网址");
    expect(count.parentElement?.classList.contains("ui-search-trailing")).toBe(true);
    expect(count.parentElement?.parentElement).toBe(box);
  });

  it("搜索框独占行宽，计数不再用 auto margin 推到容器外", () => {
    const search = declarationBlock(browserCss, ".browser-search");
    expect(search).toMatch(/flex:\s*1 1 auto/);
    expect(search).toMatch(/min-width:\s*0/);
    const count = declarationBlock(browserCss, ".browser-count");
    expect(count).not.toMatch(/margin-inline-start:\s*auto/);
    expect(count).toMatch(/white-space:\s*nowrap/);
    expect(browserCss).toMatch(
      /\.browser-search\.ui-search--compact\s*\{[^}]*min-height:\s*var\(--btn-height-lg\)/,
    );
  });

  it("页面左右留白同值，搜索内距与卡片同值", () => {
    const body = declarationBlock(browserCss, ".browser-body");
    expect(body).toMatch(/padding:\s*0 var\(--page-pad-x\)/);
    const search = declarationBlock(browserCss, ".browser-search.ui-search--compact");
    expect(search).toMatch(/padding:\s*0 var\(--card-pad-x\)/);
  });
});

describe("BROWSER-CARD-01：卡片内距走全局卡片 Token", () => {
  it("卡片 16/18 内距，打开区不自加内距且撑满整卡高度", () => {
    const card = declarationBlock(browserCss, ".browser-card");
    expect(card).toContain("padding: var(--card-pad-y) var(--card-pad-x)");
    // `.browser-card-open` 先出现在 `:has(...)` 焦点选择器里，这里锚定声明块本身。
    const start = browserCss.indexOf(".browser-card-open {");
    expect(start).toBeGreaterThanOrEqual(0);
    const open = browserCss.slice(start, browserCss.indexOf("}", start));
    expect(open).toMatch(/padding:\s*0;/);
    expect(open).toContain("align-self: stretch");
  });
});

describe("BROWSER-GM-01：分区管理的外观选择不借用键盘焦点环", () => {
  it("选中色块不画紫色框，靠中性描边 + 色点放大表达选中", () => {
    const active = declarationBlock(browserCss, ".browser-group-manager-color-choice.is-active");
    expect(active).toContain("border-color: var(--border-strong)");
    expect(active).not.toContain("accent");
    expect(active).not.toContain("focus-ring");
    expect(active).not.toContain("box-shadow");
    expect(
      declarationBlock(
        browserCss,
        ".browser-group-manager-color-choice.is-active .browser-group-manager-color-fill",
      ),
    ).toMatch(/width:\s*14px/);
  });
});

describe("BROWSER-GRID-01：网址网格按内容宽度自适应", () => {
  it("使用 auto-fit 与合理最小列宽，不再写死 auto-fill", () => {
    const grid = declarationBlock(browserCss, ".browser-grid");
    expect(grid).toMatch(/grid-template-columns:\s*repeat\(\s*auto-fit/);
    // min(220px, 100%)：窄内容区轨道不撑破容器。
    expect(grid).toMatch(/minmax\(min\(220px,\s*100%\),\s*1fr\)/);
    expect(grid).not.toMatch(/auto-fill/);
    expect(grid).toMatch(/justify-items:\s*center/);
    expect(grid).toMatch(/align-content:\s*start/);
    expect(grid).toMatch(/min-width:\s*0/);
  });

  it("卡片 100% 吃满轨道、不设单卡上限、min-width 0 防横向溢出", () => {
    const card = declarationBlock(browserCss, ".browser-card");
    expect(card).toMatch(/width:\s*100%/);
    expect(card).not.toMatch(/max-width:\s*360px/);
    expect(card).toMatch(/min-width:\s*0/);
  });

  it("没有依赖视口宽度的强制单列规则", () => {
    // 网格只保留一个声明块；任何 @media 里的第二份 .browser-grid 都会破坏
    // 「列数由网格自身内容宽算出」的契约。
    expect((browserCss.match(/\.browser-grid\s*\{/g) ?? []).length).toBe(1);
    expect(browserCss).not.toMatch(/@media[^{]*max-width[^{]*\{[^}]*\.browser-grid/);
  });
});

describe("拖到左栏分区归类（网址）", () => {
  const devGroup = {
    id: "dev",
    name: "开发工具",
    sort_order: 1,
    icon_key: "code",
    color_token: "blue",
    item_count: 1,
  };
  // 与截图同场景：左栏存在一个 0 项分区，空分区同样要能接住拖进来的网址。
  const emptyGroup = {
    id: "study",
    name: "学习资料",
    sort_order: 2,
    icon_key: "book",
    color_token: "green",
    item_count: 0,
  };

  beforeEach(() => {
    storeMock.state.browserGroups = [devGroup, emptyGroup];
    storeMock.state.targets = [
      chrome,
      { ...github, browser_group_id: "dev" },
      docs,
    ];
  });

  it("整卡直接拖（不点手柄）就能落到 0 项分区，命中高亮随松手清除", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const rail = screen.getByRole("button", { name: "查看分区 学习资料" });
    expect(rail.getAttribute("data-rail-drop")).toBe("website-group");
    const open = screen.getByRole("button", { name: "打开 内部文档" });

    withPointerDropTarget(rail, () => {
      dispatchWebsitePointer(open, "pointerdown", 0);
      dispatchWebsitePointer(open, "pointermove", 40);
      expect(rail.classList.contains("is-drop-available")).toBe(true);
      expect(rail.classList.contains("is-drop-target")).toBe(true);
      expect(navMock.navBrowserUrlsAssign).not.toHaveBeenCalled();
      dispatchWebsitePointer(open, "pointerup", 40);
    });

    await waitFor(() => expect(navMock.navBrowserUrlsAssign).toHaveBeenCalledWith(["docs"], "study"));
    expect(navMock.navBrowserUrlsAssign).toHaveBeenCalledTimes(1);
    expect(rail.classList.contains("is-drop-target")).toBe(false);
    expect(rail.classList.contains("is-drop-available")).toBe(false);

    // 松手后浏览器补发的指针 click 不能当成「打开网址」
    fireEvent.click(open, { detail: 1 });
    expect(navMock.navNavigate).not.toHaveBeenCalled();
  });

  it("已经在目标分区里的卡片拖回该分区：不写库也不亮落点", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const rail = screen.getByRole("button", { name: "查看分区 开发工具" });
    const open = screen.getByRole("button", { name: "打开 GitHub" });

    withPointerDropTarget(rail, () => {
      dispatchWebsitePointer(open, "pointerdown", 0);
      dispatchWebsitePointer(open, "pointermove", 40);
      expect(rail.classList.contains("is-drop-target")).toBe(false);
      dispatchWebsitePointer(open, "pointerup", 40);
    });

    await waitFor(() => expect(rail.classList.contains("is-drop-available")).toBe(false));
    expect(navMock.navBrowserUrlsAssign).not.toHaveBeenCalled();
  });

  it("拖到「全部网址」这类视图条目：零写入", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const rail = within(document.querySelector<HTMLElement>(".browser-rail")!)
      .getByRole("button", { name: /全部网址/ });
    expect(rail.hasAttribute("data-rail-drop")).toBe(false);
    const open = screen.getByRole("button", { name: "打开 内部文档" });

    withPointerDropTarget(rail, () => {
      dispatchWebsitePointer(open, "pointerdown", 0);
      dispatchWebsitePointer(open, "pointermove", 40);
      expect(rail.classList.contains("is-drop-target")).toBe(false);
      dispatchWebsitePointer(open, "pointerup", 40);
    });

    expect(navMock.navBrowserUrlsAssign).not.toHaveBeenCalled();
    expect(navMock.navNavigate).not.toHaveBeenCalled();
  });

  it("拖到分组区块标题仍按原路径归入（左栏不是唯一入口）", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const board = screen.getByRole("region", { name: "分区：学习资料" });
    const title = within(board).getByRole("button", { name: /学习资料/, expanded: true });
    const open = screen.getByRole("button", { name: "打开 内部文档" });

    withPointerDropTarget(title, () => {
      dispatchWebsitePointer(open, "pointerdown", 0);
      dispatchWebsitePointer(open, "pointermove", 40);
      expect(board.classList.contains("is-drop-target")).toBe(true);
      dispatchWebsitePointer(open, "pointerup", 40);
    });

    await waitFor(() => expect(navMock.navBrowserUrlsAssign).toHaveBeenCalledWith(["docs"], "study"));
  });
});
