/**
 * @vitest-environment jsdom
 */
//! 阶段二第 2 项：胶囊目录视图 Ctrl+V 粘贴系统剪贴板文件到当前目录。
//!
//! 覆盖：
//! 1. 粘贴成功：走 transferFlow 复制到当前目录、刷新列表、内联结果提示，
//!    且保留筛选词 / 滚动位置 / 已展开的行操作条；
//! 2. 同名冲突：进入冲突决策视图（不绕开确认），确认后携带逐项决策启动复制；
//! 3. 目录粘贴：先只读预演，确认后才复制；
//! 4. 剪贴板是纯文本/无文件：内联提示，不产生文件 IPC；
//! 5. 读取剪贴板失败 / 复制失败：内联提示，保留原列表与状态，不假装成功；
//! 6. 粘贴中不阻塞浏览（列表行/操作条仍可操作，重复 Ctrl+V 不重复启动）；
//! 7. 首页/位置页不消费 Ctrl+V（仅目录视图启用）。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsDirListing, FsEntry } from "../../lib/contracts/models";

const bridge = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsPlaces: vi.fn(),
  fsKnownFoldersList: vi.fn(),
  fsDirSignature: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsOpenTerminal: vi.fn(),
  fsShowProperties: vi.fn(),
  fsStat: vi.fn(),
  fsPreviewOperation: vi.fn(),
  fsCopyJobStart: vi.fn(),
  fsMoveJobStart: vi.fn(),
  fsJobReport: vi.fn(),
  fsJobStatus: vi.fn(),
  fsJobs: vi.fn(async () => []),
  onRecycleJobProgress: vi.fn(async () => () => {}),
  clipboardReadFilesForPaste: vi.fn(),
  dragPayloadDiscard: vi.fn(async () => true),
  dragPayloadCommitFolder: vi.fn(),
  shelfDownloadImageToFolder: vi.fn(),
  shelfDownloadFileToFolder: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return { ...actual, ...bridge };
});

vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: vi.fn(async () => ({ ok: true, status: "succeeded" })),
  openWorkbenchHome: vi.fn(async () => ({ ok: true, status: "succeeded" })),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => undefined),
}));

import FilesLite from "./FilesLite";
import {
  __resetDirCacheForTests,
  resetDirEventBridgeForTests,
} from "../../lib/filesWorkspace/dirCache";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";

const WORK = "D:\\Work\\TaskDock";
const SRC = "C:\\src\\banana.txt";
const SRC_DIR = "C:\\src\\folder";

function entry(name: string, kind: "dir" | "file" = "file"): FsEntry {
  return {
    name,
    kind,
    ext: kind === "dir" ? "" : (name.split(".").pop() ?? ""),
    size: kind === "dir" ? null : 2048,
    modifiedMs: new Date(2026, 11, 15, 10, 0).getTime(),
    hidden: false,
    category: kind === "dir" ? "folder" : "text",
  };
}

function listing(path: string, entries: FsEntry[]): FsDirListing {
  return { path, entries, scanned: entries.length, nextOffset: entries.length, hasMore: false };
}

function stat(path: string, over: Record<string, unknown> = {}) {
  return {
    path,
    exists: true,
    kind: "file",
    size: 1,
    createdMs: null,
    modifiedMs: null,
    accessedMs: null,
    attributes: [],
    readonly: false,
    hidden: false,
    childCount: null,
    childTruncated: false,
    ...over,
  };
}

let jobSeq = 0;
function jobSnapshot(over: Record<string, unknown> = {}) {
  const id = `job-${++jobSeq}`;
  return {
    id,
    kind: "copy",
    status: "completed",
    phase: "done",
    total: 1,
    done: 1,
    ok: 1,
    failed: 0,
    skipped: 0,
    partial: 0,
    bytesTotal: 0,
    bytesDone: 0,
    startedMs: Date.now() - 1,
    finishedMs: Date.now(),
    cancelable: false,
    cancelRequested: false,
    failures: [],
    message: null,
    ...over,
  };
}

function okReport(source: string, target: string) {
  return {
    operationId: "op",
    attempted: 1,
    ok: 1,
    failed: 0,
    skipped: 0,
    partial: 0,
    entries: [{ source, target, status: "ok", reason: null }],
  };
}

function pressPaste(init: KeyboardEventInit = {}): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", {
    key: "v",
    ctrlKey: true,
    cancelable: true,
    bubbles: true,
    ...init,
  });
  window.dispatchEvent(ev);
  return ev;
}

function toastMessages(): string[] {
  return useUiStore.getState().toasts.map((toast) => toast.message);
}

