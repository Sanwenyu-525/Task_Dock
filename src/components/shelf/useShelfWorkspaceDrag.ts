import type { Dispatch, RefObject, SetStateAction } from "react";
import type { UseLocaleResult } from "../../hooks/useLocale";
import type { ShelfDropTarget, ShelfGroup, ShelfItem } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import { useShelfDropRouting, type ShelfDropRoutingDeps } from "./useShelfDropRouting";
import { useShelfItemActions, type ShelfItemActionsDeps } from "./useShelfItemActions";
import {
  useShelfSelectionActions,
  type ShelfSelectionActionsDeps,
} from "./useShelfSelectionActions";
import {
  useShelfRecycleActions,
  type ShelfRecycleActionsDeps,
} from "./useShelfRecycleActions";
import { useShelfMarquee } from "../../hooks/useShelfMarquee";
import { useShelfInternalDrag } from "../../hooks/useShelfInternalDrag";

type ShelfStoreState = ReturnType<ShelfDependencies["store"]["getState"]>;
type ShowToast = ShelfDropRoutingDeps["showToast"];

export interface ShelfWorkspaceDragDeps {
  active: boolean;
  dependencies: ShelfDependencies;
  shelfStore: ShelfDependencies["store"];
  copyOnAdd: boolean;
  targetsOpen: boolean;
  groups: ShelfGroup[];
  filter: ShelfStoreState["filter"];
  showGroupBoard: boolean;
  itemsRef: ShelfSelectionActionsDeps["itemsRef"];
  dropTargetsRef: { current: ShelfDropTarget[] };
  trashHitRef: RefObject<HTMLDivElement | null>;
  dragOver: boolean;
  setDragOver: Dispatch<SetStateAction<boolean>>;
  dropFolderId: string | null;
  setDropFolderId: Dispatch<SetStateAction<string | null>>;
  externalGroupOverId: string | null;
  setExternalGroupOverId: Dispatch<SetStateAction<string | null>>;
  dropHintTarget: string | null;
  setDropHintTarget: Dispatch<SetStateAction<string | null>>;
  setExternalTrashOver: Dispatch<SetStateAction<boolean>>;
  setPendingRecycle: ShelfRecycleActionsDeps["setPendingRecycle"];
  setRecyclePreviewBusy: Dispatch<SetStateAction<boolean>>;
  fullViewVisible: boolean;
  capsuleMode: boolean;
  browsingFolder: ShelfItem | null;
  load: ShelfStoreState["load"];
  refreshMeta: ShelfStoreState["refreshMeta"];
  showToast: ShowToast;
  addPaths: ShelfStoreState["addPaths"];
  showDropReceipt: (ids: string[] | undefined, groupId: string) => void;
  reportAdd: ShelfItemActionsDeps["reportAdd"];
  addLink: ShelfItemActionsDeps["addLink"];
  addText: ShelfItemActionsDeps["addText"];
  addFromClipboard: ShelfItemActionsDeps["addFromClipboard"];
  relocateItem: ShelfItemActionsDeps["relocateItem"];
  moveToGroup: ShelfItemActionsDeps["moveToGroup"];
  updateItem: ShelfItemActionsDeps["updateItem"];
  linkDraft: string;
  setLinkDraft: ShelfItemActionsDeps["setLinkDraft"];
  setLinkOpen: ShelfItemActionsDeps["setLinkOpen"];
  textValue: string;
  setTextValue: ShelfItemActionsDeps["setTextValue"];
  setTextDraft: ShelfItemActionsDeps["setTextDraft"];
  clipOpen: boolean;
  setClipOpen: ShelfItemActionsDeps["setClipOpen"];
  setClipboardEntries: ShelfItemActionsDeps["setClipboardEntries"];
  setFileOpRequest: ShelfItemActionsDeps["setFileOpRequest"];
  setTab: ShelfItemActionsDeps["setTab"];
  toInboxBusy: boolean;
  setToInboxBusy: ShelfItemActionsDeps["setToInboxBusy"];
  setPendingDelete: ShelfSelectionActionsDeps["setPendingDelete"];
  setConfirmDelete: ShelfSelectionActionsDeps["setConfirmDelete"];
  setSelection: ShelfSelectionActionsDeps["setSelection"];
  toggleSelect: ShelfSelectionActionsDeps["toggleSelect"];
  anchorRef: ShelfSelectionActionsDeps["anchorRef"];
  setFocusId: ShelfSelectionActionsDeps["setFocusId"];
  items: ShelfItem[];
  selectedIds: string[];
  selectedIdsRef: ShelfSelectionActionsDeps["selectedIdsRef"];
  groupPages: ShelfSelectionActionsDeps["groupPages"];
  groupPagesRef: ShelfSelectionActionsDeps["groupPagesRef"];
  nonePage: ShelfSelectionActionsDeps["nonePage"];
  nonePageRef: ShelfSelectionActionsDeps["nonePageRef"];
  setContextMenu: ShelfSelectionActionsDeps["setContextMenu"];
  setCopyOnAdd: ShelfSelectionActionsDeps["setCopyOnAdd"];
  pasteScreenshot: ShelfSelectionActionsDeps["pasteScreenshot"];
  pendingRecycle: ShelfRecycleActionsDeps["pendingRecycle"];
  recycleBusy: boolean;
  setRecycleBusy: ShelfRecycleActionsDeps["setRecycleBusy"];
  restoreTrash: ShelfRecycleActionsDeps["restoreTrash"];
  retryShelfSync: ShelfRecycleActionsDeps["retryShelfSync"];
  listRef: RefObject<HTMLDivElement | null>;
  fileOpRequest: unknown;
  setMarqueePreview: Dispatch<SetStateAction<string[] | null>>;
  t: UseLocaleResult["t"];
}

