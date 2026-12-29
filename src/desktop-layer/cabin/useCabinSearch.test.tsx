// @vitest-environment jsdom
//! 桌面舱搜索 hook 单测：防抖请求、本地分组、扁平导航与键盘分发、Esc 分层收起。

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import type { ShelfItem } from "../../lib/contracts/models";
import type { CabinZone } from "./cabinModel";
import type { CommandRow } from "./cabinSearchModel";

const globalSearch = vi.fn();

vi.mock("../../lib/globalSearchBridge", () => ({
  globalSearch: (...args: unknown[]) => globalSearch(...args),
}));

import { useCabinSearch } from "./useCabinSearch";

const ZONE_LABELS: Record<CabinZone, string> = {
  dev: "开发项目",
  docs: "文档资料",
  apps: "常用应用",
  inbox: "待整理",
};

function file(id: string, zone: CabinZone, name = id, ext = ""): DesktopFileItem {
  return { id, name, path: `C:/Desktop/${id}`, is_dir: false, ext, size: 1, modified_ms: 0, zone };
}

function shelf(id: string, name: string): ShelfItem {
  return {
    id,
    kind: "file",
    display_name: name,
    source_kind: "manual",
    storage_mode: "reference",
    original_path: `C:/Desktop/${id}`,
    managed_path: null,
    content: null,
    byte_size: 12,
    file_ext: "md",
    favorite: false,
    pinned: false,
    exists_state: "ok",
    group_id: null,
    scene_id: null,
    note: "",
    expire_at: null,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
  };
}

const COMMANDS: CommandRow[] = [
  {
    kind: "command",
    id: "tidy",
    label: "一键整理桌面",
    desc: "归位待整理散文件",
    hint: "整理",
    aliases: ["整理", "清理", "tidy"],
  },
  {
    kind: "command",
    id: "focus-toggle",
    label: "开始专注",
    desc: "进入专注会话",
    hint: "专注",
    aliases: ["专注", "focus"],
  },
];

function taskItem(id: string, title: string) {
  return {
    id,
    category: "tasks",
    kind: "task",
    title,
    subtitle: "",
    snippet: "",
    occurred_at: null,
    status: null,
    priority: null,
    target_id: id,
    parent_id: null,
    workspace_project_id: null,
  };
}

function shelfItem(id: string, title: string) {
  return { ...taskItem(id, title), category: "shelf", kind: "file" };
}

function makeOptions(overrides: Partial<Parameters<typeof useCabinSearch>[0]> = {}) {
  const callbacks = {
    onChooseCommand: vi.fn(),
    onChooseFile: vi.fn(),
    onChooseShelf: vi.fn(),
    onChooseResult: vi.fn(),
    onEscapeEmpty: vi.fn(),
  };
  return {
    options: {
      open: true,
      focusNonce: 0,
      commands: COMMANDS,
      files: [file("f1", "docs", "周报.md", "md")],
      zoneLabels: ZONE_LABELS,
      shelfItems: [shelf("s1", "会议纪要.md")],
      ...callbacks,
      ...overrides,
    },
    callbacks,
  };
}

function key(keyName: string) {
  return { key: keyName, preventDefault: vi.fn(), stopPropagation: vi.fn() } as never;
}

