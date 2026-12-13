/**
 * @vitest-environment jsdom
 */
//! P1：文件夹对比复制失败/部分成功时，必须保留确认区与勾选项，不能整体清空。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

afterEach(() => cleanup());

const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }));

vi.mock("../../store/useUiStore", () => ({
  useUiStore: (selector: (state: { showToast: typeof showToast }) => unknown) => selector({ showToast }),
}));

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string, params?: Record<string, unknown>) => params
      ? key + ":" + JSON.stringify(params)
      : key,
  }),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return { ...actual, fsListDir: vi.fn(), fsHashFiles: vi.fn(), fsPreviewOperation: vi.fn() };
});

import { fsHashFiles, fsListDir, fsPreviewOperation, type FsEntry, type FsOpReport } from "../../lib/bridge";
import FolderCompareDialog, { type CompareRequest } from "./FolderCompareDialog";
import * as compareApi from "../../lib/filesWorkspace/folderCompare";

const listDir = vi.mocked(fsListDir);
const hashFiles = vi.mocked(fsHashFiles);

const entry = (name: string, size: number): FsEntry => ({
  name,
  kind: "file",
  ext: "txt",
  size,
  modifiedMs: 1,
  hidden: false,
  category: "text",
});

const request: CompareRequest = {
  sourceDir: "D:\\a",
  sourceLabel: "A",
  targets: [{ paneId: "p2", label: "B", dir: "D:\\b" }],
};

const failedReport: FsOpReport = {
  operationId: "op-1",
  attempted: 1,
  ok: 0,
  failed: 1,
  skipped: 0,
  partial: 0,
  entries: [
    {
      source: "D:\\a\\left.txt",
      target: "D:\\b\\left.txt",
      status: "failed",
      reason: "denied",
      code: "FS_OP_ACCESS_DENIED",
      stage: "transfer",
    },
  ],
};

beforeEach(() => {
  showToast.mockClear();
  hashFiles.mockReset();
  vi.mocked(fsPreviewOperation).mockReset();
  listDir.mockReset();
  listDir.mockImplementation(async (path: string) => ({
    path,
    entries: path === request.sourceDir ? [entry("left.txt", 10)] : [entry("right.txt", 20)],
    scanned: 1,
    nextOffset: 1,
    hasMore: false,
  }));
});

