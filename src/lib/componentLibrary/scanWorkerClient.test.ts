/**
 * @vitest-environment node
 *
 * Worker 客户端：消息协议、取消消息 + terminate、异常回收。
 * 不启动真实 Worker；用受控替身验证主线程清理路径。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetScanWorker, runParseJob } from "./scanWorkerClient";
import type { ParseScanResult } from "./scanParse";

type Listener = (event: unknown) => void;

class FakeWorker {
  static instances: FakeWorker[] = [];
  readonly posted: Array<Record<string, unknown>> = [];
  readonly listeners = new Map<string, Set<Listener>>();
  terminated = false;

  constructor(
    readonly url: URL,
    readonly options?: WorkerOptions,
  ) {
    FakeWorker.instances.push(this);
  }

  addEventListener(type: string, listener: Listener) {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  postMessage(message: Record<string, unknown>) {
    this.posted.push(message);
  }

  terminate() {
    this.terminated = true;
  }

  emit(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

const FILES = [{ relativePath: "src/Button.tsx", content: "export const Button = () => null;", contentHash: "h1" }];

function emptyResult(): ParseScanResult {
  return {
    components: [],
    tokens: [],
    declarations: 0,
    filesParsed: 0,
    filesSkipped: 0,
    reusedFiles: 0,
    budgetExceeded: false,
    skippedReasons: {},
    importsResolved: 0,
    importsUnresolved: 0,
    errors: [],
  };
}

beforeEach(() => {
  resetScanWorker();
  FakeWorker.instances = [];
  vi.stubGlobal("Worker", FakeWorker);
});

afterEach(() => {
  resetScanWorker();
  vi.unstubAllGlobals();
});

describe("scanWorkerClient", () => {
  it("发送 parse 消息并在 result 返回后解析", async () => {
    const pending = runParseJob(FILES, { budgetMs: 1000 });
    const worker = FakeWorker.instances[0];
    expect(worker.posted[0]).toMatchObject({
      type: "parse",
      budgetMs: 1000,
      files: FILES,
    });
    const jobId = worker.posted[0].jobId as string;

    worker.emit("message", {
      data: { type: "progress", jobId, done: 1, total: 1 },
    });
    worker.emit("message", { data: { type: "result", jobId, result: emptyResult() } });

    await expect(pending).resolves.toMatchObject({ components: [] });
    expect(worker.terminated).toBe(false);
  });

  it("取消时发送 cancel 消息并 terminate，拒绝 AbortError", async () => {
    const controller = new AbortController();
    const pending = runParseJob(FILES, { budgetMs: 1000, signal: controller.signal });
    const worker = FakeWorker.instances[0];
    const jobId = worker.posted[0].jobId as string;

    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(worker.posted).toContainEqual({ type: "cancel", jobId });
    expect(worker.terminated).toBe(true);
  });

  it("Worker 异常时 terminate 并拒绝明确错误", async () => {
    const pending = runParseJob(FILES, { budgetMs: 1000 });
    const worker = FakeWorker.instances[0];
    worker.emit("error", { message: "boom" });
    await expect(pending).rejects.toThrow(/SCAN_WORKER_ERROR/);
    expect(worker.terminated).toBe(true);
  });

  it("没有 Worker 时拒绝，不回退同步解析", async () => {
    vi.unstubAllGlobals();
    // node 环境默认没有 Worker
    vi.stubGlobal("Worker", undefined);
    await expect(runParseJob(FILES, { budgetMs: 1000 })).rejects.toThrow(
      /SCAN_WORKER_UNAVAILABLE/,
    );
  });
});
