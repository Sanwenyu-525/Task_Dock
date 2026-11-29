//! 从 ClipboardWorkspace 拆出：页面/抽屉共用的主体编排布局。
//!
//! 职责：把页头、工具条、侧栏、主列表/详情子视图、本地右栏宿主、右栏预览、
//! 选择操作条与底部状态条按原有顺序拼装；本组件不持有业务状态、不自行发起 IPC，
//! 所有数据与动作由父组件（ClipboardWorkspace）经 props 注入。
//! DOM 结构、元素顺序、class 名、aria-label/data-tip 与原实现保持一致。

import type { RefObject } from "react";
import WorkspaceSplit from "../../workbench/WorkspaceSplit";
import type {
  ClipboardGroup,
  ClipboardItem,
  ClipboardSourceOption,
  ClipboardStatus,
  ClipboardView,
} from "../../lib/bridge";
import type { ClipSourceInfo } from "../../lib/clipboardUi";
import type { ClipboardDensity } from "../../lib/clipboardDensity";
import type { ClipboardFilters, ClipboardSort } from "../../store/useClipboardStore";
import type { ProjectContextValue } from "../../workbench/ProjectContext";
import type { TabStripPillProps } from "../ui/useTabStrip";
import ClipboardGroupDetail from "./ClipboardGroupDetail";
import ClipboardItemDetail from "./ClipboardItemDetail";
import CopySwitchPanel from "./CopySwitchPanel";
import PastePanel from "./PastePanel";
import type { AskConfirm, ClipboardDetail, LinkTask } from "./types";
import ClipboardWorkspaceHeader from "./ClipboardWorkspace.Header";
import ClipboardWorkspaceToolbar from "./ClipboardWorkspace.Toolbar";
import ClipboardWorkspaceSidebar from "./ClipboardWorkspace.Sidebar";
import ClipboardWorkspaceItemList from "./ClipboardWorkspace.ItemList";
import ClipboardWorkspaceRailDetail from "./ClipboardWorkspace.RailDetail";
import ClipboardWorkspaceSelectBars from "./ClipboardWorkspace.SelectBars";
import ClipboardWorkspaceFooter from "./ClipboardWorkspace.Footer";

