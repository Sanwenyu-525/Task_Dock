//! Windows 新建菜单：拉取菜单项、创建条目、关闭时释放会话。自绘菜单只消费 NewMenuState。

import { useCallback, useEffect, useRef, useState } from "react";
import type { useLocale } from "../../hooks/useLocale";
import type { DesktopFiles } from "../../lib/bridge/desktopLayer";
import {
  fsWindowsNewMenuCreate,
  fsWindowsNewMenuDismiss,
  fsWindowsNewMenuList,
} from "../../lib/bridge/files";
import { errorMessage } from "../../lib/errors";
import { type NewMenuItem } from "../iconSurfaceModel";
import type { CabinToast } from "./useCabinActions";

type T = ReturnType<typeof useLocale>["t"];

export interface NewMenuState {
  session: string | null;
  items: NewMenuItem[];
  loading: boolean;
  error: string | null;
}

interface Options {
  files: DesktopFiles | null;
  t: T;
  notify: (toast: CabinToast) => void;
  onRefresh: () => void;
}

export function useCabinNewMenu({ files, t, notify, onRefresh }: Options) {
  const [newMenu, setNewMenu] = useState<NewMenuState | null>(null);
  const newSessionRef = useRef<string | null>(null);

  // 卸载或菜单会话切换时释放尚未消费的 Windows 新建菜单会话。
  useEffect(() => {
    newSessionRef.current = newMenu?.session ?? null;
    return () => {
      const session = newSessionRef.current;
      if (session) void fsWindowsNewMenuDismiss(session).catch(() => {});
    };
  }, [newMenu?.session]);

  const openNewMenu = useCallback(async () => {
    const parent = files?.user_desktop ?? files?.public_desktop ?? null;
    if (!parent) {
      notify({ text: t("desktopLayer.cabin.opNewNoDesktop"), durationMs: 4500 });
      return;
    }
    setNewMenu({ session: null, items: [], loading: true, error: null });
    try {
      const listing = await fsWindowsNewMenuList(parent);
      setNewMenu({ session: listing.session, items: listing.items, loading: false, error: null });
    } catch (cause) {
      setNewMenu({ session: null, items: [], loading: false, error: errorMessage(cause) });
    }
  }, [files, notify, t]);

  const closeNewMenu = useCallback(() => {
    setNewMenu((previous) => {
      const session = previous?.session ?? null;
      if (session) void fsWindowsNewMenuDismiss(session).catch(() => {});
      return null;
    });
  }, []);

  const pickNewItem = useCallback(
    async (entry: NewMenuItem) => {
      if (!newMenu?.session || entry.id == null || entry.disabled) return;
      const session = newMenu.session;
      setNewMenu(null);
      try {
        await fsWindowsNewMenuCreate(session, entry.id);
        onRefresh();
      } catch (cause) {
        notify({ text: errorMessage(cause), durationMs: 4500 });
      }
    },
    [newMenu, notify, onRefresh],
  );

  return { newMenu, openNewMenu, closeNewMenu, pickNewItem };
}
