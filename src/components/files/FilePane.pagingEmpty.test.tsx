/**
 * @vitest-environment jsdom
 *
 * 2026-12-01 专项：空态分页与完整目录搜索。
 * - 第一页为空/无命中但 hasMore=true 时，继续加载入口必须存在；
 * - 窗格搜索覆盖完整目录（不只过滤已加载分页）；
 * - 搜索进行中/完成/无匹配三态可区分。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const dialogMock = vi.hoisted(() => ({ open: vi.fn() }));
const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
  fsStat: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsCreateDir: vi.fn(),
  fsCreateFile: vi.fn(),
  fsRename: vi.fn(),
  fsCopyPaths: vi.fn(),
  fsMovePaths: vi.fn(),
  fsDeletePaths: vi.fn(),
  fsOpenWith: vi.fn(),
  fsOpenTerminal: vi.fn(),
  fsShowProperties: vi.fn(),
  shelfAddPaths: vi.fn(),
  clipboardReadFilesForPaste: vi.fn(async () => null),
}));

vi.mock("@tauri-apps/plugin-dialog", () => dialogMock);
vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }),
}));

import FilePane from "./FilePane";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { bindSettingsStore, __flushFilesWorkspaceWrites } from "../../lib/filesWorkspace/persist";
import { clearFwClipboard } from "../../lib/filesWorkspace/interactions";
import { __resetDirCacheForTests } from "../../lib/filesWorkspace/dirCache";
import { __resetThumbnailCache } from "./preview/thumbnails";

const memSettings = {
  settings: {} as Record<string, unknown>,
  async update(patch: Record<string, unknown>) {
    Object.assign(memSettings.settings, patch);
  },
};
bindSettingsStore(() => memSettings);

function entry(name: string, category = "text") {
  return {
    name,
    kind: "file" as const,
    ext: name.split(".").pop() ?? "",
    size: 10,
    modifiedMs: 1700000000000,
    hidden: false,
    category,
  };
}

function page(path: string, names: string[], hasMore: boolean, nextOffset: number, category = "text") {
  return { path, entries: names.map((name) => entry(name, category)), scanned: nextOffset, nextOffset, hasMore };
}

function hydrate(path: string): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId: "tab-1", path }], activeTabId: "tab-1" }],
      activePaneId: "pane-1",
    },
    "global",
  );
}

function pane() {
  return (
    <FilePane
      paneId="pane-1"
      active
      pageActive
      onHoverZone={() => {}}
      dropHint={null}
      layoutEditMode={false}
      projectRoot={null}
    />
  );
}

const loadMoreButton = () => screen.queryByText("fw.status.loadMore");

beforeEach(() => {
  __resetDirCacheForTests();
  memSettings.settings = {};
  clearFwClipboard();
  __resetThumbnailCache();
  bridgeMocks.fsListDir.mockReset();
  bridgeMocks.fsDirSignature.mockReset();
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("空状态分页", () => {
  it("第一页没有可见条目但 hasMore=true 时仍提供继续加载入口", async () => {
    const DIR = "D:\\empty-first-page";
    bridgeMocks.fsListDir.mockImplementation(async (_path: string, _hidden: boolean, offset: number) =>
      offset === 0 ? page(DIR, [], true, 1) : page(DIR, ["late.txt"], false, 2),
    );

    hydrate(DIR);
    render(pane());

    // 真实空结果态出现，但目录并未读完：继续加载必须可见。
    await screen.findByText("fw.pane.emptyDir");
    expect(loadMoreButton()).toBeTruthy();

    fireEvent.click(loadMoreButton()!);
    await screen.findByText("late.txt");
    expect(bridgeMocks.fsListDir).toHaveBeenLastCalledWith(DIR, false, 1);
  });

  it("搜索无结果但 hasMore=true：区分「已加载部分无匹配」与「确实无匹配」并保留分页入口", async () => {
    const DIR = "D:\\search-zero-but-more";
    bridgeMocks.fsListDir.mockImplementation(async (_path: string, _hidden: boolean, offset: number) =>
      offset === 0 ? page(DIR, ["a.txt"], true, 1) : page(DIR, ["b.txt"], false, 2),
    );

    hydrate(DIR);
    render(pane());
    await screen.findByText("a.txt");

    act(() => {
      useFilesWorkspaceStore.getState().patchTab("pane-1", "tab-1", { search: "zzz" });
    });

    // 完整目录扫描结束（offset 1 已扫描）后仍无命中 → 确实无匹配。
    await waitFor(
      () => {
        expect(bridgeMocks.fsListDir).toHaveBeenCalledWith(DIR, false, 0);
        expect(bridgeMocks.fsListDir).toHaveBeenCalledWith(DIR, false, 1);
      },
      { timeout: 3000 },
    );
    await screen.findByText("fw.pane.noMatch");
    // 结果为空不代表目录读完：继续加载入口仍在。
    expect(loadMoreButton()).toBeTruthy();
  });

  it("首屏无命中、后续页有命中：完整目录搜索把后续页目标补进列表", async () => {
    const DIR = "D:\\search-later-page";
    bridgeMocks.fsListDir.mockImplementation(async (_path: string, _hidden: boolean, offset: number) =>
      offset === 0 ? page(DIR, ["a.txt"], true, 1) : page(DIR, ["target.txt"], false, 2),
    );

    hydrate(DIR);
    render(pane());
    await screen.findByText("a.txt");

    act(() => {
      useFilesWorkspaceStore.getState().patchTab("pane-1", "tab-1", { search: "target" });
    });

    // 已加载页没有命中；完整扫描第二页后目标出现（不是只过滤 listing）。
    expect(screen.queryByText("target.txt")).toBeNull();
    await screen.findByText("target.txt", {}, { timeout: 3000 });
  });

  it("筛选无结果但 hasMore=true：提供清除筛选与继续加载入口", async () => {
    const DIR = "D:\\filter-zero-but-more";
    bridgeMocks.fsListDir.mockImplementation(async (_path: string, _hidden: boolean, offset: number) =>
      offset === 0 ? page(DIR, ["a.txt"], true, 1) : page(DIR, ["b.txt"], false, 2),
    );

    hydrate(DIR);
    render(pane());
    await screen.findByText("a.txt");

    act(() => {
      useFilesWorkspaceStore.getState().patchTab("pane-1", "tab-1", { filter: "image" });
    });

    await screen.findByText("清除筛选");
    expect(loadMoreButton()).toBeTruthy();
    // 图片筛选在完整目录中也没有命中：命中判定与文件类型一致。
    await waitFor(
      () => expect(bridgeMocks.fsListDir).toHaveBeenCalledWith(DIR, false, 1),
      { timeout: 3000 },
    );
  });
});

describe("搜索进行中切换目录（2026-12-01 专项）", () => {
  it("旧目录的搜索结果不得写入新目录视图", async () => {
    const DIR_A = "D:\\search-switch-a";
    const DIR_B = "D:\\search-switch-b";
    let releaseSlowPage: (() => void) | null = null;
    bridgeMocks.fsListDir.mockImplementation(
      (path: string, _hidden: boolean, offset: number) => {
        if (path === DIR_B) {
          return Promise.resolve(page(DIR_B, ["b.txt"], false, 1));
        }
        if (offset === 0) {
          return Promise.resolve(page(DIR_A, ["a.txt"], true, 1));
        }
        // 完整搜索的第二页挂起：模拟慢目录。
        return new Promise((resolve) => {
          releaseSlowPage = () => resolve(page(DIR_A, ["target-a.txt"], false, 2));
        });
      },
    );

    useFilesWorkspaceStore.getState().hydrate(
      {
        tree: { type: "pane", paneId: "pane-1" },
        panes: [
          {
            paneId: "pane-1",
            tabs: [
              { tabId: "tab-1", path: DIR_A },
              { tabId: "tab-2", path: DIR_B },
            ],
            activeTabId: "tab-1",
          },
        ],
        activePaneId: "pane-1",
      },
      "global",
    );
    render(pane());
    await screen.findByText("a.txt");

    act(() => {
      useFilesWorkspaceStore.getState().patchTab("pane-1", "tab-1", { search: "target" });
    });
    await waitFor(() => expect(releaseSlowPage).not.toBeNull(), { timeout: 3000 });

    // 搜索仍在途时切到 B：旧目录的扫描必须被取消/丢弃。
    fireEvent.pointerDown(screen.getAllByRole("tab")[1]);
    await screen.findByText("b.txt");
    releaseSlowPage!();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.queryByText("target-a.txt")).toBeNull();
    expect(screen.getByText("b.txt")).toBeTruthy();
  });
});

describe("标签切换的目录缓存复用（2026-12-01 专项）", () => {  it("已加载三页的目录切走再回来，分页保留且不重发第一页", async () => {
    const DIR_A = "D:\\tab-cache-a";
    const DIR_B = "D:\\tab-cache-b";
    bridgeMocks.fsListDir.mockImplementation(
      async (path: string, _hidden: boolean, offset: number) => {
        if (path === DIR_A) {
          return offset === 0
            ? page(DIR_A, ["a.txt"], true, 1)
            : page(DIR_A, ["a2.txt"], false, 2);
        }
        return page(DIR_B, ["b.txt"], false, 1);
      },
    );

    useFilesWorkspaceStore.getState().hydrate(
      {
        tree: { type: "pane", paneId: "pane-1" },
        panes: [
          {
            paneId: "pane-1",
            tabs: [
              { tabId: "tab-1", path: DIR_A },
              { tabId: "tab-2", path: DIR_B },
            ],
            activeTabId: "tab-1",
          },
        ],
        activePaneId: "pane-1",
      },
      "global",
    );
    render(pane());

    await screen.findByText("a.txt");
    fireEvent.click(loadMoreButton()!);
    await screen.findByText("a2.txt");
    const callsBefore = bridgeMocks.fsListDir.mock.calls.filter((call) => call[0] === DIR_A).length;

    const tabs = screen.getAllByRole("tab");
    fireEvent.pointerDown(tabs[1]);
    await screen.findByText("b.txt");
    fireEvent.pointerDown(tabs[0]);

    // 回到 A：两页都还在，且没有重新请求第一页（复用缓存而不是覆盖分页）。
    await screen.findByText("a.txt");
    expect(screen.getByText("a2.txt")).toBeTruthy();
    const callsAfter = bridgeMocks.fsListDir.mock.calls.filter((call) => call[0] === DIR_A).length;
    expect(callsAfter).toBe(callsBefore);
  });
});
