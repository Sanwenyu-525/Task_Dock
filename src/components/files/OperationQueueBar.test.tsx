// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mockJobState = vi.hoisted(() => ({ value: null as unknown }));

const job = {
  id: "job-1",
  kind: "copy" as const,
  status: "running" as const,
  total: 2,
  done: 1,
  ok: 1,
  failed: 0,
  partial: 0,
  skipped: 0,
  phase: "executing",
  cancelable: true,
  cancelRequested: false,
  startedMs: Date.parse("2026-11-27T00:00:01Z"),
  finishedMs: 0,
  failures: [],
  message: null,
  bytesDone: 1024 * 1024,
  bytesTotal: 4 * 1024 * 1024,
};

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string, params?: Record<string, string>) => {
      if (key === "fw.queue.bytes") {
        return `${params?.done} / ${params?.total}（${params?.percent}%）`;
      }
      if (key === "fw.queue.speed") return `速度 ${params?.speed}`;
      if (key === "fw.queue.eta") return `约剩 ${params?.duration}`;
      if (key === "fw.queue.copy") return "复制";
      if (key === "fw.queue.progress") {
        return `${params?.completed}/${params?.total}`;
      }
      return key;
    },
  }),
}));

vi.mock("../../lib/filesWorkspace/operationQueue", () => ({
  QUEUE_CANCEL_SUPPORTED: false,
  subscribeQueue: (listener: (items: never[]) => void) => {
    listener([]);
    return () => {};
  },
}));

vi.mock("../../lib/filesWorkspace/fileJobs", () => ({
  cancelFileJob: vi.fn(),
  currentFileJobs: vi.fn(() => []),
  pauseFileJob: vi.fn(),
  resumeFileJob: vi.fn(),
  retryFileJob: vi.fn().mockResolvedValue({}),
  subscribeFileJobs: (listener: (jobs: unknown[]) => void) => {
    const value = mockJobState.value;
    listener(Array.isArray(value) ? value : [value ?? job]);
    return () => {};
  },
}));

import OperationQueueBar from "./OperationQueueBar";
import {
  cancelFileJob,
  currentFileJobs,
  pauseFileJob,
  resumeFileJob,
  retryFileJob,
} from "../../lib/filesWorkspace/fileJobs";

afterEach(() => {
  cleanup();
  mockJobState.value = null;
  vi.useRealTimers();
  vi.mocked(cancelFileJob).mockReset();
  vi.mocked(pauseFileJob).mockReset();
  vi.mocked(resumeFileJob).mockReset();
  vi.mocked(retryFileJob).mockReset().mockResolvedValue(job as never);
  vi.mocked(currentFileJobs).mockReset().mockReturnValue([]);
});

describe("OperationQueueBar 字节进度", () => {
  it("显示已完成/总量、百分比、速度与剩余时间", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-27T00:00:03Z"));

    render(<OperationQueueBar />);

    expect(screen.getByText("1.0 MB / 4.0 MB（25.0%） · 速度 512 KB/s · 约剩 0:06")).toBeTruthy();
    expect(screen.getByText("复制")).toBeTruthy();
    expect(screen.getByText("1/2")).toBeTruthy();
  });

  it("失败/部分完成的复制任务显示重试按钮并调用新任务", async () => {
    mockJobState.value = {
      ...job,
      status: "partial",
      done: 2,
      ok: 1,
      failed: 1,
      partial: 1,
      cancelable: false,
    };
    render(<OperationQueueBar />);
    fireEvent.click(screen.getByLabelText("fw.queue.retry"));
    await waitFor(() =>
      expect(vi.mocked(retryFileJob)).toHaveBeenCalledWith(
        "job-1",
        expect.stringMatching(/^workspace_retry_job-1_/),
      ),
    );
  });
});

