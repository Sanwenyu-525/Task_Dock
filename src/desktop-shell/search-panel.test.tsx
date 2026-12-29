/**
 * @vitest-environment jsdom
 */
//! 独立搜索面板组件测试：空状态分区、本地过滤、键盘导航、Esc 两级关闭、
//! 范围标签、内容失败重试与不支持类型提示。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const globalSearchMock = vi.hoisted(() => vi.fn());

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    desktopShellApps: vi.fn(),
    desktopShellInstalledApps: vi.fn(async () => []),
    desktopShellDesktopFiles: vi.fn(),
    desktopShellSearchHistory: vi.fn(async () => []),
    desktopShellRecordSearch: vi.fn(async (keyword: string) => [keyword]),
    desktopShellClearSearchHistory: vi.fn(async () => []),
    desktopShellLaunch: vi.fn(async () => ({ success: true })),
    desktopShellCloseMenu: vi.fn(async () => ({})),
    desktopShellOpenPanel: vi.fn(async () => ({})),
    desktopShellOpenUrl: vi.fn(async () => undefined),
    desktopShellSystemAction: vi.fn(async () => undefined),
    desktopShellStatus: vi.fn(async () => ({ active_panel: null })),
    desktopShellSetFlyoutMetrics: vi.fn(async () => true),
    desktopShellSetMenuHeight: vi.fn(async () => true),
    desktopShellMetrics: vi.fn(async () => ({ user_name: "测试账户" })),
    onDesktopShellMenuVisibility: vi.fn(async () => () => {}),
    onDesktopShellPanel: vi.fn(async () => () => {}),
    getSettings: vi.fn(async () => ({ theme: "light", visual_preset: null })),
    onSettingsChanged: vi.fn(async () => () => {}),
    fsOpen: vi.fn(async () => undefined),
    onDesktopShellAppsChanged: vi.fn(async () => () => {}),
  };
});

vi.mock("../lib/bridge/desktopLayer", () => ({
  desktopLayerOpenInWorkbench: vi.fn(async () => undefined),
}));

vi.mock("../lib/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/navigation")>();
  return { ...actual, navAppIcon: vi.fn(async () => null) };
});

vi.mock("../lib/globalSearchBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/globalSearchBridge")>();
  return { ...actual, globalSearch: globalSearchMock };
});

import SearchPanel from "./panels/SearchPanel";
import FlyoutApp from "./FlyoutApp";
import {
  desktopShellApps,
  desktopShellClearSearchHistory,
  desktopShellCloseMenu,
  desktopShellDesktopFiles,
  desktopShellInstalledApps,
  desktopShellLaunch,
  desktopShellOpenUrl,
  desktopShellRecordSearch,
  desktopShellSearchHistory,
  desktopShellStatus,
  desktopShellSetFlyoutMetrics,
  fsOpen,
  onDesktopShellAppsChanged,
  onDesktopShellPanel,
  type DesktopShellPanelEvent,
  type DesktopShellApp,
} from "../lib/bridge";
import { desktopLayerOpenInWorkbench } from "../lib/bridge/desktopLayer";
import type { DesktopFileItem } from "../lib/bridge/desktopLayer";
import type { GlobalSearchResult } from "../lib/globalSearchBridge";

function makeResult(id: string, category: string, title: string): GlobalSearchResult {
  return {
    id,
    category,
    kind: "task",
    title,
    subtitle: "",
    snippet: "",
    occurred_at: null,
    status: null,
    priority: null,
    target_id: null,
    parent_id: null,
    workspace_project_id: null,
  };
}

const appsData = {
  dock: [
    {
      target_id: "wechat",
      display_name: "微信",
      category: "即时通信",
      favorite: true,
      search_keys: ["微信", "wechat", "wx"],
      last_used_at: null,
      use_count: 2,
      running: true,
      is_foreground: true,
      is_pinned: true,
      windows: [],
    },
  ],
  pinned: [
    {
      target_id: "wechat",
      display_name: "微信",
      category: "即时通信",
      favorite: true,
      search_keys: ["微信", "wechat", "wx"],
      last_used_at: null,
      use_count: 2,
      running: true,
      is_foreground: true,
    },
    {
      target_id: "vscode",
      display_name: "VS Code",
      category: "开发工具",
      favorite: true,
      search_keys: ["vs code", "vscode", "code"],
      last_used_at: null,
      use_count: 5,
      running: false,
      is_foreground: false,
    },
  ],
  recent: [],
  all: [
    {
      target_id: "wechat",
      display_name: "微信",
      category: "即时通信",
      favorite: true,
      search_keys: ["微信", "wechat", "wx"],
      last_used_at: null,
      use_count: 2,
      running: true,
      is_foreground: true,
    },
    {
      target_id: "vscode",
      display_name: "VS Code",
      category: "开发工具",
      favorite: true,
      search_keys: ["vs code", "vscode", "code"],
      last_used_at: null,
      use_count: 5,
      running: false,
      is_foreground: false,
    },
  ],
  total_apps: 2,
};

