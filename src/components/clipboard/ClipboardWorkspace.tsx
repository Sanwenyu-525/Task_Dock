//! 智能剪贴板工作区：**页面与抽屉共用同一份业务逻辑**。
//!
//! - `variant="page"`：完整模式左侧导航「剪贴板」页，直接占据右侧内容区；
//! - `variant="drawer"`：任务关联 / 紧凑模式下的临时抽屉，遮罩 + 侧滑面板。
//!
//! 两种形态共用同一套状态、订阅与操作逻辑（不复制第二份）：
//! - 数据加载、筛选、分页、多选由 useClipboardStore 统一持有；
//! - 后端变更监听由 store 内部**引用计数**保证全局只有一个 Tauri 监听，
//!   因此页面与抽屉同时存在时不会重复处理同一次采集事件；
//! - Escape 走全局弹层栈：确认框(dialog) → 顶层模态(modalTop，图片灯箱) →
//!   子弹层(sublayer) → 抽屉(drawer) → 主窗口。
//!
//! 拆分说明：本文件只保留状态与编排骨架（数据获取、订阅/轮询建立与取消、
//! 拖拽与滚动加载调度、选中态、对外 Props）；展示区块拆到同目录子组件
//! （Header / Toolbar / Sidebar / ItemList / RailDetail / SelectBars / Footer / Layout），
//! 灯箱状态机抽到 usePreviewLightbox，离场链抽到 useExitFlow，业务动作抽到
//! useActions，滚动锚点/FLIP 抽到 useScrollAnchors；监听状态派生、筛选常量与
//! 预览序列拼接抽到 status.ts / filterOptions.ts / preview.ts。

import { useEffect, useRef, useState } from "react";
import { clipboardStatus, type ClipboardStatus } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useClipboardStore } from "../../store/useClipboardStore";
import { useOptionalProjectContext } from "../../workbench/ProjectContext";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import { useMainUiVisible } from "../../hooks/useMainUiVisible";
import { useFocusTrap, useOverlayLayer } from "../ui/overlay";
import { ConfirmDialog } from "../ui/Dialog";
import { useTabStrip } from "../ui/useTabStrip";
import { useWorkbenchDetailHost } from "../../workbench/pageDetail";
import ImageLightbox from "./ImageLightbox";
import { ClipboardConsentDialog } from "./ClipboardConsentDialog";
import type { ClipboardDetail } from "./types";
// 页面态专属布局（网格密度 / 详情两栏）；所有规则带 .clipboard-page 前缀，抽屉态不受影响。
import "./clipboard-page.css";

import ClipboardWorkspaceLayout from "./ClipboardWorkspace.Layout";
import { deriveMonitorStatus } from "./ClipboardWorkspace.status";
import { usePreviewLightbox } from "./ClipboardWorkspace.usePreviewLightbox";
import { useExitFlow } from "./ClipboardWorkspace.useExitFlow";
import { useActions } from "./ClipboardWorkspace.useActions";
import { useScrollAnchors } from "./ClipboardWorkspace.useScrollAnchors";
import { useRailPreview } from "./ClipboardWorkspace.useRailPreview";
import { useOneShotIntents } from "./ClipboardWorkspace.useOneShotIntents";
import { useSourceOptions } from "./ClipboardWorkspace.useSourceOptions";
import { useRailHost } from "./ClipboardWorkspace.useRailHost";
import {
  advancedFilterCountOf,
  canResetFiltersOf,
  filterActiveOf,
  historyCountOf,
  listFilterKeyOf,
  projectScopeOf,
  selectedHasFilesOf,
  sortModeOf,
} from "./ClipboardWorkspace.selectors";

export interface ClipboardWorkspaceProps {
  variant: "page" | "drawer";
  /** 活跃态：false 时不加载、不订阅（面板页离开时避免后台空转） */
  active: boolean;
  /** 抽屉形态的关闭回调 */
  onClose?: () => void;
}

