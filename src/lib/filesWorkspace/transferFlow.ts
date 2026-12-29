//! 复制/移动传输的共享编排：预演门禁、同名冲突复查、后端任务收尾、下载/载荷落盘。
//! 两侧只保留薄壳（busy/status 文案、上下文校验、面板记账钩子）；预检、冲突复查、任务启动与结果提示在本模块唯一实现。

import {
  dragPayloadCommitFolder,
  fsCopyJobStart,
  fsMoveJobStart,
  fsStat,
  shelfDownloadFileToFolder,
  shelfDownloadImageToFolder,
  type FileJobSnapshot,
  type FsOpReport,
  type FsTransferDecision,
  type OperationPreview,
} from "../bridge";
import { errorMessage } from "../errors";
import { isLogged, startTracedOperation } from "../diagnostics";
import type { MessageKey } from "../../i18n";
import {
  showFileJobOutcome, showFileJobReceiptIssue, showFsOpOutcome, type FileJobReceiptPhase,
} from "../../components/files/fsOpFeedback";
import { invalidateDirs } from "./dirCache";
import { finishFileJob, registerFileJob } from "./fileJobs";
import {
  needsRecursivePreview,
  previewFileOperation,
  previewRequiresConfirmation,
} from "./operationPreview";
import { normalizePath } from "./pathUtils";
import {
  checkSourcesExist,
  detectTransferConflicts,
  filterTransferablePaths,
  transferRefreshDirs,
  type ConflictStrategy,
  type TransferConflict,
  type TransferEffect,
} from "./transfer";

type Translator = (key: MessageKey, vars?: Record<string, string | number>) => string;
type ShowToast = (
  message: string,
  options?: { kind?: "success" | "error" | "warning" | "info" },
) => void;

export interface TransferFlowDeps {
  t: Translator;
  showToast: ShowToast;
  /** 上下文校验：false 时提示 fw.menu.transferContextChanged 并中止；缺省恒 true。 */
  validateContext?: () => boolean;
}

export interface PendingPreview {
  preview: OperationPreview;
  paths: string[];
  targetDir: string;
  effect: TransferEffect;
}

export type ConfirmPreviewResult =
  | { kind: "aborted" }
  | { kind: "conflict"; paths: string[]; targetDir: string; effect: TransferEffect; conflicts: TransferConflict[] }
  | { kind: "execute"; paths: string[]; targetDir: string; effect: TransferEffect };

export type RequestTransferResult =
  | { kind: "empty" }
  | { kind: "aborted" }
  | { kind: "preview"; preview: OperationPreview; paths: string[]; targetDir: string; effect: TransferEffect }
  | { kind: "conflict"; paths: string[]; targetDir: string; effect: TransferEffect; conflicts: TransferConflict[] }
  | { kind: "execute"; paths: string[]; targetDir: string; effect: TransferEffect };

/** 发起复制/移动：先过滤同目录/自身子树；含目录或大批量先只读预演；需确认交回面板，否则复查冲突。预演/预检失败一律中止，不静默降级为直接执行。 */
export async function requestTransferFlow(
  paths: string[],
  targetDir: string,
  effect: TransferEffect,
  deps: TransferFlowDeps,
): Promise<RequestTransferResult> {
  const { t, showToast, validateContext } = deps;
  if (!paths.length) return { kind: "empty" };
  const effective = filterTransferablePaths(paths, targetDir);
  if (!effective.length) {
    showToast(t("fw.quick.alreadyHere"), { kind: "info" });
    return { kind: "empty" };
  }
  try {
    if (await needsRecursivePreview(effective, effect)) {
      const preview = await previewFileOperation({ paths: effective, targetDir, effect });
      if (previewRequiresConfirmation(preview, effect)) {
        if (validateContext && !validateContext()) {
          showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
          return { kind: "aborted" };
        }
        return { kind: "preview", preview, paths: effective, targetDir, effect };
      }
    }
    const conflicts = await detectTransferConflicts(effective, targetDir);
    if (validateContext && !validateContext()) {
      showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
      return { kind: "aborted" };
    }
    if (conflicts.length > 0) {
      return { kind: "conflict", paths: effective, targetDir, effect, conflicts };
    }
    return { kind: "execute", paths: effective, targetDir, effect };
  } catch (e) {
    showToast(errorMessage(e), { kind: "error" });
    return { kind: "aborted" };
  }
}

