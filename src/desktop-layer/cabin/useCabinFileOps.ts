//! 桌面舱文件操作 hook：选区、右键菜单、暂存、分区归类、重命名、回收站删除与撤销、
//! Windows 新建菜单、分区内拖拽排序。组件只负责呈现与转发事件，异步业务流程集中在此。

import { useCallback, useEffect, useRef, useState } from "react";
import type { useLocale } from "../../hooks/useLocale";
import type { DesktopFileItem, DesktopFiles } from "../../lib/bridge/desktopLayer";
import type { CabinToast } from "./useCabinActions";
import {
  fsDeleteJobStart,
  fsDragOut,
  fsMoveJobStart,
  fsRename,
  fsUndoDeleteJobStart,
} from "../../lib/bridge/files";
import { shelfAddPaths } from "../../lib/bridge/shelf";
import { settleDesktopFileJob, desktopFileJobAttention } from "../desktopFileJobOutcome";
import { errorMessage } from "../../lib/errors";
import {
  applyZoneMoves,
  canMoveIntoFolder,
  reorderItemOrder,
  resolveViewPrefs,
} from "../iconSurfaceModel";
import { partitionLabelFor } from "../partitionCatalog";
import type { CabinZone } from "./cabinModel";
import {
  applyClickSelection,
  pruneSelection,
  renameDraft,
  selectedPaths,
  selectAllItems,
  validateRename,
  type RenameIssue,
  type SelectionModifiers,
} from "./cabinOpsModel";
import { useCabinDrag } from "./useCabinDrag";
import { useCabinNewMenu, type NewMenuState } from "./useCabinNewMenu";
import { replaceLayoutZones, replaceLayoutOrder, requireLayoutZone, layoutTicket, layoutReorderTicket, layoutWriteError, requireLayoutPaths, layoutSnapshotUnavailable } from "../desktopLayoutContract";
import type { ApplyDesktopFiles } from "../useDesktopFilesSnapshot";

export interface RenameState {
  item: DesktopFileItem;
  draft: string;
  selectStart: number;
  selectEnd: number;
  issue: RenameIssue | null;
}

export type { NewMenuState };

export interface ContextMenuState {
  x: number;
  y: number;
  paths: string[];
  single: DesktopFileItem | null;
}

type T = ReturnType<typeof useLocale>["t"];

interface Options {
  open: boolean;
  /** 搜索结果视图激活时不渲染网格、不响应文件操作快捷键。 */
  searchActive: boolean;
  files: DesktopFiles | null;
  /** 当前分区有序项。 */
  items: DesktopFileItem[];
  onFiles: ApplyDesktopFiles;
  onRefresh: () => void;
  openPath: (path: string) => void;
  /** 暂存成功后刷新暂存托盘数量与列表。 */
  onShelfChanged?: () => void;
  t: T;
  notify: (toast: CabinToast) => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    Boolean(
      target.closest(
        "input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='textbox']",
      ),
    )
  );
}

