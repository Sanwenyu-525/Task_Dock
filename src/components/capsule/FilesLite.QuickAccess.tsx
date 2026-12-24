//! 文件胶囊首页的「快速访问」：桌面 / 下载 / 文档 / 图片系统目录 + 未分区首页目录。
//!
//! 系统目录只读 `fs_known_folders_list`，只展示后端确认可用（有 path、available、非 stale）
//! 的目录；读取失败或没有可用系统项时只隐藏系统 chips，绝不影响用户新增的首页目录 chips。
//! 首页目录 chips 与分区内的目录卡片来自同一份 homeDirs 数据（file_workspace_layouts）。
//! chip 行放不下时横向滚动（不挤压头部标题）；每个首页目录 chip 旁的更多按钮展开内联
//! 操作面板（移入分区 / 新建分区并移入 / 从首页移除），不弹全局浮层（避免被胶囊窗口裁剪）。
//! 操作面板按锚点 chip 水平居中并 clamp 在内容边界内；未分区 chip 可拖入分区，
//! 分区内卡片可拖回 chips 行（`dataTransfer` 自定义 MIME 见 `lib/filesWorkspace/dirDrag`）。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent } from "react";
import {
  Download,
  FileText,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  Monitor,
  MoreVertical,
  Trash2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { fsKnownFoldersList, type FsKnownFolder } from "../../lib/bridge";
import { basename } from "../../lib/filesWorkspace/pathUtils";
import { MAX_DIR_SECTIONS, type HomeDirSection } from "../../lib/filesWorkspace/persist";
import { useLocale } from "../../hooks/useLocale";
import { useHorizontalWheelScroll } from "./useHorizontalWheelScroll";
import { computeQuickActionsLeft } from "./FilesLite.quickActionsLayout";

type Translate = ReturnType<typeof useLocale>["t"];

const QUICK_KINDS = ["desktop", "downloads", "documents", "pictures"] as const;
type QuickKind = (typeof QUICK_KINDS)[number];

function labelOf(kind: QuickKind, t: Translate): string {
  switch (kind) {
    case "desktop":
      return t("capsule.files.known.desktop");
    case "downloads":
      return t("capsule.files.known.downloads");
    case "documents":
      return t("capsule.files.known.documents");
    case "pictures":
      return t("capsule.files.known.pictures");
  }
}

function iconOf(kind: QuickKind): LucideIcon {
  switch (kind) {
    case "desktop":
      return Monitor;
    case "downloads":
      return Download;
    case "documents":
      return FileText;
    case "pictures":
      return ImageIcon;
  }
}

function isUsable(folder: FsKnownFolder): folder is FsKnownFolder & { path: string } {
  return (
    folder.available &&
    !folder.stale &&
    typeof folder.path === "string" &&
    folder.path.trim().length > 0
  );
}

export interface FilesQuickAccessProps {
  onOpen: (path: string) => void;
  /** 未分区的首页目录（分区内的目录在列表区以 .cap-fs-item 卡片呈现）。 */
  homeDirs?: string[];
  sections?: HomeDirSection[];
  busy?: boolean;
  onRemoveHomeDir?: (path: string) => void;
  onMoveDirToSection?: (path: string, sectionId: string) => void;
  onRequestNewSection?: (path: string) => void;
  /** 正在被拖拽的未分区目录 path（拖拽源 dimmed 态）。 */
  draggingPath?: string | null;
  /** 拖拽中的分区目录是否可以放到 chips 行（移出分区）。 */
  chipsDropEnabled?: boolean;
  /** 当前是否正悬停在 chips 行这个 drop 目标上（高亮态）。 */
  chipsDropActive?: boolean;
  onDirDragStart?: (event: ReactDragEvent<HTMLElement>, path: string) => void;
  onDirDragEnd?: () => void;
  onChipsDragOver?: (event: ReactDragEvent<HTMLDivElement>) => void;
  onChipsDragLeave?: () => void;
  onChipsDrop?: (event: ReactDragEvent<HTMLDivElement>) => void;
}

export default function FilesQuickAccess({
  onOpen,
  homeDirs = [],
  sections = [],
  busy = false,
  onRemoveHomeDir,
  onMoveDirToSection,
  onRequestNewSection,
  draggingPath = null,
  chipsDropEnabled = false,
  chipsDropActive = false,
  onDirDragStart,
  onDirDragEnd,
  onChipsDragOver,
  onChipsDragLeave,
  onChipsDrop,
}: FilesQuickAccessProps) {
  const { t } = useLocale();
  const wheelRef = useHorizontalWheelScroll<HTMLDivElement>();
  const areaRef = useRef<HTMLDivElement | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const quickElRef = useRef<HTMLDivElement | null>(null);
  const quickRef = useCallback(
    (node: HTMLDivElement | null) => {
      quickElRef.current = node;
      wheelRef(node);
    },
    [wheelRef],
  );
  const [folders, setFolders] = useState<FsKnownFolder[] | null>(null);
  const [openActionsFor, setOpenActionsFor] = useState<string | null>(null);

  // 拖到 chips 行左右边缘时自动横向滚动（仅内部目录拖拽、且当前 drop 有效时）。
  const autoScrollTimerRef = useRef<number | null>(null);
  const autoScrollDirRef = useRef<-1 | 0 | 1>(0);
  const stopAutoScroll = useCallback(() => {
    if (autoScrollTimerRef.current !== null) {
      window.clearInterval(autoScrollTimerRef.current);
      autoScrollTimerRef.current = null;
    }
    autoScrollDirRef.current = 0;
  }, []);
  const startAutoScroll = useCallback(
    (direction: -1 | 1) => {
      if (autoScrollDirRef.current === direction) return;
      stopAutoScroll();
      autoScrollDirRef.current = direction;
      autoScrollTimerRef.current = window.setInterval(() => {
        const el = quickElRef.current;
        if (!el) return;
        const max = el.scrollWidth - el.clientWidth;
        if (max <= 0) return;
        el.scrollLeft = Math.min(max, Math.max(0, el.scrollLeft + direction * 12));
      }, 16);
    },
    [stopAutoScroll],
  );
  useEffect(() => stopAutoScroll, [stopAutoScroll]);

  useEffect(() => {
    let alive = true;
    fsKnownFoldersList()
      .then((list) => {
        if (alive) setFolders(list);
      })
      .catch(() => {
        if (alive) setFolders([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  // 目录被移除/移入分区后自动收起它的 chip 操作面板。
  useEffect(() => {
    if (openActionsFor && !homeDirs.some((path) => path === openActionsFor)) {
      setOpenActionsFor(null);
    }
  }, [homeDirs, openActionsFor]);

  // 操作面板锚定：中心对齐锚点 chip 单元，clamp 在 .cap-fs-quick-area 内容宽度内。
  useLayoutEffect(() => {
    if (!openActionsFor) return;
    const area = areaRef.current;
    const quick = quickElRef.current;
    const actions = actionsRef.current;
    if (!area || !quick || !actions) return;
    const index = homeDirs.indexOf(openActionsFor);
    if (index < 0) return;
    const update = () => {
      const areaRect = area.getBoundingClientRect();
      const quickRect = quick.getBoundingClientRect();
      const unit = quick.querySelector<HTMLElement>(`[data-fs-chip-index="${index}"]`);
      if (!unit || areaRect.width <= 0) return;
      const anchorRect = unit.getBoundingClientRect();
      // 锚点被横向滚动裁出可视区时，以 chips 行可见边界为准。
      const anchorCenterAbs = Math.min(
        quickRect.right,
        Math.max(quickRect.left, anchorRect.left + anchorRect.width / 2),
      );
      const actionsWidth = actions.getBoundingClientRect().width || actions.scrollWidth || 0;
      const left = computeQuickActionsLeft(
        anchorCenterAbs - areaRect.left,
        areaRect.width,
        actionsWidth,
      );
      actions.style.setProperty("--cap-fs-quick-actions-left", `${left}px`);
    };
    update();
    let raf: number | null = null;
    const schedule = () => {
      if (raf !== null) return;
      raf =
        typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame(() => {
              raf = null;
              update();
            })
          : window.setTimeout(() => {
              raf = null;
              update();
            }, 16);
    };
    window.addEventListener("resize", schedule);
    quick.addEventListener("scroll", update, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(update);
      ro.observe(area);
      ro.observe(actions);
      ro.observe(quick);
    }
    return () => {
      if (raf !== null) {
        if (typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(raf);
        else window.clearTimeout(raf);
      }
      window.removeEventListener("resize", schedule);
      quick.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, [openActionsFor, homeDirs, sections]);

  const items: Array<{ kind: QuickKind; folder: FsKnownFolder & { path: string } }> = [];
  for (const kind of QUICK_KINDS) {
    const folder = folders?.find((item) => item.kind === kind);
    if (folder && isUsable(folder)) items.push({ kind, folder });
  }
  if (items.length === 0 && homeDirs.length === 0) return null;

  const openActionsIndex = openActionsFor ? homeDirs.indexOf(openActionsFor) : -1;
  const openActionsName =
    openActionsIndex >= 0 ? basename(homeDirs[openActionsIndex]) || homeDirs[openActionsIndex] : "";
  const openActionsId = openActionsIndex >= 0 ? `fs-chip-actions-${openActionsIndex}` : undefined;

  const handleChipsDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    onChipsDragOver?.(event);
    if (!event.defaultPrevented || !chipsDropEnabled) {
      stopAutoScroll();
      return;
    }
    const el = quickElRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const edge = 28;
    if (event.clientX <= rect.left + edge) startAutoScroll(-1);
    else if (event.clientX >= rect.right - edge) startAutoScroll(1);
    else stopAutoScroll();
  };
  const handleChipsDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) return;
    stopAutoScroll();
    onChipsDragLeave?.();
  };
  const handleChipsDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    stopAutoScroll();
    onChipsDrop?.(event);
  };

  return (
    <div ref={areaRef} className="cap-fs-quick-area">
      <div
        ref={quickRef}
        className={`cap-fs-quick${openActionsFor ? " has-actions" : ""}${
          chipsDropActive ? " is-drop-over" : ""
        }`}
        role="group"
        aria-label={t("capsule.files.quickAria")}
        onDragOver={handleChipsDragOver}
        onDragLeave={handleChipsDragLeave}
        onDrop={handleChipsDrop}
      >
        {items.map(({ kind, folder }) => {
          const label = labelOf(kind, t);
          const Icon = iconOf(kind);
          return (
            <button
              key={kind}
              type="button"
              className="cap-fs-chip"
              data-tip={folder.path}
              aria-label={t("capsule.files.quickOpenAria", { name: label })}
              onClick={() => onOpen(folder.path)}
            >
              <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
        {homeDirs.map((path, index) => {
          const name = basename(path) || path;
          const open = openActionsFor === path;
          const actionsId = `fs-chip-actions-${index}`;
          return (
            <span
              className={`cap-fs-chip-unit${draggingPath === path ? " is-dragging" : ""}`}
              key={path}
              data-fs-chip-index={index}
              data-dir-path={path}
            >
              <button
                type="button"
                className={`cap-fs-chip cap-fs-chip--home${
                  draggingPath === path ? " is-dragging" : ""
                }`}
                data-tip={path}
                data-dir-path={path}
                aria-label={t("capsule.files.enterAria", { name })}
                draggable={!busy && Boolean(onDirDragStart)}
                onDragStart={(event) => onDirDragStart?.(event, path)}
                onDragEnd={onDirDragEnd}
                onClick={() => onOpen(path)}
              >
                <Folder
                  size={13}
                  strokeWidth={1.9}
                  className="cap-fs-chip-icon"
                  aria-hidden="true"
                />
                <span className="cap-fs-chip-label">{name}</span>
              </button>
              <button
                type="button"
                className={`cap-mini is-icon cap-fs-trail cap-fs-chip-more${open ? " is-open" : ""}`}
                aria-label={t("capsule.files.dirMoreAria", { name })}
                aria-expanded={open}
                aria-controls={open ? actionsId : undefined}
                data-tip={t("capsule.files.moreTip")}
                data-tip-placement="left"
                disabled={busy}
                onClick={() => setOpenActionsFor(open ? null : path)}
              >
                <MoreVertical size={13} strokeWidth={2.2} aria-hidden="true" />
              </button>
            </span>
          );
        })}
      </div>

      {openActionsFor && openActionsIndex >= 0 && (
        <div
          ref={actionsRef}
          className="cap-fs-actions cap-fs-quick-actions"
          id={openActionsId}
          role="group"
          aria-label={t("capsule.files.dirActionsAria", { name: openActionsName })}
        >
          {sections.length > 0 && (
            <span className="cap-fs-actions-label">{t("capsule.files.moveSectionLabel")}</span>
          )}
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              className="cap-mini"
              disabled={busy}
              onClick={() => {
                setOpenActionsFor(null);
                onMoveDirToSection?.(openActionsFor, section.id);
              }}
            >
              {t("capsule.files.moveToSection", { name: section.name })}
            </button>
          ))}
          {onRequestNewSection && sections.length < MAX_DIR_SECTIONS && (
            <button
              type="button"
              className="cap-mini"
              disabled={busy}
              onClick={() => {
                const path = openActionsFor;
                setOpenActionsFor(null);
                if (path) onRequestNewSection(path);
              }}
            >
              <FolderPlus size={12} strokeWidth={1.9} aria-hidden="true" />
              {t("capsule.files.newSectionWithDir")}
            </button>
          )}
          <button
            type="button"
            className="cap-mini"
            disabled={busy}
            onClick={() => {
              const path = openActionsFor;
              setOpenActionsFor(null);
              if (path) onRemoveHomeDir?.(path);
            }}
          >
            <Trash2 size={12} strokeWidth={1.9} aria-hidden="true" />
            {t("capsule.files.removeHomeTip")}
          </button>
        </div>
      )}
    </div>
  );
}