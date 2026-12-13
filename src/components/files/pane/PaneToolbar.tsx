import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ClipboardCopy,
  Eye,
  EyeOff,
  Filter,
  FolderOpen,
  FolderPlus,
  History,
  LayoutGrid,
  List as ListIcon,
  MoreHorizontal,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { ReactNode, RefObject } from "react";
import DropdownMenu from "../../ui/DropdownMenu";
import Spinner from "../../ui/Spinner";
import { useLocale } from "../../../hooks/useLocale";
import {
  useFilesWorkspaceStore,
  type FileFilter,
  type FolderTab,
} from "../../../store/useFilesWorkspaceStore";
import { FW_EVENT } from "../../../lib/filesWorkspace/events";
import { basename, samePath } from "../../../lib/filesWorkspace/pathUtils";

type TemplateKind = "folder" | "text" | "markdown";

type PaneToolbarProps = {
  paneId: string;
  tab: FolderTab;
  dirPath: string;
  /** 地址栏由调用方渲染后嵌入，避免工具栏重复声明路径编辑的全部 props。 */
  addressBar: ReactNode;
  canBack: boolean;
  canForward: boolean;
  canUp: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  recentDirs: string[];
  onOpenRecentDir: (path: string) => void;
  filterOpen: boolean;
  onToggleFilter: () => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onCopyPath: () => void;
  maximized: boolean;
  totalPanes: number;
  onClosePane: () => void;
  onBrowseFolder: () => void;
  onCreateTemplate: (kind: TemplateKind) => void;
};

/**
 * 窗格导航工具栏：后退/前进/上级/刷新、地址栏插槽、复制路径、路径历史、
 * 筛选开关、搜索框、视图与排序（含窄窗格合并入口）、隐藏文件开关与更多菜单。
 * 标签状态一律经 store patchTab 写回，组件本身不持有目录数据。
 */
