/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  fsListDir: vi.fn(), fsDirSignature: vi.fn(), fsStat: vi.fn(), fsOpen: vi.fn(), fsReveal: vi.fn(),
  fsCreateDir: vi.fn(), fsCreateFile: vi.fn(), fsRename: vi.fn(), fsDeleteJobStart: vi.fn(),
  fsOpenWith: vi.fn(), fsOpenTerminal: vi.fn(), fsShowProperties: vi.fn(), shelfAddPaths: vi.fn(),
  clipboardReadFilesForPaste: vi.fn(async () => null),
  fsCompressJobStart: vi.fn(), fsExtractJobStart: vi.fn(), fsPreviewZip: vi.fn(),
  resourceDiskAnalyze: vi.fn(), resourceDiskCancel: vi.fn(),
}));
const jobs = vi.hoisted(() => ({ registerFileJob: vi.fn(), finishArchiveFileJob: vi.fn(), finishFileJob: vi.fn() }));
const picker = vi.hoisted(() => ({ pickFolder: vi.fn(), validateFolderPath: vi.fn() }));
vi.mock("../../lib/bridge", () => bridge);
vi.mock("../../lib/filesWorkspace/fileJobs", () => jobs);
vi.mock("../../lib/filesWorkspace/folderPicker", () => picker);
vi.mock("../../hooks/useLocale", () => ({ useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }) }));

import FilePane from "./FilePane";
import { __resetDirCacheForTests } from "../../lib/filesWorkspace/dirCache";
import { bindSettingsStore, __flushFilesWorkspaceWrites } from "../../lib/filesWorkspace/persist";
import { cancelFwDrag, clearFwClipboard } from "../../lib/filesWorkspace/interactions";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../store/useUiStore";

const DIR = "D:\\zip-entry-test";
const ZIP = DIR + "\\项目.ZIP";
const memSettings = { settings: {} as Record<string, unknown>, async update(patch: Record<string, unknown>) { Object.assign(this.settings, patch); } };
bindSettingsStore(() => memSettings);

function entry(name: string, kind = "file") {
  return { name, kind, ext: name.split(".").at(-1), size: 1024, modifiedMs: 1, hidden: false, category: kind === "dir" ? "folder" : "archive" };
}
function mount() {
  return render(<FilePane paneId="p1" active pageActive dropHint={null} layoutEditMode={false} projectRoot={null} onHoverZone={() => {}} />);
}
async function openMenu(name: string) {
  await screen.findAllByText(name);
  const row = Array.from(document.querySelectorAll<HTMLElement>(".fw-body [data-fw-path]")).find((node) => node.dataset.fwPath === DIR + "\\" + name)!;
  fireEvent.contextMenu(row, { clientX: 100, clientY: 120 });
  return screen.findByRole("menu");
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetDirCacheForTests();
  clearFwClipboard();
  memSettings.settings = {};
  bridge.fsListDir.mockResolvedValue({ path: DIR, truncated: false, hasMore: false, nextOffset: 3, entries: [entry("项目.ZIP"), entry("资料", "dir"), entry("说明.txt")] });
  bridge.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridge.fsStat.mockImplementation(async ([path]: string[]) => [{ path, exists: true, kind: path.endsWith("资料") ? "dir" : "file", size: 1024, modifiedMs: 1, attributes: [] }]);
  bridge.fsCompressJobStart.mockResolvedValue({ id: "zip-create" });
  bridge.fsExtractJobStart.mockResolvedValue({ id: "zip-extract" });
  bridge.fsPreviewZip.mockResolvedValue({ entries: ["目录/", "目录/章节.txt"], entryCount: 2, totalBytes: 1024, sourceVersion: "entry-source-v1" });
  picker.pickFolder.mockResolvedValue({ status: "ok", path: "E:\\extract-target" });
  jobs.finishArchiveFileJob.mockResolvedValue({ job: { status: "completed" }, result: { path: DIR + "\\项目 (2).zip", entryCount: 2, totalBytes: 1024 }, report: null });
  bridge.resourceDiskAnalyze.mockResolvedValue({ totalBytes: 1024, totalFiles: 1, totalDirs: 0, skippedErrors: 0, skippedLinks: 0, elapsedMs: 10, truncated: false });
  useFilesWorkspaceStore.getState().hydrate({ tree: { type: "pane", paneId: "p1" }, panes: [{ paneId: "p1", tabs: [{ tabId: "t1", path: DIR }], activeTabId: "t1" }], activePaneId: "p1" }, "global");
});
afterEach(async () => {
  cleanup();
  cancelFwDrag();
  clearFwClipboard();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
  useUiStore.setState({ toast: null, toasts: [] });
});

