/**
 * 暂存架列表的键盘与焦点导航。
 *
 * 负责四件事，全部围绕「焦点 / 锚点 / 当前可见列表」：
 * - `focusCard`：把焦点条目滚进视野；
 * - `selectRange`：Shift 连选（锚点到目标的闭区间，替换选择）；
 * - `selectVisibleItems`：Ctrl/Cmd+A 全选当前可见项；
 * - `handleListKeyDown`：方向键、空格、回车、Delete、Esc 与 Ctrl/Cmd+C。
 *
 * 焦点（`focusId`）、锚点（`anchorRef`）、选择集都仍归组件持有——它们同时被渲染、
 * 右键菜单与框选读写，属于组件自己的事实源；这里只承接「按键怎么解释」。
 * 依赖以显式对象传入，等于把这一段的耦合面写清楚，便于后续再往里收状态。
 */
import { useCallback } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ShelfItem } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import type { ToastAction, ToastKind } from "../../store/useUiStore";
import { selectionRangeIds } from "./shelfSelection";

export interface ShelfKeyboardNavDeps {
  listRef: { current: HTMLDivElement | null };
  visibleBoardItems: readonly ShelfItem[] | undefined;
  itemsRef: { current: ShelfItem[] };
  selectedIdsRef: { current: string[] };
  anchorRef: { current: string | null };
  focusId: string | null;
  setFocusId: (id: string | null) => void;
  setSelection: (ids: string[], boardItems?: readonly ShelfItem[]) => void;
  clearSelection: () => void;
  selectOnly: (id: string, boardItems?: readonly ShelfItem[]) => void;
  selectToggle: (id: string) => void;
  /** 框选进行中：此时 Esc 交给 useShelfMarquee 取消，键盘层不能先清空选择。 */
  marqueeActive: boolean;
  /** 任一弹层/详情打开：Esc 优先交给它们。 */
  overlayOpen: boolean;
  detailId: string | null;
  setDetail: (id: string | null) => void;
  folderItems: readonly ShelfItem[];
  openFolderBrowser: (item: ShelfItem) => boolean;
  openDeleteConfirm: (ids: string[], includeProtected?: boolean) => void;
  openDeleteConfirmForEntry: (ids: string[]) => void;
  resolveLoadedShelfItems: (ids: readonly string[]) => ShelfItem[];
  copySelectedFiles: () => void;
  copyTextContents: (ids: string[]) => Promise<unknown>;
  showToast: (
    msg: string | null,
    opts?: { kind?: ToastKind; action?: ToastAction; code?: string; detail?: string },
  ) => void;
}

export interface ShelfKeyboardNav {
  focusCard: (id: string) => void;
  selectRange: (id: string) => void;
  selectVisibleItems: () => void;
  handleListKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

export function useShelfKeyboardNav(input: ShelfKeyboardNavDeps): ShelfKeyboardNav {
  const {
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
    copyTextContents,
    showToast,
  } = input;

  const focusCard = useCallback((id: string) => {
    const container = listRef.current;
    if (!container) return;
    const node = Array.from(
      container.querySelectorAll<HTMLElement>("[data-shelf-id]"),
    ).find((el) => el.dataset.shelfId === id);
    node?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const selectRange = useCallback(
    (id: string) => {
      const list = visibleBoardItems ?? itemsRef.current;
      const ids = selectionRangeIds(list, anchorRef.current, id);
      if (!ids) return;
      setSelection(ids, visibleBoardItems);
      setFocusId(id);
    },
    [setSelection, visibleBoardItems],
  );

  const selectVisibleItems = () => {
    const selectable = visibleBoardItems ?? itemsRef.current;
    const ids = [...new Set(selectable.map((item) => item.id))];
    setSelection(ids, visibleBoardItems);
    anchorRef.current = ids[0] ?? null;
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const target = event.target as Element | null;
    if (
      target?.closest?.(
        "input,textarea,select,[contenteditable='true'],button,a,[role='button']",
      )
    ) {
      return;
    }
    const list = visibleBoardItems ?? itemsRef.current;

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selectVisibleItems();
      return;
    }
    if (event.key === "Escape") {
      // 框选中按 Esc：交给 useShelfMarquee 取消，保留取消前的选择（不能先清空）。
      if (marqueeActive) return;
      if (overlayOpen) return;
      if (detailId) {
        event.preventDefault();
        setDetail(null);
        return;
      }
      if (selectedIdsRef.current.length > 0) {
        event.preventDefault();
        clearSelection();
        anchorRef.current = null;
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (list.length === 0) return;
      event.preventDefault();
      const current = focusId
        ? list.findIndex((item) => item.id === focusId)
        : -1;
      const next =
        event.key === "ArrowDown"
          ? Math.min(list.length - 1, current + 1)
          : Math.max(0, current - 1);
      const id = list[next].id;
      if (event.shiftKey) selectRange(id);
      else selectOnly(id, visibleBoardItems);
      setFocusId(id);
      focusCard(id);
      return;
    }
    const actionFocusId = focusId && (!visibleBoardItems || visibleBoardItems.some((item) => item.id === focusId))
      ? focusId
      : null;
    if (event.key === " " || event.key === "Spacebar") {
      if (!actionFocusId) return;
      event.preventDefault();
      selectToggle(actionFocusId);
      return;
    }
    if (event.key === "Enter") {
      if (!actionFocusId) return;
      event.preventDefault();
      const folder = folderItems.find((item) => item.id === actionFocusId);
      if (!folder || !openFolderBrowser(folder)) setDetail(actionFocusId);
      return;
    }
    if (event.key === "Delete") {
      const targetIds =
        selectedIdsRef.current.length > 0
          ? selectedIdsRef.current
          : actionFocusId
            ? [actionFocusId]
            : [];
      if (targetIds.length === 0) return;
      event.preventDefault();
      if (targetIds.length === 1) openDeleteConfirmForEntry(targetIds);
      else openDeleteConfirm(targetIds, false);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
      const ids = selectedIdsRef.current;
      if (ids.length === 0) return;
      event.preventDefault();
      const chosen = resolveLoadedShelfItems(ids);
      if (chosen.length === ids.length && chosen.every((item) => item.kind === "text" || item.kind === "link")) {
        void (async () => {
          try {
            await copyTextContents(chosen.map((item) => item.id));
            showToast("内容已复制", { kind: "success" });
          } catch (e) {
            showToast(`复制内容失败：${errorMessage(e)}`, { kind: "error" });
          }
        })();
        return;
      }
      copySelectedFiles();
    }
  };

  return { focusCard, selectRange, selectVisibleItems, handleListKeyDown };
}
