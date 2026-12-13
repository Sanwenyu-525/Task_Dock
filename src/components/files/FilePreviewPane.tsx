//! 右侧文件检查器：预览 / 详细信息双视图 + 快捷操作 + 可拖拽宽度。
//!
//! 归属：整个文件工作区只有**一个**检查器实例（由 `FilesWorkspacePanel` 持有），
//! 不挂在每个 `FilePane` 上，避免 N 个窗格各建一套媒体播放器/PDF worker。
//!
//! 数据来源：
//! - 预览内容：`FilePreviewContent`（与弹窗共用同一套类型组件）；
//! - 元数据：先用 `FsEntry` 已有字段即时展示，详细信息页**按需**调用一次
//!   `fs_stat`（按路径缓存，最多 32 条），不在每次选择时批量拉取；
//! - 快捷操作：全部调用既有命令（`fs_open` / `fs_reveal` / 暂存架 / 固定目录），
//!   没有实现的「收藏」不渲染假按钮。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  ClipboardCopy,
  ExternalLink,
  FolderSearch,
  Maximize2,
  Pin,
  PinOff,
  Send,
  X,
} from "lucide-react";
import { fsOpen, fsReveal, fsStat, shelfAddPaths, type FsStat } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { copyText } from "../../lib/clipboard";
import { errorMessage } from "../../lib/errors";
import {
  PREVIEW_PANE_DEFAULT_WIDTH,
  PREVIEW_PANE_MIN_WIDTH,
} from "../../lib/filesWorkspace/persist";
import type { InspectorDirectoryOverview } from "../../lib/filesWorkspace/previewLayout";
import { revisionOf } from "../../lib/filesWorkspace/previewRevision";
import type {
  FilePreviewTarget,
  PreviewSelectionSummary,
} from "../../lib/filesWorkspace/previewSelection";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { PANE_ID, PANEL_DETAILS_ID, PANEL_PREVIEW_ID, TAB_DETAILS_ID, TAB_PREVIEW_ID } from "./preview/previewPaneIds";
import PreviewPaneBody from "./preview/PreviewPaneBody";
import usePreviewPaneWidth from "./preview/usePreviewPaneWidth";
import { readCachedStat, statKey, writeCachedStat } from "./preview/previewStatCache";
import FileInfoHeader from "./preview/FileInfoHeader";
import { PreviewToolbarSlotContext } from "./preview/previewToolbarSlot";
export { __resetPreviewStatCacheForTests } from "./preview/previewStatCache";
import { useUiStore } from "../../store/useUiStore";

export interface FilePreviewPaneProps {
  target: FilePreviewTarget | null;
  summary: PreviewSelectionSummary;
  width: number;
  /** 无选择时的当前目录上下文；只读已加载缓存，不触发额外 IPC。 */
  directory?: InspectorDirectoryOverview;
  /** 当前宿主能给的最大内联宽度（已扣掉列表最小宽度）；缺省时只按硬天花板钳制。 */
  maxWidth?: number;
  /** 窄窗格的底部内嵌模式：宽度由布局列决定，不再消费持久化像素宽度。 */
  stacked?: boolean;
  /** 弹窗打开期间挂起面板内容，避免同一文件出现两个播放器 / 两份 PDF 文档。 */
  suspended: boolean;
  pageActive: boolean;
  onClose: () => void;
  /** 在独立预览弹窗中打开当前目标；面板本身保持选中与布局不变。 */
  onOpenWindow?: (target: FilePreviewTarget) => void;
  onCommitWidth: (width: number) => void;
  onNotice: (message: string, kind?: "info" | "success" | "error") => void;
}


/** 稳定 ID：工具栏按钮的 `aria-controls="fw-preview-pane"` 必须指向真实元素。 */

