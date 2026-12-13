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

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  Keyboard,
  PanelRightOpen,
  Pencil,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Dialog } from "../ui/Dialog";
import { useLocale } from "../../hooks/useLocale";
import { fsOpen, fsStat, type FsEntry } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import type { MessageKey } from "../../i18n";
import { getDirState, subscribeDir, type DirState } from "../../lib/filesWorkspace/dirCache";
import { FW_EVENT, type FwEventDetailMap } from "../../lib/filesWorkspace/events";
import { joinPath, parentOf, samePath } from "../../lib/filesWorkspace/pathUtils";
import { revisionKey, revisionOf, type PreviewRevision } from "../../lib/filesWorkspace/previewRevision";
import type { FilePreviewTarget } from "../../lib/filesWorkspace/previewSelection";
import { useUiStore } from "../../store/useUiStore";
import FileInfoHeader from "./preview/FileInfoHeader";
import FilePreviewContent from "./preview/FilePreviewContent";
import { PreviewUnsupported } from "./preview/PreviewState";
import { FileBrowsePosition, FileBrowseStage } from "./FileBrowseControls";
import { fileBrowseStepForKey } from "./fileBrowseKeyboard";
import { getPreviewKind, previewSessionLayout, type PreviewKind } from "./preview/previewKind";
import { fileEditKind } from "./editor/fileEditKind";
import type { FileEditorTarget } from "./editor/FileEditorDialog";

export { createPreviewTokenTracker, type PreviewTokenTracker } from "./preview/mediaToken";

export interface PreviewRequest {
  /**
   * 请求身份：由面板在用户每次发起预览时生成。
   * 关闭后重新打开同一文件、或同版本重开，都必须得到新的 id——否则会复用上一次的浏览位置。
   */
  requestId: string;
  paneId: string;
  path: string;
  dir: string;
  entries: FsEntry[];
}

/** 目录窗格派发的事件载荷：请求身份由唯一容器（面板）生成，窗格不自行编造。 */
export type PreviewRequestDetail = Omit<PreviewRequest, "requestId">;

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

/**
 * 目标不在快照中时的单文件条目（只用于展示当前文件，不冒充目录列表）。
 */
function entryFromPath(path: string): FsEntry {
  const name = path.split(/[\\/]/).pop() || path;
  const dot = name.lastIndexOf(".");
  return {
    name,
    kind: "file",
    ext: dot > 0 ? name.slice(dot + 1).toLowerCase() : "",
    size: null,
    modifiedMs: null,
    hidden: false,
    category: "",
  };
}

/**
 * 请求目标是否命中某个条目：正常按完整路径比较（Windows 大小写/分隔符不敏感）。
 * 兼容旧契约/测试里「只给文件名」的请求：仅当目标本身不含目录分隔符时按名称匹配；
 * 完整路径不会退化成同名跨目录匹配。
 */
function isTargetEntry(dir: string, entry: FsEntry, targetPath: string): boolean {
  if (samePath(joinPath(dir, entry.name), targetPath)) return true;
  const nameOnly = !targetPath.includes("\\") && !targetPath.includes("/");
  return nameOnly && samePath(entry.name, targetPath);
}

