//! 接管原生桌面图标后的桌面层图标视图：四分区、真实 Shell 图标、选择 / 双击打开、
//! 右键菜单（任务快捷项 + Windows 原生 Shell 菜单）、文件操作、拖拽改分区、一键整理与
//! 双击空白隐身。状态拆为 `useIconMenus`（菜单）与 `useIconFileActions`（文件 / 分区操作），
//! 展示拆为 `DesktopIconZones` / `DesktopIconMenus` / `DesktopIconDialogs`。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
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
import { CABIN_ZONES } from "./cabin/cabinModel";
import DesktopIconDialogs from "./DesktopIconDialogs";
import DesktopIconMenus from "./DesktopIconMenus";
import DesktopIconZones from "./DesktopIconZones";
import { useIconFileActions } from "./useIconFileActions";
import { useIconDrag } from "./useIconDrag";
import { useIconKeyboard } from "./useIconKeyboard";
import { useIconMarquee } from "./useIconMarquee";
import { useIconMenus } from "./useIconMenus";
import { useIconOverlays } from "./useIconOverlays";
import { useIconSelection } from "./useIconSelection";
import { directionalTargetFromSurface } from "./iconSelectionNavigation";
import {
  DOUBLE_CLICK_MS,
  resolveViewPrefs,
  zoneItems,
  type NewMenuItem,
} from "./iconSurfaceModel";

interface Props {
  files: DesktopFiles | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  /** 归类命令直接返回最新桌面文件时立即应用（省略时退回 onRefresh）。 */
  onFiles?: (files: DesktopFiles) => void;
  /** 每次重载递增：用于刷新 Shell 叠标缓存。 */
  refreshKey?: number;
}

