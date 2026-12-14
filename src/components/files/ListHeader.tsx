// 文件列表的表头：排序按钮 + 列宽拖拽手柄。
//
// 抽离动机：表头是「列几何」的表达式，排序按钮的 aria 文案、拖拽手柄的
// 指针/键盘回调全都由 useListHeaderResize 提供；原先它与虚拟行渲染挤在
// 同一个组件里，看不出表头只依赖列几何。这里仅做渲染与透传。
import type { RefObject } from "react";

import { ArrowDown, ArrowUp } from "lucide-react";

import type { UseLocaleResult } from "../../hooks/useLocale";
import type { SortField } from "../../store/useFilesWorkspaceStore";

import type { useListHeaderResize } from "./listHeaderResize";

type HeaderResize = ReturnType<typeof useListHeaderResize>;

export interface ListHeaderProps {
  headRef: RefObject<HTMLDivElement | null>;
  viewMode: "list" | "grid" | "tiles";
  sortField: SortField;
  sortAsc: boolean;
  onSortChange?: (field: SortField) => void;
  t: UseLocaleResult["t"];
  header: Pick<
    HeaderResize,
    | "sortColumns"
    | "colHandleText"
    | "trailHandleText"
    | "startColResize"
    | "moveColResize"
    | "endColResize"
    | "nudgeBoundary"
    | "resetBoundary"
    | "draggingTarget"
  >;
}

export default function ListHeader({
  headRef,
  viewMode,
  sortField,
  sortAsc,
  onSortChange,
  t,
  header,
}: ListHeaderProps) {
  const {
    sortColumns,
    colHandleText,
    trailHandleText,
    startColResize,
    moveColResize,
    endColResize,
    nudgeBoundary,
    resetBoundary,
    draggingTarget,
  } = header;
  if (viewMode !== "list") return null;
  return (
    <div className="fw-list-head" ref={headRef}>
        {sortColumns.map(({ field, cls, label }) => {
          const active = sortField === field;
          const aria = active
            ? t("fw.sort.headerAria", {
                column: label,
                order: sortAsc ? t("fw.sort.asc") : t("fw.sort.desc"),
              })
            : t("fw.sort.byColumn", { column: label });
          return (
            <button
              key={field}
              type="button"
              className={`fw-head-sort ${cls}${active ? " is-sorted" : ""}`}
              aria-label={aria}
              aria-pressed={active}
              data-tip={aria}
              onClick={() => onSortChange?.(field)}
            >
              <span className="fw-head-sort-label">{label}</span>
              {/* 非当前排序列默认不画箭头；悬停时才出现低对比方向提示。 */}
              {active ? (
                <span className="fw-head-sort-direction" data-direction={sortAsc ? "asc" : "desc"}>
                  {sortAsc ? (
                    <ArrowUp size={11} aria-hidden="true" />
                  ) : (
                    <ArrowDown size={11} aria-hidden="true" />
                  )}
                </span>
              ) : (
                <ArrowUp size={11} aria-hidden="true" className="fw-head-sort-hint" />
              )}
            </button>
          );
        })}
        {colHandleText.map(({ boundary, label, tip }) => (
          <div
            key={boundary}
            className={`fw-col-handle fw-col-handle--${boundary.split("-")[1]}${
              draggingTarget === boundary ? " is-dragging" : ""
            }`}
            role="separator"
            aria-orientation="vertical"
            aria-label={label}
            tabIndex={0}
            data-tip={tip}
            onPointerDown={startColResize(boundary)}
            onPointerMove={moveColResize}
            onPointerUp={endColResize(false)}
            onPointerCancel={endColResize(true)}
            onDoubleClick={() => resetBoundary(boundary)}
            onKeyDown={nudgeBoundary(boundary)}
          />
        ))}
        {/* 行尾竖线与删除按钮右缘共线，由 --fw-trail-ghost 定位。 */}
        <div
          className={`fw-col-handle fw-col-handle--trail${
            draggingTarget === "trail" ? " is-dragging" : ""
          }`}
          role="separator"
          aria-orientation="vertical"
          aria-label={trailHandleText.label}
          tabIndex={0}
          data-tip={trailHandleText.tip}
          onPointerDown={startColResize("trail")}
          onPointerMove={moveColResize}
          onPointerUp={endColResize(false)}
          onPointerCancel={endColResize(true)}
          onDoubleClick={() => resetBoundary("trail")}
          onKeyDown={nudgeBoundary("trail")}
        />
      </div>
  );
}
