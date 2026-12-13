/**
 * @vitest-environment jsdom
 */
//! 后端任务等待语义：终态即返回、连续两次 NOT_FOUND 才判不可追踪、
//! 普通 IPC 抖动不算任务丢失，等待有上限。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../errors";

const mocks = vi.hoisted(() => ({
  fsArchiveJobResult: vi.fn(),
  invalidateDirs: vi.fn(),
  fsJobCancel: vi.fn(),
  fsJobPause: vi.fn(),
  fsJobResume: vi.fn(),
  fsJobRetry: vi.fn(),
  fsJobStatus: vi.fn(),
  fsJobReport: vi.fn(),
  fsJobs: vi.fn(),
  onRecycleJobProgress: vi.fn(),
}));

vi.mock("./dirCache", () => ({ invalidateDirs: mocks.invalidateDirs }));

vi.mock("../bridge", () => ({
  fsArchiveJobResult: mocks.fsArchiveJobResult,
  fsJobCancel: mocks.fsJobCancel,
  fsJobPause: mocks.fsJobPause,
  fsJobResume: mocks.fsJobResume,
  fsJobRetry: mocks.fsJobRetry,
  fsJobStatus: mocks.fsJobStatus,
  fsJobReport: mocks.fsJobReport,
  fsJobs: mocks.fsJobs,
  onRecycleJobProgress: mocks.onRecycleJobProgress,
  isFileJobTerminal: (job: { status: string }) =>
    ["completed", "partial", "failed", "cancelled"].includes(job.status),
}));

import {
  cancelFileJob,
  confirmedSucceededPaths,
  currentFileJobs,
  finishArchiveFileJob,
  pauseFileJob,
  refreshFileJobs,
  registerFileJob,
  resumeFileJob,
  retryFileJob,
  subscribeFileJobs,
  waitForFileJob,
} from "./fileJobs";

