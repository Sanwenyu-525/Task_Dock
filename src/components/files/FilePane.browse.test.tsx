/**
 * @vitest-environment jsdom
 */
//! 空窗格「浏览文件夹」组件测试（第三轮 P0）：
//! - 用户取消系统选择器 → 当前标签与布局**完全不变**；
//! - 选中可读目录 → 在该空窗格里真正打开（不覆盖、不白屏）。
//!
//! 与 `folderPicker.test.ts` 的纯函数测试互补：这里走真实点击 → 原生边界。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const dialogMock = vi.hoisted(() => ({ open: vi.fn() }));
const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
  fsStat: vi.fn(),
  fsProbeDirectory: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsCreateDir: vi.fn(),
  fsCreateFile: vi.fn(),
  fsRename: vi.fn(),
  fsCopyPaths: vi.fn(),
  fsMovePaths: vi.fn(),
  fsDeletePaths: vi.fn(),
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
import { paneIds } from "../../lib/filesWorkspace/model";
import {
  bindSettingsStore,
  __flushFilesWorkspaceWrites,
} from "../../lib/filesWorkspace/persist";
import { __resetDirCacheForTests } from "../../lib/filesWorkspace/dirCache";

const memSettings: { settings: Record<string, unknown>; update: (patch: Record<string, unknown>) => Promise<void> } = {
  settings: {},
  async update(patch) {
    Object.assign(memSettings.settings, patch);
  },
};
bindSettingsStore(() => memSettings);

const DIR = "D:\\browse-target";

function stat(kind: "dir" | "file" | "missing", exists = true) {
  return {
    path: DIR,
    exists,
    kind,
    size: null,
    createdMs: null,
    modifiedMs: null,
    readonly: false,
    hidden: false,
    childCount: 0,
    childTruncated: false,
  };
}

function hydrateEmpty(): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [], activeTabId: null }],
      activePaneId: "pane-1",
    },
    "global",
  );
}

beforeEach(() => {
  __resetDirCacheForTests();
  dialogMock.open.mockReset();
  bridgeMocks.fsStat.mockReset();
  bridgeMocks.fsProbeDirectory.mockReset().mockResolvedValue({ path: DIR, status: "ok" });
  memSettings.settings = {};
  bridgeMocks.fsListDir.mockResolvedValue({ path: DIR, truncated: false, entries: [] });
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  hydrateEmpty();
});

afterEach(async () => {
  cleanup();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("空窗格浏览文件夹", () => {
  it("取消系统选择器：不新增标签、不改变布局（§4.5）", async () => {
    dialogMock.open.mockResolvedValue(null);
    render(<FilePane paneId="pane-1" active pageActive onHoverZone={() => {}} dropHint={null} layoutEditMode={false} projectRoot={null} />);
    const button = await screen.findByText("fw.pane.browseFolder");
    fireEvent.click(button);
    await waitFor(() => expect(dialogMock.open).toHaveBeenCalled());
    // 取消后仍是原来的单空窗格。
    expect(paneIds(useFilesWorkspaceStore.getState().tree)).toEqual(["pane-1"]);
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs).toHaveLength(0);
  });

  it("选中可读目录：在该窗格打开为新标签", async () => {
    dialogMock.open.mockResolvedValue(DIR);
    bridgeMocks.fsStat.mockResolvedValue([stat("dir")]);
    render(<FilePane paneId="pane-1" active pageActive onHoverZone={() => {}} dropHint={null} layoutEditMode={false} projectRoot={null} />);
    fireEvent.click(await screen.findByText("fw.pane.browseFolder"));
    await waitFor(() => {
      expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs).toHaveLength(1);
    });
    const tab = useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0];
    expect(tab.path).toBe(DIR);
    // 最近目录同步记录（便于下次空窗格直接打开）。
    expect(useFilesWorkspaceStore.getState().recentDirs).toContain(DIR);
  });

  it.each(["切换工作区", "切出后切回"])("目录探测迟到：%s，不新增标签或最近目录", async (scopeChange) => {
    dialogMock.open.mockResolvedValue(DIR);
    let resolveProbe!: (result: { path: string; status: "ok" }) => void;
    const probe = new Promise<{ path: string; status: "ok" }>((resolve) => {
      resolveProbe = resolve;
    });
    bridgeMocks.fsProbeDirectory.mockReturnValueOnce(probe);
    renderDirPane();

    fireEvent.click(await screen.findByText("fw.pane.browseFolder"));
    await waitFor(() => expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(DIR));

    act(() => {
      const { setStateKey, stateKey } = useFilesWorkspaceStore.getState();
      setStateKey("project:picker-regression");
      if (scopeChange === "切出后切回") setStateKey(stateKey);
    });
    const before = useFilesWorkspaceStore.getState();
    const tabs = [...before.panes["pane-1"].tabs];
    const recentDirs = [...before.recentDirs];

    await act(async () => {
      resolveProbe({ path: DIR, status: "ok" });
      await probe;
    });

    const after = useFilesWorkspaceStore.getState();
    expect(after.panes["pane-1"].tabs).toEqual(tabs);
    expect(after.recentDirs).toEqual(recentDirs);
  });

  it("再次浏览时先返回的旧探测不打开目录，也不取消新请求", async () => {
    const oldDir = "D:\\old-browse-target";
    type Probe = { path: string; status: "ok" };
    let finishOld!: (result: Probe) => void;
    let finishNew!: (result: Probe) => void;
    const oldProbe = new Promise<Probe>((resolve) => { finishOld = resolve; });
    const newProbe = new Promise<Probe>((resolve) => { finishNew = resolve; });
    dialogMock.open.mockResolvedValueOnce(oldDir).mockResolvedValueOnce(DIR);
    bridgeMocks.fsProbeDirectory.mockReturnValueOnce(oldProbe).mockReturnValueOnce(newProbe);
    render(<FilePane paneId="pane-1" active pageActive onHoverZone={() => {}} dropHint={null} layoutEditMode={false} projectRoot={null} />);

    const browse = await screen.findByText("fw.pane.browseFolder");
    fireEvent.click(browse);
    await waitFor(() => expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(oldDir));
    fireEvent.click(browse);
    await waitFor(() => expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(DIR));
    await act(async () => { finishOld({ path: oldDir, status: "ok" }); await oldProbe; });
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs).toHaveLength(0);
    expect(useFilesWorkspaceStore.getState().recentDirs).not.toContain(oldDir);

    await act(async () => { finishNew({ path: DIR, status: "ok" }); await newProbe; });
    const state = useFilesWorkspaceStore.getState();
    expect(state.panes["pane-1"].tabs.map(({ path }) => path)).toEqual([DIR]);
    expect(state.recentDirs).toContain(DIR);
    expect(state.recentDirs).not.toContain(oldDir);
  });

  it("选中后被删除 → 提示错误，页面保持空窗格（不白屏）", async () => {
    dialogMock.open.mockResolvedValue(DIR);
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ path: DIR, status: "notFound" });
    bridgeMocks.fsStat.mockResolvedValue([stat("missing", false)]);
    render(<FilePane paneId="pane-1" active pageActive onHoverZone={() => {}} dropHint={null} layoutEditMode={false} projectRoot={null} />);
    act(() => {
      fireEvent.click(screen.getByText("fw.pane.browseFolder"));
    });
    await waitFor(() => expect(dialogMock.open).toHaveBeenCalled());
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs).toHaveLength(0);
    // 空态仍在（文案键来自 mock 的 t）。
    expect(screen.getByText("fw.pane.noDir")).toBeTruthy();
  });
});

