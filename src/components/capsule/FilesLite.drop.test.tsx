/**
 * @vitest-environment jsdom
 */
//! 胶囊文件面板的外部拖入：与完整文件工作区对齐的复制/预演/冲突确认行为。
//! 走真实 `useFilesLiteDrop` 消费者逻辑，仅把 `registerFileDropConsumer` 换成
//! 捕获器以直接驱动回调（原生 OLE 无法在 jsdom 复现；分发器由 fileDrop.test 覆盖）。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsDirListing, FsEntry } from "../../lib/contracts/models";

const bridge = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsPlaces: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsKnownFoldersList: vi.fn(),
  fsOpenTerminal: vi.fn(),
  fsShowProperties: vi.fn(),
  fsStat: vi.fn(),
  fsPreviewOperation: vi.fn(),
  fsCopyJobStart: vi.fn(),
  fsJobReport: vi.fn(),
  fsJobStatus: vi.fn(),
  fsJobs: vi.fn(async () => []),
  onRecycleJobProgress: vi.fn(async () => () => {}),
  dragPayloadCommitFolder: vi.fn(),
  dragPayloadDiscard: vi.fn(async () => true),
  shelfDownloadImageToFolder: vi.fn(),
  shelfDownloadFileToFolder: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return { ...actual, ...bridge };
});

const copyText = vi.fn(async (_text: string) => true);
vi.mock("../../lib/clipboard", () => ({ copyText: (text: string) => copyText(text) }));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: vi.fn(async () => ({ ok: true, status: "succeeded" })),
  openWorkbenchHome: vi.fn(async () => ({ ok: true, status: "succeeded" })),
}));

interface TestConsumer {
  claim: () => boolean;
  onEnter?: (point: { x: number; y: number } | null) => void;
  onOver?: (point: { x: number; y: number } | null) => void;
  onLeave?: () => void;
  onDrop: (paths: string[], point: { x: number; y: number } | null) => void;
  onPayload?: (
    payload: Record<string, unknown>,
    point: { x: number; y: number } | null,
    meta: { operationId: string; failures?: unknown[]; skipped?: number },
  ) => void;
}
const dropMock = vi.hoisted(() => ({ current: null as TestConsumer | null }));
vi.mock("../../lib/fileDrop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/fileDrop")>();
  return {
    ...actual,
    registerFileDropConsumer: (consumer: unknown) => {
      dropMock.current = consumer as TestConsumer;
      return () => {
        if (dropMock.current === consumer) dropMock.current = null;
      };
    },
  };
});

import FilesLite from "./FilesLite";
import { __resetFileDrop } from "../../lib/fileDrop";
import {
  __resetDirCacheForTests,
  resetDirEventBridgeForTests,
} from "../../lib/filesWorkspace/dirCache";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";

const WORK = "D:\\Work\\TaskDock";
const SUB = `${WORK}\\sub`;
const SRC = "C:\\src\\a.txt";
const SRC_DIR = "C:\\src\\folder";
const POINT = { x: 10, y: 10 };

const originalElementFromPoint = document.elementFromPoint;
let jobSeq = 0;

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

function toastMessages(): string[] {
  return useUiStore.getState().toasts.map((toast) => toast.message);
}

/** 胶囊统一内联提示（.cap-file-notice）；胶囊内不再弹全局 toast。 */
function noticeText(): string {
  return document.querySelector(".cap-file-notice")?.textContent ?? "";
}

function mockHit(el: Element | null): void {
  document.elementFromPoint = () => el;
}

async function openDir(entries: FsEntry[] = [entry("a.txt")]) {
  useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
  bridge.fsListDir.mockResolvedValue(listing(WORK, entries));
  const view = render(<FilesLite />);
  fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
  await screen.findByText(entries[0].name);
  await waitFor(() => expect(dropMock.current).toBeTruthy());
  return view;
}

function listElement(): Element {
  const el = document.querySelector(".cap-fs-list");
  if (!el) throw new Error("missing .cap-fs-list");
  return el;
}