/** 预演确认（FW-OPS-003）：预演不是执行授权——确认瞬间重新校验磁盘状态。复查目标目录存在且为目录、源条目仍存在、重新检测冲突；取消不产生写入。 */
export async function confirmPreviewFlow(
  pending: PendingPreview,
  deps: TransferFlowDeps,
): Promise<ConfirmPreviewResult> {
  const { t, showToast, validateContext } = deps;
  const stillCurrent = () => {
    if (!validateContext || validateContext()) return true;
    showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
    return false;
  };
  if (!stillCurrent()) return { kind: "aborted" };
  try {
    const [targetStat] = await fsStat([pending.targetDir]);
    if (!stillCurrent()) return { kind: "aborted" };
    if (!targetStat?.exists || targetStat.kind !== "dir") {
      showToast(t("fw.transfer.targetMissing", { path: pending.targetDir }), { kind: "error" });
      return { kind: "aborted" };
    }
    let paths = pending.paths;
    if (!pending.preview.complete) {
      // 只处理可访问项：剔除预演时无法统计的源，绝不带上未知状态执行。
      const inaccessible = new Set(
        pending.preview.inaccessible.map((p) => normalizePath(p).toLowerCase()),
      );
      paths = paths.filter((p) => !inaccessible.has(normalizePath(p).toLowerCase()));
    }
    const { existing, vanished } = await checkSourcesExist(paths);
    if (!existing.length) {
      showToast(t("fw.transfer.sourcesVanishedAll"), { kind: "warning" });
      return { kind: "aborted" };
    }
    if (vanished.length > 0) {
      showToast(t("fw.transfer.sourcesVanished", { count: vanished.length }), { kind: "warning" });
    }
    if (!stillCurrent()) return { kind: "aborted" };
    const conflicts = await detectTransferConflicts(existing, pending.targetDir);
    if (!stillCurrent()) return { kind: "aborted" };
    if (conflicts.length > 0) {
      return {
        kind: "conflict",
        paths: existing,
        targetDir: pending.targetDir,
        effect: pending.effect,
        conflicts,
      };
    }
    return { kind: "execute", paths: existing, targetDir: pending.targetDir, effect: pending.effect };
  } catch (e) {
    showToast(errorMessage(e), { kind: "error" });
    return { kind: "aborted" };
  }
}

/** 实际提交与终态证据：不把空 report、IPC 异常或本地回调失败混为可安全重试。 */
export type TransferJobReceipt =
  | { kind: "not-started" }
  | { kind: "unknown" }
  | { kind: "terminal"; job: FileJobSnapshot; report: FsOpReport | null };

export interface RunTransferJobArgs {
  effect: TransferEffect;
  paths: string[];
  targetDir: string;
  /** 同名策略，默认 "rename"（保留两者）。 */
  strategy?: ConflictStrategy;
  /** 逐项冲突决策；传入后 start 多带一个决策参数。 */
  decisions?: FsTransferDecision[];
  t: Translator;
  showToast: ShowToast;
  /** 入队开始前（完整页：unboundTransferStarts += 1）。 */
  beforeJobStart?: () => void;
  /** start IPC settled 后（与 beforeJobStart 配对：完整页计数 -1 并刷新通知）。 */
  afterJobStartSettled?: () => void;
  /** start 返回后（完整页：登记活动通知 job.id）。 */
  afterJobStarted?: (job: FileJobSnapshot) => void;
  /** 任务收尾后、结果提示前（完整页：move 清来源选择 + remap 标签路径）。 */
  afterJobSettled?: (job: FileJobSnapshot | null, report: FsOpReport | null) => void;
  /** 有 ok 项落地（胶囊 afterSaved 用；报告缺失/取消不触发）。 */
  onTransferred?: (report: FsOpReport) => void;
  /** 同一剪切批次只按真实提交/终态证据收尾，普通复制不需要该回调。 */
  onReceipt?: (receipt: TransferJobReceipt) => void;
  /** 整段收尾（完整页：活动通知移除、最近通知集合裁剪）。 */
  onFinalized?: (job: FileJobSnapshot | null, report: FsOpReport | null) => void;
  /** 落地后失效相关目录缓存；缺省 true。胶囊 afterSaved 已刷新目标目录，可传 false 避免重复刷新。 */
  invalidate?: boolean;
}