export default function ClipboardWorkspace({ variant, active, onClose }: ClipboardWorkspaceProps) {
  const isDrawer = variant === "drawer";
  const linkTask = useUiStore((s) => s.clipboardLinkTask);
  const closeDrawer = useUiStore((s) => s.closeClipboard);
  const bumpLink = useUiStore((s) => s.bumpClipboardLink);
  const setTab = useUiStore((s) => s.setTab);
  const showToast = useUiStore((s) => s.showToast);
  const settings = useSettingsStore((s) => s.settings);
  // 停靠期主界面 display:none + inert：页面与抽屉都不可见。活跃态 = 调用方
  // active 且主界面可见，否则暂停加载/实时订阅/弹层注册（组件保持挂载，
  // 状态不丢；恢复可见时 load effect 依赖变化自动补一次刷新）。
  const uiVisible = useMainUiVisible();
  const uiActive = active && uiVisible;

  const view = useClipboardStore((s) => s.view);
  const filters = useClipboardStore((s) => s.filters);
  const section = useClipboardStore((s) => s.section);
  // 侧栏「历史 / 分组」的选中底块走全局滑动指示条（useTabStrip），
  // 与 SectionTabs 共用同一套动画与 reduced-motion 处理。
  const { stripRef: sideTabsRef, pillProps: sideTabsPill } = useTabStrip<HTMLDivElement>(section, {
    variant: "accent",
  });
  const searchText = useClipboardStore((s) => s.searchText);
  const loading = useClipboardStore((s) => s.loading);
  const loadingMore = useClipboardStore((s) => s.loadingMore);
  const error = useClipboardStore((s) => s.error);
  const selectedItems = useClipboardStore((s) => s.selectedItems);
  const selectedGroups = useClipboardStore((s) => s.selectedGroups);
  const setFilters = useClipboardStore((s) => s.setFilters);
  /**
   * 项目上下文可能不存在（抽屉浮层不在 ProjectContextProvider 内）。这里只隐藏项目筛选，
   * 不伪造默认项目，也不把 null 当成「全部项目」（ADR-0010）。
   */
  const projectCtx = useOptionalProjectContext();
  const activeProjectId = projectCtx?.projectId ?? null;
  /** 项目筛选范围：all=不限（默认）/ project=当前项目 / unlinked=未关联项目。 */
  const projectScope = projectScopeOf(filters);
  // 顶栏切换项目后，「当前项目」范围跟着走；项目被取消选择时退回「全部」，
  // 不让列表停在一个已不存在的项目 id 上。
  useEffect(() => {
    if (!filters.projectId) return;
    if (!activeProjectId) setFilters({ projectId: undefined });
    else if (filters.projectId !== activeProjectId) setFilters({ projectId: activeProjectId });
  }, [activeProjectId, filters.projectId, setFilters]);
  const setSection = useClipboardStore((s) => s.setSection);
  const density = useClipboardStore((s) => s.density);
  const setDensity = useClipboardStore((s) => s.setDensity);
  const setSearchText = useClipboardStore((s) => s.setSearchText);
  const load = useClipboardStore((s) => s.load);
  const setFullLive = useClipboardStore((s) => s.setFullLive);
  const toggleItemSelection = useClipboardStore((s) => s.toggleItemSelection);
  const toggleGroupSelection = useClipboardStore((s) => s.toggleGroupSelection);
  const clearSelection = useClipboardStore((s) => s.clearSelection);

  const [detail, setDetailState] = useState<ClipboardDetail | null>(null);
  /** 主窗口 Tab 没有工作台外壳的右栏宿主；此时卡片主体回退到完整详情，避免「点了没反应」。 */
  const detailHost = useWorkbenchDetailHost();
  const { hasRailHost, localRailWide, setLocalRailHost, pageRef, canPreview, pageDetailHost } = useRailHost({ isDrawer, detailHost });
  /** 左侧「时间与来源」高级筛选：默认展开，用户可按需折叠，主内容区随侧栏一起扩展。 */
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(true);
  /** 详情打开前的列表滚动位置；返回列表时按同一筛选恢复（不恢复旧筛选的位置）。 */
  const savedListScrollRef = useRef<{ top: number; filterKey: string } | null>(null);
  const restoreListScrollRef = useRef<{ top: number; filterKey: string } | null>(null);
  /**
   * 打开/关闭详情的统一入口：在列表仍然挂载时同步记录滚动位置，
   * 关闭时把快照交给 layout effect 在列表重新挂载后恢复。
   */
  function setDetail(next: ClipboardDetail | null) {
    if (next && !detail) {
      savedListScrollRef.current = {
        top: scrollRef.current?.scrollTop ?? 0,
        filterKey: listFilterKey,
      };
    } else if (!next && detail) {
      restoreListScrollRef.current = savedListScrollRef.current;
    }
    setDetailState(next);
  }

  const { previewId, setPreviewId, railItem, railSource, railText, handlePreviewItem } = useRailPreview({ view, section, filters, canPreview, setDetail });

  const { preview, previewItem, closePreview, openSingleImage, openGroupImage, onPreviewNeedMore } = usePreviewLightbox();

  const [status, setStatus] = useState<ClipboardStatus | null>(null);
  /** 状态读取失败：保留旧状态并标记过期，避免把「监听异常」显示成未知/正常 */
  const [statusError, setStatusError] = useState<string | null>(null);
  /** 授权对话框：未授权时由页头/横幅入口打开；授权状态本身只由后端持久化。 */
  const [consentOpen, setConsentOpen] = useState(false);
  /** 批量管理：显式模式，即使 0 选中也保留「全选当前页 / 退出」入口。 */
  const [batchMode, setBatchMode] = useState(false);
  /**
   * 页内筛选侧栏是否展开（只影响页面态）。
   * 窄容器时 WorkspaceSplit 已会自动降级为上下分区；这里给用户一个主动收纳入口，
   * 收纳后主区用满宽度，筛选入口仍在工具栏（不会「窄窗直接消失」）。
   */
  const [filtersOpen, setFiltersOpen] = useState(true);
  /** 来源应用选项（后端聚合，最多 8 项）；预览/测试环境不可用时静默降级为无来源菜单。 */
  const sourceOptions = useSourceOptions({ isDrawer, filtersOpen, section, totalItems: view?.total_items ?? 0 });
  const listFilterKey = listFilterKeyOf(section, filters);
  const advancedFilterCount = advancedFilterCountOf(filters);
  const drawerRef = useRef<HTMLElement>(null);

  const exiting = useClipboardStore((s) => s.exiting);
  const beginExit = useClipboardStore((s) => s.beginExit);
  const endExit = useClipboardStore((s) => s.endExit);
  const patchItem = useClipboardStore((s) => s.patchItem);
  const patchGroup = useClipboardStore((s) => s.patchGroup);
  const listRef = useRef<HTMLDivElement>(null);
  /** 真实滚动容器是 `.clip-body`（`.clip-list` 只是行容器，自身不滚动）。 */
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const { recordScrollAnchor } = useScrollAnchors({
    section,
    view,
    exiting,
    detail,
    listFilterKey,
    listRef,
    scrollRef,
    restoreListScrollRef,
  });

  const {
    pendingIds,
    confirm,
    setConfirm,
    askConfirm,
    runDelete,
    scheduleExitEnd,
    clearConfirmAnchor,
  } = useExitFlow({ listRef, searchRef, load, showToast, beginExit, endExit });

  // 打开或筛选变化时拉取（停靠隐藏期暂停；恢复可见时依赖变化自动补一次）
  useEffect(() => {
    if (!uiActive) return;
    void load();
  }, [
    uiActive,
    filters.kind,
    filters.favorite,
    filters.search,
    filters.sourceApp,
    filters.recentDays,
    filters.sort,
    filters.projectId,
    filters.projectUnlinked,
    load,
  ]);

  // 搜索防抖：输入框即时回显，筛选条件延迟落库
  useEffect(() => {
    if (!uiActive) return;
    const t = window.setTimeout(() => {
      if (searchText !== filters.search) setFilters({ search: searchText });
    }, 260);
    return () => window.clearTimeout(t);
  }, [searchText, uiActive, filters.search, setFilters]);

  // 全局搜索定位、工具面板逐项粘贴请求、关联模式回退历史：一次性意图消费。
  useOneShotIntents({ setDetail, uiActive, isDrawer, linkTask, setSection, clearSelection });

  // 实时监听：交给 store 统一管理（全局只建一个 Tauri 监听）。
  // 停靠隐藏期退出消费者引用（liveFullRefs 归零，无胶囊消费者时监听整体拆除）；
  // 后端采集线程独立运行，不受此影响 —— 这里只停 UI 刷新，不停采集。
  useEffect(() => {
    if (!uiActive) return;
    setFullLive(true);
    return () => setFullLive(false);
  }, [uiActive, setFullLive]);

  // 监听状态（区分「已暂停」与「监听线程未启动」）
  useEffect(() => {
    if (!uiActive) return;
    let alive = true;
    clipboardStatus()
      .then((s) => {
        if (alive) {
          setStatus(s);
          setStatusError(null);
        }
      })
      .catch((e) => {
        if (alive) setStatusError(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [uiActive]);

  // 关闭时重置子视图与确认框
  useEffect(() => {
    if (active) return;
    setDetail(null);
    setConfirm(null);
    // 离开面板时关掉灯箱：递增代号作废在途分组分页请求，避免回到面板后旧图闪现
    closePreview();
  }, [active, closePreview, setConfirm]);

  // 弹层栈：详情子视图 → 抽屉。确认框由 ConfirmDialog 自己注册（dialog，优先级最高）。
  // 按活跃态注册：停靠隐藏期的不可见弹层不得消费 Escape（否则胶囊态按 Esc
  // 会去关看不见的详情/抽屉，而不是收起面板）。
  useOverlayLayer("sublayer", uiActive && !!detail, () => setDetail(null));

  // 关联模式（从任务编辑器发起）时，抽屉是**盖在编辑器之上**的模态选择面，
  // Escape 必须先关抽屉而不是编辑器——弹层层级要和视觉层级一致。
  // 因此关联模式按 dialog 注册，并让任务编辑器在抽屉打开期间让出弹层栈。
  useOverlayLayer(linkTask ? "dialog" : "drawer", uiActive && isDrawer, () => (onClose ?? closeDrawer)(), drawerRef);
  // 焦点陷阱：抽屉内 Tab 循环；确认框打开时交由确认框自己接管
  useFocusTrap(uiActive && isDrawer && !confirm, drawerRef);

  const monitor = deriveMonitorStatus(status, statusError, settings);
  const stats = view?.stats;

  const actions = useActions({
    isDrawer,
    linkTask,
    closeDrawer,
    bumpLink,
    setTab,
    showToast,
    filters,
    selectedItems,
    selectedGroups,
    view,
    load,
    clearSelection,
    setSection,
    setFilters,
    patchItem,
    patchGroup,
    askConfirm,
    runDelete,
    scheduleExitEnd,
    closePreview,
    clearDetail: () => setDetail(null),
    beginExit,
    restoreListScrollRef,
    paused: monitor.paused,
    setStatus,
    setStatusError,
  });

  const sortMode = sortModeOf(filters);
  const filterActive = filterActiveOf(filters);
  const canResetFilters = canResetFiltersOf(filters, sortMode);

  /** 清空入口的可用性：条目与分组都为空时没有可清空的内容。 */
  const historyCount = historyCountOf(stats);
  /** 所选里是否至少有一条文件/图片；纯文字选区不能「复制为文件」。 */
  const selectedHasFiles = selectedHasFilesOf(view, selectedItems);

  const body = (
    <ClipboardWorkspaceLayout
      isDrawer={isDrawer}
      linkTask={linkTask}
      onClose={onClose ?? closeDrawer}
      statusTone={monitor.statusTone}
      statusLabel={monitor.statusLabel}
      statusError={statusError}
      configError={monitor.configError}
      unauthorized={monitor.unauthorized}
      consentBanner={monitor.consentBanner}
      legacyPaused={monitor.legacyPaused}
      paused={monitor.paused}
      enabled={monitor.enabled}
      pauseBusy={actions.pauseBusy}
      onTogglePause={actions.togglePause}
      onOpenConsent={() => setConsentOpen(true)}
      onGoSettings={actions.goSettings}
      onRetryStatus={actions.retryStatus}
      searchText={searchText}
      onSearchTextChange={setSearchText}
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
      selectedCount={selectedItems.length}
      busy={actions.busy}
      onSetFilters={setFilters}
      onSetDensity={setDensity}
      onToggleFiltersOpen={() => setFiltersOpen((v) => !v)}
      onToggleBatchMode={() => {
        setBatchMode((on) => {
          if (on) clearSelection();
          return !on;
        });
      }}
      onAddSelectedToTray={() => void actions.onAddSelectedToTray()}
      sideTabsRef={sideTabsRef}
      sideTabsPill={sideTabsPill}
      totalItems={view?.total_items ?? 0}
      groupCount={view?.groups.length ?? 0}
      itemCount={view?.items.length ?? 0}
      sourceOptions={sourceOptions}
      advancedFiltersOpen={advancedFiltersOpen}
      advancedFilterCount={advancedFilterCount}
      canResetFilters={canResetFilters}
      onSetSection={setSection}
      onClearSelection={clearSelection}
      onToggleAdvanced={() => setAdvancedFiltersOpen((v) => !v)}
      onResetFilters={actions.resetFilters}
      detail={detail}
      askConfirm={askConfirm}
      onDetailBack={() => setDetail(null)}
      onDetailChanged={() => void load({ silent: true })}
      onSearchHistory={(query) => {
        // 只填入关键词：同时更新搜索框文本与筛选条件，避免防抖回写旧值。
        useClipboardStore.getState().setSearchText(query);
        setFilters({ search: query, kind: "all", favorite: false });
        setSection("items");
        setDetail(null);
      }}
      view={view}
      loading={loading}
      loadingMore={loadingMore}
      error={error}
      filterActive={filterActive}
      exiting={exiting}
      pendingIds={pendingIds}
      previewId={previewId}
      canPreview={canPreview}
      listRef={listRef}
      scrollRef={scrollRef}
      onScroll={recordScrollAnchor}
      onReload={() => void load()}
      onLoadMore={() => void load({ append: true })}
      onToggleItemSelection={toggleItemSelection}
      onToggleGroupSelection={toggleGroupSelection}
      onCopyItem={(item) => void actions.onCopyItem(item)}
      onCopyGroup={(group, mode) => void actions.onCopyGroup(group, mode)}
      onToggleItem={(item, flag) => void actions.onToggleItem(item, flag)}
      onToggleGroup={(group, flag) => void actions.onToggleGroup(group, flag)}
      onOpenUrlItem={(item) => void actions.onOpenUrlItem(item)}
      onOpenItemDetail={(item) => setDetail({ kind: "item", id: item.id })}
      onOpenGroupDetail={(group) => setDetail({ kind: "group", id: group.id })}
      onOpenGroupPaste={(group) => setDetail({ kind: "paste", id: group.id, name: group.name })}
      onCopySwitch={(item) => setDetail({ kind: "copy-switch", item })}
      onPreviewItem={handlePreviewItem}
      onDeleteItem={actions.onDeleteItem}
      onDeleteGroup={actions.onDeleteGroup}
      onLinkItem={(id) => void actions.onLink("item", id)}
      onLinkGroup={(id) => void actions.onLink("group", id)}
      onOpenSingleImage={openSingleImage}
      onOpenGroupImage={openGroupImage}
      hasRailHost={hasRailHost}
      localRailWide={localRailWide}
      railItem={railItem}
      onLocalRailHost={setLocalRailHost}
      railSource={railSource}
      railText={railText}
      pageDetailHost={pageDetailHost}
      onClosePreview={() => setPreviewId(null)}
      onOpenDetail={() => railItem && setDetail({ kind: "item", id: railItem.id })}
      onOpenImage={() => railItem && openSingleImage(railItem)}
      onCopyRail={() => railItem && void actions.onCopyItem(railItem)}
      onOpenUrlRail={() => railItem && void actions.onOpenUrlItem(railItem)}
      onRevealFile={(path) => void actions.onRevealLocalFile(path)}
      selectedItems={selectedItems}
      selectedGroups={selectedGroups}
      viewItems={view?.items ?? []}
      selectedHasFiles={selectedHasFiles}
      groupName={actions.groupName}
      mergeName={actions.mergeName}
      onSetBatchMode={setBatchMode}
      onCopySelectedItems={(mode) => void actions.onCopySelectedItems(mode)}
      onOpenPasteItems={() => setDetail({ kind: "paste-items", ids: selectedItems })}
      onGroupNameChange={actions.setGroupName}
      onCreateGroup={actions.onCreateGroup}
      onDeleteSelectedItems={actions.onDeleteSelectedItems}
      onMergeGroups={actions.onMergeGroups}
      onMergeNameChange={actions.setMergeName}
      stats={stats}
      historyCount={historyCount}
      onClearHistory={actions.onClearHistory}
    />
  );

  return (
    <>
      {isDrawer ? (
        <div className={`clipboard-layer${linkTask ? " link-mode" : ""}`}>
          <div className="clipboard-scrim" aria-hidden onMouseDown={onClose ?? closeDrawer} />
          <section
            className="clipboard-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="智能剪贴板"
            ref={drawerRef}
            tabIndex={-1}
          >
            {body}
          </section>
        </div>
      ) : (
        <div className="clipboard-page" role="region" aria-label="智能剪贴板" ref={pageRef}>
          {body}
        </div>
      )}

      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title ?? ""}
        detail={confirm?.detail}
        confirmLabel={confirm?.confirmLabel}
        danger={confirm?.danger}
        onCancel={() => {
          clearConfirmAnchor();
          setConfirm(null);
        }}
        onConfirm={() => {
          const run = confirm?.run;
          setConfirm(null);
          if (run) Promise.resolve(run()).catch((e) => showToast(`操作失败：${errorMessage(e)}`, { kind: "error" }));
        }}
      />

      <ClipboardConsentDialog
        open={consentOpen}
        consent={monitor.consent}
        onClose={() => setConsentOpen(false)}
        onDecided={(next) => {
          // 授权写入后以后端返回的状态为准：页头/暂停按钮/横幅同时收敛，
          // 设置 store 重读让「启用/图片」等开关与授权范围保持一致。
          setStatus(next);
          setStatusError(null);
          void useSettingsStore.getState().load();
          void load({ silent: true });
        }}
        onError={(message) => showToast(message, { kind: "error" })}
      />

      {preview && previewItem && (
        <ImageLightbox
          item={previewItem}
          items={preview.mode === "group" ? preview.items : undefined}
          total={preview.mode === "group" ? preview.total : undefined}
          sequenceReady={preview.mode === "group" ? preview.ready : true}
          listLoading={preview.mode === "group" && preview.loading}
          listError={preview.mode === "group" ? preview.error ?? undefined : undefined}
          onNeedMore={preview.mode === "group" ? onPreviewNeedMore : undefined}
          askConfirm={askConfirm}
          onClose={closePreview}
        />
      )}
    </>
  );
}
