/**
 * @vitest-environment jsdom
 */
//! 开始菜单全局搜索：合并应用与 Task Dock 内容、键盘/鼠标打开、
//! 失败重试、不支持分类提示与过期响应防护。

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GlobalSearchCategory,
  GlobalSearchGroup,
  GlobalSearchResponse,
  GlobalSearchResult,
} from "../lib/globalSearchBridge";
import { desktopShellApps, desktopShellInstalledApps, onDesktopShellAppsChanged, type DesktopShellApp } from "../lib/bridge";
import { START_MENU_SEARCH_CATEGORIES } from "./useStartMenuSearch";

const state = vi.hoisted(() => ({
  launch: vi.fn(async () => ({ success: true })),
  close: vi.fn(async () => ({})),
  openInWorkbench: vi.fn(async (_target: unknown, _requestId: number) => ({ request_id: 1, created: false })),
  globalSearch: vi.fn(),
  searchHistory: vi.fn(async (): Promise<string[]> => []),
  recordSearch: vi.fn(async (keyword: string): Promise<string[]> => [keyword]),
  clearSearchHistory: vi.fn(async (): Promise<string[]> => []),
  menu: undefined as undefined | ((payload: { open: boolean; reason?: string; focusSearch?: boolean }) => void),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  const pinnedWechat = {
    target_id: "wechat",
    display_name: "微信",
    category: "即时通信",
    favorite: true,
    search_keys: ["微信", "wechat", "wx"],
    last_used_at: null,
    use_count: 2,
    running: false,
    is_foreground: false,
  };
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
      pinned: [pinnedWechat, vscode],
      recent: [vscode],
      all: [pinnedWechat, vscode],
      total_apps: 2,
    })),
    desktopShellInstalledApps: vi.fn(async () => [
      {
        target_id: "installed:calc",
        app_key: "calc",
        display_name: "计算器",
        exe_path: "",
        category: "工具",
        source: "startmenu",
        favorite: false,
        search_keys: ["计算器", "jsq", "calculator"],
        last_used_at: null,
        use_count: 0,
        running: false,
        is_foreground: false,
      },
    ]),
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
    onDesktopShellMenuVisibility: vi.fn(async (cb: (payload: { open: boolean; reason?: string; focusSearch?: boolean }) => void) => {
      state.menu = cb;
      return () => {};
    }),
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function setup(session?: { sessionId: string; isCurrent: () => boolean }) {
  const user = userEvent.setup();
  render(<StartMenuApp session={session} />);
  const input = screen.getByRole("textbox", { name: /搜索应用/ });
  // 等待挂载后的聚焦/全选定时器结束，避免与 userEvent 输入竞争吞掉首字符。
  await screen.findByText("已固定");
  await new Promise((resolve) => setTimeout(resolve, 80));
  return { user, input };
}