describe("FolderCompareDialog P1 复制结果门禁", () => {
  it.each([true, false])("对比复制单侧目录先递归扫描，再确认（预演完整：%s）", async (complete) => {
    listDir.mockImplementation(async (path) => ({
      path,
      entries: path === request.sourceDir ? [{ ...entry("bulk", 0), kind: "dir" }] : [],
      scanned: path === request.sourceDir ? 1 : 0,
      nextOffset: path === request.sourceDir ? 1 : 0,
      hasMore: false,
    }));
    vi.mocked(fsPreviewOperation).mockResolvedValue({
      effect: "copy", items: 1201, files: 1200, dirs: 1, bytes: 2048,
      conflicts: [], inaccessible: [], duplicates: [], warnings: [], complete,
    });
    const onCopy = vi.fn().mockResolvedValue({
      ...failedReport, ok: 1, failed: 0, entries: [],
    });
    render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);
    const [rowSelection] = await screen.findAllByRole("checkbox");
    fireEvent.click(rowSelection);
    fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
    fireEvent.click(screen.getByRole("button", { name: "fw.opPreview.title" }));

    await waitFor(() => expect(fsPreviewOperation).toHaveBeenCalledExactlyOnceWith(
      ["D:\\a\\bulk"], request.targets[0].dir, "copy",
    ));
    expect(onCopy).not.toHaveBeenCalled();
    if (!complete) {
      await waitFor(() => expect(showToast).toHaveBeenCalledWith("fw.opPreview.incomplete", { kind: "warning" }));
      expect(screen.queryByRole("button", { name: "fw.compare.confirmCopy" })).toBeNull();
      return;
    }
    expect(await screen.findByText(/fw.opPreview.willCopy:.*1201/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));
    await waitFor(() => expect(onCopy).toHaveBeenCalledExactlyOnceWith(["D:\\a\\bulk"], request.targets[0].dir));
  });

  it("双向预演第二侧不可访问时，两边都不复制", async () => {
    listDir.mockImplementation(async (path) => ({
      path,
      entries: [{ ...entry(path === request.sourceDir ? "left-dir" : "right-dir", 0), kind: "dir" }],
      scanned: 1, nextOffset: 1, hasMore: false,
    }));
    const full = {
      effect: "copy" as const, items: 33, files: 32, dirs: 1, bytes: 2048,
      conflicts: [], inaccessible: [], duplicates: [], warnings: [], complete: true,
    };
    let finishSecond: (report: Awaited<ReturnType<typeof fsPreviewOperation>>) => void = () => { throw new Error("missing preview"); };
    vi.mocked(fsPreviewOperation).mockResolvedValueOnce(full).mockImplementationOnce(() =>
      new Promise((resolve) => { finishSecond = resolve; }),
    );
    const onCopy = vi.fn();
    render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);
    await screen.findByText("right-dir");
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
    fireEvent.click(screen.getByRole("button", { name: "fw.opPreview.title" }));
    await waitFor(() => expect(fsPreviewOperation).toHaveBeenNthCalledWith(2, ["D:\\b\\right-dir"], "D:\\a", "copy"));
    expect(fsPreviewOperation).toHaveBeenNthCalledWith(1, ["D:\\a\\left-dir"], "D:\\b", "copy");
    expect(onCopy).not.toHaveBeenCalled();
    await act(async () => { finishSecond({ ...full, inaccessible: ["D:\\b\\right-dir"] }); });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("fw.opPreview.incomplete", { kind: "warning" }));
    expect(screen.queryByRole("button", { name: "fw.compare.confirmCopy" })).toBeNull();
    expect(onCopy).not.toHaveBeenCalled();
  });


  it.each(["source", "target"])("任一目录变化后不能复用原预演（变化侧：%s）", async (side) => {
    const moved = {
      ...request,
      sourceDir: side === "source" ? "D:\\moved-source" : request.sourceDir,
      targets: [{ ...request.targets[0], dir: side === "target" ? "D:\\moved-target" : request.targets[0].dir }],
    };
    listDir.mockImplementation(async (path) => ({
      path,
      entries: path === request.sourceDir || path === moved.sourceDir ? [{ ...entry("bulk", 0), kind: "dir" }] : [],
      scanned: 1, nextOffset: 1, hasMore: false,
    }));
    vi.mocked(fsPreviewOperation).mockResolvedValue({
      effect: "copy", items: 33, files: 32, dirs: 1, bytes: 2048,
      conflicts: [], inaccessible: [], duplicates: [], warnings: [], complete: true,
    });
    const onCopy = vi.fn().mockResolvedValue({ ...failedReport, ok: 1, failed: 0, entries: [] });
    const onClose = vi.fn();
    const view = render(<FolderCompareDialog request={request} onClose={onClose} onCopy={onCopy} />);
    const previewSelected = async () => {
      const [rowSelection] = await screen.findAllByRole("checkbox");
      fireEvent.click(rowSelection);
      fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
      fireEvent.click(screen.getByRole("button", { name: "fw.opPreview.title" }));
      await screen.findByText(/fw.opPreview.willCopy:.*33/);
    };

    await previewSelected();
    view.rerender(<FolderCompareDialog request={moved} onClose={onClose} onCopy={onCopy} />);
    expect(screen.queryByRole("button", { name: "fw.compare.confirmCopy" })).toBeNull();
    expect(onCopy).not.toHaveBeenCalled();

    await previewSelected();
    expect(fsPreviewOperation).toHaveBeenNthCalledWith(2, [moved.sourceDir + "\\bulk"], moved.targets[0].dir, "copy");
    fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));
    await waitFor(() => expect(onCopy).toHaveBeenCalledExactlyOnceWith([moved.sourceDir + "\\bulk"], moved.targets[0].dir));
  });

  it("展示真实大小写名称，同时禁用差异复制", async () => {
    listDir.mockImplementation(async (path) => ({
      path,
      entries: path === request.sourceDir ? [entry("A.txt", 10), entry("a.txt", 20)] : [entry("else.txt", 30)],
      scanned: 2, nextOffset: 2, hasMore: false,
    }));
    const onCopy = vi.fn();
    render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);

    expect((await screen.findByRole("alert")).textContent).toContain("fw.compare.caseConflict");
    expect(screen.getByText("A.txt", { exact: true })).toBeTruthy();
    expect(screen.getByText("a.txt", { exact: true })).toBeTruthy();
    const copy = screen.getByRole("button", { name: /fw.compare.copySelected/ });
    expect((copy as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(copy);
    expect(onCopy).not.toHaveBeenCalled();
  });
  it("复制失败时保留确认区与失败项勾选，而不是无条件清空", async () => {
    const onCopy = vi.fn().mockResolvedValue(failedReport);
    render(
      <FolderCompareDialog
        request={request}
        onClose={vi.fn()}
        onCopy={onCopy}
      />,
    );

    await waitFor(() => expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "fw.compare.confirmCopy" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

    await waitFor(() => expect(onCopy).toHaveBeenCalledTimes(1));
    expect(onCopy).toHaveBeenCalledWith(["D:\\a\\left.txt"], "D:\\b");
    expect(screen.getByRole("button", { name: "fw.compare.confirmCopy" })).toBeTruthy();
    expect((screen.getAllByRole("checkbox")[0] as HTMLInputElement).checked).toBe(true);
  });
});

