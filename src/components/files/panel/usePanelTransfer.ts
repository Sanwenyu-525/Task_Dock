//! 应用内拖拽与外发文件的真实操作层：复制/移动任务、冲突决策、快速传输、
//! 粘贴来源解析、拖出系统、网络载荷落盘。
//! 只做「把意图变成后端任务」，布局与呈现仍由面板本身承担；外部来源恒为复制语义。

import { useCallback,  useRef } from "react";
import type { FsTransferDecision } from "../../../lib/contracts/models/file-workspace";
import { useLocale } from "../../../hooks/useLocale";
import { errorMessage } from "../../../lib/errors";
import { isLogged,  startTracedOperation } from "../../../lib/diagnostics";
import { showFileJobOutcome, showFsOpOutcome } from "../fsOpFeedback";
import {
  fsCopyJobStart,
  fsMoveJobStart,
  fsStat,
  shelfDownloadFileToFolder,
  dragPayloadCommitFolder,
  shelfDownloadImageToFolder,
  type FsOpReport,
} from "../../../lib/bridge";
import { finishFileJob, registerFileJob } from "../../../lib/filesWorkspace/fileJobs";
import { invalidateDirs } from "../../../lib/filesWorkspace/dirCache";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import { normalizePath } from "../../../lib/filesWorkspace/pathUtils";
import {
  detectTransferConflicts,
  checkSourcesExist,
  remainingSourcesAfterTransfer,
  filterTransferablePaths,
  transferRefreshDirs,
  type ConflictStrategy,
  type TransferEffect,
} from "../../../lib/filesWorkspace/transfer";
import {
  needsRecursivePreview,
  previewFileOperation,
  previewRequiresConfirmation,
} from "../../../lib/filesWorkspace/operationPreview";

import type { PanelTransferDeps } from "./panelTransferTypes";