beforeEach(() => {
  cleanup();
  __resetFileDrop();
  __resetDirCacheForTests();
  resetDirEventBridgeForTests();
  dropMock.current = null;
  localStorage.clear();
  copyText.mockReset().mockResolvedValue(true);
  for (const fn of Object.values(bridge)) fn.mockReset();
  bridge.fsPlaces.mockResolvedValue([]);
  bridge.fsKnownFoldersList.mockResolvedValue([]);
  bridge.fsListDir.mockResolvedValue(listing("D:\\", []));
  bridge.fsJobs.mockResolvedValue([]);
  bridge.onRecycleJobProgress.mockResolvedValue(() => {});
  bridge.dragPayloadDiscard.mockResolvedValue(true);
  useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [] });
  useSettingsStore.setState({ settings: null });
  useUiStore.setState({ toasts: [] });
  document.elementFromPoint = originalElementFromPoint;
});

afterEach(() => {
  cleanup();
  document.elementFromPoint = originalElementFromPoint;
});

describe("FilesLite 外部拖入：认领与命中", () => {
  it("首页与目录视图分别注册消费者；待确认期间目录消费者不认领", async () => {
    const home = render(<FilesLite />);
    expect(dropMock.current).toBeTruthy();
    expect(dropMock.current!.claim()).toBe(true);
    home.unmount();
    expect(dropMock.current).toBeNull();

    const { container } = await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    expect(consumer.claim()).toBe(true);

    // 悬停在列表空白处：高亮当前目录并提示落点
    mockHit(listElement());
    act(() => consumer.onOver?.(POINT));
    await waitFor(() => expect(container.querySelector(".cap-fs-list")!.className).toContain("is-drop-over"));
    expect(screen.getByText("松开即可复制到「TaskDock」")).toBeTruthy();

    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) =>
        p === SRC ? stat(p) : stat(p, { exists: true, kind: "file", transferDecisionVersion: 1, transferIdentity: "id-a" }),
      ),
    );
    act(() => consumer.onDrop([SRC], POINT));
    await screen.findByText("1 项同名冲突");
    expect(consumer.claim()).toBe(false);
  });

  it("未命中目录列表（空白/头部）不复制并提示", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(document.querySelector(".cap-head"));
    act(() => consumer.onDrop([SRC], POINT));
    await waitFor(() =>
      expect(noticeText()).toContain("请拖到目录列表里完成复制"),
    );
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();
  });
});

describe("FilesLite 外部拖入：本地文件复制", () => {
  it("无冲突直接复制到当前目录：外部来源恒复制，完成后刷新并提示结果", async () => {
    const { container } = await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === SRC ? stat(p) : stat(p, { exists: false, kind: "missing" }))),
    );
    bridge.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    bridge.fsJobReport.mockResolvedValue(okReport(SRC, `${WORK}\\a.txt`));

    await act(async () => {
      consumer.onDrop([SRC], POINT);
    });
    await waitFor(() => expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1));
    const call = bridge.fsCopyJobStart.mock.calls[0];
    expect(call.slice(0, 3)).toEqual([[SRC], WORK, "rename"]);
    expect(call[4]).toMatch(/^[0-9a-f]{16}$/);
    expect(call[5]).toBeUndefined();
    await waitFor(() => expect(noticeText()).toContain("已复制 1 项"));
    expect(toastMessages()).toEqual([]);
    // 刷新当前目录（进入目录一次 + 复制完成刷新一次）
    await waitFor(() => expect(bridge.fsListDir).toHaveBeenCalledTimes(2));
    expect(container.querySelector(".cap-fs-transfer")).toBeNull();
  });

  it("拖到子文件夹行：复制到该子目录，成功后进入实际目标", async () => {
    const { container } = await openDir([entry("sub", "dir"), entry("a.txt")]);
    const consumer = dropMock.current!;
    const row = [...container.querySelectorAll("[data-fs-drop-dir]")].find(
      (el) => el.getAttribute("data-fs-drop-dir") === SUB,
    );
    expect(row).toBeTruthy();
    mockHit(row!);
    // 悬停时高亮该行并提示目标
    act(() => consumer.onOver?.(POINT));
    await waitFor(() => expect(row!.className).toContain("is-drop-over"));
    expect(screen.getByText("松开即可复制到「sub」")).toBeTruthy();

    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => {
        if (p === SRC) return stat(p);
        if (p === SUB) return stat(p, { kind: "dir" });
        return stat(p, { exists: false, kind: "missing" });
      }),
    );
    bridge.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    bridge.fsJobReport.mockResolvedValue(okReport(SRC, `${SUB}\\a.txt`));
    bridge.fsListDir.mockResolvedValue(listing(SUB, [entry("a.txt")]));

    await act(async () => {
      consumer.onDrop([SRC], POINT);
    });
    await waitFor(() => expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridge.fsCopyJobStart.mock.calls[0].slice(0, 2)).toEqual([[SRC], SUB]);
    await waitFor(() => expect(bridge.fsListDir).toHaveBeenLastCalledWith(SUB, false, 0));
  });

  it("源文件已在目标目录时提示无需重复操作，不启动任务", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    const sameDirFile = `${WORK}\\a.txt`;
    act(() => consumer.onDrop([sameDirFile], POINT));
    await waitFor(() => expect(noticeText()).toContain("文件已在目标目录，无需重复操作"));
    expect(toastMessages()).toEqual([]);
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();
  });
});