it("没有逐项结果也没有成功计数时保留确认，不提示复制成功", async () => {
  const onCopy = vi.fn().mockResolvedValue({ ...failedReport, attempted: 0, failed: 0, entries: [] });
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /left\.txt/ }));
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  expect(showToast).toHaveBeenCalledWith(expect.stringContaining("fw.compare.copyNotConfirmed"), { kind: "error" });
  expect(screen.getByRole("button", { name: "fw.compare.confirmCopy" })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /left\.txt/ }).checked).toBe(true);
});


it("无逐项回执但汇总确认全部成功时照常清除选区", async () => {
  const onCopy = vi.fn().mockResolvedValue({ ...failedReport, ok: 1, failed: 0, entries: [] });
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /left\.txt/ }));
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

  await waitFor(() => expect(showToast).toHaveBeenCalledWith('fw.compare.copyDone:{"count":1}', { kind: "success" }));
  expect(onCopy).toHaveBeenCalledExactlyOnceWith(["D:\\a\\left.txt"], "D:\\b");
  expect(screen.queryByRole("button", { name: "fw.compare.confirmCopy" })).toBeNull();
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /left\.txt/ }).checked).toBe(false);
});


it("仅收到一项逐项成功时，重扫并保留未确认项，不提示全部完成", async () => {
  const sources = [entry("left.txt", 10), entry("other.txt", 20)];
  let destination: FsEntry[] = [];
  listDir.mockImplementation(async (path) => {
    const entries = path === request.sourceDir ? sources : destination;
    return { path, entries, scanned: entries.length, nextOffset: entries.length, hasMore: false };
  });
  const onCopy = vi.fn(async (): Promise<FsOpReport> => {
    destination = [sources[0]];
    return {
      ...failedReport, attempted: 2, ok: 1, failed: 0,
      entries: [{ source: "D:\\a\\left.txt", target: "D:\\b\\left.txt", status: "ok",
        reason: null, code: null, stage: null }],
    };
  });
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /left\.txt/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /other\.txt/ }));
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

  await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining("fw.compare.copyNotConfirmed"), { kind: "error" }));
  expect(showToast).not.toHaveBeenCalledWith(expect.stringContaining("fw.compare.copyDone"), expect.anything());
  expect(onCopy).toHaveBeenCalledExactlyOnceWith(["D:\\a\\left.txt", "D:\\a\\other.txt"], "D:\\b");
  expect(listDir.mock.calls.filter(([path]) => path === "D:\\b")).toHaveLength(2);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /other\.txt/ }).checked).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "fw.compare.confirmCopy" }).disabled).toBe(false);
});

it.each([false, true])("混合失败与跳过回执，仅汇总也缺项才补充未确认提示（完整：%s）", async (completeSummary) => {
  const sources = [entry("denied.txt", 10), entry("skipped.txt", 20), entry("other.txt", 30)];
  listDir.mockImplementation(async (path) => {
    const entries = path === request.sourceDir ? sources : [];
    return { path, entries, scanned: entries.length, nextOffset: entries.length, hasMore: false };
  });
  const onCopy = vi.fn().mockResolvedValue({
    ...failedReport, attempted: 3, failed: completeSummary ? 2 : 1, skipped: 1,
    entries: [{ ...failedReport.entries![0], source: "D:\\a\\denied.txt", target: "D:\\b\\denied.txt" }],
  });
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /denied\.txt/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /skipped\.txt/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /other\.txt/ }));
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

  const summary = "fw.compare.copyPartial:" + JSON.stringify({ ok: 0, failed: completeSummary ? 2 : 1, partial: 0, skipped: 1 });
  await waitFor(() => expect(showToast).toHaveBeenCalledWith(
    completeSummary ? summary : summary + " fw.compare.copyNotConfirmed", { kind: "error" },
  ));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /other\.txt/ }).checked).toBe(true);
  expect(listDir.mock.calls.filter(([path]) => path === "D:\\b")).toHaveLength(2);
});

it("保留失败确认，但重扫不完整时不允许再次复制", async () => {
  const onCopy = vi.fn(async () => {
    listDir.mockRejectedValue(new Error("read failed"));
    return failedReport;
  });
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);

  await screen.findByText("left.txt");
  fireEvent.click(screen.getAllByRole("checkbox")[0]);
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

  expect((await screen.findByText(/^fw\.compare\.incomplete(?:\s|$)/)).getAttribute("role")).toBe("alert");
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "fw.compare.confirmCopy" });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(onCopy).toHaveBeenCalledTimes(1);
});

