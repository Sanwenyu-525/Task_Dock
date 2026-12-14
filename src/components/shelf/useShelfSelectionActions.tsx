/**
 * 暂存架的「选中了什么」与「能做什么」。
 *
 * 三件事：把选中 ID 还原成已加载条目（含看板分区页）、按能力切四个子集供工具栏与
 * 右键菜单判断入口可用性、把「删除/右键/空白右键」统一成一次意图。子集计算本身
 * 在 `shelfSelection.ts` 里是纯函数，这里只负责读最新 ref 与组装菜单动作。
 */
import { useCallback } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Clipboard, FilePlus2, FolderPlus, ImageIcon, Link2, Type } from "lucide-react";

import type { ShelfItem } from "../../lib/contracts/models";
import { useUiStore } from "../../store/useUiStore";
import { shelfAddActions } from "./shelfAddActions";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import type { ShelfContextAction } from "./ShelfContextMenu";
import {
  contextMenuTargetIds,
  deriveShelfSelection,
  resolveLoadedShelfItems as resolveLoadedItems,
} from "./shelfSelection";
import { MAX_TRASH_BATCH } from "./shelfWorkspacePrefs";
import type { PendingDelete } from "./shelfWorkspaceText";

type UiState = ReturnType<typeof useUiStore.getState>;
type StoreState = ReturnType<ShelfDependencies["store"]["getState"]>;
type PageLike = { items: readonly ShelfItem[] };

export interface ShelfSelectionActionsDeps {
  setSelection: StoreState["setSelection"];
  toggleSelect: StoreState["toggleSelect"];
  /** Shift 连选锚点。 */
  anchorRef: { current: string | null };
  setFocusId: Dispatch<SetStateAction<string | null>>;
  items: ShelfItem[];
  itemsRef: { current: ShelfItem[] };
  selectedIds: string[];
  selectedIdsRef: { current: string[] };
  showGroupBoard: boolean;
  showGroupBoardRef: { current: boolean };
  groupPages: Record<string, PageLike>;
  groupPagesRef: { current: Record<string, PageLike> };
  nonePage: PageLike;
  nonePageRef: { current: PageLike };
  setContextMenu: Dispatch<
    SetStateAction<{ x: number; y: number; ids: string[]; mode: "items" | "add" } | null>
  >;
  setPendingDelete: Dispatch<SetStateAction<PendingDelete | null>>;
  setConfirmDelete: Dispatch<SetStateAction<boolean>>;
  showToast: UiState["showToast"];
  copyOnAdd: boolean;
  setCopyOnAdd: Dispatch<SetStateAction<boolean>>;
  pickAndAdd: (dirs: boolean) => Promise<void>;
  setLinkOpen: Dispatch<SetStateAction<boolean>>;
  setTextDraft: Dispatch<SetStateAction<boolean>>;
  clipOpen: boolean;
  toggleClipboardPicker: () => Promise<void>;
  pasteScreenshot: () => Promise<void>;
}

