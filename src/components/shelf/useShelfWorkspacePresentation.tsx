/**
 * 暂存架的展示/派生层：筛选空态、灯箱序列、批量动作、条目排序与卡片渲染、
 * 键盘导航；只做组合与映射，不引入新的状态。
 */
import { useMemo } from "react";
import type { ShelfItem } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import type { ShelfFileSort, ShelfViewMode } from "./shelfWorkspacePrefs";
import { canCopyItem } from "./shelfWorkspaceText";
import ShelfItemCard from "./ShelfItemCard";
import { folderChildCountOf } from "./shelfItemMetrics";
import { useShelfLightbox, type ShelfLightboxDeps } from "./useShelfLightbox";
import { useShelfDerived, type ShelfDerivedDeps } from "./useShelfDerived";
import { useShelfWorkspaceActions, type ShelfWorkspaceActionsDeps } from "./useShelfWorkspaceActions";
import { useShelfKeyboardNav, type ShelfKeyboardNavDeps } from "./useShelfKeyboardNav";
import type { ShelfWorkspaceDragDeps, useShelfWorkspaceDrag } from "./useShelfWorkspaceDrag";
import type { useShelfFolderBrowser } from "./useShelfFolderBrowser";

type DerivedDeps = ShelfDerivedDeps;
type ActionsDeps = ShelfWorkspaceActionsDeps;
type KeyboardDeps = ShelfKeyboardNavDeps;
type LightboxDeps = ShelfLightboxDeps;
type DragApi = ReturnType<typeof useShelfWorkspaceDrag>;

export interface ShelfWorkspacePresentationDeps {
  marqueePreview: string[] | null;
  selectedIds: DerivedDeps["selectedIds"];
  fileSort: ShelfFileSort;
  items: DerivedDeps["items"];
  total: DerivedDeps["total"];
  stats: DerivedDeps["stats"];
  filter: DerivedDeps["filter"];
  setFilter: DerivedDeps["setFilter"];
  moveToGroup: DerivedDeps["moveToGroup"];
  updateItem: DerivedDeps["updateItem"];
  showToast: DerivedDeps["showToast"];
  setSearchDraft: DerivedDeps["setSearchDraft"];
  dependencies: ShelfDependencies;
  t: DerivedDeps["t"];
  showGroupBoard: boolean;
  itemsRef: LightboxDeps["itemsRef"];
  lightboxId: LightboxDeps["lightboxId"];
  setLightboxId: LightboxDeps["setLightboxId"];
  setLightboxLoading: LightboxDeps["setLightboxLoading"];
  loadMore: LightboxDeps["loadMore"];
  groupSections: LightboxDeps["groupSections"];
  shelfStore: LightboxDeps["store"];
  folderItems: ShelfItem[];
  linkOpen: boolean;
  textDraft: boolean;
  clipOpen: boolean;
  cleanupOpen: boolean;
  targetsOpen: boolean;
  confirmClear: boolean;
  confirmDelete: boolean;
  confirmCleanup: boolean;
  locateConfirm: boolean;
  batchLinkTargetIds: string[] | null;
  tagTargetIds: string[] | null;
  dedupOpen: boolean;
  rulesOpen: boolean;
  fileOpRequest: unknown;
  pendingRecycle: unknown;
  showGroupBoardRef: ActionsDeps["showGroupBoardRef"];
  groupPagesRef: ActionsDeps["groupPagesRef"];
  nonePageRef: ActionsDeps["nonePageRef"];
  resolveLoadedShelfItems: ActionsDeps["resolveLoadedShelfItems"];
  deliverableSelected: ActionsDeps["deliverableSelected"];
  openFileOp: ActionsDeps["openFileOp"];
  openDeleteConfirmForEntry: ActionsDeps["openDeleteConfirmForEntry"];
  setDetail: ActionsDeps["setDetail"];
  setTagTargetIds: ActionsDeps["setTagTargetIds"];
  setBatchLinkTargetIds: ActionsDeps["setBatchLinkTargetIds"];
  verifyExists: ActionsDeps["verifyExists"];
  cleanupBusy: boolean;
  runCleanup: ActionsDeps["runCleanup"];
  retryShelfSync: ActionsDeps["retryShelfSync"];
  cleanupPreviewInFlight: ActionsDeps["cleanupPreviewInFlight"];
  cleanupSeq: ActionsDeps["cleanupSeq"];
  setCleanupPreviewBusy: ActionsDeps["setCleanupPreviewBusy"];
  setCleanupPreview: ActionsDeps["setCleanupPreview"];
  setConfirmCleanup: ActionsDeps["setConfirmCleanup"];
  closeCleanupPanel: ActionsDeps["closeCleanupPanel"];
  focusId: KeyboardDeps["focusId"];
  setFocusId: KeyboardDeps["setFocusId"];
  view: ShelfViewMode;
  groupsRef: DragApi["groupsRef"];
  copyOnAddRef: DragApi["copyOnAddRef"];
  addPaths: ShelfWorkspaceDragDeps["addPaths"];
  reportAdd: ShelfWorkspaceDragDeps["reportAdd"];
  itemMenuFor: DragApi["itemMenuFor"];
  openContextMenu: DragApi["openContextMenu"];
  openFolderBrowser: ReturnType<typeof useShelfFolderBrowser>["openFolderBrowser"];
  selectOnly: KeyboardDeps["selectOnly"];
  selectToggle: KeyboardDeps["selectToggle"];
  internalDrag: DragApi["internalDrag"];
  dropFolderId: string | null;
  visibleBoardItems: readonly ShelfItem[] | undefined;
  listRef: KeyboardDeps["listRef"];
  selectedIdsRef: KeyboardDeps["selectedIdsRef"];
  anchorRef: KeyboardDeps["anchorRef"];
  marqueeActive: boolean;
  detailId: string | null;
  openDeleteConfirm: (ids: string[], includeProtected?: boolean) => void;
  setSelection: KeyboardDeps["setSelection"];
  clearSelection: KeyboardDeps["clearSelection"];
}

