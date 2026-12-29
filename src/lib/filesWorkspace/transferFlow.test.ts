/**
 * @vitest-environment jsdom
 */
//! 传输共享编排契约：预演门禁、冲突复查、任务收尾、下载/载荷落盘。
//! 只 mock 桥接层；任务登记/等待复用真实 `fileJobs`（终态快照入缓存即返回）。

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageKey } from "../../i18n";

const mocks = vi.hoisted(() => ({
  fsStat: vi.fn(),
  fsPreviewOperation: vi.fn(),
  fsCopyJobStart: vi.fn(),
  fsMoveJobStart: vi.fn(),
  shelfDownloadImageToFolder: vi.fn(),
  shelfDownloadFileToFolder: vi.fn(),
  dragPayloadCommitFolder: vi.fn(),
  fsJobs: vi.fn(async () => []),
  fsJobStatus: vi.fn(),
  fsJobReport: vi.fn(),
  onRecycleJobProgress: vi.fn(async () => () => {}),
  invalidateDirs: vi.fn(),
}));

vi.mock("../bridge", () => ({
  fsStat: mocks.fsStat,
  fsPreviewOperation: mocks.fsPreviewOperation,
  fsCopyJobStart: mocks.fsCopyJobStart,
  fsMoveJobStart: mocks.fsMoveJobStart,
  shelfDownloadImageToFolder: mocks.shelfDownloadImageToFolder,
  shelfDownloadFileToFolder: mocks.shelfDownloadFileToFolder,
  dragPayloadCommitFolder: mocks.dragPayloadCommitFolder,
  fsJobs: mocks.fsJobs,
  fsJobStatus: mocks.fsJobStatus,
  fsJobReport: mocks.fsJobReport,
  onRecycleJobProgress: mocks.onRecycleJobProgress,
  isFileJobTerminal: (job: { status: string }) =>
    ["completed", "partial", "failed", "cancelled", "cancelling"].includes(job.status),
}));

vi.mock("./dirCache", () => ({ invalidateDirs: mocks.invalidateDirs }));

import type { FsOpReport, FsTransferDecision, OperationPreview } from "../bridge";
import {
  commitPayloadIntoFolder,
  confirmPreviewFlow,
  requestTransferFlow,
  runTransferJob,
  saveRemoteIntoFolder,
  type TransferFlowDeps,
} from "./transferFlow";

const SRC = "C:\\src\\a.txt";
const SRC2 = "C:\\src\\b.txt";
const LOCKED = "C:\\src\\locked.txt";
const DIR = "D:\\Work\\TaskDock";

const toasts: { message: string; kind?: string }[] = [];
const showToast = (message: string, opts?: { kind?: string }) =>
  toasts.push({ message, kind: opts?.kind });
const t = ((key: MessageKey, vars?: Record<string, string | number>) =>
  vars ? `${key}:${JSON.stringify(vars)}` : key) as TransferFlowDeps["t"];
const deps: TransferFlowDeps = { t, showToast };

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

function conflictStat(path: string) {
  return stat(path, { transferDecisionVersion: 1, transferIdentity: "target-id" });
}

function preview(over: Partial<OperationPreview> = {}): OperationPreview {
  return {
    effect: "copy",
    items: 1,
    files: 1,
    dirs: 0,
    bytes: 10,
    conflicts: [],
    inaccessible: [],
    duplicates: [],
    warnings: [],
    complete: true,
    ...over,
  };
}

