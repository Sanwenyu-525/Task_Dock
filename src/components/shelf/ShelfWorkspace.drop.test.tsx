/**
 * @vitest-environment jsdom
 */
//! 完整暂存架拖入端到端：真实 `lib/fileDrop` 仲裁 + 假 Webview 事件源 + 真实 `useShelfStore`。
//!
//! 只 mock 两个边界：
//! - `@tauri-apps/api/webview`：提供可控的 `onDragDropEvent` 事件源；
//! - `lib/bridge`：IPC 边界（后端返回值由用例决定）。
//!
//! 与 `ShelfWorkspace.test.tsx` 的差异：这里不 mock `registerFileDropConsumer`，
//! 断言的是「真实事件链 → 真实 store → 列表出现条目」与真实 IPC 参数，而不是
//! 「注册函数被调用了几次」。

import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({
  shelfAddPaths: vi.fn(),
  shelfList: vi.fn(),
  shelfGroups: vi.fn(),
  shelfStats: vi.fn(),
  shelfCheckExists: vi.fn(),
  shelfDropTargets: vi.fn(),
  shelfDropToDirectory: vi.fn(),
  shelfDropPathsToFolder: vi.fn(),
  shelfDownloadImageToFolder: vi.fn(),
  shelfDownloadFileToFolder: vi.fn(),
  shelfDropTargetOpen: vi.fn(),
  shelfReadImage: vi.fn(async () => null),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  listTasks: vi.fn(async () => []),
  shelfTaskLinks: vi.fn(async () => []),
  // 通用拖入（非路径内容）：只传 operationId，内容留在后端暂存区。
  dragPayloadCommitShelf: vi.fn(),
  dragPayloadCommitDirectory: vi.fn(),
  dragPayloadCommitFolder: vi.fn(),
  dragPayloadDiscard: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return { ...actual, ...api };
});

type DragHandler = (event: { payload: Record<string, unknown> }) => void;

const webview = vi.hoisted(() => {
  const listeners = new Set<(event: { payload: Record<string, unknown> }) => void>();
  // 原生桥事件（taskdock://drag-*）：与内置路径通道分开捕获。
  const bridgeListeners = new Map<
    string,
    Set<(event: { payload: Record<string, unknown> }) => void>
  >();
  const onDragDropEvent = vi.fn(
    async (cb: (event: { payload: Record<string, unknown> }) => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  );
  return { listeners, bridgeListeners, onDragDropEvent };
});

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: webview.onDragDropEvent,
    listen: (name: string, cb: (event: { payload: Record<string, unknown> }) => void) => {
      const set = webview.bridgeListeners.get(name) ?? new Set();
      set.add(cb);
      webview.bridgeListeners.set(name, set);
      return Promise.resolve(() => {
        webview.bridgeListeners.get(name)?.delete(cb);
      });
    },
  }),
}));

import ShelfWorkspace from "./ShelfWorkspace";
import { createProductionShelfDependencies } from "./shelfDependencies.production";

/** 业务测试统一装配生产依赖；预览隔离由 ShelfPanelAdapter.isolation 专项覆盖。 */
const shelfDependencies = createProductionShelfDependencies();
import { __resetFileDrop, fileDropListening } from "../../lib/fileDrop";
import { __resetWindowHostForTests, setWindowHostRole, WorkbenchPageActiveContext } from "../../lib/windowHost";
import { useShelfStore } from "../../store/useShelfStore";
import { useDropTargetsStore, __resetDropSubmitGuard } from "../../store/useDropTargetsStore";
import { useEdgeSnapStore } from "../../store/useEdgeSnapStore";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import type { ShelfAddReport, ShelfItem } from "../../lib/bridge";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);
let serverItems: ShelfItem[] = [];
let nextId = 1;
/** 每个用例可替换的后端返回值；null 时按「全部成功」处理。 */
let addOutcome:
  | ((paths: string[], mode: "reference" | "managed") => ShelfAddReport)
  | null = null;

function itemFor(path: string, mode: "reference" | "managed" = "reference"): ShelfItem {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
  const kind = ext === null ? "folder" : IMAGE_EXTS.has(ext) ? "image" : "file";
  const seq = nextId++;
  const created = new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();
  return {
    id: `drop-${seq}`,
    kind,
    display_name: name,
    source_kind: "drag",
    storage_mode: mode,
    original_path: path,
    managed_path: mode === "managed" ? `C:\\TaskDock\\shelf\\${name}` : null,
    content: null,
    byte_size: 1024,
    file_ext: ext,
    favorite: false,
    pinned: false,
    exists_state: "ok",
    group_id: "shelf-default",
    scene_id: null,
    note: "",
    expire_at: null,
    created_at: created,
    updated_at: created,
  };
}

function defaultOutcome(paths: string[], mode: "reference" | "managed"): ShelfAddReport {
  return { added: paths.map((path) => itemFor(path, mode)), failed: [] };
}

function stats(total: number) {
  return {
    total,
    file_count: total,
    image_count: 0,
    folder_count: 0,
    link_count: 0,
    text_count: 0,
    managed_bytes: 0,
    disk_bytes: 0,
    quota_mb: 2048,
  };
}

function groupFor(
  id: string,
  name: string,
  over: Partial<{
    file_count: number;
    folder_count: number;
    builtin: boolean;
  }> = {},
) {
  const fileCount = over.file_count ?? 0;
  const folderCount = over.folder_count ?? 0;
  return {
    id,
    name,
    builtin: over.builtin ?? id === "shelf-default",
    sort_order: 0,
    item_count: fileCount + folderCount,
    icon_key: "folder" as const,
    color_token: "neutral" as const,
    file_count: fileCount,
    folder_count: folderCount,
  };
}

function emit(payload: Record<string, unknown>) {
  for (const handler of [...webview.listeners]) handler({ payload });
}

const BRIDGE_PROBE = "taskdock://drag-probe";
const BRIDGE_ACCEPTED = "taskdock://drag-accepted";
const BRIDGE_PAYLOAD = "taskdock://drag-payload";

/** 触发一次原生桥事件（模拟 Rust `taskdock://drag-*` 的 emit）。 */
function emitBridge(name: string, payload: Record<string, unknown>) {
  for (const handler of [...(webview.bridgeListeners.get(name) ?? [])]) {
    handler({ payload });
  }
}

/** 一次完整会话：enter → over → drop。position 省略即模拟「系统未给出坐标」。 */
function emitSession(
  paths: string[],
  position?: { x: number; y: number },
  overrides: { skipOver?: boolean } = {},
) {
  emit({ type: "enter", paths, ...(position ? { position } : {}) });
  if (!overrides.skipOver) emit({ type: "over", ...(position ? { position } : {}) });
  emit({ type: "drop", paths, ...(position ? { position } : {}) });
}

function toastMessages(): string[] {
  return useUiStore.getState().toasts.map((t) => t.message);
}

function lastToast() {
  return useUiStore.getState().toasts.at(-1);
}

/** 让松手/悬停坐标命中指定元素（自动恢复 elementFromPoint）。 */
function pointAtElement(el: Element) {
  const original = document.elementFromPoint;
  document.elementFromPoint = () => el;
  return () => {
    document.elementFromPoint = original;
  };
}

async function renderShelf() {
  const utils = render(<ShelfWorkspace active dependencies={shelfDependencies} />);
  await screen.findByPlaceholderText("搜索文件、文件夹（名称 / 内容 / 备注）");
  await waitFor(() => expect(webview.onDragDropEvent).toHaveBeenCalled());
  await waitFor(() => expect(fileDropListening()).toBe(true));
  // 原生桥的三个监听是异步挂载的：等到位后再发事件，避免时序假失败。
  await waitFor(() =>
    expect(webview.bridgeListeners.get(BRIDGE_PROBE)?.size ?? 0).toBeGreaterThan(0),
  );
  return utils;
}

