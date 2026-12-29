/**
 * @vitest-environment jsdom
 */
//! 开始菜单搜索增强：最近搜索复用/清除、按内容分类筛选与筛选后的键盘打开。

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GlobalSearchCategory,
  GlobalSearchGroup,
  GlobalSearchResponse,
  GlobalSearchResult,
} from "../lib/globalSearchBridge";

const state = vi.hoisted(() => ({
  launch: vi.fn(async (_targetId: string): Promise<{ success: boolean; reason?: string }> => ({ success: true })),
  close: vi.fn(async () => ({})),
  openInWorkbench: vi.fn(async (_target: unknown, _requestId: number) => ({ request_id: 1, created: false })),
  globalSearch: vi.fn(),
  searchHistory: vi.fn(async (): Promise<string[]> => []),
  recordSearch: vi.fn(async (keyword: string): Promise<string[]> => [keyword]),
  clearSearchHistory: vi.fn(async (): Promise<string[]> => []),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  const vscode = {
    target_id: "vscode",
    display_name: "VS Code",
    category: "开发工具",
    favorite: true,
    search_keys: ["vs code", "vscode", "code"],
    last_used_at: null,
    use_count: 5,
    running: false,
    is_foreground: false,
  };
  return {
    ...actual,
    getSettings: vi.fn(async () => ({ theme: "dark", visual_preset: "frosted" })),
    onSettingsChanged: vi.fn(async () => () => {}),
    desktopShellApps: vi.fn(async () => ({
      dock: [],
      pinned: [vscode],
      recent: [vscode],
      all: [vscode],
      total_apps: 1,
    })),
    desktopShellInstalledApps: vi.fn(async () => []),
    desktopShellMetrics: vi.fn(async () => ({
      battery: { percent: 86, charging: false, on_ac: false, minutes_remaining: 260 },
      memory: { total_bytes: 1, used_bytes: 1, percent: 50 },
      disks: [],
      bluetooth: [],
      network: { connected: true, wifi_ssid: "Task Dock 5G" },
      volume: 62,
      brightness: 72,
      user_name: "测试用户",
      ime: "中",
      unread_notifications: 0,
    })),
    desktopShellStatus: vi.fn(async () => ({ active_panel: null })),
    onDesktopShellPanel: vi.fn(async () => () => {}),
    desktopShellTogglePanel: vi.fn(async () => ({})),
    desktopShellSystemAction: vi.fn(async () => undefined),
    desktopShellSetIslandMetrics: vi.fn(async () => true),
    onDesktopShellAppsChanged: vi.fn(async () => () => {}),
    onDesktopShellMenuVisibility: vi.fn(async () => () => {}),
    desktopShellCloseMenu: state.close,
    desktopShellOpenMenu: vi.fn(async () => ({})),
    desktopShellLaunch: state.launch,
    desktopShellSetDockOrder: vi.fn(async () => true),
    desktopShellCloseAppWindows: vi.fn(async () => 1),
    desktopShellSetDockMetrics: vi.fn(async () => true),
    desktopShellSetMenuHeight: vi.fn(async () => true),
    desktopShellBackdrop: vi.fn(async () => null),
    desktopShellRestoreNative: vi.fn(async () => ({})),
    desktopShellSetVolume: vi.fn(async () => undefined),
    desktopShellSearchHistory: state.searchHistory,
    desktopShellRecordSearch: state.recordSearch,
    desktopShellClearSearchHistory: state.clearSearchHistory,
  };
});

vi.mock("../lib/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/navigation")>();
  return { ...actual, navAppIcon: vi.fn(async () => null) };
});

vi.mock("../lib/globalSearchBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/globalSearchBridge")>();
  return { ...actual, globalSearch: state.globalSearch };
});

vi.mock("../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopLayer")>();
  return { ...actual, desktopLayerOpenInWorkbench: state.openInWorkbench };
});

import StartMenuApp from "./StartMenuApp";

function result(overrides: Partial<GlobalSearchResult> & { category: GlobalSearchCategory }): GlobalSearchResult {
  const { category, ...rest } = overrides;
  return {
    id: "row-1",
    category,
    kind: "item",
    title: "标题",
    subtitle: "",
    snippet: "",
    occurred_at: null,
    status: null,
    priority: null,
    target_id: "target-1",
    parent_id: null,
    workspace_project_id: null,
    ...rest,
  };
}

