//! 快速预览弹窗：合并文件头（含序号/关闭）+ 预览舞台（含左右灯箱文件导航）+ 底部动作栏。
//!
//! 唯一入口与唯一容器：类型判定交给 `preview/previewKind`，内容渲染统一交给
//! `preview/FilePreviewContent`（与右侧检查器共用同一套预览组件），
//! 这里只负责 Dialog 外壳、文件级导航、键盘归属、会话尺寸与生命周期。
//!
//! 导航归属（2026-12-05）：**文件级**上一个/下一个由本容器贴在舞台两侧，
//! **内容级**（PDF 页码/缩放、图片缩放、文本模式）由各渲染器自己的工具条承担；
//! 两套状态互不代管，一次按键只改一处。
//!
//! 资源释放：媒体 token 由各媒体组件经同一 tracker 语义释放，图片 Blob URL /
//! PDF 文档在组件卸载时释放；本容器不持有第二套释放机制。
//! 预览内容随 `target`（路径 + 版本）切换：旧实例卸载，杜绝「旧内容闪回」
//! 与「两个播放器同时存在」。

import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { useLocale } from "../../hooks/useLocale";
import type { FsEntry } from "../../lib/bridge";
import { runBrowseSystemAction } from "./browse/useBrowseActions";
import { errorMessage } from "../../lib/errors";
export type { PreviewRequest, PreviewRequestDetail } from "./quickPreviewEntries";

import { FW_EVENT, type FwEventDetailMap } from "../../lib/filesWorkspace/events";
import { joinPath, parentOf, samePath } from "../../lib/filesWorkspace/pathUtils";
import type { FilePreviewTarget } from "../../lib/filesWorkspace/previewSelection";
import { useUiStore } from "../../store/useUiStore";
import {
  entryFromPath,
  isTargetEntry,
  SHORTCUT_KEY,
  type PreviewRequest,
} from "./quickPreviewEntries";
import { useQuickPreviewRevision } from "./quickPreviewRevision";
import FilePreviewContent from "./preview/FilePreviewContent";
import { PreviewUnsupported } from "./preview/PreviewState";
import { FileBrowseStage } from "./FileBrowseControls";
import { QuickPreviewFileIndex, QuickPreviewHeader } from "./preview/QuickPreviewHeader";
import QuickPreviewFooter from "./preview/QuickPreviewFooter";
import QuickPreviewStaleBar from "./preview/QuickPreviewStaleBar";
import { fileBrowseStepForKey } from "./fileBrowseKeyboard";
import { getPreviewKind, previewSessionLayout } from "./preview/previewKind";
import { fileEditKind } from "./editor/fileEditKind";
import type { FileEditorTarget } from "./editor/FileEditorDialog";

export { createPreviewTokenTracker, type PreviewTokenTracker } from "./preview/mediaToken";


interface Props {
  request: PreviewRequest | null;
  onClose: () => void;
  /** 固定文件夹等外部入口只读预览，不向文件工作区发出删除请求。 */
  allowDelete?: boolean;
  /**
   * 主动返回右侧面板：只有「从面板放大打开」时才提供。
   * 参数是**当前正在预览的文件**——普通关闭（×/Escape/遮罩）不会调用它，
   * 因此「返回面板」与「关闭」是两种不同语义，面板不会被动改选。
   */
  onReturnToPanel?: (target: FilePreviewTarget) => void | Promise<void>;
  /** 交接当前文件及本次预览仍可浏览的有序可编辑文件，不改动来源选区。 */
  onEdit?: (target: FilePreviewTarget, files: FileEditorTarget[]) => void | Promise<void>;
}


