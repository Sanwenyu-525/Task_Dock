//! 暂存架条目卡：缩略图/类型图标、名称截断、大小、来源、时间、失效徽标、
//! 多选复选与条目菜单（打开/定位/复制/收藏/置顶/分组/删除）。
//!
//! 交互分工（与框选/拖出手势的仲裁）：
//! - 缩略图：图片直接打开灯箱，其他类型打开详情；
//! - 名称：打开详情；
//! - 勾选：切换选择；
//! - 卡片空白/元信息：普通点击单选，Ctrl 切换，Shift 连选；
//! - 卡片主体按住拖动：Windows OLE 拖出；Alt+拖动：应用内拖入垃圾桶（不进入 OLE）。

import { useEffect, useState, type MouseEvent, type PointerEvent } from "react";
import { FileQuestion, MoreHorizontal, Pin, Star } from "lucide-react";
import type { ShelfDragOutResult, ShelfItem } from "../../lib/contracts/models";
import { clipboardTime, formatBytes } from "../../lib/clipboardUi";
import { shelfFileTypeUi } from "../../lib/fileTypeUi";
import { useLocale } from "../../hooks/useLocale";
import { useShelfDragOut } from "../../hooks/useShelfDragOut";
import { DropdownMenu } from "../ui";
import type { DropdownMenuItem } from "../ui/DropdownMenu";
import type { ShelfImageProvider } from "./shelfDependencyTypes";

function sourceLabel(item: ShelfItem): string {
  switch (item.source_kind) {
    case "drag":
      return "拖入";
    case "picker":
      return "插入";
    case "clipboard":
      return "剪贴板";
    case "url":
      return "链接";
    default:
      return "手动";
  }
}

/** 托管 / 引用模式徽标：让「是否已保存副本」一目了然（避免误以为只有失效路径）。 */
function modeLabel(item: ShelfItem): string {
  if (item.kind === "link") return "链接";
  if (item.kind === "text") return "文本";
  return item.storage_mode === "managed" ? "托管副本" : "引用";
}

