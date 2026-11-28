//! 从 ClipboardWorkspace 拆出：主内容上方的工具条（搜索框、项目范围、排序、收藏、
//! 侧栏收纳、视图密度、批量管理/加入工作篮/清理规则入口）。
//!
//! 纯展示与回调注入：筛选条件更新走 onSetFilters，不在本文件读写 store；
//! DOM 结构、class 名、aria/data-tip 与原实现保持一致。

import {
  Archive,
  ArrowUpDown,
  Eraser,
  Filter,
  FolderKanban,
  ListChecks,
  Loader2,
  Star,
} from "lucide-react";
import DropdownMenu from "../ui/DropdownMenu";
import SearchField from "../ui/SearchField";
import { CLIPBOARD_DENSITY_OPTIONS, type ClipboardDensity } from "../../lib/clipboardDensity";
import type { ClipboardFilters, ClipboardSort } from "../../store/useClipboardStore";
import type { ProjectContextValue } from "../../workbench/ProjectContext";
import { SORT_OPTIONS } from "./ClipboardWorkspace.filterOptions";

export interface ClipboardWorkspaceToolbarProps {
  isDrawer: boolean;
  searchText: string;
  onSearchTextChange: (value: string) => void;
  searchRef: React.RefObject<HTMLInputElement | null>;
  projectCtx: ProjectContextValue | null;
  activeProjectId: string | null;
  projectScope: "all" | "project" | "unlinked";
  section: "items" | "groups";
  sortMode: ClipboardSort;
  filters: ClipboardFilters;
  density: ClipboardDensity;
  filtersOpen: boolean;
  batchMode: boolean;
  selectedCount: number;
  busy: string | null;
  onSetFilters: (patch: Partial<ClipboardFilters>) => void;
  onSetDensity: (value: ClipboardDensity) => void;
  onToggleFiltersOpen: () => void;
  onToggleBatchMode: () => void;
  onAddSelectedToTray: () => void;
  onGoSettings: () => void;
}