beforeEach(() => {
  vi.useFakeTimers();
  globalSearch.mockReset();
  globalSearch.mockImplementation((query: string) => {
    if (query !== "周报") return Promise.resolve({ query, total_returned: 0, groups: [] });
    return Promise.resolve({
      query,
      total_returned: 2,
      groups: [
        { category: "tasks", has_more: false, items: [taskItem("t1", "写周报")] },
        { category: "shelf", has_more: false, items: [shelfItem("s1", "会议纪要.md"), shelfItem("s9", "其他暂存")] },
      ],
    });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useCabinSearch", () => {
  it("空查询不请求 global_search，本地结果也不出现在行列表", async () => {
    const { result } = renderHook(() => useCabinSearch(makeOptions().options));
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });
    expect(globalSearch).not.toHaveBeenCalled();
    expect(result.current.rows.length).toBe(0);
  });

  it("新查询立即移除旧全局行，防止新关键词下 Enter 打开旧对象", async () => {
    const { options, callbacks } = makeOptions();
    const { result } = renderHook(() => useCabinSearch(options));
    act(() => result.current.setQuery("周报"));
    await act(async () => { vi.advanceTimersByTime(180); await Promise.resolve(); });
    expect(result.current.rows.some(row => row.kind === "global")).toBe(true);
    act(() => result.current.setQuery("完全不存在"));
    expect(result.current.rows).toEqual([]);
    expect(result.current.loading).toBe(true);
    act(() => result.current.onKeyDown(key("Enter")));
    expect(callbacks.onChooseResult).not.toHaveBeenCalled();
  });

  it("即使旧请求晚到或 A→B→A 重输，显式开舱代际不复用旧结果", async () => {
    const { options, callbacks } = makeOptions();
    let resolveOld!: (value: { query: string; total_returned: number; groups: unknown[] }) => void;
    const old = new Promise<{ query: string; total_returned: number; groups: unknown[] }>(resolve => { resolveOld = resolve; });
    globalSearch.mockReturnValueOnce(old);
    const { result, rerender } = renderHook(({ scopeKey }) => useCabinSearch({ ...options, scopeKey }), { initialProps: { scopeKey: 1 } });
    act(() => result.current.setQuery("周报"));
    await act(async () => { vi.advanceTimersByTime(180); });
    rerender({ scopeKey: 2 });
    expect(result.current.query).toBe("");
    expect(result.current.rows).toEqual([]);
    act(() => result.current.setQuery("周报"));
    await act(async () => { resolveOld({ query: "周报", total_returned: 1, groups: [{ category: "tasks", has_more: false, items: [taskItem("old", "旧任务")] }] }); await Promise.resolve(); });
    expect(result.current.rows.some(row => row.kind === "global")).toBe(false);
    act(() => result.current.chooseIndex(1));
    expect(callbacks.onChooseResult).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(180); await Promise.resolve(); });
    expect(result.current.rows.some(row => row.kind === "global" && row.item.id === "t1")).toBe(true);
    expect(result.current.rows.some(row => row.kind === "global" && row.item.id === "old")).toBe(false);
  });

  it("输入后 180ms 防抖请求一次，参数为 (query, null, 6)", async () => {
    const { result } = renderHook(() => useCabinSearch(makeOptions().options));
    act(() => result.current.setQuery("周报"));
    act(() => result.current.setQuery("周报 续"));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
    });
    expect(globalSearch).toHaveBeenCalledTimes(1);
    expect(globalSearch).toHaveBeenCalledWith("周报 续", null, 6);
  });

  it("指令/文件/暂存按各自关键词独立成组，后端 shelf 与本地暂存去重", async () => {
    const { result } = renderHook(() => useCabinSearch(makeOptions().options));

    act(() => result.current.setQuery("整理"));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
    });
    expect(result.current.sections.map((section) => section.id)).toEqual(["commands"]);

    act(() => result.current.setQuery("周报"));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
    });
    expect(result.current.sections.map((section) => section.id)).toEqual([
      "files",
      "global-tasks",
      "global-shelf",
    ]);
    const shelfSection = result.current.sections.find((section) => section.id === "global-shelf");
    expect(shelfSection?.rows.map((row) => row.kind === "global" && row.item.id)).toEqual(["s9"]);
    expect(result.current.rows.length).toBe(3);

    act(() => result.current.setQuery("会议"));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
    });
    expect(result.current.sections.map((section) => section.id)).toEqual(["shelf"]);
  });

  it("指令行分发执行，文件/暂存/全局行按类型分发到对应回调", async () => {
    const { options, callbacks } = makeOptions();
    const { result } = renderHook(() => useCabinSearch(options));

    // 指令行
    act(() => result.current.setQuery("整理"));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
    });
    expect(result.current.activeIndex).toBe(0);
    act(() => result.current.onKeyDown(key("Enter")));
    expect(callbacks.onChooseCommand).toHaveBeenCalledWith("tidy");

    // 文件行 + 全局行
    act(() => result.current.setQuery("周报"));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
    });
    // 顺序：file(0) task(1) shelf-other(2)
    act(() => result.current.setActiveIndex(0));
    act(() => result.current.onKeyDown(key("Enter")));
    expect(callbacks.onChooseFile).toHaveBeenCalledWith(options.files[0]);
    act(() => result.current.setActiveIndex(1));
    act(() => result.current.onKeyDown(key("Enter")));
    expect(callbacks.onChooseResult).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" }), "周报");
    act(() => result.current.setActiveIndex(2));
    act(() => result.current.onKeyDown(key("Enter")));
    expect(callbacks.onChooseResult).toHaveBeenCalledWith(expect.objectContaining({ id: "s9" }), "周报");

    // 暂存行
    act(() => result.current.setQuery("会议"));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
    });
    act(() => result.current.onKeyDown(key("Enter")));
    expect(callbacks.onChooseShelf).toHaveBeenCalledWith("s1");
  });

  it("↑↓ 循环选择，首尾相接", async () => {
    const { options } = makeOptions();
    const { result } = renderHook(() => useCabinSearch(options));
    act(() => result.current.setQuery("周报"));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
    });
    expect(result.current.rows.length).toBe(3);
    act(() => result.current.onKeyDown(key("ArrowDown")));
    expect(result.current.activeIndex).toBe(1);
    act(() => result.current.onKeyDown(key("ArrowDown")));
    expect(result.current.activeIndex).toBe(2);
    act(() => result.current.onKeyDown(key("ArrowDown")));
    expect(result.current.activeIndex).toBe(0);
    act(() => result.current.onKeyDown(key("ArrowUp")));
    expect(result.current.activeIndex).toBe(2);
  });

  it("Esc 先清空搜索词，再按一次收起桌面舱", async () => {
    const { options, callbacks } = makeOptions();
    const { result } = renderHook(() => useCabinSearch(options));
    act(() => result.current.setQuery("周报"));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
    });
    act(() => result.current.onKeyDown(key("Escape")));
    expect(result.current.query).toBe("");
    expect(globalSearch).toHaveBeenCalledTimes(1);
    act(() => result.current.onKeyDown(key("Escape")));
    expect(callbacks.onEscapeEmpty).toHaveBeenCalled();
  });
});
