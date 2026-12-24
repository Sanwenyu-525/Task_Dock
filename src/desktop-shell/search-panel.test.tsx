/**
 * @vitest-environment jsdom
 */
//! 独立搜索面板组件测试：空状态分区、本地过滤、键盘导航、Esc 两级关闭、
//! 范围标签、内容失败重试与不支持类型提示。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
  desktopShellCloseMenu,
  desktopShellDesktopFiles,
  desktopShellLaunch,
  desktopShellOpenUrl,
  desktopShellRecordSearch,
  desktopShellSearchHistory,
  desktopShellStatus,
  fsOpen,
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

function installCommonMocks() {
  vi.mocked(desktopShellApps).mockResolvedValue(appsData);
  vi.mocked(desktopShellDesktopFiles).mockResolvedValue({ items: fileItems, user_desktop: null, public_desktop: null });
  vi.mocked(desktopShellSearchHistory).mockResolvedValue(["微信", "笔记"]);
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

  it("输入关键词后提供网页搜索行，Enter 用默认浏览器打开并记录历史", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await screen.findByText("推荐应用");

    await user.type(screen.getByRole("textbox"), "taskdock");
    const row = await screen.findByTestId("ds-sp-web-row");
    expect(row.textContent).toContain("taskdock");
    expect(row.textContent).toContain("Bing");

    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(desktopShellOpenUrl).toHaveBeenCalledWith("https://www.bing.com/search?q=taskdock"),
    );
    await waitFor(() => expect(desktopShellCloseMenu).toHaveBeenCalled());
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