export default function FilePreviewPane({
  target,
  summary,
  width,
  directory,
  maxWidth,
  stacked = false,
  suspended,
  pageActive,
  onClose,
  onOpenWindow,
  onCommitWidth,
  onNotice,
}: FilePreviewPaneProps) {
  const { t } = useLocale();
  const showToast = useUiStore((state) => state.showToast);
  const pinnedDirs = useFilesWorkspaceStore((state) => state.pinnedDirs);
  const [tab, setTab] = useState<"preview" | "details">("preview");
  /** Tab 行右端的工具栏宿主：文本预览把文档级工具 portal 到这里，省掉一整行。 */
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const toolbarSlotRef = useCallback((node: HTMLDivElement | null) => setToolbarSlot(node), []);
  const [stat, setStat] = useState<FsStat | null>(null);
  const [statError, setStatError] = useState<string | null>(null);
  const [statAttempt, setStatAttempt] = useState(0);
  const previewTabRef = useRef<HTMLButtonElement>(null);
  const detailsTabRef = useRef<HTMLButtonElement>(null);

  const selectTab = (next: "preview" | "details", focus = false) => {
    setTab(next);
    if (focus) (next === "preview" ? previewTabRef : detailsTabRef).current?.focus();
  };

  /** WAI-ARIA Tabs Pattern 键盘：方向键循环、Home/End 跳转、Enter/Space 激活。 */
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const current = event.target as HTMLElement | null;
    const key = event.key;
    if (key === "ArrowRight" || key === "ArrowLeft") {
      event.preventDefault();
      selectTab(tab === "preview" ? "details" : "preview", true);
    } else if (key === "Home") {
      event.preventDefault();
      selectTab("preview", true);
    } else if (key === "End") {
      event.preventDefault();
      selectTab("details", true);
    } else if (key === "Enter" || key === " ") {
      if (current?.getAttribute("role") !== "tab") return;
      event.preventDefault();
      selectTab(current.id === TAB_DETAILS_ID ? "details" : "preview", true);
    }
  };

  const folder = summary.folder;
  const effectiveTarget: FilePreviewTarget | null = useMemo(
    () =>
      target ??
      (folder
        ? {
            paneId: "",
            path: folder.path,
            dir: "",
            name: folder.name,
            size: folder.entry.size,
            revision: revisionOf(folder.path, folder.entry),
            entry: folder.entry,
          }
        : null),
    [target, folder],
  );
  const hasContent = effectiveTarget !== null;
  const inactive = !pageActive;
  /**
   * 挂起 = 弹窗已接管该文件，或页面未激活（WorkbenchShell 是 keep 挂载，hidden 不等于卸载）。
   * 两者都必须卸载内容组件：媒体暂停并释放 token、PDF 取消渲染并销毁文档、图片吊销 Blob URL。
   * 不用 CSS `display:none` 假装停止，后台不存在仍在播放的媒体。
   */
  const contentSuspended = suspended || inactive;

  // 切换文件/文件夹回到预览页（详情页不会停留在上一个文件）。
  useEffect(() => {
    setTab("preview");
  }, [effectiveTarget?.path]);

  // 详细信息：仅在该页可见时读取一次，失败保留重试入口。
  useEffect(() => {
    if (tab !== "details" || !effectiveTarget) {
      setStat(null);
      setStatError(null);
      return;
    }
    const cached = readCachedStat(statKey(effectiveTarget));
    if (cached) {
      setStat(cached);
      setStatError(null);
      return;
    }
    if (!pageActive) return;
    let cancelled = false;
    setStat(null);
    setStatError(null);
    const key = statKey(effectiveTarget);
    fsStat([effectiveTarget.path])
      .then(([result]) => {
        if (cancelled || !result) return;
        writeCachedStat(key, result);
        setStat(result);
      })
      .catch((cause) => {
        if (!cancelled) setStatError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [tab, effectiveTarget, pageActive, statAttempt]);

  const { effectiveWidth, ceiling, dragging, beginResize, clampWidth } = usePreviewPaneWidth({
    width,
    maxWidth,
    onCommitWidth,
  });

  const runAction = (action: () => Promise<unknown>) => {
    void action().catch((cause) => onNotice(errorMessage(cause), "error"));
  };

  const path = effectiveTarget?.path ?? "";
  const isDir = effectiveTarget?.entry.kind === "dir";
  const pinned = isDir && pinnedDirs.some((item) => item.toLowerCase() === path.toLowerCase());
  const body = (
    <PreviewPaneBody
      suspended={contentSuspended}
      inactive={inactive}
      hasContent={hasContent}
      summary={summary}
      directory={directory}
      tab={tab}
      target={effectiveTarget}
      statError={statError}
      stat={stat}
      onRetryStat={() => {
        setStatError(null);
        setStatAttempt((value) => value + 1);
      }}
      onPreviewError={(message) => onNotice(message, "error")}
    />
  );

  return (
    <>
      {!stacked && (
        <div
          className="fw-preview-resizer ui-resizer ui-resizer--edge-end"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("fw.inspector.resizeAria")}
          aria-valuemin={PREVIEW_PANE_MIN_WIDTH}
          aria-valuemax={ceiling}
          aria-valuenow={effectiveWidth}
          tabIndex={0}
          data-dragging={dragging ? "true" : undefined}
          onPointerDown={beginResize}
          onDoubleClick={(event) => {
            event.preventDefault();
            onCommitWidth(PREVIEW_PANE_DEFAULT_WIDTH);
          }}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 40 : 16;
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              onCommitWidth(clampWidth(effectiveWidth - step));
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              onCommitWidth(clampWidth(effectiveWidth + step));
            } else if (event.key === "Home") {
              event.preventDefault();
              onCommitWidth(PREVIEW_PANE_MIN_WIDTH);
            } else if (event.key === "End") {
              event.preventDefault();
              onCommitWidth(ceiling);
            } else if (event.key === "Enter") {
              event.preventDefault();
              onCommitWidth(PREVIEW_PANE_DEFAULT_WIDTH);
            }
          }}
        />
      )}
      <aside
        id={PANE_ID}
        className="fw-preview-pane"
        style={stacked ? undefined : { width: effectiveWidth }}
        aria-label={t("fw.inspector.aria")}
        data-open="true"
        data-active={contentSuspended ? "false" : "true"}
      >
        <header className="fw-preview-pane-head">
          <div className="fw-preview-pane-head-main">
            {effectiveTarget ? (
              <FileInfoHeader
                entry={effectiveTarget.entry}
                path={effectiveTarget.path}
                variant="panel"
              />
            ) : (
              <>
                <span className="fw-preview-pane-title">{t("fw.inspector.title")}</span>
                <span className="fw-preview-pane-subtitle">{t("fw.inspector.subtitle")}</span>
              </>
            )}
          </div>
          <div className="fw-preview-pane-head-actions">
            {onOpenWindow && effectiveTarget && effectiveTarget.entry.kind !== "dir" ? (
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t("fw.inspector.openWindow")}
                data-tip={t("fw.inspector.openWindowTip")}
                onClick={() => onOpenWindow(effectiveTarget)}
              >
                <Maximize2 size={13} aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn sm"
              aria-label={t("fw.inspector.close")}
              data-tip={t("fw.inspector.close")}
              onClick={onClose}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </header>

        {hasContent && !contentSuspended && (
          <div className="fw-preview-pane-tabs">
            <div
              className="fw-preview-pane-tablist ui-horizontal-tabs"
              role="tablist"
              aria-label={t("fw.inspector.tabsAria")}
              onKeyDown={onTabKeyDown}
            >
              <button
                type="button"
                role="tab"
                id={TAB_PREVIEW_ID}
                ref={previewTabRef}
                aria-selected={tab === "preview"}
                aria-controls={PANEL_PREVIEW_ID}
                tabIndex={tab === "preview" ? 0 : -1}
                className={`fw-preview-pane-tab${tab === "preview" ? " is-active" : ""}`}
                onClick={() => selectTab("preview")}
              >
                {t("fw.inspector.tabPreview")}
              </button>
              <button
                type="button"
                role="tab"
                id={TAB_DETAILS_ID}
                ref={detailsTabRef}
                aria-selected={tab === "details"}
                aria-controls={PANEL_DETAILS_ID}
                tabIndex={tab === "details" ? 0 : -1}
                className={`fw-preview-pane-tab${tab === "details" ? " is-active" : ""}`}
                onClick={() => selectTab("details")}
              >
                {t("fw.inspector.tabDetails")}
              </button>
            </div>
            {/* 文本预览的文档级工具挂在这里（portal）：与 Tab 同排，不再单占一行。 */}
            <div className="fw-preview-pane-tabs-tools" ref={toolbarSlotRef} />
          </div>
        )}

        <PreviewToolbarSlotContext.Provider value={toolbarSlot}>
          <div className="fw-preview-pane-body">{body}</div>
        </PreviewToolbarSlotContext.Provider>

        {hasContent && (
          <footer className="fw-preview-pane-actions">
            <button
              type="button"
              className="btn sm"
              onClick={() => runAction(() => fsOpen(path))}
              data-tip={t("fw.inspector.open")}
            >
              <ExternalLink size={12} aria-hidden="true" />
              {t("fw.inspector.open")}
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => runAction(() => fsReveal(path))}
              data-tip={t("fw.inspector.reveal")}
            >
              <FolderSearch size={12} aria-hidden="true" />
              {t("fw.inspector.reveal")}
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() =>
                runAction(async () => {
                  const ok = await copyText(path);
                  onNotice(ok ? t("fw.inspector.pathCopied") : t("fw.inspector.pathCopyFailed"), ok ? "success" : "error");
                })
              }
              data-tip={t("fw.inspector.copyPath")}
            >
              <ClipboardCopy size={12} aria-hidden="true" />
              {t("fw.inspector.copyPath")}
            </button>
            {isDir ? (
              <button
                type="button"
                className="btn sm"
                aria-pressed={pinned}
                onClick={() => useFilesWorkspaceStore.getState().togglePinnedDir(path)}
                data-tip={pinned ? t("fw.inspector.unpin") : t("fw.inspector.pin")}
              >
                {pinned ? <PinOff size={12} aria-hidden="true" /> : <Pin size={12} aria-hidden="true" />}
                {pinned ? t("fw.inspector.unpin") : t("fw.inspector.pin")}
              </button>
            ) : (
              <button
                type="button"
                className="btn sm"
                onClick={() =>
                  runAction(async () => {
                    const result = await shelfAddPaths([path], "reference", "manual", null);
                    showToast(t("fw.report.toShelf", { count: result.added.length }), { kind: "success" });
                  })
                }
                data-tip={t("fw.inspector.toShelf")}
              >
                <Send size={12} aria-hidden="true" />
                {t("fw.inspector.toShelf")}
              </button>
            )}
          </footer>
        )}
      </aside>
    </>
  );
}
