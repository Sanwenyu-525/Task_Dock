import { createElement, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { File as FileIcon } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { fsWindowsNewMenuCreate, fsWindowsNewMenuDismiss, fsWindowsNewMenuList } from "../../lib/bridge";
import type { WindowsNewMenuListing } from "../../lib/contracts/models/file-workspace";
import { errorMessage } from "../../lib/errors";
import { useUiStore } from "../../store/useUiStore";
import type { DropdownMenuItem } from "../ui/DropdownMenu";

export function useWindowsNewMenu(menuId: number | undefined, parent: string | undefined, refresh: (paths: string[]) => void) {
  const { t } = useLocale();
  const showToast = useUiStore((state) => state.showToast);
  const [loaded, setLoaded] = useState<{ menuId: number; listing: WindowsNewMenuListing | null }>();
  const claimed = useRef<string | undefined>(undefined);
  const available = menuId !== undefined && Boolean(parent) && isTauri();

  useEffect(() => {
    if (!available || menuId === undefined || !parent) return;
    let disposed = false;
    let session: string | undefined;
    const release = () => {
      if (session && claimed.current !== session) void fsWindowsNewMenuDismiss(session).catch(() => undefined);
    };
    void fsWindowsNewMenuList(parent).then(
      (listing) => {
        session = listing.session;
        if (disposed) release();
        else setLoaded({ menuId, listing });
      },
      () => { if (!disposed) setLoaded({ menuId, listing: null }); },
    );
    return () => {
      disposed = true;
      release();
    };
  }, [available, menuId, parent]);

  return useMemo(() => {
    if (!available || !parent) return {};
    if (loaded?.menuId !== menuId) return { status: t("fw.menu.windowsNewLoading") };
    const listing = loaded?.listing;
    if (!listing?.items.some((item) => item.id !== null && !item.disabled)) {
      return { status: t("fw.menu.windowsNewUnavailable") };
    }
    const run = async (id: number) => {
      if (claimed.current === listing.session) return;
      claimed.current = listing.session;
      try {
        await fsWindowsNewMenuCreate(listing.session, id);
      } catch (error) {
        showToast(t("fw.menu.windowsNewFailed", { error: errorMessage(error) }), { kind: "error" });
      } finally {
        refresh([parent]);
      }
    };
    const items: DropdownMenuItem[] = listing.items.map(({ id, label, disabled, iconDataUrl }, index) => id === null
      ? { key: `windows-separator-${index}`, separator: true }
      : {
        key: `windows-new-${id}`, label, disabled, onSelect: () => void run(id),
        icon: iconDataUrl
          ? createElement("img", { src: iconDataUrl, alt: "", width: 16, height: 16, draggable: false })
          : createElement(FileIcon, { size: 16 }),
      });
    return { items };
  }, [available, loaded, menuId, parent, refresh, showToast, t]);
}
