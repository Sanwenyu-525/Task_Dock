//! 胶囊文件面板的外部文件拖入：唯一 fileDrop 消费者 + 预演/冲突确认编排。
//!
//! 与完整文件工作区行为对齐（见 `useExternalFileDrop` / `usePanelTransfer`）：
//! - 外部来源恒为复制（绝不移动/删除源文件），同目录/自身子树先过滤；
//! - 含目录或大批量先走只读预演，需确认时在面板内展示（不新增浮层/全局弹窗，
//!   胶囊窗口受 Win32 区域裁剪，浮层会被裁掉）；不完整预演必须勾选确认；
//! - 同名冲突逐项决策（默认保留两者，仅可复核的普通文件允许替换），未拿到
//!   逐项决策版本时禁用确认并明确说明，不静默降级；
//! - 网页图片/文件链接下载、暂存载荷提交由 `FilesLite.dropOps.ts` 落盘；
//! - 只接受落在目录列表（`.cap-fs-list`）上的拖入；悬停子文件夹行优先作为落点，
//!   否则落到当前目录；首页/位置页没有落点，不认领。
//!
//! 边界：仍不写文件工作区 store/设置，不做移动/删除/新建/拖出。

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { useUiStore } from "../../store/useUiStore";
import { fsStat, type OperationPreview } from "../../lib/bridge";
import type { FsTransferDecision } from "../../lib/contracts/models/file-workspace";
import { errorMessage } from "../../lib/errors";
import {
  canDropToDirectory,
  fileUrlOf,
  imageUrlOf,
  type DragPayloadView,
} from "../../lib/dragPayload";
import {
  discardOperation,
  registerFileDropConsumer,
  type DropPayloadMeta,
  type DropPoint,
  type FileDropPayloadHandler,
} from "../../lib/fileDrop";
import {
  needsRecursivePreview,
  previewFileOperation,
  previewRequiresConfirmation,
} from "../../lib/filesWorkspace/operationPreview";
import { normalizePath } from "../../lib/filesWorkspace/pathUtils";
import {
  checkSourcesExist,
  detectTransferConflicts,
  filterTransferablePaths,
  type TransferConflict,
} from "../../lib/filesWorkspace/transfer";
import { useFilesDropOps } from "./FilesLite.dropOps";

export type FilesTransferPending =
  | {
      kind: "preview";
      preview: OperationPreview;
      paths: string[];
      targetDir: string;
      /** 发起时的视图键：切换目录/离开目录后确认必须作废。 */
      viewKey: string;
    }
  | {
      kind: "conflict";
      paths: string[];
      targetDir: string;
      conflicts: TransferConflict[];
      viewKey: string;
    };

export interface FilesDropHover {
  targetDir: string;
  /** 悬停在子文件夹行（true）还是当前目录列表空白处（false）。 */
  row: boolean;
}

interface DropTarget {
  targetDir: string;
  row: boolean;
}

export interface UseFilesLiteDropArgs {
  /** 当前目录视图路径；非目录视图为 null（不注册拖入消费者）。 */
  viewDir: string | null;
  /** 视图键：目录切换/离开时变化，用于作废待确认与校验上下文。 */
  viewKey: string;
  /** 复制/下载/落盘成功且有 ok 项时回调（刷新当前目录或进入目标子目录）。 */
  onTransferDone: (targetDir: string) => void;
}