/** 底部快捷键提示按**当前类型**取文案：只列已实现的键，不展示未来能力。 */
const SHORTCUT_KEY: Record<PreviewKind, MessageKey | null> = {
  pdf: "fw.preview.shortcut.pdf",
  image: "fw.preview.shortcut.image",
  video: null,
  audio: null,
  text: "fw.preview.shortcut.text",
  office: null,
  unsupported: null,
} as const;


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
  /** 目录事件带来的最新条目，只用于检测版本变化，不自动替换当前内容。 */
  const [live, setLive] = useState<{ dir: string; listing: FsEntry[]; fetchedAt: number } | null>(null);
  /** 用户显式刷新的版本只在本次预览请求内有效。 */
  const [overrides, setOverrides] = useState<{ requestId: string; revisions: Record<string, PreviewRevision> } | null>(null);
  const [refreshRequest, setRefreshRequest] = useState<{ requestId: string; path: string } | null>(null);
  const refreshRef = useRef(refreshRequest);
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
  const refreshing = refreshRequest?.requestId === requestId && refreshRequest.path === currentPath;
  useLayoutEffect(() => {
    setRefreshRequest(null);
    return () => {
      const pending = refreshRef.current;
      if (pending?.requestId === requestId && pending.path === currentPath) refreshRef.current = null;
    };
  }, [requestId, currentPath]);


  // 订阅当前目录：目录事件/刷新只更新「最新条目」，用于版本提示；不自动重载内容。
  useEffect(() => {
    if (!currentDir) return;
    const dir = currentDir;
    let alive = true;
    /**
     * 目录身份是 listing 的一部分：换目录后即使旧订阅晚到一条同名文件事件，
     * 也不能用它判断新目录文件的版本（`samePath` 比对后再决定替换还是保留）。
     */
    const accept = (state: DirState) => {
      if (!alive || !state.listing) return;
      const listing = state.listing;
      const fetchedAt = state.fetchedAt;
      setLive((prev) =>
        prev && samePath(prev.dir, dir) && fetchedAt < prev.fetchedAt ? prev : { dir, listing, fetchedAt },
      );
    };
    const unsubscribers = [subscribeDir(dir, false, accept), subscribeDir(dir, true, accept)];
    for (const hidden of [false, true]) {
      const state = getDirState(dir, hidden);
      if (state.listing) accept(state);
    }
    return () => {
      alive = false;
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  }, [currentDir]);

  // 新请求重置上一轮的目录观察；刷新结果另按请求 ID 隔离。
  useEffect(() => {
    setLive(null);
  }, [requestId]);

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

  const baseRevision = current && request ? revisionOf(currentPath, current) : null;
  const override = current && overrides?.requestId === requestId
    ? overrides.revisions[currentPath.toLowerCase()]
    : undefined;
  const effectiveRevision = override ?? baseRevision;
  /** 只有「同一目录」的 listing 才参与版本判定，避免上个目录的同名文件误报已修改。 */
  const liveListing = request && live && samePath(live.dir, currentDir) ? live.listing : null;
  const liveEntry = current && liveListing
    ? liveListing.find((entry) => entry.name.toLowerCase() === current.name.toLowerCase()) ?? null
    : null;
  /**
   * 版本语义：弹窗打开期间内容保持稳定；检测到同路径新版本时只提示，
   * 用户点击刷新才换 revision（换 revision 会重建内容并释放旧媒体/PDF 资源）。
   */
  const stale =
    !!current &&
    !!liveEntry &&
    !!effectiveRevision &&
    revisionKey(revisionOf(currentPath, liveEntry)) !== revisionKey(effectiveRevision);

  const effectiveEntry = current && override
    ? { ...current, size: override.size ?? current.size, modifiedMs: override.modifiedMs ?? current.modifiedMs }
    : current;

  const refreshCurrent = async () => {
    if (!requestId || !currentPath || refreshRef.current?.requestId === requestId) return;
    const token = { requestId, path: currentPath };
    refreshRef.current = token;
    setRefreshRequest(token);
    try {
      const [fresh] = await fsStat([currentPath]);
      if (refreshRef.current !== token) return;
      if (!fresh || !fresh.exists) {
        showToast(t(fresh?.metadataError === "notFound"
          ? "fw.preview.refreshMissing"
          : "fw.preview.refreshUnconfirmed"), { kind: "error" });
        return;
      }
      const revision: PreviewRevision = { path: currentPath, size: fresh.size, modifiedMs: fresh.modifiedMs };
      setOverrides((prev) => ({
        requestId,
        revisions: { ...(prev?.requestId === requestId ? prev.revisions : {}), [currentPath.toLowerCase()]: revision },
      }));
    } catch (cause) {
      if (refreshRef.current === token) {
        showToast(t("fw.preview.refreshFailed", { error: errorMessage(cause) }), { kind: "error" });
      }
    } finally {
      if (refreshRef.current === token) {
        refreshRef.current = null;
        setRefreshRequest((pending) => pending === token ? null : pending);
      }
    }
  };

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
      await fsOpen(currentPath);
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
        current ? (
          <div className="fw-preview-heading">
            <h2 className="fw-preview-dialog-title">{t("fw.preview.title")}</h2>
            <FileInfoHeader
              entry={effectiveEntry ?? current}
              path={currentPath}
              dir={currentDir}
              variant="dialog"
            />
          </div>
        ) : (
          <h2 className="fw-preview-dialog-title">{t("fw.preview.title")}</h2>
        )
      }
      headerAside={
        <FileBrowsePosition className="fw-preview-file-index" label={fileIndexLabel} fileName={current?.name} />
      }
      footer={
        <>
          <p
            className="fw-preview-shortcut-help"
            data-tip={shortcutHint}
          >
            <Keyboard size={13} aria-hidden="true" />
            <span className="fw-preview-shortcut-text">{shortcutHint}</span>
          </p>
          <div className="fw-preview-actions">
            {onReturnToPanel && previewTarget ? (
              <button
                type="button"
                className="btn"
                onClick={() => void handoff("return")}
                disabled={busy}
                aria-busy={returning}
              >
                <PanelRightOpen size={13} aria-hidden="true" />
                {t(returning ? "fw.preview.returning" : "fw.preview.backToPanel")}
              </button>
            ) : null}
            {onEdit && (editKind === "text" || editKind === "docx") ? (
              <button type="button" className="btn" onClick={() => void handoff("edit")} disabled={busy} aria-busy={editing}>
                <Pencil size={13} aria-hidden="true" />
                {t("fw.action.edit")}
              </button>
            ) : null}
            <button
              type="button"
              className="btn"
              onClick={() => void openDefault()}
              disabled={!current || busy}
            >
              <ExternalLink size={13} aria-hidden="true" />
              {t("fw.preview.openDefault")}
            </button>
            {allowDelete && (
              <button
                type="button"
                className="btn danger"
                onClick={deleteCurrent}
                disabled={!current || busy}
                aria-busy={deleting}
              >
                <Trash2 size={13} aria-hidden="true" />
                {t("fw.action.delete")}
              </button>
            )}
          </div>
        </>
      }
    >
      <div className="fw-preview-layout">
        {stale && (
          <div className="fw-preview-stale" role="status">
            <AlertTriangle size={14} aria-hidden="true" />
            <span className="fw-preview-stale-text">{t("fw.preview.staleHint")}</span>
            <button
              type="button"
              className="btn sm"
              onClick={() => void refreshCurrent()}
              disabled={refreshing || busy}
            >
              <RefreshCw size={12} aria-hidden="true" />
              {refreshing ? t("fw.preview.refreshing") : t("fw.preview.refresh")}
            </button>
          </div>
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