export function useShelfSelectionActions(input: ShelfSelectionActionsDeps) {
  const {
    setSelection,
    toggleSelect,
    anchorRef,
    setFocusId,
    items,
    itemsRef,
    selectedIds,
    selectedIdsRef,
    showGroupBoard,
    showGroupBoardRef,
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
    pickAndAdd,
    setLinkOpen,
    setTextDraft,
    clipOpen,
    toggleClipboardPicker,
    pasteScreenshot,
  } = input;

  // ── 选择语义（框选 / Ctrl / Shift / 键盘共用）──

  const selectOnly = useCallback(
    (id: string, boardItems?: readonly ShelfItem[]) => {
      setSelection([id], boardItems);
      anchorRef.current = id;
      setFocusId(id);
    },
    [setSelection],
  );

  const selectToggle = useCallback(
    (id: string) => {
      toggleSelect(id);
      anchorRef.current = id;
      setFocusId(id);
    },
    [toggleSelect],
  );

  /** 选区解析：默认读「最新 ref」里的全局条目与看板分区页，异步回调里也拿得到当前值。 */
  const resolveLoadedShelfItems = useCallback(
    (ids: readonly string[]) =>
      resolveLoadedItems(
        ids,
        itemsRef.current,
        showGroupBoardRef.current
          ? [...Object.values(groupPagesRef.current), nonePageRef.current]
          : [],
      ),
    [],
  );

  const fileOpSelected = resolveLoadedItems(
    selectedIds, items, showGroupBoard ? [...Object.values(groupPages), nonePage] : [],
  );
  const {
    groupable: groupableSelected,
    deliverable: deliverableSelected,
    movable: movableSelected,
    copyable: copyableSelected,
    copyLabel,
    copyHasManaged,
  } = deriveShelfSelection(fileOpSelected);

  const openDeleteConfirm = useCallback((ids: string[], includeProtected = false) => {
    let unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return;
    if (unique.length > MAX_TRASH_BATCH) {
      unique = unique.slice(0, MAX_TRASH_BATCH);
      showToast(`一次最多移除 ${MAX_TRASH_BATCH} 项，已取前 ${MAX_TRASH_BATCH} 项`, {
        kind: "warning",
      });
    }
    const chosen = resolveLoadedShelfItems(unique);
    setPendingDelete({
      ids: unique,
      includeProtected,
      hasFlags: chosen.some((item) => item.favorite || item.pinned),
      hasScene: chosen.some((item) => item.scene_id != null),
    });
    setConfirmDelete(true);
  }, [resolveLoadedShelfItems, showToast]);

  /** 单条受保护条目：与卡片「⋯」菜单一致，显式确认后可删；多选仍保守跳过。 */
  const openDeleteConfirmForEntry = useCallback(
    (ids: string[]) => {
      const single =
        ids.length === 1 ? resolveLoadedShelfItems(ids)[0] : undefined;
      const includeProtected = Boolean(
        single && (single.favorite || single.pinned || single.scene_id != null),
      );
      openDeleteConfirm(ids, includeProtected);
    },
    [openDeleteConfirm, resolveLoadedShelfItems],
  );

  /** 右键：已选条目上右键作用于整个选择集；未选中条目先改为单选。 */
  const openContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, item: ShelfItem, boardItems?: readonly ShelfItem[]) => {
      event.preventDefault();
      const selected = selectedIdsRef.current;
      const ids = contextMenuTargetIds(selected, item.id);
      if (!selected.includes(item.id)) selectOnly(item.id, boardItems);
      setFocusId(item.id);
      setContextMenu({ x: event.clientX, y: event.clientY, ids, mode: "items" });
    },
    [selectOnly],
  );

  /**
   * 列表空白处右键：打开与工具栏「更多添加方式」同一套菜单。
   * 卡片自己的右键菜单优先（卡片事件会冒泡到这里），按钮/输入/链接保持原生行为；
   * 只有真正的空白（网格行内空位、空态文字区）才拦截。
   */
  const openAddContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as Element | null;
    if (target?.closest?.("[data-shelf-id],button,input,textarea,select,a")) return;
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY, ids: [], mode: "add" });
  }, []);

  /** 空白右键菜单项：动作清单与工具栏下拉同源，这里只补图标与单选框样式。 */
  const addActionsFor = (): ShelfContextAction[] => {
    const icons: Record<string, ReactNode> = {
      file: <FilePlus2 size={13} aria-hidden="true" />,
      folder: <FolderPlus size={13} aria-hidden="true" />,
      link: <Link2 size={13} aria-hidden="true" />,
      text: <Type size={13} aria-hidden="true" />,
      clip: <Clipboard size={13} aria-hidden="true" />,
      screenshot: <ImageIcon size={13} aria-hidden="true" />,
    };
    return shelfAddActions({
      copyOnAdd,
      onPickFiles: () => void pickAndAdd(false),
      onPickFolder: () => void pickAndAdd(true),
      // 菜单项是「打开该输入」，不跟随工具栏的 toggle：已展开时再次选择不应关掉。
      onAddLink: () => setLinkOpen(true),
      onAddText: () => setTextDraft(true),
      onAddFromClipboard: () => {
        if (!clipOpen) void toggleClipboardPicker();
      },
      onPasteScreenshot: () => void pasteScreenshot(),
      onCopyOnAddChange: setCopyOnAdd,
    }).map((action): ShelfContextAction =>
      action.heading
        ? { key: action.key, label: action.label, disabled: true, onSelect: () => {} }
        : {
            key: action.key,
            label: action.label,
            icon: icons[action.key],
            checked: action.mode ? action.checked : undefined,
            onSelect: () => action.onSelect?.(),
          },
    );
  };

  return {
    selectOnly,
    selectToggle,
    resolveLoadedShelfItems,
    fileOpSelected,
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
  };
}