describe("FilesLite 外部拖入：同名冲突确认", () => {
  function conflictStat() {
    return bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => {
        if (p === SRC) return stat(p);
        return stat(p, {
          exists: true,
          kind: "file",
          transferDecisionVersion: 1,
          transferIdentity: "target-id",
        });
      }),
    );
  }

  it("默认保留两者：确认后携带逐项 rename 决策启动复制", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    conflictStat();
    bridge.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    bridge.fsJobReport.mockResolvedValue(okReport(SRC, `${WORK}\\a.txt`));

    act(() => consumer.onDrop([SRC], POINT));
    await screen.findByText("1 项同名冲突");
    expect(screen.getByRole("region", { name: "同名冲突处理" })).toBeTruthy();
    const keep = screen.getByRole("button", { name: "保留两者（自动重命名）" });
    expect(keep.getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "按选项执行" }));
    });
    await waitFor(() => expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridge.fsCopyJobStart.mock.calls[0][5]).toEqual([
      { source: SRC, strategy: "rename" },
    ]);
  });

  it("可复核普通文件可改为替换；取消不复制", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    conflictStat();
    bridge.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    bridge.fsJobReport.mockResolvedValue(okReport(SRC, `${WORK}\\a.txt`));

    act(() => consumer.onDrop([SRC], POINT));
    await screen.findByText("1 项同名冲突");
    fireEvent.click(screen.getByRole("button", { name: "替换（明确覆盖）" }));
    expect(screen.getByRole("button", { name: "替换（明确覆盖）" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "按选项执行" }));
    });
    await waitFor(() => expect(bridge.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridge.fsCopyJobStart.mock.calls[0][5]).toEqual([
      { source: SRC, strategy: "overwrite", targetIdentity: "target-id" },
    ]);

    // 再次拖入产生冲突后点取消：不启动新任务，列表恢复
    bridge.fsCopyJobStart.mockClear();
    mockHit(listElement());
    act(() => consumer.onDrop([SRC], POINT));
    await screen.findByText("1 项同名冲突");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "同名冲突处理" })).toBeNull());
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();
  });

  it("后端未提供逐项决策版本时禁用确认并说明，不静默降级", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === SRC ? stat(p) : stat(p, { exists: true, kind: "file" }))),
    );
    act(() => consumer.onDrop([SRC], POINT));
    await screen.findByText("1 项同名冲突");
    expect(
      screen.getByText("当前桌面后端还不支持逐项冲突决策，请等 Dev 更新后重试。本次不会开始传输。"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "按选项执行" })).toHaveProperty("disabled", true);
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();
  });
});