it.each([false, true])("复制时目标出现同名项，重扫并单独报告跳过（其他项成功：%s）", async (otherSucceeded) => {
  const sources = [entry("left.txt", 10), ...(otherSucceeded ? [entry("other.txt", 20)] : [])];
  let destination: FsEntry[] = [];
  listDir.mockImplementation(async (path) => {
    const entries = path === request.sourceDir ? sources : destination;
    return { path, entries, scanned: entries.length, nextOffset: entries.length, hasMore: false };
  });
  const onCopy = vi.fn(async (): Promise<FsOpReport> => {
    destination = [entry("left.txt", 99), ...sources.slice(1)];
    return {
      ...failedReport, attempted: sources.length, ok: Number(otherSucceeded), failed: 0, skipped: 1,
      entries: [
        { source: "D:\\a\\left.txt", target: null, status: "skipped", reason: "已存在", code: null, stage: null },
        ...(otherSucceeded ? [{ source: "D:\\a\\other.txt", target: "D:\\b\\other.txt", status: "ok" as const, reason: null, code: null, stage: null }] : []),
      ],
    };
  });
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /left\.txt/ }));
  if (otherSucceeded) fireEvent.click(screen.getByRole("checkbox", { name: /other\.txt/ }));
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

  await waitFor(() => expect(showToast).toHaveBeenCalledWith(
    'fw.compare.copyPartial:' + JSON.stringify({ ok: Number(otherSucceeded), failed: 0, partial: 0, skipped: 1 }),
    { kind: "warning" },
  ));
  expect(listDir.mock.calls.filter(([path]) => path === "D:\\b")).toHaveLength(2);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "fw.compare.confirmCopy" }).disabled).toBe(true);
  expect(screen.getByText("fw.compare.copySelectionChanged")).toBeTruthy();
});

it("最终提交遇到同名冲突计为失败，重扫后禁止重试旧复制计划", async () => {
  const onCopy = vi.fn(async (): Promise<FsOpReport> => {
    listDir.mockImplementation(async (path) => ({
      path, entries: [entry("left.txt", 10)], scanned: 1, nextOffset: 1, hasMore: false,
    }));
    return {
      ...failedReport,
      entries: [{ ...failedReport.entries[0], target: null, code: "FS_OP_CONFLICT", reason: "目标提交失败" }],
    };
  });
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);
  await screen.findByText("left.txt");
  fireEvent.click(screen.getAllByRole("checkbox")[0]);
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

  await screen.findByText("fw.compare.status.same");
  await waitFor(() => expect(showToast).toHaveBeenCalledWith(
    'fw.compare.copyPartial:{"ok":0,"failed":1,"partial":0,"skipped":0}', { kind: "error" },
  ));
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "fw.compare.confirmCopy" });
  expect(confirm.disabled).toBe(true);
  expect(screen.getByText("fw.compare.copySelectionChanged")).toBeTruthy();
  fireEvent.click(confirm);
  expect(onCopy).toHaveBeenCalledTimes(1);
});

it.each(["target", "reopen"] as const)("复制回包迟到时不重扫旧目标或改写新对比：%s", async (transition) => {
  let finish!: (report: FsOpReport) => void;
  const pending = new Promise<FsOpReport>((resolve) => { finish = resolve; });
  const onCopy = vi.fn(() => pending);
  const otherDir = "D:\\c";
  const multi = { ...request, targets: [...request.targets, { paneId: "p3", label: "C", dir: otherDir }] };
  listDir.mockImplementation(async (path: string) => ({
    path,
    entries: [entry(path === request.sourceDir ? "left.txt" : path === otherDir ? "new-target.txt" : "old-target.txt", 10)],
    scanned: 1, nextOffset: 1, hasMore: false,
  }));
  const onClose = vi.fn();
  const view = render(<FolderCompareDialog request={multi} onClose={onClose} onCopy={onCopy} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /left\.txt/ }));
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));
  expect(onCopy).toHaveBeenCalledExactlyOnceWith(["D:\\a\\left.txt"], "D:\\b");

  if (transition === "target") {
    fireEvent.click(screen.getByRole("button", { name: "C" }));
  } else {
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    view.rerender(<FolderCompareDialog request={null} onClose={onClose} onCopy={onCopy} />);
    view.rerender(<FolderCompareDialog request={{ ...request, targets: [multi.targets[1]] }} onClose={onClose} onCopy={onCopy} />);
  }
  await screen.findByText("new-target.txt");
  const scanCount = listDir.mock.calls.length;
  await act(async () => { finish(failedReport); await pending; });
  expect(listDir).toHaveBeenCalledTimes(scanCount);
  expect(screen.getByText("new-target.txt")).toBeTruthy();
  expect(screen.queryByText("old-target.txt")).toBeNull();
  expect(screen.queryByRole("button", { name: "fw.compare.confirmCopy" })).toBeNull();
});

