//! 接管原生桌面图标后，桌面层页面的只读桌面文件数据源。
//! 仅接管生效时读取；离开桌面前台后停止定时保活与事件订阅，回到桌面或手动刷新时重读。
//! 自动刷新复用 `file_workspace::watch`（`fs-dir-changed`），事件路径匹配当前桌面根目录后防抖重载。

import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  desktopLayerTouchDesktopWatch,
  type DesktopFiles,
} from "../lib/bridge/desktopLayer";
import { DIR_CHANGED_EVENT } from "../lib/filesWorkspace/dirCache";
import { useDesktopFilesSnapshot, type ApplyDesktopFiles } from "./useDesktopFilesSnapshot";

/** 目录监听保活间隔（watch 的 IDLE_TTL_MS 为 90s，30s 留足余量）。 */
export const DESKTOP_WATCH_TOUCH_MS = 30_000;
const RELOAD_DEBOUNCE_MS = 250;

export interface DesktopLayerIconsData {
  files: DesktopFiles | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
  /** 每次重载递增，供图标角标等派生数据失效重取。 */
  refreshKey: number;
  /** 命令已返回最新桌面文件时直接应用，避免等待下一轮重读。 */
  applyFiles: ApplyDesktopFiles;
}

function desktopDirKey(value: string): string {
  return value.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

export function useDesktopLayerIcons(active: boolean): DesktopLayerIconsData {
  const snapshot = useDesktopFilesSnapshot(active);
  const { files, reload } = snapshot;
  const rootsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const roots = [files?.user_desktop, files?.public_desktop]
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .map(desktopDirKey);
    rootsRef.current = new Set(roots);
  }, [files]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const touchWatch = () => {
      void desktopLayerTouchDesktopWatch().catch(() => {});
    };
    touchWatch();
    const touchTimer = window.setInterval(touchWatch, DESKTOP_WATCH_TOUCH_MS);
    void listen<{ path?: string }>(DIR_CHANGED_EVENT, (event) => {
      if (!alive) return;
      const changed = event.payload?.path;
      if (typeof changed !== "string" || changed.length === 0) return;
      const known = rootsRef.current;
      if (known.size === 0 || !known.has(desktopDirKey(changed))) return;
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (alive) reload();
      }, RELOAD_DEBOUNCE_MS);
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      window.clearInterval(touchTimer);
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      unlisten?.();
    };
  }, [active, reload]);

  return snapshot;
}