describe("FilesLite 外部拖入：目录预演确认", () => {
  const preview = (over: Record<string, unknown> = {}) => ({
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
    ...over,
  });

  it("目录拖入先预演，确认后重新校验目标与源并复制", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => {
        if (p === SRC_DIR) return stat(p, { kind: "dir" });
        if (p === WORK) return stat(p, { kind: "dir" });
        return stat(p, { exists: false, kind: "missing" });
      }),
    );
    bridge.fsPreviewOperation.mockResolvedValue(preview());
    bridge.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    bridge.fsJobReport.mockResolvedValue(okReport(SRC_DIR, `${WORK}\\folder`));

    act(() => consumer.onDrop([SRC_DIR], POINT));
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

  it("不完整预演必须勾选风险确认后才能继续；取消不执行", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    bridge.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) =>
        p === SRC_DIR ? stat(p, { kind: "dir" }) : stat(p, { exists: false, kind: "missing" }),
      ),
    );
    bridge.fsPreviewOperation.mockResolvedValue(
      preview({ complete: false, items: 3, inaccessible: ["C:\\src\\locked.txt"] }),
    );

    act(() => consumer.onDrop([SRC_DIR], POINT));
    const region = await screen.findByRole("region", { name: "操作预演" });
    const proceed = within(region).getByRole("button", { name: "继续处理可访问项" });
    expect(proceed).toHaveProperty("disabled", true);
    fireEvent.click(within(region).getByLabelText("我理解本次只会处理能够成功访问的文件"));
    expect(proceed).toHaveProperty("disabled", false);
    fireEvent.click(within(region).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "操作预演" })).toBeNull());
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();
  });
});

describe("FilesLite 外部拖入：原生暂存载荷与网页内容", () => {
  it("暂存载荷提交到当前目录并释放会话", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    bridge.dragPayloadCommitFolder.mockResolvedValue({
      batch_id: "b1",
      target_id: "t1",
      target_path: WORK,
      op: "copy",
      total: 1,
      success: 1,
      skipped: 0,
      failed: 0,
      partial: 0,
      entries: [],
    });

    await act(async () => {
      consumer.onPayload?.(
        { kind: "image", items: [], count: 1 },
        POINT,
        { operationId: "staged-1", failures: [], skipped: 0 },
      );
    });
    await waitFor(() =>
      expect(bridge.dragPayloadCommitFolder).toHaveBeenCalledWith("staged-1", WORK),
    );
    await waitFor(() => expect(noticeText()).toContain("已写入 1 项到当前目录"));
    expect(toastMessages()).toEqual([]);
    expect(bridge.fsListDir).toHaveBeenCalledTimes(2);
  });

  it("网页图片链接下载到当前目录，失败给出原因", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    bridge.shelfDownloadImageToFolder.mockResolvedValue({
      batch_id: "b1",
      target_id: "t1",
      target_path: WORK,
      op: "copy",
      total: 1,
      success: 1,
      skipped: 0,
      failed: 0,
      partial: 0,
      entries: [],
    });
    await act(async () => {
      consumer.onPayload?.(
        { kind: "url", url: "https://example.com/pic.png", isImage: true },
        POINT,
        { operationId: "img-1", failures: [], skipped: 0 },
      );
    });
    await waitFor(() =>
      expect(bridge.shelfDownloadImageToFolder).toHaveBeenCalledWith(
        WORK,
        "https://example.com/pic.png",
      ),
    );
    await waitFor(() => expect(noticeText()).toContain("已保存图片到当前目录"));
    expect(toastMessages()).toEqual([]);
  });

  it("不支持的内容类型释放暂存并提示，不假装成功", async () => {
    await openDir([entry("a.txt")]);
    const consumer = dropMock.current!;
    mockHit(listElement());
    act(() => {
      consumer.onPayload?.(
        { kind: "text", textPreview: "hello", chars: 5 },
        POINT,
        { operationId: "text-1", failures: [], skipped: 0 },
      );
    });
    await waitFor(() =>
      expect(bridge.dragPayloadDiscard).toHaveBeenCalledWith("text-1"),
    );
    await waitFor(() =>
      expect(noticeText()).toContain("该类型不支持直接投递"),
    );
    expect(bridge.fsCopyJobStart).not.toHaveBeenCalled();
  });
});