it("重扫后右侧独有项仍在原处时，保留原方向并允许重试", async () => {
  const failedEntry = { ...failedReport.entries![0], source: "D:\\b\\right.txt", target: "D:\\a\\right.txt" };
  const onCopy = vi.fn()
    .mockResolvedValueOnce({ ...failedReport, entries: [failedEntry] })
    .mockResolvedValueOnce({ ...failedReport, ok: 1, failed: 0, entries: [{ ...failedEntry, status: "ok" }] });
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /right\.txt/ }));
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

  await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining("fw.compare.copyPartial"), { kind: "error" }));
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "fw.compare.confirmCopy" });
  expect(confirm.disabled).toBe(false);
  expect(screen.queryByText("fw.compare.copySelectionChanged")).toBeNull();
  fireEvent.click(confirm);
  await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining("fw.compare.copyDone"), { kind: "success" }));
  expect(onCopy.mock.calls).toEqual([
    [["D:\\b\\right.txt"], "D:\\a"],
    [["D:\\b\\right.txt"], "D:\\a"],
  ]);
});

it("扫描中切换到同路径的另一窗格，重新完成对比", async () => {
  const sameDir = request.targets[0].dir;
  const expandedRequest = { ...request, targets: [...request.targets, { paneId: "p3", label: "C", dir: sameDir }] };
  let callsToTarget = 0;
  let release!: (page: Awaited<ReturnType<typeof fsListDir>>) => void;
  const initial = new Promise<Awaited<ReturnType<typeof fsListDir>>>((resolve) => { release = resolve; });
  listDir.mockImplementation(async (path) => {
    if (path === sameDir && ++callsToTarget === 1) return initial;
    const entries = path === sameDir ? [entry("current.txt", 2)] : [];
    return { path, entries, scanned: entries.length, nextOffset: entries.length, hasMore: false };
  });
  const onCopy = vi.fn();
  render(<FolderCompareDialog request={expandedRequest} onClose={vi.fn()} onCopy={onCopy} />);
  await waitFor(() => expect(callsToTarget).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: /^C$/ }));
  await act(async () => release({
    path: sameDir, entries: [entry("stale.txt", 1)], scanned: 1, nextOffset: 1, hasMore: false,
  }));
  expect(await screen.findByText("current.txt")).toBeTruthy();
  expect(callsToTarget).toBe(2);
  expect(screen.queryByText("stale.txt")).toBeNull();
  expect(screen.queryByText("fw.compare.loading")).toBeNull();
  expect(onCopy).not.toHaveBeenCalled();
});

it("切换比较目标或取消时，不接收已经失效的扫描进度", async () => {
  const receivers: NonNullable<Parameters<typeof compareApi.compareFolders>[2]["onProgress"]>[] = [];
  const compare = vi.spyOn(compareApi, "compareFolders").mockImplementation((_left, _right, options) => {
    if (options.onProgress) receivers.push(options.onProgress);
    return new Promise(() => {});
  });
  try {
    const comparison = { ...request, targets: [...request.targets, { paneId: "p3", label: "C", dir: "D:\\fresh" }] };
    render(<FolderCompareDialog request={comparison} onClose={vi.fn()} onCopy={vi.fn()} />);
    await waitFor(() => expect(receivers).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /^C$/ }));
    await waitFor(() => expect(receivers).toHaveLength(2));

    act(() => receivers[0]({ dirsVisited: 4, filesScanned: 400 }));
    expect(screen.queryByText('fw.compare.progress:{"dirs":4,"files":400}')).toBeNull();

    act(() => receivers[1]({ dirsVisited: 1, filesScanned: 2 }));
    expect(screen.getByText('fw.compare.progress:{"dirs":1,"files":2}')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "fw.compare.cancelScan" }));
    act(() => receivers[1]({ dirsVisited: 3, filesScanned: 300 }));
    expect(screen.queryByText('fw.compare.progress:{"dirs":3,"files":300}')).toBeNull();
  } finally {
    compare.mockRestore();
  }
});

