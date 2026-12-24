// @vitest-environment jsdom
//! `useDirListing` 共享内核契约：目录态镜像、事件 / 签名兜底刷新、冻结闸门、分页错误隔离。
//!
//! 行为层走真实 `dirCache`；只 mock bridge IPC 与 `@tauri-apps/api/event` 的 listen。

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { FsDirListing, FsEntry } from "../../../lib/bridge";

const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
}));

const eventMocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("../../../lib/bridge", () => bridgeMocks);
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    eventMocks.handlers.set(name, handler);
    return Promise.resolve(() => {});
  },
}));

import {
  DIR_CHANGED_EVENT,
  __resetDirCacheForTests,
  resetDirEventBridgeForTests,
} from "../../../lib/filesWorkspace/dirCache";
import { useDirListing } from "./useDirListing";

const DIR = "D:\\Work\\TaskDock";
const OTHER = "D:\\Work\\Other";

function entry(name: string, kind: "dir" | "file" = "file"): FsEntry {
  return {
    name,
    kind,
    ext: kind === "dir" ? "" : "txt",
    size: kind === "dir" ? null : 2048,
    modifiedMs: 1,
    hidden: false,
    category: kind === "dir" ? "folder" : "text",
  };
}

function listing(names: string[], over: Partial<FsDirListing> = {}): FsDirListing {
  return {
    path: DIR,
    entries: names.map((n) => entry(n)),
    scanned: names.length,
    nextOffset: names.length,
    hasMore: false,
    ...over,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await act(async () => { await Promise.resolve(); });
}

function dirChangedHandler(): ((event: { payload: unknown }) => void) | undefined {
  return eventMocks.handlers.get(DIR_CHANGED_EVENT);
}

beforeEach(() => {
  __resetDirCacheForTests();
  resetDirEventBridgeForTests();
  eventMocks.handlers.clear();
  bridgeMocks.fsListDir.mockReset();
  bridgeMocks.fsDirSignature.mockReset();
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridgeMocks.fsListDir.mockResolvedValue(listing([]));
});

afterEach(async () => {
  // 排空上一用例残留的签名探测 / 重载微任务，避免回包落到下一用例的 mock 上。
  await flush();
});

describe("useDirListing 目录态镜像", () => {
  it("进入目录加载条目；路径切换后不残留上一目录行", async () => {
    bridgeMocks.fsListDir.mockResolvedValueOnce(listing(["a.txt"]));
    const { result, rerender } = renderHook(
      (props) => useDirListing({ path: props.path, showHidden: false, freshOnEnter: true }),
      { initialProps: { path: DIR } },
    );
    await waitFor(() => expect(result.current.entries.map((e) => e.name)).toEqual(["a.txt"]));

    bridgeMocks.fsListDir.mockResolvedValueOnce(listing(["b.txt"]));
    rerender({ path: OTHER });
    await waitFor(() => expect(result.current.entries.map((e) => e.name)).toEqual(["b.txt"]));
    expect(result.current.entries.some((e) => e.name === "a.txt")).toBe(false);
  });

  it("path=null 返回空态，不发起目录 IPC", () => {
    const { result } = renderHook(() => useDirListing({ path: null, showHidden: false }));
    expect(result.current.entries).toEqual([]);
    expect(result.current.state).toBeNull();
    expect(bridgeMocks.fsListDir).not.toHaveBeenCalled();
  });
});

describe("useDirListing 实时兜底", () => {
  it("fs-dir-changed 事件到达后自动重载，无需手动刷新", async () => {
    bridgeMocks.fsListDir.mockResolvedValueOnce(listing(["a.txt"]));
    renderHook(() => useDirListing({ path: DIR, showHidden: false, freshOnEnter: true }));
    await waitFor(() => expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(1));

    bridgeMocks.fsListDir.mockResolvedValue(listing(["a.txt", "b.txt"]));
    const handler = dirChangedHandler();
    expect(handler).toBeTruthy();
    act(() => handler!({ payload: { path: DIR } }));
    await waitFor(() => expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2));
    await flush();
    expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(DIR, false, 0);
  });

  it("签名变化后 window focus / visibilitychange 触发重载", async () => {
    bridgeMocks.fsListDir.mockResolvedValueOnce(listing(["a.txt"]));
    renderHook(() => useDirListing({ path: DIR, showHidden: false, freshOnEnter: true }));
    await waitFor(() => expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(1));

    bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 2 });
    bridgeMocks.fsListDir.mockResolvedValue(listing(["a.txt", "c.txt"]));
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(bridgeMocks.fsListDir).toHaveBeenCalledTimes(2));
  });

});

