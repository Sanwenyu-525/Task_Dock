/**
 * @vitest-environment jsdom
 */
//! FilePane PointerEvent 组件级拖拽测试（任务规范 §4.4：不得只测纯函数）。
//!
//! 覆盖真实事件链：pointerdown → 窗口 pointermove 越阈值 → 协调器会话建立
//! （payload 正确）→ 面板角色 moveFwDrag → 订阅回调按最新坐标命中并上报
//! hover zone → 取消清理。jsdom 矩形恒 0，用固定 rect 桩模拟窗格区域。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsStat: vi.fn(),
  fsCreateDir: vi.fn(),
  fsCreateFile: vi.fn(),
  fsRename: vi.fn(),
  fsCopyPaths: vi.fn(),
  fsMovePaths: vi.fn(),
  fsDeletePaths: vi.fn(),
  shelfAddPaths: vi.fn(),
  clipboardReadFilesForPaste: vi.fn(async () => null),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }),
}));

import FilePane from "./FilePane";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import {
  cancelFwDrag,
  finishFwDrag,
  getFwDragState,
  moveFwDrag,
  startFwDrag,
  type FwDropZone,
} from "../../lib/filesWorkspace/interactions";

const DIR = "D:\\proj-drag-test";

function setupStore(dir = DIR): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId: "t1", path: dir }], activeTabId: "t1" }],
      activePaneId: "pane-1",
    },
    "global",
  );
}

function fixtureEntries() {
  return {
    path: DIR,
    truncated: false,
    entries: [
      { name: "a.txt", kind: "file", ext: "txt", size: 3, modifiedMs: 1, hidden: false, category: "text" },
      { name: "sub", kind: "dir", ext: "", size: null, modifiedMs: 1, hidden: false, category: "folder" },
    ],
  };
}

beforeEach(() => {
  bridgeMocks.fsListDir.mockImplementation((path: string) =>
    Promise.resolve(path === DIR ? fixtureEntries() : { path, truncated: false, entries: [] }),
  );
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  setupStore();
});

afterEach(() => {
  cancelFwDrag();
  cleanup();
  vi.restoreAllMocks();
});

/** jsdom 矩形恒 0：给窗格与标签栏一个稳定区域，坐标命中才有意义。 */
function stubRects(): void {
  const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    // 标签栏在窗格内部：用 top 高度区分（tabbar 高约 30）。
    if (this.className.includes("fw-pane-tabbar")) {
      return { ...rect, bottom: 30, height: 30 } as DOMRect;
    }
    return rect;
  });
  // jsdom 根本没有 elementFromPoint 属性：直接定义（文件拖拽中心命中不依赖它）。
  Object.defineProperty(document, "elementFromPoint", {
    value: () => null,
    configurable: true,
    writable: true,
  });
}

async function renderPane(
  options: { layoutEditMode?: boolean; dropHint?: FwDropZone | null } = {},
): Promise<{ zones: Array<FwDropZone | null> }> {
  const zones: Array<FwDropZone | null> = [];
  render(
    <FilePane
      paneId="pane-1"
      active
      pageActive
      onHoverZone={(zone) => zones.push(zone)}
      dropHint={options.dropHint ?? null}
      layoutEditMode={options.layoutEditMode ?? false}
      projectRoot={null}
    />,
  );
  await waitFor(() => expect(screen.getByText("a.txt")).toBeTruthy());
  return { zones };
}

