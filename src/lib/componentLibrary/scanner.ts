//! 外部项目扫描编排：Rust 授权/取文件 → Worker 解析 → 单事务提交。
//!
//! 解析在可终止的 Web Worker 中执行（`scanWorkerClient`），主线程只负责：
//! - prepare / commit 两次 IPC；
//! - 取消时立即通知原生任务并终止 Worker；
//! - 任何异常/取消/加载失败都走统一清理（cancel + finish），不留下幽灵任务；
//! - 未完成的解析结果绝不提交。
//!
//! 安全：文件内容来自 Rust 的受限读取（根目录校验、符号链接跳过、大小/数量上限）；
//! 解析只做文本分析，不 eval、不 import 用户模块、不写用户目录。

import type { ScannedComponentMeta } from "./manifestTypes";
import {
  cancelComponentScan,
  commitComponentScan,
  finishComponentScan,
  prepareComponentScan,
  type ScanCommitResult,
  type ScanPrepareResult,
} from "./ipc";
import { runParseJob, resetScanWorker } from "./scanWorkerClient";

export interface ScanProgress {
  phase: "prepare" | "parse" | "commit";
  done: number;
  total: number;
}

export interface ScanReport {
  filesSeen: number;
  filesParsed: number;
  filesSkipped: number;
  reusedFiles: number;
  componentsFound: number;
  tokensFound: number;
  importsResolved: number;
  importsUnresolved: number;
  declarations: number;
  durationMs: number;
  truncated: boolean;
  budgetExceeded: boolean;
  framework: string;
  assetCounts?: { "react-component": number; hook: number; style: number };
  skippedReasons: Record<string, number>;
  errors: string[];
}

export interface ScanOutcome {
  result: ScanCommitResult | null;
  components: number;
  tokens: number;
  truncated: boolean;
  cancelled: boolean;
  warnings: string[];
  report: ScanReport;
}

export interface ScanOptions {
  projectId?: string | null;
  signal?: AbortSignal;
  /** 原生扫描任务 ID；未传时由本次扫描生成，prepare/parse 取消会带回原生任务表。 */
  scanId?: string;
  /** 解析预算；超时以 partial 提交，保留上一次完整索引。 */
  budgetMs?: number;
}

/** 扫描阶段的前端校验：Rust 已拒绝的场景在伪造数据上也不能继续解析。 */
export function assertSupportedScanFramework(framework: string): void {
  if (framework !== "react") {
    throw new Error(
      `UNSUPPORTED_FRAMEWORK: 扫描返回 ${framework}，当前适配器只支持 React + TypeScript，已拒绝解析与提交。`,
    );
  }
}

function abortError(): Error {
  const error = new Error("扫描已取消");
  error.name = "AbortError";
  return error;
}

/** 统一清理：取消 + 释放原生任务；任何异常路径都必须经过这里。 */
async function cleanupScanTask(scanId: string): Promise<void> {
  await cancelComponentScan(scanId).catch(() => undefined);
  await finishComponentScan(scanId).catch(() => undefined);
}

function emptyReport(prepared: ScanPrepareResult, startedAt: number): ScanReport {
  return {
    filesSeen: prepared.filesSeen,
    filesParsed: 0,
    filesSkipped: prepared.skipped,
    reusedFiles: 0,
    componentsFound: 0,
    tokensFound: 0,
    importsResolved: 0,
    importsUnresolved: 0,
    declarations: 0,
    durationMs: Math.round(performance.now() - startedAt),
    truncated: prepared.truncated,
    budgetExceeded: false,
    framework: prepared.framework,
    skippedReasons: {},
    errors: [...prepared.errors],
  };
}

/** 测试专用：终止 Worker 并丢弃解析缓存。 */
export function clearScannerCacheForTests(): void {
  resetScanWorker();
}