beforeEach(() => {
  setWindowHostRole("workbench");
  __resetFileDrop();
  // 清空 store 模块级的「重复提交」窗口：投递用例间同一目标+同一路径
  // 的 700ms 去重不得跨用例生效。
  __resetDropSubmitGuard();
  webview.listeners.clear();
  webview.bridgeListeners.clear();
  webview.onDragDropEvent.mockClear();
  Object.values(api).forEach((fn) => fn.mockReset());

  serverItems = [];
  nextId = 1;
  addOutcome = null;

  api.shelfList.mockImplementation(async () => ({
    items: [...serverItems],
    total: serverItems.length,
  }));
  api.shelfGroups.mockResolvedValue([]);
  api.shelfStats.mockImplementation(async () => stats(serverItems.length));
  api.shelfCheckExists.mockResolvedValue([]);
  api.shelfDropTargets.mockResolvedValue([]);
  // 文件夹条目落点：默认「复制 1 项成功」，个别用例覆盖。
  api.shelfDropPathsToFolder.mockResolvedValue(dropReportFixture({ total: 1, success: 1 }));
  api.shelfDownloadFileToFolder.mockResolvedValue(
    dropReportFixture({ total: 1, success: 1 }),
  );
  api.shelfDownloadImageToFolder.mockResolvedValue(
    dropReportFixture({ total: 1, success: 1 }),
  );
  api.dragPayloadCommitFolder.mockResolvedValue(dropReportFixture({ total: 1, success: 1 }));
  // 通用拖入：默认「链接暂存成功」，个别用例覆盖。
  api.dragPayloadDiscard.mockResolvedValue(true);
  api.dragPayloadCommitShelf.mockResolvedValue({
    operationId: "op-bridge",
    kind: "url",
    added: [itemFor("C:\\shelf-link.txt")],
    failed: [],
    failures: [],
    skipped: 0,
  });
  api.getSettings.mockResolvedValue({
    shelf_auto_cleanup_enabled: false,
    shelf_retention_days: 30,
  });
  api.updateSettings.mockResolvedValue(undefined);
  api.shelfAddPaths.mockImplementation(
    async (paths: string[], mode: "reference" | "managed") => {
      const report = (addOutcome ?? defaultOutcome)(paths, mode);
      if (report.added.length > 0) {
        serverItems = [...report.added, ...serverItems];
      }
      return report;
    },
  );

  useShelfStore.setState({
    items: [],
    total: 0,
    groups: [],
    stats: stats(0),
    filter: { search: "", kind: "all", group_id: "all", favorite_only: false },
    loading: false,
    error: null,
    mutationSyncError: null,
    deletionBusy: false,
    cleanupBusy: false,
    recent: [],
    recentLoading: false,
    recentLoaded: false,
    recentError: null,
    selectedIds: [],
    detailId: null,
    lastCleanup: null,
  });
  useDropTargetsStore.setState({
    targets: [],
    loading: false,
    loaded: false,
    lastProbeAt: null,
    error: null,
    ops: {},
    reports: {},
    reportNames: {},
    lastTargetId: null,
    manageRequest: 0,
  });
  useEdgeSnapStore.setState({ phase: "free" });
  useGlobalSearchStore.setState({ pendingLocate: null });
  useSettingsStore.setState({ settings: null });
  useUiStore.setState({ toast: null, toasts: [] });
});

afterEach(() => {
  cleanup();
  __resetWindowHostForTests();
  __resetFileDrop();
  webview.listeners.clear();
});

describe("完整暂存架拖入 · 真实事件链", () => {
  it.each([
    {
      label: "单个 PNG",
      paths: ["C:\\tmp\\a.png"],
      names: ["a.png"],
    },
    {
      label: "单个 PDF",
      paths: ["C:\\tmp\\报告.pdf"],
      names: ["报告.pdf"],
    },
    {
      label: "多文件",
      paths: ["C:\\tmp\\a.png", "C:\\tmp\\b.pdf", "D:\\资料\\c.docx"],
      names: ["a.png", "b.pdf", "c.docx"],
    },
    {
      label: "文件夹",
      paths: ["C:\\tmp\\素材 文件夹"],
      names: ["素材 文件夹"],
    },
    {
      label: "中文名",
      paths: ["C:\\tmp\\项目 计划\\需求 文档.pdf"],
      names: ["需求 文档.pdf"],
    },
    {
      label: "含空格路径",
      paths: ["C:\\tmp\\my folder\\a b.png"],
      names: ["a b.png"],
    },
  ])("$label：enter → over → drop 后真实 store 出现条目", async ({ paths, names }) => {
    await renderShelf();

    act(() => emitSession(paths, { x: 100, y: 100 }));

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths).toHaveBeenCalledWith(
      paths,
      "reference",
      "drag",
      "shelf-default",
      expect.stringMatching(/^[0-9a-f]{16}$/),
    );

    for (const name of names) {
      expect(await screen.findByText(name)).toBeTruthy();
    }
    expect(useShelfStore.getState().items.map((i) => i.display_name)).toEqual(
      expect.arrayContaining(names),
    );
    expect(lastToast()).toMatchObject({ kind: "success" });
    expect(lastToast()?.message).toBe(`已暂存 ${names.length} 项`);
  });

  it("连续拖入两个批次：第二个条目亮起时，第一个仍保持保存高亮", async () => {
    await renderShelf();
    const saved = (name: string) =>
      screen.getByText(name).closest<HTMLElement>("[data-shelf-id]")?.dataset.shelfDropSaved;

    await act(async () => emitSession(["C:\\tmp\\recent-first.pdf"], { x: 100, y: 100 }));
    await waitFor(() => expect(saved("recent-first.pdf")).toBe("true"));

    await act(async () => emitSession(["C:\\tmp\\recent-second.pdf"], { x: 100, y: 100 }));
    await waitFor(() => expect(saved("recent-second.pdf")).toBe("true"));
    expect(saved("recent-first.pdf")).toBe("true");
    expect(api.shelfAddPaths.mock.calls.map(([paths]) => paths)).toEqual([
      ["C:\\tmp\\recent-first.pdf"],
      ["C:\\tmp\\recent-second.pdf"],
    ]);
  });

  it("成功回执后延迟挂载：从条目出现时才计算完整高亮时长", async () => {
    // 入库返回成功，但权威列表暂时未发布新条目；随后正常刷新再挂载。
    let published = false;
    api.shelfList.mockImplementation(async () => ({
      items: published ? [...serverItems] : [],
      total: published ? serverItems.length : 0,
    }));
    const { unmount } = await renderShelf();
    const list = screen.getByRole("list", { name: "暂存条目" });
    vi.useFakeTimers();
    try {
      await act(async () => emitSession(["C:\\tmp\\delayed.pdf"], { x: 100, y: 100 }));
      expect(lastToast()).toMatchObject({ kind: "success", message: "已暂存 1 项" });
      expect(serverItems).toHaveLength(1);
      const row = () => list.querySelector<HTMLElement>('[data-shelf-id="' + serverItems[0].id + '"]');
      expect(row()).toBeNull();

      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(row()).toBeNull();

      published = true;
      await act(async () => { await useShelfStore.getState().load({ silent: true }); });
      expect(row()?.dataset.shelfDropSaved).toBe("true");

      await act(async () => { await vi.advanceTimersByTimeAsync(2399); });
      expect(row()?.dataset.shelfDropSaved).toBe("true");
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(row()).not.toBeNull();
      expect(row()?.dataset.shelfDropSaved).toBeUndefined();
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("拖入高亮：enter/over 出现，drop 后立即清除", async () => {
    const { container } = await renderShelf();

    act(() => emit({ type: "enter", paths: ["C:\\tmp\\a.png"], position: { x: 10, y: 10 } }));
    expect(container.querySelector(".shelf-workspace.drag-over")).toBeTruthy();
    expect(container.querySelector(".shelf-drop-hint")).toBeTruthy();

    act(() => emit({ type: "over", position: { x: 12, y: 12 } }));
    expect(container.querySelector(".shelf-workspace.drag-over")).toBeTruthy();

    act(() => emitSession(["C:\\tmp\\a.png"], { x: 12, y: 12 }, { skipOver: true }));
    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(container.querySelector(".shelf-workspace.drag-over")).toBeNull();
    expect(container.querySelector(".shelf-drop-hint")).toBeNull();
  });

  it("重复 drop：同一会话只执行一次", async () => {
    await renderShelf();

    act(() => {
      emit({ type: "enter", paths: ["C:\\tmp\\a.png"], position: { x: 10, y: 10 } });
      emit({ type: "over", position: { x: 10, y: 10 } });
      emit({ type: "drop", paths: ["C:\\tmp\\a.png"], position: { x: 10, y: 10 } });
      emit({ type: "drop", paths: ["C:\\tmp\\a.png"], position: { x: 10, y: 10 } });
    });

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths).toHaveBeenCalledTimes(1);
  });

  it("无坐标 drop：仍可执行（完整暂存架不依赖命中测试）", async () => {
    await renderShelf();

    act(() => emitSession(["C:\\tmp\\a.png"]));

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths).toHaveBeenCalledWith(
      ["C:\\tmp\\a.png"],
      "reference",
      "drag",
      "shelf-default",
      expect.stringMatching(/^[0-9a-f]{16}$/),
    );
    expect(await screen.findByText("a.png")).toBeTruthy();
  });

  it("enter 后 leave 再 drop：不执行且高亮已清除", async () => {
    const { container } = await renderShelf();

    act(() => emit({ type: "enter", paths: ["C:\\tmp\\a.png"], position: { x: 10, y: 10 } }));
    expect(container.querySelector(".shelf-workspace.drag-over")).toBeTruthy();

    act(() => emit({ type: "leave", position: { x: 10, y: 10 } }));
    expect(container.querySelector(".shelf-workspace.drag-over")).toBeNull();

    act(() => emit({ type: "drop", paths: ["C:\\tmp\\a.png"], position: { x: 10, y: 10 } }));
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
    expect(toastMessages().some((m) => m.includes("已暂存"))).toBe(false);
  });

  it("页面卸载后迟到的 drop：不执行并释放 Webview 订阅", async () => {
    const { unmount } = await renderShelf();
    const staleHandler = [...webview.listeners][0] as DragHandler;
    expect(staleHandler).toBeTruthy();

    unmount();
    expect(webview.listeners.size).toBe(0);

    act(() =>
      staleHandler({
        payload: { type: "drop", paths: ["C:\\tmp\\late.png"], position: { x: 1, y: 1 } },
      }),
    );
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
  });

  it("切到「投递目标管理」后清整页高亮、订阅保留（投递区仍按落点路由）", async () => {
    const { container } = await renderShelf();

    act(() => emit({ type: "enter", paths: ["C:\\tmp\\a.png"], position: { x: 1, y: 1 } }));
    expect(container.querySelector(".shelf-workspace.drag-over")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "更多暂存架操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "投递目标管理" }));

    await waitFor(() => expect(screen.getByText("投递目标")).toBeTruthy());
    // 目标管理视图不再释放消费者：拖入由同一消费者按松手坐标路由（卡片投递/空白暂存）。
    await waitFor(() => expect(webview.listeners.size).toBe(1));
    // 进入视图后整页暂存遮罩立即清除（不掩盖目标卡片）。
    expect(container.querySelector(".shelf-workspace.drag-over")).toBeNull();
    expect(container.querySelector(".shelf-drop-hint")).toBeNull();
  });

  it("引用/托管模式切换：传给后端正确的 storageMode", async () => {
    await renderShelf();

    act(() => emitSession(["C:\\tmp\\a.png"], { x: 10, y: 10 }));
    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths.mock.calls[0]).toEqual([
      ["C:\\tmp\\a.png"],
      "reference",
      "drag",
      "shelf-default",
      expect.stringMatching(/^[0-9a-f]{16}$/),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "更多添加方式" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "保存副本到托管目录" }));

    act(() => emitSession(["C:\\tmp\\b.pdf"], { x: 10, y: 10 }));
    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(2));
    expect(api.shelfAddPaths.mock.calls[1]).toEqual([
      ["C:\\tmp\\b.pdf"],
      "managed",
      "drag",
      "shelf-default",
      expect.stringMatching(/^[0-9a-f]{16}$/),
    ]);
    await waitFor(() =>
      expect(
        useShelfStore
          .getState()
          .items.some((i) => i.display_name === "b.pdf" && i.storage_mode === "managed"),
      ).toBe(true),
    );
  });
});

