//! 托盘岛右键菜单与舞台尺寸：测量胶囊 / 菜单尺寸并上报托盘窗口舞台（底边锚定），
//! 同时管理右键菜单的开闭、延迟收起与外部点击 / Esc 关闭。

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { desktopShellSetIslandMetrics, type DesktopShellMetrics } from "../lib/bridge";
import { clampPopoverLeft } from "./dockModel";
import { runShellContextCommand } from "./shellContextActions";
import {
  buildShellContextSpec,
  type ShellContextItem,
  type ShellContextSpec,
  type ShellContextZone,
} from "./shellContextModel";

const CTX_CLOSE_DELAY_MS = 260;

interface UseTrayIslandContextMenuOptions {
  stageRef: RefObject<HTMLDivElement | null>;
  pillRef: RefObject<HTMLDivElement | null>;
  metrics: DesktopShellMetrics | null;
  refresh: () => Promise<DesktopShellMetrics | null>;
  /** 影响胶囊宽高的外部依赖（电量、磁盘、内存等百分比变化时重新测量）。 */
  measureDeps: unknown[];
  /** 主题化提示气泡需要占用的舞台扩展宽/高（与右键菜单取最大值）。 */
  tipExtra?: { w: number; h: number };
}

export interface TrayIslandContextMenu {
  ctxRef: RefObject<HTMLDivElement | null>;
  ctxSpec: ShellContextSpec | null;
  ctxStyle: CSSProperties | undefined;
  stageStyle: CSSProperties | undefined;
  /** 胶囊实测尺寸（CSS px），供提示气泡定位。 */
  pillSize: { w: number; h: number };
  /** 舞台宽度（CSS px），供提示气泡水平收敛。 */
  stageW: number;
  openContext: (zone: ShellContextZone, event: ReactMouseEvent<HTMLElement>) => void;
  handleCtxSelect: (item: ShellContextItem) => void;
  clearCtxCloseTimer: () => void;
  scheduleCtxClose: () => void;
  handleWindowPointerMove: (event: ReactMouseEvent<HTMLDivElement>) => void;
}

export function useTrayIslandContextMenu({
  stageRef,
  pillRef,
  metrics,
  refresh,
  measureDeps,
  tipExtra,
}: UseTrayIslandContextMenuOptions): TrayIslandContextMenu {
  const [pillSize, setPillSize] = useState({ w: 0, h: 0 });
  const [ctxMenu, setCtxMenu] = useState<{ zone: ShellContextZone; anchorDx: number } | null>(null);
  const [ctxSize, setCtxSize] = useState({ w: 0, h: 0 });
  const ctxRef = useRef<HTMLDivElement | null>(null);
  const ctxCloseTimerRef = useRef<number | null>(null);

  // 胶囊尺寸测量：右键菜单打开时舞台向上扩展承载菜单，并上报给 Rust 重排托盘窗口（底边锚定）。
  useEffect(() => {
    const el = pillRef.current;
    if (!el) return;
    let raf = 0;
    const report = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.ceil(rect.width);
      const h = Math.ceil(rect.height);
      if (w <= 0 || h <= 0) return;
      setPillSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(report);
      });
      observer.observe(el);
    }
    report();
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pillRef, ...measureDeps]);

  useEffect(() => {
    const el = ctxRef.current;
    if (!el) {
      setCtxSize((prev) => (prev.w === 0 && prev.h === 0 ? prev : { w: 0, h: 0 }));
      return;
    }
    let raf = 0;
    const report = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.ceil(rect.width);
      const h = Math.ceil(rect.height);
      if (w <= 0 || h <= 0) return;
      setCtxSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(report);
      });
      observer.observe(el);
    }
    report();
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [ctxMenu?.zone]);

  const ctxOpen = ctxMenu !== null;
  const ctxW = ctxOpen ? ctxSize.w : 0;
  const ctxH = ctxOpen ? ctxSize.h : 0;
  const extraTipW = tipExtra?.w ?? 0;
  const extraTipH = tipExtra?.h ?? 0;
  const stageW = pillSize.w > 0 ? Math.max(pillSize.w, ctxOpen ? ctxW + 24 : 0, extraTipW) : 0;
  const stageH =
    pillSize.h > 0
      ? pillSize.h + Math.max(ctxOpen && ctxH > 0 ? ctxH + 12 : 0, extraTipH)
      : 0;
  const stageStyle = pillSize.w > 0 ? { width: stageW, height: stageH } : undefined;

  useEffect(() => {
    if (stageW <= 0 || stageH <= 0) return;
    void desktopShellSetIslandMetrics(stageW, stageH).catch(() => {});
  }, [stageW, stageH]);

  const clearCtxCloseTimer = useCallback(() => {
    if (ctxCloseTimerRef.current !== null) {
      window.clearTimeout(ctxCloseTimerRef.current);
      ctxCloseTimerRef.current = null;
    }
  }, []);

  const scheduleCtxClose = useCallback(() => {
    clearCtxCloseTimer();
    ctxCloseTimerRef.current = window.setTimeout(() => {
      ctxCloseTimerRef.current = null;
      setCtxMenu(null);
    }, CTX_CLOSE_DELAY_MS);
  }, [clearCtxCloseTimer]);

  useEffect(() => clearCtxCloseTimer, [clearCtxCloseTimer]);

  const openContext = useCallback(
    (zone: ShellContextZone, event: ReactMouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      clearCtxCloseTimer();
      const stageRect = stageRef.current?.getBoundingClientRect();
      const rect = event.currentTarget.getBoundingClientRect();
      const dx =
        stageRect && rect.width > 0
          ? rect.left + rect.width / 2 - (stageRect.left + stageRect.width / 2)
          : 0;
      setCtxMenu({ zone, anchorDx: dx });
    },
    [clearCtxCloseTimer, stageRef],
  );

  const handleCtxSelect = useCallback(
    (item: ShellContextItem) => {
      setCtxMenu(null);
      if (!item.action) return;
      void runShellContextCommand(item.action, { refreshMetrics: refresh }).catch(() => {});
    },
    [refresh],
  );

  useEffect(() => {
    if (!ctxMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && typeof target.closest === "function" && target.closest(".ds-shell-ctx")) return;
      setCtxMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setCtxMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [ctxMenu]);

  const handleWindowPointerMove = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!ctxMenu) return;
      const target = event.target as HTMLElement | null;
      if (target && typeof target.closest === "function" && target.closest(".ds-shell-ctx, .ds-tray")) {
        clearCtxCloseTimer();
        return;
      }
      if (ctxCloseTimerRef.current === null) scheduleCtxClose();
    },
    [ctxMenu, clearCtxCloseTimer, scheduleCtxClose],
  );

  const ctxSpec = ctxMenu ? buildShellContextSpec(ctxMenu.zone, metrics) : null;
  let ctxStyle: CSSProperties | undefined;
  if (ctxMenu) {
    if (pillSize.w > 0 && ctxW > 0) {
      ctxStyle = { left: clampPopoverLeft(stageW, ctxW, ctxMenu.anchorDx), bottom: pillSize.h + 10 };
    } else {
      ctxStyle = { left: "50%", bottom: (pillSize.h || 56) + 10, transform: "translateX(-50%)" };
    }
  }

  return {
    ctxRef,
    ctxSpec,
    ctxStyle,
    stageStyle,
    pillSize,
    stageW,
    openContext,
    handleCtxSelect,
    clearCtxCloseTimer,
    scheduleCtxClose,
    handleWindowPointerMove,
  };
}