export function useFilesLiteDrop({ viewDir, viewKey, onTransferDone }: UseFilesLiteDropArgs) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const [pending, setPending] = useState<FilesTransferPending | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [dropHover, setDropHover] = useState<FilesDropHover | null>(null);

  const viewDirRef = useRef(viewDir);
  const viewKeyRef = useRef(viewKey);
  const pendingRef = useRef(pending);
  const busyRef = useRef(busy);
  const mountedRef = useRef(true);
  const acceptedOpRef = useRef<string | null>(null);
  const onDoneRef = useRef(onTransferDone);
  viewDirRef.current = viewDir;
  viewKeyRef.current = viewKey;
  pendingRef.current = pending;
  busyRef.current = busy;
  onDoneRef.current = onTransferDone;

  const setBusyState = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusy(value);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 切换/离开目录：上一视图的待确认与悬停必须作废，不能把文件复制到旧落点。
  useEffect(() => {
    setPending(null);
    setDropHover(null);
  }, [viewKey]);

  const contextValid = useCallback(
    (capturedKey: string) => mountedRef.current && viewKeyRef.current === capturedKey,
    [],
  );

  const afterSaved = useCallback((targetDir: string, capturedKey: string) => {
    if (!mountedRef.current || viewKeyRef.current !== capturedKey) return;
    onDoneRef.current(targetDir);
  }, []);

  const { executeCopy, saveRemote, commitPayload } = useFilesDropOps({
    contextValid,
    afterSaved,
    setBusy: setBusyState,
    setStatus,
  });

  const requestCopy = useCallback(
    async (rawPaths: string[], targetDir: string, capturedKey: string): Promise<void> => {
      if (!contextValid(capturedKey)) {
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return;
      }
      if (busyRef.current || pendingRef.current) {
        showToast(t("capsule.files.dropBusy"), { kind: "info" });
        return;
      }
      const paths = filterTransferablePaths(rawPaths, targetDir);
      if (!paths.length) {
        showToast(t("fw.quick.alreadyHere"), { kind: "info" });
        return;
      }
      setBusyState(true);
      setStatus(t("capsule.files.dropPreparing"));
      try {
        if (await needsRecursivePreview(paths, "copy")) {
          const preview = await previewFileOperation({ paths, targetDir, effect: "copy" });
          if (!contextValid(capturedKey)) {
            showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
            return;
          }
          if (previewRequiresConfirmation(preview, "copy")) {
            setPending({ kind: "preview", preview, paths, targetDir, viewKey: capturedKey });
            return;
          }
        }
        const conflicts = await detectTransferConflicts(paths, targetDir);
        if (!contextValid(capturedKey)) {
          showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
          return;
        }
        if (conflicts.length > 0) {
          setPending({ kind: "conflict", paths, targetDir, conflicts, viewKey: capturedKey });
          return;
        }
        await executeCopy(paths, targetDir, undefined, capturedKey);
      } catch (e) {
        showToast(errorMessage(e), { kind: "error" });
      } finally {
        setBusyState(false);
        setStatus(null);
      }
    },
    [contextValid, executeCopy, setBusyState, showToast, t],
  );

  /** 预演确认：与完整面板一致，确认瞬间重新校验目标目录、源条目与冲突。 */
  const confirmPreview = useCallback(() => {
    const current = pendingRef.current;
    if (!current || current.kind !== "preview") return;
    pendingRef.current = null;
    setPending(null);
    const { preview, paths, targetDir, viewKey: capturedKey } = current;
    void (async () => {
      if (!contextValid(capturedKey)) {
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return;
      }
      setBusyState(true);
      setStatus(t("capsule.files.dropPreparing"));
      try {
        const [targetStat] = await fsStat([targetDir]);
        if (!contextValid(capturedKey)) {
          showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
          return;
        }
        if (!targetStat?.exists || targetStat.kind !== "dir") {
          showToast(t("fw.transfer.targetMissing", { path: targetDir }), { kind: "error" });
          return;
        }
        let effective = paths;
        if (!preview.complete) {
          const inaccessible = new Set(
            preview.inaccessible.map((p) => normalizePath(p).toLowerCase()),
          );
          effective = paths.filter((p) => !inaccessible.has(normalizePath(p).toLowerCase()));
        }
        const { existing, vanished } = await checkSourcesExist(effective);
        if (!existing.length) {
          showToast(t("fw.transfer.sourcesVanishedAll"), { kind: "warning" });
          return;
        }
        if (vanished.length > 0) {
          showToast(t("fw.transfer.sourcesVanished", { count: vanished.length }), {
            kind: "warning",
          });
        }
        if (!contextValid(capturedKey)) {
          showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
          return;
        }
        const conflicts = await detectTransferConflicts(existing, targetDir);
        if (!contextValid(capturedKey)) {
          showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
          return;
        }
        if (conflicts.length > 0) {
          setPending({
            kind: "conflict",
            paths: existing,
            targetDir,
            conflicts,
            viewKey: capturedKey,
          });
          return;
        }
        await executeCopy(existing, targetDir, undefined, capturedKey);
      } catch (e) {
        showToast(errorMessage(e), { kind: "error" });
      } finally {
        setBusyState(false);
        setStatus(null);
      }
    })();
  }, [contextValid, executeCopy, setBusyState, showToast, t]);

  const confirmConflict = useCallback(
    (decisions: FsTransferDecision[]) => {
      const current = pendingRef.current;
      if (!current || current.kind !== "conflict") return;
      pendingRef.current = null;
      setPending(null);
      void executeCopy(current.paths, current.targetDir, decisions, current.viewKey);
    },
    [executeCopy],
  );

  const cancelPending = useCallback(() => {
    pendingRef.current = null;
    setPending(null);
  }, []);

  /** 坐标命中：只认目录列表内的落点；子文件夹行优先，否则当前目录。 */
  const hitTarget = useCallback((point: DropPoint | null): DropTarget | null => {
    const dir = viewDirRef.current;
    if (!dir || !point) return null;
    const el =
      typeof document.elementFromPoint === "function"
        ? document.elementFromPoint(point.x, point.y)
        : null;
    if (!el) return null;
    if (!el.closest?.(".cap-fs-list")) return null;
    const row = el.closest?.("[data-fs-drop-dir]") as HTMLElement | null;
    const rowDir = row?.dataset?.fsDropDir?.trim();
    if (rowDir) return { targetDir: rowDir, row: true };
    return { targetDir: dir, row: false };
  }, []);

  const handlePayload = useCallback(
    (
      payload: DragPayloadView,
      target: DropTarget | null,
      meta: DropPayloadMeta,
      capturedKey: string,
    ): void => {
      if (!contextValid(capturedKey)) {
        void discardOperation(meta.operationId, "capsule-files-context-changed");
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return;
      }
      if (!target) {
        void discardOperation(meta.operationId, "capsule-files-no-target");
        showToast(t("capsule.files.dropOutside"), { kind: "warning" });
        return;
      }
      const imageUrl = imageUrlOf(payload);
      if (imageUrl) {
        void discardOperation(meta.operationId, "capsule-files-image-url");
        void saveRemote(target.targetDir, imageUrl, "image", capturedKey);
        return;
      }
      const fileUrl = fileUrlOf(payload);
      if (fileUrl) {
        void discardOperation(meta.operationId, "capsule-files-file-url");
        void saveRemote(target.targetDir, fileUrl, "file", capturedKey);
        return;
      }
      if (payload.kind === "local-files" && payload.paths.length) {
        void requestCopy(payload.paths, target.targetDir, capturedKey).then(() =>
          discardOperation(meta.operationId, "capsule-files-committed"),
        );
        return;
      }
      if (canDropToDirectory(payload)) {
        const stagingSkipped =
          payload.kind === "mixed"
            ? meta.skipped && meta.skipped > 0
              ? meta.skipped
              : (meta.failures?.length ?? 0)
            : 0;
        void commitPayload(target.targetDir, meta.operationId, stagingSkipped, capturedKey);
        return;
      }
      void discardOperation(meta.operationId, "capsule-files-unsupported");
      showToast(t("fw.error.unsupportedDrop", { kind: payload.kind }), { kind: "warning" });
    },
    [commitPayload, contextValid, requestCopy, saveRemote, showToast, t],
  );

  const active = viewDir !== null;
  useEffect(() => {
    if (!active) return;
    return registerFileDropConsumer({
      id: "capsule-files-drop",
      priority: 20,
      claim: () =>
        viewDirRef.current !== null && pendingRef.current === null && !busyRef.current,
      onEnter: (point) => {
        const target = hitTarget(point);
        setDropHover(target ? { targetDir: target.targetDir, row: target.row } : null);
      },
      onOver: (point) => {
        const target = hitTarget(point);
        setDropHover(target ? { targetDir: target.targetDir, row: target.row } : null);
      },
      onLeave: () => {
        setDropHover(null);
      },
      onDrop: (paths, point) => {
        const target = hitTarget(point);
        setDropHover(null);
        if (!paths.length) return;
        if (!target) {
          showToast(t("capsule.files.dropOutside"), { kind: "warning" });
          return;
        }
        void requestCopy(paths, target.targetDir, viewKeyRef.current);
      },
      onAccepted: (_probe, _point, meta) => {
        acceptedOpRef.current = meta.operationId;
        setDropHover(null);
        setStatus(t("capsule.files.dropReading"));
      },
      capturePayload: (_probe, point) => {
        const target = hitTarget(point);
        setDropHover(null);
        const capturedKey = viewKeyRef.current;
        const handler: FileDropPayloadHandler = (payload, _payloadPoint, meta) => {
          if (acceptedOpRef.current === meta.operationId) {
            acceptedOpRef.current = null;
            setStatus(null);
          }
          handlePayload(payload, target, meta, capturedKey);
        };
        return handler;
      },
      onPayload: (payload, point, meta) => {
        if (acceptedOpRef.current === meta.operationId) {
          acceptedOpRef.current = null;
          setStatus(null);
        }
        const target = hitTarget(point);
        setDropHover(null);
        handlePayload(payload, target, meta, viewKeyRef.current);
      },
    });
    // 回调均依赖稳定引用（refs / useCallback）；只在进入或离开目录视图时重注册。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, handlePayload, hitTarget, requestCopy, showToast, t]);

  return {
    pending,
    busy,
    status,
    dropHover,
    confirmPreview,
    cancelPending,
    confirmConflict,
  };
}