export default function QuickPreviewDialog({ request, onClose, allowDelete = true, onReturnToPanel, onEdit }: Props) {
  const { t } = useLocale();
  const showToast = useUiStore((state) => state.showToast);
  /**
   * 导航索引与**请求身份**绑定：请求变化后**首次渲染**就用新请求的目标文件，
   * 不再先读旧 index 再靠 effect 修正（否则会短暂挂载错误文件）。
   * 身份来自 `request.requestId`（每次用户发起预览都唯一），因此关闭后重开
   * 同一文件也不会复用上一次的浏览位置。
   */
  const [nav, setNav] = useState<{
    requestId: string;
    index: number;
    removed: ReadonlySet<FsEntry> | null;
  }>({ requestId: "", index: 0, removed: null });
  const [pendingReturn, setPendingReturn] = useState<{ requestId: string; action: "return" | "edit" } | null>(null);
  const pendingReturnRef = useRef(pendingReturn);
  const [pendingDelete, setPendingDelete] = useState<{ requestId: string } | null>(null);
  const pendingDeleteRef = useRef(pendingDelete);
  /** 同一路径的同一 IPC 错误短时间重复点击只提示一次（不吞异常、不关闭弹窗）。 */
  const lastOpenError = useRef<{ key: string; at: number } | null>(null);

  // 只在当前目录的**文件**之间切换：文件夹不进预览列表（与文件管理器一致）。
  // 快照口径 = 发起预览时来源窗格的可见文件（排序/过滤/隐藏已由窗格决定）。
  // 目标不在快照里时退化为单文件预览：绝不静默打开列表第一个无关文件。
  const requestId = request?.requestId ?? "";
  // 快照只在**新请求**时重建：同一 requestId 生命周期内，即使父组件因目录刷新
  // 重新传入 entries，也不改变本次浏览的上一个/下一个顺序。
  const snapshot = useMemo(() => {
    if (!request) return { files: [] as FsEntry[], targetFound: false };
    const visible = request.entries.filter((entry) => entry.kind !== "dir");
    const targetFound = visible.some((entry) => isTargetEntry(request.dir, entry, request.path));
    return { files: targetFound ? visible : [entryFromPath(request.path)], targetFound };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 会话内快照保持稳定
  }, [requestId]);
  const removed = nav.requestId === requestId ? nav.removed : null;
  const files = useMemo(() => removed ? snapshot.files.filter((entry) => !removed.has(entry)) : snapshot.files, [removed, snapshot]);
  const foundIndex = request
    ? snapshot.files.findIndex((entry) => isTargetEntry(request.dir, entry, request.path))
    : -1;
  const maxIndex = Math.max(files.length - 1, 0);
  const index =
    nav.requestId === requestId && requestId
      ? Math.min(Math.max(nav.index, 0), maxIndex)
      : Math.max(foundIndex, 0);
  /**
   * 事件内同步游标：一次事件里连续点击/按键时，闭包里的 `index` 可能还没随
   * React 提交更新；先推进 ref 再 setState，避免第二次操作读到旧索引而丢步。
   * 渲染提交后由 effect 与派生索引对齐，ref 不是第二份权威状态。
   */
  const indexRef = useRef(index);
  const totalRef = useRef(files.length);
  totalRef.current = files.length;
  const selectIndex = (next: number) => {
    const clamped = Math.min(Math.max(next, 0), Math.max(totalRef.current - 1, 0));
    indexRef.current = clamped;
    setNav((prev) => ({ requestId, index: clamped, removed: prev.requestId === requestId ? prev.removed : null }));
  };
  /** 相对移动：按钮与键盘共用，绝对跳转仍走 `selectIndex()`。 */
  const stepIndex = (delta: -1 | 1) => {
    if (pendingReturnRef.current?.requestId === requestId || pendingDeleteRef.current?.requestId === requestId) return;
    selectIndex(indexRef.current + delta);
  };

  const current = files[index] ?? null;
  const kind = getPreviewKind(current);
  /**
   * 会话外壳只在**请求快照**上派生：多文件用通用浏览外壳，单文件按类型。
   * 同一次打开期间不随 `current` 改尺寸（切换 PDF/图片/文本/不支持都不跳）。
   */
  const sessionLayout = previewSessionLayout(files.length, files[foundIndex] ?? files[0] ?? null);
  const currentPath = current && request
    ? snapshot.targetFound || !/[\\/]/.test(request.path)
      ? joinPath(request.dir, current.name)
      : request.path
    : "";
  const currentDir = parentOf(currentPath) ?? request?.dir ?? "";
  // Leaving this file invalidates pending work even if the user later navigates back.
  const { stale, refreshing, effectiveEntry, effectiveRevision, refreshCurrent } = useQuickPreviewRevision({
    requestId,
    hasRequest: Boolean(request),
    current,
    currentPath,
    currentDir,
  });



  // 提交后的索引回写：ref 只在事件内先行推进，权威值仍是派生索引。
  useEffect(() => {
    indexRef.current = index;
  }, [index, requestId]);

  const stageRef = useRef<HTMLDivElement | null>(null);

  /** 目标文件不在快照中：给一次可读诊断（不改变预览内容、不打开无关文件）。 */
  const targetMissing = Boolean(request) && !snapshot.targetFound;
  useEffect(() => {
    if (!request || !targetMissing) return;
    showToast(t("fw.preview.targetMissing"), { kind: "warning" });
    // 每个请求只提示一次；目录刷新不重复轰炸。
  }, [requestId, targetMissing, showToast, t]);


  // Escape 由全局弹层栈（Dialog）关闭；这里只处理左右切换，且不消费输入控件按键。
  // 依赖只跟请求身份走：连续按键通过 indexRef + stepIndex 推进，不因重渲染丢步。
  useEffect(() => {
    if (!request) return;
    const onKey = (event: KeyboardEvent) => {
      const direction = fileBrowseStepForKey(event, stageRef.current);
      if (direction === null || pendingReturnRef.current?.requestId === requestId || pendingDeleteRef.current?.requestId === requestId) return;
      const nextIndex = indexRef.current + direction;
      if (nextIndex < 0 || nextIndex >= totalRef.current) return;
      event.preventDefault();
      stepIndex(direction);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stepIndex 用的是同步 ref，换请求时重挂即可
  }, [requestId]);

  useEffect(() => {
    if (!requestId || allowDelete) return;
    const blockDelete = (event: KeyboardEvent) => {
      if (event.key !== "Delete") return;
      // 不把删除键传给后台工作区；输入控件仍可原生删除文本。
      event.stopImmediatePropagation();
      const target = event.target;
      if (!(target instanceof HTMLElement) ||
          !target.closest("input, textarea, [contenteditable]:not([contenteditable='false'])")) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", blockDelete, true);
    return () => window.removeEventListener("keydown", blockDelete, true);
  }, [requestId, allowDelete]);

  if (!request) return null;

  /**
   * 唯一预览目标：文件内容与「返回面板」交接共用，不为不支持预览另建结构。
   * 不支持内嵌预览的文件也保留目标（默认程序打开/面板占位都靠它定位）。
   */
  const previewTarget: FilePreviewTarget | null =
    current && effectiveEntry && effectiveRevision
      ? {
          paneId: request.paneId,
          path: currentPath,
          dir: currentDir,
          name: effectiveEntry.name,
          size: effectiveEntry.size,
          revision: effectiveRevision,
          entry: effectiveEntry,
        }
      : null;
  const fileIndexLabel = t("fw.preview.fileIndex", {
    index: files.length ? index + 1 : 0,
    total: files.length,
  });
  const contentShortcut = SHORTCUT_KEY[kind];
  const shortcutHint = [
    files.length > 1 ? t("fw.preview.shortcut.files") : null,
    contentShortcut ? t(contentShortcut) : null,
    t("fw.preview.shortcut.close"),
  ].filter(Boolean).join(" · ");
  const previousFile = index > 0 ? files[index - 1] : null;
  const nextFile = index < files.length - 1 ? files[index + 1] : null;
  const previousLabel = previousFile
    ? `${t("fw.preview.previous")}：${previousFile.name}`
    : t("fw.preview.previous");
  const nextLabel = nextFile ? `${t("fw.preview.next")}：${nextFile.name}` : t("fw.preview.next");
  const handingOff = pendingReturn?.requestId === requestId;
  const returning = handingOff && pendingReturn.action === "return";
  const editing = handingOff && pendingReturn.action === "edit";
  const deleting = pendingDelete?.requestId === requestId;
  const busy = handingOff || deleting;
  const editKind = fileEditKind(effectiveEntry ?? undefined);
  const deleteCurrent = () => {
    if (!allowDelete || !current || pendingReturnRef.current?.requestId === requestId || pendingDeleteRef.current?.requestId === requestId) return;
    const handled = !window.dispatchEvent(new CustomEvent<FwEventDetailMap["requestDelete"]>(FW_EVENT.requestDelete, {
      cancelable: true,
      detail: {
        paneId: request.paneId,
        paths: [currentPath],
        permanent: false,
        preview: {
          dir: currentDir,
          onJobStarted: async (result) => {
            const attempt = { requestId };
            pendingDeleteRef.current = attempt;
            setPendingDelete(attempt);
            selectIndex(index);
            try {
              const succeeded = await result;
              if (succeeded.some((path) => samePath(path, currentPath))) {
                setNav((prev) => prev.requestId === requestId
                  ? { ...prev, removed: new Set([...(prev.removed ?? []), current]) }
                  : prev);
              }
            } finally {
              if (pendingDeleteRef.current === attempt) {
                pendingDeleteRef.current = null;
                setPendingDelete(null);
              }
            }
          },
        },
      },
    }));
    if (!handled) showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
  };

  const handoff = async (action: "return" | "edit") => {
    if (!previewTarget || pendingReturnRef.current?.requestId === requestId || pendingDeleteRef.current?.requestId === requestId) return;
    if (action === "return" ? !onReturnToPanel : !onEdit || (editKind !== "text" && editKind !== "docx")) return;
    const attempt = { requestId, action };
    pendingReturnRef.current = attempt;
    setPendingReturn(attempt);
    try {
      if (action === "return") {
        await onReturnToPanel?.(previewTarget);
      } else {
        const editableFiles = files.flatMap<FileEditorTarget>((entry) => {
          const kind = fileEditKind(entry);
          return kind === "text" || kind === "docx" ? [{ path: joinPath(currentDir, entry.name), kind }] : [];
        });
        await onEdit?.(previewTarget, editableFiles);
      }
    } finally {
      if (pendingReturnRef.current === attempt) {
        pendingReturnRef.current = null;
        setPendingReturn(null);
      }
    }
  };

  /**
   * 用默认程序打开：失败必须给出可读反馈且**不关闭**当前预览
   * （与检查器 `runAction` 同一语义：errorMessage + error toast）。
   */
  const openDefault = async (): Promise<void> => {
    if (!currentPath) return;
    try {
      await runBrowseSystemAction("open", currentPath);
      lastOpenError.current = null;
    } catch (cause) {
      const message = errorMessage(cause);
      const key = `${currentPath}|${message}`;
      const now = Date.now();
      const previous = lastOpenError.current;
      if (previous && previous.key === key && now - previous.at < 2000) return;
      lastOpenError.current = { key, at: now };
      showToast(t("fw.preview.openFailed", { error: message }), { kind: "error" });
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={<span className="fw-preview-dialog-title">{t("fw.preview.title")}</span>}
      size="lg"
      ariaLabel={t("fw.preview.title")}
      className="fw-preview-dialog"
      panelClassName={`fw-preview-panel fw-preview-layout-${sessionLayout}`}
      header={
        <QuickPreviewHeader
          current={current}
          effectiveEntry={effectiveEntry}
          currentPath={currentPath}
          currentDir={currentDir}
        />
      }
      headerAside={<QuickPreviewFileIndex label={fileIndexLabel} fileName={current?.name} />}
      footer={
        <QuickPreviewFooter
          shortcutHint={shortcutHint}
          canReturn={Boolean(onReturnToPanel) && Boolean(previewTarget)}
          returning={returning}
          canEdit={Boolean(onEdit) && (editKind === "text" || editKind === "docx")}
          editing={editing}
          busy={busy}
          hasCurrent={Boolean(current)}
          allowDelete={allowDelete}
          deleting={deleting}
          onReturn={() => void handoff("return")}
          onEdit={() => void handoff("edit")}
          onOpenDefault={() => void openDefault()}
          onDelete={deleteCurrent}
        />
      }
    >
      <div className="fw-preview-layout">
        {stale && (
          <QuickPreviewStaleBar refreshing={refreshing} busy={busy} onRefresh={() => void refreshCurrent()} />
        )}
        <FileBrowseStage
          className="fw-preview-stage-shell"
          railClassName="fw-preview-navigation-rail"
          navigable={files.length > 1}
          previousLabel={previousLabel}
          nextLabel={nextLabel}
          previousDisabled={index <= 0}
          nextDisabled={index >= files.length - 1}
          busy={busy}
          onStep={stepIndex}
        >
          <div
            className="fw-preview-stage"
            ref={stageRef}
            data-kind={kind}
            data-preview-path={currentPath}
          >
            {previewTarget ? (
              <FilePreviewContent
                target={previewTarget}
                variant="dialog"
                onNotice={(message) => {
                  if (message) showToast(message, { kind: "error" });
                }}
              />
            ) : (
              <PreviewUnsupported hint={t("fw.preview.noFiles")} />
            )}
          </div>
        </FileBrowseStage>
      </div>
    </Dialog>
  );
}
