//! 文件列表的行与网格卡片：列表行（含行尾空白带语义）、网格卡片（缩略图占位）与悬停删除按钮。
//!
//! 只负责单条目渲染；选区、拖拽命中、缩略图请求与键盘处理由 FileList 主组件与
//! preview/thumbnails 提供，组件本身不做数据请求之外的副作用。

import { memo, useEffect, useMemo, useState } from "react";

import { Play, Trash2 } from "lucide-react";

import type { FsEntry } from "../../lib/bridge";
import { fileVisual, formatModified, formatSize, toneVar } from "../../lib/filesWorkspace/fileMeta";
import EntryNameInput, { type InlineRenameEditBinding } from "./browse/EntryNameInput";
import { LIST_ROW_H, TRAIL_PAD, type GridMetrics } from "./listMetrics";
import { peekThumbnail, requestThumbnail } from "./preview/thumbnails";

/** category 属于可出缩略图的类型（图片/视频）；失败回落图标。 */
function thumbCapable(category: string): boolean {
  return category === "image" || category === "video";
}

// ── 行/单元格 ───────────────────────────────────────────────────────────

export interface EntryRowProps {
  entry: FsEntry;
  path: string;
  selected: boolean;
  active: boolean;
  isDropTarget: boolean;
  isSavedDrop: boolean;
  dropLabel?: string;
  /** 剪切来源视觉态（Windows 资源管理器习惯：整体降透明度，文字保持可读）。 */
  cut: boolean;
  index: number;
  thumbnails: boolean;
  /** 缩略图显式失效代次（仅网格卡片使用）。 */
  thumbnailEpoch?: number;
  /** 悬停删除按钮文案（locale key 已在 FileList 层翻译）；缺省不渲染按钮。 */
  deleteLabel?: string;
  /** 行尾部空白带的「等同空白」语义回调（仅列表行提供；见 TRAIL_PAD）。 */
  onTrailPointerDown?: (e: React.PointerEvent) => void;
  onTrailContextMenu?: (e: React.MouseEvent) => void;
  onTrailBlankClick?: () => void;
  /** 行尾预留带宽度（用户拖表头最后一条竖线后的实际值；默认 TRAIL_PAD）。 */
  trailPad?: number;
  /** 行内重命名绑定：仅当绑定路径等于本条目时渲染输入框（共享 EntryNameInput）。 */
  edit?: InlineRenameEditBinding | null;
  onPointerDown: (e: React.PointerEvent, entry: FsEntry, index: number) => void;
  onDoubleClick: (entry: FsEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FsEntry) => void;
  onDelete?: (entry: FsEntry) => void;
}

/** 行/卡片右上角的悬停删除按钮：pointerdown/双击不外泄，不破坏选择/框选/拖拽。 */
function EntryDeleteButton({
  entry,
  label,
  onDelete,
}: {
  entry: FsEntry;
  label: string;
  onDelete: (entry: FsEntry) => void;
}) {
  return (
    <button
      type="button"
      className="fw-entry-delete"
      aria-label={label}
      data-tip={label}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onDelete(entry);
      }}
    >
      <Trash2 size={13} strokeWidth={1.6} aria-hidden="true" />
    </button>
  );
}

export const ListRow = memo(function ListRow({
  entry,
  path,
  selected,
  active,
  isDropTarget,
  isSavedDrop,
  dropLabel,
  cut,
  index,
  deleteLabel,
  typeLabel,
  onTrailPointerDown,
  onTrailContextMenu,
  onTrailBlankClick,
  trailPad = TRAIL_PAD,
  edit,
  onPointerDown,
  onDoubleClick,
  onContextMenu,
  onDelete,
}: EntryRowProps & { typeLabel: string }) {
  const visual = fileVisual(entry.category);
  const Icon = visual.icon;
  /** 尾部空白带命中：删除按钮除外，行右缘预留带内且几何有效（jsdom 宽 0 时不算）。 */
  const trailHit = (e: React.PointerEvent | React.MouseEvent): boolean => {
    if ((e.target as HTMLElement).closest(".fw-entry-delete")) return false;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return rect.width > 0 && rect.right - e.clientX <= trailPad;
  };
  return (
    <div
      className={`fw-row${selected ? " is-selected" : ""}${active ? " is-active" : ""}${isDropTarget ? " is-drop-folder" : ""}${cut ? " is-cut" : ""}`}
      style={{ height: LIST_ROW_H }}
      data-fw-path={path}
      data-fw-drop-saved={isSavedDrop ? "true" : undefined}
      data-fw-kind={entry.kind}
      role="option"
      aria-selected={selected}
      onPointerDown={(e) => {
        if (onTrailPointerDown && trailHit(e)) {
          onTrailPointerDown(e);
          return;
        }
        onPointerDown(e, entry, index);
      }}
      onDoubleClick={() => onDoubleClick(entry)}
      onClick={(e) => {
        // 空白带普通点击等同空白：清空选择（与目录空白区同一出口）。
        if (onTrailBlankClick && trailHit(e)) onTrailBlankClick();
      }}
      onContextMenu={(e) => {
        if (onTrailContextMenu && trailHit(e)) {
          onTrailContextMenu(e);
          return;
        }
        onContextMenu(e, entry);
      }}
    >
      <span className="fw-row-icon" aria-hidden="true" style={{ color: toneVar(visual.tone) }}>
        <Icon size={15} strokeWidth={1.6} />
      </span>
      {edit ? (
        <EntryNameInput
          className="fw-row-name fw-row-name-input"
          value={edit.value}
          ariaLabel={edit.ariaLabel}
          selectStem={entry.kind === "file"}
          disabled={edit.disabled}
          onChange={edit.onChange}
          onSubmit={edit.onSubmit}
          onCancel={edit.onCancel}
        />
      ) : (
        <span className="fw-row-name" title={entry.name}>
          {entry.name}
        </span>
      )}
      {isDropTarget && dropLabel ? (
        <span className="fw-row-drop-hint" title={path}>{dropLabel}</span>
      ) : null}
      <span className="fw-row-time">{formatModified(entry.modifiedMs)}</span>
      <span className="fw-row-size">{entry.kind === "dir" ? "—" : formatSize(entry.size)}</span>
      <span className="fw-row-type">{typeLabel}</span>
      {!edit && onDelete && deleteLabel ? (
        <EntryDeleteButton entry={entry} label={deleteLabel} onDelete={onDelete} />
      ) : null}
    </div>
  );
});