/** 建立带单个目录标签的窗格（空目录/工具栏用例共用）。 */
function hydrateDirTab(path = DIR, tabId = "t1"): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId, path }], activeTabId: tabId }],
      activePaneId: "pane-1",
    },
    "global",
  );
}

function renderDirPane(): ReturnType<typeof render> {
  return render(
    <FilePane paneId="pane-1" active pageActive onHoverZone={() => {}} dropHint={null} layoutEditMode={false} projectRoot={null} />,
  );
}

describe("空目录空态操作（features §15.6）", () => {
  it("空目录提供 新建文件夹/粘贴/刷新 三个操作", async () => {
    hydrateDirTab();
    renderDirPane();
    expect(await screen.findByText("fw.menu.newFolder")).toBeTruthy();
    expect(screen.getByText("fw.menu.paste")).toBeTruthy();
    expect(screen.getByText("fw.menu.refresh")).toBeTruthy();
  });

  it("内部剪贴板为空时粘贴操作禁用", async () => {
    hydrateDirTab();
    renderDirPane();
    const paste = (await screen.findByText("fw.menu.paste")).closest("button")!;
    expect(paste.disabled).toBe(true);
  });

  it("搜索无结果提供「清空搜索」，点击清空 tab.search", async () => {
    hydrateDirTab();
    act(() => useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { search: "abc" }));
    renderDirPane();
    const clear = await screen.findByText("清空搜索");
    fireEvent.click(clear);
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].search).toBe(""),
    );
  });

  it("筛选无结果提供「清除筛选」，点击恢复 all", async () => {
    hydrateDirTab();
    act(() => useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { filter: "image" }));
    renderDirPane();
    const clear = await screen.findByText("清除筛选");
    fireEvent.click(clear);
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].filter).toBe("all"),
    );
  });
});

describe("工具栏视图入口渲染分支（架构 §2.5.5）", () => {
  const files = [0, 1, 2].map((i) => ({
    name: `f${i}.txt`,
    kind: "file" as const,
    ext: "txt",
    size: 1,
    modifiedMs: 1,
    hidden: false,
    category: "text",
  }));

  beforeEach(() => {
    bridgeMocks.fsListDir.mockResolvedValue({ path: DIR, truncated: false, entries: files });
  });

  it("网格模式渲染密度/排序/窄窗格综合入口；窄入口携带复合类名供层叠收敛", async () => {
    hydrateDirTab();
    act(() => useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { viewMode: "grid" }));
    const { container } = renderDirPane();
    await screen.findByText("f0.txt");
    expect(container.querySelector(".fw-view-options-trigger")).toBeTruthy();
    expect(container.querySelector(".fw-sort-trigger")).toBeTruthy();
    const narrow = container.querySelector<HTMLElement>(".fw-narrow-view-trigger")!;
    expect(narrow).toBeTruthy();
    expect(narrow.className).toContain("fw-icon-btn");
    // 宽/窄档的实际显隐由容器查询层叠决定：真实浏览器 getComputedStyle
    // 验证见 testing §24.3，jsdom 不作层叠断言。
  });

  it("列表模式不渲染密度/排序/综合入口，同一功能无重复常驻入口", async () => {
    hydrateDirTab();
    act(() => useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { viewMode: "list" }));
    const { container } = renderDirPane();
    await screen.findByText("f0.txt");
    expect(container.querySelector(".fw-view-options-trigger")).toBeNull();
    expect(container.querySelector(".fw-sort-trigger")).toBeNull();
    expect(container.querySelector(".fw-narrow-view-trigger")).toBeNull();
    // 分段切换保留。
    expect(container.querySelector(".fw-view-switch")).toBeTruthy();
  });
});
