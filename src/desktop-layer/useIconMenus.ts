//! 桌面层图标视图的菜单状态：图标右键菜单 + Windows 原生菜单异步加载与释放、
//! 空白右键菜单（剪贴板读取 + Windows 新建菜单）、外部点击 / Esc 收起。

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "../hooks/useLocale";
import {
  desktopLayerClipboardImageInfo,
  desktopLayerShellMenuDismiss,
  desktopLayerShellMenuInvoke,
  desktopLayerShellMenuPrepare,
  type DesktopFileItem,
  type DesktopFiles,
  type DesktopShellMenuItem,
} from "../lib/bridge/desktopLayer";
import { clipboardReadFilesForPaste } from "../lib/bridge/clipboard";
import { fsWindowsNewMenuDismiss, fsWindowsNewMenuList } from "../lib/bridge/files";
import { errorMessage } from "../lib/errors";
import { reportError } from "../lib/errorReport";
import { desktopDirectory, type BlankMenuState, type ItemMenuState } from "./iconSurfaceModel";

export function useIconMenus(files: DesktopFiles | null) {
  const { t } = useLocale();
  const [menu, setMenu] = useState<ItemMenuState | null>(null);
  const [blankMenu, setBlankMenu] = useState<BlankMenuState | null>(null);
  const menuToken = useRef(0);
  const blankToken = useRef(0);
  const consumedSession = useRef<string | null>(null);
  const consumedNewSession = useRef<string | null>(null);

  const closeMenu = useCallback(() => {
    menuToken.current += 1;
    setMenu(null);
  }, []);

  const closeBlankMenu = useCallback(() => {
    blankToken.current += 1;
    setBlankMenu(null);
  }, []);

  const closeAllMenus = useCallback(() => {
    closeMenu();
    closeBlankMenu();
  }, [closeMenu, closeBlankMenu]);

  useEffect(() => {
    closeAllMenus();
  }, [files, closeAllMenus]);

  // 菜单关闭 / 切换或卸载时释放尚未消费的原生 Shell 菜单会话。
  useEffect(() => {
    const session = menu?.shellSession ?? null;
    return () => {
      if (session && consumedSession.current !== session) {
        void desktopLayerShellMenuDismiss(session).catch(() => {});
      }
    };
  }, [menu?.shellSession]);

  // 空白菜单关闭 / 切换或卸载时释放尚未消费的 Windows 新建菜单会话。
  useEffect(() => {
    const session = blankMenu?.newSession ?? null;
    return () => {
      if (session && consumedNewSession.current !== session) {
        void fsWindowsNewMenuDismiss(session).catch(() => {});
      }
    };
  }, [blankMenu?.newSession]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".dli-menu")) return;
      closeMenu();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu, closeMenu]);

  useEffect(() => {
    if (!blankMenu) return;
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".dli-menu")) return;
      closeBlankMenu();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeBlankMenu();
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [blankMenu, closeBlankMenu]);

  function openItemMenu(
    item: DesktopFileItem,
    paths: string[],
    x: number,
    y: number,
  ) {
    closeBlankMenu();
    const token = menuToken.current + 1;
    menuToken.current = token;
    consumedSession.current = null;
    setMenu({
      x,
      y,
      item,
      paths,
      token,
      shellSession: null,
      shellItems: [],
      shellLoading: true,
      shellError: null,
    });
    void desktopLayerShellMenuPrepare(paths).then(
      (listing) => {
        if (menuToken.current !== token) {
          void desktopLayerShellMenuDismiss(listing.session).catch(() => {});
          return;
        }
        setMenu((previous) =>
          previous && previous.token === token
            ? {
                ...previous,
                shellSession: listing.session,
                shellItems: listing.items,
                shellLoading: false,
              }
            : previous,
        );
      },
      (cause) => {
        if (menuToken.current !== token) return;
        setMenu((previous) =>
          previous && previous.token === token
            ? { ...previous, shellLoading: false, shellError: errorMessage(cause) }
            : previous,
        );
      },
    );
  }

  async function activateShellItem(entry: DesktopShellMenuItem) {
    if (!menu?.shellSession || entry.id == null || entry.disabled) return;
    const session = menu.shellSession;
    consumedSession.current = session;
    closeMenu();
    try {
      await desktopLayerShellMenuInvoke(session, entry.id);
    } catch (cause) {
      void desktopLayerShellMenuDismiss(session).catch(() => {});
      reportError(cause, { operation: t("settings.desktopLayer.iconsShellMenuInvokeError") });
    }
  }

  function openBlankMenu(x: number, y: number) {
    closeMenu();
    const desktopDir = desktopDirectory(files);
    const token = blankToken.current + 1;
    blankToken.current = token;
    consumedNewSession.current = null;
    setBlankMenu({
      x,
      y,
      token,
      clipboard: null,
      clipboardLoading: true,
      clipboardError: null,
      imageInfo: null,
      newSession: null,
      newItems: [],
      newLoading: Boolean(desktopDir),
      newError: desktopDir ? null : t("settings.desktopLayer.iconsDesktopDirMissing"),
    });
    void clipboardReadFilesForPaste().then(
      (clipboard) => {
        if (blankToken.current !== token) return;
        if (clipboard && clipboard.files.length > 0) {
          setBlankMenu((previous) =>
            previous && previous.token === token
              ? { ...previous, clipboard, clipboardLoading: false, imageInfo: null }
              : previous,
          );
          return;
        }
        // 文件剪贴板为空时再探测图片剪贴板；探测失败静默不显示图片粘贴入口。
        void desktopLayerClipboardImageInfo().then(
          (imageInfo) => {
            if (blankToken.current !== token) return;
            setBlankMenu((previous) =>
              previous && previous.token === token
                ? { ...previous, clipboard, clipboardLoading: false, imageInfo }
                : previous,
            );
          },
          () => {
            if (blankToken.current !== token) return;
            setBlankMenu((previous) =>
              previous && previous.token === token
                ? { ...previous, clipboard, clipboardLoading: false, imageInfo: null }
                : previous,
            );
          },
        );
      },
      (cause) => {
        if (blankToken.current !== token) return;
        setBlankMenu((previous) =>
          previous && previous.token === token
            ? {
                ...previous,
                clipboard: null,
                clipboardLoading: false,
                clipboardError: errorMessage(cause),
                imageInfo: null,
              }
            : previous,
        );
      },
    );
    if (desktopDir) {
      void fsWindowsNewMenuList(desktopDir).then(
        (listing) => {
          if (blankToken.current !== token) {
            void fsWindowsNewMenuDismiss(listing.session).catch(() => {});
            return;
          }
          setBlankMenu((previous) =>
            previous && previous.token === token
              ? {
                  ...previous,
                  newSession: listing.session,
                  newItems: listing.items,
                  newLoading: false,
                }
              : previous,
          );
        },
        (cause) => {
          if (blankToken.current !== token) return;
          setBlankMenu((previous) =>
            previous && previous.token === token
              ? { ...previous, newSession: null, newItems: [], newLoading: false, newError: errorMessage(cause) }
              : previous,
          );
        },
      );
    }
  }

  function markNewSessionConsumed(session: string) {
    consumedNewSession.current = session;
  }

  const menuLeft = menu ? Math.max(8, Math.min(menu.x, window.innerWidth - 300)) : 0;
  const menuTop = menu ? Math.max(8, Math.min(menu.y, window.innerHeight - 480)) : 0;
  const blankLeft = blankMenu ? Math.max(8, Math.min(blankMenu.x, window.innerWidth - 300)) : 0;
  const blankTop = blankMenu ? Math.max(8, Math.min(blankMenu.y, window.innerHeight - 420)) : 0;

  return {
    menu,
    blankMenu,
    menuLeft,
    menuTop,
    blankLeft,
    blankTop,
    closeMenu,
    closeBlankMenu,
    closeAllMenus,
    openItemMenu,
    openBlankMenu,
    activateShellItem,
    markNewSessionConsumed,
  };
}