export function useShelfWorkspacePresentation(input: ShelfWorkspacePresentationDeps) {
  const {
    marqueePreview,
    selectedIds,
    fileSort,
    items,
    showGroupBoard,
    itemsRef,
    lightboxId,
    total,
    groupSections,
    loadMore,
    shelfStore,
    setLightboxId,
    setLightboxLoading,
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
    filter,
    setFilter,
    stats,
    moveToGroup,
    updateItem,
    showToast,
    t,
    setSearchDraft,
    dependencies,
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
    marqueeActive,
    detailId,
    openDeleteConfirm,
    setSelection,
    clearSelection,
  } = input;

  /** 框选预览期间卡片也显示临时选中态（不写 store）。 */
  const effectiveSelected = useMemo(
    () => new Set(marqueePreview ?? selectedIds),
    [marqueePreview, selectedIds],
  );

  const fileItems = useMemo(() => {
    const files = items.filter((item) => item.kind !== "folder");
    if (fileSort === "default") return files;
    return [...files].sort((a, b) => {
      const at = Date.parse(a.created_at);
      const bt = Date.parse(b.created_at);
      return (Number.isNaN(bt) ? 0 : bt) - (Number.isNaN(at) ? 0 : at);
    });
  }, [fileSort, items]);




  const { imageItems, lightboxItem, navigateLightbox } = useShelfLightbox({
    showGroupBoard,
    items,
    itemsRef,
    lightboxId,
    total,
    groupSections,
    loadMore,
    store: shelfStore,
    setLightboxId,
    setLightboxLoading,
  });
  const folderChildCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const folder of folderItems) {
      counts.set(folder.id, folderChildCountOf(items, folder));
    }
    return counts;
  }, [folderItems, items]);

  /** 弹层/详情打开时，Esc 先交给它们；列表只处理“无弹层”的取消选择。 */
  const overlayOpen = Boolean(
    linkOpen ||
      textDraft ||
      clipOpen ||
      cleanupOpen ||
      targetsOpen ||
      confirmClear ||
      confirmDelete ||
      confirmCleanup ||
      locateConfirm ||
      batchLinkTargetIds !== null ||
      tagTargetIds !== null ||
      dedupOpen ||
      rulesOpen ||
      fileOpRequest ||
      pendingRecycle ||
      lightboxId,
  );


  // 空态必须区分「暂存架真空」与「当前筛选无结果」：stats.total 是未筛选总数。
  const {
    hasFilters,
    filterCount,
    filteredEmpty,
    clearFilters,
    copyFilesOf,
    copySelectedFiles,
    favoriteItems,
    favoriteSelected,
    moveSelectedToGroup,
  } = useShelfDerived({
    filter,
    setFilter,
    items,
    total,
    stats,
    selectedIds,
    moveToGroup,
    updateItem,
    showToast,
    t,
    setSearchDraft,
    dependencies,
  });

  const {
    contextActionsFor,
    deliverSelectedTo,
    dragIdsFor,
    onDragSettled,
    onDragError,
    runCleanupPreview,
    askCleanupNow,
    confirmCleanupNow,
  } = useShelfWorkspaceActions({
    dependencies,
    showToast,
    itemsRef,
    showGroupBoardRef,
    groupPagesRef,
    nonePageRef,
    resolveLoadedShelfItems,
    selectedIds,
    deliverableSelected,
    openFileOp,
    openDeleteConfirmForEntry,
    copyFilesOf,
    favoriteItems,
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
  });

  const focusedItem = focusId ? (items.find((item) => item.id === focusId) ?? null) : null;


  const stageFromFolder = async (paths: string[], groupId: string) => {
    if (groupId !== "none" && !groupsRef.current.some((group) => group.id === groupId)) {
      showToast("目标分区已不可用，请重新选择", { kind: "error" });
      return null;
    }
    try {
      const result = await addPaths(paths, copyOnAddRef.current ? "managed" : "reference", "manual", groupId);
      reportAdd(result, "已暂存");
      return result;
    } catch (e) {
      showToast(`暂存文件失败：${errorMessage(e)}`, { kind: "error" });
      return null;
    }
  };

  const renderShelfCard = (item: ShelfItem, variant: "default" | "folder-card") => (
    <ShelfItemCard
      key={item.id}
      item={item}
      layout={variant === "folder-card" ? "list" : view}
      variant={variant}
      childCount={
        variant === "folder-card" ? (folderChildCounts.get(item.id) ?? 0) : undefined
      }
      selected={effectiveSelected.has(item.id)}
      focused={focusId === item.id}
      thumbUrl={null}
      menuItems={itemMenuFor(item)}
      imageSource={dependencies.images}
      dragOut={dependencies.files.dragOut}
      onOpen={() => {
        if (variant === "folder-card" && openFolderBrowser(item)) return;
        // 打开详情同时保证该条在列表里有可见焦点；已在多选集合里时保留
        // 整个选择集合，不因为查看一条详情把批量操作清成单选。
        if (selectedIds.includes(item.id)) setFocusId(item.id);
        else selectOnly(item.id, visibleBoardItems);
        setDetail(item.id);
      }}
      onToggleSelect={() => selectToggle(item.id)}
      onSelectOnly={() => selectOnly(item.id, visibleBoardItems)}
      onSelectToggle={() => selectToggle(item.id)}
      onSelectRange={() => selectRange(item.id)}
      onContextMenu={(event) => openContextMenu(event, item, visibleBoardItems)}
      onInternalDragStart={(event) => internalDrag.start(event, dragIdsFor(item))}
      isClickSuppressed={internalDrag.shouldSuppressClick}
      onPreview={() => {
        if (variant !== "folder-card" || !openFolderBrowser(item)) setDetail(item.id);
      }}
      browseFolder={variant === "folder-card" && Boolean(dependencies.directoryBrowser && item.original_path)}
      onPreviewImage={item.kind === "image" ? () => setLightboxId(item.id) : undefined}
      dragEnabled={dependencies.files.nativeDragOut && canCopyItem(item)}
      dropInto={dropFolderId === item.id}
      resolveDragIds={() => dragIdsFor(item)}
      onDragSettled={onDragSettled}
      onDragError={onDragError}
    />
  );

  const { selectRange, selectVisibleItems, handleListKeyDown } = useShelfKeyboardNav({
    listRef,
    visibleBoardItems,
    itemsRef,
    selectedIdsRef,
    anchorRef,
    focusId,
    setFocusId,
    setSelection,
    clearSelection,
    selectOnly,
    selectToggle,
    marqueeActive,
    overlayOpen,
    detailId,
    setDetail,
    folderItems,
    openFolderBrowser,
    openDeleteConfirm,
    openDeleteConfirmForEntry,
    resolveLoadedShelfItems,
    copySelectedFiles,
    copyTextContents: (ids) => dependencies.files.copyTextContents(ids),
    showToast,
  });


  return {
    effectiveSelected,
    fileItems,
    imageItems,
    lightboxItem,
    navigateLightbox,
    folderChildCounts,
    overlayOpen,
    hasFilters,
    filterCount,
    filteredEmpty,
    clearFilters,
    copySelectedFiles,
    favoriteSelected,
    moveSelectedToGroup,
    contextActionsFor,
    deliverSelectedTo,
    dragIdsFor,
    onDragSettled,
    onDragError,
    runCleanupPreview,
    askCleanupNow,
    confirmCleanupNow,
    focusedItem,
    stageFromFolder,
    renderShelfCard,
    selectRange,
    selectVisibleItems,
    handleListKeyDown,
  };
}
