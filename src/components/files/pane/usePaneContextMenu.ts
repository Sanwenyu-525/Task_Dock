import { useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, RefObject } from "react";
import { type FsEntry } from "../../../lib/bridge";
import { getDirState } from "../../../lib/filesWorkspace/dirCache";
import { joinPath, normalizePath, samePath } from "../../../lib/filesWorkspace/pathUtils";
import { tabTitle, useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import type { FileMenuContext, FileMenuSource } from "../fileContextMenu";

type UsePaneContextMenuArgs = {
  paneId: string;
  namingSource: () => FileMenuSource | null;
  listing: readonly FsEntry[] | null | undefined;
  bodyRef: RefObject<HTMLDivElement | null>;
  projectIdentity: string;
  projectIdentityRef: RefObject<string>;
  menuAvailableRef: RefObject<boolean>;
  probeSysFiles: () => void;
  pageActive: boolean;
  layoutEditMode: boolean;
  workspaceScope: string;
  activeTabId: string | null;
  dirPath: string;
  isActivePane: boolean;
  setFocusedPath: (path: string | null) => void;
};

/**
 * 右键菜单的会话状态与「上下文是否仍成立」校验。
 *
 * 菜单一打开就冻结当时的目录、选区、项目身份与跨窗格目标；任何一处不成立即关闭，
 * 避免菜单停留在过期上下文里执行危险动作。空态右键位置与正常菜单分离，互不污染。
 */
export function usePaneContextMenu({
  paneId,
  namingSource,
  listing,
  bodyRef,
  projectIdentity,
  projectIdentityRef,
  menuAvailableRef,
  probeSysFiles,
  pageActive,
  layoutEditMode,
  workspaceScope,
  activeTabId,
  dirPath,
  isActivePane,
  setFocusedPath,
}: UsePaneContextMenuArgs) {
  const store = useFilesWorkspaceStore;
  const [menu, setMenu] = useState<FileMenuContext | null>(null);
  const menuSessionRef = useRef(0);
  /** 空态窗格专用右键菜单位置：与正常目录的 menu 分离，避免两套菜单互相污染。 */
  const [emptyMenu, setEmptyMenu] = useState<{ x: number; y: number } | null>(null);
  const menuPathIndex = useRef<{ dir: string; listing: readonly FsEntry[]; paths: Set<string> } | null>(null);

  const indexMenuListing = (dir: string, items: readonly FsEntry[]) => {
    const previous = menuPathIndex.current;
    if (previous?.listing === items && previous.dir === dir) return previous.paths;
    const paths = new Set(items.map((item) => normalizePath(joinPath(dir, item.name)).toLowerCase()));
    menuPathIndex.current = { dir, listing: items, paths };
    return paths;
  };

  const captureMenu = (e: ReactMouseEvent, entry: FsEntry | null) => {
    const current = store.getState();
    const source = namingSource();
    if (!source) return;
    const paths = [...(current.selection[paneId]?.paths ?? [])];
    const target = e.target as HTMLElement;
    const listedPaths = indexMenuListing(source.dir, listing ?? []);
    const focusTarget = target.closest<HTMLElement>("[data-fw-path]") ?? bodyRef.current;
    // 文件行沿用列表 roving focus；临时 -1 只用于菜单关闭后的程序式恢复。
    if (focusTarget && !focusTarget.hasAttribute("tabindex")) focusTarget.tabIndex = -1;
    const targets = Object.entries(current.panes).flatMap(([targetPaneId, item]) => {
      const targetTab = item.tabs.find((candidate) => candidate.tabId === item.activeTabId);
      return targetPaneId !== paneId && targetTab?.path ? [{
        kind: "pane" as const, paneId: targetPaneId, tabId: targetTab.tabId,
        dir: targetTab.path, label: tabTitle(targetTab),
      }] : [];
    });
    setEmptyMenu(null);
    setMenu({ id: ++menuSessionRef.current, x: e.clientX, y: e.clientY, source, projectIdentity, entry: entry ? { ...entry } : null,
      selection: paths, targets, focusTarget,
      knownPaths: paths.filter((path) => listedPaths.has(normalizePath(path).toLowerCase())),
    });
  };

  const onEntryContextMenu = (e: ReactMouseEvent, entry: FsEntry) => {
    e.preventDefault();
    e.stopPropagation();
    const path = joinPath(dirPath, entry.name);
    const current = store.getState().selection[paneId]?.paths ?? [];
    if (!current.some((candidate) => samePath(candidate, path))) {
      store.getState().setSelection(paneId, [path], path);
    }
    setFocusedPath(path);
    store.getState().setActivePane(paneId);
    probeSysFiles();
    captureMenu(e, entry);
  };

  /** 空白菜单保留选区，但所有目录动作只使用 source.dir。 */
  const openBlankContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    store.getState().setActivePane(paneId);
    probeSysFiles();
    captureMenu(e, null);
  };
  const onBodyContextMenu = (e: ReactMouseEvent) => {
    if ((e.target as HTMLElement).closest("[data-fw-path]")) return;
    openBlankContextMenu(e);
  };
  const onEmptyContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    store.getState().setActivePane(paneId);
    setMenu(null);
    setEmptyMenu({ x: e.clientX, y: e.clientY });
  };

  const menuIsCurrent = (context: FileMenuContext) => {
    const current = store.getState();
    const source = context.source;
    const currentPane = current.panes[source.paneId];
    const currentTab = currentPane?.tabs.find((item) => item.tabId === source.tabId);
    if (!menuAvailableRef.current || context.projectIdentity !== projectIdentityRef.current || current.stateKey !== source.stateKey || current.activePaneId !== source.paneId ||
      currentPane?.activeTabId !== source.tabId || !currentTab || !samePath(currentTab.path, source.dir)) return false;
    const paths = current.selection[source.paneId]?.paths ?? [];
    if (paths.length !== context.selection.length || paths.some((path, index) => path !== context.selection[index])) return false;
    if (context.targets.some((target) => {
      const targetPane = current.panes[target.paneId];
      const targetTab = targetPane?.tabs.find((item) => item.tabId === target.tabId);
      return targetPane?.activeTabId !== target.tabId || !targetTab || !samePath(targetTab.path, target.dir);
    })) return false;
    const currentListing = getDirState(source.dir, currentTab.showHidden).listing;
    if (!currentListing) return true;
    const listedPaths = indexMenuListing(source.dir, currentListing);
    return context.knownPaths.every((path) => listedPaths.has(normalizePath(path).toLowerCase()));
  };

  useEffect(() => {
    if (!menu) {
      menuPathIndex.current = null;
      return;
    }
    const invalidate = () => { if (!menuIsCurrent(menu)) setMenu(null); };
    invalidate();
    return store.subscribe(invalidate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, store]);
  useEffect(() => {
    if (menu && (!pageActive || layoutEditMode || !menuIsCurrent(menu))) setMenu(null);
    if (!pageActive || layoutEditMode) setEmptyMenu(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu, pageActive, layoutEditMode, workspaceScope, projectIdentity, dirPath, listing]);
  useEffect(() => {
    setEmptyMenu(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceScope, projectIdentity, activeTabId, dirPath, isActivePane]);

  return {
    menu,
    setMenu,
    emptyMenu,
    setEmptyMenu,
    captureMenu,
    onEntryContextMenu,
    openBlankContextMenu,
    onBodyContextMenu,
    onEmptyContextMenu,
    menuIsCurrent,
  };
}
