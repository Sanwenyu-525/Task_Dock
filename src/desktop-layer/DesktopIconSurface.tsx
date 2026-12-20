//! 接管原生桌面图标后的桌面层图标视图：四分区、真实 Shell 图标、选择 / 双击打开、
//! 右键菜单（任务快捷项 + Windows 原生 Shell 菜单）、文件操作、拖拽改分区、一键整理与
//! 双击空白隐身。状态拆为 `useIconMenus`（菜单）与 `useIconFileActions`（文件 / 分区操作），
//! 展示拆为 `DesktopIconZones` / `DesktopIconMenus` / `DesktopIconDialogs`。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  desktopLayerPromptOpen,
  desktopLayerSetHidden,
  type DesktopFileItem,
  type DesktopFiles,
} from "../lib/bridge/desktopLayer";
import {
  fsOpen,
  fsOpenWith,
  fsReveal,
  fsShowProperties,
} from "../lib/bridge/files";
import { shelfAddPaths } from "../lib/bridge/shelf";
import { reportError } from "../lib/errorReport";
import { useLocale } from "../hooks/useLocale";
import { CABIN_ZONES, type CabinZone } from "./cabin/cabinModel";
import DesktopIconDialogs from "./DesktopIconDialogs";
import DesktopIconMenus from "./DesktopIconMenus";
import DesktopIconZones from "./DesktopIconZones";
import { useIconFileActions } from "./useIconFileActions";
import { useIconMenus } from "./useIconMenus";
import {
  DOUBLE_CLICK_MS,
  MENU_GUARD_PX,
  zoneItems,
  type DragGuard,
  type DragState,
  type NewMenuItem,
} from "./iconSurfaceModel";

interface Props {
  files: DesktopFiles | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  /** 归类命令直接返回最新桌面文件时立即应用（省略时退回 onRefresh）。 */
  onFiles?: (files: DesktopFiles) => void;
}