/** 启动后端复制/移动任务并统一收尾：trace/op 归因、任务登记、终态等待、目录失效、结果提示；IPC 抛错按是否已归属补终态并提示。返回终态快照与逐项报告（报告缺失为 null，调用方不得据此清源）。 */
export async function runTransferJob(
  args: RunTransferJobArgs,
): Promise<{ job: FileJobSnapshot | null; report: FsOpReport | null }> {
  const { effect, paths, targetDir, strategy = "rename", decisions, t, showToast } = args;
  // 操作 ID 与 trace 由前端生成、Rust 沿用；traceId 贯穿 operation → IPC → Rust 诊断事件，只做关联、不参与鉴权。
  const { operation: op, traceId } = startTracedOperation(
    "file",
    effect === "copy" ? "workspace_copy" : "workspace_move",
    {
      component: "文件工作区",
      metadata: { count: paths.length },
    },
  );
  let job: FileJobSnapshot | null = null;
  let report: FsOpReport | null = null;
  let phase: FileJobReceiptPhase = "before";
  let receipt: TransferJobReceipt = { kind: "not-started" };
  const affectedDirs = transferRefreshDirs(paths, targetDir);
  const refreshAffected = () => invalidateDirs(affectedDirs);
  try {
    op.stage("job");
    // 后端是标准 fsops 任务：状态、进度与取消全部来自 JobRegistry / 事件；外层不再套前端并发槽。
    const start = effect === "copy" ? fsCopyJobStart : fsMoveJobStart;
    args.beforeJobStart?.();
    try {
      phase = "start";
      receipt = { kind: "unknown" };
      job = decisions
        ? await start(paths, targetDir, strategy, op.id, traceId, decisions)
        : await start(paths, targetDir, strategy, op.id, traceId);
      phase = "finish";
    } finally {
      args.afterJobStartSettled?.();
    }
    args.afterJobStarted?.(job);
    // 即时快照只反映入队/预检结果：终态失败或取消如实归因；运行中不伪造成功或实时进度，业务终态由 Rust 按同一 operation_id 写入权威诊断。
    if (job.status === "failed") {
      op.fail(
        {
          code: job.failures[0]?.code ?? "FS_OP_JOB_FAILED",
          message: job.message ?? undefined,
        },
        { stage: "job", metadata: { total: job.total, failed: job.failed } },
      );
    } else if (job.status === "cancelled" || job.status === "cancelling") {
      op.cancel(job.message ?? undefined);
    }
    registerFileJob(job);
    const finished = await finishFileJob(job.id);
    const final = finished.job;
    phase = "settled";
    if (!final) {
      // 即使成功时由调用方自行刷新（invalidate=false），未知结果也必须对账；
      // 不将未确认报告交给清理源选择/剪贴板的回调。
      showFileJobReceiptIssue({ phase: "finish", refresh: refreshAffected, t, showToast });
      args.afterJobSettled?.(null, null);
      return { job: null, report: null };
    }
    report = finished.report;
    receipt = { kind: "terminal", job: final, report };
    if (args.invalidate !== false) {
      refreshAffected();
    }
    args.afterJobSettled?.(final, report);
    if (final.status === "cancelled" || final.status === "cancelling") {
      showFileJobOutcome({ effect, job: final, t, showToast });
      return { job: final, report };
    }
    if (report) {
      // 业务终态由 Rust 写入诊断（同一 operation_id）；这里只讲清失败项数与原因，不重复上报同一故障。
      showFsOpOutcome({ effect, report, t, showToast });
      if (report.ok > 0) args.onTransferred?.(report);
      return { job: final, report };
    }
    // 任务计数已确认，但逐项报告不可读：不得声称全部成功，也不清理任何源。
    showToast(
      t("fw.queue.reportUnavailable", {
        ok: final.ok,
        failed: final.failed,
        skipped: final.skipped,
        remaining: Math.max(0, final.total - final.done),
      }),
      { kind: "warning" },
    );
    return { job: final, report: null };
  } catch (e) {
    // IPC 抛错已由 invokeCommand 归属并 markLogged；只有未被归属的错误才补一条终态，不重复上报。
    if (!isLogged(e as object)) op.fail(e, { stage: "ipc" });
    const unknown = showFileJobReceiptIssue({ phase, cause: e, refresh: refreshAffected, t, showToast });
    if (phase === "start" && !unknown) receipt = { kind: "not-started" };
    return { job: null, report: null };
  } finally {
    try { args.onReceipt?.(receipt); }
    finally { args.onFinalized?.(job, report); }
  }
}