it("换目标扫描期间不把旧的差异统计显示成新目录的结果", async () => {
  const dir = "D:\\stats-target";
  let release!: (page: Awaited<ReturnType<typeof fsListDir>>) => void;
  const pending = new Promise<Awaited<ReturnType<typeof fsListDir>>>((resolve) => { release = resolve; });
  listDir.mockImplementation(async (path) => {
    if (path === dir) return pending;
    const entries = [entry(path === request.sourceDir ? "left.txt" : "right.txt", 10)];
    return { path, entries, scanned: 1, nextOffset: 1, hasMore: false };
  });
  const comparison = { ...request, targets: [...request.targets, { paneId: "p3", label: "C", dir }] };
  render(<FolderCompareDialog request={comparison} onClose={vi.fn()} onCopy={vi.fn()} />);
  await screen.findByText("right.txt");
  const stats = document.querySelector(".fw-compare-stats")!;
  expect(stats.querySelector(".is-rightOnly")?.textContent).toContain("1");

  fireEvent.click(screen.getByRole("button", { name: /^C$/ }));
  await screen.findByText("fw.compare.loading");
  expect(stats.querySelector(".is-rightOnly")).toBeNull();
  expect(stats.querySelector(".is-leftOnly")).toBeNull();

  await act(async () => {
    release({ path: dir, entries: [], scanned: 0, nextOffset: 0, hasMore: false });
  });
  await screen.findByText("left.txt");
  expect(stats.querySelector(".is-leftOnly")?.textContent).toContain("1");
  expect(stats.querySelector(".is-rightOnly")).toBeNull();
});
it("换目标后取消新扫描，不沿用旧目标的失败目录数", async () => {
  const oldDir = "D:\\b";
  const newDir = "D:\\new";
  let release!: (page: Awaited<ReturnType<typeof fsListDir>>) => void;
  const pending = new Promise<Awaited<ReturnType<typeof fsListDir>>>((resolve) => { release = resolve; });
  listDir.mockImplementation(async (path) => {
    if (path === oldDir) throw new Error("old directory unreadable");
    if (path === newDir) return pending;
    return { path, entries: [], scanned: 0, nextOffset: 0, hasMore: false };
  });
  const expandedRequest = { ...request, targets: [...request.targets, { paneId: "p3", label: "C", dir: newDir }] };
  const onCopy = vi.fn();
  render(<FolderCompareDialog request={expandedRequest} onClose={vi.fn()} onCopy={onCopy} />);
  expect((await screen.findByRole("alert")).textContent).toContain('fw.compare.failedDirs:{"count":1}');

  fireEvent.click(screen.getByRole("button", { name: /^C$/ }));
  await waitFor(() => expect(listDir.mock.calls.some(([path]) => path === newDir)).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.cancelScan" }));
  await act(async () => release({ path: newDir, entries: [], scanned: 0, nextOffset: 0, hasMore: false }));
  const notice = screen.getByRole("alert");
  expect(notice.textContent).toContain("fw.compare.incomplete");
  expect(notice.textContent).not.toContain("fw.compare.failedDirs");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /fw.compare.copySelected/ }).disabled).toBe(true);
  expect(onCopy).not.toHaveBeenCalled();
});

it("分页预算耗尽时显示扫描上限并禁止复制，即使已有可显示的差异", async () => {
  listDir.mockImplementation(async (path, _showHidden, offset = 0) => {
    const left = path === request.sourceDir;
    const entries = left && offset === 0 ? [entry("left.txt", 1)] : [];
    const scanned = left ? offset + 16_000 : 0;
    return { path, entries, scanned, nextOffset: scanned, hasMore: left };
  });
  const onCopy = vi.fn();
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);

  expect((await screen.findByRole("alert")).textContent).toContain("fw.compare.truncated");
  expect(screen.getByText("left.txt")).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  const copy = screen.getByRole<HTMLButtonElement>("button", { name: /fw.compare.copySelected/ });
  expect(copy.disabled).toBe(true);
  fireEvent.click(copy);
  expect(onCopy).not.toHaveBeenCalled();
  expect(listDir.mock.calls.filter(([path]) => path === request.sourceDir)).toHaveLength(8);
});

it("分页条目重叠时保留已确认差异，但禁止提交复制", async () => {
  listDir.mockImplementation(async (path, _showHidden, offset = 0) => {
    if (path !== request.sourceDir) {
      return { path, entries: [entry("shared.txt", 1), entry("unconfirmed.txt", 2)], scanned: 2, nextOffset: 2, hasMore: false };
    }
    if (offset === 0) {
      return { path, entries: [entry("confirmed.txt", 1), entry("shared.txt", 1)], scanned: 2, nextOffset: 2, hasMore: true };
    }
    return { path, entries: [entry("shared.txt", 3)], scanned: 3, nextOffset: 3, hasMore: false };
  });
  const onCopy = vi.fn();
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={onCopy} />);

  expect((await screen.findByRole("alert")).textContent).toContain("fw.compare.incomplete");
  expect(screen.getByText("confirmed.txt")).toBeTruthy();
  expect(screen.queryByText("unconfirmed.txt")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  const copy = screen.getByRole<HTMLButtonElement>("button", { name: /fw.compare.copySelected/ });
  expect(copy.disabled).toBe(true);
  fireEvent.click(copy);
  expect(onCopy).not.toHaveBeenCalled();
  expect(listDir.mock.calls.filter(([path]) => path === request.sourceDir)).toHaveLength(2);
});


