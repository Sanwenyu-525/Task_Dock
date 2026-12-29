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
} from "react";
import {
  desktopLayerPromptOpen,
  desktopLayerSetHidden,
  type DesktopFileItem,
  type DesktopFiles,
  type DesktopPartitionId,
} from "../lib/bridge/desktopLayer";
import {
  fsOpen,
  fsOpenWith,
  fsReveal,
  fsShowProperties,
} from "../lib/bridge/files";
import { shelfAddPaths } from "../lib/bridge/shelf";
import { desktopShellSystemAction } from "../lib/bridge/desktopShell";
import { reportError } from "../lib/errorReport";
import { errorMessage } from "../lib/errors";
import { useLocale } from "../hooks/useLocale";
import { partitionCatalog, visiblePartitions } from "./partitionCatalog";
import DesktopIconDialogs from "./DesktopIconDialogs";
import DesktopIconMenus from "./DesktopIconMenus";
import DesktopIconZones from "./DesktopIconZones";
import { useIconFileActions } from "./useIconFileActions";
import { layoutSnapshotUnavailable } from "./desktopLayoutContract";
import { useIconDrag } from "./useIconDrag";
import { useIconKeyboard } from "./useIconKeyboard";
import { useIconMarquee } from "./useIconMarquee";
import { useIconMenus } from "./useIconMenus";
import { useIconOverlays } from "./useIconOverlays";
import { useIconSelection } from "./useIconSelection";
import {
  directionalTargetFromSurface,
  edgeTargetFromSurface,
  pageTargetFromSurface,
} from "./iconSelectionNavigation";
import {
  DOUBLE_CLICK_MS,
  resolveViewPrefs,
  zoneItems,
  type NewMenuItem,
} from "./iconSurfaceModel";

import type { DragState } from "./iconSurfaceModel";

interface Props {
  /** 当前桌面场景：决定显示哪些分区（对齐原型场景分区）。 */
  scene?: string;
  collapsedByScene?: ReadonlySet<string>;
  onTogglePartition?: (key: string) => void;
  files: DesktopFiles | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  /** 归类命令直接返回最新桌面文件时立即应用（省略时退回 onRefresh）。 */
  onFiles?: (files: DesktopFiles, origin?: DesktopFiles) => void;
  /** 每次重载递增：用于刷新 Shell 叠标缓存。 */
  refreshKey?: number;
  /** 拖拽态同步给桌面层外层（左侧分区胶囊 / 暂存胶囊可作落点并高亮）。 */
  onDragChange?: (drag: DragState | null) => void;
}

