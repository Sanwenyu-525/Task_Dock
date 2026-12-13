/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fsCompressJobStart: vi.fn(), fsExtractJobStart: vi.fn(), fsPreviewZip: vi.fn(),
  registerFileJob: vi.fn(), finishArchiveFileJob: vi.fn(), pickFolder: vi.fn(), showToast: vi.fn(),
  notifyDirsChanged: vi.fn(), openInPane: vi.fn(() => true), setSelection: vi.fn(), patchTab: vi.fn(),
  state: {} as Record<string, unknown>,
  listeners: new Set<(state: Record<string, unknown>, previous: Record<string, unknown>) => void>(),
  focusResult: vi.fn(),
}));
vi.mock("../../lib/bridge", () => ({
  fsCompressJobStart: mocks.fsCompressJobStart, fsExtractJobStart: mocks.fsExtractJobStart, fsPreviewZip: mocks.fsPreviewZip,
}));
vi.mock("../../lib/filesWorkspace/fileJobs", () => ({ registerFileJob: mocks.registerFileJob, finishArchiveFileJob: mocks.finishArchiveFileJob }));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({ pickFolder: mocks.pickFolder }));
vi.mock("../../store/useFilesWorkspaceStore", () => ({
  useFilesWorkspaceStore: {
    getState: () => mocks.state,
    subscribe: (listener: (state: Record<string, unknown>, previous: Record<string, unknown>) => void) => {
      mocks.listeners.add(listener);
      return () => { mocks.listeners.delete(listener); };
    },
  },
}));
vi.mock("../../store/useUiStore", () => ({ useUiStore: (selector: (state: unknown) => unknown) => selector({ showToast: mocks.showToast }) }));
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ""}`, locale: "zh-CN" }),
}));

import FileArchiveDialog from "./FileArchiveDialog";
import { useFileArchiveActions } from "./useFileArchiveActions";

const DIR = "D:\\zip-source";
const ZIP = DIR + "\\项目.zip";
const source = { stateKey: "global", paneId: "p1", tabId: "t1", dir: DIR };
const output = { path: DIR + "\\项目 (2)", entryCount: 2, totalBytes: 1024 };
const preview = { entries: ["章节/", "章节/第一章.txt"], entryCount: 3, totalBytes: 1024, sourceVersion: "zip-source-v1" };

function setup(paths = [ZIP]) {
  mocks.state = {
    stateKey: "global", activePaneId: "p1",
    panes: { p1: { activeTabId: "t1", tabs: [{ tabId: "t1", path: DIR }] } },
    selection: { p1: { paths } },
    notifyDirsChanged: mocks.notifyDirsChanged, openInPane: mocks.openInPane, setSelection: mocks.setSelection, patchTab: mocks.patchTab,
  };
}

function publishState(patch: Record<string, unknown>) {
  const previous = mocks.state;
  mocks.state = { ...previous, ...patch };
  for (const listener of mocks.listeners) listener(mocks.state, previous);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function action(hook: ReturnType<typeof renderHook<ReturnType<typeof useFileArchiveActions>, { identity: string; available: boolean }>>, key: string, paths = [ZIP], file = true) {
  const item = hook.result.current.menuItems(paths, source, file).find((item) => item.key === key)!;
  act(() => item.onSelect?.());
}

function mountHook() {
  return renderHook(({ identity, available }) => useFileArchiveActions(identity, available, mocks.focusResult), { initialProps: { identity: "project-1", available: true } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listeners.clear();
  setup();
  mocks.fsCompressJobStart.mockReset().mockResolvedValue({ id: "compress-1" });
  mocks.fsExtractJobStart.mockReset().mockResolvedValue({ id: "extract-1" });
  mocks.fsPreviewZip.mockReset().mockResolvedValue(preview);
  mocks.finishArchiveFileJob.mockReset().mockResolvedValue({ job: { status: "completed" }, result: output, report: null });
  mocks.pickFolder.mockReset().mockResolvedValue({ status: "ok", path: "E:\\解压目标" });
});
afterEach(cleanup);

describe("ZIP 归档交互和异步现场保护", () => {
  it("文件、目录、多选可压缩；仅单个 ZIP 普通文件显示解压入口", () => {
    const hook = mountHook();
    expect(hook.result.current.menuItems([DIR + "\\说明.txt"], source, true).map((item) => item.key)).toEqual(["createZip"]);
    expect(hook.result.current.menuItems([ZIP], source, false).map((item) => item.key)).toEqual(["createZip"]);
    expect(hook.result.current.menuItems([ZIP, DIR + "\\说明.txt"], source, true).map((item) => item.key)).toEqual(["createZip"]);
    expect(hook.result.current.menuItems([DIR + "\\ARCHIVE.ZIP"], source, true).map((item) => item.key)).toEqual(["createZip", "extractZip", "extractZipTo"]);
  });

  it("压缩只入队一次，按真实返回路径刷新并选中产物", async () => {
    const hook = mountHook();
    action(hook, "createZip");
    action(hook, "createZip");
    await waitFor(() => expect(mocks.setSelection).toHaveBeenCalledWith("p1", [output.path], output.path));
    expect(mocks.fsCompressJobStart).toHaveBeenCalledTimes(1);
    expect(mocks.fsCompressJobStart).toHaveBeenCalledWith([ZIP]);
    expect(mocks.registerFileJob).toHaveBeenCalledWith({ id: "compress-1" });
    expect(mocks.notifyDirsChanged).toHaveBeenCalledWith([DIR]);
    expect(mocks.showToast).toHaveBeenCalledWith(expect.stringContaining(output.path.replaceAll("\\", "\\\\")), { kind: "success" });
  });

  it.each([
    ["createZip", "compress-1", "fw.archive.created"],
    ["extractZip", "extract-1", "fw.archive.extracted"],
  ] as const)("切换项目再返回后，旧 %s 任务只提示完成，不接管文件选择", async (key, jobId, toastKey) => {
    const completion = deferred<{ job: { status: string }; result: typeof output; report: null }>();
    mocks.finishArchiveFileJob.mockReturnValueOnce(completion.promise);
    const hook = mountHook();
    action(hook, key);
    if (key === "extractZip") {
      await waitFor(() => expect(hook.result.current.dialog.pending).not.toBeNull());
      act(() => hook.result.current.dialog.onConfirm());
    }
    await waitFor(() => expect(mocks.finishArchiveFileJob).toHaveBeenCalledWith(jobId));

    hook.rerender({ identity: "project-2", available: true });
    hook.rerender({ identity: "project-1", available: true });
    await act(async () => {
      completion.resolve({ job: { status: "completed" }, result: output, report: null });
    });

    expect(mocks.notifyDirsChanged).toHaveBeenCalledWith([DIR]);
    expect(mocks.showToast).toHaveBeenCalledWith(expect.stringContaining(toastKey), { kind: "success" });
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(mocks.openInPane).not.toHaveBeenCalled();
  });

  it.each([
    ["createZip", DIR, "fw.archive.created"],
    ["extractZipTo", "E:\\解压目标", "fw.archive.extracted"],
  ] as const)("队列 %s 执行期间切走标签再切回，只软刷新，不定位或聚焦", async (key, destination, toastKey) => {
    const waiting = deferred<{ job: { status: string }; result: typeof output; report: null }>();
    mocks.finishArchiveFileJob.mockReturnValueOnce(waiting.promise);
    const hook = mountHook();
    action(hook, key);
    if (key === "extractZipTo") {
      await waitFor(() => expect(hook.result.current.dialog.pending?.parent).toBe(destination));
      act(() => hook.result.current.dialog.onConfirm());
    }
    await waitFor(() => expect(mocks.finishArchiveFileJob).toHaveBeenCalledTimes(1));

    const originalPanes = mocks.state.panes;
    act(() => {
      publishState({
        panes: { p1: { activeTabId: "t2", tabs: [{ tabId: "t1", path: DIR }, { tabId: "t2", path: "E:\\other" }] } },
      });
      publishState({ panes: originalPanes });
    });
    const entries = () => hook.result.current.menuItems([ZIP], source, true);
    expect(hook.result.current.status).toBe(key === "createZip" ? "compressing" : "extracting");
    expect(entries().every((item) => item.disabled)).toBe(true);
    const previewCalls = mocks.fsPreviewZip.mock.calls.length;
    action(hook, "createZip");
    action(hook, "extractZip");
    expect(mocks.fsCompressJobStart).toHaveBeenCalledTimes(key === "createZip" ? 1 : 0);
    expect(mocks.fsExtractJobStart).toHaveBeenCalledTimes(key === "extractZipTo" ? 1 : 0);
    expect(mocks.fsPreviewZip).toHaveBeenCalledTimes(previewCalls);
    await act(async () => {
      waiting.resolve({ job: { status: "completed" }, result: { ...output, path: destination + "\\项目 (2)" }, report: null });
    });
    expect(hook.result.current.status).toBeNull();
    expect(entries().every((item) => !item.disabled)).toBe(true);

    expect(mocks.notifyDirsChanged).toHaveBeenCalledWith([destination]);
    expect(mocks.showToast).toHaveBeenCalledWith(expect.stringContaining(toastKey), { kind: "success" });
    expect(mocks.openInPane).not.toHaveBeenCalled();
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(mocks.patchTab).not.toHaveBeenCalled();
    expect(mocks.focusResult).not.toHaveBeenCalled();
    expect(mocks.listeners.size).toBe(0);
  });

  it("解压先提供条目/大小/目标预览，确认后才入队", async () => {
    const hook = mountHook();
    action(hook, "extractZip");
    await waitFor(() => expect(hook.result.current.dialog.pending?.preview).toEqual(preview));
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
    expect(mocks.pickFolder).not.toHaveBeenCalled();
    const view = render(<FileArchiveDialog {...hook.result.current.dialog} />);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("章节/第一章.txt")).toBeTruthy();
    expect(screen.getByText("fw.archive.destinationLabel").nextElementSibling).toHaveProperty("textContent", DIR);
    expect(screen.getByText("fw.archive.newFolderLabel").nextElementSibling).toHaveProperty("textContent", "项目");
    expect(screen.getByText((value) => value.startsWith("fw.archive.summary"))).toHaveProperty("textContent", expect.stringContaining('"count":3'));
    expect(screen.getByText((value) => value.startsWith("fw.archive.more"))).toHaveProperty("textContent", expect.stringContaining('"count":1'));
    fireEvent.click(screen.getByRole("button", { name: "fw.archive.confirm" }));
    await waitFor(() => expect(mocks.fsExtractJobStart).toHaveBeenCalledWith(ZIP, DIR, preview.sourceVersion));
    view.rerender(<FileArchiveDialog {...hook.result.current.dialog} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("选择目标父目录后在该目录建同名独立目录，完成定位实际重命名结果", async () => {
    const path = "E:\\解压目标\\项目 (3)";
    mocks.finishArchiveFileJob.mockResolvedValue({ job: { status: "completed" }, result: { ...output, path }, report: null });
    const hook = mountHook();
    action(hook, "extractZipTo");
    await waitFor(() => expect(hook.result.current.dialog.pending?.parent).toBe("E:\\解压目标"));
    act(() => hook.result.current.dialog.onConfirm());
    await waitFor(() => expect(mocks.setSelection).toHaveBeenCalledWith("p1", [path], path));
    expect(mocks.fsExtractJobStart).toHaveBeenCalledWith(ZIP, "E:\\解压目标", preview.sourceVersion);
    expect(mocks.notifyDirsChanged).toHaveBeenCalledWith(["E:\\解压目标"]);
    expect(mocks.openInPane).toHaveBeenCalledWith("p1", "E:\\解压目标", "replace");
  });

  it("切离再回到同一项目后，旧 ZIP 预览不会重新打开确认框", async () => {
    const oldPreview = deferred<typeof preview>();
    mocks.fsPreviewZip.mockReturnValueOnce(oldPreview.promise);
    const hook = mountHook();
    action(hook, "extractZip");
    expect(hook.result.current.status).toBe("previewing");

    hook.rerender({ identity: "project-1", available: false });
    hook.rerender({ identity: "project-1", available: true });
    await act(async () => { oldPreview.resolve(preview); });

    expect(hook.result.current.dialog.pending).toBeNull();
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
    action(hook, "extractZip");
    await waitFor(() => expect(hook.result.current.dialog.pending?.preview).toEqual(preview));
  });

  it("失效的 ZIP 预览立即让出逻辑锁，切回后旧回执不干扰当前预览", async () => {
    const oldA = deferred<typeof preview>();
    const oldB = deferred<typeof preview>();
    const currentA = deferred<typeof preview>();
    mocks.fsPreviewZip.mockReturnValueOnce(oldA.promise).mockReturnValueOnce(oldB.promise).mockReturnValueOnce(currentA.promise);
    const hook = mountHook();
    action(hook, "extractZip");
    expect(mocks.listeners.size).toBe(1);

    const dirB = "E:/zip-other";
    const zipB = dirB + "/other.zip";
    act(() => publishState({
      panes: { p1: { activeTabId: "t1", tabs: [{ tabId: "t1", path: dirB }] } },
      selection: { p1: { paths: [zipB] } },
    }));
    expect(hook.result.current.status).toBeNull();
    expect(mocks.listeners.size).toBe(0);
    const actionB = hook.result.current.menuItems([zipB], { ...source, dir: dirB }, true)
      .find((item) => item.key === "extractZip")!;
    expect(actionB.disabled).toBe(false);
    act(() => actionB.onSelect?.());
    expect(mocks.fsPreviewZip).toHaveBeenLastCalledWith(zipB);

    act(() => publishState({
      panes: { p1: { activeTabId: "t1", tabs: [{ tabId: "t1", path: DIR }] } },
      selection: { p1: { paths: [ZIP] } },
    }));
    action(hook, "extractZip");
    expect(mocks.fsPreviewZip).toHaveBeenCalledTimes(3);
    expect(mocks.listeners.size).toBe(1);

    await act(async () => { oldA.resolve(preview); oldB.reject(new Error("旧目录读取错误")); });
    expect(hook.result.current.status).toBe("previewing");
    expect(hook.result.current.dialog.pending).toBeNull();
    expect(mocks.listeners.size).toBe(1);
    expect(mocks.showToast).not.toHaveBeenCalled();
    const latest = { ...preview, sourceVersion: "zip-source-current" };
    await act(async () => { currentA.resolve(latest); });
    expect(hook.result.current.dialog.pending?.preview).toEqual(latest);
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
  });

  it("选择解压目录期间切换项目，旧选择返回后不会启动预览", async () => {
    const oldPick = deferred<{ status: "ok"; path: string }>();
    mocks.pickFolder.mockReturnValueOnce(oldPick.promise);
    const hook = mountHook();
    action(hook, "extractZipTo");
    expect(mocks.pickFolder).toHaveBeenCalledTimes(1);

    hook.rerender({ identity: "project-2", available: true });
    hook.rerender({ identity: "project-1", available: true });
    await act(async () => { oldPick.resolve({ status: "ok", path: "E:\\archive-target" }); });

    expect(mocks.fsPreviewZip).not.toHaveBeenCalled();
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(hook.result.current.dialog.pending).toBeNull();
    expect(hook.result.current.status).toBeNull();
  });

  it("选择目标取消、预览取消均不写文件或改变导航", async () => {
    mocks.pickFolder.mockResolvedValue({ status: "cancelled" });
    const hook = mountHook();
    action(hook, "extractZipTo");
    await waitFor(() => expect(hook.result.current.status).toBeNull());
    expect(mocks.fsPreviewZip).not.toHaveBeenCalled();
    action(hook, "extractZip");
    await waitFor(() => expect(hook.result.current.dialog.pending).not.toBeNull());
    act(() => hook.result.current.dialog.onClose());
    expect(hook.result.current.dialog.pending).toBeNull();
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
    expect(mocks.openInPane).not.toHaveBeenCalled();
  });

  it("后台拒绝预览后发生变化的 ZIP，显示重预览提示且重新确认携带新身份", async () => {
    mocks.fsExtractJobStart.mockRejectedValueOnce(new Error("ZIP 在预览后发生变化，请重新预览后解压"));
    mocks.fsPreviewZip.mockResolvedValueOnce(preview).mockResolvedValueOnce({ ...preview, sourceVersion: "zip-source-v2" });
    const hook = mountHook();
    action(hook, "extractZip");
    await waitFor(() => expect(hook.result.current.dialog.pending).not.toBeNull());
    act(() => hook.result.current.dialog.onConfirm());
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(expect.stringContaining("请重新预览后解压"), { kind: "error" }));
    expect(mocks.fsExtractJobStart).toHaveBeenCalledWith(ZIP, DIR, "zip-source-v1");
    expect(mocks.registerFileJob).not.toHaveBeenCalled();
    expect(mocks.notifyDirsChanged).not.toHaveBeenCalled();
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(hook.result.current.dialog.pending).toBeNull();
    action(hook, "extractZip");
    await waitFor(() => expect(hook.result.current.dialog.pending?.preview.sourceVersion).toBe("zip-source-v2"));
    act(() => hook.result.current.dialog.onConfirm());
    await waitFor(() => expect(mocks.fsExtractJobStart).toHaveBeenLastCalledWith(ZIP, DIR, "zip-source-v2"));
  });

  it("目标目录不可用和非法 ZIP 预览失败显示原因，保持原目录", async () => {
    mocks.pickFolder.mockResolvedValue({ status: "invalid", path: "E:\\gone", reason: "notFound" });
    const hook = mountHook();
    action(hook, "extractZipTo");
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(expect.stringContaining("notFound"), { kind: "error" }));
    mocks.fsPreviewZip.mockRejectedValue(new Error("ZIP_ENTRY_TRAVERSAL"));
    action(hook, "extractZip");
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(expect.stringContaining("ZIP_ENTRY_TRAVERSAL"), { kind: "error" }));
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
    expect(mocks.openInPane).not.toHaveBeenCalled();
  });

  it("预览期间切换标签后，晚到响应不打开确认框", async () => {
    const waiting = deferred<typeof preview>();
    mocks.fsPreviewZip.mockReturnValue(waiting.promise);
    const hook = mountHook();
    action(hook, "extractZip");
    mocks.state.panes = { p1: { activeTabId: "t2", tabs: [{ tabId: "t1", path: DIR }, { tabId: "t2", path: "E:\\other" }] } };
    await act(async () => waiting.resolve(preview));
    expect(hook.result.current.dialog.pending).toBeNull();
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
  });

  it("预览期间切换标签后，不显示旧 ZIP 读取错误", async () => {
    const waiting = deferred<typeof preview>();
    mocks.fsPreviewZip.mockReturnValue(waiting.promise);
    const hook = mountHook();
    action(hook, "extractZip");
    expect(mocks.fsPreviewZip).toHaveBeenCalledWith(ZIP);
    mocks.state.panes = { p1: { activeTabId: "t2", tabs: [{ tabId: "t1", path: DIR }, { tabId: "t2", path: "E:\\other" }] } };
    await act(async () => waiting.reject(new Error("old ZIP read failed")));
    expect(hook.result.current.status).toBeNull();
    expect(hook.result.current.dialog.pending).toBeNull();
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
  });

  it.each([false, true])("同标签切走又返回后不得使用旧 ZIP 回执（已显示：%s）", async (shown) => {
    const waiting = deferred<typeof preview>();
    if (!shown) mocks.fsPreviewZip.mockReturnValueOnce(waiting.promise);
    const hook = mountHook();
    action(hook, "extractZip");
    if (shown) await waitFor(() => expect(hook.result.current.dialog.pending).not.toBeNull());
    const originalPanes = mocks.state.panes;
    const originalSelection = mocks.state.selection;
    act(() => {
      publishState({
        panes: { p1: { activeTabId: "t1", tabs: [{ tabId: "t1", path: "E:\\other" }] } },
        selection: { p1: { paths: [] } },
      });
      publishState({ panes: originalPanes, selection: originalSelection });
    });
    if (!shown) await act(async () => waiting.resolve(preview));
    expect(hook.result.current.dialog.pending).toBeNull();
    act(() => hook.result.current.dialog.onConfirm());
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
    expect(mocks.listeners.size).toBe(0);

    action(hook, "extractZip");
    await waitFor(() => expect(hook.result.current.dialog.pending).not.toBeNull());
    expect(mocks.fsPreviewZip).toHaveBeenCalledTimes(2);
  });

  it("确认前选区变化后不会解压旧对象", async () => {
    const hook = mountHook();
    action(hook, "extractZip");
    await waitFor(() => expect(hook.result.current.dialog.pending).not.toBeNull());
    mocks.state.selection = { p1: { paths: [DIR + "\\别的文件.zip"] } };
    act(() => hook.result.current.dialog.onConfirm());
    expect(mocks.fsExtractJobStart).not.toHaveBeenCalled();
    expect(hook.result.current.dialog.pending).toBeNull();
  });

  it.each(["project", "directory", "selection", "hidden", "search", "filter"])("压缩完成后 %s 变化时只刷新实际目录，不覆盖新现场", async (change) => {
    const waiting = deferred<unknown>();
    mocks.finishArchiveFileJob.mockReturnValue(waiting.promise);
    const hook = mountHook();
    action(hook, "createZip");
    await waitFor(() => expect(mocks.finishArchiveFileJob).toHaveBeenCalled());
    if (change === "project") hook.rerender({ identity: "project-2", available: true });
    if (change === "hidden") hook.rerender({ identity: "project-1", available: false });
    if (change === "directory") mocks.state.panes = { p1: { activeTabId: "t1", tabs: [{ tabId: "t1", path: "E:\\other" }] } };
    if (change === "selection") mocks.state.selection = { p1: { paths: [DIR + "\\other.txt"] } };
    if (change === "search" || change === "filter") {
      mocks.state.panes = { p1: { activeTabId: "t1", tabs: [{ tabId: "t1", path: DIR, [change]: change === "search" ? "新条件" : "folder" }] } };
    }
    await act(async () => waiting.resolve({ job: { status: "completed" }, result: output, report: null }));
    expect(mocks.notifyDirsChanged).toHaveBeenCalledWith([DIR]);
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(mocks.openInPane).not.toHaveBeenCalled();
    expect(mocks.patchTab).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "failed"])("队列 %s 不报告成功，不产生虚构产物", async (status) => {
    mocks.finishArchiveFileJob.mockResolvedValue({
      job: { status, failures: [] },
      result: null, report: { entries: [{ status: "failed", reason: "ARCHIVE_ACCESS_DENIED" }] },
    });
    const hook = mountHook();
    action(hook, "createZip");
    await waitFor(() => expect(hook.result.current.status).toBeNull());
    expect(mocks.showToast).toHaveBeenCalledWith(expect.any(String), { kind: status === "cancelled" ? "warning" : "error" });
    expect(mocks.showToast).not.toHaveBeenCalledWith(expect.any(String), { kind: "success" });
    if (status === "failed") expect(mocks.showToast).toHaveBeenCalledWith(expect.stringContaining("ARCHIVE_ACCESS_DENIED"), { kind: "error" });
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(mocks.notifyDirsChanged).not.toHaveBeenCalled();
  });

  it.each([
    ["createZip", DIR],
    ["extractZipTo", "E:\\解压目标"],
  ] as const)("队列 %s 已完成但缺少结果时仅提示并刷新已知目录，不定位产物", async (key, destination) => {
    mocks.finishArchiveFileJob.mockResolvedValue({
      job: { status: "completed", failures: [] },
      result: null,
      report: null,
    });
    const hook = mountHook();
    action(hook, key);
    if (key === "extractZipTo") {
      await waitFor(() => expect(hook.result.current.dialog.pending?.parent).toBe(destination));
      act(() => hook.result.current.dialog.onConfirm());
    }

    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      expect.stringContaining("fw.archive.completedDetailsUnavailable"),
      { kind: "warning" },
    ));
    expect(mocks.notifyDirsChanged.mock.calls).toEqual([[[destination]]]);
    expect(mocks.showToast).not.toHaveBeenCalledWith(expect.any(String), { kind: "success" });
    expect(mocks.showToast).not.toHaveBeenCalledWith(expect.any(String), { kind: "error" });
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(mocks.openInPane).not.toHaveBeenCalled();
    expect(mocks.patchTab).not.toHaveBeenCalled();
  });
});