it("文件大小未知时显示未知状态，不把该文件作为可复制差异", async () => {
  listDir.mockImplementation(async (path) => ({
    path,
    entries: path === request.sourceDir
      ? [{ ...entry("unknown.txt", 0), size: null }, entry("left.txt", 1)]
      : [entry("unknown.txt", 0)],
    scanned: 2, nextOffset: 2, hasMore: false,
  }));
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={vi.fn()} />);

  const row = await screen.findByRole("row", { name: /unknown\.txt/ });
  expect(row.textContent).toContain("fw.compare.status.metadataUnknown");
  expect(row.querySelector('input[type="checkbox"]')).toBeNull();
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
});

it("分页未完成，即使没有可确认的差异也不报两个目录为空", async () => {
  listDir.mockImplementation(async (path) => path === request.sourceDir
    ? { path, entries: [], scanned: 0, nextOffset: 0, hasMore: true }
    : { path, entries: [entry("unconfirmed.txt", 10)], scanned: 1, nextOffset: 1, hasMore: false });
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={vi.fn()} />);

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("fw.compare.incomplete");
  expect(alert.textContent).not.toContain("fw.compare.truncated");
  expect(screen.queryByText("fw.compare.empty")).toBeNull();
  expect(screen.queryByText("unconfirmed.txt")).toBeNull();
});

it("只有读取完整且两侧零条目时才显示两个目录为空", async () => {
  listDir.mockImplementation(async (path) => ({
    path, entries: [], scanned: 0, nextOffset: 0, hasMore: false,
  }));
  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={vi.fn()} />);

  expect(await screen.findByText("fw.compare.empty")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("哈希部分失败时只统计已验证文件对，并允许重试其余文件", async () => {
  listDir.mockImplementation(async (path) => ({
    path,
    entries: [entry("good.txt", 10), entry("denied.txt", 10), entry("missing.txt", 10)],
    scanned: 3, nextOffset: 3, hasMore: false,
  }));
  hashFiles.mockImplementation(async (paths) => paths
    .filter((path) => !path.endsWith("missing.txt") || path.startsWith(request.sourceDir))
    .map((path) => path.endsWith("denied.txt") && path.startsWith(request.targets[0].dir)
      ? { path, size: null, hash: null, error: "access denied" }
      : { path, size: 10, hash: "abc", error: null }));

  render(<FolderCompareDialog request={request} onClose={vi.fn()} onCopy={vi.fn()} />);
  await screen.findByText("good.txt");
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.hashAction" }));
  await waitFor(() => expect(showToast).toHaveBeenCalledWith(
    'fw.compare.hashPartial:{"verified":1,"unverified":2}', { kind: "warning" },
  ));
  expect(screen.getAllByText("fw.compare.status.contentSame")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "fw.compare.hashAction" }));
  await waitFor(() => expect(hashFiles).toHaveBeenCalledTimes(2));
  expect(hashFiles.mock.calls[1][0]).toHaveLength(4);
  expect(hashFiles.mock.calls[1][0].every((path) => !path.endsWith("good.txt"))).toBe(true);
});

