// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ResourceDiskScanReport } from "../../lib/bridge";

const mocks = vi.hoisted(() => ({ resourceDiskAnalyze: vi.fn(), resourceDiskCancel: vi.fn() }));
vi.mock("../../lib/bridge", () => mocks);
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ locale: "zh-CN", t: (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(" ")}` : key }),
}));
vi.mock("../../i18n/errors", () => ({ localizedErrorMessage: (reason: Error) => reason.message }));

import FolderSizeSummary from "./FolderSizeSummary";

const PATH = "D:\\folder";
function report(overrides: Partial<ResourceDiskScanReport> = {}): ResourceDiskScanReport {
  return { path: PATH, parent: "D:\\", sampledAt: "2026-12-06T00:00:00Z", totalBytes: 1234,
    totalFiles: 3, totalDirs: 2, rootFilesBytes: 10, rootFiles: 1, skippedLinks: 0, skippedErrors: 0,
    truncated: false, cancelled: false, elapsedMs: 100, files: [], folders: [], ...overrides };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function start() { fireEvent.click(screen.getByRole("button", { name: "fw.folderSize.calculate" })); }

beforeEach(() => {
  mocks.resourceDiskAnalyze.mockResolvedValue(report());
  mocks.resourceDiskCancel.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("目录大小统计", () => {
  it("挂载不扫描；显式计算后展示字节和文件/子目录数", async () => {
    render(<FolderSizeSummary path={PATH} />);
    expect(mocks.resourceDiskAnalyze).not.toHaveBeenCalled();
    start();
    await screen.findByText("fw.folderSize.complete");
    expect(mocks.resourceDiskAnalyze).toHaveBeenCalledWith(PATH, expect.any(String));
    expect(screen.getByText(/fw.folderSize.bytes 1,234/)).toBeTruthy();
    expect(screen.getByText("fw.folderSize.files").nextElementSibling?.textContent).toBe("3");
    expect(screen.getByText("fw.folderSize.directories").nextElementSibling?.textContent).toBe("2");
    expect(screen.getByRole("button", { name: "fw.folderSize.recalculate" })).toBeTruthy();
  });

  it.each([{ truncated: true }, { skippedErrors: 2 }, { skippedLinks: 1 }, { excludedProtected: 1 }])(
    "不完整统计 %o 不标成完整总量", async (partial) => {
      mocks.resourceDiskAnalyze.mockResolvedValue(report(partial));
      render(<FolderSizeSummary path={PATH} />);
      start();
      await screen.findByText("fw.folderSize.partial");
      expect(screen.queryByText("fw.folderSize.complete")).toBeNull();
    },
  );

  it("取消发送当前任务ID，等待后端部分结果再结束忙碌状态", async () => {
    const pending = deferred<ResourceDiskScanReport>();
    mocks.resourceDiskAnalyze.mockReturnValue(pending.promise);
    render(<FolderSizeSummary path={PATH} />);
    start();
    const id = mocks.resourceDiskAnalyze.mock.calls[0][1];
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(mocks.resourceDiskCancel).toHaveBeenCalledWith(id));
    expect(screen.getByRole("progressbar")).toBeTruthy();
    await act(async () => pending.resolve(report({ cancelled: true, totalBytes: 12 })));
    await screen.findByText("fw.folderSize.cancelled");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByText(/fw.folderSize.bytes 12/)).toBeTruthy();
  });

  it("取消失败仍可重试，不能假装已经取消", async () => {
    const pending = deferred<ResourceDiskScanReport>();
    mocks.resourceDiskAnalyze.mockReturnValue(pending.promise);
    mocks.resourceDiskCancel.mockRejectedValueOnce(new Error("cancel unavailable"));
    render(<FolderSizeSummary path={PATH} />);
    start();
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "cancel unavailable");
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(mocks.resourceDiskCancel).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("fw.folderSize.cancelled")).toBeNull();
    await act(async () => pending.resolve(report({ cancelled: true })));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("路径切换取消旧任务，旧响应不能覆盖新目录", async () => {
    const first = deferred<ResourceDiskScanReport>();
    mocks.resourceDiskAnalyze.mockReturnValueOnce(first.promise).mockResolvedValueOnce(report({ path: "D:\\next", totalBytes: 99 }));
    const view = render(<FolderSizeSummary path={PATH} />);
    start();
    const oldId = mocks.resourceDiskAnalyze.mock.calls[0][1];
    view.rerender(<FolderSizeSummary path="D:\\next" />);
    expect(mocks.resourceDiskCancel).toHaveBeenCalledWith(oldId);
    start();
    await screen.findByText("fw.folderSize.complete");
    await act(async () => first.resolve(report({ totalBytes: 1000000 })));
    expect(screen.getByText(/fw.folderSize.bytes 99/)).toBeTruthy();
    expect(screen.queryByText(/1,000,000/)).toBeNull();
  });

  it.each(["hide", "unmount"])("离开时 %s 真正取消任务", async (mode) => {
    const pending = deferred<ResourceDiskScanReport>();
    mocks.resourceDiskAnalyze.mockReturnValue(pending.promise);
    const view = render(<FolderSizeSummary path={PATH} active />);
    start();
    const id = mocks.resourceDiskAnalyze.mock.calls[0][1];
    if (mode === "hide") view.rerender(<FolderSizeSummary path={PATH} active={false} />);
    else view.unmount();
    expect(mocks.resourceDiskCancel).toHaveBeenCalledWith(id);
    await act(async () => pending.resolve(report()));
    expect(screen.queryByText("fw.folderSize.complete")).toBeNull();
  });

  it("保护树被排除时解释范围，不展示其内部名称或伪造完整总量", async () => {
    mocks.resourceDiskAnalyze.mockResolvedValue(report({ excludedProtected: 1 }));
    render(<FolderSizeSummary path={PATH} />);
    start();
    await screen.findByText("fw.folderSize.partial");
    expect(screen.getByText("fw.folderSize.protected")).toBeTruthy();
  });

  it("失败后给出错误并可重新计算", async () => {
    mocks.resourceDiskAnalyze.mockRejectedValueOnce(new Error("folder unreadable"));
    render(<FolderSizeSummary path={PATH} />);
    start();
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "folder unreadable");
    start();
    await screen.findByText("fw.folderSize.complete");
  });

  it.each(["\\\\server\\share", "\\\\?\\D:\\folder"])("不支持的路径 %s 清楚说明限制", (path) => {
    render(<FolderSizeSummary path={path} />);
    expect(screen.getByText("fw.folderSize.unsupported")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.resourceDiskAnalyze).not.toHaveBeenCalled();
  });
});