export interface SaveRemoteArgs {
  t: Translator;
  showToast: ShowToast;
  /** 有 ok 项落地后回调（条目结果；上下文已变时由调用方忽略）。 */
  onSaved?: (entries: { status: string; target?: string | null }[]) => void;
  /** 落地后失效目标目录缓存；缺省 true。胶囊 afterSaved 已刷新，可传 false。 */
  invalidate?: boolean;
}

/** 网页图片/文件链接下载到目录：后端下载一次后按投递语义落盘（复制 + 同名自动重命名），完成后只失效目标目录缓存。返回是否确实有项落地。 */
export async function saveRemoteIntoFolder(
  dir: string,
  url: string,
  kind: "image" | "file",
  deps: SaveRemoteArgs,
): Promise<boolean> {
  const { t, showToast, onSaved } = deps;
  // 下载有网络耗时：先给一次明确反馈，避免「拖进去没反应」。
  showToast(t(kind === "image" ? "fw.flash.imageSaving" : "fw.flash.fileSaving"), {
    kind: "info",
  });
  try {
    const report =
      kind === "image"
        ? await shelfDownloadImageToFolder(dir, url)
        : await shelfDownloadFileToFolder(dir, url);
    if (deps.invalidate !== false) invalidateDirs([dir]);
    if (report.success > 0) {
      onSaved?.(report.entries ?? []);
      showToast(t(kind === "image" ? "fw.flash.imageSaved" : "fw.flash.fileSaved"), {
        kind: "success",
      });
      return true;
    }
    const failed = report.entries?.find((e) => e.status !== "ok");
    if (failed?.reason) {
      showToast(t("fw.error.payloadDropFailed", { message: failed.reason }), {
        kind: "error",
      });
    }
    return false;
  } catch (e) {
    showToast(
      t(kind === "image" ? "fw.error.imageSaveFailed" : "fw.error.fileSaveFailed", {
        message: errorMessage(e),
      }),
      { kind: "error" },
    );
    return false;
  }
}

export interface CommitPayloadArgs {
  t: Translator;
  showToast: ShowToast;
  /** 有 ok 项落地后回调（条目结果；上下文已变时由调用方忽略）。 */
  onSaved?: (entries: { status: string; target?: string | null }[]) => void;
  /** 提交后失效目标目录缓存；缺省 true。胶囊 afterSaved 已刷新，可传 false。 */
  invalidate?: boolean;
}

/** 图片字节/虚拟文件 → 当前目录（会话式，前端不持有字节）；会话由提交命令消费，成功后只失效目标目录缓存。 */
export async function commitPayloadIntoFolder(
  dir: string,
  operationId: string,
  stagingSkipped: number,
  deps: CommitPayloadArgs,
): Promise<void> {
  const { t, showToast, onSaved } = deps;
  try {
    const report = await dragPayloadCommitFolder(operationId, dir);
    if (deps.invalidate !== false) invalidateDirs([dir]);
    if (report.success > 0) onSaved?.(report.entries ?? []);
    if (stagingSkipped > 0) {
      // 未读到的条目不在提交回执内；不回显可能含有来源路径的失败详情。
      showToast(
        t("fw.report.dragStagingPartial", {
          count: report.success,
          stagingSkipped,
          failed: report.failed,
          partial: report.partial,
          skipped: report.skipped,
        }),
        { kind: "warning" },
      );
      return;
    }
    if (report.success > 0) {
      showToast(t("fw.flash.payloadSaved", { count: report.success }), {
        kind: "success",
      });
    }
    if (report.failed > 0 || report.partial > 0) {
      const failed = report.entries?.find((e) => e.status !== "ok");
      showToast(
        failed?.reason
          ? t("fw.error.payloadDropFailed", { message: failed.reason })
          : t("fw.error.payloadDropFailedCount", {
              count: report.failed + report.partial,
            }),
        { kind: "error" },
      );
    } else if (report.success === 0 && report.skipped > 0) {
      showToast(t("fw.report.withSkipped", { count: 0, skipped: report.skipped }), {
        kind: "info",
      });
    }
  } catch (e) {
    showToast(t("fw.error.payloadDropFailed", { message: errorMessage(e) }), {
      kind: "error",
    });
  }
}