describe("完整暂存架拖入 · 失败与空批次", () => {
  it("部分失败：一条汇总 toast，成功数与首条失败原因都在", async () => {
    addOutcome = (paths, mode) => ({
      added: [itemFor(paths[0], mode)],
      failed: [
        { path: paths[1], reason: "路径不存在" },
        { path: paths[2], reason: "拒绝访问" },
      ],
    });
    await renderShelf();

    act(() =>
      emitSession(
        ["C:\\tmp\\ok.png", "C:\\tmp\\missing.png", "C:\\tmp\\denied.png"],
        { x: 10, y: 10 },
      ),
    );

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    const card = (await screen.findByText("ok.png")).closest<HTMLElement>("[data-shelf-id]");
    await waitFor(() => expect(card?.dataset.shelfDropSaved).toBe("true"));
    expect(document.querySelectorAll("[data-shelf-drop-saved]")).toHaveLength(1);
    await waitFor(() => expect(useUiStore.getState().toasts).toHaveLength(1));
    expect(lastToast()).toMatchObject({
      kind: "warning",
      message: "已暂存 1 项，2 项失败：missing.png — 路径不存在",
    });
  });

  it("全部失败：不报成功，优先使用后端 code，并汇总失败数量", async () => {
    addOutcome = (paths) => ({
      added: [],
      failed: [
        { path: paths[0], reason: "ENOENT: no such file", code: "not_found" },
        { path: paths[1], reason: "拒绝访问", code: "permission_denied" },
      ],
    });
    await renderShelf();

    act(() => emitSession(["C:\\tmp\\missing.png", "C:\\tmp\\denied.png"], { x: 10, y: 10 }));

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(lastToast()?.kind).toBe("error"));
    expect(lastToast()?.message).toBe("无法添加「missing.png」：文件不存在（共 2 项失败）");
    expect(toastMessages().some((m) => m.includes("ENOENT"))).toBe(false);
    expect(toastMessages().some((m) => m.includes("已暂存"))).toBe(false);
    expect(useShelfStore.getState().items).toHaveLength(0);
  });

  it("added=0 且 failed=0：不静默成功，明确提示没有可添加的文件", async () => {
    addOutcome = () => ({ added: [], failed: [] });
    await renderShelf();

    act(() => emitSession(["C:\\tmp\\ghost.png"], { x: 10, y: 10 }));

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(lastToast()?.message).toBe("没有可添加的文件"));
    expect(lastToast()?.kind).toBe("warning");
    expect(toastMessages().some((m) => m.includes("已暂存"))).toBe(false);
  });

  it("空白/相对路径：不调用 addPaths，明确失败且不显示「已暂存」", async () => {
    await renderShelf();

    act(() => emitSession(["   ", "relative\\a.png", "a.png"], { x: 10, y: 10 }));

    await waitFor(() => expect(lastToast()?.kind).toBe("error"));
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
    expect(lastToast()?.message).toBe("无法添加「（空路径）」：路径为空（共 3 项失败）");
    expect(toastMessages().some((m) => m.includes("已暂存"))).toBe(false);
  });

  it("部分路径无效：只把有效绝对路径交给后端，无效项并入失败汇总", async () => {
    await renderShelf();

    act(() => emitSession(["C:\\tmp\\ok.png", "relative\\a.png"], { x: 10, y: 10 }));

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths).toHaveBeenCalledWith(
      ["C:\\tmp\\ok.png"],
      "reference",
      "drag",
      "shelf-default",
      expect.stringMatching(/^[0-9a-f]{16}$/),
    );
    await waitFor(() =>
      expect(lastToast()?.message).toBe(
        "已暂存 1 项，1 项失败：a.png — 只接受绝对路径",
      ),
    );
  });

  it("空 paths：静默复位高亮，不调用后端也不显示「已暂存」", async () => {
    const { container } = await renderShelf();

    act(() => emit({ type: "enter", paths: [], position: { x: 10, y: 10 } }));
    expect(container.querySelector(".shelf-workspace.drag-over")).toBeTruthy();

    act(() => emit({ type: "drop", paths: [], position: { x: 10, y: 10 } }));
    expect(container.querySelector(".shelf-workspace.drag-over")).toBeNull();
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
    expect(toastMessages()).toHaveLength(0);
  });
});

