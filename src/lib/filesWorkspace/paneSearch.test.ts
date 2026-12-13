//! 窗格完整搜索的选项映射与命中判据（2026-12-01 专项）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsHashFiles: vi.fn(),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);

import type { FsEntry } from "../bridge";
import {
  buildPaneSearchOptions,
  matchesPaneEntry,
  paneFilterActive,
  searchPaneDirectory,
} from "./paneSearch";
import { FileSearchSessionController } from "./fileSearchSession";

function entry(over: Partial<FsEntry> & { name: string }): FsEntry {
  return {
    name: over.name,
    kind: over.kind ?? "file",
    ext: over.ext ?? "txt",
    size: over.size ?? 10,
    modifiedMs: over.modifiedMs ?? Date.now(),
    hidden: over.hidden ?? false,
    category: over.category ?? "text",
  };
}

function page(path: string, entries: FsEntry[], hasMore = false, nextOffset = entries.length) {
  return { path, entries, scanned: nextOffset, nextOffset, hasMore };
}

beforeEach(() => {
  bridgeMocks.fsListDir.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("窗格筛选判据", () => {
  it("搜索词与筛选是否生效", () => {
    expect(paneFilterActive({ query: "  ", filter: "all" })).toBe(false);
    expect(paneFilterActive({ query: "a", filter: "all" })).toBe(true);
    expect(paneFilterActive({ query: "", filter: "image" })).toBe(true);
  });

  it("大文件筛选只命中 ≥50MB 的文件，不命中文件夹", () => {
    const bigFile = entry({ name: "big.bin", size: 60 * 1024 * 1024, category: "other" });
    const smallFile = entry({ name: "small.bin", size: 1024 });
    const folder = entry({ name: "dir", kind: "dir", size: null, category: "folder" });
    const input = { query: "", filter: "large" };
    expect(matchesPaneEntry(bigFile, input)).toBe(true);
    expect(matchesPaneEntry(smallFile, input)).toBe(false);
    expect(matchesPaneEntry(folder, input)).toBe(false);
  });

  it("最近筛选按 7 天窗口，类别筛选按 category", () => {
    const now = Date.now();
    const fresh = entry({ name: "new.txt", modifiedMs: now - 24 * 60 * 60 * 1000 });
    const old = entry({ name: "old.txt", modifiedMs: now - 30 * 24 * 60 * 60 * 1000 });
    expect(matchesPaneEntry(fresh, { query: "", filter: "recent" }, now)).toBe(true);
    expect(matchesPaneEntry(old, { query: "", filter: "recent" }, now)).toBe(false);
    expect(matchesPaneEntry(entry({ name: "p.png", category: "image" }), { query: "", filter: "image" })).toBe(true);
    expect(matchesPaneEntry(entry({ name: "p.txt", category: "text" }), { query: "", filter: "image" })).toBe(false);
  });
});

describe("窗格搜索选项映射", () => {
  it("只搜索当前目录，并把预设筛选转换为遍历条件", () => {
    const large = buildPaneSearchOptions({ query: " a ", filter: "large" }, true);
    expect(large.query).toBe("a");
    expect(large.maxDepth).toBe(0);
    expect(large.maxDirs).toBe(1);
    expect(large.minSize).toBe(50 * 1024 * 1024);
    expect(large.includeHidden).toBe(true);
    expect(large.maxResults).toBe(20_000);

    const recent = buildPaneSearchOptions({ query: "", filter: "recent" }, false);
    expect(recent.modifiedWithinDays).toBe(7);

    const category = buildPaneSearchOptions({ query: "", filter: "image" }, false);
    expect(category.category).toBe("image");
    expect(category.minSize).toBeNull();
  });
});

describe("searchPaneDirectory", () => {
  it("跨页遍历完整目录，返回后置判据过滤后的命中，不截断", async () => {
    const path = "D:\\pane-search";
    bridgeMocks.fsListDir.mockImplementation(
      async (_path: string, _hidden: boolean, offset: number) =>
        offset === 0
          ? page(path, [entry({ name: "a.txt" }), entry({ name: "target.txt" })], true, 2)
          : page(path, [entry({ name: "target-2.txt" })], false, 3),
    );

    const session = new FileSearchSessionController();
    const result = await searchPaneDirectory({ path, showHidden: false, query: "target", filter: "all" }, session);

    expect(result?.entries.map((item) => item.name)).toEqual(["target.txt", "target-2.txt"]);
    expect(result?.truncated).toBe(false);
    expect(result?.complete).toBe(true);
    expect(bridgeMocks.fsListDir).toHaveBeenNthCalledWith(1, path, false, 0);
    expect(bridgeMocks.fsListDir).toHaveBeenNthCalledWith(2, path, false, 2);
  });

  it("大文件筛选在遍历后按文件类型收口（文件夹不混入结果）", async () => {
    const path = "D:\\pane-search-large";
    bridgeMocks.fsListDir.mockResolvedValue(
      page(path, [
        entry({ name: "folder", kind: "dir", size: null, category: "folder" }),
        entry({ name: "big.bin", size: 80 * 1024 * 1024, category: "other" }),
      ]),
    );

    const result = await searchPaneDirectory({ path, showHidden: false, query: "", filter: "large" });
    expect(result?.entries.map((item) => item.name)).toEqual(["big.bin"]);
  });

  it("不让大小未知的文件与目录耗尽大文件结果上限", async () => {
    const path = "D:\\pane-search-large";
    const nonMatches = Array.from({ length: 20_000 }, (_, index) => ({
      ...entry({ name: "entry-" + index, kind: index % 2 ? "file" : "dir" }),
      size: null,
    }));
    bridgeMocks.fsListDir.mockImplementation(
      async (_path: string, _hidden: boolean, offset: number) => {
        const end = Math.min(offset + 500, nonMatches.length);
        if (offset < nonMatches.length) return page(path, nonMatches.slice(offset, end), true, end);
        return page(path, [entry({ name: "large.bin", size: 50 * 1024 * 1024 })], false, end + 1);
      },
    );

    const result = await searchPaneDirectory({ path, showHidden: false, query: "", filter: "large" });
    expect(result?.entries.map((item) => item.name)).toEqual(["large.bin"]);
    expect(result?.complete).toBe(true);
    expect(result?.truncated).toBe(false);
  });

  it("最近筛选以同一次搜索的起始时间为准，分页不会丢掉边界命中", async () => {
    const path = "D:\\pane-search-recent";
    const startedAt = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
    const cutoff = startedAt - 7 * 24 * 60 * 60 * 1000;
    bridgeMocks.fsListDir.mockImplementation(async (_path: string, _hidden: boolean, offset: number) => {
      if (offset === 0) {
        return page(path, [entry({ name: "first.txt", modifiedMs: cutoff })], true, 1);
      }
      clock.mockReturnValue(startedAt + 1_000);
      return page(path, [
        entry({ name: "second.txt", modifiedMs: cutoff }),
        entry({ name: "older.txt", modifiedMs: cutoff - 1 }),
      ], false, 3);
    });

    const result = await searchPaneDirectory({ path, showHidden: false, query: "", filter: "recent" });
    expect(result?.entries.map(({ name }) => name)).toEqual(["first.txt", "second.txt"]);
    expect(result?.complete).toBe(true);
  });

  it("取消/被新代次取代时返回 null，不把旧结果写回调用方", async () => {
    const path = "D:\\pane-search-cancel";
    let release: (() => void) | null = null;
    bridgeMocks.fsListDir.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(page(path, [entry({ name: "late.txt" })], false, 1));
        }),
    );

    const session = new FileSearchSessionController();
    const running = searchPaneDirectory({ path, showHidden: false, query: "late", filter: "all" }, session);
    await Promise.resolve();
    session.cancel();
    release!();
    await expect(running).resolves.toBeNull();
  });
});