export default function DesktopIconSurface({
  files,
  loading,
  error,
  onRefresh,
  onFiles,
  refreshKey = 0,
}: Props) {
  const { t } = useLocale();
  const {
    selected,
    selectItem,
    beginMarquee,
    applyMarquee,
    endMarquee,
    selectAll,
    clearSelection,
    pruneSelection,
    selectForNavigation,
    getCursorId,
  } = useIconSelection();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const lastItemClick = useRef<{ id: string; at: number } | null>(null);
  const lastBlankClick = useRef(0);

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
    pasteImageFromClipboard,
    pasteShortcut,
    createFromNewMenu,
    movePathsToZone,
    reorderItems,
    setViewPrefs,
    moveToFolder,
    addPathsToShelf,
    dragOutPaths,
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

  const viewPrefs = useMemo(() => resolveViewPrefs(files), [files]);
  const overlays = useIconOverlays(files, refreshKey);
  const orderedItems = useMemo(() => {
    const output: DesktopFileItem[] = [];
    for (const zone of CABIN_ZONES) output.push(...zoneItems(files, zone.key));
    return output;
  }, [files]);
  const orderedIds = useMemo(() => orderedItems.map((item) => item.id), [orderedItems]);
  const interactionEnabled = !busy && !deleteConfirm && !tidyPreview;

  const openItem = useCallback(async (item: DesktopFileItem) => {
    try {
      await fsOpen(item.path);
    } catch (cause) {
      reportError(cause, { operation: t("desktopLayer.cabin.openError") });
    }
  }, [t]);

  const dragApi = useIconDrag({
    files,
    enabled: !busy,
    resolvePaths: (item) =>
      selected.has(item.id)
        ? orderedItems.filter((candidate) => selected.has(candidate.id)).map((candidate) => candidate.path)
        : [item.path],
    onDragStart: closeAllMenus,
    onReorder: (paths, target, placement) => {
      void reorderItems(paths, target, placement);
    },
    onMoveFolder: (paths, folder) => {
      void moveToFolder(paths, folder);
    },
    onMoveZone: (paths, zone) => {
      void movePathsToZone(paths, zone);
    },
    onShelf: (paths) => {
      void addPathsToShelf(paths);
    },
    onDragOut: (paths) => {
      void dragOutPaths(paths);
    },
  });

  const marquee = useIconMarquee({
    enabled: interactionEnabled,
    surfaceRef,
    onStart: (additive) => {
      closeAllMenus();
      beginMarquee(additive);
    },
    onSelect: applyMarquee,
    onEnd: endMarquee,
  });

  function navigateSelection(direction: Parameters<typeof directionalTargetFromSurface>[2], extend: boolean) {
    const surface = surfaceRef.current;
    if (!surface) return;
    const targetId = directionalTargetFromSurface(surface, getCursorId(), direction);
    if (targetId) selectForNavigation(targetId, extend);
  }

  function renameSelected(paths: string[]) {
    if (paths.length !== 1) return;
    closeAllMenus();
    void runFileAction(() => desktopLayerPromptOpen(paths[0]), t("settings.desktopLayer.iconsFileOpError"));
  }

  function openSelected() {
    closeAllMenus();
    for (const item of orderedItems) if (selected.has(item.id)) void openItem(item);
  }

  function escapeSelection(): boolean {
    if (menu || blankMenu) {
      closeAllMenus();
      return true;
    }
    if (selected.size > 0) {
      clearSelection();
      return true;
    }
    return false;
  }

  useIconKeyboard({
    enabled: interactionEnabled,
    getSelectedPaths: () =>
      orderedItems.filter((item) => selected.has(item.id)).map((item) => item.path),
    onCopy: (paths) => {
      closeAllMenus();
      void runFileAction(() => copyOrCut(paths, false), t("settings.desktopLayer.iconsFileOpError"));
    },
    onCut: (paths) => {
      closeAllMenus();
      void runFileAction(() => copyOrCut(paths, true), t("settings.desktopLayer.iconsFileOpError"));
    },
    onPaste: () => {
      closeAllMenus();
      void pasteShortcut();
    },
    onSelectAll: () => {
      closeAllMenus();
      selectAll(orderedItems);
    },
    onOpen: openSelected,
    onDelete: requestDelete,
    onRename: renameSelected,
    onEscape: escapeSelection,
    onNavigate: navigateSelection,
  });

  useEffect(() => {
    // 桌面文件刷新后清掉已不存在的选中项，避免菜单指向过期路径。
    pruneSelection(files?.items ?? []);
  }, [files, pruneSelection]);

  function onItemClick(item: DesktopFileItem, event: ReactMouseEvent) {
    event.stopPropagation();
    if (dragApi.shouldSuppressClick(item.id)) return;
    closeAllMenus();
    const now = Date.now();
    if (lastItemClick.current?.id === item.id && now - lastItemClick.current.at < DOUBLE_CLICK_MS) {
      lastItemClick.current = null;
      void openItem(item);
      return;
    }
    lastItemClick.current = { id: item.id, at: now };
    selectItem(item.id, orderedIds, event);
  }

  function onItemContextMenu(item: DesktopFileItem, event: ReactMouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const alreadySelected = selected.has(item.id);
    if (!alreadySelected) selectItem(item.id, orderedIds, {});
    const nextSelected = alreadySelected ? selected : new Set([item.id]);
    const paths = orderedItems
      .filter((candidate) => nextSelected.has(candidate.id))
      .map((candidate) => candidate.path);
    openItemMenu(item, paths.length > 0 ? paths : [item.path], event.clientX, event.clientY);
  }

  function onSurfaceClick(event: ReactMouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest(".dli-item, .dli-menu, .dli-confirm, .dli-toast")) return;
    if (dragApi.shouldSuppressClick() || marquee.shouldSuppressBlankClick()) return;
    closeAllMenus();
    clearSelection();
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
    clearSelection();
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

  return (
    <div
      ref={surfaceRef}
      className="dli-surface"
      data-testid="desktop-layer-icons"
      data-loading={loading ? true : undefined}
      onClick={onSurfaceClick}
      onContextMenu={onSurfaceContextMenu}
      onPointerDown={marquee.onSurfacePointerDown}
    >
      <DesktopIconZones
        files={files}
        loading={loading}
        error={error}
        busy={busy}
        selected={selected}
        drag={dragApi.drag}
        viewPrefs={viewPrefs}
        overlays={overlays}
        onRefresh={onRefresh}
        onTidy={() => {
          closeAllMenus();
          openTidyPreview();
        }}
        onItemClick={onItemClick}
        onItemContextMenu={onItemContextMenu}
        onItemPointerDown={dragApi.onItemPointerDown}
      />

      {marquee.rect ? (
        <div
          className="dli-marquee"
          data-testid="desktop-layer-marquee"
          style={marquee.rect}
        />
      ) : null}

      <DesktopIconMenus
        menu={menu}
        blankMenu={blankMenu}
        busy={busy}
        menuLeft={menuLeft}
        menuTop={menuTop}
        blankLeft={blankLeft}
        blankTop={blankTop}
        viewPrefs={viewPrefs}
        onToggleAutoArrange={() => {
          closeAllMenus();
          void setViewPrefs({ auto_arrange: !viewPrefs.auto_arrange });
        }}
        onToggleSnapGrid={() => {
          closeAllMenus();
          void setViewPrefs({ snap_to_grid: !viewPrefs.snap_to_grid });
        }}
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
        onPasteImage={() => void runMenuAction(() => pasteImageFromClipboard())}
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