function jobSnapshot(over: Record<string, unknown> = {}) {
  return {
    id: "job-1",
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

function okReport(source: string, target: string): FsOpReport {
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

beforeEach(() => {
  toasts.length = 0;
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.fsJobs.mockResolvedValue([]);
  mocks.onRecycleJobProgress.mockResolvedValue(() => {});
});

describe("requestTransferFlow", () => {
  it("空路径直接返回 empty，不发 IPC", async () => {
    const result = await requestTransferFlow([], DIR, "copy", deps);
    expect(result.kind).toBe("empty");
    expect(mocks.fsStat).not.toHaveBeenCalled();
  });

  it("全部已在目标目录：提示 alreadyHere 并返回 empty", async () => {
    const result = await requestTransferFlow([`${DIR}\\a.txt`], DIR, "copy", deps);
    expect(result.kind).toBe("empty");
    expect(toasts.some((x) => x.message === "fw.quick.alreadyHere")).toBe(true);
    expect(mocks.fsCopyJobStart).not.toHaveBeenCalled();
  });

  it("小批量无冲突：返回 execute 并带过滤后路径", async () => {
    mocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === SRC ? stat(p) : stat(p, { exists: false, kind: "missing" }))),
    );
    const result = await requestTransferFlow([SRC], DIR, "copy", deps);
    expect(result).toEqual({ kind: "execute", paths: [SRC], targetDir: DIR, effect: "copy" });
  });

  it("含目录先走预演；需确认返回 preview，不启动任务", async () => {
    mocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => stat(p, { kind: "dir" })),
    );
    mocks.fsPreviewOperation.mockResolvedValue(preview({ items: 25 }));
    const result = await requestTransferFlow([SRC], DIR, "copy", deps);
    expect(result.kind).toBe("preview");
    if (result.kind === "preview") expect(result.preview.items).toBe(25);
    expect(mocks.fsCopyJobStart).not.toHaveBeenCalled();
  });

  it("预演无需确认且复查出冲突：返回 conflict", async () => {
    mocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === SRC ? stat(p) : conflictStat(p))),
    );
    mocks.fsPreviewOperation.mockResolvedValue(preview());
    const result = await requestTransferFlow([SRC], DIR, "copy", deps);
    expect(result.kind).toBe("conflict");
    if (result.kind === "conflict") {
      expect(result.paths).toEqual([SRC]);
      expect(result.conflicts).toHaveLength(1);
    }
  });

  it("上下文失效：提示 transferContextChanged 并中止", async () => {
    mocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === SRC ? stat(p) : stat(p, { exists: false, kind: "missing" }))),
    );
    const result = await requestTransferFlow([SRC], DIR, "copy", {
      ...deps,
      validateContext: () => false,
    });
    expect(result.kind).toBe("aborted");
    expect(toasts.some((x) => x.message === "fw.menu.transferContextChanged")).toBe(true);
  });

  it("预演 IPC 抛错：提示错误并中止，不静默执行", async () => {
    mocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => stat(p, { kind: "dir" })),
    );
    mocks.fsPreviewOperation.mockRejectedValue(new Error("boom"));
    const result = await requestTransferFlow([SRC], DIR, "copy", deps);
    expect(result.kind).toBe("aborted");
    expect(toasts.some((x) => x.message === "boom")).toBe(true);
  });
});

describe("confirmPreviewFlow", () => {
  const pending = {
    preview: preview(),
    paths: [SRC],
    targetDir: DIR,
    effect: "copy" as const,
  };

  it("目标目录不存在：targetMissing 中止", async () => {
    mocks.fsStat.mockResolvedValue([stat(DIR, { exists: false, kind: "missing" })]);
    const result = await confirmPreviewFlow(pending, deps);
    expect(result.kind).toBe("aborted");
    expect(toasts.some((x) => x.message.startsWith("fw.transfer.targetMissing"))).toBe(true);
  });

  it("源全部消失：sourcesVanishedAll 中止", async () => {
    mocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p === DIR ? stat(p, { kind: "dir" }) : stat(p, { exists: false, kind: "missing" }))),
    );
    const result = await confirmPreviewFlow(pending, deps);
    expect(result.kind).toBe("aborted");
    expect(toasts.some((x) => x.message === "fw.transfer.sourcesVanishedAll")).toBe(true);
  });

  it("部分消失：vanished 警告后继续 execute，只带存在项", async () => {
    mocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) =>
        p === DIR ? stat(p, { kind: "dir" }) : p === SRC ? stat(p) : stat(p, { exists: false, kind: "missing" }),
      ),
    );
    const result = await confirmPreviewFlow(
      { preview: preview(), paths: [SRC, SRC2], targetDir: DIR, effect: "copy" },
      deps,
    );
    expect(result).toEqual({ kind: "execute", paths: [SRC], targetDir: DIR, effect: "copy" });
    expect(toasts.some((x) => x.message.startsWith("fw.transfer.sourcesVanished"))).toBe(true);
  });

  it("不完整预演过滤 inaccessible 源，绝不带未知状态执行", async () => {
    mocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => {
        if (p === DIR) return stat(p, { kind: "dir" });
        if (p === SRC || p === LOCKED) return stat(p);
        return stat(p, { exists: false, kind: "missing" });
      }),
    );
    const result = await confirmPreviewFlow(
      {
        preview: preview({ complete: false, inaccessible: [LOCKED] }),
        paths: [SRC, LOCKED],
        targetDir: DIR,
        effect: "copy",
      },
      deps,
    );
    expect(result).toEqual({ kind: "execute", paths: [SRC], targetDir: DIR, effect: "copy" });
  });

  it("复查出新冲突：返回 conflict 并带存在项", async () => {
    mocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) => {
        if (p === DIR) return stat(p, { kind: "dir" });
        if (p === SRC) return stat(p);
        return conflictStat(p);
      }),
    );
    const result = await confirmPreviewFlow(pending, deps);
    expect(result.kind).toBe("conflict");
    if (result.kind === "conflict") {
      expect(result.paths).toEqual([SRC]);
      expect(result.conflicts).toHaveLength(1);
    }
  });

  it("上下文失效：aborted 并提示", async () => {
    mocks.fsStat.mockResolvedValue([stat(DIR, { kind: "dir" })]);
    const result = await confirmPreviewFlow(pending, {
      ...deps,
      validateContext: () => false,
    });
    expect(result.kind).toBe("aborted");
    expect(toasts.some((x) => x.message === "fw.menu.transferContextChanged")).toBe(true);
  });
});