describe("完整暂存架拖入 · 生命周期门控", () => {
  it("StrictMode 双挂载后只保留一条订阅，拖入仍生效", async () => {
    render(
      <StrictMode>
        <ShelfWorkspace active dependencies={shelfDependencies} />
      </StrictMode>,
    );
    await screen.findByPlaceholderText("搜索文件、文件夹（名称 / 内容 / 备注）");
    await waitFor(() => expect(fileDropListening()).toBe(true));

    expect(webview.onDragDropEvent).toHaveBeenCalledTimes(1);
    expect(webview.listeners.size).toBe(1);

    act(() => emitSession(["C:\\tmp\\a.png"], { x: 10, y: 10 }));
    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
  });

  it("拖拽会话中切换添加方式不重注册，松手仍按最新模式执行", async () => {
    await renderShelf();
    expect(webview.onDragDropEvent).toHaveBeenCalledTimes(1);

    act(() => {
      emit({ type: "enter", paths: ["C:\\tmp\\a.png"], position: { x: 10, y: 10 } });
      emit({ type: "over", position: { x: 10, y: 10 } });
    });

    fireEvent.click(screen.getByRole("button", { name: "更多添加方式" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "保存副本到托管目录" }));

    // 依赖变化没有重建消费者（重建会清空 owner，当前会话的 drop 会丢失）。
    expect(webview.onDragDropEvent).toHaveBeenCalledTimes(1);
    expect(webview.listeners.size).toBe(1);

    act(() => emit({ type: "drop", paths: ["C:\\tmp\\a.png"], position: { x: 10, y: 10 } }));
    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths.mock.calls[0][1]).toBe("managed");
  });

  it("后台胶囊宿主不注册拖入消费者", async () => {
    setWindowHostRole("quick");
    useEdgeSnapStore.setState({ phase: "docked-visible" });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    await screen.findByPlaceholderText("搜索文件、文件夹（名称 / 内容 / 备注）");

    await act(async () => {
      await Promise.resolve();
    });
    expect(webview.onDragDropEvent).not.toHaveBeenCalled();
    expect(fileDropListening()).toBe(false);
  });

  it("工作台继续接收拖入，不受主窗紧凑模式设置影响", async () => {
    useSettingsStore.setState({ settings: { mode: "compact" } as never });
    await renderShelf();

    act(() => emitSession(["C:\\tmp\\a.png"], { x: 10, y: 10 }));
    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
  });

  it("active=false：不注册拖入消费者", async () => {
    render(<ShelfWorkspace active={false} dependencies={shelfDependencies} />);
    await screen.findByPlaceholderText("搜索文件、文件夹（名称 / 内容 / 备注）");

    await act(async () => {
      await Promise.resolve();
    });
    expect(webview.onDragDropEvent).not.toHaveBeenCalled();
    expect(fileDropListening()).toBe(false);
  });

  it("active 由 true 变 false：释放消费者，迟到 drop 不执行", async () => {
    const { rerender } = await renderShelf();
    const staleHandler = [...webview.listeners][0] as DragHandler;

    rerender(<ShelfWorkspace active={false} dependencies={shelfDependencies} />);
    await waitFor(() => expect(webview.listeners.size).toBe(0));

    act(() =>
      staleHandler({
        payload: { type: "drop", paths: ["C:\\tmp\\late.png"], position: { x: 1, y: 1 } },
      }),
    );
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
  });

  it("工作台路由隐藏时不注册拖入消费者", async () => {
    render(
      <WorkbenchPageActiveContext.Provider value={false}>
        <ShelfWorkspace active dependencies={shelfDependencies} />
      </WorkbenchPageActiveContext.Provider>,
    );
    await screen.findByPlaceholderText("搜索文件、文件夹（名称 / 内容 / 备注）");

    await act(async () => {
      await Promise.resolve();
    });
    expect(webview.onDragDropEvent).not.toHaveBeenCalled();
    expect(fileDropListening()).toBe(false);
  });
});

// ── 完整面板投递区：目标管理视图内的真实文件投递 ──────────────────

function dropTargetFixture(over: Record<string, unknown> = {}) {
  return {
    id: "t1",
    name: "工作资料",
    path: "D:\\Work",
    sort_order: 0,
    show_in_capsule: false,
    op_mode: "copy" as const,
    conflict: "rename" as const,
    available: true,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    ...over,
  };
}

function dropReportFixture(over: Record<string, unknown> = {}) {
  return {
    batch_id: "batch-1",
    target_id: "t1",
    target_path: "D:\\Work",
    op: "copy" as const,
    total: 2,
    success: 2,
    skipped: 0,
    failed: 0,
    partial: 0,
    entries: [
      {
        source: "C:\\tmp\\a.png",
        display_name: "a.png",
        target: "D:\\Work\\a.png",
        status: "ok" as const,
        reason: null,
        recovery: null,
        residual_source: null,
        code: null,
        stage: null,
      },
      {
        source: "C:\\tmp\\b.pdf",
        display_name: "b.pdf",
        target: "D:\\Work\\b.pdf",
        status: "ok" as const,
        reason: null,
        recovery: null,
        residual_source: null,
        code: null,
        stage: null,
      },
    ],
    ...over,
  };
}