/** 进入目录 WORK；initial 为首次列表，后续刷新默认返回 same 或自定义 viaNext。 */
async function openDir(initial: FsEntry[]) {
  useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
  bridge.fsListDir.mockResolvedValue(listing(WORK, initial));
  const view = render(<FilesLite />);
  fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
  await screen.findByText(initial[0].name);
  return view;
}

beforeEach(() => {
  cleanup();
  __resetDirCacheForTests();
  resetDirEventBridgeForTests();
  for (const fn of Object.values(bridge)) fn.mockReset();
  bridge.fsPlaces.mockResolvedValue([]);
  bridge.fsKnownFoldersList.mockResolvedValue([]);
  bridge.fsJobs.mockResolvedValue([]);
  bridge.onRecycleJobProgress.mockResolvedValue(() => {});
  bridge.dragPayloadDiscard.mockResolvedValue(true);
  bridge.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridge.fsListDir.mockResolvedValue(listing("D:\\", []));
  bridge.clipboardReadFilesForPaste.mockResolvedValue(null);
  useFilesWorkspaceStore.setState({ hydrated: false, pinnedDirs: [], recentDirs: [] });
  useSettingsStore.setState({ settings: null });
  useUiStore.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
});

describe("FilesLite Ctrl+V 粘贴：成功路径", () => {
  it("粘贴系统文件到当前目录：复制 + 刷新列表 + 内联提示，保留筛选/滚动/展开的操作条", async () => {
    const initial = [entry("a.txt"), entry("notes.md")];
    await openDir(initial);

    // 筛选词（匹配 a.txt）、展开行操作条、滚动位置。
    const filter = screen.getByLabelText("筛选当前目录条目") as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "a" } });
    const more = screen.getByRole("button", { name: "「a.txt」的更多操作" });
    fireEvent.click(more);
    expect(screen.getByRole("group", { name: "「a.txt」的操作" })).toBeTruthy();
    const listBefore = document.querySelector(".cap-fs-list") as HTMLElement;
    listBefore.scrollTop = 120;

    // 剪贴板里有系统文件；首次列表由 openDir 提供，后续刷新带上新文件。
    bridge.clipboardReadFilesForPaste.mockResolvedValue({ sequence: 5, files: [SRC] });
    bridge.fsListDir.mockResolvedValue(listing(WORK, [...initial, entry("banana.txt")]));
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === SRC ? stat(p) : stat(p, { exists: false, kind: "missing" }))),
    );
    bridge.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    bridge.fsJobReport.mockResolvedValue(okReport(SRC, `${WORK}\\banana.txt`));

    const ev = pressPaste();
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridge.fsCopyJobStart.mock.calls[0].slice(0, 3)).toEqual([[SRC], WORK, "rename"]);
    expect(bridge.fsMoveJobStart).not.toHaveBeenCalled();

    // 写入后刷新当前目录，新文件可见，提示只走内联（不重复弹全局 toast）。
    await screen.findByText("banana.txt");
    await waitFor(() =>
      expect(document.querySelector(".cap-file-notice")?.textContent).toBe("已复制 1 项"),
    );
    expect(toastMessages()).toEqual([]);
    expect(bridge.fsListDir.mock.calls.length).toBeGreaterThanOrEqual(2);

    // 状态保留：筛选词不变、a.txt 操作条仍展开、滚动容器未重建且 scrollTop 保持。
    expect((screen.getByLabelText("筛选当前目录条目") as HTMLInputElement).value).toBe("a");
    expect(screen.getByRole("group", { name: "「a.txt」的操作" })).toBeTruthy();
    const listAfter = document.querySelector(".cap-fs-list") as HTMLElement;
    expect(listAfter).toBe(listBefore);
    expect(listAfter.scrollTop).toBe(120);
  });

  it("同名冲突走冲突决策视图：不提前启动复制，确认后带逐项 rename 决策执行", async () => {
    await openDir([entry("a.txt")]);
    bridge.clipboardReadFilesForPaste.mockResolvedValue({ sequence: 5, files: [SRC] });
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) =>
        p === SRC
          ? stat(p)
          : stat(p, { exists: true, kind: "file", transferDecisionVersion: 1, transferIdentity: "target-id" }),
      ),
    );
    bridge.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    bridge.fsJobReport.mockResolvedValue(okReport(SRC, `${WORK}\\banana.txt`));

    pressPaste();
    await screen.findByText("1 项同名冲突");
    expect(screen.getByRole("region", { name: "同名冲突处理" })).toBeTruthy();
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "按选项执行" }));
    });
    await waitFor(() => expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridge.fsCopyJobStart.mock.calls[0][1]).toBe(WORK);
    expect(bridge.fsCopyJobStart.mock.calls[0][5]).toEqual([{ source: SRC, strategy: "rename" }]);
  });

  it("目录粘贴先只读预演：未确认不复制，确认后才启动复制", async () => {
    await openDir([entry("a.txt")]);
    bridge.clipboardReadFilesForPaste.mockResolvedValue({ sequence: 5, files: [SRC_DIR] });
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) =>
        p === SRC_DIR
          ? stat(p, { kind: "dir" })
          : p === WORK
            ? stat(p, { kind: "dir" })
            : stat(p, { exists: false, kind: "missing" }),
      ),
    );
    bridge.fsPreviewOperation.mockResolvedValue({
      effect: "copy",
      items: 25,
      files: 24,
      dirs: 1,
      bytes: 2048,
      conflicts: [],
      inaccessible: [],
      duplicates: [],
      warnings: [],
      complete: true,
    });
    bridge.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    bridge.fsJobReport.mockResolvedValue(okReport(SRC_DIR, `${WORK}\\folder`));

    pressPaste();
    const region = await screen.findByRole("region", { name: "操作预演" });
    expect(within(region).getByText(/即将复制 25 项/)).toBeTruthy();
    expect(bridge.fsPreviewOperation).toHaveBeenCalledWith([SRC_DIR], WORK, "copy");
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(within(region).getByRole("button", { name: "确认执行" }));
    });
    await waitFor(() => expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridge.fsCopyJobStart.mock.calls[0].slice(0, 3)).toEqual([[SRC_DIR], WORK, "rename"]);
  });
});