export default function DesktopIconSurface({ files, loading, error, onRefresh, onFiles }: Props) {
  const { t } = useLocale();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dragItem, setDragItem] = useState<DragState | null>(null);
  const [dragOverZone, setDragOverZone] = useState<CabinZone | null>(null);
  const lastItemClick = useRef<{ id: string; at: number } | null>(null);
  const lastBlankClick = useRef(0);
  const dragGuard = useRef<DragGuard | null>(null);
  const suppressClickItem = useRef<string | null>(null);

  const actions = useIconFileActions({ files, onRefresh, onFiles });
  const {
    busy,
    toast,
    deleteConfirm,
    tidyPreview,
    dismissToast,
    setDeleteConfirm,
    setTidyPreview,
    runFileAction,
    copyOrCut,
    confirmDelete,
    pasteFiles,
    createFromNewMenu,
    movePathsToZone,
    openTidyPreview,
    confirmTidy,
  } = actions;
  const menus = useIconMenus(files);
  const {
    menu,
    blankMenu,
    menuLeft,
    menuTop,
    blankLeft,
    blankTop,
    closeAllMenus,
    openItemMenu,
    openBlankMenu,
    activateShellItem,
    markNewSessionConsumed,
  } = menus;

  const orderedItems = useMemo(() => {
    const output: DesktopFileItem[] = [];
    for (const zone of CABIN_ZONES) output.push(...zoneItems(files, zone.key));
    return output;
  }, [files]);

  useEffect(() => {
    // 桌面文件刷新后清掉已不存在的选中项，避免菜单指向过期路径。
    setSelected((previous) => {
      if (previous.size === 0) return previous;
      const alive = new Set((files?.items ?? []).map((item) => item.id));
      const next = new Set([...previous].filter((id) => alive.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [files]);

  const openItem = useCallback(async (item: DesktopFileItem) => {
    try {
      await fsOpen(item.path);
    } catch (cause) {
      reportError(cause, { operation: t("desktopLayer.cabin.openError") });
    }
  }, [t]);

  function selectItem(item: DesktopFileItem, event: ReactMouseEvent) {
    setSelected((previous) => {
      if (event.ctrlKey || event.metaKey) {
        const next = new Set(previous);
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        return next;
      }
      if (event.shiftKey && previous.size > 0) {
        const from = orderedItems.findIndex((candidate) => candidate.id === item.id);
        const anchorId = [...previous][previous.size - 1];
        const base = orderedItems.findIndex((candidate) => candidate.id === anchorId);
        const start = Math.min(base, from);
        const end = Math.max(base, from);
        const next = new Set(previous);
        for (let index = start; index >= 0 && index <= end; index += 1) {
          next.add(orderedItems[index].id);
        }
        return next;
      }
      return new Set([item.id]);
    });
  }

  function onItemClick(item: DesktopFileItem, event: ReactMouseEvent) {
    event.stopPropagation();
    if (suppressClickItem.current === item.id) {
      suppressClickItem.current = null;
      dragGuard.current = null;
      return;
    }
    if (dragGuard.current?.item.id === item.id) {
      dragGuard.current = null;
      return;
    }
    closeAllMenus();
    const now = Date.now();
    if (lastItemClick.current?.id === item.id && now - lastItemClick.current.at < DOUBLE_CLICK_MS) {
      lastItemClick.current = null;
      void openItem(item);
      return;
    }
    lastItemClick.current = { id: item.id, at: now };
    selectItem(item, event);
  }

  function onItemContextMenu(item: DesktopFileItem, event: ReactMouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const alreadySelected = selected.has(item.id);
    const nextSelected = alreadySelected ? selected : new Set([item.id]);
    if (!alreadySelected) setSelected(nextSelected);
    const paths = orderedItems
      .filter((candidate) => nextSelected.has(candidate.id))
      .map((candidate) => candidate.path);
    openItemMenu(item, paths.length > 0 ? paths : [item.path], event.clientX, event.clientY);
  }

  function onSurfaceClick(event: ReactMouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest(".dli-item, .dli-menu, .dli-confirm, .dli-toast")) return;
    if (dragGuard.current) {
      dragGuard.current = null;
      return;
    }
    closeAllMenus();
    setSelected(new Set());
    const now = Date.now();
    if (now - lastBlankClick.current < DOUBLE_CLICK_MS) {
      lastBlankClick.current = 0;
      void desktopLayerSetHidden(true).catch((cause) => {
        reportError(cause, { operation: t("desktopLayer.hide") });
      });
      return;
    }
    lastBlankClick.current = now;
  }

  function onSurfaceContextMenu(event: ReactMouseEvent) {
    event.preventDefault();
    const target = event.target as HTMLElement;
    if (target.closest(".dli-item, .dli-menu, .dli-confirm, .dli-toast")) return;
    setSelected(new Set());
    openBlankMenu(event.clientX, event.clientY);
  }

  async function runMenuAction(action: () => Promise<unknown>) {
    if (busy) return;
    closeAllMenus();
    await runFileAction(action, t("settings.desktopLayer.iconsFileOpError"));
  }

  function requestDelete(paths: string[]) {
    closeAllMenus();
    setTidyPreview(null);
    setDeleteConfirm({ paths });
  }

  function handleNewItem(session: string, entry: NewMenuItem) {
    if (entry.id == null || entry.disabled) return;
    markNewSessionConsumed(session);
    const id = entry.id;
    void runMenuAction(() => createFromNewMenu(session, id));
  }

  function onItemDragStart(item: DesktopFileItem, event: React.DragEvent<HTMLButtonElement>) {
    const paths = selected.has(item.id)
      ? orderedItems.filter((candidate) => selected.has(candidate.id)).map((candidate) => candidate.path)
      : [item.path];
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", paths.join("\n"));
    }
    closeAllMenus();
    setDragItem({ item, paths });
  }

  function onZoneDragOver(zone: CabinZone, event: React.DragEvent<HTMLElement>) {
    if (!dragItem) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    setDragOverZone(zone);
  }

  function onZoneDragLeave(zone: CabinZone, event: React.DragEvent<HTMLElement>) {
    const related = event.relatedTarget as Node | null;
    if (related && event.currentTarget.contains(related)) return;
    setDragOverZone((current) => (current === zone ? null : current));
  }

  function onZoneDrop(zone: CabinZone, event: React.DragEvent<HTMLElement>) {
    event.preventDefault();
    const dragging = dragItem;
    setDragItem(null);
    setDragOverZone(null);
    if (!dragging) return;
    void movePathsToZone(dragging.paths, zone);
  }

  function onItemPointerDown(item: DesktopFileItem, event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    suppressClickItem.current = null;
    dragGuard.current = { item, x: event.clientX, y: event.clientY };
  }

  function onItemPointerMove(item: DesktopFileItem, event: ReactPointerEvent<HTMLButtonElement>) {
    const guard = dragGuard.current;
    if (!guard || guard.item.id !== item.id) return;
    if (
      Math.abs(event.clientX - guard.x) > MENU_GUARD_PX ||
      Math.abs(event.clientY - guard.y) > MENU_GUARD_PX
    ) {
      suppressClickItem.current = item.id;
    }
  }

  function onItemPointerUp() {
    dragGuard.current = null;
  }

  return (
    <div
      className="dli-surface"
      data-testid="desktop-layer-icons"
      data-loading={loading ? true : undefined}
      onClick={onSurfaceClick}
      onContextMenu={onSurfaceContextMenu}
    >
      <DesktopIconZones
        files={files}
        loading={loading}
        error={error}
        busy={busy}
        selected={selected}
        dragItem={dragItem}
        dragOverZone={dragOverZone}
        onRefresh={onRefresh}
        onTidy={() => {
          closeAllMenus();
          openTidyPreview();
        }}
        onItemClick={onItemClick}
        onItemContextMenu={onItemContextMenu}
        onItemDragStart={onItemDragStart}
        onDragEnd={() => {
          setDragItem(null);
          setDragOverZone(null);
        }}
        onPointerDown={onItemPointerDown}
        onPointerMove={onItemPointerMove}
        onPointerUp={onItemPointerUp}
        onZoneDragOver={onZoneDragOver}
        onZoneDragLeave={onZoneDragLeave}
        onZoneDrop={onZoneDrop}
      />

      <DesktopIconMenus
        menu={menu}
        blankMenu={blankMenu}
        busy={busy}
        menuLeft={menuLeft}
        menuTop={menuTop}
        blankLeft={blankLeft}
        blankTop={blankTop}
        onOpen={(item) => void runMenuAction(() => fsOpen(item.path))}
        onOpenWith={(path) => void runMenuAction(() => fsOpenWith(path))}
        onReveal={(path) => void runMenuAction(() => fsReveal(path))}
        onShelf={(paths) => void runMenuAction(() => shelfAddPaths(paths, "reference", "drag"))}
        onRename={(path) => void runMenuAction(() => desktopLayerPromptOpen(path))}
        onCopyOrCut={(paths, cut) => void runMenuAction(() => copyOrCut(paths, cut))}
        onRequestDelete={requestDelete}
        onMoveZone={(paths, zone) => void runMenuAction(() => movePathsToZone(paths, zone))}
        onProperties={(path) => void runMenuAction(() => fsShowProperties(path))}
        onActivateShell={(entry) => void activateShellItem(entry)}
        onRefresh={() => void runMenuAction(async () => onRefresh())}
        onPaste={(clipboard) => void runMenuAction(() => pasteFiles(clipboard))}
        onNewItem={handleNewItem}
      />

      <DesktopIconDialogs
        deleteConfirm={deleteConfirm}
        tidyPreview={tidyPreview}
        toast={toast}
        busy={busy}
        onCancelDelete={() => setDeleteConfirm(null)}
        onConfirmDelete={() => void confirmDelete()}
        onCancelTidy={() => setTidyPreview(null)}
        onConfirmTidy={() => void confirmTidy()}
        onToastAction={() => {
          const action = toast?.onAction;
          dismissToast();
          action?.();
        }}
        onDismissToast={dismissToast}
      />
    </div>
  );
}