describe("OperationQueueBar 暂停/继续/取消反馈", () => {
  it("暂停成功只上报一次成功，并禁用同任务控制按钮", async () => {
    vi.mocked(pauseFileJob).mockResolvedValue(true);
    const onNotice = vi.fn();
    render(<OperationQueueBar onNotice={onNotice} />);
    fireEvent.click(screen.getByLabelText("fw.queue.pause"));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("fw.queue.actionPauseOk", "success"));
    expect(screen.getByLabelText("fw.queue.pause")).toHaveProperty("disabled", true);
  });

  it("后端拒绝暂停时给出未生效反馈，不假装已暂停", async () => {
    vi.mocked(pauseFileJob).mockResolvedValue(false);
    const onNotice = vi.fn();
    render(<OperationQueueBar onNotice={onNotice} />);
    fireEvent.click(screen.getByLabelText("fw.queue.pause"));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("fw.queue.actionRejected", "warning"),
    );
  });

  it("IPC 异常被捕获并显示错误，不产生 unhandled rejection", async () => {
    vi.mocked(pauseFileJob).mockRejectedValue(new Error("ipc closed"));
    const onNotice = vi.fn();
    render(<OperationQueueBar onNotice={onNotice} />);
    fireEvent.click(screen.getByLabelText("fw.queue.pause"));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("fw.queue.actionFailed", "error"),
    );
  });

  it("继续成功与拒绝分别反馈", async () => {
    mockJobState.value = { ...job, status: "paused", byteDone: 0 };
    vi.mocked(resumeFileJob).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const onNotice = vi.fn();
    render(<OperationQueueBar onNotice={onNotice} />);
    fireEvent.click(screen.getByLabelText("fw.queue.resume"));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("fw.queue.actionResumeOk", "success"));
    cleanup();
    render(<OperationQueueBar onNotice={onNotice} />);
    fireEvent.click(screen.getByLabelText("fw.queue.resume"));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("fw.queue.actionRejected", "warning"),
    );
  });

  it("取消成功、拒绝、异常各自有且只有一次反馈", async () => {
    const onNotice = vi.fn();
    vi.mocked(cancelFileJob).mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("ipc down"));
    render(<OperationQueueBar onNotice={onNotice} />);
    fireEvent.click(screen.getByLabelText("fw.queue.cancel"));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("fw.queue.actionCancelOk", "success"));
    cleanup();
    render(<OperationQueueBar onNotice={onNotice} />);
    fireEvent.click(screen.getByLabelText("fw.queue.cancel"));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("fw.queue.actionRejected", "warning"),
    );
    cleanup();
    render(<OperationQueueBar onNotice={onNotice} />);
    fireEvent.click(screen.getByLabelText("fw.queue.cancel"));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("fw.queue.actionFailed", "error"));
    expect(vi.mocked(cancelFileJob)).toHaveBeenCalledTimes(3);
  });

  it("按钮快照过期但后端任务已结束时给出明确提示，不再发 IPC", async () => {
    vi.mocked(currentFileJobs).mockReturnValue([
      { ...job, status: "completed", cancelable: false },
    ]);
    const onNotice = vi.fn();
    render(<OperationQueueBar onNotice={onNotice} />);
    fireEvent.click(screen.getByLabelText("fw.queue.pause"));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("fw.queue.actionEnded", "warning"),
    );
    expect(vi.mocked(pauseFileJob)).not.toHaveBeenCalled();
  });

  it("同一事件循环连点两次只发一次 IPC", async () => {
    let resolvePause!: (value: boolean) => void;
    vi.mocked(pauseFileJob).mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolvePause = resolve;
      }) as never,
    );
    render(<OperationQueueBar />);
    const button = screen.getByLabelText("fw.queue.pause");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(vi.mocked(pauseFileJob)).toHaveBeenCalledTimes(1);
    resolvePause(true);
    await waitFor(() => expect(screen.getByLabelText("fw.queue.pause")).toHaveProperty("disabled", true));
  });

  it("超过两个任务时显示剩余数量，可展开查看全部", () => {
    mockJobState.value = [
      { ...job, id: "job-1" },
      { ...job, id: "job-2" },
      { ...job, id: "job-3" },
      { ...job, id: "job-4" },
    ];
    const { container } = render(<OperationQueueBar />);
    expect(container.querySelectorAll(".fw-op-queue-item")).toHaveLength(2);
    const more = container.querySelector(".fw-op-more") as HTMLButtonElement;
    expect(more).toBeTruthy();
    expect(more.textContent).toContain("fw.queue.more");
    fireEvent.click(more);
    expect(container.querySelectorAll(".fw-op-queue-item")).toHaveLength(4);
  });
});
