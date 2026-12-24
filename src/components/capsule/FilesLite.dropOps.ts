//! 胶囊文件面板拖入后的落盘操作：复制任务、网页图片/文件下载、暂存载荷提交。
//!
//! 只保留胶囊专有 busy/status 文案与上下文有效性校验；任务启动、收尾、结果提示、
//! 下载/载荷落盘编排全部委托共享内核（`transferFlow.ts`），与完整文件工作区一致：
//! 外部来源恒复制、同名由后端按决策执行、不写 store/设置。

import { useCallback } from "react";
import { useLocale } from "../../hooks/useLocale";
import { useUiStore } from "../../store/useUiStore";
import type { FsTransferDecision } from "../../lib/contracts/models/file-workspace";
import { discardOperation } from "../../lib/fileDrop";
import {
  commitPayloadIntoFolder,
  runTransferJob,
  saveRemoteIntoFolder,
} from "../../lib/filesWorkspace/transferFlow";

export interface FilesDropOpsArgs {
  /** 发起时的视图键是否仍是当前目录视图。 */
  contextValid: (capturedKey: string) => boolean;
  /** 有 ok 项落地后刷新/进入目标目录（上下文已变时由调用方忽略）。 */
  afterSaved: (targetDir: string, capturedKey: string) => void;
  setBusy: (value: boolean) => void;
  setStatus: (value: string | null) => void;
  /** 结果提示出口（缺省仅全局 toast）；调用方传入后同时落内联提示。 */
  notify?: (message: string, options?: { kind?: "success" | "error" | "warning" | "info" }) => void;
}

export function useFilesDropOps({
  contextValid,
  afterSaved,
  setBusy,
  setStatus,
  notify,
}: FilesDropOpsArgs) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const toast = notify ?? showToast;

  const executeCopy = useCallback(
    async (
      paths: string[],
      targetDir: string,
      decisions: FsTransferDecision[] | undefined,
      capturedKey: string,
    ) => {
      if (!contextValid(capturedKey)) {
        toast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return null;
      }
      setBusy(true);
      setStatus(t("capsule.files.dropCopying", { count: paths.length }));
      try {
        const { report } = await runTransferJob({
          effect: "copy",
          paths,
          targetDir,
          decisions,
          t,
          showToast: toast,
          // 胶囊 afterSaved 已刷新目标目录，内核不再重复失效缓存。
          invalidate: false,
          onTransferred: () => afterSaved(targetDir, capturedKey),
        });
        return report;
      } finally {
        setBusy(false);
        setStatus(null);
      }
    },
    [afterSaved, contextValid, setBusy, setStatus, toast, t],
  );

  const saveRemote = useCallback(
    async (
      targetDir: string,
      url: string,
      kind: "image" | "file",
      capturedKey: string,
    ): Promise<void> => {
      if (!contextValid(capturedKey)) {
        toast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return;
      }
      setBusy(true);
      setStatus(t(kind === "image" ? "fw.flash.imageSaving" : "fw.flash.fileSaving"));
      try {
        await saveRemoteIntoFolder(targetDir, url, kind, {
          t,
          showToast: toast,
          invalidate: false,
          onSaved: () => afterSaved(targetDir, capturedKey),
        });
      } finally {
        setBusy(false);
        setStatus(null);
      }
    },
    [afterSaved, contextValid, setBusy, setStatus, toast, t],
  );

  const commitPayload = useCallback(
    async (
      targetDir: string,
      operationId: string,
      stagingSkipped: number,
      capturedKey: string,
    ): Promise<void> => {
      if (!contextValid(capturedKey)) {
        void discardOperation(operationId, "capsule-files-context-changed");
        toast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return;
      }
      setBusy(true);
      setStatus(t("capsule.files.dropWriting"));
      try {
        await commitPayloadIntoFolder(targetDir, operationId, stagingSkipped, {
          t,
          showToast: toast,
          invalidate: false,
          onSaved: () => afterSaved(targetDir, capturedKey),
        });
      } finally {
        setBusy(false);
        setStatus(null);
      }
    },
    [afterSaved, contextValid, setBusy, setStatus, toast, t],
  );

  return { executeCopy, saveRemote, commitPayload };
}