export const GridCell = memo(function GridCell({
  entry,
  path,
  selected,
  active,
  isDropTarget,
  isSavedDrop,
  dropLabel,
  cut,
  index,
  thumbnails,
  thumbnailEpoch = 0,
  grid,
  deleteLabel,
  edit,
  onPointerDown,
  onDoubleClick,
  onContextMenu,
  onDelete,
}: EntryRowProps & { grid: GridMetrics }) {
  const visual = fileVisual(entry.category);
  const Icon = visual.icon;
  const media = thumbCapable(entry.category);
  const folder = entry.kind === "dir";
  const artKind = folder ? "folder" : media ? "media" : entry.category === "audio" ? "audio" : "document";
  /* 文档/音频使用更小的图标容器；文件夹用固定的较大视觉区域（§15.4）；
     只有图片/视频把真实缩略图当卡片主体。 */
  const artSize = folder ? grid.folderThumb : media ? grid.thumb : grid.docThumb;
  // 缩略图版本 = 文件修改时间 + 大小：列表刷新得到新版本即换缓存键，旧图不再命中。
  const thumbVersion = useMemo(
    () => ({ modifiedMs: entry.modifiedMs, size: entry.size }),
    [entry.modifiedMs, entry.size],
  );
  const [thumb, setThumb] = useState<string | null>(
    thumbnails && media ? (peekThumbnail(path, grid.thumbRequest, thumbVersion) ?? null) : null,
  );
  useEffect(() => {
    if (!thumbnails || !media) {
      setThumb(null);
      return;
    }
    // 版本变化立即清掉旧图：绝不让上一版内容继续冒充最新缩略图。
    setThumb(peekThumbnail(path, grid.thumbRequest, thumbVersion) ?? null);
    return requestThumbnail(path, grid.thumbRequest, setThumb, thumbVersion);
  }, [thumbnails, path, media, grid.thumbRequest, thumbVersion, thumbnailEpoch]);
  return (
    <div
      className={`fw-cell${selected ? " is-selected" : ""}${active ? " is-active" : ""}${isDropTarget ? " is-drop-folder" : ""}${cut ? " is-cut" : ""}`}
      style={{ width: grid.width, height: grid.height, fontSize: grid.fontSize }}
      data-fw-path={path}
      data-fw-drop-saved={isSavedDrop ? "true" : undefined}
      data-fw-kind={entry.kind}
      data-fw-category={entry.category}
      role="option"
      aria-selected={selected}
      onPointerDown={(e) => onPointerDown(e, entry, index)}
      onDoubleClick={() => onDoubleClick(entry)}
      onContextMenu={(e) => onContextMenu(e, entry)}
    >
      <span
        className={`fw-cell-thumb is-${artKind}`}
        aria-hidden="true"
        style={{
          width: artSize,
          height: artSize,
          borderRadius: grid.width >= 200 ? 8 : 6,
        }}
      >
        {thumb ? (
          <img src={thumb} alt="" draggable={false} loading="lazy" />
        ) : (
          <Icon size={grid.icon} strokeWidth={1.4} style={{ color: toneVar(visual.tone) }} />
        )}
        {thumb && entry.category === "video" ? (
          <span className="fw-cell-play">
            <Play size={12} fill="currentColor" aria-hidden="true" />
          </span>
        ) : null}
      </span>
      {edit ? (
        <EntryNameInput
          className="fw-cell-name fw-cell-name-input"
          value={edit.value}
          ariaLabel={edit.ariaLabel}
          selectStem={entry.kind === "file"}
          disabled={edit.disabled}
          onChange={edit.onChange}
          onSubmit={edit.onSubmit}
          onCancel={edit.onCancel}
        />
      ) : (
        <span className="fw-cell-name" data-tip={entry.name} style={{ fontSize: grid.fontSize }}>
          {entry.name}
        </span>
      )}
      {isDropTarget && dropLabel ? (
        <span className="fw-cell-drop-hint" title={path}>{dropLabel}</span>
      ) : null}
      {!edit && onDelete && deleteLabel ? (
        <EntryDeleteButton entry={entry} label={deleteLabel} onDelete={onDelete} />
      ) : null}
    </div>
  );
});
