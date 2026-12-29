//! 应用内拖拽与外发文件的真实操作层：复制/移动任务、冲突决策、快速传输、
//! 粘贴来源解析、拖出系统、网络载荷落盘。
//! 只做「把意图变成后端任务」与完整页记账；预演/冲突/任务收尾编排收敛到共享内核
//! （`src/lib/filesWorkspace/transferFlow.ts`）。外部来源恒为复制语义。

import { useCallback, useRef } from "react";
import type { FsOpReport, FsTransferDecision } from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import {
  remainingSourcesAfterTransfer,
  type ConflictStrategy,
  type TransferEffect,
} from "../../../lib/filesWorkspace/transfer";
import {
  commitPayloadIntoFolder,
  confirmPreviewFlow,
  requestTransferFlow,
  runTransferJob,
  saveRemoteIntoFolder,
} from "../../../lib/filesWorkspace/transferFlow";

import type { PanelTransferDeps } from "./panelTransferTypes";
import type { CutPasteLease } from "../../../lib/filesWorkspace/clipboardPaste";

export function usePanelTransfer(deps: PanelTransferDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  const {
    unboundTransferStarts,
    activeTransferNotices,
    refreshTransferNotices,
    recentTransferNotices,
    setPreviewPending,
    setConflictPending,
    previewPending,
  } = deps;

  // 新的确认对话框若替换旧意图，只放弃尚未提交的旧剪切。
  const choiceLeaseRef = useRef<CutPasteLease | undefined>(undefined);
  const replaceChoiceLease = useCallback((lease?: CutPasteLease) => {
    if (choiceLeaseRef.current !== lease) choiceLeaseRef.current?.abandon();
    choiceLeaseRef.current = lease;
  }, []);

  const applyFileDrop = useCallback(
    async (
      paths: string[],
      targetDir: string,
      effect: TransferEffect,
      strategy: ConflictStrategy = "rename",
      decisions?: FsTransferDecision[],
      cutLease?: CutPasteLease,
    ): Promise<FsOpReport | null> => {
      if (cutLease && !cutLease.begin()) {
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return null;
      }
      const { report } = await runTransferJob({
        effect,
        paths,
        targetDir,
        strategy,
        decisions,
        t,
        showToast,
        onReceipt: cutLease?.settle,
        // 入队计数：IPC 发起前后配对，归零后刷新通知徽标。
        beforeJobStart: () => {
          unboundTransferStarts.current += 1;
        },
        afterJobStartSettled: () => {
          unboundTransferStarts.current -= 1;
          if (unboundTransferStarts.current === 0) refreshTransferNotices((value) => value + 1);
        },
        afterJobStarted: (job) => {
          activeTransferNotices.current.add(job.id);
        },
        // 移动成功才清来源选择；取消/部分完成/报告缺失时源仍可能仍在，保留选择。
        afterJobSettled: (_final, report) => {
          if (effect !== "move" || !report) return;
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
        },
        onFinalized: (job) => {
          if (job) {
            activeTransferNotices.current.delete(job.id);
            recentTransferNotices.current.add(job.id);
          }
          // Keep more than the queue's retained terminal history without an unbounded set.
          const recent = recentTransferNotices.current;
          while (recent.size > 128) {
            const oldest = recent.values().next();
            if (oldest.done) break;
            recent.delete(oldest.value);
          }
        },
      }).catch(error => {
        cutLease?.settle({ kind: "unknown" });
        throw error;
      });
      return report;
    },
    [
      activeTransferNotices,
      recentTransferNotices,
      refreshTransferNotices,
      store,
      t,
      unboundTransferStarts,
      showToast,
    ],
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
      cutLease?: CutPasteLease,
    ): Promise<FsOpReport | null> => {
      const result = await requestTransferFlow(paths, targetDir, effect, {
        t,
        showToast,
        validateContext,
      });
      if (result.kind === "preview") {
        replaceChoiceLease(cutLease);
        setPreviewPending({
          preview: result.preview,
          paths: result.paths,
          targetDir: result.targetDir,
          effect: result.effect,
          after,
          validateContext,
          cutLease,
        });
        return null;
      }
      if (result.kind === "conflict") {
        replaceChoiceLease(cutLease);
        setConflictPending({
          effect: result.effect,
          paths: result.paths,
          targetDir: result.targetDir,
          conflicts: result.conflicts,
          after,
          validateContext,
          cutLease,
        });
        return null;
      }
      if (result.kind === "execute") {
        const report = await applyFileDrop(result.paths, result.targetDir, result.effect, "rename", undefined, cutLease);
        after?.(report);
        return report;
      }
      cutLease?.abandon();
      return null;
    },
    [applyFileDrop, replaceChoiceLease, setConflictPending, setPreviewPending, showToast, t],
  );

  /**
   * 网页图片 → 当前窗格目录。
   *
   * 浏览器拖 `<img>` 时常只给 HTML/URL（CDN 地址可能没有扩展名），没有本地文件
   * 可复制；用户显式拖进窗格即「保存到当前目录」，后端下载一次后按投递语义落盘
   * （复制 + 同名自动重命名），完成后只失效目标目录的缓存，不整窗格刷新。
   */
  const saveWebRemoteInto = useCallback(
    async (
      dir: string,
      url: string,
      kind: "image" | "file",
      onSaved?: (entries: { status: string; target?: string | null }[]) => void,
    ) => {
      await saveRemoteIntoFolder(dir, url, kind, { t, showToast, onSaved });
    },
    [showToast, t],
  );

  /**
   * 图片字节 / 虚拟文件 → 当前窗格目录（会话式，前端不持有字节）。
   * 会话由提交命令消费，成功后只失效目标目录缓存。
   */
  const commitPayloadInto = useCallback(
    async (
      dir: string,
      operationId: string,
      stagingSkipped: number,
      onSaved?: (entries: { status: string; target?: string | null }[]) => void,
    ) => {
      await commitPayloadIntoFolder(dir, operationId, stagingSkipped, { t, showToast, onSaved });
    },
    [showToast, t],
  );

  /**
   * 预演确认（FW-OPS-003）：预演不是执行授权——确认瞬间重新校验磁盘状态，
   * 后端执行阶段还会再做一次路径与权限校验。
   * 1) 目标目录仍存在且是目录；2) 源条目仍存在（不完整预演只处理可访问项）；
   * 3) 重新检测同名冲突（预演时刻的冲突可能已消失/新增）；取消不产生写入。
   */
  const confirmPreview = useCallback(() => {
    const pending = previewPending;
    if (!pending) return;
    if (choiceLeaseRef.current === pending.cutLease) choiceLeaseRef.current = undefined;
    setPreviewPending(null);
    void (async () => {
      const result = await confirmPreviewFlow(
        { preview: pending.preview, paths: pending.paths, targetDir: pending.targetDir, effect: pending.effect },
        { t, showToast, validateContext: pending.validateContext },
      );
      if (result.kind === "conflict") {
        replaceChoiceLease(pending.cutLease);
        setConflictPending({
          effect: result.effect,
          paths: result.paths,
          targetDir: result.targetDir,
          conflicts: result.conflicts,
          after: pending.after,
          validateContext: pending.validateContext,
          cutLease: pending.cutLease,
        });
        return;
      }
      if (result.kind === "execute") {
        const report = await applyFileDrop(result.paths, result.targetDir, result.effect, "rename", undefined, pending.cutLease);
        pending.after?.(report);
      } else {
        pending.cutLease?.abandon();
      }
    })();
  }, [applyFileDrop, previewPending, replaceChoiceLease, setConflictPending, setPreviewPending, showToast, t]);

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
