//! 回收站虚拟列表：表头 + 窗口化行渲染 + 空态/错误态。
//!
//! 行只渲染可视窗口（`visibleRows` 由调用方按滚动位置算出），DOM 数量与总量无关；
//! 选择、双击、右键的具体语义都由调用方回调处理，本组件只管像素与无障碍标注。

import type { MouseEvent as ReactMouseEvent, RefObject } from "react";

import type { RecycleItem } from "../../lib/bridge";
import { formatSize } from "../../lib/filesWorkspace/fileMeta";
import { useLocale } from "../../hooks/useLocale";
import { Checkbox } from "../ui";

import { ROW_H, formatDeleted } from "./recycleMeta";

export interface RecycleListBodyProps {
  total: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  rows: ReadonlyArray<{ item: RecycleItem; index: number }>;
  selectedIds: ReadonlySet<string>;
  detailId: string | null;
  firstLoaded: boolean;
  loadError: string | null;
  emptyListText: string;
  onRowClick: (e: ReactMouseEvent<HTMLDivElement>, item: RecycleItem, index: number) => void;
  onRowDoubleClick: (item: RecycleItem) => void;
  onRowContextMenu: (e: ReactMouseEvent<HTMLDivElement>, item: RecycleItem, index: number) => void;
  onToggleRow: (item: RecycleItem, checked: boolean) => void;
  onScroll: (scrollTop: number) => void;
}

export default function RecycleListBody({
  total,
  scrollRef,
  rows,
  selectedIds,
  detailId,
  firstLoaded,
  loadError,
  emptyListText,
  onRowClick,
  onRowDoubleClick,
  onRowContextMenu,
  onToggleRow,
  onScroll,
}: RecycleListBodyProps) {
  const { t } = useLocale();
  return (
    <div className="rc-list-wrap">
      <div className="rc-head" aria-hidden="true">
        <span />
        <span>{t("fw.recycle.colName")}</span>
        <span>{t("fw.recycle.colPath")}</span>
        <span className="rc-col-time">{t("fw.recycle.colDeleted")}</span>
        <span className="rc-col-size">{t("fw.recycle.colSize")}</span>
        <span className="rc-col-volume">{t("fw.recycle.colVolume")}</span>
      </div>
      <div
        className="rc-scroll"
        ref={scrollRef}
        role="listbox"
        aria-multiselectable="true"
        aria-label={t("fw.recycle.listLabel")}
        onScroll={(e) => onScroll(e.currentTarget.scrollTop)}
      >
        <div className="rc-canvas" style={{ height: Math.max(total * ROW_H, ROW_H) }}>
          {rows.map(({ item, index }) => (
            <div
              key={item.id}
              role="option"
              aria-selected={selectedIds.has(item.id)}
              className={`rc-row${selectedIds.has(item.id) ? " is-selected" : ""}${
                detailId === item.id ? " is-active" : ""
              }`}
              style={{ transform: `translateY(${index * ROW_H}px)` }}
              onClick={(e) => onRowClick(e, item, index)}
              onDoubleClick={() => onRowDoubleClick(item)}
              onContextMenu={(e) => onRowContextMenu(e, item, index)}
            >
              <span className="rc-cell-check" onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  checked={selectedIds.has(item.id)}
                  ariaLabel={t("fw.recycle.selectItem", { name: item.name })}
                  onChange={(checked) => onToggleRow(item, checked)}
                />
              </span>
              <span className={`rc-cell-name${item.isDir ? " is-dir" : ""}`} title={item.name}>
                {item.name}
              </span>
              <span className="rc-cell-path" title={item.originalPath}>
                {item.originalPath}
              </span>
              <span className="rc-cell-time">{formatDeleted(item.deletedMs)}</span>
              <span className="rc-cell-size">{item.isDir ? "—" : formatSize(item.size)}</span>
              <span className="rc-cell-volume">{item.volume}</span>
              {item.state !== "present" && (
                <span
                  className="rc-cell-warn"
                  data-tip={item.state === "missing_data" ? t("fw.recycle.missingData") : t("fw.recycle.unreadable")}
                >
                  !
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
      {firstLoaded && total === 0 && (
        <div className="rc-empty" role="status">
          {loadError ?? emptyListText}
        </div>
      )}
      {!firstLoaded && <div className="rc-empty" role="status">{t("fw.recycle.loading")}</div>}
      {loadError && total > 0 && <div className="rc-error" role="alert">{loadError}</div>}
    </div>
  );
}
