/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, within, render, screen, waitFor } from "@testing-library/react";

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
import { FW_EVENT } from "../../lib/filesWorkspace/events";
import { __resetDirCacheForTests, refreshDir } from "../../lib/filesWorkspace/dirCache";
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

function renderPane(projectId: string | null = "project-1") {
  return render(
    <FilePane
      paneId="pane-1"
      active
      pageActive
      onHoverZone={() => {}}
      dropHint={null}
      layoutEditMode={false}
      projectRoot={null}
      projectId={projectId}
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
  __resetDirCacheForTests();
  exportMock.mockReset();
  exportPlatform.explorerSupported = true;
  copyTextMock.mockReset().mockResolvedValue(true);
  memSettings.settings = {};
  clearFwClipboard();
  bridgeMocks.fsListDir.mockReset();
  bridgeMocks.fsDirSignature.mockReset();
  bridgeMocks.fsCreateFile.mockReset().mockResolvedValue(undefined);
  bridgeMocks.fsRename.mockReset().mockResolvedValue(undefined);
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


async function row() {
  await screen.findAllByText("note.txt");
  return document.querySelector<HTMLElement>(".fw-body [data-fw-path]")!;
}
async function blankMenu() {
  const item = await row();
  await openMenuAt(item.closest(".fw-body") as HTMLElement, 80, 90);
}
async function chooseNew(key: "newFolder" | "newText" | "newMarkdown") {
  await blankMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.new" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: `fw.menu.${key}` }));
  return screen.findByRole("dialog");
}
function addTarget() {
  act(() => {
    useFilesWorkspaceStore.getState().splitPane("pane-1", "horizontal", "D:\\target");
    useFilesWorkspaceStore.getState().setActivePane("pane-1");
  });
  const state = useFilesWorkspaceStore.getState();
  const paneId = Object.keys(state.panes).find((id) => id !== "pane-1")!;
  act(() => useFilesWorkspaceStore.getState().openInPane(paneId, "D:\\target", "replace"));
  act(() => useFilesWorkspaceStore.getState().setActivePane("pane-1"));
  return { paneId, tabId: state.panes[paneId].activeTabId!, dir: "D:\\target" };
}

describe("文件级联菜单的来源与目标保护", () => {
  it("右键未选中项快照新选区，多选右键已选项保留整组并隐藏单项动作", async () => {
    hydrate();
    renderPane();
    const item = await row();
    await openMenuAt(item, 70, 80);
    expect(useFilesWorkspaceStore.getState().selection["pane-1"].paths).toEqual([DIR + "\\note.txt"]);
    fireEvent.pointerDown(document.body);
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [DIR + "\\note.txt", DIR + "\\other.txt"], DIR + "\\note.txt"));
    await openMenuAt(item, 70, 80);
    expect(screen.queryByRole("menuitem", { name: "fw.menu.openWith" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "fw.menu.props" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "fw.menu.rename" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.copy" }));
    expect(getFwClipboard()?.paths).toEqual([DIR + "\\note.txt", DIR + "\\other.txt"]);
  });

  it("有选区时空白粘贴固定目录且保留选择，终端子项使用同一目录", async () => {
    hydrate();
    renderPane();
    const selected = DIR + "\\note.txt";
    await row();
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [selected], selected));
    setFwClipboard({ mode: "copy", paths: ["D:\\source.txt"] });
    const paste = vi.fn();
    window.addEventListener(FW_EVENT.transferTo, paste);
    await blankMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.paste" }));
    expect(paste).toHaveBeenCalledTimes(1);
    expect((paste.mock.calls[0][0] as CustomEvent).detail).toEqual({ targetDir: DIR });
    expect(useFilesWorkspaceStore.getState().selection["pane-1"].paths).toEqual([selected]);
    window.removeEventListener(FW_EVENT.transferTo, paste);
    await blankMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.openTerminalHere" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "fw.address.cmd" }));
    expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith(DIR, "cmd");
  });

  it("单窗格复制到仍有目录选择器，并携带源快照", async () => {
    hydrate();
    renderPane();
    await openMenuAt(await row(), 50, 60);
    const transfer = vi.fn();
    window.addEventListener(FW_EVENT.requestTransfer, transfer);
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.copyTo" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "fw.menu.chooseFolder" }));
    expect(transfer).toHaveBeenCalledTimes(1);
    expect((transfer.mock.calls[0][0] as CustomEvent).detail).toEqual({
      effect: "copy", paths: [DIR + "\\note.txt"], sourcePaneId: "pane-1",
      source: { stateKey: "global", paneId: "pane-1", tabId: "tab-1", dir: DIR }, target: { kind: "folderPicker" },
    });
    window.removeEventListener(FW_EVENT.requestTransfer, transfer);
  });

  it("目标窗格子项显示目录并发送 pane/tab/dir 快照", async () => {
    hydrate();
    const target = addTarget();
    renderPane();
    await openMenuAt(await row(), 50, 60);
    const transfer = vi.fn();
    window.addEventListener(FW_EVENT.requestTransfer, transfer);
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.moveTo" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /D:\\target/ }));
    expect((transfer.mock.calls[0][0] as CustomEvent).detail.target).toEqual({ kind: "pane", ...target });
    window.removeEventListener(FW_EVENT.requestTransfer, transfer);
  });

  it.each(["selection", "directory", "tab", "scope", "target"])("%s 改变立即使菜单失效", async (change) => {
    hydrate();
    const target = addTarget();
    renderPane();
    await openMenuAt(await row(), 50, 60);
    act(() => {
      const store = useFilesWorkspaceStore.getState();
      if (change === "selection") store.clearSelection("pane-1");
      if (change === "directory") store.openInPane("pane-1", "D:\\elsewhere", "replace");
      if (change === "tab") store.openInPane("pane-1", DIR, "newTab");
      if (change === "scope") store.setStateKey("project:other");
      if (change === "target") store.openInPane(target.paneId, "D:\\different", "replace");
    });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(exportMock).not.toHaveBeenCalled();
  });

  it("查看、独立隐藏开关与排序从真实子菜单更新原标签状态", async () => {
    hydrate();
    renderPane();
    await blankMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.view" }));
    expect((await screen.findByRole("menuitemcheckbox", { name: "fw.menu.showHidden" })).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "fw.pane.gridView" }));
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].viewMode).toBe("grid");
    await blankMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.view" }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "fw.menu.showHidden" }));
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].showHidden).toBe(true);
    await blankMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "fw.sort.menu" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "fw.sort.size" }));
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].sortField).toBe("size");
  });

  it("根菜单 Escape 回到真实来源行，菜单内 Delete 不触发文件删除", async () => {
    hydrate();
    renderPane();
    const item = await row();
    await openMenuAt(item, 50, 60);
    fireEvent.keyDown(document.activeElement ?? screen.getByRole("menu"), { key: "Delete" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(item);
  });

  it("global 布局中的项目变化关闭菜单，即使根目录相同", async () => {
    hydrate();
    const view = renderPane();
    await openMenuAt(await row(), 50, 60);
    view.rerender(<FilePane paneId="pane-1" active pageActive onHoverZone={() => {}} dropHint={null} layoutEditMode={false} projectRoot={null} projectId="project-2" />);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("后台列表移除原目标关闭菜单；普通元数据刷新不会关闭", async () => {
    hydrate();
    renderPane();
    await openMenuAt(await row(), 50, 60);
    bridgeMocks.fsListDir.mockResolvedValueOnce({ path: DIR, entries: [{ ...entry("note.txt"), size: 11 }], hasMore: false });
    await act(() => refreshDir(DIR, false, true));
    expect(screen.queryByRole("menu")).toBeTruthy();
    bridgeMocks.fsListDir.mockResolvedValueOnce({ path: DIR, entries: [], hasMore: false });
    await act(() => refreshDir(DIR, false, true));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});

describe("命名事务", () => {
  it.each([
    ["newFolder", "folder", "fw.menu.newFolderName"],
    ["newText", "file", "fw.menu.newFileName"],
    ["newMarkdown", "file", "fw.menu.newMarkdownName"],
  ] as const)("%s 只在确认后写盘，并保留完整自定义扩展名", async (key, _kind, defaultName) => {
    hydrate();
    renderPane();
    if (key === "newFolder") {
      // 新建文件夹走共享行内编辑（不弹对话框），Enter 确认后才写盘。
      await blankMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "fw.menu.new" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "fw.menu.newFolder" }));
      const input = (await screen.findByDisplayValue(defaultName)) as HTMLInputElement;
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(bridgeMocks.fsCreateDir).not.toHaveBeenCalled();
      fireEvent.change(input, { target: { value: "自定义.data.md" } });
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(screen.queryByDisplayValue("自定义.data.md")).toBeNull());
      expect(bridgeMocks.fsCreateDir).toHaveBeenCalledExactlyOnceWith(DIR, "自定义.data.md");
      return;
    }
    const dialog = await chooseNew(key);
    const input = within(dialog).getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe(defaultName);
    expect(bridgeMocks.fsCreateDir).not.toHaveBeenCalled();
    expect(bridgeMocks.fsCreateFile).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "自定义.data.md" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "common.confirm" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bridgeMocks.fsCreateFile).toHaveBeenCalledExactlyOnceWith(DIR, "自定义.data.md");
  });

  it("失败保留输入和错误，允许修改后重试；忙碌时不重复提交", async () => {
    hydrate();
    renderPane();
    let reject!: (reason: Error) => void;
    bridgeMocks.fsCreateFile.mockImplementationOnce(() => new Promise((_resolve, no) => { reject = no; }));
    const dialog = await chooseNew("newText");
    const input = within(dialog).getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "same.txt" } });
    const confirm = within(dialog).getByRole("button", { name: "common.confirm" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(bridgeMocks.fsCreateFile).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error("name conflict")));
    expect((await screen.findByRole("alert")).textContent).toContain("name conflict");
    expect(input.value).toBe("same.txt");
    fireEvent.change(input, { target: { value: "retry.txt" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bridgeMocks.fsCreateFile).toHaveBeenLastCalledWith(DIR, "retry.txt");
  });

  it("命名期间激活其他窗格仍写入原目录", async () => {
    hydrate();
    const target = addTarget();
    renderPane();
    const dialog = await chooseNew("newText");
    act(() => useFilesWorkspaceStore.getState().setActivePane(target.paneId));
    fireEvent.click(within(dialog).getByRole("button", { name: "common.confirm" }));
    await waitFor(() => expect(bridgeMocks.fsCreateFile).toHaveBeenCalledExactlyOnceWith(DIR, "fw.menu.newFileName"));
  });

  it("原标签目录变化后拒绝创建，取消也不会写盘", async () => {
    hydrate();
    renderPane();
    const dialog = await chooseNew("newMarkdown");
    act(() => useFilesWorkspaceStore.getState().openInPane("pane-1", "D:\\elsewhere", "replace"));
    fireEvent.click(within(dialog).getByRole("button", { name: "common.confirm" }));
    expect((await screen.findByRole("alert")).textContent).toContain("fw.menu.transferContextChanged");
    expect(bridgeMocks.fsCreateFile).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "common.cancel" }));
    expect(bridgeMocks.fsCreateFile).not.toHaveBeenCalled();
  });
});
