//! 快速预览弹窗：文件信息头部 + 两侧文件导航 + 内容（含类型工具栏）+ 底部动作。
//!
//! 唯一入口与唯一容器：类型判定交给 `preview/previewKind`，内容渲染统一交给
//! `preview/FilePreviewContent`（与右侧检查器共用同一套预览组件），
//! 这里只负责 Dialog 外壳、同目录文件切换、键盘与生命周期。
//!
//! 资源释放：媒体 token 由各媒体组件经同一 tracker 语义释放，图片 Blob URL /
//! PDF 文档在组件卸载时释放；本容器不持有第二套释放机制。
//! 预览内容用 `key={currentPath}` 挂载：切换文件即卸载旧实例，杜绝「旧内容闪回」
//! 与「两个播放器同时存在」。

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, Keyboard, PanelRightOpen, RefreshCw } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import { useLocale } from "../../hooks/useLocale";
import { fsOpen, fsStat, type FsEntry } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import type { MessageKey } from "../../i18n";
import { getDirState, subscribeDir, type DirState } from "../../lib/filesWorkspace/dirCache";
import { joinPath, samePath } from "../../lib/filesWorkspace/pathUtils";
import { revisionKey, revisionOf, type PreviewRevision } from "../../lib/filesWorkspace/previewRevision";
import { useUiStore } from "../../store/useUiStore";
import FileInfoHeader from "./preview/FileInfoHeader";
import FilePreviewContent from "./preview/FilePreviewContent";
import { PreviewUnsupported } from "./preview/PreviewState";
import { FileBrowsePosition, FileBrowseStage } from "./FileBrowseControls";
import { fileBrowseStepForKey } from "./fileBrowseKeyboard";
import { getPreviewKind, previewPanelLayout, type PreviewKind } from "./preview/previewKind";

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
  /**
   * 返回右侧面板预览：只有「从面板放大打开」时才提供。
   * 关闭弹窗后由面板恢复同一目标的预览，不复制第二套请求。
   */
  onReturnToPanel?: () => void;
}

/** 快捷键只列当前预览类型实际支持的操作。 */
const SHORTCUT_KEY: Record<PreviewKind, MessageKey | null> = {
  pdf: "fw.preview.shortcut.pdf",
  image: "fw.preview.shortcut.image",
  video: null,
  audio: null,
  text: "fw.preview.shortcut.text",
  office: null,
  unsupported: null,
};

