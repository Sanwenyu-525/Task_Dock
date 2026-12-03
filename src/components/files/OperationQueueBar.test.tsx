// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mockJobState = vi.hoisted(() => ({
  value: null as unknown,
  listeners: new Set<(jobs: unknown[]) => void>(),
}));

const mockQueueState = vi.hoisted(() => ({
  value: [] as unknown[],
  listeners: new Set<(items: unknown[]) => void>(),
}));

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
  subscribeQueue: (listener: (items: unknown[]) => void) => {
    mockQueueState.listeners.add(listener);
    listener(mockQueueState.value);
    return () => {
      mockQueueState.listeners.delete(listener);
    };
  },
}));

vi.mock("../../lib/filesWorkspace/fileJobs", () => ({
  cancelFileJob: vi.fn(),
  currentFileJobs: vi.fn(() => []),
  pauseFileJob: vi.fn(),
  resumeFileJob: vi.fn(),
  retryFileJob: vi.fn().mockResolvedValue({}),
  subscribeFileJobs: (listener: (jobs: unknown[]) => void) => {
    mockJobState.listeners.add(listener);
    const value = mockJobState.value;
    listener(Array.isArray(value) ? value : [value ?? job]);
    return () => {
      mockJobState.listeners.delete(listener);
    };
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

const css = readFileSync("src/components/files/files.css", "utf8");

/** 模拟后端任务推送：替换快照并通知所有订阅者。 */
function pushJobs(next: unknown[]) {
  mockJobState.value = next;
  for (const listener of mockJobState.listeners) listener(next);
}

/** 模拟历史遗留本地队列推送（job-backed 操作不应再产生）。 */
function pushQueue(next: unknown[]) {
  mockQueueState.value = next;
  for (const listener of mockQueueState.listeners) listener(next);
}

afterEach(() => {
  cleanup();
  mockJobState.value = null;
  mockJobState.listeners.clear();
  mockQueueState.value = [];
  mockQueueState.listeners.clear();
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

describe("任务状态配色与展开位置（2026-11-29 验收）", () => {
  it("按结果语义着色：进行中=is-running、失败=has-error、跳过=has-warning", () => {
    mockJobState.value = [
      { ...job, id: "j-run", status: "running" as const },
      { ...job, id: "j-fail", status: "failed" as const, done: 2, ok: 0, failed: 2, cancelable: false },
      { ...job, id: "j-skip", status: "completed" as const, done: 2, ok: 1, skipped: 1, cancelable: false },
    ];
    const { container } = render(<OperationQueueBar />);
    fireEvent.click(container.querySelector(".fw-op-more") as HTMLButtonElement);
    const items = Array.from(container.querySelectorAll<HTMLElement>(".fw-op-queue-item"));
    expect(items).toHaveLength(3);
    expect(items[0].className).toContain("is-running");
    expect(items[0].className).not.toContain("has-");
    expect(items[1].className).toContain("has-error");
    expect(items[2].className).toContain("has-warning");
    // 文字内容不变：类型名仍由 locale key 渲染。
    expect(items[1].querySelector(".fw-op-name")?.textContent).toBe("复制");
  });

  it("全部成功与取消结束都不占面板（结果由全局 toast 承载）", () => {
    mockJobState.value = [
      { ...job, id: "j-ok", status: "completed" as const, done: 2, ok: 2, cancelable: false },
      { ...job, id: "j-cancel", status: "cancelled" as const, done: 1, ok: 1, cancelable: false },
    ];
    const { container } = render(<OperationQueueBar />);
    expect(container.querySelector(".fw-op-queue")).toBeNull();
  });

  it("展开/收起按钮是队列第一条真实布局行，任务列表全部位于其后", () => {
    mockJobState.value = [
      { ...job, id: "job-1" },
      { ...job, id: "job-2" },
      { ...job, id: "job-3" },
    ];
    const { container } = render(<OperationQueueBar />);
    const queue = container.querySelector<HTMLElement>(".fw-op-queue")!;
    const more = queue.querySelector<HTMLElement>(".fw-op-more")!;
    // 按钮在上：它是队列容器的第一个子节点。
    expect(queue.firstElementChild).toBe(more);
    const firstItem = queue.querySelector(".fw-op-queue-item")!;
    // 任务行在按钮正下方（真实布局兄弟行，非覆盖浮层）。
    expect(
      firstItem.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    fireEvent.click(more);
    expect(queue.querySelectorAll(".fw-op-queue-item")).toHaveLength(3);
    // 收起行为保持：再点一次回到折叠态。
    fireEvent.click(queue.querySelector<HTMLElement>(".fw-op-more")!);
    expect(queue.querySelectorAll(".fw-op-queue-item")).toHaveLength(2);
  });
});

describe("结果交给全局 toast，面板只留进行中/失败（2026-11-29 用户反馈）", () => {
  it("全部成功：面板不渲染，通过 onNotice 播报一次（全局 showToast 出口）", () => {
    mockJobState.value = { ...job, status: "completed" as const, done: 2, ok: 2, cancelable: false };
    const onNotice = vi.fn();
    const { container } = render(<OperationQueueBar onNotice={onNotice} />);
    expect(container.querySelector(".fw-op-queue")).toBeNull();
    expect(onNotice).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledWith(
      "fw.queue.toastDone",
      "success",
    );
  });

  it("失败/部分完成：面板保留（含重试入口），不抢发成功播报", () => {
    mockJobState.value = {
      ...job,
      status: "partial" as const,
      done: 2,
      ok: 1,
      failed: 1,
      partial: 1,
      cancelable: false,
    };
    const onNotice = vi.fn();
    const { container } = render(<OperationQueueBar onNotice={onNotice} />);
    expect(container.querySelector(".fw-op-queue")).toBeTruthy();
    expect(container.querySelector(".fw-op-queue-item")?.className).toContain("has-error");
    expect(container.querySelector('[aria-label="fw.queue.retry"]')).toBeTruthy();
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("进行中显示进度；完成瞬间收起并只播报一次", () => {
    mockJobState.value = { ...job, status: "running" as const };
    const onNotice = vi.fn();
    const { container } = render(<OperationQueueBar onNotice={onNotice} />);
    expect(container.querySelector(".fw-op-queue")).toBeTruthy();
    expect(onNotice).not.toHaveBeenCalled();

    act(() => {
      pushJobs([{ ...job, status: "completed" as const, done: 2, ok: 2, cancelable: false }]);
    });
    expect(container.querySelector(".fw-op-queue")).toBeNull();
    expect(onNotice).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledWith("fw.queue.toastDone", "success");

    // 同一任务再次回传（进度/刷新）不重复播报。
    act(() => {
      pushJobs([{ ...job, status: "completed" as const, done: 2, ok: 2, cancelable: false }]);
    });
    expect(onNotice).toHaveBeenCalledTimes(1);
  });

  it("取消结束：不占面板，以 warning 播报一次", () => {
    mockJobState.value = { ...job, status: "cancelled" as const, done: 1, ok: 1, cancelable: false };
    const onNotice = vi.fn();
    const { container } = render(<OperationQueueBar onNotice={onNotice} />);
    expect(container.querySelector(".fw-op-queue")).toBeNull();
    expect(onNotice).toHaveBeenCalledWith("fw.queue.toastCancelled", "warning");
  });

  it("未提供 onNotice 时保持静默（嵌入/测试场景不弹全局 toast）", () => {
    mockJobState.value = { ...job, status: "completed" as const, done: 2, ok: 2, cancelable: false };
    const { container } = render(<OperationQueueBar />);
    expect(container.querySelector(".fw-op-queue")).toBeNull();
  });

  it("CSS 契约：面板绝对定位、不占 flex 布局行、带出现动画与阴影", () => {
    const block = css.match(/\.fw-op-queue \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(block).toContain("position: absolute");
    expect(block).not.toContain("flex: 0 0 auto");
    expect(block).toContain("box-shadow: var(--shadow-overlay)");
    expect(css).toContain("@keyframes fw-op-toast-in");
    // 定位参照：面板根节点是 relative 容器。
    const root = css.match(/^\.fw-root \{([\s\S]*?)\n\}/m)?.[1] ?? "";
    expect(root).toContain("position: relative");
    // 全局 toast 是唯一的结果提示样式来源（本面板不复制 `.toast` 的胶囊视觉）。
    expect(block).not.toContain("border-radius: var(--radius-pill)");
  });
});

describe("OperationQueueBar 单一任务事实源（2026-12-01 专项）", () => {
  it("同一任务 ID 同时出现在后端任务与遗留本地队列时只展示一条", () => {
    mockJobState.value = { ...job, id: "dup-1", status: "running" as const };
    pushQueue([
      {
        id: "dup-1",
        effect: "copy",
        total: 3,
        startedAt: 1,
        finishedAt: null,
        status: "running",
        ok: 0,
        failed: 0,
        skipped: 0,
        partial: 0,
        error: null,
      },
    ]);

    render(<OperationQueueBar />);

    // 后端任务与本地条目都叫「复制」：去重后只应出现一次。
    expect(screen.getAllByText("复制")).toHaveLength(1);
  });

  it("没有后端快照的遗留本地条目仍可展示（不只是后端任务）", () => {
    mockJobState.value = [];
    pushQueue([
      {
        id: "legacy-1",
        effect: "copy",
        total: 5,
        startedAt: 1,
        finishedAt: null,
        status: "running",
        ok: 0,
        failed: 0,
        skipped: 0,
        partial: 0,
        error: null,
      },
    ]);

    render(<OperationQueueBar />);
    expect(screen.getByText("复制")).toBeTruthy();
  });
});
