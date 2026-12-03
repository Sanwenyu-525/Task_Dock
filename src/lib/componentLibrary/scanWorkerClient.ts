//! 扫描解析 Worker 客户端：主线程唯一入口。
//!
//! 生产环境必须通过 Worker 解析；没有 Worker 时明确失败，不回退为不可取消的
//! 主线程同步解析。取消/异常会终止 Worker，缓存随 Worker 丢弃。

import type { ParseScanResult } from "./scanParse";
import type { ScanFilePayload } from "./ipc";

export interface ParseJobOptions {
  budgetMs: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

type WorkerReply =
  | { type: "progress"; jobId: string; done: number; total: number }
  | { type: "result"; jobId: string; result: ParseScanResult }
  | { type: "cancelled"; jobId: string }
  | { type: "error"; jobId: string; error: string };

let worker: Worker | null = null;
let jobSeq = 0;
let activeJobId: string | null = null;

function abortError(): Error {
  const error = new Error("扫描已取消");
  error.name = "AbortError";
  return error;
}

function createWorker(): Worker {
  return new Worker(new URL("./scanWorker.ts", import.meta.url), {
    type: "module",
    name: "taskdock-component-scan",
  });
}

function terminateWorker(): void {
  if (!worker) return;
  worker.terminate();
  worker = null;
}

/**
 * 执行一次解析任务。同一时间只允许一个任务；调用方在启动新扫描前应先 abort 旧的。
 */
export function runParseJob(
  files: ScanFilePayload[],
  options: ParseJobOptions,
): Promise<ParseScanResult> {
  if (typeof Worker === "undefined") {
    return Promise.reject(
      new Error(
        "SCAN_WORKER_UNAVAILABLE: 当前环境不支持 Web Worker，已拒绝回退到不可取消的同步解析。",
      ),
    );
  }
  if (activeJobId) {
    return Promise.reject(new Error("SCAN_WORKER_BUSY: 已有解析任务在执行"));
  }

  if (options.signal?.aborted) return Promise.reject(abortError());

  const jobId = `parse_${++jobSeq}`;
  activeJobId = jobId;
  try {
    worker ??= createWorker();
  } catch (error) {
    activeJobId = null;
    return Promise.reject(error);
  }
  const current = worker;

  return new Promise<ParseScanResult>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      current.removeEventListener("message", onMessage);
      current.removeEventListener("error", onError);
      current.removeEventListener("messageerror", onMessageError);
      options.signal?.removeEventListener("abort", onAbort);
      if (activeJobId === jobId) activeJobId = null;
    };

    const fail = (error: Error, terminate = false) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (terminate) terminateWorker();
      reject(error);
    };

    const onMessage = (event: MessageEvent<WorkerReply>) => {
      const data = event.data;
      if (!data || data.jobId !== jobId) return;
      if (data.type === "progress") {
        options.onProgress?.(data.done, data.total);
        return;
      }
      if (data.type === "result") {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(data.result);
        return;
      }
      if (data.type === "cancelled") {
        fail(abortError());
        return;
      }
      if (data.type === "error") {
        fail(new Error(data.error), true);
      }
    };

    const onError = (event: ErrorEvent) => {
      fail(new Error(`SCAN_WORKER_ERROR: ${event.message || "Worker 执行失败"}`), true);
    };

    const onMessageError = () => {
      fail(new Error("SCAN_WORKER_ERROR: Worker 消息通道失败"), true);
    };

    const onAbort = () => {
      // 先发协作取消消息，再终止 Worker：同步 TypeChecker 期间也能立即停止。
      try {
        current.postMessage({ type: "cancel", jobId });
      } catch {
        // Worker 已不可用：terminate 仍会回收。
      }
      fail(abortError(), true);
    };

    current.addEventListener("message", onMessage);
    current.addEventListener("error", onError);
    current.addEventListener("messageerror", onMessageError);
    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      current.postMessage({ type: "parse", jobId, files, budgetMs: options.budgetMs });
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)), true);
    }
  });
}

/** 测试与异常回收：终止 Worker 并丢弃解析缓存。 */
export function resetScanWorker(): void {
  activeJobId = null;
  terminateWorker();
}