describe("FilesLite Ctrl+V 粘贴：非文件 / 失败 / 边界", () => {
  it("剪贴板是纯文本或空（读不到文件载荷）：内联提示，不产生文件 IPC", async () => {
    await openDir([entry("a.txt")]);
    bridge.clipboardReadFilesForPaste.mockResolvedValue(null);
    const ev = pressPaste();
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() =>
      expect(document.querySelector(".cap-file-notice")?.textContent).toBe(
        "剪贴板里没有可粘贴的文件",
      ),
    );
    expect(bridge.clipboardReadFilesForPaste).toHaveBeenCalledTimes(1);
    expect(bridge.fsStat).not.toHaveBeenCalled();
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();
    expect(screen.getByText("a.txt")).toBeTruthy();
  });

  it("读取剪贴板失败：内联提示，不假装成功", async () => {
    await openDir([entry("a.txt")]);
    bridge.clipboardReadFilesForPaste.mockRejectedValue(new Error("clipboard busy"));
    pressPaste();
    await waitFor(() =>
      expect(document.querySelector(".cap-file-notice")?.textContent).toBe(
        "无法读取剪贴板，请重试",
      ),
    );
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();
  });

  it("明确入队拒绝：内联提示真实队列上限，保留原列表与筛选/滚动/操作条", async () => {
    await openDir([entry("a.txt")]);
    const filter = screen.getByLabelText("筛选当前目录条目") as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "a.txt" } });
    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    const listBefore = document.querySelector(".cap-fs-list") as HTMLElement;
    listBefore.scrollTop = 90;

    bridge.clipboardReadFilesForPaste.mockResolvedValue({ sequence: 5, files: [SRC] });
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === SRC ? stat(p) : stat(p, { exists: false, kind: "missing" }))),
    );
    // scheduler.rs::enqueue 队列满在 push_back 前返回 AppError::Validation；
    // error.rs::ErrorPayload 的实际结构及 MAX_PENDING=32，不模拟写过程错误为明确拒绝。
    bridge.fsCopyJobStart.mockRejectedValue({
      code: "VALIDATION_ERROR", category: "validation", severity: "warning", retryable: true,
      message: "文件操作任务过多（排队上限 32），请等待已有任务完成",
    });
    const listCallsBefore = bridge.fsListDir.mock.calls.length;
    const queueCallsBefore = bridge.fsJobs.mock.calls.length;

    pressPaste();
    await waitFor(() =>
      expect(document.querySelector(".cap-file-notice")?.textContent).toBe("文件操作任务过多（排队上限 32），请等待已有任务完成"),
    );
    // 不伪造成功：只出内联错误，不弹全局 toast、不刷新列表、原行仍可见。
    expect(toastMessages()).toEqual([]);
    expect(bridge.fsListDir.mock.calls.length).toBe(listCallsBefore);
    expect(bridge.fsJobs.mock.calls.length).toBe(queueCallsBefore);
    expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1);
    expect(screen.getByText("a.txt")).toBeTruthy();
    expect(filter.value).toBe("a.txt");
    expect(screen.getByRole("group", { name: "「a.txt」的操作" })).toBeTruthy();
    expect(document.querySelector(".cap-fs-list")).toBe(listBefore);
    expect((document.querySelector(".cap-fs-list") as HTMLElement).scrollTop).toBe(90);
  });

  it("复制回执未知：legacy 磁盘满不推断未执行，仅重读队列与有效目录并保留状态", async () => {
    await openDir([entry("a.txt")]);
    const filter = screen.getByLabelText("筛选当前目录条目") as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "a.txt" } });
    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    const listBefore = document.querySelector(".cap-fs-list") as HTMLElement;
    listBefore.scrollTop = 90;

    bridge.clipboardReadFilesForPaste.mockResolvedValue({ sequence: 5, files: [SRC] });
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === SRC ? stat(p) : stat(p, { exists: false, kind: "missing" }))),
    );
    bridge.fsCopyJobStart.mockRejectedValue(new Error("目标磁盘已满"));
    const listCallsBefore = bridge.fsListDir.mock.calls.length;
    const queueCallsBefore = bridge.fsJobs.mock.calls.length;

    pressPaste();
    await waitFor(() =>
      expect(document.querySelector(".cap-file-notice")?.textContent).toBe("文件操作状态未确认（目标磁盘已满），请检查任务队列和文件，不要直接重试。"),
    );
    // 无结构化前置拒绝证据：只出内联未确认提示，不猜任务；读取现有队列和原受影响目录。
    // 不自动重发，不弹全局 toast，原有列表、筛选、滚动和操作条保持。
    expect(toastMessages()).toEqual([]);
    await waitFor(() => expect(bridge.fsListDir.mock.calls.length).toBe(listCallsBefore + 1));
    expect(bridge.fsListDir.mock.calls.slice(listCallsBefore).map(([path]) => path)).toEqual([WORK]);
    expect(bridge.fsJobs.mock.calls.length).toBe(queueCallsBefore + 1);
    expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1);
    expect(bridge.fsMoveJobStart).not.toHaveBeenCalled();
    expect(bridge.fsJobReport).not.toHaveBeenCalled();
    expect(screen.getByText("a.txt")).toBeTruthy();
    expect(filter.value).toBe("a.txt");
    expect(screen.getByRole("group", { name: "「a.txt」的操作" })).toBeTruthy();
    expect(document.querySelector(".cap-fs-list")).toBe(listBefore);
    expect((document.querySelector(".cap-fs-list") as HTMLElement).scrollTop).toBe(90);
  });

  it("粘贴中不阻塞浏览：列表/操作条可用；重复 Ctrl+V 不重复启动", async () => {
    await openDir([entry("a.txt")]);
    bridge.clipboardReadFilesForPaste.mockResolvedValue({ sequence: 5, files: [SRC] });
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === SRC ? stat(p) : stat(p, { exists: false, kind: "missing" }))),
    );
    let resolveJob!: (v: unknown) => void;
    bridge.fsCopyJobStart.mockReturnValue(
      new Promise((resolve) => {
        resolveJob = resolve;
      }),
    );
    bridge.fsJobReport.mockResolvedValue(okReport(SRC, `${WORK}\\banana.txt`));

    pressPaste();
    await waitFor(() => expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1));

    // 任务在途：列表仍可展开操作条，行未被禁用。
    const more = screen.getByRole("button", { name: "「a.txt」的更多操作" });
    expect(more).toHaveProperty("disabled", false);
    fireEvent.click(more);
    expect(screen.getByRole("group", { name: "「a.txt」的操作" })).toBeTruthy();

    // 粘贴中再次 Ctrl+V：不消费、不重复启动。
    const second = pressPaste();
    expect(second.defaultPrevented).toBe(false);
    expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveJob(jobSnapshot());
    });
    await waitFor(() =>
      expect(document.querySelector(".cap-file-notice")?.textContent).toBe("已复制 1 项"),
    );
  });

  it("首页视图不消费 Ctrl+V（仅目录视图启用）", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    render(<FilesLite />);
    await screen.findByRole("button", { name: "进入「TaskDock」" });
    bridge.clipboardReadFilesForPaste.mockResolvedValue({ sequence: 5, files: [SRC] });
    const ev = pressPaste();
    expect(ev.defaultPrevented).toBe(false);
    await Promise.resolve();
    expect(bridge.clipboardReadFilesForPaste).not.toHaveBeenCalled();
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();
  });
});