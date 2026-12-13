import { useEffect } from "react";
import type { FsEntry } from "../../../lib/bridge";
import { moveBetweenGroupRows } from "../../../lib/filesWorkspace/fileGroups";
import { moveFocusIndex } from "../../../lib/filesWorkspace/marqueeSelection";
import { joinPath, samePath } from "../../../lib/filesWorkspace/pathUtils";
import { isFwDragging } from "../../../lib/filesWorkspace/interactions";
import { hasOverlay } from "../../../lib/overlayStack";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";

type GroupedGridRows = Parameters<typeof moveBetweenGroupRows>[0];

type UsePaneKeyboardFocusArgs = {
  pageActive: boolean;
  layoutEditMode: boolean;
  paneId: string;
  focusedPath: string | null;
  selectionAnchor: string | null | undefined;
  selectedPaths: string[];
  visibleEntries: readonly FsEntry[];
  groupedGridRows: GroupedGridRows | undefined;
  dirPath: string;
  viewMode: "list" | "grid";
  gridCols: number;
  setFocusedPath: (path: string | null) => void;
  onEntryActivate: (entry: FsEntry) => void;
};

/**
 * 键盘焦点与范围选择（仅活动窗格，且不抢占输入框/对话框/菜单）。
 *
 * 方向键按列表/网格/分组行推进焦点；Shift+方向扩展选区、Ctrl+方向只移动焦点、
 * 普通方向替换为单选；Escape 同步退出 roving focus，避免无选择时残留选中轮廓。
 */
export function usePaneKeyboardFocus({
  pageActive,
  layoutEditMode,
  paneId,
  focusedPath,
  selectionAnchor,
  selectedPaths,
  visibleEntries,
  groupedGridRows,
  dirPath,
  viewMode,
  gridCols,
  setFocusedPath,
  onEntryActivate,
}: UsePaneKeyboardFocusArgs) {
  const store = useFilesWorkspaceStore;

  useEffect(() => {
    if (!pageActive || layoutEditMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || hasOverlay("dialog")) return;
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.closest('[role="menu"]') ||
          target.isContentEditable)
      ) {
        return;
      }
      if (store.getState().activePaneId !== paneId || isFwDragging()) return;
      const key = e.key;
      if (key === "Enter" && target instanceof Element && target.closest('button, a[href], [role="button"]')) return;
      if (key === "Escape") {
        // 全局 Escape 已负责清空选区；这里同步退出 roving focus，
        // 避免无选择时仍残留一圈「像已选中」的键盘焦点轮廓。
        setFocusedPath(null);
        return;
      }
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(key)) {
        return;
      }
      if (!visibleEntries.length) return;
      const currentPath =
        focusedPath ??
        selectionAnchor ??
        selectedPaths[0] ??
        null;
      let currentIndex = currentPath
        ? visibleEntries.findIndex((entry) => samePath(joinPath(dirPath, entry.name), currentPath))
        : -1;
      if (currentIndex < 0) currentIndex = 0;

      if (key === "Enter") {
        const entry = visibleEntries[currentIndex];
        if (!entry) return;
        e.preventDefault();
        setFocusedPath(joinPath(dirPath, entry.name));
        onEntryActivate(entry);
        return;
      }

      const nextIndex = groupedGridRows && (key === "ArrowUp" || key === "ArrowDown")
        ? moveBetweenGroupRows(groupedGridRows, currentIndex, key === "ArrowDown" ? 1 : -1)
        : moveFocusIndex(currentIndex, key, visibleEntries.length, viewMode, gridCols);
      const next = visibleEntries[nextIndex];
      if (!next) return;
      e.preventDefault();
      const nextPath = joinPath(dirPath, next.name);
      setFocusedPath(nextPath);
      // Ctrl+方向只移动焦点；Shift+方向扩展选择；普通方向替换为单选。
      if (e.shiftKey && !(e.ctrlKey || e.metaKey)) {
        const anchor = selectionAnchor ?? currentPath ?? nextPath;
        let anchorIndex = visibleEntries.findIndex((entry) => samePath(joinPath(dirPath, entry.name), anchor));
        if (anchorIndex < 0) anchorIndex = currentIndex;
        const [lo, hi] = anchorIndex < nextIndex ? [anchorIndex, nextIndex] : [nextIndex, anchorIndex];
        const range = visibleEntries.slice(lo, hi + 1).map((entry) => joinPath(dirPath, entry.name));
        store.getState().setSelection(paneId, range, anchor);
      } else if (!(e.ctrlKey || e.metaKey)) {
        store.getState().setSelection(paneId, [nextPath], nextPath);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    pageActive,
    layoutEditMode,
    paneId,
    focusedPath,
    selectionAnchor,
    selectedPaths,
    visibleEntries,
    groupedGridRows,
    dirPath,
    viewMode,
    gridCols,
    store,
    setFocusedPath,
    onEntryActivate,
  ]);
}
