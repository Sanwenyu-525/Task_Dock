//! 虚拟化列表的行与网格单元渲染：分组表头、列表行、网格行三态。
//!
//! 只做几何到 JSX 的映射，不持有选择/拖拽事实：命中集合、落点、剪切与悬停删除文案都由
//! 调用方按最新状态传入，避免渲染层复制第二份选择状态。

import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import type { FsEntry } from "../../lib/bridge";
import type { FileEntryGroup, FileGroupRows } from "../../lib/filesWorkspace/fileGroups";
import { joinPath, pathKey } from "../../lib/filesWorkspace/pathUtils";
import type { InlineRenameEditBinding } from "./browse/EntryNameInput";
import { GROUP_ROW_H, type GridLayout, type GridMetrics } from "./listMetrics";
import { GridCell, ListRow } from "./listRows";

export interface VirtualRowContext {
  rowCount: number;
  groupedRows?: FileGroupRows;
  columns: number;
  viewMode: "list" | "grid";
  entries: FsEntry[];
  dirPath: string;
  selectedKeys: ReadonlySet<string>;
  activePath: string | null;
  cutPaths?: ReadonlySet<string>;
  dropTargetPath: string | null;
  savedDropKeys: ReadonlySet<string>;
  dropLabel?: string;
  thumbnails: boolean;
  thumbnailEpoch?: number;
  grid: GridMetrics;
  layout: GridLayout;
  trailPad: number;
  deleteLabel?: string;
  editing?: InlineRenameEditBinding | null;
  folderTypeLabel: string;
  fileTypeLabel: string;
  groupLabel: (group: FileEntryGroup) => string;
  groupCount: (count: number) => string;
  onGroupToggle?: (group: FileEntryGroup) => void;
  onTrailPointerDown?: (e: ReactPointerEvent) => void;
  onTrailContextMenu?: (e: ReactMouseEvent) => void;
  onBlankClick?: () => void;
  onEntryPointerDown: (e: ReactPointerEvent, entry: FsEntry, index: number) => void;
  onEntryActivate: (entry: FsEntry) => void;
  onEntryContextMenu: (e: ReactMouseEvent, entry: FsEntry) => void;
  onEntryDelete?: (entry: FsEntry) => void;
}

export function renderVirtualRow(rowIndex: number, ctx: VirtualRowContext): ReactNode {
  const {
    rowCount,
    groupedRows,
    columns,
    viewMode,
    entries,
    dirPath,
    selectedKeys,
    activePath,
    cutPaths,
    dropTargetPath,
    savedDropKeys,
    dropLabel,
    thumbnails,
    thumbnailEpoch,
    grid,
    layout,
    trailPad,
    deleteLabel,
    editing,
    folderTypeLabel,
    fileTypeLabel,
    groupLabel,
    groupCount,
    onGroupToggle,
    onTrailPointerDown,
    onTrailContextMenu,
    onBlankClick,
    onEntryPointerDown,
    onEntryActivate,
    onEntryContextMenu,
    onEntryDelete,
  } = ctx;

    if (rowIndex >= rowCount) return null;
    const row = groupedRows?.rows[rowIndex];
    if (row?.header) {
      const { group, expanded } = row.header;
      const label = groupLabel(group);
      const count = groupCount(group.entries.length);
      const Chevron = expanded ? ChevronDown : ChevronRight;
      return (
        <button type="button" key={group.key} className="fw-group-heading" style={{ height: GROUP_ROW_H }}
          aria-label={`${label} ${count}`} aria-expanded={expanded} onClick={() => onGroupToggle?.(group)}>
          <Chevron size={14} aria-hidden="true" />
          <span>{label}</span>
          <span className="fw-group-count">{count}</span>
        </button>
      );
    }
    const first = row?.first ?? rowIndex * columns;
    if (viewMode === "list") {
      const entry = entries[first];
      if (!entry) return null;
      const path = joinPath(dirPath, entry.name);
      return (
        <ListRow
          key={entry.name}
          entry={entry}
          path={path}
          index={first}
          selected={selectedKeys.has(pathKey(path))}
          active={activePath === path}
          cut={cutPaths?.has(path.toLowerCase()) ?? false}
          isDropTarget={dropTargetPath === path && entry.kind === "dir"}
          isSavedDrop={savedDropKeys.has(entry.name)}
          dropLabel={dropTargetPath === path ? dropLabel : undefined}
          thumbnails={thumbnails}
          deleteLabel={deleteLabel}
          typeLabel={entry.kind === "dir" ? folderTypeLabel : entry.ext ? entry.ext.toUpperCase() : fileTypeLabel}
          onTrailPointerDown={onTrailPointerDown}
          onTrailContextMenu={onTrailContextMenu}
          onTrailBlankClick={onBlankClick}
          trailPad={trailPad}
          edit={editing && editing.path === path ? editing : null}
          onPointerDown={onEntryPointerDown}
          onDoubleClick={onEntryActivate}
          onContextMenu={onEntryContextMenu}
          onDelete={onEntryDelete}
        />
      );
    }
    const slice = entries.slice(first, first + (row?.count ?? columns));
    return (
      <div
        key={rowIndex}
        className="fw-grid-row"
        style={{
          height: grid.height,
          gap: grid.gap,
          marginBottom: grid.gap,
          // 左右对称内边距：列数取整的余数对半分（单一来源 gridLayout，覆盖 CSS 兜底 4px）。
          padding: `0 ${layout.rowPadX}px`,
        }}
      >
        {slice.map((entry, i) => {
          const path = joinPath(dirPath, entry.name);
          return (
            <GridCell
              key={entry.name}
              entry={entry}
              path={path}
              index={first + i}
              selected={selectedKeys.has(pathKey(path))}
              active={activePath === path}
              cut={cutPaths?.has(path.toLowerCase()) ?? false}
              isDropTarget={dropTargetPath === path && entry.kind === "dir"}
              isSavedDrop={savedDropKeys.has(entry.name)}
              dropLabel={dropTargetPath === path ? dropLabel : undefined}
              thumbnails={thumbnails}
              thumbnailEpoch={thumbnailEpoch}
              grid={grid}
              deleteLabel={deleteLabel}
              edit={editing && editing.path === path ? editing : null}
              onPointerDown={onEntryPointerDown}
              onDoubleClick={onEntryActivate}
              onContextMenu={onEntryContextMenu}
              onDelete={onEntryDelete}
            />
          );
        })}
      </div>
    );
}