function snapshot(status: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    kind: "delete",
    status,
    total: 3,
    done: 3,
    ok: 2,
    failed: 1,
    skipped: 0,
    partial: 1,
    startedMs: Date.now() - 1,
    finishedMs: Date.now(),
    cancelable: false,
    cancelRequested: false,
    phase: "finishing",
    message: null,
    failures: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.fsArchiveJobResult.mockReset();
  mocks.invalidateDirs.mockReset();
  mocks.fsJobCancel.mockReset();
  mocks.fsJobPause.mockReset();
  mocks.fsJobResume.mockReset();
  mocks.fsJobRetry.mockReset();
  mocks.fsJobStatus.mockReset();
  mocks.fsJobReport.mockReset();
  mocks.fsJobs.mockReset().mockResolvedValue([]);
  mocks.onRecycleJobProgress.mockReset().mockResolvedValue(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe("waitForFileJob", () => {
  it("刚发起即终态的任务直接返回，不等 2.5s 轮询", async () => {
    registerFileJob(snapshot("completed", { id: "job-instant" }) as never);
    await expect(waitForFileJob("job-instant")).resolves.toMatchObject({ status: "completed" });
    expect(mocks.fsJobStatus).not.toHaveBeenCalled();
  });

  it("先收到完成事件，再登记旧 pending 快照，仍直接返回缓存终态", async () => {
    const id = "job-completed-before-register";
    const unsubscribe = subscribeFileJobs(() => {});
    try {
      const onProgress = mocks.onRecycleJobProgress.mock.calls[0][0];
      onProgress(snapshot("completed", { id }));
      registerFileJob(snapshot("pending", {
        id,
        done: 0,
        finishedMs: null,
      }) as never);

      expect(currentFileJobs().find((job) => job.id === id)?.status).toBe("completed");
      await expect(waitForFileJob(id)).resolves.toMatchObject({ id, status: "completed" });
      expect(mocks.fsJobStatus).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("轮询到终态立即返回，不额外空转", async () => {
    mocks.fsJobStatus.mockResolvedValue(snapshot("partial", { id: "job-poll" }));
    const pending = waitForFileJob("job-poll");
    await vi.advanceTimersByTimeAsync(2500);
    await expect(pending).resolves.toMatchObject({ status: "partial", partial: 1 });
  });

  it.each(["paused", "completed"])("轮询在途收到 %s 事件后，旧快照不覆盖新状态", async (status) => {
    const id = "job-late-poll-" + status;
    let resolvePoll!: (job: ReturnType<typeof snapshot>) => void;
    mocks.fsJobStatus.mockReturnValueOnce(new Promise((resolve) => { resolvePoll = resolve; }));
    const unsubscribe = subscribeFileJobs(() => {});
    try {
      const pending = waitForFileJob(id);
      await vi.advanceTimersByTimeAsync(2500);
      expect(mocks.fsJobStatus).toHaveBeenCalledWith(id);
      const onProgress = mocks.onRecycleJobProgress.mock.calls[0][0];
      onProgress(snapshot(status, { id }));
      resolvePoll(snapshot("running", { id }));
      await vi.advanceTimersByTimeAsync(0);
      expect(currentFileJobs().find((job) => job.id === id)?.status).toBe(status);
      if (status === "paused") onProgress(snapshot("completed", { id }));
      await expect(pending).resolves.toMatchObject({ status: "completed" });
    } finally {
      unsubscribe();
    }
  });

  it("连续两次 NOT_FOUND 才判不可追踪，返回 null 而不是伪造成功", async () => {
    mocks.fsJobStatus.mockRejectedValue(
      new AppError("任务不存在或已过期", { code: "NOT_FOUND", category: "not_found" }),
    );
    const pending = waitForFileJob("job-missing");
    await vi.advanceTimersByTimeAsync(2600);
    // 单次 IPC 抖动不算任务丢失。
    await vi.advanceTimersByTimeAsync(2600);
    await expect(pending).resolves.toBeNull();
    expect(mocks.fsJobStatus).toHaveBeenCalledTimes(2);
  });

  it("普通 IPC 错误不冒充任务不存在，恢复后继续等待终态", async () => {
    mocks.fsJobStatus
      .mockRejectedValueOnce(new Error("IPC channel closed"))
      .mockResolvedValueOnce(snapshot("partial", { id: "job-transient" }));
    const pending = waitForFileJob("job-transient");
    await vi.advanceTimersByTimeAsync(2600);
    await vi.advanceTimersByTimeAsync(2600);
    await expect(pending).resolves.toMatchObject({ status: "partial" });
  });

  it("等待有上限：超过 30 分钟仍未终态时返回 null", async () => {
    mocks.fsJobStatus.mockResolvedValue(snapshot("running", { id: "job-long" }));
    const pending = waitForFileJob("job-long");
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000 + 2600);
    await expect(pending).resolves.toBeNull();
  });
});

describe("finishArchiveFileJob", () => {
  it("完成后按需读取真实产物，并保留逐项报告", async () => {
    const id = "archive-completed";
    const result = { path: "D:\\archive.zip", entryCount: 5, totalBytes: 1024 };
    const report = { operationId: "archive-op", entries: [] };
    registerFileJob(snapshot("completed", { id, kind: "compress" }) as never);
    mocks.fsJobReport.mockResolvedValue(report);
    mocks.fsArchiveJobResult.mockResolvedValue(result);

    await expect(finishArchiveFileJob(id)).resolves.toMatchObject({
      job: { id, status: "completed" },
      report,
      result,
    });
    expect(mocks.fsArchiveJobResult).toHaveBeenCalledWith(id);
  });

  it.each(["cancelled", "failed", "partial"])("%s 不读取或推断产物", async (status) => {
    const id = `archive-${status}`;
    registerFileJob(snapshot(status, { id, kind: "extract" }) as never);
    mocks.fsJobReport.mockResolvedValue(null);
    await expect(finishArchiveFileJob(id)).resolves.toMatchObject({
      job: { status },
      result: null,
    });
    expect(mocks.fsArchiveJobResult).not.toHaveBeenCalled();
  });

  it("结果读取失败时保留完成态，但不伪造输出路径", async () => {
    const id = "archive-result-expired";
    registerFileJob(snapshot("completed", { id, kind: "extract" }) as never);
    mocks.fsJobReport.mockResolvedValue(null);
    mocks.fsArchiveJobResult.mockRejectedValue(new Error("任务已过期"));
    await expect(finishArchiveFileJob(id)).resolves.toMatchObject({
      job: { status: "completed" },
      result: null,
    });
  });
});

describe("队列缓存", () => {
  it("容量不足时保留活动任务和最近完成的任务", async () => {
    mocks.fsJobs.mockResolvedValueOnce([]);
    await refreshFileJobs();
    registerFileJob(snapshot("running", { id: "active" }) as never);
    for (let i = 0; i < 61; i += 1) {
      registerFileJob(snapshot("completed", { id: `history-${i}`, finishedMs: Date.now() - 61 + i }) as never);
    }
    const jobs = currentFileJobs();
    expect(jobs).toHaveLength(60);
    expect(jobs[0]).toMatchObject({ id: "active", status: "running" });
    expect(jobs.some((job) => job.id === "history-60")).toBe(true);
    expect(jobs.some((job) => job.id === "history-0")).toBe(false);
  });

  it("并发刷新倒序返回时不回退任务状态", async () => {
    let resolveOlder!: (jobs: ReturnType<typeof snapshot>[]) => void;
    mocks.fsJobs
      .mockReturnValueOnce(new Promise((resolve) => { resolveOlder = resolve; }))
      .mockResolvedValueOnce([snapshot("paused")]);
    const older = refreshFileJobs();
    await refreshFileJobs();
    resolveOlder([snapshot("running")]);
    await older;
    expect(currentFileJobs()).toMatchObject([{ id: "job-1", status: "paused" }]);
  });
});

describe("订阅生命周期", () => {
  it("listen 在卸载后才返回：立即解除，不留下重复监听", async () => {
    const unlisten = vi.fn();
    let resolveListen!: (fn: () => void) => void;
    mocks.onRecycleJobProgress.mockReturnValue(
      new Promise<() => void>((resolve) => {
        resolveListen = resolve;
      }),
    );
    const unsubscribe = subscribeFileJobs(() => {});
    unsubscribe();
    resolveListen(unlisten);
    await Promise.resolve();
    await Promise.resolve();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});

describe("cancelFileJob", () => {
  it("后端拒绝取消时返回 false，不假装已取消", async () => {
    mocks.fsJobCancel.mockResolvedValue(false);
    await expect(cancelFileJob("job-1")).resolves.toBe(false);
  });

  it("真实生效时返回 true", async () => {
    mocks.fsJobCancel.mockResolvedValue(true);
    await expect(cancelFileJob("job-1")).resolves.toBe(true);
  });
});

describe("pauseFileJob / resumeFileJob", () => {
  it("暂停生效返回 true，后端拒绝返回 false（不伪造暂停态）", async () => {
    mocks.fsJobPause.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(pauseFileJob("job-1")).resolves.toBe(true);
    await expect(pauseFileJob("job-1")).resolves.toBe(false);
  });

  it("继续生效返回 true，取消已请求时返回 false", async () => {
    mocks.fsJobResume.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(resumeFileJob("job-1")).resolves.toBe(true);
    await expect(resumeFileJob("job-1")).resolves.toBe(false);
  });
});

describe("retryFileJob", () => {
  it("返回新任务快照并登记，不把旧任务伪造为成功", async () => {
    const next = snapshot("pending", { id: "job-retry", status: "pending" });
    mocks.fsJobRetry.mockResolvedValue(next);
    await expect(retryFileJob("job-1", "retry-op")).resolves.toMatchObject({
      id: "job-retry",
      status: "pending",
    });
    expect(mocks.fsJobRetry).toHaveBeenCalledWith("job-1", "retry-op");
  });

  it("立即完成的移动重试仅刷新已影响的源和已确认目标", async () => {
    mocks.fsJobRetry.mockResolvedValue(snapshot("partial", { id: "retry-move-ready", kind: "move" }));
    mocks.fsJobReport.mockResolvedValue({
      entries: [
        { source: "D:\\src\\a.txt", target: "E:\\out\\a.txt", status: "ok" },
        { source: "D:\\src\\b.txt", target: "E:\\out\\b.txt", status: "partial" },
        { source: "D:\\unknown\\c.txt", target: null, status: "partial" },
        { source: "D:\\failed\\bad.txt", target: "E:\\not-written\\bad.txt", status: "failed" },
        { source: "D:\\skipped\\skip.txt", target: "E:\\not-written\\skip.txt", status: "skipped" },
      ],
    });

    await retryFileJob("job-first-move");
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.fsJobReport).toHaveBeenCalledWith("retry-move-ready");
    expect(mocks.fsJobStatus).not.toHaveBeenCalled();
    expect(mocks.invalidateDirs).toHaveBeenCalledExactlyOnceWith([
      "D:\\src", "E:\\out", "D:\\unknown",
    ]);
  });

  it("重试的报告不可读取时不猜要刷新的目录", async () => {
    mocks.fsJobRetry.mockResolvedValue(snapshot("completed", { id: "retry-copy-no-report", kind: "copy" }));
    mocks.fsJobReport.mockRejectedValue(new Error("expired"));
    await retryFileJob("job-first-copy");
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.fsJobReport).toHaveBeenCalledWith("retry-copy-no-report");
    expect(mocks.invalidateDirs).not.toHaveBeenCalled();
  });
});

describe("confirmedSucceededPaths", () => {
  const requested = ["D:\\a\\ok.txt", "D:\\a\\failed.txt", "D:\\a\\skipped.txt", "D:\\a\\partial.txt"];
  const report = {
    operationId: "delete-op",
    attempted: requested.length,
    ok: 1,
    failed: 1,
    skipped: 1,
    partial: 1,
    entries: [
      { source: "D:\\a\\ok.txt", target: null, status: "ok" as const, reason: null },
      { source: "D:\\a\\failed.txt", target: null, status: "failed" as const, reason: "denied" },
      { source: "D:\\a\\skipped.txt", target: null, status: "skipped" as const, reason: "busy" },
      { source: "D:\\a\\partial.txt", target: null, status: "partial" as const, reason: "locked" },
    ],
  };

  it("只返回报告明确 ok 且属于原请求的路径", () => {
    expect(confirmedSucceededPaths(report, requested)).toEqual(["D:\\a\\ok.txt"]);
  });

  it("报告读取失败时不返回任何路径（不得按任务结束推断成功）", () => {
    expect(confirmedSucceededPaths(null, requested)).toEqual([]);
  });

  it("报告缺失请求路径时不会误删（只认逐项 source 命中）", () => {
    expect(confirmedSucceededPaths(report, ["D:\\a\\other.txt"])).toEqual([]);
  });

  it("大小写/分隔符差异按 Windows 规则命中，但返回原选择字符串", () => {
    const variants = [requested[0].toLowerCase().replace(/\\/g, "/")];
    expect(confirmedSucceededPaths(report, variants)).toEqual(variants);
  });

  it("空报告条目（例如取消后尚未处理）不返回成功项", () => {
    expect(confirmedSucceededPaths({ ...report, entries: [] }, requested)).toEqual([]);
  });
});