export default function PaneToolbar({
  paneId,
  tab,
  dirPath,
  addressBar,
  canBack,
  canForward,
  canUp,
  refreshing,
  onRefresh,
  recentDirs,
  onOpenRecentDir,
  filterOpen,
  onToggleFilter,
  searchInputRef,
  onCopyPath,
  maximized,
  totalPanes,
  onClosePane,
  onBrowseFolder,
  onCreateTemplate,
}: PaneToolbarProps) {
  const { t } = useLocale();
  const store = useFilesWorkspaceStore;

  return (
    <>
      <div className="fw-pane-toolbar">
        <div className="fw-navbtns">
          <button type="button" className="fw-icon-btn" aria-label={t("fw.pane.back")} disabled={!canBack} onClick={() => store.getState().navigate(paneId, "back")}>
            <ArrowLeft size={14} aria-hidden="true" />
          </button>
          <button type="button" className="fw-icon-btn" aria-label={t("fw.pane.forward")} disabled={!canForward} onClick={() => store.getState().navigate(paneId, "forward")}>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
          <button type="button" className="fw-icon-btn" aria-label={t("fw.pane.up")} disabled={!canUp} onClick={() => store.getState().navigate(paneId, "up")}>
            <ArrowUp size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="fw-icon-btn fw-refresh-btn"
            aria-label={t("fw.pane.refresh")}
            aria-busy={refreshing}
            data-tip={refreshing ? t("fw.refresh.refreshing") : t("fw.pane.refresh")}
            onClick={onRefresh}
          >
            {refreshing ? <Spinner size={13} /> : <RotateCcw size={13} aria-hidden="true" />}
          </button>
        </div>

        {addressBar}

        <button
          type="button"
          className="fw-icon-btn"
          aria-label={t("fw.menu.copyCurrentPath")}
          data-tip={t("fw.menu.copyCurrentPath")}
          onClick={onCopyPath}
        >
          <ClipboardCopy size={13} aria-hidden="true" />
        </button>

        {/* 路径历史：地址栏最近跳转过的目录；与导航后退历史（FolderTab.history）不同，
            这里记录的是用户实际访问过的路径，可一键回到。 */}
        {recentDirs.length > 0 && (
          <DropdownMenu
            menuLabel={t("fw.pane.recentDirs")}
            placement="bottom-start"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="fw-icon-btn fw-history-trigger"
                aria-haspopup="menu"
                aria-expanded={expanded}
                aria-label={t("fw.pane.recentDirs")}
                data-tip={t("fw.pane.recentDirs")}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <History size={13} aria-hidden="true" />
              </button>
            )}
            items={[
              ...recentDirs
                .filter((path) => !samePath(path, dirPath))
                .map((path) => ({
                  key: path,
                  label: basename(path) || path,
                  description: path,
                  onSelect: () => onOpenRecentDir(path),
                })),
              { key: "sep-history", separator: true },
              {
                key: "clear-history",
                label: t("common.clear"),
                danger: true,
                onSelect: () => store.getState().clearRecentDirs(),
              },
            ]}
          />
        )}

        <button
          type="button"
          className={`fw-icon-btn fw-filter-trigger${(tab.filter ?? "all") !== "all" ? " is-on" : ""}`}
          aria-label={t("fw.filter.toggle")}
          aria-expanded={filterOpen}
          data-tip={t("fw.filter.toggle")}
          onClick={onToggleFilter}
        >
          <Filter size={13} aria-hidden="true" />
        </button>

        <div className="fw-searchbox">
          <Search size={12} aria-hidden="true" />
          <input
            ref={searchInputRef}
            value={tab.search}
            placeholder={t("fw.pane.searchTip")}
            aria-label={t("fw.pane.searchAria")}
            onChange={(e) => store.getState().patchTab(paneId, tab.tabId, { search: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape" && tab.search) {
                e.stopPropagation();
                store.getState().patchTab(paneId, tab.tabId, { search: "" });
              }
            }}
          />
          {tab.search && (
            <button
              type="button"
              className="fw-icon-btn"
              aria-label={t("common.clear")}
              onClick={() => store.getState().patchTab(paneId, tab.tabId, { search: "" })}
            >
              <X size={11} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="fw-view-switch" role="group" aria-label={t("fw.pane.viewMenu")}>
          <button
            type="button"
            className={`fw-view-switch-btn${tab.viewMode === "list" ? " is-active" : ""}`}
            aria-label={t("fw.pane.listView")}
            aria-pressed={tab.viewMode === "list"}
            data-tip={t("fw.pane.listView")}
            onClick={() => store.getState().patchTab(paneId, tab.tabId, { viewMode: "list" })}
          >
            <ListIcon size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`fw-view-switch-btn${tab.viewMode === "grid" ? " is-active" : ""}`}
            aria-label={t("fw.pane.gridView")}
            aria-pressed={tab.viewMode === "grid"}
            data-tip={t("fw.pane.gridView")}
            onClick={() => store.getState().patchTab(paneId, tab.tabId, { viewMode: "grid" })}
          >
            <LayoutGrid size={14} aria-hidden="true" />
          </button>
        </div>
        {tab.viewMode === "grid" && (
          <>
            <DropdownMenu
              menuLabel={t("fw.pane.gridDensity")}
              placement="bottom-end"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="fw-icon-btn fw-view-options-trigger"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("fw.pane.gridDensity")}
                  data-tip={t("fw.pane.gridDensity")}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <LayoutGrid size={13} aria-hidden="true" />
                  <ChevronDown size={10} aria-hidden="true" />
                </button>
              )}
              items={[
                {
                  key: "density-small",
                  label: t("fw.pane.viewGridSmall"),
                  description: t("fw.pane.viewGridSmallHint"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "small",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "small" }),
                },
                {
                  key: "density-medium",
                  label: t("fw.pane.viewGridMedium"),
                  description: t("fw.pane.viewGridMediumHint"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "medium",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "medium" }),
                },
                {
                  key: "density-large",
                  label: t("fw.pane.viewGridLarge"),
                  description: t("fw.pane.viewGridLargeHint"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "large",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "large" }),
                },
              ]}
            />
            <DropdownMenu
              menuLabel={t("fw.sort.menu")}
              placement="bottom-end"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="fw-icon-btn fw-sort-trigger"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("fw.sort.menu")}
                  data-tip={t("fw.sort.menu")}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <ArrowUpDown size={13} aria-hidden="true" />
                  <ChevronDown size={10} aria-hidden="true" />
                </button>
              )}
              items={[
                { key: "name", label: t("fw.sort.name"), radio: true, checked: tab.sortField === "name", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "name" }) },
                { key: "modified", label: t("fw.sort.modified"), radio: true, checked: tab.sortField === "modified", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "modified" }) },
                { key: "type", label: t("fw.sort.type"), radio: true, checked: tab.sortField === "type", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "type" }) },
                { key: "size", label: t("fw.sort.size"), radio: true, checked: tab.sortField === "size", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "size" }) },
                { key: "asc", label: t("fw.sort.asc"), radio: true, checked: tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: true }) },
                { key: "desc", label: t("fw.sort.desc"), radio: true, checked: !tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: false }) },
              ]}
            />
            {/* 窄窗格把两个低频菜单收进一个入口；宽窗格由 CSS 隐藏，不重复占据工具栏。 */}
            <DropdownMenu
              menuLabel={t("fw.pane.viewOptions")}
              placement="bottom-end"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="fw-icon-btn fw-narrow-view-trigger"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("fw.pane.viewOptions")}
                  data-tip={t("fw.pane.viewOptions")}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <SlidersHorizontal size={13} aria-hidden="true" />
                </button>
              )}
              items={[
                {
                  key: "narrow-density-small",
                  label: t("fw.pane.viewGridSmall"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "small",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "small" }),
                },
                {
                  key: "narrow-density-medium",
                  label: t("fw.pane.viewGridMedium"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "medium",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "medium" }),
                },
                {
                  key: "narrow-density-large",
                  label: t("fw.pane.viewGridLarge"),
                  radio: true,
                  checked: (tab.gridSize ?? "medium") === "large",
                  onSelect: () => store.getState().patchTab(paneId, tab.tabId, { gridSize: "large" }),
                },
                { key: "narrow-sep", separator: true },
                { key: "narrow-sort-name", label: t("fw.sort.name"), radio: true, checked: tab.sortField === "name", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "name" }) },
                { key: "narrow-sort-modified", label: t("fw.sort.modified"), radio: true, checked: tab.sortField === "modified", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "modified" }) },
                { key: "narrow-sort-type", label: t("fw.sort.type"), radio: true, checked: tab.sortField === "type", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "type" }) },
                { key: "narrow-sort-size", label: t("fw.sort.size"), radio: true, checked: tab.sortField === "size", onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortField: "size" }) },
                { key: "narrow-sort-asc", label: t("fw.sort.asc"), radio: true, checked: tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: true }) },
                { key: "narrow-sort-desc", label: t("fw.sort.desc"), radio: true, checked: !tab.sortAsc, onSelect: () => store.getState().patchTab(paneId, tab.tabId, { sortAsc: false }) },
              ]}
            />
          </>
        )}
        <button
          type="button"
          className={`fw-icon-btn fw-hidden-toggle${tab.showHidden ? " is-on" : ""}`}
          aria-label={t("fw.pane.hiddenToggle")}
          aria-pressed={tab.showHidden}
          data-tip={t("fw.pane.hiddenToggle")}
          onClick={() => store.getState().patchTab(paneId, tab.tabId, { showHidden: !tab.showHidden })}
        >
          {tab.showHidden ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
        </button>
        <DropdownMenu
          menuLabel={t("fw.pane.more")}
          placement="bottom-end"
          trigger={({ ref, expanded, onClick, onKeyDown }) => (
            <button
              ref={ref}
              type="button"
              className="fw-icon-btn"
              aria-haspopup="menu"
              aria-expanded={expanded}
              aria-label={t("fw.pane.more")}
              onClick={onClick}
              onKeyDown={onKeyDown}
            >
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>
          )}
          items={[
            {
              key: "browseFolder",
              label: t("fw.pane.browseFolder"),
              icon: <FolderOpen size={13} />,
              onSelect: onBrowseFolder,
            },
            {
              key: "openFolder",
              label: t("fw.pane.openFolderMore"),
              icon: <FolderPlus size={13} />,
              onSelect: () => window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: paneId })),
            },
            { key: "newDir", label: t("fw.menu.newFolder"), onSelect: () => onCreateTemplate("folder") },
            { key: "newFile", label: t("fw.menu.newText"), onSelect: () => onCreateTemplate("text") },
            { key: "newMarkdown", label: t("fw.menu.newMarkdown"), onSelect: () => onCreateTemplate("markdown") },
            { key: "sep1", separator: true },
            { key: "dupTab", label: t("fw.tab.duplicate"), onSelect: () => store.getState().duplicateTabInPane(paneId, tab.tabId) },
            { key: "closeTab", label: t("fw.tab.closeCurrent"), onSelect: () => store.getState().closeTab(paneId, tab.tabId) },
            { key: "sep2", separator: true },
            { key: "splitLeft", label: t("fw.pane.splitLeft"), onSelect: () => store.getState().splitPane(paneId, "horizontal", null, "before") },
            { key: "splitH", label: t("fw.pane.splitRight"), onSelect: () => store.getState().splitPane(paneId, "horizontal") },
            { key: "splitUp", label: t("fw.pane.splitUp"), onSelect: () => store.getState().splitPane(paneId, "vertical", null, "before") },
            { key: "splitV", label: t("fw.pane.splitDown"), onSelect: () => store.getState().splitPane(paneId, "vertical") },
            { key: "swap", label: t("fw.pane.swap"), onSelect: () => store.getState().swapPane(paneId) },
            { key: "maximize", label: maximized ? t("fw.layout.restoreMax") : t("fw.layout.maximize"), onSelect: () => store.getState().toggleMaximize(paneId), disabled: totalPanes <= 1 },
            { key: "sep3", separator: true },
            { key: "closePane", label: t("fw.pane.closeRegion"), disabled: totalPanes <= 1, onSelect: onClosePane },
          ]}
        />
      </div>

      {filterOpen && (
        <div className="fw-filter-bar" role="toolbar" aria-label={t("fw.filter.aria")}>
          {(["all", "folder", "image", "video", "audio", "doc", "sheet", "slide", "code", "archive", "large", "recent"] as FileFilter[]).map(
            (filter) => (
              <button
                key={filter}
                type="button"
                className={`fw-filter-chip${(tab.filter ?? "all") === filter ? " is-active" : ""}`}
                onClick={() => store.getState().patchTab(paneId, tab.tabId, { filter })}
              >
                {t(`fw.filter.${filter}`)}
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}
