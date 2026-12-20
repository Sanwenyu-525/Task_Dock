//! 文件暂存架工作区：顶部添加入口（文件/文件夹/链接/文本/从剪贴板）、
//! 搜索与类型/分组筛选、条目列表、多选操作栏、空间占用与清理设置。
//!
//! 拖入：监听 Tauri Webview 级 onDragDropEvent（真实 OS 文件拖入，非 HTML5 模拟），
//! 仅在暂存架页签激活时处理；拖入默认走引用模式（不复制、不占磁盘），
//! 「添加方式」菜单可切换为托管复制。
//! 拖入路由：目标管理视图（targetsOpen）下按松手坐标命中目标卡片 → 真实文件
//! 投递（useDropTargetsStore.drop）；未命中卡片仍按上述方式暂存。两个动作互斥，
//! 一次原生拖放只被其中一个消费（lib/fileDrop 仲裁保证单消费者，会话内再兜一层）。
//! 拖出：卡片按住拖动走 Windows OLE 原生文件拖出（复制/移动由目标应用决定），
//! 复制路径/复制文件（CF_HDROP）继续作为键盘可达与失败回退。

import { useCallback, useRef, useState } from "react";
import { useStore } from "zustand";
import type { ShelfGroup } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { isCapsuleMode } from "../../lib/edgeSnap";
import { useFullViewVisible } from "../../hooks/useMainUiVisible";
import { useLocale } from "../../hooks/useLocale";
import type { ShelfMutationResult } from "../../store/useShelfStore";
import type { GlobalSearchLocateIntent } from "../../store/useGlobalSearchStore";
import { useEdgeSnapStore } from "../../store/useEdgeSnapStore";
import { useUiStore } from "../../store/useUiStore";
import ShelfPinnedFolderBrowser from "./ShelfPinnedFolderBrowser";
import { Trash2 } from "lucide-react";

import type { ShelfFileOpRequest } from "./ShelfFileOpPanel";
import { shelfDeleteFeedback } from "./shelfDeleteFeedback";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import { useWorkbenchDetailHost } from "../../workbench/pageDetail";

import {
  type CleanupPreview,
  type PendingDelete,
} from "./shelfWorkspaceText";
import {
  readGridSizePref,
  readViewPref,
  type ShelfGridSize,
  type ShelfViewMode,
} from "./shelfWorkspacePrefs";
import ShelfListBoard from "./ShelfListBoard";
import { useShelfLocalState } from "./useShelfLocalState";
import { useShelfFolderBrowser } from "./useShelfFolderBrowser";
import { useShelfGroupBoard } from "./useShelfGroupBoard";
import { useShelfWorkspaceEffects } from "./useShelfWorkspaceEffects";
import { useShelfWorkspaceDrag } from "./useShelfWorkspaceDrag";
import { useShelfWorkspacePresentation } from "./useShelfWorkspacePresentation";
import { useShelfAddFlows } from "./useShelfAddFlows";
import { ShelfWorkspaceControls } from "./ShelfWorkspaceControls";
import { ShelfWorkspaceDialogs } from "./ShelfWorkspaceDialogs";
import {
  ShelfWorkspaceConfirmDialogs,
  ShelfWorkspaceLocateConfirm,
} from "./ShelfWorkspaceConfirmDialogs";
import {
  ShelfWorkspaceDetailDrawer,
  ShelfWorkspaceDetailHost,
} from "./ShelfWorkspaceDetailPanes";

// 对外契约：能力判定与批量复制文案仍从本文件导出（ShelfFileOpEligibility.test 依赖）。
export { canCopyItem, canMoveItem, copyActionLabel } from "./shelfWorkspaceText";


export interface ShelfWorkspaceProps {
  active: boolean;
  /** 生产/预览统一依赖装配；预览不会拿到任何生产 bridge 引用。 */
  dependencies: ShelfDependencies;
}

import { DEFAULT_SHELF_GROUP_ID } from "./shelfWorkspaceConstants";
import {
  ShelfDropReceiptFeedback,
  type ShelfSavedDropReceipt,
} from "./ShelfDropFeedback";
import ShelfSelectionBar from "./ShelfSelectionBar";