function response(query: string, groups: GlobalSearchGroup[]): GlobalSearchResponse {
  return {
    query,
    groups,
    total_returned: groups.reduce((sum, group) => sum + group.items.length, 0),
  };
}

function mixedGroups(): GlobalSearchGroup[] {
  return [
    {
      category: "tasks",
      has_more: false,
      items: [result({ category: "tasks", kind: "task", id: "task-1", target_id: "task-1", title: "整理发布清单" })],
    },
    {
      category: "notes",
      has_more: false,
      items: [
        result({ category: "notes", kind: "note", id: "note-1", target_id: "note-1", title: "发布复盘笔记" }),
      ],
    },
  ];
}

async function setup(session?: { sessionId: string; isCurrent: () => boolean }) {
  const user = userEvent.setup();
  render(<StartMenuApp session={session} />);
  const input = screen.getByRole("textbox", { name: /搜索应用/ });
  await screen.findByText("已固定");
  await new Promise((resolve) => setTimeout(resolve, 80));
  return { user, input };
}

beforeEach(() => {
  state.launch.mockReset();
  state.launch.mockResolvedValue({ success: true });
  state.close.mockClear();
  state.openInWorkbench.mockReset();
  state.openInWorkbench.mockResolvedValue({ request_id: 1, created: false });
  state.globalSearch.mockReset();
  state.globalSearch.mockResolvedValue(response("", []));
  state.searchHistory.mockReset();
  state.searchHistory.mockResolvedValue([]);
  state.recordSearch.mockReset();
  state.recordSearch.mockImplementation(async (keyword: string) => [keyword]);
  state.clearSearchHistory.mockReset();
  state.clearSearchHistory.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe("StartMenuApp search history and filters", () => {
  it("shows persisted search history and reuses a keyword on click", async () => {
    state.searchHistory.mockResolvedValue(["周报", "vscode"]);
    state.globalSearch.mockResolvedValue(
      response("周报", [
        {
          category: "notes",
          has_more: false,
          items: [result({ category: "notes", kind: "note", id: "n-1", target_id: "n-1", title: "周报汇总" })],
        },
      ]),
    );
    const { user, input } = await setup();
    const historyButton = await screen.findByRole("button", { name: "周报" });
    expect(screen.getByRole("button", { name: "vscode" })).toBeTruthy();

    await user.click(historyButton);
    expect((input as HTMLInputElement).value).toBe("周报");
    expect(await screen.findByRole("option", { name: /周报汇总/ })).toBeTruthy();
    await waitFor(() => expect(state.globalSearch).toHaveBeenCalledWith("周报", expect.any(Array), 3));
  });

  it("filters by content category, resets selection, and opens the chosen result", async () => {
    state.globalSearch.mockResolvedValue(response("vs", mixedGroups()));
    const { user, input } = await setup({sessionId:"current-filter-menu",isCurrent:()=>true});
    await user.type(input, "vs");
    await screen.findByRole("option", { name: /VS Code/ });

    const noteFilter = await screen.findByRole("button", { name: "笔记" });
    expect(screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true");
    expect(noteFilter.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("option", { name: /整理发布清单/ })).toBeTruthy();

    await user.click(noteFilter);
    await waitFor(() => expect(screen.queryByRole("group", { name: "应用" })).toBeNull());
    expect(screen.queryByRole("option", { name: /整理发布清单/ })).toBeNull();
    const noteOption = screen.getByRole("option", { name: /发布复盘笔记/ });
    expect(noteOption.getAttribute("aria-selected")).toBe("true");
    expect(noteFilter.getAttribute("aria-pressed")).toBe("true");

    await user.keyboard("{Enter}");
    await waitFor(() => expect(state.openInWorkbench).toHaveBeenCalledTimes(1));
    expect(state.openInWorkbench.mock.calls[0][0]).toEqual({
      tab: "inbox",
      locate: {
        category: "notes",
        id: "note-1",
        kind: "note",
        parentId: null,
        workspaceProjectId: null,
        keyword: "vs",
      },
    });
    await waitFor(() => expect(state.recordSearch).toHaveBeenCalledWith("vs"));
    await waitFor(() => expect(state.close).toHaveBeenCalledWith("current-filter-menu"));
    expect(state.close).toHaveBeenCalledTimes(1);
  });

  it("restores all groups with 全部 and resets the filter when the query changes", async () => {
    state.globalSearch.mockResolvedValue(response("vs", mixedGroups()));
    const { user, input } = await setup();
    await user.type(input, "vs");
    await screen.findByRole("option", { name: /VS Code/ });

    await user.click(await screen.findByRole("button", { name: "笔记" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "应用" })).toBeNull());
    await user.click(screen.getByRole("button", { name: "全部" }));
    expect(await screen.findByRole("group", { name: "应用" })).toBeTruthy();
    expect(screen.getByRole("option", { name: /整理发布清单/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /发布复盘笔记/ })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "笔记" }));
    await user.type(input, "c");
    await waitFor(() => expect(state.globalSearch).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true"),
    );
    expect(screen.getByRole("group", { name: "应用" })).toBeTruthy();
  });

  it("clears persisted search history", async () => {
    state.searchHistory.mockResolvedValue(["周报", "vscode"]);
    const { user } = await setup();
    await screen.findByRole("button", { name: "周报" });
    await user.click(screen.getByRole("button", { name: "清除" }));
    await waitFor(() => expect(state.clearSearchHistory).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("最近搜索")).toBeNull());
  });

  it("retains visible history when clearing fails and allows a confirmed retry", async () => {
    state.searchHistory.mockResolvedValue(["周报", "vscode"]);
    state.clearSearchHistory.mockRejectedValueOnce(new Error("clear store denied"));
    const { user } = await setup();
    await screen.findByRole("button", { name: "周报" });
    await user.click(screen.getByRole("button", { name: "清除" }));
    expect((await screen.findByRole("alert")).textContent).toContain("清除搜索历史失败，请重试");
    expect(screen.getByRole("button", { name: "周报" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "vscode" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "清除" }));
    await waitFor(() => expect(state.clearSearchHistory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("最近搜索")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("retains the last confirmed history after a rejected remount read and explicitly retries without exposing raw errors", async () => {
    state.searchHistory
      .mockResolvedValueOnce(["上次读到的关键词"])
      .mockRejectedValueOnce(new Error("PRIVATE_HISTORY_DB_DETAIL"))
      .mockResolvedValueOnce(["重读确认的关键词"]);
    const first = render(<StartMenuApp />);
    await screen.findByRole("button", { name: "上次读到的关键词" });
    first.unmount();
    const { user } = await setup();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("读取搜索历史失败");
    expect(alert.textContent).not.toContain("PRIVATE_HISTORY_DB_DETAIL");
    expect(screen.getByRole("button", { name: "上次读到的关键词" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "重试读取" }));
    expect(await screen.findByRole("button", { name: "重读确认的关键词" })).toBeTruthy();
    expect(state.searchHistory).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("button", { name: "上次读到的关键词" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("rolls back a failed optimistic record and writes it again only on explicit record retry", async () => {
    state.searchHistory.mockResolvedValue(["已确认词"]);
    state.recordSearch
      .mockRejectedValueOnce(new Error("PRIVATE_RECORD_DB_DETAIL"))
      .mockResolvedValueOnce(["vs", "已确认词"]);
    const { user, input } = await setup();
    await screen.findByRole("button", { name: "已确认词" });
    await user.type(input, "vs");
    await screen.findByRole("option", { name: /VS Code/ });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(state.recordSearch).toHaveBeenCalledWith("vs"));
    await user.clear(input);
    expect.soft(screen.queryByRole("button", { name: /^vs$/ })).toBeNull();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("记录搜索历史失败");
    expect(alert.textContent).not.toContain("PRIVATE_RECORD_DB_DETAIL");
    expect(screen.getByRole("button", { name: "已确认词" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^vs$/ })).toBeNull();
    expect(state.recordSearch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "重试记录" }));
    expect(await screen.findByRole("button", { name: /^vs$/ })).toBeTruthy();
    expect(state.recordSearch).toHaveBeenCalledTimes(2);
    expect(state.recordSearch).toHaveBeenLastCalledWith("vs");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("records a search only after a result opens successfully", async () => {
    state.launch.mockResolvedValueOnce({ success: false, reason: "权限不足" });
    const { user, input } = await setup();
    await user.type(input, "vs");
    const appOption = await screen.findByRole("option", { name: /VS Code/ });
    await user.click(appOption);
    expect(await screen.findByText("启动失败：权限不足")).toBeTruthy();
    expect(state.recordSearch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("option", { name: /VS Code/ }));
    await waitFor(() => expect(state.recordSearch).toHaveBeenCalledWith("vs"));
  });
});