export function usePanelTransfer(deps: PanelTransferDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  const { unboundTransferStarts, activeTransferNotices, refreshTransferNotices, recentTransferNotices, setPreviewPending, setConflictPending, previewPending } = deps;

  const applyFileDrop = useCallback(
    async (
      paths: string[],
      targetDir: string,
      effect: "copy" | "move",
      strategy: ConflictStrategy = "rename",
      decisions?: FsTransferDecision[],
    ): Promise<FsOpReport | null> => {
      // 操作 ID 与 trace 由前端生成、Rust 沿用：诊断与任务服务共享同一个 ID；
      // traceId 贯穿前端 operation → IPC → Rust 异步 worker 诊断事件，只做关联、不参与鉴权。
      const { operation: op, traceId } = startTracedOperation(
        "file",
        effect === "copy" ? "workspace_copy" : "workspace_move",
        {
          component: "文件工作区",
          metadata: { count: paths.length },
        },
      );
      let noticeId: string | undefined;
      try {
        op.stage("job");
        // 后端是标准 fsops 任务：状态、进度与取消全部来自 JobRegistry / 事件；
        // 外层不再套前端并发槽（它只约束 IPC 发起，约束不到真正在 worker 里执行的任务）。
        const start = effect === "copy" ? fsCopyJobStart : fsMoveJobStart;
        const initial = await (async () => {
          unboundTransferStarts.current += 1;
          try {
            const job = decisions
              ? await start(paths, targetDir, strategy, op.id, traceId, decisions)
              : await start(paths, targetDir, strategy, op.id, traceId);
            noticeId = job.id;
            activeTransferNotices.current.add(job.id);
            return job;
          } finally {
            unboundTransferStarts.current -= 1;
            if (unboundTransferStarts.current === 0) refreshTransferNotices((value) => value + 1);
          }
        })();
        // 即时快照只反映入队/预检结果：终态失败或取消如实归因；运行中不伪造成功或实时进度，
        // 业务终态由 Rust 按同一 operation_id 写入权威诊断。
        if (initial.status === "failed") {
          op.fail(
            {
              code: initial.failures[0]?.code ?? "FS_OP_JOB_FAILED",
              message: initial.message ?? undefined,
            },
            { stage: "job", metadata: { total: initial.total, failed: initial.failed } },
          );
        } else if (initial.status === "cancelled" || initial.status === "cancelling") {
          op.cancel(initial.message ?? undefined);
        }
        // 立即登记快照：终态任务（空选择/全部预检失败）不必等 2.5s 轮询。
        registerFileJob(initial);
        const { job: final, report } = await finishFileJob(initial.id);
        invalidateDirs(transferRefreshDirs(paths, targetDir));
        // 移动成功才清来源选择；取消/部分完成/报告缺失时源仍可能仍在，保留选择。
        if (effect === "move" && report) {
          const remaining = new Set(remainingSourcesAfterTransfer(report, paths));
          store
            .getState()
            .removePathsFromSelections(paths.filter((path) => !remaining.has(path)));
          // R10：目录移动后同步所有标签的 openedPath/path/history（含子路径）。
          // 一次批量更新 + 一次持久化；文件项无匹配时内部直接返回 0，无副作用。
          const movedDirs = report.entries
            .filter((e) => e.status === "ok" && e.target && e.target !== e.source)
            .map((e) => ({ from: e.source, to: e.target as string }));
          if (movedDirs.length > 0) store.getState().remapTabPathsBatch(movedDirs);
        }
        if (!final) {
          showFileJobOutcome({ effect, job: null, t, showToast });
          return null;
        }
        if (final.status === "cancelled" || final.status === "cancelling") {
          showFileJobOutcome({ effect, job: final, t, showToast });
          return report;
        }
        if (report) {
          // 业务终态由 Rust 写入诊断（同一 operation_id）；这里只把「失败了几项、
          // 主要原因是什么、下一步去哪里看」讲清楚，不重复上报同一故障。
          showFsOpOutcome({ effect, report, t, showToast });
          return report;
        }
        // 任务计数已确认，但逐项报告不可读：不得声称全部成功，也不清理任何源。
        showToast(t("fw.queue.reportUnavailable",{
          ok: final.ok,
          failed: final.failed,
          skipped: final.skipped,
          remaining: Math.max(0, final.total - final.done),
        }),{ kind: "warning" });
        return null;
      } catch (e) {
        // IPC 抛错已由 invokeCommand 归属（含命令名/错误码）并 markLogged；
        // 只有未被归属的错误才补一条终态，不重复上报同一故障。
        if (!isLogged(e as object)) op.fail(e,{ stage: "ipc" });
        showToast(errorMessage(e),{ kind: "error" });
        return null;
      } finally {
        if (noticeId) {
          activeTransferNotices.current.delete(noticeId);
          recentTransferNotices.current.add(noticeId);
        }
        // Keep more than the queue's retained terminal history without an unbounded set.
        const recent = recentTransferNotices.current;
        while (recent.size > 128) {
          const oldest = recent.values().next();
          if (oldest.done) break;
          recent.delete(oldest.value);
        }
      }
    },
    [showToast, store, t],
  );

  /**
   * 统一入口：先检测同名冲突；有冲突只弹一次决策，再执行。
   * 冲突检测失败时中止（宁可不操作，也不静默按 rename 覆盖用户预期）。
   */
  const requestTransfer = useCallback(
    async (
      paths: string[],
      targetDir: string,
      effect: TransferEffect,
      after?: (report: FsOpReport | null) => void,
      validateContext?: () => boolean,
    ): Promise<FsOpReport | null> => {
      if (!paths.length) return null;
      const effective = filterTransferablePaths(paths, targetDir);
      if (!effective.length) {
        showToast(t("fw.quick.alreadyHere"),{ kind: "info" });
        return null;
      }
      try {
        // 顶层数量只用于快速放行；含目录时必须先让 Rust 递归预演，避免
        // 「选择一个包含大量文件的目录」因 paths.length=1 绕过门禁。
        if (await needsRecursivePreview(effective, effect)) {
          const preview = await previewFileOperation({ paths: effective, targetDir, effect });
          if (previewRequiresConfirmation(preview, effect)) {
            if (validateContext && !validateContext()) return null;
            setPreviewPending({ preview, paths: effective, targetDir, effect, after, validateContext });
            return null;
          }
        }
        const conflicts = await detectTransferConflicts(effective, targetDir);
        if (validateContext && !validateContext()) return null;
        if (conflicts.length > 0) {
          setConflictPending({ effect, paths: effective, targetDir, conflicts, after, validateContext });
          return null;
        }
        const report = await applyFileDrop(effective, targetDir, effect);
        after?.(report);
        return report;
      } catch (e) {
        // 预演/冲突检测失败一律中止，不静默降级为直接执行。
        showToast(errorMessage(e),{ kind: "error" });
        return null;
      }
    },
    [applyFileDrop, showToast, t],
  );

  /**
   * 网页图片 → 当前窗格目录。
   *
   * 浏览器拖 `<img>` 时常只给 HTML/URL（CDN 地址可能没有扩展名），没有本地文件
   * 可复制；用户显式拖进窗格即「保存到当前目录」，后端下载一次后按投递语义落盘
   * （复制 + 同名自动重命名），完成后只失效目标目录的缓存，不整窗格刷新。
   */
  const saveWebRemoteInto = useCallback(
    async (dir: string, url: string, kind: "image" | "file", onSaved?: (entries: { status: string; target?: string | null }[]) => void) => {
      // 下载有网络耗时：先给一次明确反馈，避免「拖进去没反应」。
      showToast(t(kind === "image" ? "fw.flash.imageSaving" : "fw.flash.fileSaving"),{
        kind: "info",
      });
      try {
        const report =
          kind === "image"
            ? await shelfDownloadImageToFolder(dir, url)
            : await shelfDownloadFileToFolder(dir, url);
        invalidateDirs([dir]);
        if (report.success > 0) {
          onSaved?.(report.entries ?? []);
          showToast(t(kind === "image" ? "fw.flash.imageSaved" : "fw.flash.fileSaved"),{
            kind: "success",
          });
          return;
        }
        const failed = report.entries?.find((e) => e.status !== "ok");
        if (failed?.reason) {
          showToast(t("fw.error.payloadDropFailed",{ message: failed.reason }),{
            kind: "error",
          });
        }
      } catch (e) {
        showToast(
          t(kind === "image" ? "fw.error.imageSaveFailed" : "fw.error.fileSaveFailed",{
            message: errorMessage(e),
          }),
          { kind: "error" },
        );
      }
    },
    [showToast, t],
  );

  /**
   * 图片字节 / 虚拟文件 → 当前窗格目录（会话式，前端不持有字节）。
   * 会话由提交命令消费，成功后只失效目标目录缓存。
   */
  const commitPayloadInto = useCallback(
    async (dir: string, operationId: string, stagingSkipped: number, onSaved?: (entries: { status: string; target?: string | null }[]) => void) => {
      try {
        const report = await dragPayloadCommitFolder(operationId, dir);
        invalidateDirs([dir]);
        if (report.success > 0) onSaved?.(report.entries ?? []);
        if (stagingSkipped > 0) {
          // 未读到的条目不在提交回执内；不回显可能含有来源路径的失败详情。
          showToast(t("fw.report.dragStagingPartial",{
            count: report.success,
            stagingSkipped,
            failed: report.failed,
            partial: report.partial,
            skipped: report.skipped,
          }),{ kind: "warning" });
          return;
        }
        if (report.success > 0) {
          showToast(t("fw.flash.payloadSaved",{ count: report.success }),{
            kind: "success",
          });
        }
        if (report.failed > 0 || report.partial > 0) {
          const failed = report.entries?.find((e) => e.status !== "ok");
          showToast(
            failed?.reason
              ? t("fw.error.payloadDropFailed",{ message: failed.reason })
              : t("fw.error.payloadDropFailedCount",{
                  count: report.failed + report.partial,
                }),
            { kind: "error" },
          );
        } else if (report.success === 0 && report.skipped > 0) {
          showToast(t("fw.report.withSkipped",{ count: 0, skipped: report.skipped }),{ kind: "info" });
        }
      } catch (e) {
        showToast(t("fw.error.payloadDropFailed",{ message: errorMessage(e) }),{
          kind: "error",
        });
      }
    },
    [showToast, t],
  );

  /**
   * 预演确认（FW-OPS-003）：预演不是执行授权——确认瞬间重新验证磁盘状态，
   * 后端执行阶段还会再做一次路径与权限校验。
   * 1) 目标目录仍存在且是目录；2) 源条目仍存在（不完整预演只处理可访问项）；
   * 3) 重新检测同名冲突（预演时刻的冲突可能已消失/新增）；取消不产生写入。
   */
  const confirmPreview = useCallback(() => {
    const pending = previewPending;
    if (!pending) return;
    setPreviewPending(null);
    const stillCurrent = () => {
      if (!pending.validateContext || pending.validateContext()) return true;
      showToast(t("fw.menu.transferContextChanged"),{ kind: "warning" });
      return false;
    };
    if (!stillCurrent()) return;
    void (async () => {
      try {
        const [targetStat] = await fsStat([pending.targetDir]);
        if (!stillCurrent()) return;
        if (!targetStat?.exists || targetStat.kind !== "dir") {
          showToast(t("fw.transfer.targetMissing",{ path: pending.targetDir }),{ kind: "error" });
          return;
        }
        let paths = pending.paths;
        if (!pending.preview.complete) {
          // 用户已勾选「只处理可访问项」：剔除预演时无法统计的源，绝不带上未知状态执行。
          const inaccessible = new Set(
            pending.preview.inaccessible.map((p) => normalizePath(p).toLowerCase()),
          );
          paths = paths.filter((p) => !inaccessible.has(normalizePath(p).toLowerCase()));
        }
        const { existing, vanished } = await checkSourcesExist(paths);
        if (!existing.length) {
          showToast(t("fw.transfer.sourcesVanishedAll"),{ kind: "warning" });
          return;
        }
        if (vanished.length > 0) {
          showToast(t("fw.transfer.sourcesVanished",{ count: vanished.length }),{ kind: "warning" });
        }
        if (!stillCurrent()) return;
        const conflicts = await detectTransferConflicts(existing, pending.targetDir);
        if (!stillCurrent()) return;
        if (conflicts.length > 0) {
          setConflictPending({
            effect: pending.effect,
            paths: existing,
            targetDir: pending.targetDir,
            conflicts,
            after: pending.after,
            validateContext: pending.validateContext,
          });
          return;
        }
        const report = await applyFileDrop(existing, pending.targetDir, pending.effect);
        pending.after?.(report);
      } catch (e) {
        showToast(errorMessage(e),{ kind: "error" });
      }
    })();
  }, [applyFileDrop, previewPending, showToast, t]);

  /**
   * 双来源粘贴统一入口（FW-FILE-005，架构 §2.5.1）：内部 fwClipboard 与系统 CF_HDROP
   * 做最近写入判断。返回是否确实发起了一次粘贴；无可粘贴时返回 false，
   * 键盘层据此不拦截默认行为。系统来源恒为复制语义（不读 Preferred DropEffect）。
   */

  const fileActionContextEpoch = useRef(0);
  const dropScopeEpoch = useRef(0);
  const dropPaneEpochs = useRef(new Map<string, number>());
  const nextDropPaneEpoch = useRef(0);

  return {
    applyFileDrop,
    requestTransfer,
    saveWebRemoteInto,
    commitPayloadInto,
    confirmPreview,
    fileActionContextEpoch,
    dropScopeEpoch,
    dropPaneEpochs,
    nextDropPaneEpoch,
  };
}