describe("runTransferJob", () => {
  it("复制成功且有 ok 项：onTransferred 触发并返回报告", async () => {
    mocks.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    mocks.fsJobReport.mockResolvedValue(okReport(SRC, `${DIR}\\a.txt`));
    const onTransferred = vi.fn();
    const { job, report } = await runTransferJob({
      effect: "copy",
      paths: [SRC],
      targetDir: DIR,
      t,
      showToast,
      onTransferred,
    });
    expect(job?.status).toBe("completed");
    expect(report?.ok).toBe(1);
    expect(onTransferred).toHaveBeenCalledTimes(1);
    expect(toasts.some((x) => x.message.startsWith("fw.report.copyOk"))).toBe(true);
  });

  it("未传 decisions：start 不带决策参数", async () => {
    mocks.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    mocks.fsJobReport.mockResolvedValue(okReport(SRC, `${DIR}\\a.txt`));
    await runTransferJob({ effect: "copy", paths: [SRC], targetDir: DIR, t, showToast });
    const call = mocks.fsCopyJobStart.mock.calls[0];
    expect(call.slice(0, 3)).toEqual([[SRC], DIR, "rename"]);
    expect(call[5]).toBeUndefined();
  });

  it("传 decisions：start 携带逐项决策", async () => {
    mocks.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    mocks.fsJobReport.mockResolvedValue(okReport(SRC, `${DIR}\\a.txt`));
    const decisions: FsTransferDecision[] = [{ source: SRC, strategy: "rename" }];
    await runTransferJob({
      effect: "copy",
      paths: [SRC],
      targetDir: DIR,
      decisions,
      t,
      showToast,
    });
    expect(mocks.fsCopyJobStart.mock.calls[0][5]).toEqual(decisions);
  });

  it("任务取消：取消提示，报告仍返回", async () => {
    mocks.fsCopyJobStart.mockResolvedValue(jobSnapshot({ status: "cancelled", ok: 0 }));
    const report = okReport(SRC, `${DIR}\\a.txt`);
    mocks.fsJobReport.mockResolvedValue(report);
    const { job, report: returned } = await runTransferJob({
      effect: "copy",
      paths: [SRC],
      targetDir: DIR,
      t,
      showToast,
    });
    expect(job?.status).toBe("cancelled");
    expect(returned).toEqual(report);
    expect(toasts.some((x) => x.message.startsWith("fw.queue.cancelledResult"))).toBe(true);
  });

  it("报告缺失：reportUnavailable 警告，report 为 null", async () => {
    mocks.fsCopyJobStart.mockResolvedValue(jobSnapshot());
    mocks.fsJobReport.mockResolvedValue(null);
    const { report } = await runTransferJob({
      effect: "copy",
      paths: [SRC],
      targetDir: DIR,
      t,
      showToast,
    });
    expect(report).toBeNull();
    expect(toasts.some((x) => x.message.startsWith("fw.queue.reportUnavailable"))).toBe(true);
  });

  it("start 抛错且未归属：未确认提示保留原因，不重发并刷新实际目录/队列", async () => {
    mocks.fsCopyJobStart.mockRejectedValue(new Error("boom"));
    const { job, report } = await runTransferJob({
      effect: "copy",
      paths: [SRC],
      targetDir: DIR,
      t,
      showToast,
    });
    expect(job).toBeNull();
    expect(report).toBeNull();
    expect(toasts).toContainEqual({
      message: 'fw.queue.outcomeUnconfirmedReason:{"reason":"boom"}', kind: "warning",
    });
    expect(mocks.fsCopyJobStart).toHaveBeenCalledTimes(1);
    expect(mocks.invalidateDirs).toHaveBeenCalledWith([DIR, "C:\\src"]);
    expect(mocks.fsJobs).toHaveBeenCalledTimes(1);
  });
});

