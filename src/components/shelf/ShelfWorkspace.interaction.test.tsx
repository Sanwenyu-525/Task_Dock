/**
 * @vitest-environment jsdom
 */
//! 暂存架交互升级：缩略图直开灯箱、Ctrl/Shift 多选、框选、键盘、网格视图、
//! 删除撤销与拖入垃圾桶（外部文件 / Alt 内部拖动）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({
  shelfList: vi.fn(),
  shelfGroups: vi.fn(),
  shelfUngroupedStats: vi.fn(
    async (): Promise<{ total: number; file_count: number; folder_count: number } | null> => null,
  ),
  shelfStats: vi.fn(),
  shelfCheckExists: vi.fn(),
  shelfGetItem: vi.fn(),
  shelfUpdate: vi.fn(),
  shelfOpenItem: vi.fn(async (_id: string) => undefined),
  shelfReadImage: vi.fn(),
  shelfReadText: vi.fn(async () => ({ content: "正文", truncated: false })),
  shelfTaskLinks: vi.fn(async () => []),
  listTasks: vi.fn(async () => []),
  shelfProjectLinks: vi.fn(async () => []),
  workspaceProjectList: vi.fn(async () => ({ projects: [] })),
  shelfDragOut: vi.fn(),
  shelfSendToStatus: vi.fn(),
  shelfTrashDelete: vi.fn(),
  shelfTrashRestore: vi.fn(),
  shelfRecyclePreview: vi.fn(),
  shelfRecycleExecute: vi.fn(),
  shelfCopyFiles: vi.fn(async () => 1),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  shelfRecentTags: vi.fn(async () => []),
  shelfTagItems: vi.fn(),
  shelfDuplicateScan: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return { ...actual, ...api };
});

const dropMock = vi.hoisted(() => ({ register: vi.fn(() => () => {}) }));
vi.mock("../../lib/fileDrop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/fileDrop")>();
  return { ...actual, registerFileDropConsumer: dropMock.register };
});

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

import ShelfWorkspace from "./ShelfWorkspace";
import { createProductionShelfDependencies } from "./shelfDependencies.production";

/** 业务测试统一装配生产依赖；预览隔离由 ShelfPanelAdapter.isolation 专项覆盖。 */
const shelfDependencies = createProductionShelfDependencies();
import { useShelfStore } from "../../store/useShelfStore";
import { __resetWindowHostForTests, setWindowHostRole } from "../../lib/windowHost";
import { useDropTargetsStore } from "../../store/useDropTargetsStore";
import { useEdgeSnapStore } from "../../store/useEdgeSnapStore";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { useUiStore } from "../../store/useUiStore";
import type { ShelfItem, ShelfRecyclePreview } from "../../lib/bridge";

type Consumer = {
  onEnter?: (point: { x: number; y: number } | null) => void;
  onOver?: (point: { x: number; y: number } | null) => void;
  onDrop: (paths: string[], point: { x: number; y: number } | null) => void;
  onLeave?: () => void;
};

function row(id: string, over: Partial<ShelfItem> = {}): ShelfItem {
  return {
    id,
    kind: "file",
    display_name: `条目 ${id}`,
    source_kind: "picker",
    storage_mode: "reference",
    original_path: `D:\\Docs\\${id}.zip`,
    managed_path: null,
    content: null,
    byte_size: 1024,
    file_ext: "zip",
    favorite: false,
    pinned: false,
    exists_state: "ok",
    group_id: null,
    scene_id: null,
    note: "",
    expire_at: null,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    ...over,
  };
}