export interface ClipboardWorkspaceLayoutProps {
  // 形态与关联
  isDrawer: boolean;
  linkTask: LinkTask;
  onClose: () => void;
  // 监听状态派生
  statusTone: string;
  statusLabel: string;
  statusError: string | null;
  configError: ClipboardStatus["configError"];
  unauthorized: boolean;
  consentBanner: string | null;
  legacyPaused: boolean;
  paused: boolean;
  enabled: boolean;
  pauseBusy: boolean;
  onTogglePause: () => void;
  onOpenConsent: () => void;
  onGoSettings: () => void;
  onRetryStatus: () => void;
  // 工具条 / 筛选
  searchText: string;
  onSearchTextChange: (value: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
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
  // 侧栏
  sideTabsRef: RefObject<HTMLDivElement | null>;
  sideTabsPill: TabStripPillProps;
  totalItems: number;
  groupCount: number;
  itemCount: number;
  sourceOptions: ClipboardSourceOption[];
  advancedFiltersOpen: boolean;
  advancedFilterCount: number;
  canResetFilters: boolean;
  onSetSection: (section: "items" | "groups") => void;
  onClearSelection: () => void;
  onToggleAdvanced: () => void;
  onResetFilters: () => void;
  // 详情子视图
  detail: ClipboardDetail | null;
  askConfirm: AskConfirm;
  onDetailBack: () => void;
  onDetailChanged: () => void;
  onSearchHistory: (query: string) => void;
  // 列表
  view: ClipboardView | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  filterActive: boolean;
  exiting: Record<string, unknown>;
  pendingIds: string[];
  previewId: string | null;
  canPreview: boolean;
  listRef: RefObject<HTMLDivElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  onReload: () => void;
  onLoadMore: () => void;
  onToggleItemSelection: (id: string) => void;
  onToggleGroupSelection: (id: string) => void;
  onCopyItem: (item: ClipboardItem) => void;
  onCopyGroup: (group: ClipboardGroup, mode: "rich" | "files") => void;
  onToggleItem: (item: ClipboardItem, flag: "favorite" | "pinned") => void;
  onToggleGroup: (group: ClipboardGroup, flag: "favorite" | "pinned") => void;
  onOpenUrlItem: (item: ClipboardItem) => void;
  onOpenItemDetail: (item: ClipboardItem) => void;
  onOpenGroupDetail: (group: ClipboardGroup) => void;
  onOpenGroupPaste: (group: ClipboardGroup) => void;
  onCopySwitch: (item: ClipboardItem) => void;
  onPreviewItem: (item: ClipboardItem) => void;
  onDeleteItem: (item: ClipboardItem) => void;
  onDeleteGroup: (group: ClipboardGroup) => void;
  onLinkItem: (id: string) => void;
  onLinkGroup: (id: string) => void;
  onOpenSingleImage: (item: ClipboardItem) => void;
  onOpenGroupImage: (group: ClipboardGroup, item: ClipboardItem) => void;
  // 本地右栏宿主
  hasRailHost: boolean;
  localRailWide: boolean;
  railItem: ClipboardItem | null;
  onLocalRailHost: (el: HTMLElement | null) => void;
  // 右栏预览
  railSource: ClipSourceInfo | null;
  railText: string;
  pageDetailHost: HTMLElement | null;
  onClosePreview: () => void;
  onOpenDetail: () => void;
  onOpenImage: () => void;
  onCopyRail: () => void;
  onOpenUrlRail: () => void;
  onRevealFile: (path: string) => void;
  // 选择操作条
  selectedItems: string[];
  selectedGroups: string[];
  viewItems: ClipboardItem[];
  selectedHasFiles: boolean;
  groupName: string;
  mergeName: string;
  onSetBatchMode: (on: boolean) => void;
  onCopySelectedItems: (mode: "rich" | "files") => void;
  onOpenPasteItems: () => void;
  onGroupNameChange: (value: string) => void;
  onCreateGroup: () => void;
  onDeleteSelectedItems: () => void;
  onMergeGroups: () => void;
  onMergeNameChange: (value: string) => void;
  // 底部状态条
  stats: ClipboardView["stats"] | undefined;
  historyCount: number;
  onClearHistory: () => void;
}

export default function ClipboardWorkspaceLayout(props: ClipboardWorkspaceLayoutProps) {
  const {
    isDrawer,
    linkTask,
    onClose,
    statusTone,
    statusLabel,
    statusError,
    configError,
    unauthorized,
    consentBanner,
    legacyPaused,
    paused,
    enabled,
    pauseBusy,
    onTogglePause,
    onOpenConsent,
    onGoSettings,
    onRetryStatus,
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
    sideTabsRef,
    sideTabsPill,
    totalItems,
    groupCount,
    itemCount,
    sourceOptions,
    advancedFiltersOpen,
    advancedFilterCount,
    canResetFilters,
    onSetSection,
    onClearSelection,
    onToggleAdvanced,
    onResetFilters,
    detail,
    askConfirm,
    onDetailBack,
    onDetailChanged,
    onSearchHistory,
    view,
    loading,
    loadingMore,
    error,
    filterActive,
    exiting,
    pendingIds,
    previewId,
    canPreview,
    listRef,
    scrollRef,
    onScroll,
    onReload,
    onLoadMore,
    onToggleItemSelection,
    onToggleGroupSelection,
    onCopyItem,
    onCopyGroup,
    onToggleItem,
    onToggleGroup,
    onOpenUrlItem,
    onOpenItemDetail,
    onOpenGroupDetail,
    onOpenGroupPaste,
    onCopySwitch,
    onPreviewItem,
    onDeleteItem,
    onDeleteGroup,
    onLinkItem,
    onLinkGroup,
    onOpenSingleImage,
    onOpenGroupImage,
    hasRailHost,
    localRailWide,
    railItem,
    onLocalRailHost,
    railSource,
    railText,
    pageDetailHost,
    onClosePreview,
    onOpenDetail,
    onOpenImage,
    onCopyRail,
    onOpenUrlRail,
    onRevealFile,
    selectedItems,
    selectedGroups,
    viewItems,
    selectedHasFiles,
    groupName,
    mergeName,
    onSetBatchMode,
    onCopySelectedItems,
    onOpenPasteItems,
    onGroupNameChange,
    onCreateGroup,
    onDeleteSelectedItems,
    onMergeGroups,
    onMergeNameChange,
    stats,
    historyCount,
    onClearHistory,
  } = props;

  return (
    <>
      <ClipboardWorkspaceHeader
        isDrawer={isDrawer}
        canPreview={canPreview}
        statusTone={statusTone}
        statusLabel={statusLabel}
        statusError={statusError}
        configError={configError}
        unauthorized={unauthorized}
        consentBanner={consentBanner}
        legacyPaused={legacyPaused}
        linkTask={linkTask}
        paused={paused}
        enabled={enabled}
        pauseBusy={pauseBusy}
        onTogglePause={onTogglePause}
        onOpenConsent={onOpenConsent}
        onGoSettings={onGoSettings}
        onClose={onClose}
        onRetryStatus={onRetryStatus}
      />

      {!detail && (
        <ClipboardWorkspaceToolbar
          isDrawer={isDrawer}
          searchText={searchText}
          onSearchTextChange={onSearchTextChange}
          searchRef={searchRef}
          projectCtx={projectCtx}
          activeProjectId={activeProjectId}
          projectScope={projectScope}
          section={section}
          sortMode={sortMode}
          filters={filters}
          density={density}
          filtersOpen={filtersOpen}
          batchMode={batchMode}
          selectedCount={selectedCount}
          busy={busy}
          onSetFilters={onSetFilters}
          onSetDensity={onSetDensity}
          onToggleFiltersOpen={onToggleFiltersOpen}
          onToggleBatchMode={onToggleBatchMode}
          onAddSelectedToTray={onAddSelectedToTray}
          onGoSettings={onGoSettings}
        />
      )}

      <div className="clip-page-main">
        <WorkspaceSplit
          id="clipboard"
          sidebarLabel="剪贴板导航"
          sidebar={
            !detail && !isDrawer && filtersOpen ? (
              <ClipboardWorkspaceSidebar
                sideTabsRef={sideTabsRef}
                sideTabsPill={sideTabsPill}
                section={section}
                totalItems={totalItems}
                groupCount={groupCount}
                itemCount={itemCount}
                filters={filters}
                sourceOptions={sourceOptions}
                advancedFiltersOpen={advancedFiltersOpen}
                advancedFilterCount={advancedFilterCount}
                canResetFilters={canResetFilters}
                onSetFilters={onSetFilters}
                onSetSection={onSetSection}
                onClearSelection={onClearSelection}
                onToggleAdvanced={onToggleAdvanced}
                onResetFilters={onResetFilters}
              />
            ) : null
          }
        >
          <div className="clip-body" ref={scrollRef} onScroll={onScroll}>
            {detail?.kind === "item" ? (
              <ClipboardItemDetail
                itemId={detail.id}
                linkTask={linkTask}
                askConfirm={askConfirm}
                onBack={onDetailBack}
                onChanged={onDetailChanged}
                onSearchHistory={onSearchHistory}
              />
            ) : detail?.kind === "group" ? (
              <ClipboardGroupDetail
                groupId={detail.id}
                linkTask={linkTask}
                askConfirm={askConfirm}
                onBack={onDetailBack}
                onChanged={onDetailChanged}
              />
            ) : detail?.kind === "paste" ? (
              <PastePanel groupId={detail.id} groupName={detail.name} onBack={onDetailBack} />
            ) : detail?.kind === "paste-items" ? (
              <PastePanel itemIds={detail.ids} onBack={onDetailBack} />
            ) : detail?.kind === "copy-switch" ? (
              <CopySwitchPanel item={detail.item} onBack={onDetailBack} />
            ) : (
              <ClipboardWorkspaceItemList
                isDrawer={isDrawer}
                section={section}
                view={view}
                loading={loading}
                loadingMore={loadingMore}
                error={error}
                density={density}
                filterActive={filterActive}
                configError={configError}
                enabled={enabled}
                paused={paused}
                selectedItems={selectedItems}
                selectedGroups={selectedGroups}
                exiting={exiting}
                pendingIds={pendingIds}
                previewId={previewId}
                canPreview={canPreview}
                linkTask={linkTask}
                listRef={listRef}
                onReload={onReload}
                onLoadMore={onLoadMore}
                onToggleItemSelection={onToggleItemSelection}
                onToggleGroupSelection={onToggleGroupSelection}
                onCopyItem={onCopyItem}
                onCopyGroup={onCopyGroup}
                onToggleItem={onToggleItem}
                onToggleGroup={onToggleGroup}
                onOpenUrlItem={onOpenUrlItem}
                onOpenItemDetail={onOpenItemDetail}
                onOpenGroupDetail={onOpenGroupDetail}
                onOpenGroupPaste={onOpenGroupPaste}
                onCopySwitch={onCopySwitch}
                onPreviewItem={onPreviewItem}
                onDeleteItem={onDeleteItem}
                onDeleteGroup={onDeleteGroup}
                onLinkItem={onLinkItem}
                onLinkGroup={onLinkGroup}
                onOpenSingleImage={onOpenSingleImage}
                onOpenGroupImage={onOpenGroupImage}
              />
            )}
          </div>
        </WorkspaceSplit>
        {!isDrawer && !hasRailHost && localRailWide && !detail && railItem && (
          <aside className="wb-context clip-local-rail" ref={onLocalRailHost} aria-label="所选内容预览" />
        )}
      </div>

      {/* 右栏：所选内容预览。中央列表始终保留；完整详情仍由「详情」按钮进入，
          不改变原有详情页的编辑/跳转能力。
          2026-11-16：64px 缩略图改为 640px 预览规格 + 完整正文 + 文件清单，
          右栏本身可滚动（wb-context），长内容不撑破窗口。 */}
      {!detail && railItem && pageDetailHost && (
        <ClipboardWorkspaceRailDetail
          host={pageDetailHost}
          railItem={railItem}
          railSource={railSource}
          railText={railText}
          onClosePreview={onClosePreview}
          onOpenDetail={onOpenDetail}
          onOpenImage={onOpenImage}
          onCopy={onCopyRail}
          onOpenUrl={onOpenUrlRail}
          onRevealFile={onRevealFile}
        />
      )}

      <ClipboardWorkspaceSelectBars
        section={section}
        detailOpen={!!detail}
        batchMode={batchMode}
        selectedItems={selectedItems}
        selectedGroups={selectedGroups}
        viewItems={viewItems}
        busy={busy}
        selectedHasFiles={selectedHasFiles}
        groupName={groupName}
        mergeName={mergeName}
        onToggleItemSelection={onToggleItemSelection}
        onClearSelection={onClearSelection}
        onSetBatchMode={onSetBatchMode}
        onCopySelectedItems={onCopySelectedItems}
        onOpenPasteItems={onOpenPasteItems}
        onGroupNameChange={onGroupNameChange}
        onCreateGroup={onCreateGroup}
        onDeleteSelectedItems={onDeleteSelectedItems}
        onMergeGroups={onMergeGroups}
        onMergeNameChange={onMergeNameChange}
      />

      <ClipboardWorkspaceFooter
        statusTone={statusTone}
        statusLabel={statusLabel}
        stats={stats}
        historyCount={historyCount}
        busy={busy}
        loading={loading}
        onClearHistory={onClearHistory}
        onGoSettings={onGoSettings}
      />
    </>
  );
}
