import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ShelfItem } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import type { ShelfDropRoutingDeps } from "./useShelfDropRouting";

type ShowToast = ShelfDropRoutingDeps["showToast"];
type ContextMenuState = { x: number; y: number; ids: string[]; mode: "items" | "add" };

export interface ShelfFolderBrowserDeps {
  active: boolean;
  capsuleMode: boolean;
  fullViewVisible: boolean;
  targetsOpen: boolean;
  shelfStore: ShelfDependencies["store"];
  listRef: RefObject<HTMLDivElement | null>;
  setContextMenu: (next: ContextMenuState | null) => void;
  setDetail: (id: string | null) => void;
  dependencies: ShelfDependencies;
  relocateItem: (id: string, path: string) => Promise<ShelfItem>;
  showToast: ShowToast;
}

/** 固定文件夹内嵌浏览：进入/关闭浏览器、重新定位文件夹与滚动焦点恢复。 */
export function useShelfFolderBrowser({
  active,
  capsuleMode,
  fullViewVisible,
  targetsOpen,
  shelfStore,
  listRef,
  setContextMenu,
  setDetail,
  dependencies,
  relocateItem,
  showToast,
}: ShelfFolderBrowserDeps) {
  const [browsingFolder, setBrowsingFolder] = useState<ShelfItem | null>(null);
  const [folderRelocating, setFolderRelocating] = useState(false);
  const folderBrowserEpochRef = useRef(0);
  const folderRelocatingRef = useRef(false);
  const folderWorkspaceMountedRef = useRef(false);
  const folderReturnRef = useRef<{ id: string; scrollTop: number } | null>(null);

  useLayoutEffect(() => {
    folderWorkspaceMountedRef.current = true;
    return () => {
      folderWorkspaceMountedRef.current = false;
      folderBrowserEpochRef.current += 1;
    };
  }, [active, capsuleMode, fullViewVisible, shelfStore, targetsOpen]);

  useEffect(() => {
    if (browsingFolder || !active || !folderReturnRef.current || !listRef.current) return;
    const { id, scrollTop } = folderReturnRef.current;
    folderReturnRef.current = null;
    const list = listRef.current;
    list.scrollTop = scrollTop;
    const card = Array.from(list.querySelectorAll<HTMLElement>("[data-shelf-id]"))
      .find((element) => element.dataset.shelfId === id);
    (card?.querySelector<HTMLElement>(".shelf-item-name") ?? list).focus({ preventScroll: true });
  }, [active, browsingFolder]);

  const openFolderBrowser = (item: ShelfItem) => {
    if (!dependencies.directoryBrowser || !item.original_path) return false;
    folderBrowserEpochRef.current += 1;
    folderReturnRef.current = { id: item.id, scrollTop: listRef.current?.scrollTop ?? 0 };
    setContextMenu(null);
    setDetail(null);
    setBrowsingFolder(item);
    return true;
  };

  const closeFolderBrowser = () => {
    folderBrowserEpochRef.current += 1;
    setBrowsingFolder(null);
  };

  const relocateBrowsingFolder = async (item: ShelfItem) => {
    if (!active || !fullViewVisible || capsuleMode || targetsOpen || folderRelocatingRef.current) return;
    const epoch = folderBrowserEpochRef.current;
    const ownsBrowser = () => folderBrowserEpochRef.current === epoch;
    // 选择器和落库共用同一把锁，同拍第二次触发也不能进来。
    folderRelocatingRef.current = true;
    setFolderRelocating(true);
    try {
      const picked = await dependencies.files.pickPath(true);
      if (!picked || !ownsBrowser()) return;
      const current = await relocateItem(item.id, picked);
      if (!ownsBrowser()) return;
      setBrowsingFolder((folder) => ownsBrowser() && folder === item ? current : folder);
      showToast("已重新定位文件夹", { kind: "success" });
    } catch (e) {
      if (ownsBrowser()) showToast(`重新定位失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      folderRelocatingRef.current = false;
      if (folderWorkspaceMountedRef.current) setFolderRelocating(false);
    }
  };

  return {
    browsingFolder,
    folderRelocating,
    openFolderBrowser,
    closeFolderBrowser,
    relocateBrowsingFolder,
  };
}