export default function ClipboardWorkspaceToolbar({
  isDrawer,
  searchText,
  onSearchTextChange,
  searchRef,
  projectCtx,
  activeProjectId,
  projectScope,
  section,
  sortMode,
  filters,
  density,
  filtersOpen,
  batchMode,
  selectedCount,
  busy,
  onSetFilters,
  onSetDensity,
  onToggleFiltersOpen,
  onToggleBatchMode,
  onAddSelectedToTray,
  onGoSettings,
}: ClipboardWorkspaceToolbarProps) {
  return (
    <div className="clip-toolbar">
      {/* 搜索 + 排序 + 筛选导航属于同一组「查找」操作；窄窗整组换行，
          搜索框仍拿到该行的最大可用宽度。 */}
      <div className="clip-toolbar-query">
        <SearchField
          className="clip-search"
          size="compact"
          inputRef={searchRef}
          value={searchText}
          onChange={onSearchTextChange}
          placeholder="搜索文字、来源应用、文件名…"
          ariaLabel="搜索剪贴板历史"
          clearLabel="清除搜索"
        />
        {/* 项目关联范围：只切列表范围，不改变顶栏项目选择，也不删除内容。 */}
        {!isDrawer && projectCtx && (
          <DropdownMenu
            menuLabel="项目筛选范围"
            menuMinWidth={220}
            placement="bottom-start"
            items={[
              {
                key: "all",
                label: "全部内容",
                description: "不按项目关联筛选",
                radio: true,
                checked: projectScope === "all",
                onSelect: () => onSetFilters({ projectId: undefined, projectUnlinked: false }),
              },
              {
                key: "project",
                label: activeProjectId
                  ? `当前项目 · ${projectCtx.selectedProject?.name ?? ""}`
                  : "当前项目",
                description: activeProjectId
                  ? "只看关联该项目（含所属分组关联）的内容"
                  : "尚未选择项目，先在顶栏选择项目",
                radio: true,
                checked: projectScope === "project",
                disabled: !activeProjectId,
                onSelect: () => {
                  if (!activeProjectId) return;
                  onSetFilters({ projectId: activeProjectId, projectUnlinked: false });
                },
              },
              {
                key: "unlinked",
                label: "未关联项目",
                description: "只看没有关联任何项目的内容",
                radio: true,
                checked: projectScope === "unlinked",
                onSelect: () => onSetFilters({ projectId: undefined, projectUnlinked: true }),
              },
            ]}
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className={`btn sm clip-project-filter-btn ${expanded ? "is-open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={expanded}
                data-tip="按项目关联范围筛选；不改变当前项目选择，也不删除任何内容"
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <FolderKanban size={12} aria-hidden="true" />
                {projectScope === "project"
                  ? "当前项目"
                  : projectScope === "unlinked"
                    ? "未关联项目"
                    : "全部内容"}
              </button>
            )}
          />
        )}
        {section === "items" && (
          <DropdownMenu
            menuLabel="剪贴板排序"
            menuMinWidth={190}
            placement="bottom-start"
            items={SORT_OPTIONS.map((option) => ({
              key: option.id,
              label: option.label,
              description: option.hint,
              radio: true,
              checked: sortMode === option.id,
              onSelect: () => onSetFilters({ sort: option.id }),
            }))}
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className={`btn sm clip-sort-btn ${expanded ? "is-open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={expanded}
                data-tip="切换「最近记录 / 使用最多」；置顶条目始终优先"
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <ArrowUpDown size={12} aria-hidden="true" />
                {sortMode === "most_used" ? "使用最多" : "最近记录"}
              </button>
            )}
          />
        )}
        {isDrawer && (
          // 抽屉没有左侧导航，收藏筛选只能留在工具条；页面态由导航区承担，
          // 不再出现「顶部一个星标 + 侧栏一个仅看收藏」的重复入口。
          <button
            className={`icon-btn sm ${filters.favorite ? "active" : ""}`}
            data-tip={filters.favorite ? "显示全部" : "只看收藏"}
            aria-label={filters.favorite ? "显示全部条目" : "只看收藏"}
            aria-pressed={filters.favorite}
            onClick={() => onSetFilters({ favorite: !filters.favorite })}
          >
            <Star size={13} />
          </button>
        )}
        {!isDrawer && (
          <button
            type="button"
            className={`icon-btn sm ${filtersOpen ? "active" : ""}`}
            data-tip={filtersOpen ? "收起筛选导航，把宽度让给内容" : "展开筛选导航"}
            aria-label={filtersOpen ? "收起筛选导航" : "展开筛选导航"}
            aria-pressed={filtersOpen}
            aria-controls="clipboard-filter-pane"
            onClick={onToggleFiltersOpen}
          >
            <Filter size={13} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="clip-toolbar-tools">
        {!isDrawer && (
          <div className="clip-toolbar-group">
            <div className="clip-density-switch" role="group" aria-label="视图密度">
              {CLIPBOARD_DENSITY_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`clip-density-btn ${density === option.value ? "active" : ""}`}
                  aria-pressed={density === option.value}
                  data-tip={option.hint}
                  onClick={() => onSetDensity(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {!isDrawer && <span className="clip-toolbar-divider" aria-hidden="true" />}
        <div className="clip-toolbar-group clip-toolbar-manage">
          <button
            className={`btn sm ${batchMode ? "primary" : ""}`}
            aria-pressed={batchMode}
            aria-label={batchMode ? "退出批量管理" : "进入批量管理"}
            data-tip="显式勾选、全选当前页并批量复制/分组/删除"
            onClick={onToggleBatchMode}
          >
            <ListChecks size={13} aria-hidden="true" /> 批量
          </button>
          <button
            className="btn sm"
            disabled={selectedCount === 0 || busy !== null}
            onClick={onAddSelectedToTray}
            data-tip="把选中的剪贴板内容加入全局工作篮，随后可批量发送到文件工作区"
          >
            {busy === "tray" ? <Loader2 size={13} className="spin" /> : <Archive size={13} aria-hidden="true" />} 加入工作篮
          </button>
          <button
            className="btn sm"
            onClick={onGoSettings}
            data-tip="在设置中调整保留天数、数量上限、排除应用；立即清理"
          >
            <Eraser size={13} aria-hidden="true" /> 清理规则
          </button>
        </div>
      </div>
    </div>
  );
}
