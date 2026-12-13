/**
 * @vitest-environment jsdom
 *
 * FilePane 选择交互回归：焦点与选中分离、键盘范围选择、多选拖拽保持整组。
 * 这些断言直接读 Store 与真实 DOM 类，不依赖 FileList 的布局尺寸。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { FileEditorRequest } from "./editor/FileEditorDialog";
import { Dialog } from "../ui/Dialog";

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
const openEditor = vi.hoisted(() => vi.fn((_props: { request: FileEditorRequest }) => null));
vi.mock("./editor/FileEditorDialog", () => ({ default: openEditor }));
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }),
}));

import FilePane from "./FilePane";
import { __resetDirCacheForTests } from "../../lib/filesWorkspace/dirCache";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import {
  cancelFwDrag,
  clearFwClipboard,
  getFwClipboard,
  getFwDragState,
  setFwClipboard,
  useFwClipboard,
} from "../../lib/filesWorkspace/interactions";

const DIR = "D:\\selection-lab";

function fixtureEntries(count = 10) {
  return {
    path: DIR,
    truncated: false,
    entries: Array.from({ length: count }, (_, index) => ({
      name: `file-${String(index).padStart(2, "0")}.txt`,
      kind: "file",
      ext: "txt",
      size: index,
      modifiedMs: 1,
      hidden: false,
      category: "text",
    })),
  };
}

function setupStore(): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId: "t1", path: DIR }], activeTabId: "t1" }],
      activePaneId: "pane-1",
    },
    "global",
  );
}

beforeEach(() => {
  __resetDirCacheForTests();
  bridgeMocks.fsListDir.mockResolvedValue(fixtureEntries());
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridgeMocks.fsOpen.mockResolvedValue(undefined);
  clearFwClipboard();
  setupStore();
});

afterEach(() => {
  cancelFwDrag();
  clearFwClipboard();
  cleanup();
  vi.clearAllMocks();
});

async function renderPane(options?: { inspector?: boolean }): Promise<void> {
  render(
    <FilePane
      paneId="pane-1"
      active
      pageActive
      dropHint={null}
      layoutEditMode={false}
      projectRoot={null}
      onHoverZone={() => {}}
      renderInspector={options?.inspector ? () => <div data-testid="stub-inspector" /> : undefined}
    />,
  );
  await waitFor(() => expect(screen.getByText("file-00.txt")).toBeTruthy());
}

function clickRow(name: string, ctrlKey = false): void {
  const row = screen.getByText(name).closest<HTMLElement>("[data-fw-path]")!;
  fireEvent.pointerDown(row, {
    button: 0,
    clientX: 100,
    clientY: 100,
    pointerId: 1,
    ctrlKey,
  });
  fireEvent.pointerUp(window, { pointerId: 1 });
}

function selectionPaths(): string[] {
  return useFilesWorkspaceStore.getState().selection["pane-1"]?.paths ?? [];
}

describe("FilePane 键盘焦点与选择", () => {
  it("文件对话框打开时，底层列表让出方向键和 Enter 并保留选区", async () => {
    await renderPane();
    clickRow("file-01.txt");
    const before = selectionPaths();
    const dialog = render(<Dialog open title="查看文件" onClose={vi.fn()} />);
    const panel = screen.getByRole("dialog", { name: "查看文件" });
    expect(fireEvent.keyDown(panel, { key: "ArrowRight" })).toBe(true);
    expect(fireEvent.keyDown(panel, { key: "Enter" })).toBe(true);
    expect(selectionPaths()).toEqual(before);
    dialog.unmount();
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(selectionPaths()).toEqual([`${DIR}\\file-02.txt`]);
  });

  it("方向键移动焦点并单选；Ctrl+方向只移动焦点不改变选中集合", async () => {
    await renderPane();
    fireEvent.pointerDown(screen.getByText("file-00.txt").closest("[data-fw-path]")!, {
      button: 0,
      clientX: 100,
      clientY: 100,
      pointerId: 1,
    });
    fireEvent.pointerUp(window, { pointerId: 1 });
    expect(selectionPaths()).toEqual([`${DIR}\\file-00.txt`]);

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() => expect(selectionPaths()).toEqual([`${DIR}\\file-01.txt`]));

    // 底部摘要也显示名称，取真正的列表行。
    const activeRow = screen
      .getAllByText("file-01.txt")
      .find((node) => node.closest("[data-fw-path]"))!
      .closest("[data-fw-path]")!;
    fireEvent.keyDown(window, { key: "ArrowDown", ctrlKey: true });
    await waitFor(() => expect(selectionPaths()).toEqual([`${DIR}\\file-01.txt`]));
    const focusedRow = screen.getByText("file-02.txt").closest("[data-fw-path]")!;
    expect(focusedRow.className).toContain("is-active");
    expect(activeRow.className).not.toContain("is-active");
  });

  it("Shift+方向从锚点扩展选择，焦点行保持独立 active", async () => {
    await renderPane();
    const row0 = screen.getByText("file-00.txt").closest("[data-fw-path]")!;
    fireEvent.pointerDown(row0, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    fireEvent.keyDown(window, { key: "ArrowDown", shiftKey: true });
    await waitFor(() =>
      expect(selectionPaths()).toEqual([`${DIR}\\file-00.txt`, `${DIR}\\file-01.txt`]),
    );
    const row1 = screen.getByText("file-01.txt").closest("[data-fw-path]")!;
    expect(row1.className).toContain("is-active");
    expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.anchor).toBe(
      `${DIR}\\file-00.txt`,
    );
  });

  it("清空选择后同步退出键盘 roving focus，不留像已选中的焦点轮廓", async () => {
    await renderPane();
    const row = screen.getByText("file-00.txt").closest<HTMLElement>("[data-fw-path]")!;
    clickRow("file-00.txt");
    await waitFor(() => expect(row.className).toContain("is-active"));

    // 面板级 Escape 负责清空选区，FilePane 负责把 roving focus 一起收掉。
    act(() => useFilesWorkspaceStore.getState().clearSelection("pane-1"));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(row.className).not.toContain("is-active"));
  });

  it("单选变化时把目标滚回最近可视区", async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scroll,
    });
    try {
      await renderPane();
      clickRow("file-00.txt");
      await waitFor(() => expect(scroll).toHaveBeenCalled());
      expect(scroll).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
      else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("Enter 打开焦点文件，而不是仅打开唯一选中项", async () => {
    await renderPane();
    fireEvent.pointerDown(screen.getByText("file-00.txt").closest("[data-fw-path]")!, {
      button: 0,
      clientX: 100,
      clientY: 100,
      pointerId: 1,
    });
    fireEvent.pointerUp(window, { pointerId: 1 });
    fireEvent.keyDown(window, { key: "ArrowDown", ctrlKey: true });
    await waitFor(() =>
      expect(screen.getByText("file-01.txt").closest("[data-fw-path]")!.className).toContain(
        "is-active",
      ),
    );
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(bridgeMocks.fsOpen).toHaveBeenCalledWith(`${DIR}\\file-01.txt`));
  });

  it("检查器打开时也可从选区编辑；旧 DOC 交给默认程序，多选隐藏入口", async () => {
    const listing = fixtureEntries();
    listing.entries.push({ ...listing.entries[0], name: "实习日记.DOC", ext: "doc", category: "doc" });
    bridgeMocks.fsListDir.mockResolvedValue(listing);
    await renderPane({ inspector: true });
    clickRow("实习日记.DOC");
    fireEvent.click(await screen.findByRole("button", { name: "fw.action.editExternal" }));
    expect(bridgeMocks.fsOpen).toHaveBeenCalledWith(`${DIR}\\实习日记.DOC`);
    expect(screen.queryByRole("dialog")).toBeNull();
    clickRow("file-00.txt", true);
    expect(screen.queryByRole("button", { name: "fw.action.editExternal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "fw.action.edit" })).toBeNull();
  });

  it("从列表中间编辑时，按当前显示顺序传入可在窗口内编辑的文件", async () => {
    const listing = fixtureEntries(2);
    const item = listing.entries[0];
    listing.entries.unshift(
      { ...item, name: "file-zz.docx", ext: "docx" },
      { ...item, name: "file-aa.png", ext: "png" },
      { ...item, name: "file-old.doc", ext: "doc" },
      { ...item, name: "file-folder.txt", kind: "dir" },
      { ...item, name: "file-link.txt", kind: "link" },
      { ...item, name: "other.md", ext: "md" },
    );
    bridgeMocks.fsListDir.mockResolvedValue(listing);
    await renderPane();
    act(() => useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { search: "file-" }));
    await waitFor(() => expect(screen.queryByText("other.md")).toBeNull());
    clickRow("file-01.txt");
    fireEvent.click(await screen.findByRole("button", { name: "fw.action.edit" }));
    expect(openEditor.mock.lastCall?.[0].request).toMatchObject({
      path: `${DIR}\\file-01.txt`,
      files: [
        { path: `${DIR}\\file-00.txt`, kind: "text" },
        { path: `${DIR}\\file-01.txt`, kind: "text" },
        { path: `${DIR}\\file-zz.docx`, kind: "docx" },
      ],
    });
    expect(bridgeMocks.fsOpen).not.toHaveBeenCalled();
  });

  it("无选中不渲染操作条；选中后操作条是 pane-body 与 footer 之间的真实布局行", async () => {
    await renderPane();
    expect(document.querySelector(".fw-selection-bar")).toBeNull();

    clickRow("file-00.txt");
    await waitFor(() => expect(selectionPaths()).toHaveLength(1));

    const bar = document.querySelector<HTMLElement>(".fw-selection-bar");
    const body = document.querySelector<HTMLElement>(".fw-pane-body");
    const footer = document.querySelector<HTMLElement>(".fw-pane-footer");
    expect(bar).toBeTruthy();
    expect(body?.nextElementSibling).toBe(bar);
    expect(bar?.nextElementSibling).toBe(footer);
    expect(bar!.querySelector("button")).toBeTruthy();
  });

  it("单选 + 检查器开启：操作条不重复检查器的打开/定位/复制路径", async () => {
    await renderPane({ inspector: true });
    clickRow("file-00.txt");
    await waitFor(() => expect(selectionPaths()).toHaveLength(1));

    const bar = document.querySelector<HTMLElement>(".fw-selection-bar")!;
    expect(bar.querySelector(".fw-selection-count")?.textContent).toContain("fw.status.selected");
    for (const action of ["open", "preview", "reveal", "copyPath", "toShelf"]) {
      expect(bar.querySelector(`button[aria-label="fw.action.${action}"]`)).toBeNull();
    }
    expect(bar.querySelector('button[aria-label="fw.action.more"]')).toBeTruthy();
    expect(bar.querySelector('button[aria-label="fw.action.clearSelection"]')).toBeTruthy();
    // 检查器已由外层渲染，操作条不能把列表再挤出第二套同功能入口。
    expect(bar.querySelector('[data-testid="stub-inspector"]')).toBeNull();
    expect(screen.getByTestId("stub-inspector")).toBeTruthy();
  });

  it("单选 + 检查器关闭：操作条提供打开/预览/定位/复制路径/加入暂存架", async () => {
    await renderPane();
    clickRow("file-00.txt");
    await waitFor(() => expect(selectionPaths()).toHaveLength(1));

    const bar = document.querySelector<HTMLElement>(".fw-selection-bar")!;
    for (const action of ["open", "preview", "reveal", "copyPath", "toShelf", "more"]) {
      expect(bar.querySelector(`button[aria-label="fw.action.${action}"]`)).toBeTruthy();
    }
  });

  it("多选：操作条展示已有实现的批量动作，不混入单文件打开类操作", async () => {
    await renderPane();
    clickRow("file-00.txt");
    clickRow("file-01.txt", true);
    await waitFor(() => expect(selectionPaths()).toHaveLength(2));

    const bar = document.querySelector<HTMLElement>(".fw-selection-bar")!;
    for (const action of ["copy", "cut", "delete", "batchRename", "toShelf", "more"]) {
      expect(bar.querySelector(`button[aria-label="fw.action.${action}"]`)).toBeTruthy();
    }
    for (const action of ["open", "preview", "reveal"]) {
      expect(bar.querySelector(`button[aria-label="fw.action.${action}"]`)).toBeNull();
    }
    // 单窗格没有可靠的跨窗格目标，不渲染“移动到”。
    expect(bar.querySelector('button[aria-label="fw.action.moveTo"]')).toBeNull();
    // 数量只在操作条出现一次；底部摘要保留文件/目录与大小，不重复“已选 N 项”。
    expect(document.querySelector(".fw-details-summary .fw-details-name")).toBeNull();
    expect(document.querySelector(".fw-details-summary")?.textContent).toContain("fw.details.breakdown");
  });

  it("输入框内方向键不被文件选择消费", async () => {
    await renderPane();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectionPaths()).toEqual([]);
    input.remove();
  });
});

describe("右键保留多选 / 未选项调整选择", () => {
  it("右键已选项保留整组；右键未选项替换为该项", async () => {
    await renderPane();
    const rows = ["file-00.txt", "file-01.txt", "file-02.txt"].map(
      (name) => screen.getByText(name).closest("[data-fw-path]")!,
    );
    fireEvent.pointerDown(rows[0], { button: 0, clientX: 100, clientY: 90, pointerId: 1 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    for (let i = 1; i < 3; i += 1) {
      fireEvent.pointerDown(rows[i], {
        button: 0,
        clientX: 100,
        clientY: 90 + i * 20,
        pointerId: 1,
        ctrlKey: true,
      });
      fireEvent.pointerUp(window, { pointerId: 1 });
    }
    await waitFor(() => expect(selectionPaths()).toHaveLength(3));

    fireEvent.contextMenu(rows[1], { clientX: 100, clientY: 110 });
    expect(selectionPaths()).toHaveLength(3);
    const unselected = screen.getByText("file-04.txt").closest("[data-fw-path]")!;
    fireEvent.contextMenu(unselected, { clientX: 100, clientY: 150 });
    await waitFor(() => expect(selectionPaths()).toEqual([`${DIR}\\file-04.txt`]));
  });
});

describe("框选后多选拖拽保持整组", () => {
  it("普通单击多选中的一项，按下保留整组，松开仅选中点击项并更新锚点", async () => {
    await renderPane();
    clickRow("file-00.txt");
    clickRow("file-01.txt", true);
    clickRow("file-02.txt", true);
    const path = `${DIR}\\file-01.txt`;
    const row = screen.getByRole("option", { name: /file-01\.txt/ });
    fireEvent.pointerDown(row, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    expect(selectionPaths()).toHaveLength(3);
    fireEvent.pointerUp(row, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    expect(useFilesWorkspaceStore.getState().selection["pane-1"]).toEqual({ paths: [path], anchor: path });
    expect(screen.getAllByRole("option", { selected: true })).toEqual([row]);
    fireEvent.pointerDown(row, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(row, { button: 0, pointerId: 1 });
    expect(selectionPaths()).toEqual([path]);
  });

  it("中断单击保留多选，Ctrl 单击已选项只移除该项", async () => {
    await renderPane();
    clickRow("file-00.txt");
    clickRow("file-01.txt", true);
    clickRow("file-02.txt", true);
    const row = screen.getByRole("option", { name: /file-01\.txt/ });
    const pointer = { button: 0, pointerId: 1, clientX: 100, clientY: 100 };
    fireEvent.pointerDown(row, pointer);
    fireEvent.pointerCancel(window, pointer);
    fireEvent.pointerUp(window, pointer);
    expect(selectionPaths()).toHaveLength(3);
    fireEvent.pointerDown(row, { ...pointer, ctrlKey: true });
    fireEvent.pointerUp(row, { ...pointer, ctrlKey: true });
    expect(selectionPaths()).toEqual([`${DIR}\\file-00.txt`, `${DIR}\\file-02.txt`]);
  });

  it("Escape 取消框选时恢复按下前选择集合", async () => {
    await renderPane();
    const row0 = screen.getByText("file-00.txt").closest("[data-fw-path]")!;
    fireEvent.pointerDown(row0, { button: 0, clientX: 100, clientY: 90, pointerId: 1 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    expect(selectionPaths()).toEqual([`${DIR}\\file-00.txt`]);

    const body = document.querySelector<HTMLElement>(".fw-body")!;
    Object.defineProperty(body, "clientWidth", { value: 600, configurable: true });
    Object.defineProperty(body, "clientHeight", { value: 360, configurable: true });
    body.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 600, bottom: 360, width: 600, height: 360, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    fireEvent.pointerDown(body, { button: 0, clientX: 10, clientY: 56, pointerId: 7 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 118, pointerId: 7 });
    await waitFor(() => expect(selectionPaths()).toHaveLength(3));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(selectionPaths()).toEqual([`${DIR}\\file-00.txt`]));
  });

  it("矩形框选三行后从已选项拖动，payload 保持三条路径", async () => {
    await renderPane();
    const body = document.querySelector<HTMLElement>(".fw-body")!;
    Object.defineProperty(body, "clientWidth", { value: 600, configurable: true });
    Object.defineProperty(body, "clientHeight", { value: 360, configurable: true });
    body.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 600, bottom: 360, width: 600, height: 360, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    // 表头 26px 之下：屏幕 y=56..118 对应内容 y=30..92，覆盖第 1/2/3 行。
    fireEvent.pointerDown(body, { button: 0, clientX: 10, clientY: 56, pointerId: 7 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 118, pointerId: 7 });
    await waitFor(() => expect(selectionPaths()).toHaveLength(3));
    fireEvent.pointerUp(window, { clientX: 300, clientY: 118, pointerId: 7 });
    expect(bridgeMocks.fsCopyPaths).not.toHaveBeenCalled();
    expect(bridgeMocks.fsMovePaths).not.toHaveBeenCalled();
    expect(bridgeMocks.fsDeletePaths).not.toHaveBeenCalled();

    const row1 = screen.getByText("file-01.txt").closest("[data-fw-path]")!;
    fireEvent.pointerDown(row1, { button: 0, clientX: 100, clientY: 110, pointerId: 8 });
    fireEvent.pointerMove(window, { clientX: 118, clientY: 130, pointerId: 8 });
    await waitFor(() => expect(getFwDragState().payload?.kind).toBe("files"));
    expect(getFwDragState().payload).toEqual({
      kind: "files",
      paths: [`${DIR}\\file-01.txt`, `${DIR}\\file-02.txt`, `${DIR}\\file-03.txt`],
      fromPaneId: "pane-1",
    });
    act(() => cancelFwDrag());
    fireEvent.pointerUp(window, { pointerId: 8 });
  });

  it("三个文件选中后从其中一项拖动，payload 仍是三条路径", async () => {
    await renderPane();
    const rows = ["file-00.txt", "file-01.txt", "file-02.txt"].map(
      (name) => screen.getByText(name).closest("[data-fw-path]")!,
    );
    fireEvent.pointerDown(rows[0], { button: 0, clientX: 100, clientY: 90, pointerId: 1 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    fireEvent.pointerDown(rows[1], {
      button: 0,
      clientX: 100,
      clientY: 110,
      pointerId: 1,
      ctrlKey: true,
    });
    fireEvent.pointerUp(window, { pointerId: 1 });
    fireEvent.pointerDown(rows[2], {
      button: 0,
      clientX: 100,
      clientY: 130,
      pointerId: 1,
      ctrlKey: true,
    });
    fireEvent.pointerUp(window, { pointerId: 1 });
    await waitFor(() => expect(selectionPaths()).toHaveLength(3));

    fireEvent.pointerDown(rows[1], { button: 0, clientX: 100, clientY: 110, pointerId: 2 });
    fireEvent.pointerMove(window, { clientX: 118, clientY: 130, pointerId: 2 });
    await waitFor(() => expect(getFwDragState().payload?.kind).toBe("files"));
    const payload = getFwDragState().payload;
    expect(payload).toEqual({
      kind: "files",
      paths: [`${DIR}\\file-00.txt`, `${DIR}\\file-01.txt`, `${DIR}\\file-02.txt`],
      fromPaneId: "pane-1",
    });
    act(() => cancelFwDrag());
    fireEvent.pointerUp(window, { pointerId: 2 });
  });
});

// ── 剪切状态可见化（FW-FILE-004，r9）────────────────────────────────────

describe("剪切状态（FW-FILE-004）", () => {
  it("useFwClipboard 经 useSyncExternalStore 透传权威状态，不复制第二份", () => {
    const { result } = renderHook(() => useFwClipboard());
    expect(result.current).toBeNull();
    act(() => setFwClipboard({ mode: "cut", paths: ["C:\\a"], sourcePaneId: "p" }));
    expect(result.current?.mode).toBe("cut");
    expect(getFwClipboard()).toBe(result.current);
    act(() => clearFwClipboard());
    expect(result.current).toBeNull();
  });

  it("剪切后来源行出现 is-cut；复制覆盖后消失；剪切本身不产生任何文件 IPC", async () => {
    await renderPane();
    const row = () => screen.getByText("file-00.txt").closest("[data-fw-path]")!;
    expect(row().className).not.toContain("is-cut");
    expect(bridgeMocks.fsStat).not.toHaveBeenCalled();

    act(() => {
      setFwClipboard({ mode: "cut", paths: [`${DIR}\\file-00.txt`], sourcePaneId: "pane-1" });
    });
    await waitFor(() => expect(row().className).toContain("is-cut"));
    // 剪切状态本身零文件 IPC（fsStat 未被触发）。
    expect(bridgeMocks.fsStat).not.toHaveBeenCalled();
    expect(bridgeMocks.fsCopyPaths).not.toHaveBeenCalled();
    expect(bridgeMocks.fsMovePaths).not.toHaveBeenCalled();

    // Ctrl+C 等价：copy 覆盖 cut，行恢复普通视觉。
    act(() => {
      setFwClipboard({ mode: "copy", paths: [`${DIR}\\file-00.txt`], sourcePaneId: "pane-1" });
    });
    await waitFor(() => expect(row().className).not.toContain("is-cut"));
  });

  it("路径匹配大小写不敏感；其他目录的同名文件不被误标记", async () => {
    await renderPane();
    const row = () => screen.getByText("file-00.txt").closest("[data-fw-path]")!;
    act(() => {
      setFwClipboard({
        mode: "cut",
        paths: [`d:\\SELECTION-LAB\\FILE-00.TXT`],
        sourcePaneId: "pane-1",
      });
    });
    await waitFor(() => expect(row().className).toContain("is-cut"));

    // 不同目录里的同名文件：完整路径不同，不得被误标为剪切源。
    useFilesWorkspaceStore.getState().openInPane("pane-1", "D:\\other-dir", "replace");
    await waitFor(() => expect(screen.getByText("file-00.txt")).toBeTruthy());
    expect(
      screen.getByText("file-00.txt").closest("[data-fw-path]")!.className,
    ).not.toContain("is-cut");
  });

  it("切到另一窗格后剪切来源状态保持；目标窗格同名文件不标记", async () => {
    useFilesWorkspaceStore.getState().hydrate(
      {
        tree: {
          type: "split",
          id: "s1",
          direction: "horizontal",
          ratio: 0.5,
          first: { type: "pane", paneId: "pane-1" },
          second: { type: "pane", paneId: "pane-2" },
        },
        panes: [
          { paneId: "pane-1", tabs: [{ tabId: "t1", path: DIR }], activeTabId: "t1" },
          { paneId: "pane-2", tabs: [{ tabId: "t2", path: "D:\\target-dir" }], activeTabId: "t2" },
        ],
        activePaneId: "pane-1",
      },
      "global",
    );
    const { unmount } = render(
      <>
        <FilePane
          paneId="pane-1"
          active
          pageActive
          dropHint={null}
          layoutEditMode={false}
          projectRoot={null}
          onHoverZone={() => {}}
        />
        <FilePane
          paneId="pane-2"
          active={false}
          pageActive
          dropHint={null}
          layoutEditMode={false}
          projectRoot={null}
          onHoverZone={() => {}}
        />
      </>,
    );
    try {
      await waitFor(() => expect(screen.getAllByText("file-00.txt").length).toBe(2));
      act(() => {
        setFwClipboard({
          mode: "cut",
          paths: [`${DIR}\\file-00.txt`],
          sourcePaneId: "pane-1",
        });
      });
      await waitFor(() =>
        expect(screen.getAllByText("file-00.txt")[0].closest("[data-fw-path]")!.className).toContain(
          "is-cut",
        ),
      );
      // pane-2（D:\target-dir）里的同名文件不标记。
      expect(
        screen.getAllByText("file-00.txt")[1].closest("[data-fw-path]")!.className,
      ).not.toContain("is-cut");
    } finally {
      unmount();
    }
  });

  it("切换列表/网格后剪切状态保持", async () => {
    await renderPane();
    act(() => {
      setFwClipboard({ mode: "cut", paths: [`${DIR}\\file-01.txt`], sourcePaneId: "pane-1" });
    });
    await waitFor(() =>
      expect(screen.getByText("file-01.txt").closest("[data-fw-path]")!.className).toContain("is-cut"),
    );
    const gridSwitch = screen.getByLabelText("fw.pane.gridView");
    fireEvent.click(gridSwitch);
    // 网格卡片复用同一 data-fw-path 命中（fw-cell.is-cut）。
    await waitFor(() =>
      expect(screen.getByText("file-01.txt").closest("[data-fw-path]")!.className).toContain("is-cut"),
    );
    fireEvent.click(screen.getByLabelText("fw.pane.listView"));
    await waitFor(() =>
      expect(screen.getByText("file-01.txt").closest("[data-fw-path]")!.className).toContain("is-cut"),
    );
  });

  it("列表/网格直接切换；网格密度独立菜单提供小/中/大三档", async () => {
    await renderPane();
    const listSwitch = screen.getByLabelText("fw.pane.listView");
    const gridSwitch = screen.getByLabelText("fw.pane.gridView");
    expect(listSwitch.getAttribute("aria-pressed")).toBe("true");
    expect(gridSwitch.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(gridSwitch);
    await waitFor(() => {
      const cell = document.querySelector<HTMLElement>(".fw-cell");
      expect(cell?.style.width).toBe("144px");
      expect(cell?.style.height).toBe("140px");
    });
    expect(gridSwitch.getAttribute("aria-pressed")).toBe("true");
    expect(listSwitch.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByLabelText("fw.pane.gridDensity"));
    expect(await screen.findByText("fw.pane.viewGridSmall")).toBeTruthy();
    expect(screen.getByText("fw.pane.viewGridMedium")).toBeTruthy();
    expect(screen.getByText("fw.pane.viewGridLarge")).toBeTruthy();
    fireEvent.click(screen.getByText("fw.pane.viewGridLarge"));
    await waitFor(() => {
      const cell = document.querySelector<HTMLElement>(".fw-cell");
      expect(cell?.style.width).toBe("208px");
      expect(cell?.style.height).toBe("196px");
    });
    const tab = useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0];
    expect(tab.viewMode).toBe("grid");
    expect(tab.gridSize).toBe("large");
  });

  it("列表表头一键排序：名称升序再次点击切换为降序", async () => {
    await renderPane();
    const firstRowName = () =>
      document.querySelector(".fw-row .fw-row-name")?.textContent?.trim();
    expect(firstRowName()).toBe("file-00.txt");

    const nameHead = document.querySelector<HTMLElement>(".fw-list-head .fw-row-name")!;
    expect(nameHead.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(nameHead);
    await waitFor(() => expect(firstRowName()).toBe("file-09.txt"));
    const tab = useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0];
    expect(tab.sortField).toBe("name");
    expect(tab.sortAsc).toBe(false);
  });

  it("空白菜单：无剪贴板时粘贴禁用；剪切后出现「取消剪切」入口并可一键清空", async () => {
    await renderPane();
    const openBlankMenu = async () => {
      const body = document.querySelector<HTMLElement>(".fw-body")!;
      fireEvent.contextMenu(body, { clientX: 12, clientY: 300 });
      await waitFor(() => expect(screen.getByText("fw.menu.paste")).toBeTruthy());
    };
    await openBlankMenu();
    // DropdownMenu 的禁用语义是 aria-disabled + is-disabled 类，不是 disabled 属性。
    expect(
      screen.getByText("fw.menu.paste").closest("button")!.getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(document.querySelector(".ui-dialog-root") ?? document.body);
    cleanup();

    await renderPane();
    act(() => {
      setFwClipboard({
        mode: "cut",
        paths: [`${DIR}\\file-00.txt`, `${DIR}\\file-01.txt`],
        sourcePaneId: "pane-1",
      });
    });
    await openBlankMenu();
    expect(
      screen.getByText("fw.menu.paste").closest("button")!.getAttribute("aria-disabled"),
    ).toBeNull();
    const cancelCut = screen.getByText("fw.menu.cancelCut");
    expect(cancelCut).toBeTruthy();
    fireEvent.click(cancelCut);
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("右键「剪切」菜单建立剪切 payload；状态建立不触发文件 IPC", async () => {
    await renderPane();
    const row = screen.getByText("file-02.txt").closest("[data-fw-path]")!;
    fireEvent.contextMenu(row, { clientX: 100, clientY: 130 });
    await waitFor(() => expect(screen.getByText("fw.menu.cut")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.menu.cut"));
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("cut"));
    expect(getFwClipboard()?.paths).toEqual([`${DIR}\\file-02.txt`]);
    expect(getFwClipboard()?.sourcePaneId).toBe("pane-1");
    expect(bridgeMocks.fsStat).not.toHaveBeenCalled();
    expect(bridgeMocks.fsCopyPaths).not.toHaveBeenCalled();
    expect(bridgeMocks.fsMovePaths).not.toHaveBeenCalled();
  });

  it("25,000 项目录：剪切路径集合 O(1) 命中，渲染无明显性能回退", async () => {
    bridgeMocks.fsListDir.mockResolvedValue(fixtureEntries(25000));
    await renderPane();
    const paths = Array.from({ length: 25000 }, (_, i) => `${DIR}\\file-${String(i).padStart(2, "0")}.txt`);
    const started = Date.now();
    act(() => {
      setFwClipboard({ mode: "cut", paths, sourcePaneId: "pane-1" });
    });
    await waitFor(() =>
      expect(screen.getByText("file-00.txt").closest("[data-fw-path]")!.className).toContain("is-cut"),
    );
    const elapsed = Date.now() - started;
    // 25k 路径建 Set + 单行命中应远低于交互阈值；这里给 3s 环境余量。
    expect(elapsed).toBeLessThan(3000);
  });
});

describe("选中态路径大小写归一化", () => {
  it("过滤视图下用不同大小写选中同一文件：不被裁剪且行高亮", async () => {
    await renderPane();
    act(() => {
      useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { search: "FILE-01" });
    });
    await waitFor(() => expect(screen.getByText("file-01.txt")).toBeTruthy());

    const upper = `${DIR}\\FILE-01.TXT`;
    act(() => {
      useFilesWorkspaceStore.getState().setSelection("pane-1", [upper], upper);
    });

    await waitFor(() => {
      // 选中后操作条也会出现文件名，按行节点取，避免命中两处文本。
      const row = screen
        .getAllByText("file-01.txt")
        .map((el) => el.closest<HTMLElement>("[data-fw-path]"))
        .find((el): el is HTMLElement => Boolean(el))!;
      expect(row.getAttribute("aria-selected")).toBe("true");
      expect(row.classList.contains("is-selected")).toBe(true);
    });
    // 存储保留调用方原始大小写，比较与裁剪走归一化键。
    expect(selectionPaths()).toEqual([upper]);
    expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.anchor).toBe(upper);
  });
});