export default function ShelfItemCard({
  item,
  selected,
  focused = false,
  layout = "list",
  variant = "default",
  childCount,
  browseFolder = false,
  thumbUrl,
  menuItems,
  imageSource,
  dragOut,
  onOpen,
  onToggleSelect,
  onPreview,
  onPreviewImage,
  onSelectOnly,
  onSelectToggle,
  onSelectRange,
  onContextMenu,
  onInternalDragStart,
  isClickSuppressed,
  dragEnabled = false,
  dropInto = false,
  resolveDragIds,
  onDragSettled,
  onDragError,
}: {
  item: ShelfItem;
  selected: boolean;
  /** 键盘焦点位置（与选中态分离，焦点必须有可见指示）。 */
  focused?: boolean;
  layout?: "list" | "grid";
  /** folder-card = 「固定文件夹」分区的大卡：无复选、居中大图标、底部名称/计数/时间。 */
  variant?: "default" | "folder-card";
  /** 文件夹卡片的「N 项」：由列表内同目录条目数得出，未传时按 0。 */
  childCount?: number;
  browseFolder?: boolean;
  thumbUrl: string | null;
  menuItems: DropdownMenuItem[];
  /** 图片读取实现；预览注入演示图片，不直接调用文件桥。 */
  imageSource: ShelfImageProvider;
  /** 原生拖出实现；预览的 nativeDragOut 为 false，不会进入 OLE 流程。 */
  dragOut: (ids: string[]) => Promise<ShelfDragOutResult>;
  onOpen: () => void;
  onToggleSelect: () => void;
  onPreview: () => void;
  /** 图片缩略图单击：直接打开灯箱（不再先进入详情）。 */
  onPreviewImage?: () => void;
  onSelectOnly?: () => void;
  onSelectToggle?: () => void;
  onSelectRange?: () => void;
  /** 右键：按当前选择集合打开上下文菜单（未选中条目会先改为单选）。 */
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
  /** Alt+左键按下：应用内拖动到垃圾桶（父级负责手势与命中）。 */
  onInternalDragStart?: (event: PointerEvent<HTMLElement>) => void;
  /** 父级的拖拽收尾 click 抑制（Alt 内部拖动成功后不要误触选择）。 */
  isClickSuppressed?: () => boolean;
  /** 只有 file/image/folder 且文件存在时为 true。 */
  dragEnabled?: boolean;
  /** 正在被拖入内容悬停（仅文件夹条目）：显示可放入的落点形态。 */
  dropInto?: boolean;
  /** 由父级决定拖单条还是整个多选集。 */
  resolveDragIds?: () => string[];
  onDragSettled?: (result: ShelfDragOutResult, ids: string[]) => void;
  onDragError?: (message: string) => void;
}) {
  const type = shelfFileTypeUi(item);
  const Icon = type.icon;
  const isFolder = item.kind === "folder";
  const isImage = item.kind === "image";
  const missing = item.exists_state === "missing";
  /** 预览区形态：文件夹 / 图片（真实缩略图 4:3）/ 普通文件（紧凑类型预览）。 */
  const thumbShape = isFolder
    ? "shelf-thumb--folder"
    : isImage
      ? "shelf-thumb--image"
      : "shelf-thumb--file";
  const { t } = useLocale();
  const fromMobile = item.origin === "mobile_capture";
  const [fallbackThumb, setFallbackThumb] = useState<string | null>(null);
  const drag = useShelfDragOut({
    enabled: dragEnabled,
    resolveIds: resolveDragIds ?? (() => []),
    dragOut,
    onSettled: onDragSettled,
    onError: onDragError,
  });
  const clickSuppressed = () =>
    drag.shouldSuppressClick() || Boolean(isClickSuppressed?.());

  /** 名称/缩略图上的修饰键点击：优先执行多选语义，不打开内容。 */
  const modifierSelect = (event: MouseEvent): boolean => {
    if (event.shiftKey && onSelectRange) {
      event.preventDefault();
      onSelectRange();
      return true;
    }
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      onSelectToggle?.();
      return true;
    }
    return false;
  };
  // 列表传入的 thumbUrl 为空时（如翻页合并后），图片条目自行懒加载一次
  useEffect(() => {
    if (thumbUrl || fallbackThumb || item.kind !== "image") return;
    let alive = true;
    imageSource
      .readImage(item.id, false)
      .then((u) => alive && u && setFallbackThumb(u))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [thumbUrl, fallbackThumb, item.kind, item.id, imageSource]);

  const thumb = thumbUrl ?? fallbackThumb;

  return (
    <div
      className={`shelf-item surface-card ${selected ? "selected surface-card--selected" : ""} ${missing ? "missing" : ""} ${dragEnabled ? "is-draggable" : ""} ${focused ? "is-focused" : ""} ${dropInto ? "is-drop-into" : ""} shelf-item--${layout}${variant === "folder-card" ? " shelf-item--folder-card" : ""}`}
      role="listitem"
      aria-selected={selected}
      aria-current={focused ? "true" : undefined}
      data-kind={item.kind}
      data-shelf-id={item.id}
      // 文件夹条目本身是拖入落点：原生拖放按松手坐标命中这个属性。
      data-shelf-folder={
        item.kind === "folder" && !missing && item.original_path ? item.id : undefined
      }
      tabIndex={-1}
      onContextMenu={onContextMenu}
      onClick={(event) => {
        if (clickSuppressed()) return;
        // 卡片内按钮各自处理点击；这里只处理空白/元信息区域的“单选”。
        if ((event.target as Element | null)?.closest?.("button, a, input")) return;
        if (modifierSelect(event)) return;
        if (browseFolder) onOpen(); else onSelectOnly?.();
      }}
      onPointerDown={(event) => {
        const target = event.target as Element | null;
        if (
          event.altKey &&
          event.button === 0 &&
          onInternalDragStart &&
          !target?.closest?.("[data-no-drag]")
        ) {
          event.preventDefault();
          onInternalDragStart(event);
          return;
        }
        drag.onPointerDown(event);
      }}
    >
      {variant === "default" && (
        <button
          type="button"
          className={`shelf-check ${selected ? "on" : ""}`}
          aria-label={selected ? `取消选择 ${item.display_name}` : `选择 ${item.display_name}`}
          aria-pressed={selected}
          data-no-drag
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect();
          }}
        >
          {selected && "✓"}
        </button>
      )}
      <button
        type="button"
        className={`shelf-thumb file-tone-${type.tone} ${thumbShape} ${variant === "folder-card" ? "shelf-thumb--folder-card" : ""}`}
        aria-label={`${browseFolder ? "浏览文件夹" : "预览"} ${item.display_name}`}
        data-tip={dragEnabled ? (browseFolder ? "浏览文件夹 · 拖到其他窗口 · Alt+拖动可拖入垃圾桶" : "点击预览 · 拖到其他窗口 · Alt+拖动可拖入垃圾桶") : undefined}
        onClick={(event) => {
          if (clickSuppressed()) {
            event.preventDefault();
            return;
          }
          if (modifierSelect(event)) return;
          if (item.kind === "image" && onPreviewImage) onPreviewImage();
          else onPreview();
        }}
      >
        {thumb ? (
          <img src={thumb} alt="" loading="lazy" draggable={false} />
        ) : (
          <Icon
            size={
              variant === "folder-card"
                ? 82
                : layout === "grid"
                  ? (isFolder ? 36 : isImage ? 30 : 28)
                  : isFolder
                    ? 30
                    : 24
            }
            strokeWidth={variant === "folder-card" ? 2.2 : 1.6}
            fill={isFolder && variant === "default" ? "currentColor" : "none"}
            fillOpacity={isFolder && variant === "default" ? 0.16 : undefined}
            aria-hidden="true"
          />
        )}
        {/* 普通文件的扩展名标在预览区右下角：类型一眼可辨，列表模式隐藏以保持紧凑。 */}
        {!isImage && !isFolder && item.file_ext && (
          <span className="shelf-thumb-ext" aria-hidden="true">
            {item.file_ext.toUpperCase()}
          </span>
        )}
        {missing && (
          <span className="shelf-thumb-badge missing" data-tip="原文件/副本已失效">
            <FileQuestion size={13} aria-hidden="true" />
          </span>
        )}
      </button>
      <div className="shelf-item-body">
        <button
          type="button"
          className="shelf-item-name"
          data-tip={`${item.display_name} · ${type.label} · ${modeLabel(item)}`}
          onClick={(event) => {
            if (clickSuppressed()) {
              event.preventDefault();
              return;
            }
            if (modifierSelect(event)) return;
            onOpen();
          }}
        >
          {item.display_name}
        </button>
        <div className="shelf-item-meta">
          {variant === "folder-card" ? (
            <>
              <span>{childCount ?? 0} 项</span>
              <span className="shelf-item-meta-sep" aria-hidden="true">·</span>
              <span className="shelf-item-time">{clipboardTime(item.created_at)}</span>
            </>
          ) : (
            <>
              <span>{formatBytes(item.byte_size)}</span>
              <span className="shelf-item-meta-sep" aria-hidden="true">·</span>
              <span className="shelf-item-src">{sourceLabel(item)}</span>
              {fromMobile && (
                <>
                  <span className="shelf-item-meta-sep" aria-hidden="true">·</span>
                  <span className="shelf-tag origin" data-tip={t("mobileCaptureShelf.originLabel")}>
                    {t("mobileCaptureShelf.originLabel")}
                  </span>
                </>
              )}
              <span className="shelf-item-meta-sep" aria-hidden="true">·</span>
              <span className="shelf-item-time">{clipboardTime(item.created_at)}</span>
            </>
          )}
        </div>
      </div>
      <div className="shelf-item-flags">
        {item.favorite && <Star size={12} aria-hidden="true" className="flag-fav" />}
        {item.pinned && <Pin size={12} aria-hidden="true" className="flag-pin" />}
      </div>
      <DropdownMenu
        trigger={({ expanded, ...props }) => (
          <button
            {...props}
            aria-expanded={expanded}
            type="button"
            className="icon-btn sm shelf-more"
            aria-label={`更多操作：${item.display_name}`}
            data-no-drag
          >
            <MoreHorizontal size={15} aria-hidden="true" />
          </button>
        )}
        items={menuItems}
        menuLabel={`条目操作：${item.display_name}`}
        placement="bottom-end"
      />
    </div>
  );
}