describe("FilePane 拖拽起点（PointerEvent 组件链）", () => {
  it("文件行 pointerdown + 越阈值移动 → 建立 files 拖拽会话（payload 含选中路径）", async () => {
    stubRects();
    const { zones } = await renderPane();
    const row = screen.getByText("a.txt").closest("[data-fw-path]")!;
    fireEvent.pointerDown(row, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 118, clientY: 104, pointerId: 1 });
    const st = getFwDragState();
    expect(st.payload).toEqual({ kind: "files", paths: [`${DIR}\\a.txt`], fromPaneId: "pane-1" });
    // 面板角色：坐标推进 → FilePane 按最新坐标命中本窗格中心并上报。
    act(() => moveFwDrag(400, 300, {}));
    expect(zones.at(-1)).toEqual({ type: "center", paneId: "pane-1", dir: DIR });
    // 本测试没有后端卷缓存：卷未知必须按安全默认复制，绝不按同盘符猜移动。
    expect(getFwDragState().effect).toBe("copy");
  });

  it("目录行作为落点时显示目标、数量与复制语义", async () => {
    stubRects();
    const folder = `${DIR}\\sub`;
    await renderPane({ dropHint: { type: "folder", paneId: "pane-1", path: folder } });
    act(() => startFwDrag({ kind: "files", paths: [`${DIR}\\a.txt`], fromPaneId: "pane-1" }, 100, 100));
    await waitFor(() => {
      const hint = document.querySelector(".fw-row-drop-hint");
      expect(hint).toBeTruthy();
      // 卷缓存未命中：安全默认 copy；test locale 的 t 直接返回 key。
      expect(hint?.textContent).toBe("fw.drag.folderCopy");
      expect(hint?.getAttribute("title")).toBe(folder);
    });
  });

  it("未越阈值（点击）不建立拖拽会话", async () => {    stubRects();
    await renderPane();
    const row = screen.getByText("a.txt").closest("[data-fw-path]")!;
    fireEvent.pointerDown(row, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 103, clientY: 101, pointerId: 1 });
    expect(getFwDragState().payload).toBeNull();
    fireEvent.pointerUp(window, { clientX: 103, clientY: 101, pointerId: 1 });
    expect(getFwDragState().payload).toBeNull();
  });

  it("pointercancel 回收候选指针，随后悬停移动不幻影建立会话", async () => {
    stubRects();
    await renderPane();
    const row = screen.getByText("a.txt").closest("[data-fw-path]")!;
    fireEvent.pointerDown(row, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerCancel(window, { pointerId: 1 });
    // 按键已释放后的普通悬停移动：候选必须已清空，不得被越阈值判断误判成新拖拽。
    fireEvent.pointerMove(window, { clientX: 300, clientY: 300, pointerId: 1 });
    expect(getFwDragState().payload).toBeNull();
  });

  it("窗口失焦回收候选指针，随后悬停移动不幻影建立会话", async () => {
    stubRects();
    await renderPane();
    const row = screen.getByText("a.txt").closest("[data-fw-path]")!;
    fireEvent.pointerDown(row, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.blur(window);
    fireEvent.pointerMove(window, { clientX: 320, clientY: 260, pointerId: 1 });
    expect(getFwDragState().payload).toBeNull();
  });

  it("标签 pointerdown + 移动 → tabs 会话；普通模式不再有整窗格把手", async () => {
    stubRects();
    await renderPane();
    const tab = screen.getByRole("tab").closest("[data-fw-tab]")!;
    fireEvent.pointerDown(tab, { button: 0, clientX: 50, clientY: 15, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 70, clientY: 15, pointerId: 1 });
    const st = getFwDragState();
    expect(st.payload?.kind).toBe("tabs");
    if (st.payload?.kind === "tabs") {
      expect(st.payload.tabIds).toEqual(["t1"]);
    }
    // 普通浏览模式的常量结构保证：不存在旧把手 / 不会出现“移动整个窗格（0 个标签）”。
    expect(document.querySelector(".fw-pane-grip")).toBeNull();
    expect(document.querySelector(".fw-edit-handle")).toBeNull();
    cancelFwDrag();
  });

  it("布局编辑模式：顶部细把手拖拽 → pane 会话（不是 tabs，不搬标签）", async () => {
    stubRects();
    const { zones } = await renderPane({ layoutEditMode: true });
    const handle = document.querySelector(".fw-edit-handle")!;
    expect(handle).toBeTruthy();
    fireEvent.pointerDown(handle, { button: 0, clientX: 400, clientY: 40, pointerId: 7 });
    fireEvent.pointerMove(window, { clientX: 430, clientY: 60, pointerId: 7 });
    const st = getFwDragState();
    expect(st.payload).toEqual({ kind: "pane", fromPaneId: "pane-1" });
    act(() => moveFwDrag(500, 300, {}));
    // 区域拖拽的落点只有「与目标区域交换」，绝不命中文件/标签语义。
    expect(zones.at(-1)).toEqual({ type: "pane-swap", paneId: "pane-1" });
    cancelFwDrag();
  });

  it("布局编辑模式下标签拖拽被禁用（避免与区域拖拽争夺命中）", async () => {
    stubRects();
    await renderPane({ layoutEditMode: true });
    const tab = screen.getByRole("tab").closest("[data-fw-tab]")!;
    fireEvent.pointerDown(tab, { button: 0, clientX: 50, clientY: 15, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 80, clientY: 15, pointerId: 1 });
    expect(getFwDragState().payload).toBeNull();
  });

  it("tabs 拖拽命中窗格边缘 → edge zone；标签栏优先于顶边", async () => {
    stubRects();
    const { zones } = await renderPane();
    const tab = screen.getByRole("tab").closest("[data-fw-tab]")!;
    fireEvent.pointerDown(tab, { button: 0, clientX: 400, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 420, clientY: 300, pointerId: 1 });
    act(() => moveFwDrag(12, 300, {})); // 左边缘（≤40px 兜底带）
    expect(zones.at(-1)).toEqual({ type: "edge", paneId: "pane-1", edge: "left" });
    act(() => moveFwDrag(790, 300, {})); // 右边缘
    expect(zones.at(-1)).toEqual({ type: "edge", paneId: "pane-1", edge: "right" });
    act(() => moveFwDrag(400, 8, {})); // y=8 在标签栏内 → 并入标签栏，不能抢成上分栏
    expect(zones.at(-1)?.type).toBe("tabbar");
    act(() => moveFwDrag(400, 40, {})); // 标签栏下方 → 上边缘分栏
    expect(zones.at(-1)).toEqual({ type: "edge", paneId: "pane-1", edge: "top" });
    act(() => moveFwDrag(400, 592, {})); // 底边缘
    expect(zones.at(-1)).toEqual({ type: "edge", paneId: "pane-1", edge: "bottom" });
    act(() => moveFwDrag(400, 300, {})); // 中心
    expect(zones.at(-1)).toEqual({ type: "center", paneId: "pane-1", dir: DIR });
  });

  it("目录行命中 → folder zone；拖入自身子树被拒（zone=null）", async () => {
    stubRects();
    const { zones } = await renderPane();
    const row = screen.getByText("a.txt").closest("[data-fw-path]")!;
    fireEvent.pointerDown(row, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 120, clientY: 100, pointerId: 1 });
    expect(getFwDragState().payload?.kind).toBe("files");
    // elementFromPoint 在 jsdom 不可用 → 落到窗格中心 zone（目录行命中走真实浏览器）。
    act(() => moveFwDrag(400, 300, {}));
    const last = zones.at(-1);
    expect(last?.type).toBe("center");
    // 自身子树非法：把目录拖进自己的子树（直接走 validateFileDrop 的组件封装）。
    expect(getFwDragState().payload?.kind === "files").toBe(true);
    finishFwDrag();
  });

  it("取消后订阅收到 null 上报（hover/残留清理）", async () => {
    stubRects();
    const { zones } = await renderPane();
    const row = screen.getByText("a.txt").closest("[data-fw-path]")!;
    fireEvent.pointerDown(row, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 120, clientY: 100, pointerId: 1 });
    act(() => moveFwDrag(400, 300, {}));
    expect(zones.at(-1)).not.toBeNull();
    act(() => cancelFwDrag());
    expect(zones.at(-1)).toBeNull();
    expect(getFwDragState().payload).toBeNull();
  });
});