function imageRow(id: string, name: string) {
  return row(id, {
    kind: "image",
    display_name: name,
    file_ext: "png",
    original_path: `D:\\Pics\\${name}`,
    byte_size: 4096,
  });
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

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function preview(): ShelfRecyclePreview {
  return {
    entries: [
      {
        path: "D:\\Temp\\a.txt",
        name: "a.txt",
        is_dir: false,
        byte_size: 12,
        modified_ms: 1000,
        status: "ready",
        reason: null,
      },
    ],
    ready: 1,
    blocked: 0,
    has_dirs: false,
    total_bytes: 12,
  };
}

beforeEach(() => {
  setWindowHostRole("workbench");
  // 折叠偏好持久化在 localStorage：用例间必须清空，否则前一个用例折叠过的
  // 分区会让后一个用例从「已折叠」开始，产生与断言无关的假失败。
  window.localStorage.clear();
  Object.values(api).forEach((fn) => fn.mockReset());
  api.shelfList.mockResolvedValue({ items: [], total: 0 });
  api.shelfGroups.mockResolvedValue([]);
  api.shelfUngroupedStats.mockResolvedValue(null);
  api.shelfStats.mockResolvedValue(stats(0));
  api.shelfCheckExists.mockResolvedValue([]);
  api.shelfGetItem.mockImplementation(async (id: string) => row(id));
  api.shelfReadImage.mockResolvedValue("data:image/png;base64,AAAA");
  api.shelfDragOut.mockResolvedValue({ effect: "none", count: 0, missing_ids: [] });
  api.shelfSendToStatus.mockResolvedValue({
    enabled: false,
    exe: "C:/TaskDock/task-dock.exe",
    command: null,
    stale: false,
  });
  api.shelfTrashDelete.mockResolvedValue({
    batch_id: "batch-1",
    removed: 1,
    skipped_protected: 0,
    managed_retained: 0,
  });
  api.shelfTrashRestore.mockResolvedValue({
    batch_id: "batch-1",
    restored: 1,
    conflicts: 0,
    restored_relations: 0,
  });
  api.shelfRecyclePreview.mockResolvedValue(preview());
  api.shelfRecycleExecute.mockResolvedValue({
    deleted: 1,
    skipped: 0,
    failed: 0,
    entries: [
      { path: "D:\\Temp\\a.txt", name: "a.txt", status: "ok", reason: null },
    ],
  });
  api.getSettings.mockResolvedValue({ shelf_auto_cleanup_enabled: false });
  api.updateSettings.mockResolvedValue(undefined);
  api.shelfDuplicateScan.mockResolvedValue({
    scanned: 0,
    hashed: 0,
    groups: [],
    unreadable: [],
    truncated: false,
  });
  api.shelfTagItems.mockResolvedValue({
    tags: [],
    items: 0,
    changed: 0,
    skipped: 0,
    failed: [],
    success: true,
    partial: false,
    code: null,
  });
  dropMock.register.mockClear();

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
  useUiStore.setState({ toast: null, toasts: [] });
});

afterEach(() => {
  cleanup();
  __resetWindowHostForTests();
  vi.restoreAllMocks();
});

async function renderWith(items: ReturnType<typeof row>[]) {
  api.shelfList.mockResolvedValue({ items, total: items.length });
  api.shelfStats.mockResolvedValue(stats(items.length));
  render(<ShelfWorkspace active dependencies={shelfDependencies} />);
  await screen.findByText(items[0].display_name);
}

describe("缩略图与灯箱", () => {
  it("点击图片缩略图直接打开灯箱；点击名称仍打开详情", async () => {
    await renderWith([imageRow("img1", "截图.png"), row("f1")]);

    fireEvent.click(screen.getByRole("button", { name: "预览 截图.png" }));
    const lightbox = await screen.findByRole("dialog", { name: "图片预览：截图.png" });
    expect(lightbox).toBeTruthy();
    fireEvent.click(within(lightbox).getByRole("button", { name: "关闭预览" }));

    fireEvent.click(screen.getByRole("button", { name: "截图.png" }));
    expect(await screen.findByRole("region", { name: "详情：截图.png" })).toBeTruthy();
  });

  it("灯箱按当前顺序左右切换，并显示序号", async () => {
    await renderWith([imageRow("img1", "一.png"), row("f1"), imageRow("img2", "二.png")]);
    fireEvent.click(screen.getByRole("button", { name: "预览 一.png" }));
    const first = await screen.findByRole("dialog", { name: "图片预览：一.png" });
    expect(first.textContent).toContain("1 / 2");

    fireEvent.keyDown(first, { key: "ArrowRight" });
    const second = await screen.findByRole("dialog", { name: "图片预览：二.png" });
    expect(second.textContent).toContain("2 / 2");

    fireEvent.keyDown(second, { key: "ArrowLeft" });
    expect(await screen.findByRole("dialog", { name: "图片预览：一.png" })).toBeTruthy();
  });
});

describe("多选语义", () => {
  it("Ctrl+点击切换单项，Shift+点击从锚点连选", async () => {
    await renderWith([row("a"), row("b"), row("c")]);
    const name = (text: string) => screen.getByRole("button", { name: text });
    const card = (text: string) =>
      screen.getByRole("button", { name: text }).closest("[data-shelf-id]") as HTMLElement;
    const pressed = (text: string) =>
      card(text).querySelector(".shelf-check")?.getAttribute("aria-pressed");

    // 卡片空白区域普通点击 = 单选（名称点击仍打开详情）。
    fireEvent.click(card("条目 a"));
    expect(useShelfStore.getState().selectedIds).toEqual(["a"]);

    fireEvent.click(name("条目 b"), { ctrlKey: true });
    expect(useShelfStore.getState().selectedIds.sort()).toEqual(["a", "b"]);

    // Ctrl 点击同时把锚点移到 b：Shift 点击 c 选择 b..c。
    fireEvent.click(name("条目 c"), { shiftKey: true });
    expect(useShelfStore.getState().selectedIds.sort()).toEqual(["b", "c"]);
    expect(pressed("条目 c")).toBe("true");
  });

  it("Ctrl+A 全选，Esc 清空选择", async () => {
    await renderWith([row("a"), row("b")]);
    const list = screen.getByRole("list", { name: "暂存条目" });
    fireEvent.keyDown(list, { key: "a", ctrlKey: true });
    expect(useShelfStore.getState().selectedIds.sort()).toEqual(["a", "b"]);

    fireEvent.keyDown(list, { key: "Escape" });
    expect(useShelfStore.getState().selectedIds).toEqual([]);
  });

  it.each([
    { outcome: "成功", restored: 1, conflicts: 0, message: "已恢复 1 项", kind: "success" },
    { outcome: "全部冲突", restored: 0, conflicts: 1, message: "已跳过 1 个冲突条目。", kind: "warning" },
    { outcome: "条目不存在", restored: 0, conflicts: 0, message: "撤销失败：回收站中已找不到这些条目", kind: "error" },
  ])("Delete 确认后软删除并提供撤销：$outcome", async ({ restored, conflicts, message, kind }) => {
    api.shelfTrashRestore.mockResolvedValueOnce({
      batch_id: "batch-1",
      restored,
      conflicts,
      restored_relations: 0,
    });
    await renderWith([row("a"), row("b")]);
    const list = screen.getByRole("list", { name: "暂存条目" });
    fireEvent.keyDown(list, { key: "a", ctrlKey: true });

    const toast = vi.spyOn(useUiStore.getState(), "showToast");
    fireEvent.keyDown(list, { key: "Delete" });
    const dialog = await screen.findByRole("dialog", { name: "删除 2 个条目？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() => expect(api.shelfTrashDelete).toHaveBeenCalledWith(["a", "b"], false));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const call = toast.mock.calls.find((entry) => String(entry[0]).includes("可撤销"));
    expect(call).toBeTruthy();
    const action = (call![1] as { action?: { label: string; run: () => void } }).action;
    expect(action?.label).toBe("撤销");

    action!.run();
    await waitFor(() => expect(api.shelfTrashRestore).toHaveBeenCalledWith("batch-1"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(message, { kind }));
    if (conflicts > 0) {
      expect(toast).not.toHaveBeenCalledWith(expect.stringContaining("已找不到"), expect.anything());
    }
  });
});

describe("框选", () => {
  it("从空白处拖出矩形，实时选中相交条目并在松手后提交", async () => {
    await renderWith([row("a"), row("b"), row("c")]);
    const list = screen.getByRole("list", { name: "暂存条目" });
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(rect(0, 0, 500, 300));
    const cards = Array.from(document.querySelectorAll<HTMLElement>("[data-shelf-id]"));
    expect(cards).toHaveLength(3);
    cards.forEach((card, index) => {
      vi.spyOn(card, "getBoundingClientRect").mockReturnValue(
        rect(10, 10 + index * 50, 400, 44),
      );
    });

    fireEvent.pointerDown(list, { button: 0, clientX: 5, clientY: 5, pointerId: 1 });
    fireEvent.pointerMove(document, { clientX: 300, clientY: 75, pointerId: 1 });
    await waitFor(() => expect(document.querySelector(".shelf-marquee")).toBeTruthy());
    // 预览态不写 store，只在卡片上显示。
    expect(useShelfStore.getState().selectedIds).toEqual([]);

    fireEvent.pointerUp(document, { clientX: 300, clientY: 75, pointerId: 1 });
    await waitFor(() =>
      expect(useShelfStore.getState().selectedIds.sort()).toEqual(["a", "b"]),
    );
    expect(document.querySelector(".shelf-marquee")).toBeNull();
    // 框选绝不触发 Windows OLE 拖出。
    expect(api.shelfDragOut).not.toHaveBeenCalled();
  });

  it("框选中按 Esc 取消并保留取消前的选择", async () => {
    await renderWith([row("a"), row("b")]);
    const cardA = document.querySelector<HTMLElement>('[data-shelf-id="a"]')!;
    fireEvent.click(cardA);
    expect(useShelfStore.getState().selectedIds).toEqual(["a"]);

    const list = screen.getByRole("list", { name: "暂存条目" });
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(rect(0, 0, 500, 300));
    const cards = Array.from(document.querySelectorAll<HTMLElement>("[data-shelf-id]"));
    cards.forEach((card, index) => {
      vi.spyOn(card, "getBoundingClientRect").mockReturnValue(
        rect(10, 10 + index * 50, 400, 44),
      );
    });

    fireEvent.pointerDown(list, { button: 0, clientX: 5, clientY: 5, pointerId: 2 });
    fireEvent.pointerMove(document, { clientX: 300, clientY: 110, pointerId: 2 });
    await waitFor(() => expect(document.querySelector(".shelf-marquee")).toBeTruthy());

    fireEvent.keyDown(list, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".shelf-marquee")).toBeNull());
    expect(useShelfStore.getState().selectedIds).toEqual(["a"]);
  });
});

describe("视图与垃圾桶", () => {
  it("列表/网格切换保留筛选与选择", async () => {
    await renderWith([row("a"), row("b")]);
    fireEvent.click(screen.getByRole("button", { name: "选择 条目 a" }));
    fireEvent.click(screen.getByRole("button", { name: "网格视图" }));

    const list = screen.getByRole("list", { name: "暂存条目" });
    expect(list.className).toContain("shelf-list--grid");
    expect(useShelfStore.getState().selectedIds).toEqual(["a"]);
    expect(screen.getByRole("button", { name: "网格视图" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "列表视图" }));
    expect(screen.getByRole("list", { name: "暂存条目" }).className).toContain(
      "shelf-list--list",
    );
    expect(screen.getByRole("button", { name: "列表视图" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(useShelfStore.getState().selectedIds).toEqual(["a"]);
  });

  it("外部文件拖到垃圾桶：先预览，确认后才调用回收站且不暂存", async () => {
    await renderWith([row("a")]);
    await waitFor(() => expect(dropMock.register).toHaveBeenCalled());
    const calls = dropMock.register.mock.calls as unknown as [Consumer][];
    const consumer = calls[calls.length - 1][0];
    const slot = document.querySelector(".shelf-trash-slot") as HTMLElement;
    vi.spyOn(slot, "getBoundingClientRect").mockReturnValue(rect(400, 10, 40, 30));

    consumer.onEnter?.({ x: 410, y: 20 });
    consumer.onOver?.({ x: 410, y: 20 });
    consumer.onDrop(["D:\\Temp\\a.txt"], { x: 410, y: 20 });

    const dialog = await screen.findByRole("dialog", { name: "确认移到回收站" });
    expect(dialog.textContent).toContain("a.txt");
    expect(api.shelfList).toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: /移到回收站（1 项）/ }));
    await waitFor(() =>
      expect(api.shelfRecycleExecute).toHaveBeenCalledWith(
        ["D:\\Temp\\a.txt"],
        [
          {
            path: "D:\\Temp\\a.txt",
            is_dir: false,
            byte_size: 12,
            modified_ms: 1000,
          },
        ],
      ),
    );
  });

  it("Alt+拖动条目到垃圾桶时打开移除确认，不触发原生拖出", async () => {
    await renderWith([row("a")]);
    const card = document.querySelector<HTMLElement>('[data-shelf-id="a"]')!;
    const slot = document.querySelector(".shelf-trash-slot") as HTMLElement;
    vi.spyOn(slot, "getBoundingClientRect").mockReturnValue(rect(400, 10, 40, 30));

    fireEvent.pointerDown(card, {
      button: 0,
      altKey: true,
      clientX: 20,
      clientY: 20,
      pointerId: 9,
    });
    fireEvent.pointerMove(document, { clientX: 410, clientY: 20, pointerId: 9 });
    fireEvent.pointerUp(document, { clientX: 410, clientY: 20, pointerId: 9 });

    expect(await screen.findByRole("dialog", { name: "删除 1 个条目？" })).toBeTruthy();
    expect(api.shelfDragOut).not.toHaveBeenCalled();
  });
});

// ── 右键菜单与键盘扩展选择（2026-11-14 补充）──

describe("右键菜单与键盘", () => {
  it("已选集合上右键，菜单作用于整个选择集", async () => {
    await renderWith([row("a"), row("b"), row("c")]);
    const cardA = document.querySelector<HTMLElement>('[data-shelf-id="a"]')!;
    const cardB = document.querySelector<HTMLElement>('[data-shelf-id="b"]')!;
    fireEvent.click(cardA);
    fireEvent.click(screen.getByRole("button", { name: "条目 b" }), { ctrlKey: true });
    expect(useShelfStore.getState().selectedIds.sort()).toEqual(["a", "b"]);

    fireEvent.contextMenu(cardB, { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole("menu", { name: "条目操作（2 项）" });
    expect(menu.textContent).toContain("删除 2 项");
    fireEvent.click(within(menu).getByRole("menuitem", { name: /删除 2 项/ }));
    expect(await screen.findByRole("dialog", { name: "删除 2 个条目？" })).toBeTruthy();
  });

  it("右键删除单条收藏项：显式确认后可删，不被静默跳过", async () => {
    await renderWith([row("fav", { favorite: true })]);
    fireEvent.contextMenu(document.querySelector<HTMLElement>('[data-shelf-id="fav"]')!, {
      clientX: 30,
      clientY: 30,
    });
    const menu = await screen.findByRole("menu", { name: "条目操作（1 项）" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: /删除/ }));
    const dialog = await screen.findByRole("dialog", { name: "删除受保护的条目？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(api.shelfTrashDelete).toHaveBeenCalledWith(["fav"], true),
    );
  });

  it("方向键移动焦点并单选，Shift+方向键扩展选择", async () => {
    await renderWith([row("a"), row("b"), row("c")]);
    const list = screen.getByRole("list", { name: "暂存条目" });
    list.focus();

    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(useShelfStore.getState().selectedIds).toEqual(["a"]);
    fireEvent.keyDown(list, { key: "ArrowDown", shiftKey: true });
    expect(useShelfStore.getState().selectedIds.sort()).toEqual(["a", "b"]);
    fireEvent.keyDown(list, { key: " " });
    // Space 切换当前焦点（b）的选择。
    expect(useShelfStore.getState().selectedIds).toEqual(["a"]);
  });

  it("列表空白处右键打开「更多添加方式」，卡片右键仍是条目操作", async () => {
    await renderWith([row("a"), row("b")]);
    const list = screen.getByRole("list", { name: "暂存条目" });

    fireEvent.contextMenu(list, { clientX: 10, clientY: 10 });
    const addMenu = await screen.findByRole("menu", { name: "更多添加方式" });
    // 六种添加入口与工具栏下拉同源。
    for (const label of [
      "添加文件…",
      "添加文件夹…",
      "添加网页链接…",
      "添加文本片段…",
      "从剪贴板添加…",
      "暂存剪贴板截图",
    ]) {
      expect(within(addMenu).getByRole("menuitem", { name: label })).toBeTruthy();
    }
    // 添加方式分组标题与两个单选都在；默认引用模式（非托管副本）。
    expect(within(addMenu).getByRole("menuitem", { name: "添加方式" })).toBeTruthy();
    expect(
      within(addMenu)
        .getByRole("menuitem", { name: "引用原文件（不复制）" })
        .querySelector(".shelf-context-icon.is-radio svg"),
    ).toBeTruthy();
    expect(
      within(addMenu)
        .getByRole("menuitem", { name: "保存副本到托管目录" })
        .querySelector(".shelf-context-icon.is-radio svg"),
    ).toBeNull();

    // 卡片右键冒泡到列表时按 data-shelf-id 排除，不能被空白菜单抢走。
    fireEvent.contextMenu(document.querySelector<HTMLElement>('[data-shelf-id="a"]')!, {
      clientX: 20,
      clientY: 20,
    });
    expect(await screen.findByRole("menu", { name: "条目操作（1 项）" })).toBeTruthy();
    expect(screen.queryByRole("menu", { name: "更多添加方式" })).toBeNull();
  });

  it("空白右键切换添加方式后，下一次菜单显示新的选中项", async () => {
    await renderWith([row("a")]);
    const list = screen.getByRole("list", { name: "暂存条目" });

    fireEvent.contextMenu(list, { clientX: 5, clientY: 5 });
    const menu = await screen.findByRole("menu", { name: "更多添加方式" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "保存副本到托管目录" }));
    await waitFor(() =>
      expect(screen.queryByRole("menu", { name: "更多添加方式" })).toBeNull(),
    );

    fireEvent.contextMenu(list, { clientX: 5, clientY: 5 });
    const next = await screen.findByRole("menu", { name: "更多添加方式" });
    expect(
      within(next)
        .getByRole("menuitem", { name: "保存副本到托管目录" })
        .querySelector(".shelf-context-icon.is-radio svg"),
    ).toBeTruthy();
    expect(
      within(next)
        .getByRole("menuitem", { name: "引用原文件（不复制）" })
        .querySelector(".shelf-context-icon.is-radio svg"),
    ).toBeNull();
  });

  it("空暂存架的空态区域右键同样能打开添加菜单", async () => {
    api.shelfList.mockResolvedValue({ items: [], total: 0 });
    api.shelfStats.mockResolvedValue(stats(0));
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);

    const list = await screen.findByRole("list", { name: "暂存条目" });
    fireEvent.contextMenu(list, { clientX: 5, clientY: 5 });
    expect(await screen.findByRole("menu", { name: "更多添加方式" })).toBeTruthy();
  });
});

describe("分区标题折叠与数量口径", () => {
  function groupRow(
    id: string,
    name: string,
    fileCount: number,
    folderCount = 0,
  ) {
    return {
      id,
      name,
      builtin: id === "shelf-default",
      sort_order: 0,
      item_count: fileCount + folderCount,
      icon_key: "folder" as const,
      color_token: "neutral" as const,
      file_count: fileCount,
      folder_count: folderCount,
    };
  }

  async function renderBoard(groupCounts: {
    fileCount: number;
    folderCount?: number;
    pageItems?: number;
    pageTotal?: number;
    ungrouped?: { file_count: number; folder_count: number };
  }) {
    const group = groupRow("work", "工作资料", groupCounts.fileCount, groupCounts.folderCount);
    api.shelfGroups.mockResolvedValue([group]);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      if (query?.group_id === "work") {
        return {
          items: Array.from({ length: groupCounts.pageItems ?? 0 }, (_, i) => row(`w${i}`)),
          total: groupCounts.pageTotal ?? groupCounts.pageItems ?? 0,
        };
      }
      return { items: [], total: 0 };
    });
    useShelfStore.setState({
      groups: [group],
      ungrouped: groupCounts.ungrouped
        ? { total: groupCounts.ungrouped.file_count + groupCounts.ungrouped.folder_count, ...groupCounts.ungrouped }
        : null,
      filter: { search: "", kind: "all", group_id: "all", favorite_only: false },
    });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    return screen.findByRole("button", { name: /工作资料/ });
  }

  it("标题主区域整体可折叠：aria 完整、动作区不嵌套、折叠隐藏内容", async () => {
    const toggle = await renderBoard({ fileCount: 5, folderCount: 2, pageItems: 1, pageTotal: 1 });

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const contentId = toggle.getAttribute("aria-controls");
    expect(contentId).toBeTruthy();
    expect(document.getElementById(contentId!)).toBeTruthy();
    // 动作按钮必须是兄弟容器，不能嵌进折叠按钮（否则点击会同时折叠）。
    expect(within(toggle).queryByRole("button")).toBeNull();
    expect(toggle.parentElement?.querySelector(".shelf-group-section-actions")).toBeTruthy();
    // 主计数来自 file_count，不是「已加载/总数」；文件夹单独说明，不混入主计数。
    expect(toggle.getAttribute("aria-label")).toContain("5 个文件");
    expect(toggle.textContent).toContain("2 个文件夹（固定区）");

    fireEvent.click(toggle);
    const collapsed = await screen.findByRole("button", { name: /工作资料/ });
    expect(collapsed.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(contentId!)?.hasAttribute("hidden")).toBe(true);
    expect(within(collapsed).queryByRole("button")).toBeNull();
    expect(screen.queryByRole("button", { name: "查看全部" })).toBeNull();
  });

  it("分区标题空白处可折叠且重挂载后保留，标题动作和文件选择不会折叠", async () => {
    const fixture = { fileCount: 5, pageItems: 2, pageTotal: 5 };
    const toggle = await renderBoard(fixture);
    const header = toggle.closest<HTMLElement>(".shelf-group-section-head[data-marquee-ignore]");
    expect(header).toBeTruthy();
    const section = toggle.closest<HTMLElement>('[data-shelf-group-id="work"]')!;
    const file = await within(section).findByRole("button", { name: "条目 w0" });
    fireEvent.click(file, { ctrlKey: true });
    expect(screen.getByRole("button", { name: "收藏所选" })).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const loadMore = await within(section).findByRole("button", { name: "加载更多" });
    fireEvent.click(loadMore);
    await waitFor(() => expect(api.shelfList.mock.calls.some(([query]) => query?.group_id === "work" && query.offset === 2)).toBe(true));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(header!);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.hasAttribute("hidden")).toBe(true);
    expect(within(section).queryByRole("button", { name: "条目 w0" })).toBeNull();

    cleanup();
    const remountedToggle = await renderBoard(fixture);
    expect(remountedToggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(remountedToggle.getAttribute("aria-controls")!)?.hasAttribute("hidden")).toBe(true);
    fireEvent.click(remountedToggle);
    expect(remountedToggle.getAttribute("aria-expanded")).toBe("true");
  });


  it.each(["last", "page-only", "arrow"])("分组看板按可见顺序导航和连选且不选折叠条目（%s）", async (end) => {
    const groups = [groupRow("work", "工作资料", 3), groupRow("archive", "归档资料", 1)];
    const first = row("first", { group_id: "work" });
    const last = row("last", { group_id: "work" });
    const pageOnly = row("page-only", { group_id: "work" });
    const hidden = row("hidden", { group_id: "archive" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [first, pageOnly, last] :
        query.group_id === "archive" ? [hidden] :
        query.group_id === "all" ? [first, hidden, last] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [first, hidden, last], total: 3 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    await screen.findByRole("button", { name: "条目 hidden" });
    fireEvent.click(screen.getByRole("button", { name: /归档资料/ }));
    expect(screen.queryByRole("button", { name: "条目 hidden" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "条目 first" }), { ctrlKey: true });
    if (end === "arrow") {
      const list = screen.getByRole("list", { name: "暂存条目" });
      fireEvent.keyDown(list, { key: "ArrowDown" });
      expect(useShelfStore.getState().selectedIds).toEqual(["page-only"]);
      fireEvent.keyDown(list, { key: "ArrowDown", shiftKey: true });
      expect(useShelfStore.getState().selectedIds).toEqual(["page-only", "last"]);
      fireEvent.keyDown(list, { key: "ArrowUp" });
      expect(useShelfStore.getState().selectedIds).toEqual(["page-only"]);
      return;
    }
    fireEvent.click(await screen.findByRole("button", { name: `条目 ${end}` }), { shiftKey: true });
    expect(useShelfStore.getState().selectedIds).toEqual(
      end === "last" ? ["first", "page-only", "last"] : ["first", "page-only"],
    );
    expect(api.shelfTrashDelete).not.toHaveBeenCalled();
  });


  it.each(["Delete", "Enter", " "])("分区折叠后列表操作不命中隐藏的旧焦点（%j）", async (key) => {
    const groups = [groupRow("work", "工作资料", 1), groupRow("archive", "归档资料", 1)];
    const visible = row("visible-delete", { group_id: "work" });
    const hidden = row("hidden-delete", { group_id: "archive" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [visible] :
        query.group_id === "archive" ? [hidden] :
        query.group_id === "all" ? [visible, hidden] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [visible, hidden], total: 2 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    const list = screen.getByRole("list", { name: "暂存条目" });
    fireEvent.click(await screen.findByRole("button", { name: "条目 hidden-delete" }), { ctrlKey: true });
    fireEvent.keyDown(list, { key: "Escape" });
    expect(useShelfStore.getState().selectedIds).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /归档资料/ }));
    expect(screen.queryByRole("button", { name: "条目 hidden-delete" })).toBeNull();
    fireEvent.keyDown(list, { key });
    expect(screen.queryByRole("dialog", { name: "删除 1 个条目？" })).toBeNull();
    expect(useShelfStore.getState().detailId).toBeNull();
    expect(useShelfStore.getState().selectedIds).toEqual([]);
    expect(api.shelfTrashDelete).not.toHaveBeenCalled();
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(useShelfStore.getState().selectedIds).toEqual(["visible-delete"]);
    fireEvent.keyDown(list, { key });
    if (key === "Delete") {
      expect(await screen.findByRole("dialog", { name: "删除 1 个条目？" })).toBeTruthy();
    } else if (key === "Enter") {
      expect(useShelfStore.getState().detailId).toBe("visible-delete");
    } else {
      expect(useShelfStore.getState().selectedIds).toEqual([]);
    }
    expect(api.shelfTrashDelete).not.toHaveBeenCalled();
  });


  it("分组视图 Ctrl+A 只选展开分区中显示的条目", async () => {
    const groups = [groupRow("work", "工作资料", 2), groupRow("archive", "归档资料", 1)];
    const visible = row("visible", { group_id: "work" });
    const pageOnly = row("select-page-only", { group_id: "work" });
    const hidden = row("hidden", { group_id: "archive" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items =
        query.group_id === "work" ? [visible, pageOnly] :
        query.group_id === "archive" ? [hidden] :
        query.group_id === "all" ? [visible, hidden] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [visible, hidden], total: 2 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);

    expect(await screen.findByRole("button", { name: "条目 visible" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "条目 hidden" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "条目 select-page-only" })).toBeTruthy();
    expect(useShelfStore.getState().items.map((item) => item.id)).not.toContain("select-page-only");
    const archive = screen.getByRole("button", { name: /归档资料/ });
    fireEvent.click(archive);
    expect(archive.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "条目 hidden" })).toBeNull();
    expect(useShelfStore.getState().items.map((item) => item.id)).toContain("hidden");

    fireEvent.keyDown(screen.getByRole("list", { name: "暂存条目" }), { key: "a", ctrlKey: true });
    expect(useShelfStore.getState().selectedIds).toEqual(["visible", "select-page-only"]);
    act(() => useShelfStore.getState().setSelection(["visible"]));
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    expect(useShelfStore.getState().selectedIds).toEqual(["visible", "select-page-only"]);
    fireEvent.click(screen.getByRole("button", { name: "删除所选" }));
    expect(await screen.findByRole("dialog", { name: "删除 2 个条目？" })).toBeTruthy();
    expect(api.shelfTrashDelete).not.toHaveBeenCalled();
  });

  it.each([["work", "keyboard"], ["none", "keyboard"], ["work", "toolbar"], ["none", "toolbar"], ["work", "context"], ["none", "context"], ["work", "single"], ["none", "single"]])("仅在 %s 分区页加载的受保护条目参与批量删除提示（%s），但不解锁保护", async (partition, entry) => {
    const groups = [groupRow("work", "工作资料", partition === "work" ? 2 : 1)];
    const normal = row("normal", { group_id: "work" });
    const protectedItem = row("page-only", partition === "work" ? { group_id: "work", favorite: true } : { group_id: null, scene_id: "scene-1" });
    const ungrouped = partition === "none" ? { total: 1, file_count: 1, folder_count: 0 } : null;
    api.shelfUngroupedStats.mockResolvedValue(ungrouped);
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? (partition === "work" ? [normal, protectedItem] : [normal]) : query.group_id === "none" && partition === "none" ? [protectedItem] : query.group_id === "all" ? [normal] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [normal], total: 1, ungrouped });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    const extra = await screen.findByRole("button", { name: "条目 page-only" });
    if (entry === "single") {
      expect(useShelfStore.getState().items.map(item => item.id)).toEqual(["normal"]);
      fireEvent.contextMenu(extra, { clientX: 40, clientY: 40 });
      const menu = await screen.findByRole("menu", { name: "条目操作（1 项）" });
      fireEvent.click(within(menu).getByRole("menuitem", { name: "删除…" }));
      const dialog = await screen.findByRole("dialog", { name: "删除受保护的条目？" });
      expect(api.shelfTrashDelete).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
      await waitFor(() => expect(api.shelfTrashDelete).toHaveBeenCalledExactlyOnceWith(["page-only"], true));
      return;
    }
    fireEvent.click(screen.getByRole("button", { name: "条目 normal" }), { ctrlKey: true });
    fireEvent.click(extra, { ctrlKey: true });
    expect(useShelfStore.getState().items.map(item => item.id)).toEqual(["normal"]);
    expect(useShelfStore.getState().selectedIds).toEqual(["normal", "page-only"]);
    if (entry === "toolbar") {
      fireEvent.click(screen.getByRole("button", { name: "删除所选" }));
    } else if (entry === "context") {
      fireEvent.contextMenu(extra, { clientX: 40, clientY: 40 });
      const menu = await screen.findByRole("menu", { name: "条目操作（2 项）" });
      fireEvent.click(within(menu).getByRole("menuitem", { name: "删除 2 项…" }));
    } else {
      fireEvent.keyDown(screen.getByRole("list", { name: "暂存条目" }), { key: "Delete" });
    }
    const dialog = await screen.findByRole("dialog", { name: "删除 2 个条目？" });
    expect(dialog.textContent).toContain(partition === "work" ? "本次所选包含收藏/置顶项" : "本次所选被场景引用");
    expect(api.shelfTrashDelete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(api.shelfTrashDelete).toHaveBeenCalledWith(["normal", "page-only"], false));
  });

  it("分组看板的独立分页图片可打开灯箱并在可见图片间切换", async () => {
    const groups = [groupRow("hidden", "参考备份", 1), groupRow("work", "工作资料", 2)];
    const first = { ...imageRow("board-first", "看板第一张.png"), group_id: "work" };
    const second = { ...imageRow("board-second", "看板第二张.png"), group_id: "work" };
    const hidden = { ...imageRow("board-hidden", "折叠图片.png"), group_id: "hidden" };
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [first, second] : query.group_id === "hidden" ? [hidden] : query.group_id === "all" ? [first, hidden] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [first, hidden], total: 2 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    await screen.findByRole("button", { name: "预览 折叠图片.png" });
    fireEvent.click(screen.getByRole("button", { name: /参考备份/ }));
    expect(screen.queryByRole("button", { name: "预览 折叠图片.png" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "预览 看板第二张.png" }));
    expect(useShelfStore.getState().items.map((item) => item.id)).toEqual([first.id, hidden.id]);
    const lightbox = await screen.findByRole("dialog", { name: "图片预览：看板第二张.png" });
    expect(lightbox.textContent).toContain("2 / 2");
    fireEvent.keyDown(lightbox, { key: "ArrowLeft" });
    expect((await screen.findByRole("dialog", { name: "图片预览：看板第一张.png" })).textContent).toContain("1 / 2");
  });

  it.each(["卡片空白", "条目标题"])("点击仅分区页加载的%s会替换旧选择", async (part) => {
    const groups = [groupRow("work", "工作资料", 2)];
    const old = row("old-selection", { group_id: "work" });
    const target = row("page-only-click", { group_id: "work" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [old, target] : query.group_id === "all" ? [old] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [old], total: 1 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    const name = await screen.findByRole("button", { name: "条目 page-only-click" });
    fireEvent.click(screen.getByRole("button", { name: "条目 old-selection" }), { ctrlKey: true });
    expect(useShelfStore.getState().selectedIds).toEqual([old.id]);
    fireEvent.click(part === "卡片空白" ? name.closest("[data-shelf-id]")! : name);
    expect(useShelfStore.getState().selectedIds).toEqual([target.id]);
    expect(useShelfStore.getState().detailId).toBe(part === "条目标题" ? target.id : null);
  });
  it.each(["打开", "查看详情"])("右键 %s 仅分区页加载的文件时只使用点击的条目", async (action) => {
    const groups = [groupRow("work", "工作资料", 2)];
    const normal = row("global-row", { group_id: "work" });
    const pageOnly = row("partition-open", { group_id: "work" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [normal, pageOnly] : query.group_id === "all" ? [normal] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [normal], total: 1 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    const name = await screen.findByRole("button", { name: "条目 partition-open" });
    const card = name.closest("[data-shelf-id]")!;
    expect(useShelfStore.getState().items.map(item => item.id)).toEqual(["global-row"]);
    fireEvent.click(screen.getByRole("button", { name: "条目 global-row" }), { ctrlKey: true });
    expect(useShelfStore.getState().selectedIds).toEqual([normal.id]);
    fireEvent.contextMenu(card, { clientX: 20, clientY: 30 });
    expect(useShelfStore.getState().selectedIds).toEqual([pageOnly.id]);
    const menu = await screen.findByRole("menu", { name: "条目操作（1 项）" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: action }));
    if (action === "打开") {
      await waitFor(() => expect(api.shelfOpenItem).toHaveBeenCalledExactlyOnceWith("partition-open"));
    } else {
      await waitFor(() => expect(api.shelfGetItem).toHaveBeenCalledExactlyOnceWith("partition-open"));
      expect(useShelfStore.getState().detailId).toBe("partition-open");
    }
    expect(api.shelfTrashDelete).not.toHaveBeenCalled();
  });

  it.each([false, true])("右键复制文件保留独立分区条目（混选：%s）", async (mixed) => {
    const groups = [groupRow("work", "工作资料", 2)];
    const global = row("global-copy", { group_id: "work" });
    const partition = row("partition-copy", { group_id: "work" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, partition] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [global], total: 1 });
    const copyFiles = vi.fn(async (_ids: string[]) => {});
    render(<ShelfWorkspace active dependencies={{ ...shelfDependencies, files: { ...shelfDependencies.files, copyFiles } }} />);

    const name = await screen.findByRole("button", { name: "条目 partition-copy" });
    if (mixed) {
      fireEvent.click(name, { ctrlKey: true });
      fireEvent.click(screen.getByRole("button", { name: "条目 global-copy" }), { ctrlKey: true });
    }
    fireEvent.contextMenu(name.closest("[data-shelf-id]")!, { clientX: 20, clientY: 30 });
    const menu = await screen.findByRole("menu", { name: mixed ? "条目操作（2 项）" : "条目操作（1 项）" });
    const action = within(menu).getByRole("menuitem", { name: /复制文件/ });
    fireEvent.click(action);
    await waitFor(() => expect(copyFiles).toHaveBeenCalledTimes(1));
    expect([...copyFiles.mock.calls[0][0]].sort()).toEqual(mixed ? ["global-copy", "partition-copy"] : ["partition-copy"]);
  });

  it.each(["单选", "混选"])("右键添加标签锁定独立分区的实际目标（%s）", async (mode) => {
    const groups = [groupRow("work", "工作资料", 2)];
    const global = row("global-tag", { group_id: "work" });
    const item = row("partition-tag", { group_id: "work" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, item] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [global], total: 1 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    const target = await screen.findByRole("button", { name: "条目 partition-tag" });
    expect(useShelfStore.getState().items.map((row) => row.id)).toEqual(["global-tag"]);
    if (mode === "混选") {
      fireEvent.click(screen.getByRole("button", { name: "条目 global-tag" }), { ctrlKey: true });
      fireEvent.click(target, { ctrlKey: true });
    }
    fireEvent.contextMenu(target.closest("[data-shelf-id]")!, { clientX: 20, clientY: 30 });
    const count = mode === "混选" ? 2 : 1;
    const menu = await screen.findByRole("menu", { name: `条目操作（${count} 项）` });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "添加标签…" }));
    const dialog = await screen.findByRole("dialog", { name: "批量添加或移除标签" });
    act(() => useShelfStore.getState().setSelection(["global-tag"]));
    expect(dialog.textContent).toContain(`将为选中的 ${count} 项添加标签`);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "标签内容" }), { target: { value: "样片" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "添加标签" }));
    await waitFor(() => expect(api.shelfTagItems).toHaveBeenCalledExactlyOnceWith(
      mode === "混选" ? ["global-tag", "partition-tag"] : ["partition-tag"], ["样片"], "add",
    ));
  });


  it.each(["单选", "混选"])("右键关联项目锁定独立分区的实际目标（%s）", async (mode) => {
    const groups = [groupRow("work", "工作资料", 2)];
    const global = row("global-relation", { group_id: "work" });
    const partition = row("partition-relation", { group_id: "work" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, partition] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [global], total: 1 });
    const batchLink = vi.fn<ReturnType<typeof useShelfStore.getState>["batchLink"]>().mockRejectedValue(new Error("isolated fixture"));
    const originalBatchLink = useShelfStore.getState().batchLink;
    useShelfStore.setState({ batchLink });
    try {
      render(<ShelfWorkspace active dependencies={{
        ...shelfDependencies,
        relations: { ...shelfDependencies.relations, listProjects: async () => [{ id: "p1", name: "验收项目" }] },
      }} />);
      const target = await screen.findByRole("button", { name: "条目 partition-relation" });
      expect(useShelfStore.getState().items.map((row) => row.id)).toEqual(["global-relation"]);
      if (mode === "混选") {
        fireEvent.click(screen.getByRole("button", { name: "条目 global-relation" }), { ctrlKey: true });
        fireEvent.click(target, { ctrlKey: true });
      }
      fireEvent.contextMenu(target.closest("[data-shelf-id]")!, { clientX: 20, clientY: 30 });
      const count = mode === "混选" ? 2 : 1;
      const menu = await screen.findByRole("menu", { name: `条目操作（${count} 项）` });
      fireEvent.click(within(menu).getByRole("menuitem", { name: "关联项目或任务…" }));
      const dialog = await screen.findByRole("dialog", { name: "批量关联项目或任务" });
      act(() => useShelfStore.getState().setSelection(["global-relation"]));
      await within(dialog).findByText("选择项目…");
      fireEvent.click(within(dialog).getByRole("combobox", { name: "选择要关联的项目" }));
      fireEvent.click(await screen.findByRole("option", { name: "验收项目" }));
      fireEvent.click(within(dialog).getByRole("button", { name: `关联 ${count} 项` }));
      await waitFor(() => expect(batchLink).toHaveBeenCalledExactlyOnceWith(
        mode === "混选" ? ["global-relation", "partition-relation"] : ["partition-relation"], "project", "p1",
      ));
    } finally {
      act(() => useShelfStore.setState({ batchLink: originalBatchLink }));
    }
  });


  it("只选中独立分页条目时，工具栏仍可把该条目归组", async () => {
    const groups = [groupRow("work", "工作资料", 2), groupRow("dest", "验收分组", 0)];
    const global = row("not-selected", { group_id: "work" });
    const partition = row("partition-group", { group_id: "work" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, partition] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [global], total: 1 });
    const moveToGroup = vi.fn<ReturnType<typeof useShelfStore.getState>["moveToGroup"]>().mockResolvedValue({ assigned: 1, rejected: [] });
    const original = useShelfStore.getState().moveToGroup;
    useShelfStore.setState({ moveToGroup });
    try {
      render(<ShelfWorkspace active dependencies={shelfDependencies} />);
      fireEvent.click(await screen.findByRole("button", { name: "条目 partition-group" }), { ctrlKey: true });
      expect(useShelfStore.getState().selectedIds).toEqual(["partition-group"]);
      expect(useShelfStore.getState().items.map((row) => row.id)).toEqual(["not-selected"]);
      fireEvent.click(screen.getByRole("button", { name: "批量文件操作" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "验收分组" }));
      await waitFor(() => expect(moveToGroup).toHaveBeenCalledExactlyOnceWith(["partition-group"], "dest"));
    } finally {
      act(() => useShelfStore.setState({ moveToGroup: original }));
    }
  });


  it.each(["单选", "混选"])("快速投递只发送已选的分区引用原文件（%s）", async (mode) => {
    const groups = [groupRow("work", "工作资料", 3)];
    const global = row("not-selected", { group_id: "work" });
    const reference = row("partition-deliver", { group_id: "work" });
    const managed = row("partition-managed-skip", { group_id: "work", storage_mode: "managed" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, reference, managed] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [global], total: 1 });
    const deliver = vi.fn(async () => ({
      kind: "delivered" as const, targetName: "验收投递",
      report: { batch_id: "sim", target_id: "dest", target_path: "D:\\Fixture", op: "copy" as const,
        total: 1, success: 1, skipped: 0, failed: 0, partial: 0 },
    }));
    render(<ShelfWorkspace active dependencies={{
      ...shelfDependencies,
      dropTargets: { ...shelfDependencies.dropTargets, deliver, list: async () => [{
        id: "dest", name: "验收投递", path: "D:\\Fixture", sort_order: 0, show_in_capsule: false,
        op_mode: "copy", conflict: "rename", available: true,
        created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z",
      }] },
    }} />);
    fireEvent.click(await screen.findByRole("button", { name: "条目 partition-deliver" }), { ctrlKey: true });
    if (mode === "混选") {
      fireEvent.click(screen.getByRole("button", { name: "条目 partition-managed-skip" }), { ctrlKey: true });
    }
    expect(useShelfStore.getState().items.map((row) => row.id)).toEqual(["not-selected"]);
    fireEvent.click(screen.getByRole("button", { name: "批量文件操作" }));
    const action = (await screen.findByText("验收投递", { exact: true })).closest('[role="menuitem"]')!;
    expect(action.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(action);
    await waitFor(() => expect(deliver).toHaveBeenCalledExactlyOnceWith("dest", [reference.original_path]));
    await waitFor(() => expect(useUiStore.getState().toast?.message).toContain("已投递 1 项"));
    expect(useUiStore.getState().toast?.message.includes("1 项不适用")).toBe(mode === "混选");
  });


  it("仅在独立分区加载的链接可以右键复制路径", async () => {
    const groups = [groupRow("work", "工作资料", 2)];
    const global = row("not-selected", { group_id: "work" });
    const link = row("partition-link", { group_id: "work", kind: "link", storage_mode: "link", original_path: null, content: "https://example.test/asset" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, link] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [global], total: 1 });
    const copyPaths = vi.fn(async (_ids: string[]) => {});
    render(<ShelfWorkspace active dependencies={{ ...shelfDependencies, files: { ...shelfDependencies.files, copyPaths } }} />);

    const name = await screen.findByRole("button", { name: "条目 partition-link" });
    expect(useShelfStore.getState().items.map((item) => item.id)).toEqual(["not-selected"]);
    fireEvent.contextMenu(name.closest("[data-shelf-id]")!, { clientX: 20, clientY: 30 });
    const menu = await screen.findByRole("menu", { name: "条目操作（1 项）" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "复制路径" }));
    await waitFor(() => expect(copyPaths).toHaveBeenCalledExactlyOnceWith(["partition-link"]));
  });

  it.each([false, true])("右键收藏按全部分区选中项判断收藏方向（混选：%s）", async (mixed) => {
    const groups = [groupRow("work", "工作资料", 2)];
    const global = row("global-fav", { group_id: "work", favorite: true });
    const partition = row("partition-fav", { group_id: "work", favorite: !mixed });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, partition] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    api.shelfUpdate.mockImplementation(async (id: string, patch: Partial<ShelfItem>) => row(id, { group_id: "work", ...patch }));
    useShelfStore.setState({ groups, items: [global], total: 1 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);

    const name = await screen.findByRole("button", { name: "条目 partition-fav" });
    if (mixed) {
      fireEvent.click(name, { ctrlKey: true });
      fireEvent.click(screen.getByRole("button", { name: "条目 global-fav" }), { ctrlKey: true });
    }
    fireEvent.contextMenu(name.closest("[data-shelf-id]")!, { clientX: 20, clientY: 30 });
    const menu = await screen.findByRole("menu", { name: mixed ? "条目操作（2 项）" : "条目操作（1 项）" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: mixed ? "收藏" : "取消收藏" }));
    await waitFor(() => expect([...api.shelfUpdate.mock.calls].sort(([a], [b]) => String(a).localeCompare(String(b)))).toEqual(
      mixed ? [["global-fav", { favorite: true }], ["partition-fav", { favorite: true }]]
        : [["partition-fav", { favorite: false }]],
    ));
  });

  it.each(["文本", "混合"])("Ctrl+C 按 %s 选区区分复制内容与复制文件", async (mode) => {
    const groups = [groupRow("work", "工作资料", 2)];
    const normal = row("global-file", { group_id: "work" });
    const text = row("partition-text", { group_id: "work", kind: "text", original_path: null, content: "分区正文" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [normal, text] : query.group_id === "all" ? [normal] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [normal], total: 1 });
    const copyTextContents = vi.fn(async (_ids: string[]) => {});
    const copyFiles = vi.fn(async (_ids: string[]) => {});
    render(<ShelfWorkspace active dependencies={{
      ...shelfDependencies, files: { ...shelfDependencies.files, copyTextContents, copyFiles },
    }} />);

    fireEvent.click(await screen.findByRole("button", { name: "条目 partition-text" }), { ctrlKey: true });
    if (mode === "混合") {
      fireEvent.click(screen.getByRole("button", { name: "条目 global-file" }), { ctrlKey: true });
    }
    expect(useShelfStore.getState().selectedIds).toEqual(mode === "混合" ? ["partition-text", "global-file"] : ["partition-text"]);
    expect(useShelfStore.getState().items.map(item => item.id)).toEqual(["global-file"]);
    fireEvent.keyDown(screen.getByRole("list", { name: "暂存条目" }), { key: "c", ctrlKey: true });
    if (mode === "文本") {
      await waitFor(() => expect(copyTextContents).toHaveBeenCalledExactlyOnceWith(["partition-text"]));
      expect(copyFiles).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(copyFiles).toHaveBeenCalledExactlyOnceWith(["partition-text", "global-file"]));
      expect(copyTextContents).not.toHaveBeenCalled();
    }
  });

  it.each([false, true])("收藏所选包含独立分区项（混选：%s）且不收藏其他项", async (mixed) => {
    const groups = [groupRow("work", "工作资料", 3)];
    const global = row("global-favorite", { group_id: "work" });
    const pageOnly = row("page-favorite", { group_id: "work" });
    const other = row("not-selected", { group_id: "work" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, pageOnly, other] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    api.shelfUpdate.mockImplementation(async (id: string) => row(id, { group_id: "work", favorite: true }));
    useShelfStore.setState({ groups, items: [global], total: 1 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);

    fireEvent.click(await screen.findByRole("button", { name: "条目 page-favorite" }), { ctrlKey: true });
    if (mixed) fireEvent.click(screen.getByRole("button", { name: "条目 global-favorite" }), { ctrlKey: true });
    expect(useShelfStore.getState().items.map((item) => item.id)).toEqual(["global-favorite"]);
    fireEvent.click(screen.getByRole("button", { name: "收藏所选" }));

    await waitFor(() => expect([...api.shelfUpdate.mock.calls].sort(([a], [b]) => String(a).localeCompare(String(b)))).toEqual(
      mixed ? [["global-favorite", { favorite: true }], ["page-favorite", { favorite: true }]]
        : [["page-favorite", { favorite: true }]],
    ));
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("已收藏所选"));
  });

  it.each(["工具栏", "右键"])("混选独立分区托管项时，%s 复制确认包含副本和全局引用", async (entryPoint) => {
    const groups = [groupRow("work", "工作资料", 3)];
    const reference = row("global-source", { group_id: "work" });
    const managed = row("partition-managed", {
      group_id: "work", storage_mode: "managed", original_path: null, managed_path: "D:\\managed\\asset.zip",
    });
    const other = row("not-selected", { group_id: "work" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [reference, managed, other] : query.group_id === "all" ? [reference] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [reference], total: 1 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);

    fireEvent.click(await screen.findByRole("button", { name: "条目 partition-managed" }), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "条目 global-source" }), { ctrlKey: true });
    expect(useShelfStore.getState().selectedIds).toEqual(["partition-managed", "global-source"]);
    expect(useShelfStore.getState().items.map((item) => item.id)).toEqual(["global-source"]);
    if (entryPoint === "右键") {
      const item = screen.getByRole("button", { name: "条目 partition-managed" });
      fireEvent.contextMenu(item.closest("[data-shelf-id]")!, { clientX: 20, clientY: 30 });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "批量文件操作" }));
    }
    fireEvent.click(await screen.findByText(/^(复制到|复制 \/ 导出到)…$/));
    expect(await screen.findByText(/所选含 1 项托管副本与 1 项引用文件/)).toBeTruthy();
  });

  it.each(["工具栏", "右键"])("%s 批量移动包含独立分区引用，但明确排除已选托管副本", async (entryPoint) => {
    const groups = [groupRow("work", "工作资料", 3)];
    const global = row("not-selected", { group_id: "work" });
    const reference = row("partition-reference", { group_id: "work" });
    const managed = row("partition-managed-move", {
      group_id: "work", storage_mode: "managed", original_path: null, managed_path: "D:\\managed\\asset.zip",
    });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, reference, managed] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    useShelfStore.setState({ groups, items: [global], total: 1 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);

    fireEvent.click(await screen.findByRole("button", { name: "条目 partition-reference" }), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "条目 partition-managed-move" }), { ctrlKey: true });
    expect(useShelfStore.getState().selectedIds).toEqual(["partition-reference", "partition-managed-move"]);
    expect(useShelfStore.getState().items.map((item) => item.id)).toEqual(["not-selected"]);
    if (entryPoint === "右键") {
      const item = screen.getByRole("button", { name: "条目 partition-reference" });
      fireEvent.contextMenu(item.closest("[data-shelf-id]")!, { clientX: 20, clientY: 30 });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "批量文件操作" }));
    }
    fireEvent.click(await screen.findByText("移动原文件到…"));
    const panel = await screen.findByRole("region", { name: "移动原文件到…" });
    expect(within(panel).getByText("已选 1 项")).toBeTruthy();
    expect(within(panel).getByText("1 项因类型/存储模式/失效未参与")).toBeTruthy();
  });

  it("分区项收藏失败时，混选只报告实际成功和失败的数量", async () => {
    const groups = [groupRow("work", "工作资料", 2)];
    const global = row("saved", { group_id: "work" });
    const pageOnly = row("removed", { group_id: "work" });
    api.shelfGroups.mockResolvedValue(groups);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      const items = query.group_id === "work" ? [global, pageOnly] : query.group_id === "all" ? [global] : [];
      return { items, total: items.length };
    });
    let rejectPage!: (error: Error) => void;
    const pendingPage = new Promise<ShelfItem>((_, reject) => { rejectPage = reject; });
    api.shelfUpdate.mockImplementation(async (id: string) =>
      id === pageOnly.id ? pendingPage : { ...global, favorite: true },
    );
    useShelfStore.setState({ groups, items: [global], total: 1 });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    fireEvent.click(await screen.findByRole("button", { name: "条目 removed" }), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "条目 saved" }), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "收藏所选" }));

    await waitFor(() => expect(useShelfStore.getState().items[0]?.favorite).toBe(true));
    expect(api.shelfUpdate).toHaveBeenCalledWith("removed", { favorite: true });
    expect(useUiStore.getState().toasts.some((toast) => toast.message === "已收藏所选")).toBe(false);
    await act(async () => rejectPage(new Error("条目已被删除")));
    await waitFor(() => expect(useUiStore.getState().toast).toMatchObject({
      message: "已更新 1 项，1 项失败",
      kind: "warning",
    }));
  });

  it("「加载更多/查看全部」只在展开时出现，折叠后不保留", async () => {
    const toggle = await renderBoard({ fileCount: 5, pageItems: 2, pageTotal: 5 });
    await waitFor(() =>
      expect(api.shelfList.mock.calls.some(([q]) => q?.group_id === "work")).toBe(true),
    );
    expect(await screen.findByRole("button", { name: "加载更多" })).toBeTruthy();

    fireEvent.click(toggle);
    await screen.findByRole("button", { name: /工作资料/ });
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看全部" })).toBeNull();
  });

  it.each(["work", "none"])("分区 %s 刷新后忽略旧下一页", async (groupId) => {
    const group = groupRow("work", "工作资料", 4);
    api.shelfGroups.mockResolvedValue([group]);
    const ungrouped = { total: 4, file_count: 4, folder_count: 0 };
    api.shelfUngroupedStats.mockResolvedValue(groupId === "none" ? ungrouped : null);
    const original = row("old-first", { group_id: groupId === "work" ? "work" : null });
    const fresh = row("fresh-first", { group_id: groupId === "work" ? "work" : null });
    const stale = row("stale-deleted", { group_id: groupId === "work" ? "work" : null });
    let refreshed = false;
    let completeOld!: (result: { items: ShelfItem[]; total: number }) => void;
    const oldRequest = new Promise<{ items: ShelfItem[]; total: number }>((resolve) => {
      completeOld = resolve;
    });
    api.shelfList.mockImplementation(async (query: { group_id?: string; offset?: number }) => {
      if (query.group_id !== groupId) return { items: [], total: 0 };
      if (query.offset) return oldRequest;
      return { items: refreshed ? [fresh] : [original], total: 4 };
    });
    useShelfStore.setState({ groups: [group], ungrouped: groupId === "none" ? ungrouped : null });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);
    await screen.findByRole("button", { name: "条目 old-first" });
    fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(api.shelfList.mock.calls.some(([q]) => q.group_id === groupId && q.offset === 1)).toBe(true));

    refreshed = true;
    act(() => { useShelfStore.setState({ items: [fresh] }); });
    await screen.findByRole("button", { name: "条目 fresh-first" });
    await act(async () => { completeOld({ items: [stale], total: 4 }); });

    expect(screen.queryByRole("button", { name: "条目 stale-deleted" })).toBeNull();
    expect(screen.getByRole("button", { name: "加载更多" })).toBeTruthy();
  });


  it("折叠不加载分区内容；重新展开才发起该分区查询", async () => {
    const toggle = await renderBoard({ fileCount: 3, pageItems: 0, pageTotal: 3 });

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.hasAttribute("hidden")).toBe(
        true,
      ),
    );
    const collapsedCalls = api.shelfList.mock.calls.filter(([q]) => q?.group_id === "work").length;

    fireEvent.click(await screen.findByRole("button", { name: /工作资料/ }));
    await waitFor(() =>
      expect(api.shelfList.mock.calls.filter(([q]) => q?.group_id === "work")).toHaveLength(
        collapsedCalls + 1,
      ),
    );
  });

  it("折叠保留缓存，展开按已加载条数刷新而不是回到第一页", async () => {
    const toggle = await renderBoard({ fileCount: 5, pageItems: 3, pageTotal: 5 });
    await waitFor(() => expect(screen.getByText(/条目 w0/)).toBeTruthy());

    fireEvent.click(toggle);
    const collapsed = await screen.findByRole("button", { name: /工作资料/ });
    await waitFor(() => expect(collapsed.getAttribute("aria-expanded")).toBe("false"));
    fireEvent.click(collapsed);

    await waitFor(() => {
      const last = api.shelfList.mock.calls.filter(([q]) => q?.group_id === "work").at(-1);
      // 已加载 3 条 → 展开按 3 条刷新，保持深度；不得重置成 100 条首屏。
      expect(last?.[0]?.limit).toBe(3);
    });
  });

  it("未分组虚拟分区也有完整标题与折叠能力", async () => {
    api.shelfGroups.mockResolvedValue([groupRow("shelf-default", "默认暂存", 1)]);
    api.shelfUngroupedStats.mockResolvedValue({ total: 2, file_count: 2, folder_count: 0 });
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      if (query?.group_id === "none") return { items: [], total: 0 };
      return { items: [], total: 0 };
    });
    useShelfStore.setState({
      groups: [groupRow("shelf-default", "默认暂存", 1)],
      ungrouped: { total: 2, file_count: 2, folder_count: 0 },
      filter: { search: "", kind: "all", group_id: "all", favorite_only: false },
    });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);

    const toggle = await screen.findByRole("button", { name: /未分组/ });
    const contentId = toggle.getAttribute("aria-controls");
    expect(contentId).toBeTruthy();
    expect(document.getElementById(contentId!)).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(toggle);
    expect((await screen.findByRole("button", { name: /未分组/ })).getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(document.getElementById(contentId!)?.hasAttribute("hidden")).toBe(true);
  });

  it("分区空态：图标 + 状态标题 + 操作说明，且投放命中节点仍挂在分区容器", async () => {
    await renderBoard({ fileCount: 0 });
    await waitFor(() => expect(document.querySelector(".shelf-group-empty")).toBeTruthy());

    const empty = document.querySelector(".shelf-group-empty") as HTMLElement;
    expect(empty.querySelector(".shelf-group-empty-icon svg")).toBeTruthy();
    expect(empty.querySelector(".shelf-group-empty-title")?.textContent).toBe(
      "这个分区还没有内容",
    );
    expect(empty.querySelector(".shelf-group-empty-hint")?.textContent).toContain(
      "按住 Alt 拖动卡片",
    );
    // 分区投放命中区域（data-shelf-group-id）不能被空态替换或挪走。
    expect(empty.closest('[data-shelf-group-id="work"]')).toBeTruthy();
  });

  it("分区读取失败：保留真实错误信息，不伪装成空分区", async () => {
    const group = groupRow("work", "工作资料", 1);
    api.shelfGroups.mockResolvedValue([group]);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      if (query?.group_id === "work") throw new Error("分区 IPC 读取失败");
      return { items: [], total: 0 };
    });
    useShelfStore.setState({
      groups: [group],
      filter: { search: "", kind: "all", group_id: "all", favorite_only: false },
    });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);

    await waitFor(() =>
      expect(document.querySelector(".shelf-group-empty.is-error")?.textContent).toContain(
        "分区 IPC 读取失败",
      ),
    );
    expect(document.querySelector(".shelf-group-empty.is-error")?.getAttribute("role")).toBe(
      "alert",
    );
  });

  it("分区加载中：给出明确状态语义，不与空分区混淆", async () => {
    const group = groupRow("work", "工作资料", 2);
    api.shelfGroups.mockResolvedValue([group]);
    api.shelfList.mockImplementation(async (query: { group_id?: string }) => {
      if (query?.group_id === "work") return new Promise(() => {});
      return { items: [], total: 0 };
    });
    useShelfStore.setState({
      groups: [group],
      filter: { search: "", kind: "all", group_id: "all", favorite_only: false },
    });
    render(<ShelfWorkspace active dependencies={shelfDependencies} />);

    await waitFor(() =>
      expect(document.querySelector(".shelf-group-empty.is-loading")?.textContent).toContain(
        "正在读取此分区",
      ),
    );
    expect(document.querySelector(".shelf-group-empty.is-loading")?.getAttribute("role")).toBe(
      "status",
    );
  });
});