/** 进入目标管理视图并预置一个目标（loaded + TTL 内，避免挂载时重复探测）。 */
async function renderTargetsView(target = dropTargetFixture()) {
  const utils = await renderShelf();
  useDropTargetsStore.setState({
    targets: [target],
    loaded: true,
    lastProbeAt: Date.now(),
  });
  fireEvent.click(screen.getByRole("button", { name: "更多暂存架操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "投递目标管理" }));
  await screen.findByText("工作资料");
  return utils;
}

describe("完整面板投递区 · 拖放路由", () => {
  it("命中目标卡片：松手即真实投递，不进暂存架", async () => {
    const { container } = await renderTargetsView();
    const report = dropReportFixture();
    api.shelfDropToDirectory.mockResolvedValue(report);

    const row = container.querySelector<HTMLElement>('[data-drop-target="t1"]')!;
    expect(row).toBeTruthy();
    const original = document.elementFromPoint;
    document.elementFromPoint = () => row;
    try {
      act(() => {
        emit({ type: "enter", paths: ["C:\\tmp\\a.png", "C:\\tmp\\b.pdf"], position: { x: 40, y: 40 } });
        emit({ type: "over", position: { x: 40, y: 40 } });
      });
      // 命中卡片：卡片高亮 + 提示文案与暂存动作可区分
      expect(container.querySelector('[data-drop-target="t1"].is-over')).toBeTruthy();
      expect(screen.getByText("松开鼠标即投递到「工作资料」")).toBeTruthy();
      expect(container.querySelector(".shelf-drop-hint")).toBeNull();

      act(() =>
        emit({
          type: "drop",
          paths: ["C:\\tmp\\a.png", "C:\\tmp\\b.pdf"],
          position: { x: 40, y: 40 },
        }),
      );
    } finally {
      document.elementFromPoint = original;
    }

    await waitFor(() =>
      expect(api.shelfDropToDirectory).toHaveBeenCalledTimes(1),
    );
    expect(api.shelfDropToDirectory).toHaveBeenCalledWith("t1", ["C:\\tmp\\a.png", "C:\\tmp\\b.pdf"], expect.any(String));
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
    // 松手后高亮立即清除
    await waitFor(() =>
      expect(container.querySelector('[data-drop-target="t1"].is-over')).toBeNull(),
    );
    // 成功结果条按目标展示
    expect(await screen.findByText(/最近投递：成功 2 项 · 跳过 0 项 · 失败 0 项/)).toBeTruthy();
  });

  it("未命中卡片（空白处松手）：维持暂存动作，不投递", async () => {
    await renderTargetsView();
    // jsdom 默认 elementFromPoint 返回 null → 未命中任何卡片
    act(() => emitSession(["C:\\tmp\\stage.png"], { x: 300, y: 300 }));

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths).toHaveBeenCalledWith(
      ["C:\\tmp\\stage.png"],
      "reference",
      "drag",
      "shelf-default",
      expect.stringMatching(/^[0-9a-f]{16}$/),
    );
    expect(api.shelfDropToDirectory).not.toHaveBeenCalled();
  });

  it("目标管理视图内无坐标 drop：无法命中卡片，退回暂存动作", async () => {
    await renderTargetsView();
    act(() => emitSession(["C:\\tmp\\nostage.png"]));

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths).toHaveBeenCalledWith(
      ["C:\\tmp\\nostage.png"],
      "reference",
      "drag",
      "shelf-default",
      expect.stringMatching(/^[0-9a-f]{16}$/),
    );
    expect(api.shelfDropToDirectory).not.toHaveBeenCalled();
  });

  it("投递中的会话只消费一次：重复 drop 不重复投递", async () => {
    await renderTargetsView();
    api.shelfDropToDirectory.mockResolvedValue(dropReportFixture());
    const row = document.querySelector<HTMLElement>('[data-drop-target="t1"]')!;
    const original = document.elementFromPoint;
    document.elementFromPoint = () => row;
    try {
      act(() => {
        emit({ type: "enter", paths: ["C:\\tmp\\a.png"], position: { x: 40, y: 40 } });
        emit({ type: "over", position: { x: 40, y: 40 } });
        emit({ type: "drop", paths: ["C:\\tmp\\a.png"], position: { x: 40, y: 40 } });
        emit({ type: "drop", paths: ["C:\\tmp\\a.png"], position: { x: 40, y: 40 } });
      });
    } finally {
      document.elementFromPoint = original;
    }
    await waitFor(() => expect(api.shelfDropToDirectory).toHaveBeenCalledTimes(1));
  });

  it("拖入高亮跟随落点：卡片之间移动时只高亮当前卡片，leave 清除", async () => {
    const { container } = await renderTargetsView(
      dropTargetFixture({ id: "t1" }),
    );
    useDropTargetsStore.setState({
      targets: [dropTargetFixture({ id: "t1" }), dropTargetFixture({ id: "t2", name: "归档", path: "E:\\Archive" })],
    });
    await screen.findByText("归档");
    const rowOf = (id: string) =>
      container.querySelector<HTMLElement>(`[data-drop-target="${id}"]`)!;
    expect(rowOf("t1")).toBeTruthy();
    expect(rowOf("t2")).toBeTruthy();
    const original = document.elementFromPoint;
    document.elementFromPoint = (x: number) => {
      const el = x === 10 ? rowOf("t1") : x === 20 ? rowOf("t2") : null;
      return el;
    };
    try {
      act(() => {
        emit({ type: "enter", paths: ["C:\\tmp\\a.png"], position: { x: 10, y: 10 } });
        emit({ type: "over", position: { x: 10, y: 10 } });
      });
      expect(rowOf("t1").className).toContain("is-over");
      expect(rowOf("t2").className).not.toContain("is-over");

      act(() => emit({ type: "over", position: { x: 20, y: 10 } }));
      expect(rowOf("t1").className).not.toContain("is-over");
      expect(rowOf("t2").className).toContain("is-over");
      expect(screen.getByText("松开鼠标即投递到「归档」")).toBeTruthy();

      act(() => emit({ type: "over", position: { x: 300, y: 300 } }));
      expect(container.querySelector(".shelf-drop-target-row.is-over")).toBeNull();
      expect(screen.getByText(/把文件拖到目标卡片上投递；空白处松手将暂存到文件暂存架/)).toBeTruthy();

      act(() => emit({ type: "leave", position: { x: 300, y: 300 } }));
      expect(screen.queryByText(/空白处松手将暂存到文件暂存架/)).toBeNull();
    } finally {
      document.elementFromPoint = original;
    }
  });
});

describe("完整面板投递区 · 结果条与失败兜底", () => {
  it("失败结果：逐项原因、恢复建议与残留提示可见，默认展开", async () => {
    await renderTargetsView();
    api.shelfDropToDirectory.mockResolvedValue(
      dropReportFixture({
        total: 2,
        success: 0,
        failed: 1,
        partial: 1,
        entries: [
          {
            source: "C:\\tmp\\locked.docx",
            display_name: "locked.docx",
            target: null,
            status: "failed" as const,
            reason: "文件被其他程序占用",
            recovery: "关闭占用程序后重试",
            residual_source: null,
            code: "io_error",
            stage: "copy",
          },
          {
            source: "C:\\tmp\\big.bin",
            display_name: "big.bin",
            target: "D:\\Work\\big.bin",
            status: "partial" as const,
            reason: "写入中断",
            recovery: null,
            residual_source: "D:\\Work\\big.bin.part",
            code: "io_error",
            stage: "commit",
          },
        ],
      }),
    );

    const row = document.querySelector<HTMLElement>('[data-drop-target="t1"]')!;
    const original = document.elementFromPoint;
    document.elementFromPoint = () => row;
    try {
      act(() =>
        emitSession(["C:\\tmp\\locked.docx", "C:\\tmp\\big.bin"], { x: 40, y: 40 }),
      );
    } finally {
      document.elementFromPoint = original;
    }

    await waitFor(() => expect(api.shelfDropToDirectory).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/成功 0 项 · 跳过 0 项 · 部分完成 1 项 · 失败 1 项/)).toBeTruthy();
    expect(screen.getByText("locked.docx")).toBeTruthy();
    expect(screen.getByText("文件被其他程序占用")).toBeTruthy();
    expect(screen.getByText("关闭占用程序后重试")).toBeTruthy();
    expect(screen.getByText(/可能残留：D:\\Work\\big\.bin\.part/)).toBeTruthy();
    // 失败不冒充成功
    expect(useUiStore.getState().toasts.some((t) => t.kind === "warning")).toBe(true);
  });

  it("「查看诊断」把批次 operation_id 随导航事务下发", async () => {
    await renderTargetsView();
    api.shelfDropToDirectory.mockResolvedValue(
      dropReportFixture({
        success: 0,
        failed: 2,
        partial: 0,
        entries: [
          { source: "C:\\tmp\\a.png", display_name: "a.png", status: "failed" as const, reason: "无权限" },
          { source: "C:\\tmp\\b.pdf", display_name: "b.pdf", status: "failed" as const, reason: "无权限" },
        ],
      }),
    );
    const row = document.querySelector<HTMLElement>('[data-drop-target="t1"]')!;
    const original = document.elementFromPoint;
    document.elementFromPoint = () => row;
    try {
      act(() => emitSession(["C:\\tmp\\a.png"], { x: 40, y: 40 }));
    } finally {
      document.elementFromPoint = original;
    }

    fireEvent.click(await screen.findByRole("button", { name: "查看诊断" }));
    await waitFor(() =>
      expect(useUiStore.getState().diagnosticsOperationRequest).toMatchObject({
        operationId: "batch-1",
      }),
    );
    expect(useUiStore.getState().tab).toBe("diagnostics");
  });

  it("「重试失败项」把非 ok 条目的 source 原样重投并展示新结果", async () => {
    await renderTargetsView();
    api.shelfDropToDirectory
      .mockResolvedValueOnce(
        dropReportFixture({
          total: 3,
          success: 1,
          skipped: 1,
          failed: 1,
          entries: [
            { source: "C:\\tmp\\a.png", display_name: "a.png", status: "ok" as const },
            { source: "C:\\tmp\\dup.png", display_name: "dup.png", status: "skipped" as const, reason: "同名跳过" },
            { source: "C:\\tmp\\denied.pdf", display_name: "denied.pdf", status: "failed" as const, reason: "没有访问权限" },
          ],
        }),
      )
      .mockResolvedValueOnce(
        dropReportFixture({
          batch_id: "batch-2",
          total: 2,
          success: 2,
          skipped: 0,
          failed: 0,
          partial: 0,
          entries: [
            { source: "C:\\tmp\\dup.png", display_name: "dup.png", status: "ok" as const },
            { source: "C:\\tmp\\denied.pdf", display_name: "denied.pdf", status: "ok" as const },
          ],
        }),
      );

    const row = document.querySelector<HTMLElement>('[data-drop-target="t1"]')!;
    const original = document.elementFromPoint;
    document.elementFromPoint = () => row;
    try {
      act(() => emitSession(["C:\\tmp\\a.png", "C:\\tmp\\dup.png", "C:\\tmp\\denied.pdf"], { x: 40, y: 40 }));
    } finally {
      document.elementFromPoint = original;
    }
    await waitFor(() => expect(api.shelfDropToDirectory).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole("button", { name: /重试失败项（2）/ }));
    await waitFor(() => expect(api.shelfDropToDirectory).toHaveBeenCalledTimes(2));
    // skipped + failed 的 source 都收集重投，成功项不重复投递
    expect(api.shelfDropToDirectory).toHaveBeenLastCalledWith(
      "t1",
      ["C:\\tmp\\dup.png", "C:\\tmp\\denied.pdf"],
      expect.any(String),
    );
    await waitFor(() =>
      expect(screen.getByText(/最近投递：成功 2 项 · 跳过 0 项 · 失败 0 项/)).toBeTruthy(),
    );
    expect(useUiStore.getState().toasts.some((t) => t.message.includes("重试完成"))).toBe(true);
  });

  it("不可用目录：投递前强制重探，仍不可用则明确拒绝，不投递也不暂存", async () => {
    await renderTargetsView(dropTargetFixture({ available: false }));
    api.shelfDropTargets.mockResolvedValue([dropTargetFixture({ available: false })]);
    const row = document.querySelector<HTMLElement>('[data-drop-target="t1"]')!;
    const original = document.elementFromPoint;
    document.elementFromPoint = () => row;
    try {
      act(() => emitSession(["C:\\tmp\\a.png"], { x: 40, y: 40 }));
    } finally {
      document.elementFromPoint = original;
    }

    await waitFor(() => expect(api.shelfDropTargets).toHaveBeenCalledTimes(1));
    // 强制重探发生在投递前
    await waitFor(() =>
      expect(
        useUiStore.getState().toasts.some((t) => t.message.includes("目录不可用，未执行投递")),
      ).toBe(true),
    );
    expect(api.shelfDropToDirectory).not.toHaveBeenCalled();
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
  });

  it("可用性是旧快照：重探后恢复可用则正常投递", async () => {
    await renderTargetsView(dropTargetFixture({ available: false }));
    // 第一次读取（强制重探）返回恢复后的列表
    api.shelfDropTargets.mockResolvedValue([dropTargetFixture({ available: true })]);
    api.shelfDropToDirectory.mockResolvedValue(dropReportFixture());
    const row = document.querySelector<HTMLElement>('[data-drop-target="t1"]')!;
    const original = document.elementFromPoint;
    document.elementFromPoint = () => row;
    try {
      act(() => emitSession(["C:\\tmp\\a.png"], { x: 40, y: 40 }));
    } finally {
      document.elementFromPoint = original;
    }

    await waitFor(() => expect(api.shelfDropToDirectory).toHaveBeenCalledTimes(1));
    expect(api.shelfDropToDirectory).toHaveBeenCalledWith("t1", ["C:\\tmp\\a.png"], expect.any(String));
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
  });

  it("「打开目标文件夹」「清除结果」直达既有命令", async () => {
    await renderTargetsView();
    api.shelfDropToDirectory.mockResolvedValue(dropReportFixture());
    api.shelfDropTargetOpen.mockResolvedValue(undefined);
    const row = document.querySelector<HTMLElement>('[data-drop-target="t1"]')!;
    const original = document.elementFromPoint;
    document.elementFromPoint = () => row;
    try {
      act(() => emitSession(["C:\\tmp\\a.png"], { x: 40, y: 40 }));
    } finally {
      document.elementFromPoint = original;
    }
    await screen.findByText(/最近投递：成功 2 项/);

    fireEvent.click(screen.getByRole("button", { name: "打开目标文件夹" }));
    await waitFor(() => expect(api.shelfDropTargetOpen).toHaveBeenCalledWith("t1"));

    fireEvent.click(screen.getByRole("button", { name: "清除「工作资料」的投递结果" }));
    await waitFor(() => expect(useDropTargetsStore.getState().reports["t1"]).toBeUndefined());
    expect(screen.queryByText(/最近投递：成功 2 项/)).toBeNull();
  });

  it("投递目标被移除后，重要的失败结果保留为孤儿报告，不再可投递", async () => {
    await renderTargetsView();
    api.shelfDropToDirectory.mockResolvedValue(
      dropReportFixture({
        success: 0,
        failed: 1,
        entries: [
          { source: "C:\\tmp\\a.png", display_name: "a.png", status: "failed" as const, reason: "无权限" },
        ],
      }),
    );
    const row = document.querySelector<HTMLElement>('[data-drop-target="t1"]')!;
    const original = document.elementFromPoint;
    document.elementFromPoint = () => row;
    try {
      act(() => emitSession(["C:\\tmp\\a.png"], { x: 40, y: 40 }));
    } finally {
      document.elementFromPoint = original;
    }
    await screen.findByText(/失败 1 项/);

    // 移除入口：配置删除走 store，重要报告保留
    act(() => {
      useDropTargetsStore.setState({ targets: [] });
    });
    expect(await screen.findByText(/有未完成的投递：失败 1 项/)).toBeTruthy();
    expect(screen.getByText(/目标入口已移除；请到「D:\\Work」手工核对残留文件。/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除结果" }));
    await waitFor(() => expect(useDropTargetsStore.getState().reports["t1"]).toBeUndefined());
  });
});

describe("通用拖入（原生桥）· 非路径内容", () => {
  it("链接落在暂存架 → 只把 operationId 交给后端，条目入列", async () => {
    await renderShelf();
    const probe = {
      kind: "url",
      count: 1,
      canShelf: true,
      canDirectory: false,
      formats: ["HTML Format", "UniformResourceLocatorW"],
    };
    act(() => {
      emitBridge(BRIDGE_PROBE, { phase: "enter", point: { x: 40, y: 40 }, probe });
      emitBridge(BRIDGE_ACCEPTED, {
        operationId: "op-9",
        point: { x: 40, y: 40 },
        probe,
      });
      emitBridge(BRIDGE_PAYLOAD, {
        operationId: "op-9",
        point: { x: 40, y: 40 },
        payload: { kind: "url", url: "https://example.com", isImage: false },
        failures: [],
        skipped: 0,
      });
    });

    await waitFor(() => expect(api.dragPayloadCommitShelf).toHaveBeenCalledTimes(1));
    // 前端不重建内容，只传会话 id；本地路径未参与。
    expect(api.dragPayloadCommitShelf.mock.calls[0][0]).toBe("op-9");
    expect(api.dragPayloadCommitShelf.mock.calls[0][1]).toBe("reference");
    expect(api.dragPayloadDiscard).not.toHaveBeenCalled();
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
    await waitFor(() => expect(lastToast()?.message).toBe("已暂存 1 项"));
  });

  it("未识别内容 → 明确提示并释放会话，不静默成功", async () => {
    await renderShelf();
    const probe = {
      kind: "unsupported",
      count: 0,
      canShelf: false,
      canDirectory: false,
      formats: ["SomePrivateFormat"],
    };
    act(() => {
      emitBridge(BRIDGE_PROBE, { phase: "enter", point: { x: 40, y: 40 }, probe });
      emitBridge(BRIDGE_ACCEPTED, {
        operationId: "op-10",
        point: { x: 40, y: 40 },
        probe,
      });
      emitBridge(BRIDGE_PAYLOAD, {
        operationId: "op-10",
        point: { x: 40, y: 40 },
        payload: {
          kind: "unsupported",
          formats: ["SomePrivateFormat"],
          reason: "来源没有提供可读取的内容",
          code: "DRAG_FORMAT_UNSUPPORTED",
        },
        failures: [],
        skipped: 0,
      });
    });

    await waitFor(() => expect(api.dragPayloadDiscard).toHaveBeenCalledWith("op-10"));
    expect(api.dragPayloadCommitShelf).not.toHaveBeenCalled();
    expect(api.shelfAddPaths).not.toHaveBeenCalled();
    // 具体原因来自后端（已脱敏），优先于笼统的「无法识别」。
    await waitFor(() =>
      expect(lastToast()?.message).toBe("来源没有提供可读取的内容"),
    );
  });
});

describe("完整暂存架拖入 · 文件夹条目作为落点", () => {
  /** 让松手坐标命中某张文件夹卡片。 */
  function pointAt(el: Element) {
    const original = document.elementFromPoint;
    document.elementFromPoint = () => el;
    return () => {
      document.elementFromPoint = original;
    };
  }

  it("拖入资源管理器文件/图片到文件夹卡片：复制进该目录，不再暂存到暂存架根", async () => {
    const folder = itemFor("D://小说工作空间");
    serverItems = [folder];
    const { container } = await renderShelf();
    const card = container.querySelector<HTMLElement>(`[data-shelf-folder="${folder.id}"]`);
    expect(card).toBeTruthy();
    const restore = pointAt(card!);
    try {
      act(() => {
        emit({ type: "enter", paths: ["C://tmp//封面.png"], position: { x: 40, y: 40 } });
        emit({ type: "over", position: { x: 40, y: 40 } });
      });
      // 悬停文件夹卡片：卡片自身高亮，且不再显示「松开暂存」整页遮罩。
      expect(card!.className).toContain("is-drop-into");
      expect(container.querySelector(".shelf-drop-hint")).toBeNull();

      // 不同格式共用同一条落点链路：图片与文档都放进同一个目录。
      act(() =>
        emit({
          type: "drop",
          paths: ["C://tmp//封面.png", "D://资料//正文.docx"],
          position: { x: 40, y: 40 },
        }),
      );

      await waitFor(() =>
        expect(api.shelfDropPathsToFolder).toHaveBeenCalledWith(
          "D://小说工作空间",
          ["C://tmp//封面.png", "D://资料//正文.docx"],
        ),
      );
      expect(api.shelfAddPaths).not.toHaveBeenCalled();
      expect(lastToast()?.message).toContain("已复制 1 项");
    } finally {
      restore();
    }
  });

  it("原生桥图片字节拖到文件夹卡片：按会话提交到该目录", async () => {
    const folder = itemFor("E://开发工作空间");
    serverItems = [folder];
    const { container } = await renderShelf();
    const card = container.querySelector<HTMLElement>(`[data-shelf-folder="${folder.id}"]`)!;
    const restore = pointAt(card);
    const point = { x: 60, y: 60 };
    const probe = {
      kind: "image",
      count: 1,
      canShelf: true,
      canDirectory: true,
      formats: ["PNG"],
    };
    try {
      act(() => {
        emitBridge(BRIDGE_PROBE, { phase: "enter", point, probe });
        emitBridge(BRIDGE_ACCEPTED, { operationId: "op-img", point, probe });
        emitBridge(BRIDGE_PAYLOAD, {
          operationId: "op-img",
          point,
          payload: {
            kind: "image",
            items: [{ name: "截图.png", size: 2048, itemKind: "image" }],
            count: 1,
          },
          failures: [],
          skipped: 0,
        });
      });

      await waitFor(() =>
        expect(api.dragPayloadCommitFolder).toHaveBeenCalledWith("op-img", "E://开发工作空间"),
      );
      expect(api.dragPayloadCommitShelf).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("链接拖到文件夹卡片：明确拒绝，不写入目录也不留无主会话", async () => {
    const folder = itemFor("E://开发工作空间");
    serverItems = [folder];
    const { container } = await renderShelf();
    const card = container.querySelector<HTMLElement>(`[data-shelf-folder="${folder.id}"]`)!;
    const restore = pointAt(card);
    const point = { x: 60, y: 60 };
    const probe = {
      kind: "url",
      count: 1,
      canShelf: true,
      canDirectory: false,
      formats: ["text/uri-list"],
    };
    try {
      act(() => {
        emitBridge(BRIDGE_PROBE, { phase: "enter", point, probe });
        emitBridge(BRIDGE_ACCEPTED, { operationId: "op-link", point, probe });
        emitBridge(BRIDGE_PAYLOAD, {
          operationId: "op-link",
          point,
          payload: { kind: "url", url: "https://example.com/a", isImage: false },
          failures: [],
          skipped: 0,
        });
      });

      await waitFor(() => expect(api.dragPayloadDiscard).toHaveBeenCalledWith("op-link"));
      expect(api.dragPayloadCommitFolder).not.toHaveBeenCalled();
      expect(api.shelfDropPathsToFolder).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(lastToast()?.message).toContain("不能放进文件夹"),
      );
    } finally {
      restore();
    }
  });

  it("网页图片链接（无扩展名 CDN）拖到文件夹卡片：下载后保存，不当普通链接拒绝", async () => {
    const folder = itemFor("E:\\开发工作空间");
    serverItems = [folder];
    const { container } = await renderShelf();
    const card = container.querySelector<HTMLElement>(`[data-shelf-folder="${folder.id}"]`)!;
    const restore = pointAt(card);
    const point = { x: 60, y: 60 };
    // ChatGPT 网页端生成图：uri-list 指向 files.oaiusercontent.com/file-…（无扩展名），
    // 分类层已按 HTML 的 <img> 标成 isImage；前端必须走下载而不是「链接不能写入目录」。
    const probe = {
      kind: "url",
      count: 1,
      canShelf: true,
      canDirectory: false,
      formats: ["text/uri-list", "HTML Format"],
    };
    const url = "https://files.oaiusercontent.com/file-abc123?se=2026";
    try {
      act(() => {
        emitBridge(BRIDGE_PROBE, { phase: "enter", point, probe });
        emitBridge(BRIDGE_ACCEPTED, { operationId: "op-web-img", point, probe });
        emitBridge(BRIDGE_PAYLOAD, {
          operationId: "op-web-img",
          point,
          payload: { kind: "url", url, isImage: true },
          failures: [],
          skipped: 0,
        });
      });

      await waitFor(() =>
        expect(api.shelfDownloadImageToFolder).toHaveBeenCalledWith(
          "E:\\开发工作空间",
          url,
        ),
      );
      expect(api.dragPayloadDiscard).toHaveBeenCalledWith("op-web-img");
      expect(api.dragPayloadCommitShelf).not.toHaveBeenCalled();
      expect(api.dragPayloadCommitFolder).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("旧后端 snake_case 载荷（is_image）也能触发下载，不静默当链接拒绝", async () => {
    const folder = itemFor("E:\\开发工作空间");
    serverItems = [folder];
    const { container } = await renderShelf();
    const card = container.querySelector<HTMLElement>(`[data-shelf-folder="${folder.id}"]`)!;
    const restore = pointAt(card);
    const point = { x: 60, y: 60 };
    const url = "https://files.oaiusercontent.com/file-legacy?se=2026";
    const probe = {
      kind: "url",
      count: 1,
      canShelf: true,
      canDirectory: false,
      formats: ["HTML Format", "text/uri-list"],
    };
    try {
      act(() => {
        emitBridge(BRIDGE_PROBE, { phase: "enter", point, probe });
        emitBridge(BRIDGE_ACCEPTED, { operationId: "op-legacy", point, probe });
        emitBridge(BRIDGE_PAYLOAD, {
          operationId: "op-legacy",
          point,
          // 旧进程实际下发的是 snake_case：isImage 为 undefined，必须在 fileDrop
          // 入口归一化，否则下载永远不会被触发。
          payload: { kind: "url", url, is_image: true },
          failures: [],
          skipped: 0,
        });
      });

      await waitFor(() =>
        expect(api.shelfDownloadImageToFolder).toHaveBeenCalledWith(
          folder.original_path,
          url,
        ),
      );
      expect(api.dragPayloadDiscard).toHaveBeenCalledWith("op-legacy");
    } finally {
      restore();
    }
  });

  it("HTML 里带图片地址拖到文件夹卡片：按 imageUrl 保存", async () => {
    const folder = itemFor("D:\\小说工作空间");
    serverItems = [folder];
    const { container } = await renderShelf();
    const card = container.querySelector<HTMLElement>(`[data-shelf-folder="${folder.id}"]`)!;
    const restore = pointAt(card);
    const point = { x: 60, y: 60 };
    const probe = {
      kind: "html",
      count: 1,
      canShelf: true,
      canDirectory: false,
      formats: ["HTML Format"],
    };
    const imageUrl = "https://cdn.example/a.webp";
    try {
      act(() => {
        emitBridge(BRIDGE_PROBE, { phase: "enter", point, probe });
        emitBridge(BRIDGE_ACCEPTED, { operationId: "op-html-img", point, probe });
        emitBridge(BRIDGE_PAYLOAD, {
          operationId: "op-html-img",
          point,
          payload: {
            kind: "html",
            textPreview: "",
            hadImage: true,
            imageUrl,
          },
          failures: [],
          skipped: 0,
        });
      });

      await waitFor(() =>
        expect(api.shelfDownloadImageToFolder).toHaveBeenCalledWith(
          "D:\\小说工作空间",
          imageUrl,
        ),
      );
      expect(api.dragPayloadDiscard).toHaveBeenCalledWith("op-html-img");
    } finally {
      restore();
    }
  });

  it("明确文件链接（report.pdf）拖到文件夹卡片：下载落盘，不写成链接", async () => {
    const folder = itemFor("D:\\资料库");
    serverItems = [folder];
    const { container } = await renderShelf();
    const card = container.querySelector<HTMLElement>(`[data-shelf-folder="${folder.id}"]`)!;
    const restore = pointAt(card);
    const point = { x: 60, y: 60 };
    const probe = {
      kind: "url",
      count: 1,
      canShelf: true,
      canDirectory: true,
      formats: ["text/uri-list"],
    };
    const url = "https://files.example/季度报告.pdf?token=1";
    try {
      act(() => {
        emitBridge(BRIDGE_PROBE, { phase: "enter", point, probe });
        emitBridge(BRIDGE_ACCEPTED, { operationId: "op-file-url", point, probe });
        emitBridge(BRIDGE_PAYLOAD, {
          operationId: "op-file-url",
          point,
          payload: { kind: "url", url, isImage: false, isFile: true },
          failures: [],
          skipped: 0,
        });
      });

      await waitFor(() =>
        expect(api.shelfDownloadFileToFolder).toHaveBeenCalledWith(
          folder.original_path,
          url,
        ),
      );
      // 图片下载器不能被误用：后缀与响应类型由文件下载器校验。
      expect(api.shelfDownloadImageToFolder).not.toHaveBeenCalled();
      expect(api.dragPayloadDiscard).toHaveBeenCalledWith("op-file-url");
    } finally {
      restore();
    }
  });

  it("普通网页链接仍然拒绝：不发起任何下载", async () => {
    const folder = itemFor("D:\\资料库");
    serverItems = [folder];
    const { container } = await renderShelf();
    const card = container.querySelector<HTMLElement>(`[data-shelf-folder="${folder.id}"]`)!;
    const restore = pointAt(card);
    const point = { x: 60, y: 60 };
    const probe = {
      kind: "url",
      count: 1,
      canShelf: true,
      canDirectory: false,
      formats: ["text/uri-list"],
    };
    try {
      act(() => {
        emitBridge(BRIDGE_PROBE, { phase: "enter", point, probe });
        emitBridge(BRIDGE_ACCEPTED, { operationId: "op-link", point, probe });
        emitBridge(BRIDGE_PAYLOAD, {
          operationId: "op-link",
          point,
          payload: {
            kind: "url",
            url: "https://example.com/article",
            isImage: false,
            isFile: false,
          },
          failures: [],
          skipped: 0,
        });
      });

      await waitFor(() => expect(api.dragPayloadDiscard).toHaveBeenCalledWith("op-link"));
      expect(api.shelfDownloadFileToFolder).not.toHaveBeenCalled();
      expect(api.shelfDownloadImageToFolder).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});

describe("完整暂存架拖入 · 分区落点路由", () => {
  const defaultGroup = groupFor("shelf-default", "默认暂存");
  const workGroup = groupFor("work", "工作资料");
  const archiveGroup = groupFor("archive", "归档");

  async function renderBoard(groups = [defaultGroup, workGroup, archiveGroup]) {
    api.shelfGroups.mockResolvedValue(groups);
    useShelfStore.setState({ groups });
    const utils = await renderShelf();
    await waitFor(() =>
      expect(document.querySelector('[data-shelf-group-id="work"]')).toBeTruthy(),
    );
    return utils;
  }

  it("拖到分区容器：按命中分区传 groupId，并显示目标提示与分区高亮", async () => {
    const { container } = await renderBoard();
    const section = container.querySelector<HTMLElement>('[data-shelf-group-id="work"]')!;
    const restore = pointAtElement(section);
    const point = { x: 80, y: 80 };
    try {
      act(() => emit({ type: "enter", paths: ["C:\\tmp\\a.png"], position: point }));

      const hint = container.querySelector(".shelf-drop-hint");
      expect(hint?.textContent).toContain("松开后放入「工作资料」");
      expect(section.className).toContain("is-external-drop-target");

      act(() => emit({ type: "drop", paths: ["C:\\tmp\\a.png"], position: point }));

      await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
      expect(api.shelfAddPaths.mock.calls[0][3]).toBe("work");
      expect(container.querySelector(".shelf-drop-hint")).toBeNull();
      expect(section.className).not.toContain("is-external-drop-target");
    } finally {
      restore();
    }
  });

  it("外部拖入提示只绘制在命中的分区，并随目录滚动保持可见，离开即撤掉", async () => {
    const { container } = await renderBoard();
    const section = container.querySelector<HTMLElement>('[data-shelf-group-id="work"]')!;
    const list = container.querySelector<HTMLElement>(".shelf-list")!;
    const header = section.querySelector<HTMLElement>(".shelf-group-section-head")!;
    const rect = (top: number, bottom: number): DOMRect => ({
      x: 0, y: top, top, bottom, left: 0, right: 500, width: 500, height: bottom - top,
      toJSON: () => ({}),
    });
    let scroll = 0;
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(rect(100, 500));
    vi.spyOn(section, "getBoundingClientRect").mockImplementation(() => rect(180 - scroll, 1100 - scroll));
    vi.spyOn(header, "getBoundingClientRect").mockImplementation(() => rect(180 - scroll, 220 - scroll));
    const restore = pointAtElement(section);
    try {
      act(() => emit({ type: "enter", paths: ["C:\\tmp\\a.png"], position: { x: 80, y: 80 } }));
      const cue = section.querySelector<HTMLElement>(":scope > .shelf-drop-cue");
      expect(cue?.textContent).toContain("松开后放入「工作资料」");
      expect(cue?.textContent).toContain("引用原文件");
      expect(container.querySelectorAll(".shelf-drop-cue")).toHaveLength(1);
      expect(cue?.style.getPropertyValue("--shelf-cue-label-y")).toBe("180px");

      scroll = 480;
      fireEvent.scroll(list);
      expect(cue?.style.getPropertyValue("--shelf-cue-label-y")).toBe("600px");
      expect(api.shelfAddPaths).not.toHaveBeenCalled();

      act(() => emit({ type: "leave", position: { x: 80, y: 80 } }));
      expect(container.querySelector(".shelf-drop-cue")).toBeNull();
      expect(section.className).not.toContain("is-external-drop-target");
      expect(api.shelfAddPaths).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("分区看板空白处：落入默认暂存，不猜成 first group", async () => {
    const { container } = await renderBoard();
    // jsdom 下 elementFromPoint 默认返回 null → 空白/未命中。
    act(() => emit({ type: "enter", paths: ["C:\\tmp\\b.pdf"], position: { x: 2, y: 2 } }));
    expect(container.querySelector(".shelf-drop-hint")?.textContent).toContain("默认暂存");
    act(() => emit({ type: "drop", paths: ["C:\\tmp\\b.pdf"], position: { x: 2, y: 2 } }));

    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths.mock.calls[0][3]).toBe("shelf-default");
  });

  it("单分区筛选：没有看板时仍按当前筛选分区落库", async () => {
    api.shelfGroups.mockResolvedValue([defaultGroup, workGroup]);
    useShelfStore.setState({
      groups: [defaultGroup, workGroup],
      filter: { search: "", kind: "all", group_id: "work", favorite_only: false },
    });
    await renderShelf();

    act(() => emitSession(["C:\\tmp\\c.png"], { x: 10, y: 10 }));
    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths.mock.calls[0][3]).toBe("work");
    // 筛选视图没有分区容器，不能伪造分区高亮。
    expect(document.querySelector(".shelf-drop-hint")).toBeNull();
  });

  it("使用显式未分组筛选：传 none，不回退默认分区", async () => {
    api.shelfGroups.mockResolvedValue([defaultGroup, workGroup]);
    useShelfStore.setState({
      groups: [defaultGroup, workGroup],
      filter: { search: "", kind: "all", group_id: "none", favorite_only: false },
    });
    await renderShelf();

    act(() => emitSession(["C:\\tmp\\d.png"], { x: 10, y: 10 }));
    await waitFor(() => expect(api.shelfAddPaths).toHaveBeenCalledTimes(1));
    expect(api.shelfAddPaths.mock.calls[0][3]).toBe("none");
  });

  it("拖拽中途分区被删除：明确拒绝且不静默回退默认分区", async () => {
    const { container } = await renderBoard();
    const section = container.querySelector<HTMLElement>('[data-shelf-group-id="work"]')!;
    const restore = pointAtElement(section);
    const point = { x: 80, y: 80 };
    try {
      act(() => emit({ type: "enter", paths: ["C:\\tmp\\e.png"], position: point }));
      expect(container.querySelector(".shelf-drop-hint")?.textContent).toContain("工作资料");

      // 拖拽中删除分区：旧 DOM 仍在，但 Store 里已不存在 → 必须失效。
      act(() => {
        useShelfStore.setState({ groups: [defaultGroup, archiveGroup] });
      });
      await waitFor(() => expect(container.querySelector(".shelf-drop-hint")).toBeNull());

      act(() => emit({ type: "drop", paths: ["C:\\tmp\\e.png"], position: point }));

      expect(api.shelfAddPaths).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(lastToast()?.message).toContain("目标分区已不存在"),
      );
    } finally {
      restore();
    }
  });

  it("载荷迟到：只消费 accepted 时的落点快照，不被新 DOM 改写", async () => {
    const { container } = await renderBoard();
    const work = container.querySelector<HTMLElement>('[data-shelf-group-id="work"]')!;
    const archive = container.querySelector<HTMLElement>('[data-shelf-group-id="archive"]')!;
    const point = { x: 80, y: 80 };
    const probe = {
      kind: "url",
      count: 1,
      canShelf: true,
      canDirectory: false,
      formats: ["text/uri-list"],
    };
    const restoreWork = pointAtElement(work);
    try {
      act(() => {
        emitBridge(BRIDGE_PROBE, { phase: "enter", point, probe });
        emitBridge(BRIDGE_ACCEPTED, { operationId: "op-snap", point, probe });
      });
      // 松手后指针/DOM 已换到另一个分区；载荷此时才到。
      const restoreArchive = pointAtElement(archive);
      try {
        act(() =>
          emitBridge(BRIDGE_PAYLOAD, {
            operationId: "op-snap",
            point: { x: 300, y: 300 },
            payload: { kind: "url", url: "https://example.com/a", isImage: false },
            failures: [],
            skipped: 0,
          }),
        );
      } finally {
        restoreArchive();
      }

      await waitFor(() => expect(api.dragPayloadCommitShelf).toHaveBeenCalledTimes(1));
      expect(api.dragPayloadCommitShelf.mock.calls[0].slice(0, 3)).toEqual([
        "op-snap",
        "reference",
        "work",
      ]);
    } finally {
      restoreWork();
    }
  });

  it("网页图片拖到分区：下载为受管原图时带上分区 groupId", async () => {
    const { container } = await renderBoard();
    const work = container.querySelector<HTMLElement>('[data-shelf-group-id="work"]')!;
    const restore = pointAtElement(work);
    const point = { x: 80, y: 80 };
    const probe = {
      kind: "url",
      count: 1,
      canShelf: true,
      canDirectory: false,
      formats: ["HTML Format", "text/uri-list"],
    };
    const url = "https://cdn.example/cover.webp";
    try {
      act(() => {
        emitBridge(BRIDGE_PROBE, { phase: "enter", point, probe });
        emitBridge(BRIDGE_ACCEPTED, { operationId: "op-group-img", point, probe });
        emitBridge(BRIDGE_PAYLOAD, {
          operationId: "op-group-img",
          point,
          payload: { kind: "url", url, isImage: true },
          failures: [],
          skipped: 0,
        });
      });

      await waitFor(() =>
        expect(api.shelfDownloadImageToFolder).toHaveBeenCalledWith("", url, "work"),
      );
      expect(api.dragPayloadCommitShelf).not.toHaveBeenCalled();
      expect(api.dragPayloadDiscard).toHaveBeenCalledWith("op-group-img");
    } finally {
      restore();
    }
  });
});