beforeEach(() => {
  state.launch.mockClear();
  state.launch.mockResolvedValue({ success: true });
  state.close.mockClear();
  state.close.mockResolvedValue({});
  state.openInWorkbench.mockClear();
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

describe("StartMenuApp global search", () => {
  it("searches Task Dock content with the fixed category set and renders grouped results", async () => {
    state.globalSearch.mockResolvedValue(
      response("周报", [
        {
          category: "tasks",
          has_more: true,
          items: [
            result({
              category: "tasks",
              kind: "task",
              id: "task-1",
              target_id: "task-1",
              title: "本周周报",
              subtitle: "任务",
              snippet: "周五前提交",
            }),
          ],
        },
        {
          category: "notes",
          has_more: false,
          items: [
            result({
              category: "notes",
              kind: "note",
              id: "note-1",
              target_id: "note-1",
              title: "周报复盘",
              subtitle: "笔记",
              snippet: "会议要点",
            }),
          ],
        },
      ]),
    );
    const { user, input } = await setup();
    await screen.findByText("已固定");
    await user.type(input, "周报");

    const taskOption = await screen.findByRole("option", { name: /本周周报/ });
    expect(taskOption.textContent).toContain("任务 · 周五前提交");
    expect(screen.getByRole("option", { name: /周报复盘/ })).toBeTruthy();
    expect(screen.getByRole("group", { name: "任务" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "笔记" })).toBeTruthy();
    expect(screen.getByText(/还有更多/)).toBeTruthy();

    await waitFor(() => expect(state.globalSearch).toHaveBeenCalledTimes(1));
    const [query, categories, limit] = state.globalSearch.mock.calls[0] as [string, string[], number];
    expect(query).toBe("周报");
    expect(categories).toEqual([...START_MENU_SEARCH_CATEGORIES]);
    expect(categories).not.toContain("apps");
    expect(categories).not.toContain("components");
    expect(limit).toBe(3);
  });

  it("navigates merged app and content rows with arrows and opens workbench results with plans", async () => {
    state.globalSearch.mockResolvedValue(
      response("vs", [
        {
          category: "tasks",
          has_more: false,
          items: [
            result({
              category: "tasks",
              kind: "task",
              id: "task-1",
              target_id: "task-1",
              title: "整理发布清单",
            }),
          ],
        },
      ]),
    );
    const { user, input } = await setup({sessionId:"current-menu",isCurrent:()=>true});
    await screen.findByText("已固定");
    await user.type(input, "vs");

    const appOption = await screen.findByRole("option", { name: /VS Code/ });
    const contentOption = await screen.findByRole("option", { name: /整理发布清单/ });
    expect(appOption.getAttribute("aria-selected")).toBe("true");
    expect(contentOption.getAttribute("aria-selected")).toBe("false");

    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(contentOption.getAttribute("aria-selected")).toBe("true"));
    await user.keyboard("{Enter}");

    await waitFor(() => expect(state.openInWorkbench).toHaveBeenCalledTimes(1));
    const [target, requestId] = state.openInWorkbench.mock.calls[0];
    expect(target).toEqual({
      tab: "tasks",
      locate: {
        category: "tasks",
        id: "task-1",
        kind: "task",
        parentId: null,
        workspaceProjectId: null,
        keyword: "vs",
      },
    });
    expect(typeof requestId).toBe("number");
    await waitFor(() => expect(state.close).toHaveBeenCalledWith("current-menu"));
    expect(state.close).toHaveBeenCalledTimes(1);
    expect(state.launch).not.toHaveBeenCalled();
  });

  it("keeps the selected task identity when a late installed-app result inserts ahead of it", async () => {
    const installed = deferred<DesktopShellApp[]>();
    vi.mocked(desktopShellInstalledApps).mockReturnValueOnce(installed.promise);
    state.globalSearch.mockResolvedValue(response("vs", [{
      category: "tasks",
      has_more: false,
      items: [result({ category: "tasks", kind: "task", id: "task-selected", target_id: "task-selected", title: "VS 工作项" })],
    }]));
    const { user, input } = await setup();
    await user.type(input, "vs");
    const task = await screen.findByRole("option", { name: /VS 工作项/ });
    await user.keyboard("{ArrowDown}");
    expect(task.getAttribute("aria-selected")).toBe("true");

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
    const inserted = await screen.findByRole("option", { name: /VS Analyzer/ });
    expect.soft(task.getAttribute("aria-selected")).toBe("true");
    expect.soft(inserted.getAttribute("aria-selected")).toBe("false");
    await user.keyboard("{Enter}");
    expect.soft(state.launch).not.toHaveBeenCalled();
    expect(state.openInWorkbench).toHaveBeenCalledWith(expect.objectContaining({
      tab: "tasks", locate: expect.objectContaining({ id: "task-selected", keyword: "vs" }),
    }), expect.any(Number));
  });

  it("clears selection when the selected app disappears during the same query instead of opening another item", async () => {
    state.globalSearch.mockResolvedValue(response("vs", [{
      category: "tasks", has_more: false,
      items: [result({ category: "tasks", kind: "task", id: "still-visible", target_id: "still-visible", title: "VS 后续任务" })],
    }]));
    const { user, input } = await setup();
    await user.type(input, "vs");
    const task = await screen.findByRole("option", { name: /VS 后续任务/ });
    const app = screen.getByRole("option", { name: /VS Code/ });
    await user.keyboard("{ArrowDown}");
    expect(task.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowUp}");
    expect(app.getAttribute("aria-selected")).toBe("true");

    const notify = vi.mocked(onDesktopShellAppsChanged).mock.calls.at(-1)?.[0];
    expect(notify).toBeDefined();
    const changed = deferred<Awaited<ReturnType<typeof desktopShellApps>>>();
    vi.mocked(desktopShellApps).mockReturnValueOnce(changed.promise);
    act(() => { notify?.(); });
    await act(async () => { changed.resolve({ dock: [], pinned: [], recent: [], all: [], total_apps: 0 }); });
    await waitFor(() => expect(screen.queryByRole("option", { name: /VS Code/ })).toBeNull());
    expect.soft(task.getAttribute("aria-selected")).toBe("false");
    await user.keyboard("{Enter}");
    expect.soft(state.launch).not.toHaveBeenCalled();
    expect(state.openInWorkbench).not.toHaveBeenCalled();

    await user.keyboard("{ArrowDown}");
    expect(task.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Enter}");
    expect(state.openInWorkbench).toHaveBeenCalledWith(expect.objectContaining({
      tab: "tasks", locate: expect.objectContaining({ id: "still-visible", keyword: "vs" }),
    }), expect.any(Number));
  });

  it("keeps app results usable when content search fails and retries on demand", async () => {
    state.globalSearch
      .mockRejectedValueOnce(new Error("数据库忙"))
      .mockResolvedValueOnce(
        response("jsq", [
          {
            category: "notes",
            has_more: false,
            items: [
              result({
                category: "notes",
                kind: "note",
                id: "note-jsq",
                target_id: "note-jsq",
                title: "JSQ 使用笔记",
              }),
            ],
          },
        ]),
      );
    const { user, input } = await setup();
    await screen.findByText("已固定");
    await user.type(input, "jsq");

    expect(await screen.findByText(/内容搜索失败：数据库忙/)).toBeTruthy();
    const appOption = await screen.findByRole("option", { name: /计算器/ });
    await user.click(appOption);
    await waitFor(() => expect(state.launch).toHaveBeenCalledWith("installed:calc"));

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("option", { name: /JSQ 使用笔记/ })).toBeTruthy();
    expect(state.globalSearch).toHaveBeenCalledTimes(2);
  });

  it("shows loading state, drops stale responses and clears results when menu closes", async () => {
    const first = deferred<GlobalSearchResponse>();
    const second = deferred<GlobalSearchResponse>();
    state.globalSearch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { user, input } = await setup();

    await user.type(input, "旧");
    expect(await screen.findByText("正在搜索 Task Dock 内容…")).toBeTruthy();
    await waitFor(() => expect(state.globalSearch).toHaveBeenCalledTimes(1));

    await user.clear(input);
    await act(async () => {
      first.resolve(
        response("旧", [
          {
            category: "tasks",
            has_more: false,
            items: [result({ category: "tasks", id: "old", target_id: "old", title: "旧结果" })],
          },
        ]),
      );
    });
    expect(screen.queryByText("旧结果")).toBeNull();

    await user.type(input, "新");
    await waitFor(() => expect(state.globalSearch).toHaveBeenCalledTimes(2));
    await act(async () => {
      second.resolve(
        response("新", [
          {
            category: "tasks",
            has_more: false,
            items: [result({ category: "tasks", id: "new", target_id: "new", title: "新结果" })],
          },
        ]),
      );
    });
    expect(await screen.findByRole("option", { name: /新结果/ })).toBeTruthy();

    act(() => {
      state.menu?.({ open: false });
    });
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));
    expect(screen.queryByText("新结果")).toBeNull();
  });

  it("reports unsupported result categories without opening the workbench", async () => {
    state.globalSearch.mockResolvedValue(
      response("神秘", [
        {
          category: "mystery",
          has_more: false,
          items: [result({ category: "mystery" as GlobalSearchCategory, id: "m-1", target_id: "m-1", title: "神秘条目" })],
        },
      ]),
    );
    const { user, input } = await setup();
    await screen.findByText("已固定");
    await user.type(input, "神秘");
    const option = await screen.findByRole("option", { name: /神秘条目/ });
    await user.click(option);
    expect(await screen.findByText("暂不支持从开始菜单打开该类型结果。")).toBeTruthy();
    expect(state.openInWorkbench).not.toHaveBeenCalled();
    expect(state.close).not.toHaveBeenCalled();
  });
});