export function useCabinFileOps(options: Options) {
  const { open, searchActive, files, items, onFiles, onRefresh, openPath, onShelfChanged, t, notify } = options;
  const unavailable = layoutSnapshotUnavailable(files);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchorRef = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rename, setRename] = useState<RenameState | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  const newMenu = useCabinNewMenu({ files: unavailable ? null : files, t, notify, onRefresh });
  const { closeNewMenu } = newMenu;

  const selectedItemPaths = selectedPaths(items, selected);
  const enabled = open && !searchActive && !unavailable;

  const pushToast = useCallback(
    (text: string, action?: { label: string; onAction: () => void }) => {
      notify({
        text,
        actionLabel: action?.label,
        onAction: action?.onAction,
        durationMs: action ? 10_000 : 4500,
      });
    },
    [notify],
  );

  // 数据刷新后清理失效选区。
  useEffect(() => {
    const alive = new Set(items.map((item) => item.id));
    setSelected((previous) => pruneSelection(previous, alive));
  }, [items]);

  // ── 选区 ─────────────────────────────────────────────

  const onItemClick = useCallback(
    (item: DesktopFileItem, modifiers: SelectionModifiers) => {
      if (unavailable) return;
      const orderedIds = items.map((entry) => entry.id);
      setSelected((previous) => {
        const result = applyClickSelection(previous, item.id, orderedIds, modifiers, anchorRef.current);
        anchorRef.current = result.anchor;
        return result.next;
      });
    },
    [items, unavailable],
  );

  const clearSelection = useCallback(() => {
    anchorRef.current = null;
    setSelected((previous) => (previous.size === 0 ? previous : new Set()));
  }, []);

  const selectAll = useCallback(() => {
    const next = selectAllItems(items);
    anchorRef.current = items[0]?.id ?? null;
    setSelected(next);
  }, [items]);

  useEffect(() => {
    if (!unavailable) return;
    clearSelection();
    setCtxMenu(null);
    setRename(null);
    closeNewMenu();
  }, [unavailable, clearSelection, closeNewMenu]);

  const hasSelection = selected.size > 0;

  // ── 右键菜单 ─────────────────────────────────────────

  const closeContextMenu = useCallback(() => setCtxMenu(null), []);

  const openContextMenu = useCallback(
    (event: React.MouseEvent, item: DesktopFileItem) => {
      event.preventDefault();
      event.stopPropagation();
      if (unavailable) return;
      // 右键未选中项时先选中它；多选时菜单作用于当前选区。
      const isSelected = selected.has(item.id);
      const paths = isSelected && selected.size > 0 ? selectedPaths(items, selected) : [item.path];
      setSelected(isSelected ? selected : new Set([item.id]));
      anchorRef.current = item.id;
      closeNewMenu();
      setCtxMenu({
        x: event.clientX,
        y: event.clientY,
        paths,
        single: paths.length === 1 ? item : null,
      });
    },
    [items, selected, closeNewMenu, unavailable],
  );

  // ── 打开 / 暂存 / 分区归类 ────────────────────────────

  const openItem = useCallback(
    (item: DesktopFileItem) => {
      if (!unavailable) openPath(item.path);
    },
    [openPath, unavailable],
  );

  const addToShelf = useCallback(
    async (paths: string[], sourceKind: "manual" | "drag" = "manual") => {
      if (unavailable || busy || paths.length === 0) return;
      setBusy(true);
      try {
        const report = await shelfAddPaths(paths, "reference", sourceKind);
        const added = report?.added?.length ?? 0;
        const failed = report?.failed?.length ?? 0;
        if (failed > 0) pushToast(t("desktopLayer.cabin.opShelfPartial", { ok: added, failed }));
        else if (added > 0) pushToast(t("desktopLayer.cabin.opShelfAdded", { count: added }));
        if (added > 0) onShelfChanged?.();
      } catch (cause) {
        pushToast(errorMessage(cause));
      } finally {
        setBusy(false);
      }
    },
    [busy, pushToast, t, onShelfChanged, unavailable],
  );

  const moveToZone = useCallback(
    async (paths: string[], zone: CabinZone) => {
      if (busy || paths.length === 0) return;
      setBusy(true);
      try {
        const ticket = layoutTicket(files, "zone_overrides");
        requireLayoutPaths(files, paths);
        requireLayoutZone(files, zone);
        const previous = files?.zone_overrides ?? {};
        const next = applyZoneMoves(files, previous, paths, zone);
        const updated = await replaceLayoutZones(next, ticket);
        if (ticket.mode === "cas" || updated.layout_revisions !== undefined) onFiles(updated, files!);
        else onFiles(updated);
        pushToast(t("desktopLayer.cabin.opMovedZone", { zone: partitionLabelFor(files, zone, t) }));
        clearSelection();
      } catch (cause) {
        onRefresh();
        pushToast(layoutWriteError(cause, t));
      } finally {
        setBusy(false);
      }
    },
    [busy, files, pushToast, onFiles, onRefresh, t, clearSelection],
  );

  const moveToFolder = useCallback(
    async (paths: string[], folder: DesktopFileItem) => {
      if (unavailable || busy || paths.length === 0 || !folder.is_dir) return;
      if (!canMoveIntoFolder(paths, folder)) return;
      setBusy(true);
      try {
        const job = await settleDesktopFileJob(() => fsMoveJobStart(paths, folder.path, "rename"), onRefresh, t);
        const attention = desktopFileJobAttention(job, t);
        if (attention) pushToast(attention.text);
        else {
          pushToast(t("desktopLayer.cabin.opMovedFolder", { name: folder.name, count: job.ok }));
          clearSelection();
        }
      } catch (cause) {
        pushToast(errorMessage(cause));
      } finally {
        setBusy(false);
      }
    },
    [busy, t, pushToast, onRefresh, clearSelection, unavailable],
  );

  const dragOut = useCallback(
    async (paths: string[]) => {
      if (unavailable || paths.length === 0) return;
      try {
        await fsDragOut(paths);
      } catch (cause) {
        pushToast(errorMessage(cause));
      }
    },
    [pushToast, unavailable],
  );

  // ── 重命名 ───────────────────────────────────────────

  const startRename = useCallback((item: DesktopFileItem) => {
    if (unavailable) return;
    setCtxMenu(null);
    const draft = renameDraft(item.name);
    setRename({
      item,
      draft: draft.value,
      selectStart: draft.selectStart,
      selectEnd: draft.selectEnd,
      issue: null,
    });
  }, [unavailable]);

  const setRenameDraft = useCallback((draft: string) => {
    setRename((previous) => (previous ? { ...previous, draft, issue: null } : previous));
  }, []);

  const cancelRename = useCallback(() => setRename(null), []);

  const commitRename = useCallback(async () => {
    if (unavailable || !rename || busy) return;
    const item = rename.item;
    const validated = validateRename(rename.draft);
    if (!validated.ok) {
      setRename({ ...rename, issue: validated.issue });
      pushToast(
        validated.issue === "empty"
          ? t("desktopLayer.cabin.opRenameEmpty")
          : t("desktopLayer.cabin.opRenameInvalid"),
      );
      return;
    }
    if (validated.next === item.name) {
      setRename(null);
      return;
    }
    setBusy(true);
    try {
      await fsRename(item.path, validated.next);
      onRefresh();
      pushToast(t("desktopLayer.cabin.opRenamed", { name: validated.next }));
      setRename(null);
    } catch (cause) {
      // 失败保留输入并提示真实原因。
      setRename({ ...rename, issue: "invalid" });
      pushToast(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }, [rename, busy, pushToast, onRefresh, t, unavailable]);

  // ── 删除（回收站）与撤销 ──────────────────────────────

  const undoDelete = useCallback(
    async (jobId: string) => {
      try {
        const job = await settleDesktopFileJob(() => fsUndoDeleteJobStart(jobId), onRefresh, t);
        const attention = desktopFileJobAttention(job, t);
        if (attention) pushToast(attention.text);
        else pushToast(t("desktopLayer.cabin.opUndone", { count: job.ok }));
      } catch (cause) {
        pushToast(errorMessage(cause));
      }
    },
    [pushToast, onRefresh, t],
  );

  const requestDelete = useCallback(
    async (paths: string[]) => {
      if (unavailable || busy || paths.length === 0) return;
      setBusy(true);
      try {
        const job = await settleDesktopFileJob(() => fsDeleteJobStart(paths, false), onRefresh, t);
        const attention = desktopFileJobAttention(job, t);
        const text = attention?.text ?? t("desktopLayer.cabin.opDeleted", { count: job.ok });
        if (job.ok > 0 && job.canUndoDelete) {
          pushToast(text, {
            label: t("desktopLayer.cabin.opUndo"),
            onAction: () => void undoDelete(job.id),
          });
        } else pushToast(text);
        clearSelection();
      } catch (cause) {
        pushToast(errorMessage(cause));
      } finally {
        setBusy(false);
      }
    },
    [busy, pushToast, onRefresh, t, undoDelete, clearSelection, unavailable],
  );

  // ── 分区内排序 ───────────────────────────────────────

  const reorder = useCallback(
    async (paths: string[], target: DesktopFileItem, placement: "before" | "after") => {
      if (busy) return;
      if (resolveViewPrefs(files).auto_arrange) {
        pushToast(t("desktopLayer.cabin.opAutoArrangeLocked"));
        return;
      }
      setBusy(true);
      try {
        const ticket = layoutReorderTicket(files);
        requireLayoutPaths(files, [...paths, target.path]);
        const next = reorderItemOrder(files, paths, target, placement);
        const updated = await replaceLayoutOrder(next, ticket, "reorder");
        if (ticket.mode === "cas" || updated.layout_revisions !== undefined) onFiles(updated, files!);
        else onFiles(updated);
      } catch (cause) {
        onRefresh();
        pushToast(layoutWriteError(cause, t));
      } finally {
        setBusy(false);
      }
    },
    [busy, files, pushToast, onFiles, onRefresh, t],
  );

  // ── 拖拽 ─────────────────────────────────────────────

  const drag = useCabinDrag({
    files,
    enabled,
    resolvePaths: (item) =>
      selected.has(item.id) && selected.size > 0 ? selectedItemPaths : [item.path],
    onReorder: reorder,
    onStaleLayout: () => { pushToast(t("desktopLayer.layout.selectionChanged")); onRefresh(); },
    onMoveFolder: (paths, folder) => void moveToFolder(paths, folder),
    onMoveZone: moveToZone,
    onShelf: (paths) => void addToShelf(paths, "drag"),
    onDragOut: (paths) => void dragOut(paths),
  });

  // ── 键盘：Ctrl+A 全选、F2 重命名、Delete 删除、Enter 打开 ──
  // Esc 的层级（便签 → 文件选区 → 搜索 → 收舱）统一由桌面舱组件处理，避免多监听器顺序竞争。

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (modifier && !event.shiftKey && key === "a") {
        event.preventDefault();
        selectAll();
        return;
      }
      if (modifier) return;

      if (key === "f2") {
        if (selected.size === 1) {
          event.preventDefault();
          const item = items.find((entry) => entry.id === [...selected][0]);
          if (item) startRename(item);
        }
        return;
      }
      if (key === "delete") {
        if (selectedItemPaths.length > 0) {
          event.preventDefault();
          void requestDelete(selectedItemPaths);
        }
        return;
      }
      if (key === "enter") {
        if (selected.size === 1) {
          event.preventDefault();
          const item = items.find((entry) => entry.id === [...selected][0]);
          if (item) openItem(item);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    enabled,
    selected,
    items,
    selectedItemPaths,
    clearSelection,
    selectAll,
    startRename,
    requestDelete,
    openItem,
  ]);

  return {
    // 选区
    selected,
    selectedItemPaths,
    hasSelection,
    onItemClick,
    onBlankArea: clearSelection,
    selectAll,
    clearSelection,
    // 菜单
    ctxMenu: unavailable ? null : ctxMenu,
    openContextMenu,
    closeContextMenu,
    // 新建
    newMenu: unavailable ? null : newMenu.newMenu,
    openNewMenu: () => {
      if (unavailable) return;
      setCtxMenu(null);
      void newMenu.openNewMenu();
    },
    closeNewMenu: newMenu.closeNewMenu,
    pickNewItem: (entry: Parameters<typeof newMenu.pickNewItem>[0]) => { if (!unavailable) return newMenu.pickNewItem(entry); },
    // 重命名
    rename: unavailable ? null : rename,
    startRename,
    setRenameDraft,
    commitRename,
    cancelRename,
    // 拖拽
    drag: drag.drag,
    onItemPointerDown: drag.onItemPointerDown,
    shouldSuppressClick: drag.shouldSuppressClick,
    // 操作
    openItem,
    addToShelf,
    moveToZone,
    requestDelete,
    busy,
  };
}
