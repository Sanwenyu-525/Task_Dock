//! 从 ClipboardWorkspace 拆出：页面态左侧筛选导航栏（历史/分组 tab、内容类型、
//! 时间与来源高级筛选、仅看收藏、重置筛选与加载计数提示）。
//!
//! 纯展示与回调注入：滑动指示条由 useTabStrip 的 ref/pillProps 驱动，本组件不另建动画；
//! DOM 结构、class 名、aria/data-tip 与原实现保持一致。抽屉态不渲染本栏。

import { ChevronDown, RotateCcw, Star } from "lucide-react";
import DropdownMenu from "../ui/DropdownMenu";
import type { TabStripPillProps } from "../ui/useTabStrip";
import type { ClipboardSourceOption } from "../../lib/bridge";
import type { ClipboardFilters } from "../../store/useClipboardStore";
import { sourceAppName } from "../../lib/clipboardUi";
import { KIND_CHIPS, TIME_RANGES } from "./ClipboardWorkspace.filterOptions";

export interface ClipboardWorkspaceSidebarProps {
  sideTabsRef: React.RefObject<HTMLDivElement | null>;
  sideTabsPill: TabStripPillProps;
  section: "items" | "groups";
  totalItems: number;
  groupCount: number;
  itemCount: number;
  filters: ClipboardFilters;
  sourceOptions: ClipboardSourceOption[];
  advancedFiltersOpen: boolean;
  advancedFilterCount: number;
  canResetFilters: boolean;
  onSetFilters: (patch: Partial<ClipboardFilters>) => void;
  onSetSection: (section: "items" | "groups") => void;
  onClearSelection: () => void;
  onToggleAdvanced: () => void;
  onResetFilters: () => void;
}