describe("useDirListing 冻结闸门", () => {
  it("冻结期间外部回包不覆盖快照；解除后从缓存同步一次", async () => {
    bridgeMocks.fsListDir.mockResolvedValueOnce(listing(["a.txt"]));
    const frozenRef = { current: true };
    const { result, rerender } = renderHook(
      () => useDirListing({ path: DIR, showHidden: false, frozen: () => frozenRef.current }),
    );
    await waitFor(() => expect(result.current.entries.map((e) => e.name)).toEqual(["a.txt"]));

    bridgeMocks.fsListDir.mockResolvedValue(listing(["a.txt", "b.txt"]));
    act(() => dirChangedHandler()!({ payload: { path: DIR } }));
    await flush();
    expect(result.current.entries.map((e) => e.name)).toEqual(["a.txt"]);

    frozenRef.current = false;
    rerender();
    await waitFor(() => expect(result.current.entries.map((e) => e.name)).toEqual(["a.txt", "b.txt"]));
  });
});

describe("useDirListing 分页错误隔离", () => {
  it("加载更多失败只暴露 moreError，不冒充读取失败；重试成功追加新行", async () => {
    bridgeMocks.fsListDir.mockResolvedValueOnce(
      listing(["one.txt", "two.txt"], { nextOffset: 20, hasMore: true }),
    );
    const { result } = renderHook(() => useDirListing({ path: DIR, showHidden: false }));
    await waitFor(() => expect(result.current.hasMore).toBe(true));

    bridgeMocks.fsListDir.mockRejectedValueOnce(new Error("timeout"));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.moreError).toBeTruthy());
    expect(result.current.error).toBeNull();
    expect(result.current.entries.map((e) => e.name)).toEqual(["one.txt", "two.txt"]);

    bridgeMocks.fsListDir.mockResolvedValueOnce(
      listing(["three.txt"], { nextOffset: 30, hasMore: false }),
    );
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.moreError).toBeNull());
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    expect(result.current.entries.map((e) => e.name)).toEqual([
      "one.txt",
      "two.txt",
      "three.txt",
    ]);
  });
});

describe("useDirListing 单一实现接线契约", () => {
  function src(relative: string): string {
    return readFileSync(new URL(relative, import.meta.url), "utf8");
  }

  it("两侧消费方都接入 useDirListing；完整页 FilePane 不再持有轮询块", () => {
    const explorerSrc = src("../../capsule/FilesLite.useExplorer.ts");
    const paneSrc = src("../pane/usePaneDirectory.ts");
    const paneFile = src("../FilePane.tsx");

    expect(explorerSrc).toContain("useDirListing");
    expect(paneSrc).toContain("useDirListing");
    // 组件 / hook 不直接调 fsListDir，目录 IPC 只在 dirCache 内。
    expect(explorerSrc).not.toContain("fsListDir");
    expect(paneSrc).not.toContain("fsListDir");
    // FilePane 不再保留重复轮询 / 签名兜底块。
    expect(paneFile).not.toContain("reloadIfChanged(");
    expect(paneFile).not.toContain("setInterval(");
  });

  it("scope 外直连已收敛：shelf 走 useDirectoryRealtime，搜索/对比不再直调 fsListDir", () => {
    const shelfBrowser = src("../../shelf/ShelfPinnedFolderBrowser.tsx");
    const searchSrc = src("../../../lib/filesWorkspace/workspaceSearch.ts");
    const compareSrc = src("../../../lib/filesWorkspace/folderCompare.ts");
    const cacheSrc = src("../../../lib/filesWorkspace/dirCache.ts");

    expect(shelfBrowser).toContain("useDirectoryRealtime");
    expect(shelfBrowser).not.toContain("setInterval(");
    expect(searchSrc).toContain("readDirPage");
    expect(searchSrc).not.toContain("fsListDir");
    expect(compareSrc).toContain("readDirPage");
    expect(compareSrc).not.toContain("fsListDir");
    expect(cacheSrc).toContain("export function readDirPage");
  });
});