export async function scanLocalProject(
  sourceId: string,
  onProgress?: (progress: ScanProgress) => void,
  options: ScanOptions = {},
): Promise<ScanOutcome> {
  const startedAt = performance.now();
  const budgetMs = options.budgetMs ?? 30_000;
  const signal = options.signal;
  const scanId =
    options.scanId ??
    `scan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  if (signal?.aborted) throw abortError();
  onProgress?.({ phase: "prepare", done: 0, total: 1 });

  // 原生 prepare 的 invoke 不可中断；监听 abort 后立即通知原生任务，遍历/读取会协作退出。
  // commit 开始后置位 commitStarted，不再发送取消，避免把不可取消阶段伪装成可取消。
  let commitStarted = false;
  let prepared: ScanPrepareResult | null = null;
  const onAbort = () => {
    if (commitStarted) return;
    void cancelComponentScan(scanId).catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    try {
      prepared = await prepareComponentScan(sourceId, options.projectId ?? null, scanId);
    } catch (error) {
      // invoke 本身不能中断；协作式取消由原生任务表在目录遍历/读取时检查。
      await cleanupScanTask(scanId);
      throw error;
    }
    assertSupportedScanFramework(prepared.framework);
    const report = emptyReport(prepared, startedAt);
    if (signal?.aborted) {
      throw abortError();
    }

    let parsed: Awaited<ReturnType<typeof runParseJob>>;
    try {
      parsed = await runParseJob(prepared.files, {
        budgetMs,
        signal,
        onProgress: (done, total) => onProgress?.({ phase: "parse", done, total }),
      });
    } catch (error) {
      // 取消、Worker 异常、TypeScript 动态加载失败都走统一清理。
      await cleanupScanTask(scanId);
      throw error;
    }

    if (signal?.aborted) {
      await cleanupScanTask(scanId);
      throw abortError();
    }

    report.filesParsed = parsed.filesParsed;
    report.filesSkipped += parsed.filesSkipped;
    report.reusedFiles = parsed.reusedFiles;
    report.declarations = parsed.declarations;
    report.importsResolved = parsed.importsResolved;
    report.importsUnresolved = parsed.importsUnresolved;
    report.skippedReasons = parsed.skippedReasons;
    report.errors.push(...parsed.errors);
    report.budgetExceeded = parsed.budgetExceeded;
    report.assetCounts = {
      "react-component": parsed.components.filter((asset) => asset.assetType === "react-component").length,
      hook: parsed.components.filter((asset) => asset.assetType === "hook").length,
      style: parsed.components.filter((asset) => asset.assetType === "style").length,
    };
    report.componentsFound = report.assetCounts["react-component"];
    report.tokensFound = parsed.tokens.length;

    const truncated = prepared.truncated || parsed.budgetExceeded;
    const status: "succeeded" | "partial" =
      truncated || report.errors.length || (parsed.components.length === 0 && parsed.tokens.length === 0)
        ? "partial"
        : "succeeded";
    onProgress?.({ phase: "commit", done: prepared.files.length, total: prepared.files.length });

    const payloadComponents = parsed.components.map((component) => ({
      ...component,
      sourceId,
    }));

    // 从这里开始进入提交阶段：前端不再调用 cancel；原生侧 begin_commit 会拒绝迟到的取消。
    commitStarted = true;
    const result = await commitComponentScan({
      sourceId,
      projectId: options.projectId ?? null,
      scanId: prepared.scanId,
      status,
      filesSeen: prepared.filesSeen,
      filesParsed: parsed.filesParsed,
      truncated,
      errors: [
        ...report.errors,
        ...(prepared.truncated ? ["扫描范围达到文件、深度或总量上限，覆盖不完整"] : []),
        ...(parsed.budgetExceeded ? ["扫描时间预算耗尽，已按 partial 提交"] : []),
        ...(parsed.components.length === 0 && parsed.tokens.length === 0 ? ["未识别到支持的资产；不能据此断言项目没有资产"] : []),
      ].slice(0, 50),
      components: payloadComponents,
      tokens: parsed.tokens,
      report: { ...report, truncated },
    });

    report.tokensFound = parsed.tokens.length;
    report.truncated = truncated;
    report.durationMs = Math.round(performance.now() - startedAt);

    return {
      result,
      components: report.componentsFound,
      tokens: parsed.tokens.length,
      truncated,
      cancelled: false,
      warnings: [
        ...report.errors,
        ...(prepared.truncated ? ["扫描范围达到文件、深度或总量上限，覆盖不完整"] : []),
        ...(parsed.budgetExceeded ? ["扫描时间预算耗尽，已保留已发布索引"] : []),
        ...(parsed.components.length === 0 && parsed.tokens.length === 0 ? ["未识别到支持的资产，结果不完整"] : []),
      ],
      report,
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // finish 幂等：commit 成功后原生任务已释放，其余路径（取消/异常）在这里兜底释放。
    await finishComponentScan(scanId).catch(() => undefined);
  }
}

/** 供 UI 显示：把后端条目补上 `sourceId`（查询已带，防御式归一）。 */
export function normalizeScanned(rows: ScannedComponentMeta[], sourceId: string): ScannedComponentMeta[] {
  return rows.map((row) => ({ ...row, sourceId: row.sourceId || sourceId }));
}