export default function QuickPreviewDialog({ request, onClose, onReturnToPanel }: Props) {
  const { t } = useLocale();
  const showToast = useUiStore((state) => state.showToast);
  /**
   * 导航索引与**请求身份**绑定：请求变化后**首次渲染**就用新请求的目标文件，
   * 不再先读旧 index 再靠 effect 修正（否则会短暂挂载错误文件）。
   * 身份来自 `request.requestId`（每次用户发起预览都唯一），因此关闭后重开
   * 同一文件也不会复用上一次的浏览位置。
   */
  const [nav, setNav] = useState<{ requestId: string; index: number }>({ requestId: "", index: 0 });
  /** 目录事件带来的最新条目，只用于检测版本变化，不自动替换当前内容。 */
  const [live, setLive] = useState<{ dir: string; listing: FsEntry[]; fetchedAt: number } | null>(null);
  /** 用户在弹窗内显式刷新后采用的版本（按小写路径索引）。 */
  const [overrides, setOverrides] = useState<Record<string, PreviewRevision>>({});
  const [refreshing, setRefreshing] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  /** 同一路径的同一 IPC 错误短时间重复点击只提示一次（不吞异常、不关闭弹窗）。 */
  const lastOpenError = useRef<{ key: string; at: number } | null>(null);

  // 只在当前目录的**文件**之间切换：文件夹不进预览列表（与文件管理器一致）。
  const files = useMemo(
    () => (request ? request.entries.filter((entry) => entry.kind !== "dir") : []),
    [request],
  );
  const requestId = request?.requestId ?? "";
  const foundIndex = request ? files.findIndex((entry) => joinPath(request.dir, entry.name) === request.path) : -1;
  const maxIndex = Math.max(files.length - 1, 0);
  const index =
    nav.requestId === requestId && requestId
      ? Math.min(Math.max(nav.index, 0), maxIndex)
      : Math.max(foundIndex, 0);
  const selectIndex = (next: number) => {
    setNav({ requestId, index: Math.min(Math.max(next, 0), maxIndex) });
  };

  const current = files[index] ?? null;
  const kind = getPreviewKind(current);
  const panelLayout = files.length > 1 ? "media" : previewPanelLayout(kind, current?.ext ?? "");
  const currentPath = current && request ? joinPath(request.dir, current.name) : request?.path ?? "";

  // 订阅当前目录：目录事件/刷新只更新「最新条目」，用于版本提示；不自动重载内容。
  useEffect(() => {
    if (!request?.dir) return;
    const dir = request.dir;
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
  }, [request?.dir]);

  // 新请求（重新打开/换文件）丢弃上一轮的刷新结果与目录观察。
  useEffect(() => {
    setOverrides({});
    setLive(null);
  }, [requestId]);

  const baseRevision = current && request ? revisionOf(currentPath, current) : null;
  const override = current ? overrides[currentPath.toLowerCase()] : undefined;
  const effectiveRevision = override ?? baseRevision;
  /** 只有「同一目录」的 listing 才参与版本判定，避免上个目录的同名文件误报已修改。 */
  const liveListing = request && live && samePath(live.dir, request.dir) ? live.listing : null;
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
    if (!currentPath || refreshing) return;
    setRefreshing(true);
    try {
      const [fresh] = await fsStat([currentPath]);
      if (!fresh || !fresh.exists) {
        showToast(t("fw.preview.refreshMissing"), { kind: "error" });
        return;
      }
      const revision: PreviewRevision = { path: currentPath, size: fresh.size, modifiedMs: fresh.modifiedMs };
      setOverrides((prev) => ({ ...prev, [currentPath.toLowerCase()]: revision }));
    } catch (cause) {
      showToast(t("fw.preview.refreshFailed", { error: errorMessage(cause) }), { kind: "error" });
    } finally {
      setRefreshing(false);
    }
  };

  // Escape 由全局弹层栈（Dialog）关闭；这里只处理左右切换，且不消费输入控件按键。
  useEffect(() => {
    if (!request) return;
    const onKey = (event: KeyboardEvent) => {
      const direction = fileBrowseStepForKey(event, stageRef.current);
      if (direction === null) return;
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= files.length) return;
      event.preventDefault();
      selectIndex(nextIndex);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, index, files.length]);

  if (!request) return null;

  const title = current?.name ?? request.path.split(/[\\/]/).pop() ?? "";
  const target =
    current && effectiveEntry && effectiveRevision && kind !== "unsupported"
      ? {
          paneId: request.paneId,
          path: currentPath,
          dir: request.dir,
          name: effectiveEntry.name,
          size: effectiveEntry.size,
          revision: effectiveRevision,
          entry: effectiveEntry,
        }
      : null;

  const contentShortcut = SHORTCUT_KEY[kind];
  const shortcutHint = [
    files.length > 1 ? t("fw.preview.shortcut.files") : null,
    contentShortcut ? t(contentShortcut) : null,
    t("fw.preview.shortcut.close"),
  ].filter(Boolean).join(" · ");
  const previous = index > 0 ? files[index - 1] : null;
  const next = index < files.length - 1 ? files[index + 1] : null;
  const previousLabel = previous ? `${t("fw.preview.previous")}：${previous.name}` : t("fw.preview.previous");
  const nextLabel = next ? `${t("fw.preview.next")}：${next.name}` : t("fw.preview.next");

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
      title={<span className="fw-file-browse-heading">
        {current ? (
          <FileInfoHeader entry={effectiveEntry ?? current} path={currentPath} dir={request.dir} variant="dialog" />
        ) : (
          <span className="fw-preview-title-note" title={title}>{title || t("fw.preview.title")}</span>
        )}
        <FileBrowsePosition fileName={current?.name} label={t("fw.preview.fileIndex", { index: files.length ? index + 1 : 0, total: files.length })} />
      </span>}
      size="lg"
      ariaLabel={t("fw.preview.title")}
      className="fw-preview-dialog"
      panelClassName={`fw-preview-panel fw-preview-layout-${panelLayout}${files.length > 1 ? " is-navigable" : ""}`}
      footer={
        <>
          <p className="fw-preview-shortcut-help" data-tip={shortcutHint}>
            <Keyboard size={13} aria-hidden="true" />
            <span className="fw-preview-shortcut-text">{shortcutHint}</span>
          </p>
          <div className="fw-preview-actions">
            {onReturnToPanel ? (
              <button type="button" className="btn" onClick={onReturnToPanel}>
                <PanelRightOpen size={13} aria-hidden="true" />
                {t("fw.preview.backToPanel")}
              </button>
            ) : null}
            <button
              type="button"
              className="btn"
              onClick={() => void openDefault()}
              disabled={!currentPath}
            >
              <ExternalLink size={13} aria-hidden="true" />
              {t("fw.preview.openDefault")}
            </button>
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
              disabled={refreshing}
            >
              <RefreshCw size={12} aria-hidden="true" />
              {refreshing ? t("fw.preview.refreshing") : t("fw.preview.refresh")}
            </button>
          </div>
        )}
        <FileBrowseStage className="fw-preview-stage-shell" railClassName="fw-preview-navigation-rail"
          navigable={files.length > 1} previousLabel={previousLabel} nextLabel={nextLabel}
          previousDisabled={index <= 0} nextDisabled={index >= files.length - 1}
          onStep={(direction) => selectIndex(index + direction)}>
          <div className="fw-preview-stage" ref={stageRef} data-kind={kind} data-preview-path={currentPath}>
            {target ? (
              <FilePreviewContent
                target={target}
                variant="dialog"
                onNotice={(message) => {
                  if (message) showToast(message, { kind: "error" });
                }}
              />
            ) : (
              <PreviewUnsupported hint={t("fw.preview.unsupported")} />
            )}
          </div>
        </FileBrowseStage>
      </div>
    </Dialog>
  );
}