describe("saveRemoteIntoFolder", () => {
  it("下载成功：保存提示 + onSaved 条目，返回 true", async () => {
    const entries = [{ status: "ok", target: `${DIR}\\pic.png` }];
    mocks.shelfDownloadImageToFolder.mockResolvedValue({
      batch_id: "b1",
      target_id: "t1",
      target_path: DIR,
      op: "copy",
      total: 1,
      success: 1,
      skipped: 0,
      failed: 0,
      partial: 0,
      entries,
    });
    const onSaved = vi.fn();
    const ok = await saveRemoteIntoFolder(DIR, "https://x/pic.png", "image", {
      t,
      showToast,
      onSaved,
    });
    expect(ok).toBe(true);
    expect(onSaved).toHaveBeenCalledWith(entries);
    expect(toasts.some((x) => x.message === "fw.flash.imageSaved")).toBe(true);
  });

  it("有失败项且带原因：payloadDropFailed 提示，返回 false", async () => {
    mocks.shelfDownloadFileToFolder.mockResolvedValue({
      batch_id: "b1",
      target_id: "t1",
      target_path: DIR,
      op: "copy",
      total: 1,
      success: 0,
      skipped: 0,
      failed: 1,
      partial: 0,
      entries: [{ status: "failed", target: null, reason: "权限不足" }],
    });
    const ok = await saveRemoteIntoFolder(DIR, "https://x/f.txt", "file", { t, showToast });
    expect(ok).toBe(false);
    expect(toasts.some((x) => x.message.startsWith("fw.error.payloadDropFailed"))).toBe(true);
  });

  it("下载抛错：imageSaveFailed 提示，返回 false", async () => {
    mocks.shelfDownloadImageToFolder.mockRejectedValue(new Error("net"));
    const ok = await saveRemoteIntoFolder(DIR, "https://x/pic.png", "image", { t, showToast });
    expect(ok).toBe(false);
    expect(toasts.some((x) => x.message.startsWith("fw.error.imageSaveFailed"))).toBe(true);
  });
});

describe("commitPayloadIntoFolder", () => {
  const report = (over: Record<string, unknown> = {}) => ({
    batch_id: "b1",
    target_id: "t1",
    target_path: DIR,
    op: "copy",
    total: 1,
    success: 1,
    skipped: 0,
    failed: 0,
    partial: 0,
    entries: [{ status: "ok", target: `${DIR}\\a.txt` }],
    ...over,
  });

  it("提交成功：payloadSaved 提示 + onSaved", async () => {
    mocks.dragPayloadCommitFolder.mockResolvedValue(report());
    const onSaved = vi.fn();
    await commitPayloadIntoFolder(DIR, "staged-1", 0, { t, showToast, onSaved });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(toasts.some((x) => x.message.startsWith("fw.flash.payloadSaved"))).toBe(true);
  });

  it("stagingSkipped>0：dragStagingPartial 警告", async () => {
    mocks.dragPayloadCommitFolder.mockResolvedValue(report({ skipped: 2 }));
    await commitPayloadIntoFolder(DIR, "staged-1", 2, { t, showToast });
    expect(toasts.some((x) => x.message.startsWith("fw.report.dragStagingPartial"))).toBe(true);
  });

  it("failed>0：按失败原因提示 payloadDropFailed", async () => {
    mocks.dragPayloadCommitFolder.mockResolvedValue(
      report({
        success: 0,
        failed: 1,
        entries: [{ status: "failed", target: null, reason: "占用中" }],
      }),
    );
    await commitPayloadIntoFolder(DIR, "staged-1", 0, { t, showToast });
    expect(toasts.some((x) => x.message.startsWith("fw.error.payloadDropFailed"))).toBe(true);
  });

  it("success=0 且 skipped>0：withSkipped 信息", async () => {
    mocks.dragPayloadCommitFolder.mockResolvedValue(
      report({ success: 0, skipped: 3, entries: [] }),
    );
    await commitPayloadIntoFolder(DIR, "staged-1", 0, { t, showToast });
    expect(toasts.some((x) => x.message.startsWith("fw.report.withSkipped"))).toBe(true);
  });

  it("抛错：payloadDropFailed 错误提示", async () => {
    mocks.dragPayloadCommitFolder.mockRejectedValue(new Error("boom"));
    await commitPayloadIntoFolder(DIR, "staged-1", 0, { t, showToast });
    expect(toasts.some((x) => x.message.startsWith("fw.error.payloadDropFailed"))).toBe(true);
  });
});