it.each(["原目标", "换目标", "关闭对话框"])("双向复制只在原比较仍有效时开始第二方向（%s）", async (transition) => {
  const dir = "D:\\new-target";
  const comparison = { ...request, targets: [...request.targets, { paneId: "p3", label: "C", dir }] };
  listDir.mockImplementation(async (path) => {
    const entries = [entry(path === request.sourceDir ? "left.txt" : path === dir ? "new.txt" : "right.txt", 10)];
    return { path, entries, scanned: 1, nextOffset: 1, hasMore: false };
  });
  let release!: (value: null) => void;
  const pending = new Promise<null>((resolve) => { release = resolve; });
  const onCopy = vi.fn<(_paths: string[], _dir: string) => Promise<FsOpReport | null>>()
    .mockReturnValueOnce(pending)
    .mockResolvedValue(null);
  const view = render(<FolderCompareDialog request={comparison} onClose={vi.fn()} onCopy={onCopy} />);
  await screen.findByText("right.txt");
  for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));
  expect(onCopy).toHaveBeenCalledExactlyOnceWith(["D:\\a\\left.txt"], "D:\\b");

  if (transition === "换目标") {
    fireEvent.click(screen.getByRole("button", { name: /^C$/ }));
    await screen.findByText("new.txt");
  }
  if (transition === "关闭对话框") view.unmount();
  await act(async () => { release(null); });
  if (transition === "换目标") {
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(screen.getByText("new.txt")).toBeTruthy();
    expect(showToast).not.toHaveBeenCalled();
  } else if (transition === "关闭对话框") {
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalled();
  } else {
    expect(onCopy).toHaveBeenCalledTimes(2);
    expect(onCopy).toHaveBeenNthCalledWith(2, ["D:\\b\\right.txt"], "D:\\a");
  }
});
it.each([[false, false], [true, false], [false, true], [true, true]])("旧复制的重扫完成时只在仍属当前比较时提示（换目标：%s，复制失败：%s）", async (switchTarget, failed) => {
  const newDir = "D:\\new";
  const expandedRequest = { ...request, targets: [...request.targets, { paneId: "p3", label: "C", dir: newDir }] };
  let release!: (page: Awaited<ReturnType<typeof fsListDir>>) => void;
  const delayed = new Promise<Awaited<ReturnType<typeof fsListDir>>>((resolve) => { release = resolve; });
  let copyStarted = false;
  listDir.mockImplementation(async (path) => {
    if (copyStarted && path === "D:\\b") return delayed;
    const entries = path === request.sourceDir ? [entry("left.txt", 10)] : path === newDir ? [entry("new.txt", 20)] : [];
    return { path, entries, scanned: entries.length, nextOffset: entries.length, hasMore: false };
  });
  const onCopy = vi.fn(async () => {
    copyStarted = true;
    if (failed) return failedReport;
    return { ...failedReport, ok: 1, failed: 0, entries: [{ ...failedReport.entries[0], status: "ok" as const }] };
  });
  render(<FolderCompareDialog request={expandedRequest} onClose={vi.fn()} onCopy={onCopy} />);
  await screen.findByText("left.txt");
  fireEvent.click(screen.getAllByRole("checkbox")[0]);
  fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));
  await waitFor(() => expect(listDir.mock.calls.filter(([path]) => path === "D:\\b")).toHaveLength(2));

  if (switchTarget) {
    fireEvent.click(screen.getByRole("button", { name: /^C$/ }));
    await screen.findByText("new.txt");
  }
  await act(async () => release({
    path: "D:\\b", entries: failed ? [] : [entry("left.txt", 10)], scanned: failed ? 0 : 1, nextOffset: failed ? 0 : 1, hasMore: false,
  }));
  expect(onCopy).toHaveBeenCalledExactlyOnceWith(["D:\\a\\left.txt"], "D:\\b");
  if (switchTarget) {
    expect(screen.getByText("new.txt")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "fw.compare.confirmCopy" })).toBeNull();
    expect(showToast).not.toHaveBeenCalled();
  } else if (failed) {
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining("fw.compare.copyPartial"), { kind: "error" });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "fw.compare.confirmCopy" }).disabled).toBe(false);
  } else {
    expect(showToast).toHaveBeenCalledWith('fw.compare.copyDone:{"count":1}', { kind: "success" });
  }
});

it("切换比较目标后，不显示旧哈希的结果或成功提示", async () => {
  listDir.mockImplementation(async (path) => ({
    path, entries: [entry("same.txt", 10)], scanned: 1, nextOffset: 1, hasMore: false,
  }));
  let finish!: (rows: Awaited<ReturnType<typeof fsHashFiles>>) => void;
  hashFiles.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));

  const props = { request, onClose: vi.fn(), onCopy: vi.fn() };
  const { rerender } = render(<FolderCompareDialog {...props} />);
  await screen.findByText("same.txt");
  fireEvent.click(screen.getByRole("button", { name: "fw.compare.hashAction" }));
  await waitFor(() => expect(hashFiles).toHaveBeenCalledTimes(1));
  rerender(<FolderCompareDialog {...props} request={{
    ...request, targets: [{ paneId: "p3", label: "C", dir: "D:\\new" }],
  }} />);
  await waitFor(() => expect(listDir.mock.calls.some(([path]) => path === "D:\\new")).toBe(true));
  await act(async () => {
    finish(hashFiles.mock.calls[0][0].map((path) => ({ path, size: 10, hash: "abc", error: null })));
  });
  expect(screen.queryByText("fw.compare.status.contentSame")).toBeNull();
  expect(showToast).not.toHaveBeenCalled();
});