export default function DesktopIconSurface({
  scene = "daily",
  collapsedByScene,
  onTogglePartition,
  files,
  loading,
  error,
  onRefresh,
  onFiles,
  refreshKey = 0,
  onDragChange,
}: Props) {
  const { t } = useLocale();
  const unavailable = layoutSnapshotUnavailable(files);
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
    showToast,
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
    undoLast,
    canUndo,
    createNewFolder,
    copyPath,
  } = actions;
  const menus = useIconMenus(unavailable ? null : files);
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
  const overlays = useIconOverlays(unavailable ? null : files, refreshKey);
  const catalog = useMemo(() => partitionCatalog(files), [files]);
  const visibleZones = useMemo(() => visiblePartitions(scene, catalog.entries), [scene, catalog]);
  const [localCollapsed, setLocalCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const collapsed = collapsedByScene ?? localCollapsed;
  const collapsedZones = useMemo(() => new Set(visibleZones.filter(zone =>
    collapsed.has(scene + ":" + zone.key)).map(zone => zone.key)), [visibleZones, collapsed, scene]);
  const togglePartition = (id: DesktopPartitionId) => {
    closeAllMenus();
    const key = scene + ":" + id;
    if (onTogglePartition) onTogglePartition(key);
    else setLocalCollapsed(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };
  const orderedItems = useMemo(() => {
    const output: DesktopFileItem[] = [];
    for (const zone of visibleZones) if (!collapsedZones.has(zone.key)) output.push(...zoneItems(files, zone.key));
    return output;
  }, [files, visibleZones, collapsedZones]);
  const orderedIds = useMemo(() => orderedItems.map((item) => item.id), [orderedItems]);
  const interactionEnabled = !unavailable && !busy && !deleteConfirm && !tidyPreview;

  const openItem = useCallback(async (item: DesktopFileItem) => {
    if (unavailable) return;
    try {
      await fsOpen(item.path);
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("desktopLayer.cabin.openError") });
    }
  }, [showToast, t, unavailable]);

  const dragApi = useIconDrag({
    files,
    enabled: !busy && !unavailable,
    resolvePaths: (item) =>
      selected.has(item.id)
        ? orderedItems.filter((candidate) => selected.has(candidate.id)).map((candidate) => candidate.path)
        : [item.path],
    onDragStart: closeAllMenus,
    onStaleLayout: () => { showToast(t("desktopLayer.layout.selectionChanged"), { kind: "warning" }); onRefresh(); },
    onReorder: (paths, target, placement) => {
      if (!unavailable) void reorderItems(paths, target, placement);
    },
    onMoveFolder: (paths, folder) => {
      if (!unavailable) void moveToFolder(paths, folder);
    },
    onMoveZone: (paths, zone) => {
      if (!unavailable) void movePathsToZone(paths, zone);
    },
    onShelf: (paths) => {
      if (!unavailable) void addPathsToShelf(paths);
    },
    onDragOut: (paths) => {
      if (!unavailable) void dragOutPaths(paths);
    },
  });

  useEffect(() => {
    onDragChange?.(dragApi.drag);
  }, [dragApi.drag, onDragChange]);
  useEffect(
    () => () => {
      onDragChange?.(null);
    },
    [onDragChange],
  );

  const marquee = useIconMarquee({
    enabled: interactionEnabled && viewPrefs.show_icons,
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

  function navigateEdge(edge: "first" | "last", extend: boolean) {
    const surface = surfaceRef.current;
    if (!surface) return;
    const targetId = edgeTargetFromSurface(surface, edge);
    if (targetId) selectForNavigation(targetId, extend);
  }

  function navigatePage(direction: "up" | "down", extend: boolean) {
    const surface = surfaceRef.current;
    if (!surface) return;
    const targetId = pageTargetFromSurface(surface, getCursorId(), direction);
    if (targetId) selectForNavigation(targetId, extend);
  }

  const typeaheadRef = useRef<{ buffer: string; at: number }>({ buffer: "", at: 0 });
  function navigateTypeahead(char: string) {
    const now = Date.now();
    let buffer = now - typeaheadRef.current.at > 800 ? char : `${typeaheadRef.current.buffer}${char}`;
    let matches = orderedItems.filter((item) => item.name.toLowerCase().startsWith(buffer.toLowerCase()));
    if (matches.length === 0 && buffer.length > 1) {
      buffer = char;
      matches = orderedItems.filter((item) => item.name.toLowerCase().startsWith(buffer.toLowerCase()));
    }
    typeaheadRef.current = { buffer, at: now };
    if (matches.length === 0) return;
    const cursorId = getCursorId();
    const cursorIndex = cursorId ? orderedIds.indexOf(cursorId) : -1;
    const next =
      matches.find((item) => orderedIds.indexOf(item.id) > cursorIndex) ?? matches[0];
    selectForNavigation(next.id, false);
  }

  function openSelectedMenuFromKeyboard() {
    const surface = surfaceRef.current;
    if (!surface) return;
    const target =
      orderedItems.find((item) => selected.has(item.id)) ??
      orderedItems.find((item) => item.id === getCursorId());
    if (!target) return;
    const node = surface.querySelector<HTMLElement>(
      `[data-item-id="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(target.id) : target.id}"]`,
    );
    const rect = node?.getBoundingClientRect();
    const x = rect ? rect.left + 6 : 48;
    const y = rect ? rect.bottom + 4 : 48;
    const paths = selected.size > 0
      ? orderedItems.filter((item) => selected.has(item.id)).map((item) => item.path)
      : [target.path];
    openItemMenu(target, paths, x, y);
  }

  function openSelectedProperties() {
    const path = orderedItems.find((item) => selected.has(item.id))?.path ?? orderedItems.find((item) => item.id === getCursorId())?.path;
    if (!path) return;
    void runMenuAction(() => fsShowProperties(path));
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
      if (!viewPrefs.show_icons) return;
      closeAllMenus();
      selectAll(orderedItems);
    },
    onOpen: openSelected,
    onDelete: requestDelete,
    onRename: renameSelected,
    onEscape: escapeSelection,
    onNavigate: navigateSelection,
    onRefresh: () => {
      closeAllMenus();
      onRefresh();
    },
    onHome: (extend) => navigateEdge("first", extend),
    onEnd: (extend) => navigateEdge("last", extend),
    onPage: navigatePage,
    onContextMenu: openSelectedMenuFromKeyboard,
    onProperties: openSelectedProperties,
    onUndo: undoLast,
    onNewFolder: () => void createNewFolder(),
    onTypeahead: navigateTypeahead,
  });

  useEffect(() => {
    // 桌面文件刷新、场景隐藏分区或关闭「显示桌面图标」后清掉不可见选中项，
    // 避免菜单 / 快捷键指向隐藏项。
    pruneSelection(viewPrefs.show_icons ? orderedItems : []);
  }, [orderedItems, pruneSelection, viewPrefs.show_icons]);

  useEffect(() => {
    if (!unavailable) return;
    closeAllMenus();
    clearSelection();
    setDeleteConfirm(null);
    setTidyPreview(null);
    lastItemClick.current = null;
  }, [unavailable, closeAllMenus, clearSelection, setDeleteConfirm, setTidyPreview]);

  function onItemClick(item: DesktopFileItem, event: ReactMouseEvent) {
    event.stopPropagation();
    if (unavailable) return;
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
    if (unavailable) return;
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
    if (unavailable) return;
    const target = event.target as HTMLElement;
    if (target.closest(".dli-item, .dli-menu, .dli-confirm, .dli-toast")) return;
    clearSelection();
    openBlankMenu(event.clientX, event.clientY);
  }

  async function runMenuAction(action: () => Promise<unknown>) {
    if (busy || unavailable) return;
    closeAllMenus();
    await runFileAction(action, t("settings.desktopLayer.iconsFileOpError"));
  }

  function requestDelete(paths: string[]) {
    if (unavailable) return;
    closeAllMenus();
    setTidyPreview(null);
    setDeleteConfirm({ paths });
  }

  function handleNewItem(session: string, entry: NewMenuItem) {
    if (unavailable || entry.id == null || entry.disabled) return;
    markNewSessionConsumed(session);
    const id = entry.id;
    void runMenuAction(() => createFromNewMenu(session, id));
  }

  return (
    <div
      ref={surfaceRef}
      className="dli-surface"
      data-testid="desktop-layer-icons"
      data-icon-size={viewPrefs.icon_size}
      data-show-icons={viewPrefs.show_icons ? "true" : "false"}
      data-loading={loading ? true : undefined}
      data-many-zones={visibleZones.length > 4 ? true : undefined}
      onClick={onSurfaceClick}
      onContextMenu={onSurfaceContextMenu}
      onPointerDown={marquee.onSurfacePointerDown}
    >
      <DesktopIconZones
        zones={visibleZones}
        collapsedZones={collapsedZones}
        onTogglePartition={togglePartition}
        scene={scene}
        files={files}
        loading={loading}
        error={error}
        busy={busy || unavailable}
        selected={selected}
        drag={dragApi.drag}
        viewPrefs={viewPrefs}
        overlays={overlays}
        onRefresh={onRefresh}
        onTidy={() => {
          if (unavailable) return;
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
        zones={catalog.entries}
        menu={unavailable ? null : menu}
        blankMenu={unavailable ? null : blankMenu}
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
        onSetSortBy={(sort) => {
          closeAllMenus();
          // 排序方式仅在自动排列下生效：选择排序时一并开启自动排列，避免点了无变化。
          void setViewPrefs({ sort_by: sort, auto_arrange: true });
        }}
        onToggleSortDirection={() => {
          closeAllMenus();
          const descending = viewPrefs.sort_desc ?? viewPrefs.sort_by === "date";
          void setViewPrefs({ sort_desc: !descending });
        }}
        onSetIconSize={(size) => {
          closeAllMenus();
          void setViewPrefs({ icon_size: size });
        }}
        onToggleShowIcons={() => {
          closeAllMenus();
          void setViewPrefs({ show_icons: !viewPrefs.show_icons });
        }}
        onOpen={(item) => void runMenuAction(() => fsOpen(item.path))}
        onOpenWith={(path) => void runMenuAction(() => fsOpenWith(path))}
        onReveal={(path) => void runMenuAction(() => fsReveal(path))}
        onShelf={(paths) => void runMenuAction(() => shelfAddPaths(paths, "reference", "drag"))}
        onRename={(path) => void runMenuAction(() => desktopLayerPromptOpen(path))}
        onCopyOrCut={(paths, cut) => void runMenuAction(() => copyOrCut(paths, cut))}
        onRequestDelete={requestDelete}
        onMoveZone={(paths, zone) => void runMenuAction(() => movePathsToZone(paths, zone))}
        onCopyPath={(path) => void runMenuAction(() => copyPath(path))}
        onProperties={(path) => void runMenuAction(() => fsShowProperties(path))}
        onOpenDisplaySettings={() =>
          void runMenuAction(() => desktopShellSystemAction("open_display_settings"))
        }
        onOpenPersonalizationSettings={() =>
          void runMenuAction(() => desktopShellSystemAction("open_personalization_settings"))
        }
        onActivateShell={(entry) => { if (!unavailable) void activateShellItem(entry); }}
        onRefresh={() => void runMenuAction(async () => onRefresh())}
        canUndo={canUndo}
        onUndo={() => {
          closeAllMenus();
          undoLast();
        }}
        onPaste={(clipboard) => void runMenuAction(() => pasteFiles(clipboard))}
        onPasteImage={() => void runMenuAction(() => pasteImageFromClipboard())}
        onNewItem={handleNewItem}
      />

      <DesktopIconDialogs
        deleteConfirm={unavailable ? null : deleteConfirm}
        tidyPreview={unavailable ? null : tidyPreview}
        toast={toast}
        busy={busy}
        onCancelDelete={() => setDeleteConfirm(null)}
        onConfirmDelete={() => { if (!unavailable) void confirmDelete(); }}
        onCancelTidy={() => setTidyPreview(null)}
        onConfirmTidy={() => { if (!unavailable) void confirmTidy(); }}
        onToastAction={() => {
          const action = toast?.onAction;
          dismissToast();
          if (!unavailable) action?.();
        }}
        onDismissToast={dismissToast}
      />
    </div>
  );
}