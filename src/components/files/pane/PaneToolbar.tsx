import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ClipboardCopy,
  Eye,
  EyeOff,
  Filter,
  History,
  LayoutGrid,
  List as ListIcon,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import type { ReactNode, RefObject } from "react";
import DropdownMenu from "../../ui/DropdownMenu";
import PaneDensityMenu from "./PaneDensityMenu";
import PaneMoreMenu from "./PaneMoreMenu";
import PaneNarrowMenu from "./PaneNarrowMenu";
import PaneSortMenu from "./PaneSortMenu";
import Spinner from "../../ui/Spinner";
import { useLocale } from "../../../hooks/useLocale";
import {
  useFilesWorkspaceStore,
  type FileFilter,
  type FolderTab,
} from "../../../store/useFilesWorkspaceStore";
import { basename, samePath } from "../../../lib/filesWorkspace/pathUtils";
import { clearRecentDirs } from "../../../services/filesWorkspace/homeDirs";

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
                onSelect: () => void clearRecentDirs(),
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
            <PaneDensityMenu paneId={paneId} tab={tab} />
            <PaneSortMenu paneId={paneId} tab={tab} />
            <PaneNarrowMenu paneId={paneId} tab={tab} />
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
        <PaneMoreMenu
          paneId={paneId}
          tab={tab}
          maximized={maximized}
          totalPanes={totalPanes}
          onClosePane={onClosePane}
          onBrowseFolder={onBrowseFolder}
          onCreateTemplate={onCreateTemplate}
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
