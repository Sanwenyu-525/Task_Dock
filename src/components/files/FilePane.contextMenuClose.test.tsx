/**
 * @vitest-environment jsdom
 *
 * R12 收尾：右键菜单生命周期（打开 → 关闭 → 重新打开）。
 *
 * 不重复实现关闭机制，本文件锁定 `DropdownMenu → Popover` 既有能力在 FilePane
 * 自由定位菜单上的实际表现：
 * - 外部 pointerdown / 窗口失焦 / Escape 关闭；
 * - 菜单项执行后关闭；
 * - 关闭后可在新位置重新打开；
 * - 连续右键不同位置只保留一个菜单实例；
 * - 菜单内部 pointerdown 不误关；
 * - 组件卸载不残留菜单与监听器。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";

const exportMock = vi.hoisted(() => vi.fn());
const exportPlatform = vi.hoisted(() => ({ explorerSupported: true }));
vi.mock("../../lib/filesWorkspace/systemFileClipboard", () => ({
  exportPathsToSystemClipboard: exportMock,
  supportsExplorerFileExport: () => exportPlatform.explorerSupported,
}));
const copyTextMock = vi.hoisted(() => vi.fn(async (_text: string) => true));
vi.mock("../../lib/clipboard", () => ({ copyText: copyTextMock }));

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
import { useUiStore } from "../../store/useUiStore";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { bindSettingsStore, __flushFilesWorkspaceWrites } from "../../lib/filesWorkspace/persist";
import { clearFwClipboard, getFwClipboard, setFwClipboard } from "../../lib/filesWorkspace/interactions";

const memSettings = {
  settings: {} as Record<string, unknown>,
  async update(patch: Record<string, unknown>) {
    Object.assign(memSettings.settings, patch);
  },
};
bindSettingsStore(() => memSettings);

const DIR = "D:\\r12-menu";
const NEW_FOLDER = "fw.menu.newFolder";

function entry(name: string) {
  return {
    name,
    kind: "file" as const,
    ext: "txt",
    size: 10,
    modifiedMs: 1700000000000,
    hidden: false,
    category: "text",
  };
}

function hydrate(): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId: "tab-1", path: DIR }], activeTabId: "tab-1" }],
      activePaneId: "pane-1",
    },
    "global",
  );
}

function renderPane() {
  return render(
    <FilePane
      paneId="pane-1"
      active
      pageActive
      onHoverZone={() => {}}
      dropHint={null}
      layoutEditMode={false}
      projectRoot={null}
    />,
  );
}

async function openMenuAt(body: HTMLElement, x: number, y: number) {
  const event = createEvent.contextMenu(body, { clientX: x, clientY: y });
  fireEvent(body, event);
  expect(event.defaultPrevented).toBe(true);
  await screen.findByRole("menu");
}

beforeEach(() => {
  exportMock.mockReset();
  exportPlatform.explorerSupported = true;
  copyTextMock.mockReset().mockResolvedValue(true);
  memSettings.settings = {};
  clearFwClipboard();
  bridgeMocks.fsListDir.mockReset();
  bridgeMocks.fsDirSignature.mockReset();
  bridgeMocks.fsCreateDir.mockReset();
  bridgeMocks.fsCreateDir.mockResolvedValue(undefined);
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridgeMocks.fsListDir.mockResolvedValue({
    path: DIR,
    truncated: false,
    hasMore: false,
    nextOffset: 1,
    entries: [entry("note.txt")],
  });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("右键菜单关闭生命周期", () => {
  it("点击菜单外部关闭", async () => {
    hydrate();
    const { container } = renderPane();
    await screen.findByText("note.txt");
    const body = container.querySelector(".fw-body") as HTMLElement;
    expect(body).toBeTruthy();
    await openMenuAt(body, 120, 140);

    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("窗口失焦关闭（点击落到 WebView 之外）", async () => {
    hydrate();
    const { container } = renderPane();
    await screen.findByText("note.txt");
    const body = container.querySelector(".fw-body") as HTMLElement;
    expect(body).toBeTruthy();
    await openMenuAt(body, 100, 100);

    fireEvent.blur(window);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("Escape 关闭，且只关这一层", async () => {
    hydrate();
    const { container } = renderPane();
    await screen.findByText("note.txt");
    const body = container.querySelector(".fw-body") as HTMLElement;
    expect(body).toBeTruthy();
    await openMenuAt(body, 160, 170);

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("菜单项执行后关闭，并触发对应操作", async () => {
    hydrate();
    const { container } = renderPane();
    await screen.findByText("note.txt");
    const body = container.querySelector(".fw-body") as HTMLElement;
    expect(body).toBeTruthy();
    await openMenuAt(body, 200, 210);

    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.new" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: NEW_FOLDER }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // 新建文件夹走共享行内编辑（不弹对话框），菜单关闭后应进入行内输入。
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector(".fw-newfolder-row")).toBeTruthy();
  });

  it("关闭后再次右键在新位置重新打开（同一时刻只有一个菜单）", async () => {
    hydrate();
    const { container } = renderPane();
    await screen.findByText("note.txt");
    const body = container.querySelector(".fw-body") as HTMLElement;
    expect(body).toBeTruthy();
    await openMenuAt(body, 80, 90);
    expect(screen.getAllByRole("menu")).toHaveLength(1);

    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await openMenuAt(body, 320, 260);
    expect(screen.getAllByRole("menu")).toHaveLength(1);
  });

  it("快速连续右键不同位置：不产生多个菜单实例", async () => {
    hydrate();
    const { container } = renderPane();
    await screen.findByText("note.txt");
    const body = container.querySelector(".fw-body") as HTMLElement;
    expect(body).toBeTruthy();
    await openMenuAt(body, 40, 50);

    // 连续两次换位置右键（第二次不再断言 defaultPrevented 之前的状态）。
    fireEvent.contextMenu(body, { clientX: 240, clientY: 260 });
    fireEvent.contextMenu(body, { clientX: 300, clientY: 320 });

    await waitFor(() => expect(screen.getAllByRole("menu")).toHaveLength(1));
    expect(screen.queryAllByRole("menu")).toHaveLength(1);
  });

  it("菜单内部 pointerdown 不误关（点击菜单项前菜单仍在）", async () => {
    hydrate();
    const { container } = renderPane();
    await screen.findByText("note.txt");
    const body = container.querySelector(".fw-body") as HTMLElement;
    expect(body).toBeTruthy();
    await openMenuAt(body, 90, 95);

    const item = screen.getByRole("menuitem", { name: "fw.menu.new" });
    fireEvent.pointerDown(item);
    expect(screen.queryByRole("menu")).toBeTruthy();
  });

  it("组件卸载时菜单随之移除，后续事件不报错", async () => {
    hydrate();
    const { container, unmount } = renderPane();
    await screen.findByText("note.txt");
    const body = container.querySelector(".fw-body") as HTMLElement;
    expect(body).toBeTruthy();
    await openMenuAt(body, 60, 70);

    unmount();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    // 监听器应已移除：再派发同类事件不应抛错或重新打开。
    act(() => {
      fireEvent.pointerDown(document.body);
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });
});

describe("B1 Windows context menu", () => {
  async function openEntryMenu() {
    const row = await waitFor(() => {
      const match = Array.from(document.querySelectorAll<HTMLElement>(".fw-body [data-fw-path]"))
        .find((entry) => entry.dataset.fwPath === DIR + "\\note.txt");
      if (!match) throw new Error("missing file row");
      return match;
    });
    await openMenuAt(row, 120, 140);
    const menu = screen.getByRole("menu");
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    return menu;
  }

  it.each([
    ["copyName", "note.txt"],
    ["copyParent", DIR],
    ["copyRelative", "note.txt"],
    ["copyPath", DIR + "\\note.txt"],
  ])("writes %s via the existing text clipboard service", async (key, expected) => {
    hydrate();
    renderPane();
    await openEntryMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.copyInfo" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "fw.menu." + key }));
    expect(copyTextMock).toHaveBeenCalledExactlyOnceWith(expected);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("keeps mixed multi-selection and disables the whole relative action on a foreign drive", async () => {
    hydrate();
    const exact = DIR + "\\note.txt";
    renderPane();
    await screen.findByText("note.txt");
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [exact, "E:\\资料"], exact));
    await openEntryMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.copyInfo" }));
    const relative = await screen.findByRole("menuitem", { name: /^fw\.menu\.copyRelative/ });
    expect(relative.getAttribute("aria-disabled")).toBe("true");
    expect(relative.textContent).toContain("fw.menu.copyRelativeDifferentRoot");
    fireEvent.click(relative);
    expect(copyTextMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.copyName" }));
    expect(copyTextMock).toHaveBeenCalledExactlyOnceWith("note.txt\r\n资料");
  });

  it("reports a clipboard write failure without reporting success", async () => {
    copyTextMock.mockResolvedValueOnce(false);
    hydrate();
    renderPane();
    await openEntryMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.copyInfo" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "fw.menu.copyParent" }));
    await waitFor(() => expect(useUiStore.getState().toast).toMatchObject({
      message: "fw.quick.copyFailed",
      kind: "error",
    }));
  });

  it("多选时禁用单目标终端入口，不退化到当前目录（TERM-R2-12）", async () => {
    hydrate();
    const exact = DIR + "\\note.txt";
    renderPane();
    await screen.findByText("note.txt");
    act(() =>
      useFilesWorkspaceStore.getState().setSelection("pane-1", [exact, DIR + "\\other.txt"], exact),
    );
    await openEntryMenu();
    const terminal = screen.getByRole("menuitem", { name: /^fw\.menu\.openTerminal/ });
    expect(terminal.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(terminal);
    expect(bridgeMocks.fsOpenTerminal).not.toHaveBeenCalled();
  });

  it("preserves the separate permanent-delete confirmation", async () => {
    hydrate();
    renderPane();
    await openEntryMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.deletePermanent" }));
    expect(await screen.findByRole("dialog", { name: "fw.dialog.deletePermanentTitle" })).toBeTruthy();
    expect(bridgeMocks.fsDeletePaths).not.toHaveBeenCalled();
  });

  it("skips separators during keyboard navigation and opens confirmation without deleting", async () => {
    hydrate();
    renderPane();
    const menu = await openEntryMenu();
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(4);
    const key = (k: string) => fireEvent.keyDown(document.activeElement ?? menu, { key: k });
    key("End");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("fw.menu.deletePermanent"));
    key("ArrowUp");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("fw.menu.delete"));
    key("ArrowUp");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("fw.menu.nativeProps"));
    key("ArrowDown");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("fw.menu.delete"));
    key("Enter");
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(bridgeMocks.fsDeletePaths).not.toHaveBeenCalled();
  });
  it("exports the selected file objects without changing the internal cut or path text", async () => {
    hydrate();
    renderPane();
    const rowPath = DIR + "\\note.txt";
    const folderPath = DIR + "\\资料";
    act(() => {
      setFwClipboard({ mode: "cut", paths: ["D:\\existing-cut.txt"], sysSeqAtSet: 42 });
      useFilesWorkspaceStore.getState().setSelection("pane-1", [rowPath, folderPath], rowPath);
    });
    await openEntryMenu();
    exportMock.mockResolvedValueOnce({ status: "written", copied: 2, requested: 2 });
    fireEvent.click(screen.getByRole("menuitem", { name: /^fw\.menu\.copySystemFiles/ }));
    await waitFor(() => expect(useUiStore.getState().toast).toMatchObject({ message: "fw.menu.copySystemFilesDone", kind: "success" }));
    expect(exportMock).toHaveBeenCalledExactlyOnceWith([rowPath, folderPath]);
    expect(copyTextMock).not.toHaveBeenCalled();
    expect(getFwClipboard()).toMatchObject({ mode: "cut", paths: ["D:\\existing-cut.txt"], sysSeqAtSet: 42 });
  });

  it.each([
    [{ status: "written", copied: 1, requested: 2 }, "copySystemFilesPartial", "warning"],
    [{ status: "unavailablePath" }, "copySystemFilesSelectionChanged", "error"],
    [{ status: "changed" }, "copySystemFilesChanged", "error"],
    [{ status: "busy" }, "copySystemFilesBusy", "warning"],
    [{ status: "timeout" }, "copySystemFilesTimeout", "warning"],
    [{ status: "unsupported" }, "copySystemFilesUnsupported", "warning"],
    [{ status: "writeFailed" }, "copySystemFilesWriteFailed", "error"],
    [{ status: "unavailable" }, "copySystemFilesFailed", "error"],
  ] as const)("reports accurate system export feedback for %o", async (result, key, kind) => {
    hydrate();
    renderPane();
    await openEntryMenu();
    exportMock.mockResolvedValueOnce(result);
    fireEvent.click(screen.getByRole("menuitem", { name: /^fw\.menu\.copySystemFiles/ }));
    await waitFor(() => expect(useUiStore.getState().toast).toMatchObject({ message: "fw.menu." + key, kind }));
    expect(copyTextMock).not.toHaveBeenCalled();
  });

  it("hides the Explorer file export on platforms without CF_HDROP", async () => {
    exportPlatform.explorerSupported = false;
    hydrate();
    renderPane();
    await openEntryMenu();
    expect(screen.queryByRole("menuitem", { name: /^fw\.menu\.copySystemFiles/ })).toBeNull();
    // 同一选区仍可通过内部剪贴板与路径文本操作，不因隐藏入口降级。
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.copyInfo" }));
    expect(await screen.findByRole("menuitem", { name: /^fw\.menu\.copyPath/ })).toBeTruthy();
    expect(exportMock).not.toHaveBeenCalled();
  });

});