/**
 * 暂存架交互编排：OS 文件拖入路由、添加入口动作、条目选择动作、
 * 回收站动作、矩形框选与 Alt+拖动应用内手势。
 */
export function useShelfWorkspaceDrag({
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
}: ShelfWorkspaceDragDeps) {
  // ── OS 文件拖入（统一拖放分发，仅本页签真实可见时认领；随卸载释放）──
  // 路由层见 useShelfDropRouting：会话状态、命中判定、分派与反馈都在那边，
  // 父层只消费渲染需要的落点提示、垃圾桶命中矩形与三个最新值镜像。
  const {
    dropBlocked,
    dropCueTarget,
    trashHitRect,
    copyOnAddRef,
    groupsRef,
    showGroupBoardRef: routingShowGroupBoardRef,
    overTargetId,
    targetsDragging,
  } = useShelfDropRouting({
    active,
    dependencies,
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
    shelfStore,
  });
  const {
    pickAndAdd: pickAndAddAction,
    submitLink,
    submitText,
    toggleClipboardPicker,
    addFromClip: addFromClipAction,
    openFileOp,
    relocateItemFlow,
    itemMenuFor,
  } = useShelfItemActions({
    dependencies,
    copyOnAdd,
    groups,
    showToast,
    addPaths,
    addLink,
    addText,
    addFromClipboard,
    relocateItem,
    moveToGroup,
    updateItem,
    reportAdd,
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
  });

  const {
    selectOnly,
    selectToggle,
    resolveLoadedShelfItems,
    groupable: groupableSelected,
    deliverable: deliverableSelected,
    movable: movableSelected,
    copyable: copyableSelected,
    copyLabel,
    copyHasManaged,
    openDeleteConfirm,
    openDeleteConfirmForEntry,
    openContextMenu,
    openAddContextMenu,
    addActionsFor,
  } = useShelfSelectionActions({
    setSelection,
    toggleSelect,
    anchorRef,
    setFocusId,
    items,
    itemsRef,
    selectedIds,
    selectedIdsRef,
    showGroupBoard,
    showGroupBoardRef: routingShowGroupBoardRef,
    groupPages,
    groupPagesRef,
    nonePage,
    nonePageRef,
    setContextMenu,
    setPendingDelete,
    setConfirmDelete,
    showToast,
    copyOnAdd,
    setCopyOnAdd,
    pickAndAdd: pickAndAddAction,
    setLinkOpen,
    setTextDraft,
    clipOpen,
    toggleClipboardPicker,
    pasteScreenshot,
  });

  const { onTrashClick, confirmRecycle, undoTrash, copyLightboxImage } = useShelfRecycleActions({
    selectedIdsRef,
    openDeleteConfirm,
    showToast,
    pendingRecycle,
    recycleBusy,
    setRecycleBusy,
    setPendingRecycle,
    dependencies,
    restoreTrash,
    retryShelfSync,
  });

  // ── 矩形框选：只写本地 state，松手才提交 selection ──
  const marquee = useShelfMarquee({
    containerRef: listRef,
    enabled:
      active &&
      fullViewVisible &&
      !capsuleMode &&
      !targetsOpen &&
      !fileOpRequest &&
      !pendingRecycle,
    onChange: (ids, _mode, phase) => {
      if (phase === "end") {
        setSelection(ids);
        setMarqueePreview(null);
        anchorRef.current = ids[0] ?? null;
        setFocusId(ids[0] ?? null);
        return;
      }
      setMarqueePreview(ids);
    },
    onCancel: () => setMarqueePreview(null),
    getBaseSelection: () => shelfStore.getState().selectedIds,
  });

  // ── Alt+拖动到垃圾桶 / 分区：应用内手势，不进入 OLE 拖出 ──
  const internalDrag = useShelfInternalDrag({
    enabled: active && fullViewVisible && !capsuleMode && !targetsOpen,
    getTrashRect: trashHitRect,
    onDrop: (ids) => openDeleteConfirmForEntry(ids),
    getGroupTarget: (x, y) => {
      const hit = document
        .elementsFromPoint(x, y)
        .find((el) => el instanceof HTMLElement && el.dataset.shelfGroupId !== undefined) as
        | HTMLElement
        | undefined;
      return hit?.dataset.shelfGroupId ?? null;
    },
    onGroupDrop: (ids, groupId) => {
      // 完整选择集交给 Store：文件夹由 Store 判定并返回 rejected，UI 统一提示，
      // 不再在 hook 层静默剔除（folder-only 松手后必须有反馈）。
      moveToGroup(ids, groupId)
        .then((report) => {
          if (report.rejected.length > 0) {
            showToast(t("shelf.group.folderRejected", { count: report.rejected.length }), {
              kind: "warning",
            });
          } else {
            showToast(groupId ? "已移动到分区" : "已移到未分组", { kind: "success" });
          }
        })
        .catch((e) => showToast(`移动分区失败：${errorMessage(e)}`, { kind: "error" }));
    },
  });

  return {
    dropBlocked,
    dropCueTarget,
    trashHitRect,
    copyOnAddRef,
    groupsRef,
    showGroupBoardRef: routingShowGroupBoardRef,
    overTargetId,
    targetsDragging,
    pickAndAdd: pickAndAddAction,
    submitLink,
    submitText,
    toggleClipboardPicker,
    addFromClip: addFromClipAction,
    openFileOp,
    relocateItemFlow,
    itemMenuFor,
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
    openContextMenu,
    openAddContextMenu,
    addActionsFor,
    onTrashClick,
    confirmRecycle,
    undoTrash,
    copyLightboxImage,
    marquee,
    internalDrag,
  };
}
