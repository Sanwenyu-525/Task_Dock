//! 扫描解析 Worker 入口：只接收受控文件内容并返回解析结果。
//!
//! 取消协议：
//! - 主线程发送 `{ type: "cancel", jobId }`；Worker 在文件边界协作退出；
//! - 主线程同时在取消后 `terminate()`，保证正在执行的同步 TypeChecker 也能停止；
//! - 缓存只存在于 Worker 生命周期内，终止即丢弃，不污染后续扫描。

import {
  createScanParseCache,
  parseScanFiles,
  type ParseScanResult,
} from "./scanParse";
import type { ScanFilePayload } from "./ipc";

interface ParseRequest {
  type: "parse";
  jobId: string;
  files: ScanFilePayload[];
  budgetMs: number;
}

interface CancelRequest {
  type: "cancel";
  jobId: string;
}

type WorkerRequest = ParseRequest | CancelRequest;

const cache = createScanParseCache();
const cancelledJobs = new Set<string>();

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: unknown) => void;
};

scope.onmessage = (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "cancel") {
    cancelledJobs.add(data.jobId);
    return;
  }
  if (data.type !== "parse") return;
  const { jobId, files, budgetMs } = data;

  void (async () => {
    try {
      const result: ParseScanResult = await parseScanFiles(files, {
        budgetMs,
        cache,
        shouldCancel: () => cancelledJobs.has(jobId),
        onProgress: (done, total) => {
          scope.postMessage({ type: "progress", jobId, done, total });
        },
      });
      if (cancelledJobs.has(jobId)) {
        scope.postMessage({ type: "cancelled", jobId });
        return;
      }
      scope.postMessage({ type: "result", jobId, result });
    } catch (error) {
      scope.postMessage({ type: "error", jobId, error: errorText(error) });
    } finally {
      cancelledJobs.delete(jobId);
    }
  })();
};