export default function ShelfWorkspace({ active, dependencies }: ShelfWorkspaceProps) {
  const shelfStore = dependencies.store;
  /** 所有字段读取走当前 Store（预览注入或生产全局），不在预览里替换全局 Store。 */
  const useShelfField = <T,>(selector: (state: ReturnType<typeof shelfStore.getState>) => T): T =>
    useStore(shelfStore, selector);
  const showToast = useUiStore((s) => s.showToast);
  const { t } = useLocale();
  const setTab = useUiStore((s) => s.setTab);
  // 胶囊模式下本页被整体隐藏（dock-app inert）：拖入事件必须让给胶囊面板
  const capsuleMode = useEdgeSnapStore((s) => isCapsuleMode(s.phase));
  // 完整面板在极简/紧凑模式下只是 CSS 隐藏、组件仍挂载（DeferredView 保活）：
  // 此时注册拖入消费者会让隐藏的暂存架抢走可见界面的文件拖入。
  const fullViewVisible = useFullViewVisible();
  const items = useShelfField((s) => s.items);
  const total = useShelfField((s) => s.total);
  const groups = useShelfField((s) => s.groups);
  const stats = useShelfField((s) => s.stats);
  const ungrouped = useShelfField((s) => s.ungrouped);
  const filter = useShelfField((s) => s.filter);
  const loading = useShelfField((s) => s.loading);
  const error = useShelfField((s) => s.error);
  const mutationSyncError = useShelfField((s) => s.mutationSyncError);
  const deletionBusy = useShelfField((s) => s.deletionBusy);
  const cleanupBusy = useShelfField((s) => s.cleanupBusy);
  const selectedIds = useShelfField((s) => s.selectedIds);
  const detailId = useShelfField((s) => s.detailId);
  const load = useShelfField((s) => s.load);
  const loadMore = useShelfField((s) => s.loadMore);
  const setFilter = useShelfField((s) => s.setFilter);
  const refreshMeta = useShelfField((s) => s.refreshMeta);
  const addPaths = useShelfField((s) => s.addPaths);
  const addLink = useShelfField((s) => s.addLink);
  const addText = useShelfField((s) => s.addText);
  const addFromClipboard = useShelfField((s) => s.addFromClipboard);
  const pasteCurrent = useShelfField((s) => s.pasteCurrent);
  const pasteScreenshotAction = useShelfField((s) => s.pasteScreenshot);
  const updateItem = useShelfField((s) => s.updateItem);
  const trashItems = useShelfField((s) => s.trashItems);
  const restoreTrash = useShelfField((s) => s.restoreTrash);
  const retryShelfSync = useShelfField((s) => s.retryShelfSync);
  const runCleanup = useShelfField((s) => s.runCleanup);
  const moveToGroup = useShelfField((s) => s.moveToGroup);
  const createGroup = useShelfField((s) => s.createGroup);
  const renameGroup = useShelfField((s) => s.renameGroup);
  const removeGroup = useShelfField((s) => s.removeGroup);
  const updateGroupAppearance = useShelfField((s) => s.updateGroupAppearance);
  const reorderGroups = useShelfField((s) => s.reorderGroups);
  const toggleSelect = useShelfField((s) => s.toggleSelect);
  const setSelection = useShelfField((s) => s.setSelection);
  const clearSelection = useShelfField((s) => s.clearSelection);
  const setDetail = useShelfField((s) => s.setDetail);
  const verifyExists = useShelfField((s) => s.verifyExists);
  const relocateItem = useShelfField((s) => s.relocateItem);

  const notifyShelfMutation = (
    result: ShelfMutationResult,
    action: "delete" | "clear",
  ) => {
    const feedback = shelfDeleteFeedback(result, action);
    showToast(feedback.message, {
      kind: feedback.kind,
      ...(!result.synced
        ? { action: { label: "重试同步", run: () => void retryShelfSync() } }
        : {}),
    });
  };

  const [dragOver, setDragOver] = useState(false);
  /** 当前拖入内容悬停在哪张文件夹卡片上（只用于高亮与落点提示）。 */
  const [dropFolderId, setDropFolderId] = useState<string | null>(null);
  /** 外部拖入命中的分区（`__none__` 表示未分组）；只影响该分区标题/边框高亮。 */
  const [externalGroupOverId, setExternalGroupOverId] = useState<string | null>(null);
  /**
   * 落点提示文本：仅在「松手会进入某个分区（命中或默认策略）」时非空。
   * 垃圾桶/文件夹卡片/投递目标各自有专属高亮，不再叠加整页提示。
   */
  const [dropHintTarget, setDropHintTarget] = useState<string | null>(null);
  /** 拖入/剪贴板添加的默认策略：引用优先（不偷偷复制占用磁盘），用户可显式切换。 */
  const [copyOnAdd, setCopyOnAdd] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [textDraft, setTextDraft] = useState(false);
  const [textValue, setTextValue] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const [clipOpen, setClipOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  /** 投递目标管理（工具面板「文件投递」共用同一份配置） */
  const [targetsOpen, setTargetsOpen] = useState(false);
  const [groupManagerOpen, setGroupManagerOpen] = useState(false);
  /** 分区投递对话框当前作用的分区。 */
  const [deliveryGroup, setDeliveryGroup] = useState<ShelfGroup | null>(null);

  /** 目标管理里是否有未保存表单：外部定位请求必须先确认才能离开。 */
  const [targetsDirty, setTargetsDirty] = useState(false);
  /** 等待未保存确认的定位意图（已从全局 store 消费，取消后不会延迟执行）。 */
  const [locatePending, setLocatePending] = useState<GlobalSearchLocateIntent | null>(null);
  const [locateConfirm, setLocateConfirm] = useState(false);
  const [clipboardEntries, setClipboardEntries] = useState<
    { id: string; kind: string; preview: string }[]
  >([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [batchLinkTargetIds, setBatchLinkTargetIds] = useState<string[] | null>(null);
  const [tagTargetIds, setTagTargetIds] = useState<string[] | null>(null);
  const [dedupOpen, setDedupOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [cleanupPreview, setCleanupPreview] = useState<CleanupPreview | null>(null);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  /** dry-run 在途（与真实执行分开：预览按钮用它禁用，不误报「正在清理」）。 */
  const [cleanupPreviewBusy, setCleanupPreviewBusy] = useState(false);
  /** 同步闸：state 更新前的连点也不能重复发 dry-run。 */
  const cleanupPreviewInFlight = useRef(false);
  /** 预览代际：关闭面板/卸载后，迟到的 dry-run 结果不得弹确认框。 */
  const cleanupSeq = useRef(0);
  /** 反向转存（暂存架→收集箱）在途守卫：菜单项 disabled，防连点重复创建 */
  const [toInboxBusy, setToInboxBusy] = useState(false);
  /** 内嵌文件操作面板（移动/复制共享同一套面板，不做大模态） */
  const [fileOpRequest, setFileOpRequest] = useState<ShelfFileOpRequest | null>(null);
  /** 视图切换时保留暂存列表滚动位置（目标管理视图不渲染列表）。 */
  const listRef = useRef<HTMLDivElement>(null);
  const [dropReceipts, setDropReceipts] = useState<ShelfSavedDropReceipt[]>([]);
  const dropReceiptSeq = useRef(0);
  const showDropReceipt = useCallback((ids: string[] | undefined, groupId: string) => {
    if (!ids?.length) return;
    const receipt = { id: ++dropReceiptSeq.current, ids, groupId };
    setDropReceipts((current) => [...current, receipt]);
  }, []);
  const expireDropReceipt = useCallback((id: number) => {
    setDropReceipts((current) => current.filter((receipt) => receipt.id !== id));
  }, []);
  const savedScroll = useRef(0);

  // ── 选择 / 视图 / 垃圾桶（本轮效率升级）──
  const [view, setView] = useState<ShelfViewMode>(readViewPref);
  const [gridSize, setGridSize] = useState<ShelfGridSize>(readGridSizePref);
  const {
    fileSort,
    setFileSort,
    marqueePreview,
    setMarqueePreview,
    focusId,
    setFocusId,
    anchorRef,
    lightboxId,
    setLightboxId,
    lightboxLoading,
    setLightboxLoading,
    pendingRecycle,
    setPendingRecycle,
    recycleBusy,
    setRecycleBusy,
    recyclePreviewBusy,
    setRecyclePreviewBusy,
    externalTrashOver,
    setExternalTrashOver,
    trashHitRef,
    contextMenu,
    setContextMenu,
    selectedIdsRef,
    itemsRef,
    dropTargetsRef,
    closeCleanupPanel,
  } = useShelfLocalState({
    view,
    gridSize,
    setCleanupOpen,
    cleanupOpen,
    cleanupSeq,
    setCleanupPreview,
    setConfirmCleanup,
    filter,
    items,
    selectedIds,
  });

  const {
    browsingFolder,
    folderRelocating,
    openFolderBrowser,
    closeFolderBrowser,
    relocateBrowsingFolder,
  } = useShelfFolderBrowser({
    active,
    capsuleMode,
    fullViewVisible,
    targetsOpen,
    shelfStore,
    listRef,
    setContextMenu,
    setDetail,
    dependencies,
    relocateItem,
    showToast,
  });


  const {
    searchDraft,
    setSearchDraft,
    showGroupBoard,
    onSearchInput,
    runLocate,
    detailFallback,
    dropTargets,
    loadDropTargets,
  } = useShelfWorkspaceEffects({
    active,
    dependencies,
    shelfStore,
    load,
    refreshMeta,
    verifyExists,
    setFilter,
    setDetail,
    targetsOpen,
    setTargetsOpen,
    targetsDirty,
    setTargetsDirty,
    setLocatePending,
    setLocateConfirm,
    setDragOver,
    savedScroll,
    listRef,
    closeCleanupPanel,
    dropTargetsRef,
    detailId,
    items,
    loading,
    showToast,
    filter,
    groups,
  });

  const {
    groupPages,
    groupPagesRef,
    nonePage,
    nonePageRef,
    toggleGroupCollapsed,
    expandDropGroup,
    folderItems,
    loadMoreGroup,
    loadMoreNone,
    groupSections,
    visibleBoardItems,
  } = useShelfGroupBoard({
    groups,
    items,
    ungrouped,
    showGroupBoard,
    dependencies,
  });

  const {
    pasteBusy,
    reportAdd,
    pasteCurrentClipboard,
    pasteScreenshot,
    sendToEnabled,
    toggleSendTo,
  } = useShelfAddFlows({
    dependencies,
    shelfStore,
    showToast,
    copyOnAdd,
    pasteCurrent,
    pasteScreenshotAction,
    active,
    fullViewVisible,
    capsuleMode,
    targetsOpen,
    linkOpen,
    textDraft,
    clipOpen,
    cleanupOpen,
    confirmClear,
    confirmDelete,
    confirmCleanup,
    locateConfirm,
  });


  const {
    dropBlocked,
    dropCueTarget,
    copyOnAddRef,
    groupsRef,
    showGroupBoardRef,
    overTargetId,
    targetsDragging,
    pickAndAdd,
    submitLink,
    submitText,
    toggleClipboardPicker,
    addFromClip,
    openFileOp,
    relocateItemFlow,
    itemMenuFor,
    openContextMenu,
    selectOnly,
    selectToggle,
    resolveLoadedShelfItems,
    groupableSelected,
    deliverableSelected,
    movableSelected,
    copyableSelected,
    copyLabel,
    copyHasManaged,
    openDeleteConfirm,
    openDeleteConfirmForEntry,
    openAddContextMenu,
    addActionsFor,
    onTrashClick,
    confirmRecycle,
    undoTrash,
    copyLightboxImage,
    marquee,
    internalDrag,
  } = useShelfWorkspaceDrag({
    active,
    dependencies,
    shelfStore,
    copyOnAdd,
    targetsOpen,
    groups,
    filter,
    showGroupBoard,
    itemsRef,
    dropTargetsRef,
    trashHitRef,
    dragOver,
    setDragOver,
    dropFolderId,
    setDropFolderId,
    externalGroupOverId,
    setExternalGroupOverId,
    dropHintTarget,
    setDropHintTarget,
    setExternalTrashOver,
    setPendingRecycle,
    setRecyclePreviewBusy,
    fullViewVisible,
    capsuleMode,
    browsingFolder,
    load,
    refreshMeta,
    showToast,
    addPaths,
    showDropReceipt,
    reportAdd,
    addLink,
    addText,
    addFromClipboard,
    relocateItem,
    moveToGroup,
    updateItem,
    linkDraft,
    setLinkDraft,
    setLinkOpen,
    textValue,
    setTextValue,
    setTextDraft,
    clipOpen,
    setClipOpen,
    setClipboardEntries,
    setFileOpRequest,
    setTab,
    toInboxBusy,
    setToInboxBusy,
    setPendingDelete,
    setConfirmDelete,
    setSelection,
    toggleSelect,
    anchorRef,
    setFocusId,
    items,
    selectedIds,
    selectedIdsRef,
    groupPages,
    groupPagesRef,
    nonePage,
    nonePageRef,
    setContextMenu,
    setCopyOnAdd,
    pasteScreenshot,
    pendingRecycle,
    recycleBusy,
    setRecycleBusy,
    restoreTrash,
    retryShelfSync,
    listRef,
    fileOpRequest,
    setMarqueePreview,
    t,
  });

  const detailItem =
    items.find((i) => i.id === detailId) ??
    (detailFallback && detailFallback.id === detailId ? detailFallback : null);
  /**
   * 右栏宿主：外壳右栏可用时，完整详情投送到第三列（左分类 / 中列表 / 右预览）。
   * 宿主不可用（窄窗降级、右栏关闭、测试里没有外壳）时退回内容区内嵌卡片，
   * 操作能力与原先完全一致，不因布局变化丢功能。
   */
  const detailHost = useWorkbenchDetailHost();

  const {
    fileItems,
    imageItems,
    lightboxItem,
    navigateLightbox,
    hasFilters,
    filterCount,
    filteredEmpty,
    clearFilters,
    copySelectedFiles,
    favoriteSelected,
    moveSelectedToGroup,
    contextActionsFor,
    deliverSelectedTo,
    runCleanupPreview,
    askCleanupNow,
    confirmCleanupNow,
    focusedItem,
    stageFromFolder,
    renderShelfCard,
    selectVisibleItems,
    handleListKeyDown,
  } = useShelfWorkspacePresentation({
    marqueePreview,
    selectedIds,
    fileSort,
    items,
    total,
    stats,
    filter,
    setFilter,
    moveToGroup,
    updateItem,
    showToast,
    setSearchDraft,
    dependencies,
    t,
    showGroupBoard,
    itemsRef,
    lightboxId,
    setLightboxId,
    setLightboxLoading,
    loadMore,
    groupSections,
    shelfStore,
    folderItems,
    linkOpen,
    textDraft,
    clipOpen,
    cleanupOpen,
    targetsOpen,
    confirmClear,
    confirmDelete,
    confirmCleanup,
    locateConfirm,
    batchLinkTargetIds,
    tagTargetIds,
    dedupOpen,
    rulesOpen,
    fileOpRequest,
    pendingRecycle,
    showGroupBoardRef,
    groupPagesRef,
    nonePageRef,
    resolveLoadedShelfItems,
    deliverableSelected,
    openFileOp,
    openDeleteConfirmForEntry,
    setDetail,
    setTagTargetIds,
    setBatchLinkTargetIds,
    verifyExists,
    cleanupBusy,
    runCleanup,
    retryShelfSync,
    cleanupPreviewInFlight,
    cleanupSeq,
    setCleanupPreviewBusy,
    setCleanupPreview,
    setConfirmCleanup,
    closeCleanupPanel,
    focusId,
    setFocusId,
    view,
    groupsRef,
    copyOnAddRef,
    addPaths,
    reportAdd,
    itemMenuFor,
    openContextMenu,
    openFolderBrowser,
    selectOnly,
    selectToggle,
    internalDrag,
    dropFolderId,
    visibleBoardItems,
    listRef,
    selectedIdsRef,
    anchorRef,
    marqueeActive: marquee.active,
    detailId,
    openDeleteConfirm,
    setSelection,
    clearSelection,
  });

  return (
    <div className={`shelf-workspace ${dragOver || externalTrashOver ? "drag-over" : ""}`}>
      {dropReceipts.map((receipt) => (
        <ShelfDropReceiptFeedback
          key={receipt.id}
          receipt={receipt}
          listRef={listRef}
          visible={active && fullViewVisible && !capsuleMode && !targetsOpen}
          expandGroup={expandDropGroup}
          expire={expireDropReceipt}
        />
      ))}

      {!targetsOpen && (
        <ShelfWorkspaceDetailHost
          dependencies={dependencies}
          detailItem={detailItem}
          detailHost={detailHost}
          focusedItem={focusedItem}
          setDetail={setDetail}
          openFileOp={openFileOp}
          relocateItemFlow={relocateItemFlow}
          showToast={showToast}
        />
      )}

      {targetsOpen ? (
        /* 目标管理是独立内容视图：暂存架工具栏/筛选/列表/空态都不再挂载。
           拖入由 ShelfWorkspace 的消费者统一路由：命中目标卡片即投递，
           未命中仍暂存；这里只透传拖放高亮状态。 */
        dependencies.dropTargets.renderManager?.({
          onClose: () => {
            setTargetsOpen(false);
            setTargetsDirty(false);
          },
          onDirtyChange: setTargetsDirty,
          dragActive: targetsDragging,
          overTargetId,
          dropBlocked,
        }) ?? null
      ) : browsingFolder?.original_path && dependencies.directoryBrowser ? (
        <ShelfPinnedFolderBrowser
          key={browsingFolder.id + ":" + browsingFolder.original_path}
          rootPath={browsingFolder.original_path}
          rootName={browsingFolder.display_name}
          provider={dependencies.directoryBrowser}
          visible={active && fullViewVisible && !capsuleMode}
          onBack={closeFolderBrowser}
          relocating={folderRelocating}
          onRelocate={() => void relocateBrowsingFolder(browsingFolder)}
          onStage={stageFromFolder}
          groups={groups}
          defaultGroupId={DEFAULT_SHELF_GROUP_ID}
        />
      ) : (
        <>

      <ShelfWorkspaceControls
        dependencies={dependencies}
        shelfStore={shelfStore}
        searchDraft={searchDraft}
        setSearchDraft={setSearchDraft}
        onSearchInput={onSearchInput}
        copyOnAdd={copyOnAdd}
        setCopyOnAdd={setCopyOnAdd}
        filter={filter}
        groups={groups}
        setFilter={setFilter}
        hasFilters={hasFilters}
        filterCount={filterCount}
        clearFilters={clearFilters}
        pickAndAdd={pickAndAdd}
        pasteCurrentClipboard={pasteCurrentClipboard}
        pasteScreenshot={pasteScreenshot}
        pasteBusy={pasteBusy}
        setLinkOpen={setLinkOpen}
        setTextDraft={setTextDraft}
        toggleClipboardPicker={toggleClipboardPicker}
        closeCleanupPanel={closeCleanupPanel}
        setTargetsOpen={setTargetsOpen}
        setConfirmClear={setConfirmClear}
        setDedupOpen={setDedupOpen}
        setRulesOpen={setRulesOpen}
        sendToEnabled={sendToEnabled}
        toggleSendTo={toggleSendTo}
        view={view}
        setView={setView}
        gridSize={gridSize}
        setGridSize={setGridSize}
        trashHitRef={trashHitRef}
        dragOver={dragOver}
        externalTrashOver={externalTrashOver}
        internalDragActive={internalDrag.active}
        internalDragOverTrash={internalDrag.overTrash}
        onTrashClick={onTrashClick}
        groupManagerOpen={groupManagerOpen}
        setGroupManagerOpen={setGroupManagerOpen}
        createGroup={createGroup}
        renameGroup={renameGroup}
        removeGroup={removeGroup}
        updateGroupAppearance={updateGroupAppearance}
        reorderGroups={reorderGroups}
        deliveryGroup={deliveryGroup}
        setDeliveryGroup={setDeliveryGroup}
        refreshMeta={refreshMeta}
        load={load}
        cleanupOpen={cleanupOpen}
        cleanupSeq={cleanupSeq}
        setCleanupPreview={setCleanupPreview}
        setCleanupOpen={setCleanupOpen}
        stats={stats}
        cleanupPreview={cleanupPreview}
        cleanupBusy={cleanupBusy}
        cleanupPreviewBusy={cleanupPreviewBusy}
        runCleanupPreview={runCleanupPreview}
        askCleanupNow={askCleanupNow}
        linkOpen={linkOpen}
        linkDraft={linkDraft}
        setLinkDraft={setLinkDraft}
        submitLink={submitLink}
        textDraft={textDraft}
        textValue={textValue}
        setTextValue={setTextValue}
        submitText={submitText}
        clipOpen={clipOpen}
        clipboardEntries={clipboardEntries}
        addFromClip={addFromClip}
        setClipOpen={setClipOpen}
        mutationSyncError={mutationSyncError}
        error={error}
        hasItems={items.length > 0}
        retryShelfSync={retryShelfSync}
        fileOpRequest={fileOpRequest}
        setFileOpRequest={setFileOpRequest}
      />


      <ShelfListBoard
        view={view}
        gridSize={gridSize}
        listRef={listRef}
        handleListKeyDown={handleListKeyDown}
        openAddContextMenu={openAddContextMenu}
        marquee={marquee}
        internalDrag={internalDrag}
        folderItems={folderItems}
        renderShelfCard={renderShelfCard}
        showGroupBoard={showGroupBoard}
        groupSections={groupSections}
        externalGroupOverId={externalGroupOverId}
        toggleGroupCollapsed={toggleGroupCollapsed}
        loadMoreNone={loadMoreNone}
        loadMoreGroup={loadMoreGroup}
        setFilter={setFilter}
        fileItems={fileItems}
        fileSort={fileSort}
        setFileSort={setFileSort}
        dropCueTarget={dropCueTarget}
        copyOnAdd={copyOnAdd}
        items={items}
        loading={loading}
        error={error}
        mutationSyncError={mutationSyncError}
        retryShelfSync={retryShelfSync}
        filteredEmpty={filteredEmpty}
        hasFilters={hasFilters}
        stats={stats}
        clearFilters={clearFilters}
        pickAndAdd={pickAndAdd}
      />

      {items.length < total && (
        <button type="button" className="btn sm shelf-more-btn" onClick={() => void loadMore()}>
          加载更多（{items.length}/{total}）
        </button>
      )}

      {/* 多选操作栏 */}
      {selectedIds.length > 0 && marqueePreview === null && (
        <ShelfSelectionBar
          selectedIds={selectedIds}
          dropTargets={dropTargets}
          groups={groups}
          deliverableCount={deliverableSelected.length}
          groupableCount={groupableSelected.length}
          movableCount={movableSelected.length}
          copyableCount={copyableSelected.length}
          copyLabel={copyLabel}
          copyHasManaged={copyHasManaged}
          onSelectVisible={selectVisibleItems}
          onFavorite={favoriteSelected}
          onBatchLink={() => setBatchLinkTargetIds([...selectedIds])}
          onTag={() => setTagTargetIds([...selectedIds])}
          onDedup={() => setDedupOpen(true)}
          onOpenBulkMenu={loadDropTargets}
          onDeliverTo={deliverSelectedTo}
          onMoveToGroup={moveSelectedToGroup}
          onCopyFiles={copySelectedFiles}
          onOpenFileOp={(mode: "move" | "copy") => openFileOp(mode, resolveLoadedShelfItems(selectedIds))}
          onDelete={() => openDeleteConfirm(selectedIds)}
          onClearSelection={clearSelection}
        />
      )}


      <ShelfWorkspaceDetailDrawer
        dependencies={dependencies}
        detailItem={detailItem}
        detailHost={detailHost}
        focusedItem={focusedItem}
        setDetail={setDetail}
        openFileOp={openFileOp}
        relocateItemFlow={relocateItemFlow}
        showToast={showToast}
      />




      <ShelfWorkspaceDialogs
        shelfStore={shelfStore}
        dependencies={dependencies}
        batchLinkTargetIds={batchLinkTargetIds}
        setBatchLinkTargetIds={setBatchLinkTargetIds}
        tagTargetIds={tagTargetIds}
        setTagTargetIds={setTagTargetIds}
        dedupOpen={dedupOpen}
        setDedupOpen={setDedupOpen}
        selectedIds={selectedIds}
        rulesOpen={rulesOpen}
        setRulesOpen={setRulesOpen}
        contextMenu={contextMenu}
        setContextMenu={setContextMenu}
        addActionsFor={addActionsFor}
        contextActionsFor={contextActionsFor}
        lightboxItem={lightboxItem}
        imageItems={imageItems}
        lightboxLoading={lightboxLoading}
        setLightboxId={setLightboxId}
        setDetail={setDetail}
        navigateLightbox={navigateLightbox}
        onLightboxFavorite={(item) => {
          updateItem(item.id, { favorite: !item.favorite }).catch((e) =>
            showToast(`更新收藏失败：${errorMessage(e)}`, { kind: "error" }),
          );
        }}
        copyLightboxImage={copyLightboxImage}
        revealItem={(item) => {
          dependencies.files
            .revealItem(item.id)
            .catch((e) =>
              showToast(`打开所在文件夹失败：${errorMessage(e)}`, { kind: "error" }),
            );
        }}
        onLightboxDelete={(item) => {
          setLightboxId(null);
          openDeleteConfirmForEntry([item.id]);
        }}
        pendingRecycle={pendingRecycle}
        recycleBusy={recycleBusy}
        recyclePreviewBusy={recyclePreviewBusy}
        confirmRecycle={confirmRecycle}
        setPendingRecycle={setPendingRecycle}
      />


      {/* Alt+拖动时的轻量跟随提示（不改变列表布局）。 */}
      {internalDrag.active && internalDrag.point && (
        <div
          className="shelf-trash-ghost"
          aria-hidden="true"
          style={{ left: internalDrag.point.x + 14, top: internalDrag.point.y + 14 }}
        >
          <Trash2 size={13} strokeWidth={1.8} />
          松开移入垃圾桶
        </div>
      )}


      <ShelfWorkspaceConfirmDialogs
        shelfStore={shelfStore}
        showToast={showToast}
        notifyShelfMutation={notifyShelfMutation}
        confirmDelete={confirmDelete}
        setConfirmDelete={setConfirmDelete}
        pendingDelete={pendingDelete}
        setPendingDelete={setPendingDelete}
        deletionBusy={deletionBusy}
        trashItems={trashItems}
        undoTrash={undoTrash}
        retryShelfSync={retryShelfSync}
        confirmClear={confirmClear}
        setConfirmClear={setConfirmClear}
        confirmCleanup={confirmCleanup}
        setConfirmCleanup={setConfirmCleanup}
        cleanupPreview={cleanupPreview}
        cleanupBusy={cleanupBusy}
        confirmCleanupNow={confirmCleanupNow}
      />

        </>
      )}


      <ShelfWorkspaceLocateConfirm
        locateConfirm={locateConfirm}
        setLocateConfirm={setLocateConfirm}
        locatePending={locatePending}
        setLocatePending={setLocatePending}
        setTargetsOpen={setTargetsOpen}
        setTargetsDirty={setTargetsDirty}
        runLocate={runLocate}
      />

    </div>
  );
}