describe("文件窗格归档与目录统计的实际入口", () => {
  it("右键单个 ZIP 展示压缩/两种解压，点击压缩入队并定位实际产物", async () => {
    mount();
    const menu = await openMenu("项目.ZIP");
    expect(within(menu).getByRole("menuitem", { name: "fw.archive.extractHere" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "fw.archive.extractTo" })).toBeTruthy();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "fw.archive.create" }));
    await waitFor(() => expect(bridge.fsCompressJobStart).toHaveBeenCalledWith([ZIP]));
    await waitFor(() => expect(useFilesWorkspaceStore.getState().selection.p1?.paths).toEqual([DIR + "\\项目 (2).zip"]));
    expect(jobs.registerFileJob).toHaveBeenCalledWith({ id: "zip-create" });
  });

  it("从底部更多操作发起 ZIP 解压，必须确认预览才提交任务", async () => {
    mount();
    await screen.findAllByText("项目.ZIP");
    act(() => useFilesWorkspaceStore.getState().setSelection("p1", [ZIP], ZIP));
    fireEvent.click(screen.getByRole("button", { name: "fw.action.more" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "fw.archive.extractHere" }));
    const dialog = await screen.findByRole("dialog", { name: "fw.archive.confirmTitle" });
    expect(within(dialog).getByText("目录/章节.txt")).toBeTruthy();
    expect(bridge.fsExtractJobStart).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "fw.archive.confirm" }));
    await waitFor(() => expect(bridge.fsExtractJobStart).toHaveBeenCalledWith(ZIP, DIR, "entry-source-v1"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("右键目录和多选文件可压缩，不显示单 ZIP 解压动作", async () => {
    mount();
    let menu = await openMenu("资料");
    expect(within(menu).getByRole("menuitem", { name: "fw.archive.create" })).toBeTruthy();
    expect(within(menu).queryByRole("menuitem", { name: "fw.archive.extractHere" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    act(() => useFilesWorkspaceStore.getState().setSelection("p1", [ZIP, DIR + "\\说明.txt"], ZIP));
    menu = await openMenu("项目.ZIP");
    expect(within(menu).queryByRole("menuitem", { name: "fw.archive.extractHere" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "fw.archive.create" }));
    await waitFor(() => expect(bridge.fsCompressJobStart).toHaveBeenCalledWith([ZIP, DIR + "\\说明.txt"]));
  });

  it("从 ZIP 搜索和压缩包筛选中解压到另一目录时，显示并选中实际产物", async () => {
    const parent = "E:\\extract-target";
    const path = parent + "\\项目 (3)";
    const initial = await bridge.fsListDir();
    bridge.fsListDir.mockImplementation(async (dir: string) => dir === parent
      ? { path: parent, truncated: false, hasMore: false, nextOffset: 1, entries: [entry("项目 (3)", "dir")] }
      : initial);
    jobs.finishArchiveFileJob.mockResolvedValue({ job: { status: "completed" }, result: { path, entryCount: 2, totalBytes: 1024 }, report: null });
    useFilesWorkspaceStore.getState().patchTab("p1", "t1", { search: "zip", filter: "archive" });
    mount();
    const menu = await openMenu("项目.ZIP");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "fw.archive.extractTo" }));
    const dialog = await screen.findByRole("dialog", { name: "fw.archive.confirmTitle" });
    fireEvent.click(within(dialog).getByRole("button", { name: "fw.archive.confirm" }));
    const row = await screen.findByRole("option", { name: /项目 \(3\)/ });
    expect(row.getAttribute("data-fw-path")).toBe(path);
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(row.classList.contains("is-selected")).toBe(true);
    expect(useFilesWorkspaceStore.getState().selection.p1?.paths).toEqual([path]);
    expect(useFilesWorkspaceStore.getState().panes.p1.tabs[0]).toMatchObject({ path: parent, search: "", filter: "all" });
  });

  it.each(["zip", "项目"])("同目录解压时退出源搜索（%s），并能用 Enter 打开结果查看内容", async (query) => {
    const path = DIR + "\\项目 (2)";
    bridge.fsListDir.mockImplementation(async (dir: string) => ({
      path: dir, truncated: false, hasMore: false, nextOffset: 2,
      entries: dir === path ? [entry("说明.txt")] : [entry("项目.ZIP"), entry("项目 (2)", "dir")],
    }));
    useFilesWorkspaceStore.getState().patchTab("p1", "t1", { search: query, filter: "archive" });
    jobs.finishArchiveFileJob.mockResolvedValue({ job: { status: "completed" }, result: { path, entryCount: 2, totalBytes: 1024 }, report: null });
    mount();
    fireEvent.click(within(await openMenu("项目.ZIP")).getByRole("menuitem", { name: "fw.archive.extractHere" }));
    const dialog = await screen.findByRole("dialog", { name: "fw.archive.confirmTitle" });
    fireEvent.click(within(dialog).getByRole("button", { name: "fw.archive.confirm" }));
    const row = await screen.findByRole("option", { name: /项目 \(2\)/ });
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(useFilesWorkspaceStore.getState().panes.p1.tabs[0]).toMatchObject({ path: DIR, search: "", filter: "all" });
    fireEvent.keyDown(row, { key: "Enter" });
    expect(useFilesWorkspaceStore.getState().panes.p1.tabs[0].path).toBe(path);
    expect(await screen.findByRole("option", { name: /说明\.txt/ })).toBeTruthy();
  });

  it("普通目录导航继续清除旧目录选区，包括从子目录返回父目录", async () => {
    mount();
    await screen.findAllByText("项目.ZIP");
    act(() => {
      useFilesWorkspaceStore.getState().setSelection("p1", [ZIP], ZIP);
      useFilesWorkspaceStore.getState().openInPane("p1", DIR + "\\child", "replace");
    });
    await waitFor(() => expect(useFilesWorkspaceStore.getState().selection.p1).toBeUndefined());
    act(() => {
      useFilesWorkspaceStore.getState().setSelection("p1", [DIR + "\\child\\picked.txt"]);
      useFilesWorkspaceStore.getState().navigate("p1", "up");
    });
    await waitFor(() => expect(useFilesWorkspaceStore.getState().selection.p1).toBeUndefined());
  });

  it("目录详细信息显示手动计算入口，点击前不扫描，普通文件不提供目录统计", async () => {
    mount();
    let menu = await openMenu("资料");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "fw.menu.props" }));
    let dialog = await screen.findByRole("dialog", { name: "fw.props.title" });
    expect(bridge.resourceDiskAnalyze).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "fw.folderSize.calculate" }));
    await waitFor(() => expect(bridge.resourceDiskAnalyze).toHaveBeenCalledWith(DIR + "\\资料", expect.any(String)));
    fireEvent.click(within(dialog).getByRole("button", { name: "common.close" }));
    menu = await openMenu("说明.txt");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "fw.menu.props" }));
    dialog = await screen.findByRole("dialog", { name: "fw.props.title" });
    expect(within(dialog).queryByRole("button", { name: "fw.folderSize.calculate" })).toBeNull();
  });
});