const fileItems: DesktopFileItem[] = [
  {
    id: "f1",
    name: "Contract.pdf",
    ext: "pdf",
    zone: "docs",
    auto_zone: "docs",
    path: "C:\\Desktop\\Contract.pdf",
    size: 2048,
    modified_ms: 300,
    is_dir: false,
  },
  {
    id: "f2",
    name: "Notes.txt",
    ext: "txt",
    zone: "inbox",
    auto_zone: "inbox",
    path: "C:\\Desktop\\Notes.txt",
    size: 1024,
    modified_ms: 100,
    is_dir: false,
  },
  {
    id: "f3",
    name: "Project",
    ext: "",
    zone: "dev",
    auto_zone: "dev",
    path: "C:\\Desktop\\Project",
    size: 0,
    modified_ms: 200,
    is_dir: true,
  },
];

/** 结果区（role=option）中按名称定位行；预览栏同名不参与匹配。 */
function optionRow(name: string): HTMLElement {
  const rows = screen.getAllByRole("option");
  const row = rows.find((el) => el.textContent?.includes(name));
  if (!row) throw new Error(`结果行未找到：${name}`);
  return row;
}

function section(name: string): HTMLElement {
  const head = screen.getByText(name);
  const section = head.closest("section");
  if (!section) throw new Error(`区块未找到：${name}`);
  return section;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

function installCommonMocks() {
  vi.mocked(desktopShellApps).mockResolvedValue(appsData);
  vi.mocked(desktopShellDesktopFiles).mockResolvedValue({ items: fileItems, user_desktop: null, public_desktop: null });
  vi.mocked(desktopShellSearchHistory).mockReset().mockResolvedValue(["微信", "笔记"]);
  vi.mocked(desktopShellRecordSearch).mockReset().mockImplementation(async keyword => [keyword]);
  vi.mocked(desktopShellClearSearchHistory).mockReset().mockResolvedValue([]);
  globalSearchMock.mockResolvedValue({
    query: "",
    groups: [],
    total_returned: 0,
  });
}

beforeEach(() => {
  installCommonMocks();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("空状态", () => {
  it("展示最近搜索、推荐应用、最近文件与快捷操作", async () => {
    render(<SearchPanel />);

    await screen.findByText("推荐应用");
    const historySection = section("最近搜索");
    expect(historySection.textContent).toContain("微信");
    expect(historySection.textContent).toContain("笔记");

    const appSection = section("推荐应用");
    expect(appSection.textContent).toContain("微信");
    expect(appSection.textContent).toContain("VS Code");

    const fileSection = section("最近文件");
    expect(fileSection.textContent).toContain("Contract.pdf");
    expect(fileSection.textContent).toContain("Notes.txt");

    const actionSection = section("快捷操作");
    expect(actionSection.textContent).toContain("任务栏设置");
    expect(actionSection.textContent).toContain("声音输出");
    expect(actionSection.textContent).toContain("电源与电池");
    expect(actionSection.textContent).toContain("Wi‑Fi 网络");
    expect(actionSection.textContent).toContain("锁定桌面");
    expect(actionSection.textContent).toContain("任务管理器");
    expect(actionSection.textContent).toContain("所有设置");
  });

  it("无历史时不显示最近搜索区块", async () => {
    vi.mocked(desktopShellSearchHistory).mockResolvedValue([]);
    render(<SearchPanel />);
    await screen.findByText("推荐应用");
    expect(screen.queryByText("最近搜索")).toBeNull();
    expect(screen.queryByText("笔记")).toBeNull();
  });

  it("搜索面板清除持久化失败时保留真实历史和明确重试", async () => {
    const user = userEvent.setup();
    vi.mocked(desktopShellClearSearchHistory).mockRejectedValueOnce(new Error("clear store denied"));
    render(<SearchPanel />);
    await screen.findByText("最近搜索");

    await user.click(screen.getByRole("button", { name: "清除" }));
    expect((await screen.findByRole("alert")).textContent).toContain("清除搜索历史失败，请重试");
    expect(section("最近搜索").textContent).toContain("微信");
    expect(section("最近搜索").textContent).toContain("笔记");
    await user.click(screen.getByRole("button", { name: "清除" }));
    await waitFor(() => expect(desktopShellClearSearchHistory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("最近搜索")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("历史读取失败不伪装空状态，保留已确认列表并在明确重试成功后才显示为空", async () => {
    const user = userEvent.setup();
    vi.mocked(desktopShellSearchHistory)
      .mockResolvedValueOnce(["上次确认的搜索"])
      .mockRejectedValueOnce(new Error("PRIVATE_HISTORY_DB_DETAIL"))
      .mockResolvedValueOnce([]);
    const first = render(<SearchPanel />);
    await screen.findByRole("button", { name: "上次确认的搜索" });
    first.unmount();
    render(<SearchPanel />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("读取搜索历史失败");
    expect(alert.textContent).not.toContain("PRIVATE_HISTORY_DB_DETAIL");
    expect(section("最近搜索").textContent).toContain("上次确认的搜索");
    await user.click(screen.getByRole("button", { name: "重试读取" }));
    await waitFor(() => expect(desktopShellSearchHistory).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByText("最近搜索")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("打开软件后的搜索记录保存失败不显示成已保存，明确重试才再次写入", async () => {
    const user = userEvent.setup();
    vi.mocked(desktopShellSearchHistory).mockResolvedValue(["已确认词"]);
    vi.mocked(desktopShellRecordSearch)
      .mockRejectedValueOnce(new Error("PRIVATE_RECORD_DB_DETAIL"))
      .mockResolvedValueOnce(["vs", "已确认词"]);
    render(<SearchPanel />);
    await screen.findByRole("button", { name: "已确认词" });
    const input = screen.getByRole("textbox");
    await user.type(input, "vs");
    await waitFor(() => expect(optionRow("VS Code")).toBeTruthy());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(desktopShellRecordSearch).toHaveBeenCalledWith("vs"));
    await user.clear(input);
    expect.soft(screen.queryByRole("button", { name: /^vs$/ })).toBeNull();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("记录搜索历史失败");
    expect(alert.textContent).not.toContain("PRIVATE_RECORD_DB_DETAIL");
    expect(section("最近搜索").textContent).toContain("已确认词");
    expect(screen.queryByRole("button", { name: /^vs$/ })).toBeNull();
    expect(desktopShellRecordSearch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "重试记录" }));
    expect(await screen.findByRole("button", { name: /^vs$/ })).toBeTruthy();
    expect(desktopShellRecordSearch).toHaveBeenCalledTimes(2);
    expect(desktopShellRecordSearch).toHaveBeenLastCalledWith("vs");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("本地过滤", () => {
  it("输入文件名只命中对应文件", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await screen.findByText("推荐应用");

    await user.type(screen.getByRole("textbox"), "pdf");
    await waitFor(() => expect(optionRow("Contract.pdf")).toBeTruthy());
    expect(screen.queryByText("Notes.txt")).toBeNull();
    expect(screen.queryByText("Project")).toBeNull();
  });

  it("应用按名称 / 拼音关键词本地过滤", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await screen.findByText("推荐应用");

    await user.type(screen.getByRole("textbox"), "微信");
    await waitFor(() => expect(optionRow("微信")).toBeTruthy());
    expect(screen.queryByText("VS Code")).toBeNull();
  });
});

describe("键盘导航", () => {
  it("Enter 打开当前高亮应用并记录搜索历史", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await screen.findByText("推荐应用");

    await user.type(screen.getByRole("textbox"), "微信");
    await waitFor(() => expect(optionRow("微信")).toBeTruthy());

    await user.keyboard("{Enter}");
    await waitFor(() => expect(desktopShellLaunch).toHaveBeenCalledWith("wechat"));
    expect(desktopShellRecordSearch).toHaveBeenCalledWith("微信");
  });

  it("已选中的内容结果在延迟应用索引插入新结果后仍由 Enter 打开原对象", async () => {
    const installed = deferred<DesktopShellApp[]>();
    vi.mocked(desktopShellInstalledApps).mockReturnValueOnce(installed.promise);
    globalSearchMock.mockResolvedValue({
      query: "vs",
      groups: [{ category: "tasks", has_more: false, items: [makeResult("selected-task", "tasks", "VS 工作项")] }],
      total_returned: 1,
    });
    const user = userEvent.setup();
    render(<SearchPanel />);
    await waitFor(() => expect(section("推荐应用").textContent).toContain("VS Code"));
    await user.type(screen.getByRole("textbox"), "vs");
    await waitFor(() => expect(optionRow("VS 工作项")).toBeTruthy());
    await user.keyboard("{ArrowDown}");
    expect(optionRow("VS 工作项").getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      installed.resolve([{
        target_id: "installed:vs-analyzer",
        app_key: "vs-analyzer",
        display_name: "VS Analyzer",
        exe_path: "C:\\Fixture\\VSAnalyzer.exe",
        category: "工具", favorite: false, search_keys: ["vs analyzer"],
        last_used_at: null, use_count: 0, running: false, is_foreground: false,
      }]);
    });
    await waitFor(() => expect(optionRow("VS Analyzer")).toBeTruthy());
    expect.soft(optionRow("VS 工作项").getAttribute("aria-selected")).toBe("true");
    expect.soft(optionRow("VS Analyzer").getAttribute("aria-selected")).toBe("false");
    await user.keyboard("{Enter}");
    expect.soft(desktopShellLaunch).not.toHaveBeenCalled();
    expect(desktopLayerOpenInWorkbench).toHaveBeenCalledWith(expect.objectContaining({
      tab: "tasks", locate: expect.objectContaining({ id: "selected-task", keyword: "vs" }),
    }), expect.any(Number));
  });

  it("已选对象从当前查询中消失时不退回其他应用、内容或网页并误执行 Enter", async () => {
    globalSearchMock.mockResolvedValue({
      query: "vs",
      groups: [{ category: "tasks", has_more: false, items: [makeResult("remaining-task", "tasks", "VS 后续任务")] }],
      total_returned: 1,
    });
    const user = userEvent.setup();
    render(<SearchPanel />);
    await waitFor(() => expect(section("推荐应用").textContent).toContain("VS Code"));
    await user.type(screen.getByRole("textbox"), "vs");
    await waitFor(() => expect(optionRow("VS 后续任务")).toBeTruthy());
    await user.keyboard("{ArrowDown}");
    expect(optionRow("VS 后续任务").getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowUp}");
    expect(optionRow("VS Code").getAttribute("aria-selected")).toBe("true");

    const notify = vi.mocked(onDesktopShellAppsChanged).mock.calls.at(-1)?.[0];
    expect(notify).toBeDefined();
    const changed = deferred<Awaited<ReturnType<typeof desktopShellApps>>>();
    vi.mocked(desktopShellApps).mockReturnValueOnce(changed.promise);
    act(() => { notify?.(); });
    await act(async () => { changed.resolve({ dock: [], pinned: [], recent: [], all: [], total_apps: 0 }); });
    await waitFor(() => expect(screen.getAllByRole("option").every(el => !el.textContent?.includes("VS Code"))).toBe(true));
    expect.soft(optionRow("VS 后续任务").getAttribute("aria-selected")).toBe("false");
    await user.keyboard("{Enter}");
    expect.soft(desktopShellLaunch).not.toHaveBeenCalled();
    expect.soft(desktopShellOpenUrl).not.toHaveBeenCalled();
    expect(desktopLayerOpenInWorkbench).not.toHaveBeenCalled();

    await user.keyboard("{ArrowDown}");
    expect(optionRow("VS 后续任务").getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Enter}");
    expect(desktopLayerOpenInWorkbench).toHaveBeenCalledWith(expect.objectContaining({
      tab: "tasks", locate: expect.objectContaining({ id: "remaining-task", keyword: "vs" }),
    }), expect.any(Number));
  });

  it("输入关键词后提供网页搜索行，Enter 用默认浏览器打开并记录历史", async () => {
    const user = userEvent.setup();
    render(<SearchPanel session={{sessionId:"current-web",isCurrent:()=>true}} />);
    await screen.findByText("推荐应用");

    await user.type(screen.getByRole("textbox"), "taskdock");
    const row = await screen.findByTestId("ds-sp-web-row");
    expect(row.textContent).toContain("taskdock");
    expect(row.textContent).toContain("Bing");

    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(desktopShellOpenUrl).toHaveBeenCalledWith("https://www.bing.com/search?q=taskdock"),
    );
    await waitFor(() => expect(desktopShellCloseMenu).toHaveBeenCalledWith("current-web"));
    expect(desktopShellRecordSearch).toHaveBeenCalledWith("taskdock");
  });

  it("Esc 先清空关键词，再 Esc 关闭面板", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await screen.findByText("推荐应用");

    const input = screen.getByRole("textbox") as HTMLInputElement;
    await user.type(input, "微信");
    await waitFor(() => expect(input.value).toBe("微信"));

    await user.keyboard("{Escape}");
    expect(input.value).toBe("");
    expect(desktopShellCloseMenu).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(desktopShellCloseMenu).toHaveBeenCalled());
  });

  it("search does not report viewport-constrained geometry back to the native window", async () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() =>
      ({ x: 0, y: 0, width: 676, height: 460, top: 0, left: 0, right: 676, bottom: 460, toJSON: () => ({}) }) as DOMRect);
    try {
      vi.mocked(desktopShellStatus).mockResolvedValueOnce({ active_panel: "search" } as never);
      const { container } = render(<FlyoutApp />);
      const input = await screen.findByRole("textbox");
      expect(container.querySelector(".ds-flyout-root.panel-search > .ds-sp-panel")).not.toBeNull();
      fireEvent.change(input, { target: { value: "微信" } });
      await waitFor(() => expect((input as HTMLInputElement).value).toBe("微信"));
      expect(desktopShellSetFlyoutMetrics).not.toHaveBeenCalled();
    } finally {
      rect.mockRestore();
    }
  });
  it("共享浮层内 Esc 遵循面板已消费标记：先清空关键词，再收起浮层", async () => {
    const user = userEvent.setup();
    vi.mocked(desktopShellStatus).mockResolvedValueOnce({ active_panel: "search" } as never);
    render(<FlyoutApp />);
    const input = (await screen.findByRole("textbox")) as HTMLInputElement;
    await user.type(input, "微信");
    await waitFor(() => expect(input.value).toBe("微信"));

    await user.keyboard("{Escape}");
    expect(input.value).toBe("");
    expect(desktopShellCloseMenu).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(desktopShellCloseMenu).toHaveBeenCalled());
  });
});

describe("范围标签", () => {
  it("切换到文件范围只显示文件；无命中分类标签禁用", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await screen.findByText("推荐应用");

    await user.type(screen.getByRole("textbox"), "pdf");
    await waitFor(() => expect(optionRow("Contract.pdf")).toBeTruthy());

    const fileTab = screen.getByRole("button", { name: /文件/ });
    await user.click(fileTab);
    await waitFor(() => expect(fileTab.classList.contains("is-active")).toBe(true));
    expect(optionRow("Contract.pdf")).toBeTruthy();
    expect(screen.queryByText("微信")).toBeNull();

    // 关键词不命中任何应用，「应用」标签禁用。
    const appTab = screen.getByRole("button", { name: /应用/ });
    expect(appTab.hasAttribute("disabled")).toBe(true);
  });
});

describe("Task Dock 内容", () => {
  it("内容失败显示错误与重试；重试成功后展示结果", async () => {
    globalSearchMock.mockRejectedValue(new Error("网络不可用"));
    const user = userEvent.setup();
    render(<SearchPanel />);
    await screen.findByText("推荐应用");

    await user.type(screen.getByRole("textbox"), "任务");
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());

    globalSearchMock.mockResolvedValue({
      query: "任务",
      groups: [{ category: "task", has_more: false, items: [{ ...makeResult("t1", "task", "本周任务"), subtitle: "2 条待办" }] }],
      total_returned: 1,
    });
    await user.click(screen.getByRole("button", { name: /重试/ }));
    await waitFor(() => expect(optionRow("本周任务")).toBeTruthy());
  });

  it("不支持打开的类型如实提示，不调用工作台", async () => {
    globalSearchMock.mockResolvedValue({
      query: "神秘",
      groups: [{ category: "unsupported", has_more: false, items: [makeResult("u1", "unsupported", "未知对象")] }],
      total_returned: 1,
    });
    const user = userEvent.setup();
    render(<SearchPanel />);
    await screen.findByText("推荐应用");

    await user.type(screen.getByRole("textbox"), "神秘");
    await waitFor(() => expect(optionRow("未知对象")).toBeTruthy());

    // 直接点击该内容行，避免与本地误命中行混淆。
    await user.click(optionRow("未知对象"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(desktopLayerOpenInWorkbench).not.toHaveBeenCalled();
  });

  it("文件点击经系统默认应用打开并记录历史", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await screen.findByText("推荐应用");

    await user.type(screen.getByRole("textbox"), "pdf");
    await waitFor(() => expect(optionRow("Contract.pdf")).toBeTruthy());

    await user.click(optionRow("Contract.pdf"));
    await waitFor(() => expect(fsOpen).toHaveBeenCalledWith("C:\\Desktop\\Contract.pdf"));
    expect(desktopShellRecordSearch).toHaveBeenCalledWith("pdf");
  });
});

describe("R12 搜索应用索引读取与重试", () => {
  afterEach(() => { vi.mocked(desktopShellInstalledApps).mockReset().mockResolvedValue([]); });
  it("加载已安装应用失败保留其他应用及当前搜索，明确重读后展示新结果", async () => {
    const recovered: DesktopShellApp = {
      target_id:"installed:vs-helper", app_key:"vs-helper", display_name:"VS 附加应用",
      category:"工具", favorite:false, search_keys:["vs","VS 附加应用"], last_used_at:null,
      use_count:0, running:false, is_foreground:false,
    };
    vi.mocked(desktopShellInstalledApps).mockReset()
      .mockRejectedValueOnce(new Error("PRIVATE_INDEX_PATH")).mockResolvedValueOnce([recovered]);
    render(<SearchPanel focusSearchOnMount={false} />);
    const input=await screen.findByRole("textbox");
    fireEvent.change(input,{target:{value:"vs"}});
    const known=await waitFor(()=>optionRow("VS Code"));
    expect((await screen.findByRole("alert")).textContent).toContain("读取已安装应用索引失败");
    expect(screen.getByRole("alert").textContent).not.toContain("PRIVATE_INDEX_PATH");
    // 明确选择原应用；自动首选本来就允许随完整结果补齐而调整（R9契约）。
    fireEvent.mouseEnter(known);
    expect(known.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("button",{name:"重试应用索引"}));
    await waitFor(()=>expect(optionRow("VS 附加应用")).toBeTruthy());
    expect(optionRow("VS Code").getAttribute("aria-selected")).toBe("true");
    expect((input as HTMLInputElement).value).toBe("vs");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(desktopShellInstalledApps).toHaveBeenCalledTimes(2);
  });
});

describe("R11 真实共享浮层迟到打开回执", () => {
  let emitPanel!: (payload: DesktopShellPanelEvent) => void;
  let transition = 0;
  let activeSession: string | null = null;
  let activePanel: DesktopShellPanelEvent["panel"] = null;
  const event = (panel: DesktopShellPanelEvent["panel"]) => {
    const previous = activeSession;
    activePanel = panel;
    transition++;
    activeSession = panel ? `session-${transition}` : null;
    emitPanel({panel, open: panel !== null, focusSearch:false,
      sessionId: panel ? activeSession : previous, transitionSeq:String(transition)});
  };
  const emit = async (panel: DesktopShellPanelEvent["panel"]) => {
    await act(async () => event(panel));
  };
  beforeEach(() => {
    transition = 0;
    activeSession = null;
    activePanel = null;
    vi.mocked(desktopLayerOpenInWorkbench).mockReset().mockResolvedValue({request_id:1,created:false});
    vi.mocked(desktopShellOpenUrl).mockReset().mockResolvedValue(undefined);
    vi.mocked(desktopShellLaunch).mockReset().mockResolvedValue({success:true});
    vi.mocked(desktopShellStatus).mockReset().mockResolvedValue({active_panel:null,active_panel_session:null,panel_transition_seq:"0"} as never);
    vi.mocked(desktopShellCloseMenu).mockReset();
    vi.mocked(onDesktopShellPanel).mockReset();
  });
  const setupFlyout = async (panel: "menu" | "search") => {
    vi.mocked(onDesktopShellPanel).mockImplementation(async handler => { emitPanel = handler; return () => {}; });
    vi.mocked(desktopShellCloseMenu).mockImplementation(async expected => {
      if (!expected || expected === activeSession) event(null);
      return {active_panel:activePanel,active_panel_session:activeSession,panel_transition_seq:String(transition)} as Awaited<ReturnType<typeof desktopShellCloseMenu>>;
    });
    render(<FlyoutApp />);
    await waitFor(() => expect(onDesktopShellPanel).toHaveBeenCalled());
    await emit(panel);
    const input = await screen.findByRole("textbox");
    return input;
  };

  const openTask = async (input: HTMLElement) => {
    globalSearchMock.mockResolvedValue({
      query:"迟到任务",
      groups:[{category:"tasks",has_more:false,items:[makeResult("late-task","tasks","迟到任务")]}],
      total_returned:1,
    });
    fireEvent.change(input,{target:{value:"迟到任务"}});
    const taskRow = await waitFor(() => {
      const row = screen.getAllByRole("option").find(el =>
        el.getAttribute("data-testid") !== "ds-sp-web-row" && el.textContent?.includes("迟到任务"));
      expect(row).toBeTruthy();
      return row!;
    });
    fireEvent.click(taskRow);
    await waitFor(() => expect(desktopLayerOpenInWorkbench).toHaveBeenCalledWith(
      expect.objectContaining({tab:"tasks",locate:expect.objectContaining({id:"late-task"})}),expect.any(Number)));
  };

  it.each(["menu","search"] as const)("%s旧内容打开成功不得关闭新浮层", async panel => {
    const pending = deferred<Awaited<ReturnType<typeof desktopLayerOpenInWorkbench>>>();
    vi.mocked(desktopLayerOpenInWorkbench).mockImplementationOnce(() => pending.promise);
    const input = await setupFlyout(panel);
    await openTask(input);
    expect(desktopShellCloseMenu).not.toHaveBeenCalled();
    const next = panel === "menu" ? "search" : "menu";
    await emit(next);
    const newInput = await screen.findByRole("textbox");
    expect(newInput).not.toBe(input);
    fireEvent.change(newInput,{target:{value:"新面板内容"}});
    await act(async () => pending.resolve({request_id:1,created:false}));
    await waitFor(() => expect(desktopShellRecordSearch).toHaveBeenCalledWith("迟到任务"));
    expect({
      closeCalls:vi.mocked(desktopShellCloseMenu).mock.calls.length,
      newPanel:document.querySelector(".ds-flyout-root")?.classList.contains("panel-"+next),
      value:(screen.queryByRole("textbox") as HTMLInputElement | null)?.value ?? null,
    }).toEqual({closeCalls:0,newPanel:true,value:"新面板内容"});
  });

  it("搜索旧网页打开回执不得关闭已重新打开的开始菜单", async () => {
    const pending = deferred<void>();
    vi.mocked(desktopShellOpenUrl).mockImplementationOnce(() => pending.promise);
    const input = await setupFlyout("search");
    fireEvent.change(input,{target:{value:"probe-r11-no-real-url"}});
    fireEvent.click(await screen.findByTestId("ds-sp-web-row"));
    await waitFor(() => expect(desktopShellOpenUrl).toHaveBeenCalledTimes(1));
    expect(desktopShellCloseMenu).not.toHaveBeenCalled();
    await emit("menu");
    const newInput = await screen.findByRole("textbox");
    expect(newInput).not.toBe(input);
    fireEvent.change(newInput,{target:{value:"保留新查询"}});
    await act(async () => pending.resolve(undefined));
    await waitFor(() => expect(desktopShellRecordSearch).toHaveBeenCalledWith("probe-r11-no-real-url"));
    expect({
      closeCalls:vi.mocked(desktopShellCloseMenu).mock.calls.length,
      menu:document.querySelector(".ds-flyout-root")?.classList.contains("panel-menu"),
      value:(screen.queryByRole("textbox") as HTMLInputElement | null)?.value ?? null,
    }).toEqual({closeCalls:0,menu:true,value:"保留新查询"});
  });

  it("当前面板正常完成内容打开仍关闭自己并记录搜索", async () => {
    const pending = deferred<Awaited<ReturnType<typeof desktopLayerOpenInWorkbench>>>();
    vi.mocked(desktopLayerOpenInWorkbench).mockImplementationOnce(() => pending.promise);
    const input = await setupFlyout("menu");
    await openTask(input);
    await act(async () => pending.resolve({request_id:1,created:false}));
    await waitFor(() => expect(desktopShellCloseMenu).toHaveBeenCalledWith("session-1"));
    expect(desktopShellCloseMenu).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(desktopShellRecordSearch).toHaveBeenCalledWith("迟到任务");
  });

  it("同kind新会话的真实事件在React提交前已撤销旧回执关闭资格", async () => {
    const pending = deferred<Awaited<ReturnType<typeof desktopLayerOpenInWorkbench>>>();
    vi.mocked(desktopLayerOpenInWorkbench).mockImplementationOnce(() => pending.promise);
    const input = await setupFlyout("menu");
    await openTask(input);
    await act(async () => {
      event("menu");
      // 此时同一 act 批次中的旧 React DOM 尚未卸载。
      expect(screen.getByRole("textbox")).toBe(input);
      pending.resolve({request_id:1,created:false});
      await Promise.resolve();
    });
    expect(desktopShellCloseMenu).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).not.toBe(input);
    expect(activeSession).toBe("session-2");
    await waitFor(() => expect(desktopShellRecordSearch).toHaveBeenCalledWith("迟到任务"));
  });

  it("当前应用启动失败留原面板并真实反馈，重复Enter只发一笔，下一次合法执行可重试", async () => {
    const failure = deferred<Awaited<ReturnType<typeof desktopShellLaunch>>>();
    vi.mocked(desktopShellLaunch).mockImplementationOnce(() => failure.promise);
    const input = await setupFlyout("menu");
    fireEvent.change(input, {target:{value:"微信"}});
    await screen.findByRole("option",{name:/微信/});
    await act(async () => {
      fireEvent.keyDown(input,{key:"Enter"});
      fireEvent.keyDown(input,{key:"Enter"});
    });
    expect(desktopShellLaunch).toHaveBeenCalledTimes(1);
    expect(desktopShellLaunch).toHaveBeenCalledWith("wechat","session-1");
    await act(async () => failure.resolve({success:false,reason:"测试启动失败"}));
    expect((await screen.findByRole("alert")).textContent).toContain("测试启动失败");
    expect(screen.getByRole("textbox")).toBe(input);
    expect(desktopShellCloseMenu).not.toHaveBeenCalled();
    expect(desktopShellRecordSearch).not.toHaveBeenCalled();
    fireEvent.keyDown(input,{key:"Enter"});
    await waitFor(() => expect(desktopShellLaunch).toHaveBeenCalledTimes(2));
    expect(desktopShellLaunch).toHaveBeenLastCalledWith("wechat","session-1");
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(desktopShellRecordSearch).toHaveBeenCalledWith("微信"));
  });

  it("当前面板手动关闭不阻塞旧已授权打开：合法历史保留，不能再发自动close", async () => {
    const pending = deferred<Awaited<ReturnType<typeof desktopLayerOpenInWorkbench>>>();
    vi.mocked(desktopLayerOpenInWorkbench).mockImplementationOnce(() => pending.promise);
    const input = await setupFlyout("menu");
    await openTask(input);
    fireEvent.keyDown(input,{key:"Escape"});
    await waitFor(() => expect(desktopShellCloseMenu).toHaveBeenCalledWith("session-1"));
    expect(screen.queryByRole("textbox")).toBeNull();
    await emit("search");
    const fresh = await screen.findByRole("textbox");
    fireEvent.change(fresh,{target:{value:"手动关闭后新查询"}});
    await act(async () => pending.resolve({request_id:1,created:false}));
    await waitFor(() => expect(desktopShellRecordSearch).toHaveBeenCalledWith("迟到任务"));
    expect(desktopShellCloseMenu).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("手动关闭后新查询");
  });

  it("网页直接点击与Enter共用同步占位 guard，不在同一会话重复打开", async () => {
    const pending = deferred<void>();
    vi.mocked(desktopShellOpenUrl).mockImplementationOnce(() => pending.promise);
    const input = await setupFlyout("search");
    fireEvent.change(input,{target:{value:"probe-r11-repeat"}});
    const web = await screen.findByTestId("ds-sp-web-row");
    await act(async () => {
      fireEvent.click(web);
      fireEvent.keyDown(input,{key:"Enter"});
      fireEvent.click(web);
    });
    expect(desktopShellOpenUrl).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(undefined));
    await waitFor(() => expect(desktopShellCloseMenu).toHaveBeenCalledWith("session-1"));
    expect(desktopShellCloseMenu).toHaveBeenCalledTimes(1);
    expect(desktopShellRecordSearch).toHaveBeenCalledWith("probe-r11-repeat");
  });
  it("旧应用失败回执不会向新搜索面板显示错误", async () => {
    const failure = deferred<Awaited<ReturnType<typeof desktopShellLaunch>>>();
    vi.mocked(desktopShellLaunch).mockImplementationOnce(() => failure.promise);
    const input = await setupFlyout("menu");
    fireEvent.change(input, {target:{value:"微信"}});
    await screen.findByRole("option",{name:/微信/});
    fireEvent.keyDown(input,{key:"Enter"});
    await waitFor(() => expect(desktopShellLaunch).toHaveBeenCalledWith("wechat","session-1"));
    await emit("search");
    const newInput = await screen.findByRole("textbox");
    fireEvent.change(newInput,{target:{value:"保留我的新输入"}});
    await act(async () => failure.resolve({success:false,reason:"旧启动错误"}));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(desktopShellCloseMenu).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("保留我的新输入");
  });

  it("旧协议缺少可信token时不允许异步自动关闭，但明确手动Escape仍有效", async () => {
    render(<SearchPanel session={{sessionId:null,isCurrent:()=>true}} />);
    const input = await screen.findByRole("textbox");
    fireEvent.change(input,{target:{value:"probe-r11-missing-token"}});
    fireEvent.click(await screen.findByTestId("ds-sp-web-row"));
    await waitFor(() => expect(desktopShellRecordSearch).toHaveBeenCalledWith("probe-r11-missing-token"));
    expect(desktopShellCloseMenu).not.toHaveBeenCalled();
    fireEvent.keyDown(input,{key:"Escape"});
    expect(desktopShellCloseMenu).not.toHaveBeenCalled();
    fireEvent.keyDown(input,{key:"Escape"});
    expect(desktopShellCloseMenu).toHaveBeenCalledTimes(1);
    expect(desktopShellCloseMenu).toHaveBeenCalledWith();
  });

});