export default function ClipboardWorkspaceSidebar({
  sideTabsRef,
  sideTabsPill,
  section,
  totalItems,
  groupCount,
  itemCount,
  filters,
  sourceOptions,
  advancedFiltersOpen,
  advancedFilterCount,
  canResetFilters,
  onSetFilters,
  onSetSection,
  onClearSelection,
  onToggleAdvanced,
  onResetFilters,
}: ClipboardWorkspaceSidebarProps) {
  return (
    <div className="clip-filter-pane" id="clipboard-filter-pane">
      <div className="workspace-rail-head">
        <span className="workspace-rail-eyebrow">剪贴板</span>
        <h2>内容导航</h2>
      </div>
      <div
        className="clip-side-sections ui-horizontal-tabs"
        role="tablist"
        aria-label="剪贴板视图"
        ref={sideTabsRef}
      >
        <span {...sideTabsPill} />
        <button
          role="tab"
          aria-selected={section === "items"}
          className={section === "items" ? "active" : ""}
          onClick={() => {
            onSetSection("items");
            onClearSelection();
          }}
        >
          <span className="ui-horizontal-tab-label">
            <span className="clip-side-tab-text">历史</span>
          </span>
          <em>{totalItems}</em>
        </button>
        <button
          role="tab"
          aria-selected={section === "groups"}
          className={section === "groups" ? "active" : ""}
          onClick={() => {
            onSetSection("groups");
            onClearSelection();
          }}
        >
          <span className="ui-horizontal-tab-label">
            <span className="clip-side-tab-text">分组</span>
          </span>
          <em>{groupCount}</em>
        </button>
      </div>
      <div className="clip-side-group" role="group" aria-label="类型筛选">
        <span className="clip-side-label">内容类型</span>
        {KIND_CHIPS.map((k) => (
          <button
            key={k.id}
            type="button"
            className={`clip-side-type ${filters.kind === k.id ? "active" : ""}`}
            aria-pressed={filters.kind === k.id}
            onClick={() => onSetFilters({ kind: k.id })}
          >
            {k.label}
          </button>
        ))}
      </div>
      {section === "items" && (
        <>
          {/* 高级筛选（时间/来源）可折叠；折叠后侧栏更短，主内容区随
              WorkspaceSplit 一起拿回宽度。折叠不等于清除：已生效的筛选
              仍显示数量徽标，避免用户忘记当前范围。 */}
          <button
            type="button"
            className="clip-advanced-toggle"
            aria-expanded={advancedFiltersOpen}
            aria-controls="clipboard-advanced-filters"
            onClick={onToggleAdvanced}
          >
            <span>时间与来源</span>
            {advancedFilterCount > 0 && (
              <em>{advancedFilterCount} 项已筛选</em>
            )}
            <ChevronDown
              size={12}
              className={advancedFiltersOpen ? "is-open" : ""}
              aria-hidden="true"
            />
          </button>
          {advancedFiltersOpen && (
            <div id="clipboard-advanced-filters" className="clip-advanced-filters">
              <div className="clip-side-group" role="group" aria-label="记录时间">
                <span className="clip-side-label">记录时间</span>
                {TIME_RANGES.map((range) => (
                  <button
                    key={range.days}
                    type="button"
                    className={`clip-side-type ${(filters.recentDays ?? 0) === range.days ? "active" : ""}`}
                    aria-pressed={(filters.recentDays ?? 0) === range.days}
                    onClick={() => onSetFilters({ recentDays: range.days || undefined })}
                  >
                    {range.label}
                  </button>
                ))}
              </div>
              <div className="clip-side-group clip-side-source-group" role="group" aria-label="来源应用筛选">
                <span className="clip-side-label">来源应用</span>
                <DropdownMenu
                  menuLabel="来源应用筛选"
                  menuMinWidth={220}
                  placement="bottom-start"
                  items={[
                    {
                      key: "__all__",
                      label: "全部来源",
                      description: "不限制来源进程",
                      radio: true,
                      checked: !filters.sourceApp,
                      onSelect: () => onSetFilters({ sourceApp: undefined }),
                    },
                    ...sourceOptions.map((source) => ({
                      key: source.app,
                      label: `${sourceAppName(source.app)}（${source.count}）`,
                      description: sourceAppName(source.app) !== source.app ? source.app : undefined,
                      radio: true,
                      checked: filters.sourceApp === source.app,
                      onSelect: () => onSetFilters({ sourceApp: source.app }),
                    })),
                  ]}
                  trigger={({ ref, expanded, onClick, onKeyDown }) => (
                    <button
                      ref={ref}
                      type="button"
                      className={`clip-side-source ${expanded ? "is-open" : ""}`}
                      aria-haspopup="menu"
                      aria-expanded={expanded}
                      title={filters.sourceApp ? sourceAppName(filters.sourceApp) : "全部来源"}
                      onClick={onClick}
                      onKeyDown={onKeyDown}
                    >
                      <span>{filters.sourceApp ? sourceAppName(filters.sourceApp) : "全部来源"}</span>
                      <em>{sourceOptions.length > 0 ? `${sourceOptions.length} 个` : "可选"}</em>
                    </button>
                  )}
                />
              </div>
            </div>
          )}
        </>
      )}
      <button
        type="button"
        className={`clip-side-favorite ${filters.favorite ? "active" : ""}`}
        aria-pressed={filters.favorite}
        onClick={() => onSetFilters({ favorite: !filters.favorite })}
      >
        <Star size={12} aria-hidden="true" />
        {filters.favorite ? "仅看收藏（已开启）" : "仅看收藏"}
      </button>
      <button
        type="button"
        className="clip-filter-reset"
        disabled={!canResetFilters}
        onClick={onResetFilters}
        data-tip="清除搜索、类型、收藏、来源、时间范围并恢复最近记录排序"
      >
        <RotateCcw size={12} aria-hidden="true" />
        重置筛选
      </button>
      <p className="clip-side-hint">
        {section === "items"
          ? `当前加载 ${itemCount} / ${totalItems} 条`
          : `当前 ${groupCount} 个分组`}
      </p>
    </div>
  );
}
