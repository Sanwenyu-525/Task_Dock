//! Dock 窗口（`desktop-shell-dock`）：居中液态浮岛 —— 开始钮 + 任务视图 + 主区固定/运行中应用
//! + 「更多固定应用」溢出菜单 + 搜索入口；窗口不聚焦，点击不抢当前应用焦点。
//! 交互：固定项可拖拽重排、超出 8 个收进溢出菜单、悬停展示运行窗口预览、右键打开跳转列表。

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  desktopShellCloseAppWindows,
  desktopShellCloseMenu,
  desktopShellLaunch,
  desktopShellOpenMenu,
  desktopShellSetDockMetrics,
  desktopShellSetDockOrder,
  desktopShellSystemAction,
  onDesktopShellMenuVisibility,
  type DesktopShellApp,
} from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import DockContextMenu from "./DockContextMenu";
import DockHoverPreview from "./DockHoverPreview";
import DockOverflow from "./DockOverflow";
import ShellContextMenu from "./ShellContextMenu";
import { clampPopoverLeft, isPinnedDockApp, splitDockForDisplay } from "./dockModel";
import { runShellContextCommand } from "./shellContextActions";
import {
  buildShellContextSpec,
  type ShellContextItem,
  type ShellContextZone,
} from "./shellContextModel";
import ShellAppIcon from "./ShellAppIcon";
import ShellIcon from "./shellIcons";
import { useDockDrag } from "./useDockDrag";
import { useDockWave } from "./useDockWave";
import { useShellBackdrop } from "./useShellMetrics";
import { useShellData } from "./useShellData";
import { useShellTheme } from "./useShellTheme";
import type { UnlistenFn } from "@tauri-apps/api/event";

const PREVIEW_DELAY_MS = 300;
const PREVIEW_CLOSE_DELAY_MS = 160;
const MENU_CLOSE_DELAY_MS = 260;

function StartGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <rect x="4" y="4" width="7.2" height="7.2" rx="2" />
      <rect x="12.8" y="4" width="7.2" height="7.2" rx="2" opacity=".7" />
      <rect x="4" y="12.8" width="7.2" height="7.2" rx="2" opacity=".7" />
      <rect x="12.8" y="12.8" width="7.2" height="7.2" rx="2" />
    </svg>
  );
}

export default function Dock() {
  const { t } = useLocale();
  const { data, loading, error, refresh } = useShellData();
  const [menuOpen, setMenuOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [contextId, setContextId] = useState<string | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [shellCtx, setShellCtx] = useState<{ zone: ShellContextZone; anchorDx: number } | null>(null);
  const [overflowDx, setOverflowDx] = useState(0);
  const [anchorDx, setAnchorDx] = useState(0);
  const [pillSize, setPillSize] = useState({ w: 0, h: 0 });
  const [popSize, setPopSize] = useState({ w: 0, h: 0 });
  const [overflowSize, setOverflowSize] = useState({ w: 0, h: 0 });
  const [shellCtxSize, setShellCtxSize] = useState({ w: 0, h: 0 });
  const backdrop = useShellBackdrop("dock");
  const pillRef = useRef<HTMLDivElement | null>(null);
  const appsRef = useRef<HTMLSpanElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const overflowBtnRef = useRef<HTMLButtonElement | null>(null);
  const overflowPopRef = useRef<HTMLDivElement | null>(null);
  const shellCtxRef = useRef<HTMLDivElement | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const previewCloseTimerRef = useRef<number | null>(null);
  const contextCloseTimerRef = useRef<number | null>(null);
  useShellTheme();

  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    void onDesktopShellMenuVisibility((payload) => {
      setMenuOpen(Boolean(payload.open));
      // 菜单打开时刷新一次：同步用户在 Windows 任务栏里新固定/取消固定的应用。
      if (payload.open) void refresh();
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [refresh]);

  // 常驻 Dock 定时刷新：固定项增删与已运行应用窗口变化后无需打开菜单也能同步。
  // Rust 端固定目录按签名缓存；运行中窗口枚举轻量（可见顶层窗口）。
  useEffect(() => {
    const timer = window.setInterval(() => {
      void refresh();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const clearPreviewTimers = useCallback(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (previewCloseTimerRef.current !== null) {
      window.clearTimeout(previewCloseTimerRef.current);
      previewCloseTimerRef.current = null;
    }
  }, []);

  const clearContextCloseTimer = useCallback(() => {
    if (contextCloseTimerRef.current !== null) {
      window.clearTimeout(contextCloseTimerRef.current);
      contextCloseTimerRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      clearPreviewTimers();
      clearContextCloseTimer();
    },
    [clearPreviewTimers, clearContextCloseTimer],
  );

  const closePopovers = useCallback(() => {
    clearPreviewTimers();
    clearContextCloseTimer();
    setPreviewId(null);
    setContextId(null);
    setOverflowOpen(false);
    setShellCtx(null);
  }, [clearPreviewTimers, clearContextCloseTimer]);

  const apps = data?.dock ?? [];
  const handleReorder = useCallback(
    async (pinnedIds: string[]) => {
      try {
        await desktopShellSetDockOrder(pinnedIds);
        await refresh();
      } catch {
        // 保存失败时保留后端原始顺序，不伪造成功。
      }
    },
    [refresh],
  );
  const dockDrag = useDockDrag({ apps, appsRef, onReorder: handleReorder });
  const allDockApps = dockDrag.orderedApps;
  const { visible: dockApps, overflow: overflowApps } = splitDockForDisplay(allDockApps);
  const overflowVisible = overflowOpen && overflowApps.length > 0;
  useDockWave(appsRef, dockApps.length, dockDrag.draggingId !== null);

  useEffect(() => {
    if (!dockDrag.draggingId) return;
    clearPreviewTimers();
    clearContextCloseTimer();
    setPreviewId(null);
    setContextId(null);
    setOverflowOpen(false);
    setShellCtx(null);
  }, [dockDrag.draggingId, clearPreviewTimers, clearContextCloseTimer]);

  useEffect(() => {
    if (overflowApps.length === 0 && overflowOpen) setOverflowOpen(false);
  }, [overflowApps.length, overflowOpen]);

  // 胶囊尺寸测量：舞台高度 = 胶囊 + 悬停预览 / 右键菜单展开区域，并上报给 Rust 重排窗口。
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
  }, [dockApps.length, loading, error]);

  const contextApp = contextId ? allDockApps.find((app) => app.target_id === contextId) ?? null : null;
  const previewApp = previewId ? allDockApps.find((app) => app.target_id === previewId) ?? null : null;

  useEffect(() => {
    const el = popRef.current;
    if (!el) {
      setPopSize((prev) => (prev.w === 0 && prev.h === 0 ? prev : { w: 0, h: 0 }));
      return;
    }
    let raf = 0;
    const report = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.ceil(rect.width);
      const h = Math.ceil(rect.height);
      if (w <= 0 || h <= 0) return;
      setPopSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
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
  }, [contextApp?.target_id, previewApp?.target_id]);

  useEffect(() => {
    const el = overflowPopRef.current;
    if (!el) {
      setOverflowSize((prev) => (prev.w === 0 && prev.h === 0 ? prev : { w: 0, h: 0 }));
      return;
    }
    let raf = 0;
    const report = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.ceil(rect.width);
      const h = Math.ceil(rect.height);
      if (w <= 0 || h <= 0) return;
      setOverflowSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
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
  }, [overflowVisible, overflowApps.length]);

  useEffect(() => {
    const el = shellCtxRef.current;
    if (!el) {
      setShellCtxSize((prev) => (prev.w === 0 && prev.h === 0 ? prev : { w: 0, h: 0 }));
      return;
    }
    let raf = 0;
    const report = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.ceil(rect.width);
      const h = Math.ceil(rect.height);
      if (w <= 0 || h <= 0) return;
      setShellCtxSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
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
  }, [shellCtx?.zone]);

  const popOpen = Boolean(contextApp || previewApp);
  const shellCtxOpen = shellCtx !== null;
  const popW = popOpen ? popSize.w : 0;
  const popH = popOpen ? popSize.h : 0;
  const overflowW = overflowVisible ? overflowSize.w : 0;
  const overflowH = overflowVisible ? overflowSize.h : 0;
  const shellCtxW = shellCtxOpen ? shellCtxSize.w : 0;
  const shellCtxH = shellCtxOpen ? shellCtxSize.h : 0;
  const stageW =
    pillSize.w > 0
      ? Math.max(
          pillSize.w,
          popOpen ? popW + 24 : 0,
          overflowVisible ? overflowW + 24 : 0,
          shellCtxOpen ? shellCtxW + 24 : 0,
        )
      : 0;
  const extraH = Math.max(
    popOpen && popH > 0 ? popH + 12 : 0,
    overflowVisible && overflowH > 0 ? overflowH + 12 : 0,
    shellCtxOpen && shellCtxH > 0 ? shellCtxH + 12 : 0,
  );
  const stageH = pillSize.h > 0 ? pillSize.h + extraH : 0;

  useEffect(() => {
    if (stageW <= 0 || stageH <= 0) return;
    void desktopShellSetDockMetrics(stageW, stageH).catch(() => {});
  }, [stageW, stageH]);

  let popStyle: CSSProperties | undefined;
  if (popOpen) {
    if (pillSize.w > 0 && popW > 0) {
      popStyle = { left: clampPopoverLeft(stageW, popW, anchorDx), bottom: pillSize.h + 10 };
    } else {
      popStyle = { left: "50%", bottom: (pillSize.h || 56) + 10, transform: "translateX(-50%)" };
    }
  }
  let overflowStyle: CSSProperties | undefined;
  if (overflowVisible) {
    if (pillSize.w > 0 && overflowW > 0) {
      overflowStyle = { left: clampPopoverLeft(stageW, overflowW, overflowDx), bottom: pillSize.h + 10 };
    } else {
      overflowStyle = { left: "50%", bottom: (pillSize.h || 56) + 10, transform: "translateX(-50%)" };
    }
  }
  let shellCtxStyle: CSSProperties | undefined;
  if (shellCtx) {
    if (pillSize.w > 0 && shellCtxW > 0) {
      shellCtxStyle = { left: clampPopoverLeft(stageW, shellCtxW, shellCtx.anchorDx), bottom: pillSize.h + 10 };
    } else {
      shellCtxStyle = { left: "50%", bottom: (pillSize.h || 56) + 10, transform: "translateX(-50%)" };
    }
  }
  const shellCtxSpec = shellCtx ? buildShellContextSpec(shellCtx.zone, null) : null;
  const stageStyle = pillSize.w > 0 ? { width: stageW, height: stageH } : undefined;

  const toggleOverflow = useCallback(() => {
    if (overflowVisible) {
      setOverflowOpen(false);
      return;
    }
    clearPreviewTimers();
    clearContextCloseTimer();
    setPreviewId(null);
    setContextId(null);
    setShellCtx(null);
    const pillRect = pillRef.current?.getBoundingClientRect();
    const rect = overflowBtnRef.current?.getBoundingClientRect();
    setOverflowDx(pillRect && rect ? rect.left + rect.width / 2 - (pillRect.left + pillRect.width / 2) : 0);
    setOverflowOpen(true);
  }, [overflowVisible, clearPreviewTimers, clearContextCloseTimer]);

  const toggleMenu = useCallback(async () => {
    closePopovers();
    try {
      if (menuOpen) await desktopShellCloseMenu();
      else await desktopShellOpenMenu(false);
    } catch {
      // 失败由 Rust 状态与事件兜底；Dock 不弹窗，保持安静降级。
    }
  }, [menuOpen, closePopovers]);

  const openSearch = useCallback(async () => {
    closePopovers();
    try {
      await desktopShellOpenMenu(true);
    } catch {
      // 同上：打开失败保持静默，不遮挡桌面。
    }
  }, [closePopovers]);

  const openTaskView = useCallback(() => {
    closePopovers();
    void desktopShellSystemAction("task_view").catch(() => {});
  }, [closePopovers]);

  const launch = useCallback(
    async (targetId: string) => {
      closePopovers();
      try {
        await desktopShellLaunch(targetId);
      } catch {
        // 启动错误在开始菜单内展示；Dock 点击由系统错误提示兜底（不打断桌面）。
      }
    },
    [closePopovers],
  );

  const focusWindow = useCallback(
    (_app: DesktopShellApp, hwnd: number) => {
      closePopovers();
      void desktopShellLaunch(`running:hwnd:${hwnd}`).catch(() => {});
    },
    [closePopovers],
  );

  const launchFromMenu = useCallback(
    (app: DesktopShellApp) => {
      void launch(app.target_id);
    },
    [launch],
  );

  const closeWindows = useCallback(
    (app: DesktopShellApp, hwnd: number | null) => {
      closePopovers();
      void desktopShellCloseAppWindows(app.target_id, hwnd)
        .catch(() => {})
        .finally(() => {
          void refresh();
        });
    },
    [closePopovers, refresh],
  );

  const keepPreviewOpen = useCallback(() => {
    clearPreviewTimers();
  }, [clearPreviewTimers]);

  const schedulePreviewClose = useCallback(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (previewCloseTimerRef.current !== null) window.clearTimeout(previewCloseTimerRef.current);
    previewCloseTimerRef.current = window.setTimeout(() => {
      previewCloseTimerRef.current = null;
      setPreviewId(null);
    }, PREVIEW_CLOSE_DELAY_MS);
  }, []);

  const showPreviewSoon = useCallback(
    (app: DesktopShellApp, el: HTMLElement) => {
      if (overflowOpen) setOverflowOpen(false);
      if (shellCtx) setShellCtx(null);
      if (contextId || dockDrag.draggingId) return;
      // 未运行的应用没有窗口可预览，不弹面板占用 Dock 舞台。
      if (!app.running && (app.windows?.length ?? 0) === 0) return;
      if (previewId === app.target_id) {
        keepPreviewOpen();
        return;
      }
      if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
      if (previewCloseTimerRef.current !== null) window.clearTimeout(previewCloseTimerRef.current);
      previewCloseTimerRef.current = null;
      const pillRect = pillRef.current?.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      const dx = pillRect ? rect.left + rect.width / 2 - (pillRect.left + pillRect.width / 2) : 0;
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        setAnchorDx(dx);
        setPreviewId(app.target_id);
      }, PREVIEW_DELAY_MS);
    },
    [contextId, overflowOpen, shellCtx, dockDrag.draggingId, previewId, keepPreviewOpen],
  );

  const openContextMenu = useCallback(
    (app: DesktopShellApp, event: ReactMouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      clearPreviewTimers();
      clearContextCloseTimer();
      setPreviewId(null);
      setOverflowOpen(false);
      setShellCtx(null);
      const pillRect = pillRef.current?.getBoundingClientRect();
      const rect = event.currentTarget.getBoundingClientRect();
      setAnchorDx(pillRect ? rect.left + rect.width / 2 - (pillRect.left + pillRect.width / 2) : 0);
      setContextId(app.target_id);
      void refresh();
    },
    [clearPreviewTimers, clearContextCloseTimer, refresh],
  );

  // 任务栏空白处 / 非应用按钮右键：打开任务栏右键菜单（对齐原型 v7）。
  const openShellContext = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      const target = event.target as HTMLElement | null;
      const closest = target && typeof target.closest === "function" ? target.closest.bind(target) : null;
      if (closest && closest("[data-dock-id], .ds-dock-menu, .ds-dock-overflow, .ds-shell-ctx")) return;
      if (closest && closest(".ds-dock-more-btn")) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      clearPreviewTimers();
      clearContextCloseTimer();
      setPreviewId(null);
      setContextId(null);
      setOverflowOpen(false);
      const pillRect = pillRef.current?.getBoundingClientRect();
      const dx = pillRect
        ? event.clientX - (pillRect.left + pillRect.width / 2)
        : 0;
      setShellCtx({ zone: "taskbar", anchorDx: dx });
    },
    [clearPreviewTimers, clearContextCloseTimer],
  );

  const handleShellContextSelect = useCallback(
    (item: ShellContextItem) => {
      setShellCtx(null);
      if (!item.action) return;
      void runShellContextCommand(item.action, { refreshMetrics: refresh }).catch(() => {});
    },
    [refresh],
  );

  // 右键菜单 / 溢出菜单打开期间点击 Dock 窗口其他位置关闭弹层；点击菜单内部保持。
  useEffect(() => {
    if (!contextId && !overflowOpen && !shellCtx) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      const closest = target && typeof target.closest === "function" ? target.closest.bind(target) : null;
      if (!closest) return;
      if (closest(".ds-dock-menu, .ds-shell-ctx")) return;
      if (overflowOpen && closest(".ds-dock-overflow, .ds-dock-more-btn")) return;
      setContextId(null);
      setOverflowOpen(false);
      setShellCtx(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [contextId, overflowOpen, shellCtx]);

  // Esc 关闭溢出菜单 / 右键菜单 / 窗口预览（对齐原型）。
  useEffect(() => {
    if (!overflowOpen && !contextId && !previewId && !shellCtx) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closePopovers();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [overflowOpen, contextId, previewId, shellCtx, closePopovers]);

  const handleWindowPointerEnter = useCallback(() => {
    clearContextCloseTimer();
    if (previewId) keepPreviewOpen();
  }, [clearContextCloseTimer, previewId, keepPreviewOpen]);

  const scheduleContextClose = useCallback(() => {
    if (contextCloseTimerRef.current !== null) window.clearTimeout(contextCloseTimerRef.current);
    contextCloseTimerRef.current = window.setTimeout(() => {
      contextCloseTimerRef.current = null;
      setContextId(null);
      setOverflowOpen(false);
      setShellCtx(null);
    }, MENU_CLOSE_DELAY_MS);
  }, []);

  const handleWindowPointerLeave = useCallback(() => {
    if (previewId) schedulePreviewClose();
    if (contextId || overflowOpen || shellCtx) {
      clearContextCloseTimer();
      scheduleContextClose();
    }
  }, [previewId, contextId, overflowOpen, shellCtx, schedulePreviewClose, scheduleContextClose, clearContextCloseTimer]);

  // 右键 / 溢出菜单打开后，指针移入窗口内胶囊与弹层之外的透明区域时也延迟收起，避免弹层悬在桌面。
  const handleWindowPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!contextId && !overflowOpen && !shellCtx) return;
      const target = event.target as HTMLElement | null;
      if (target && typeof target.closest === "function" && target.closest(".ds-dock-menu, .ds-dock-overflow, .ds-shell-ctx, .ds-dock-pill")) {
        clearContextCloseTimer();
        return;
      }
      if (contextCloseTimerRef.current === null) scheduleContextClose();
    },
    [contextId, overflowOpen, shellCtx, clearContextCloseTimer, scheduleContextClose],
  );

  const onAppPointerDown = useCallback(
    (app: DesktopShellApp, event: ReactPointerEvent<HTMLButtonElement>) => {
      dockDrag.onPointerDown(app, event);
    },
    [dockDrag],
  );

  return (
    <div
      className="ds-dock-window"
      onPointerEnter={handleWindowPointerEnter}
      onPointerLeave={handleWindowPointerLeave}
      onPointerMove={handleWindowPointerMove}
      onContextMenu={openShellContext}
    >
      <div className="ds-dock-stage" style={stageStyle}>
        <div
          className={`ds-island ds-dock-pill${backdrop ? " has-backdrop" : ""}`}
          ref={pillRef}
          role="toolbar"
          aria-label={t("desktopShell.startMenu")}
        >
          <div className="ds-dock-glass" aria-hidden="true">
            {backdrop ? (
              <>
                <div
                  className="ds-island-backdrop ds-dock-backdrop"
                  style={{ backgroundImage: `url("${backdrop}")` }}
                />
                <div className="ds-dock-tint" />
              </>
            ) : null}
            <span className="ds-liquid-sheen" />
          </div>
          <button
            type="button"
            className="ds-start"
            aria-label={t("desktopShell.startMenu")}
            aria-expanded={menuOpen}
            onClick={() => void toggleMenu()}
          >
            <StartGlyph />
          </button>
          <button
            type="button"
            className="ds-island-btn ds-taskview-btn"
            aria-label={t("desktopShell.taskView")}
            title={t("desktopShell.taskView")}
            onClick={openTaskView}
          >
            <ShellIcon name="taskview" />
          </button>
          <span className="ds-divider" aria-hidden="true" />
          {dockApps.length > 0 ? (
            <span className="ds-dock-apps" ref={appsRef}>
              {dockApps.map((app) => {
                const pinned = isPinnedDockApp(app);
                const isDragging = dockDrag.draggingId === app.target_id;
                return (
                  <button
                    key={app.target_id}
                    type="button"
                    data-dock-id={app.target_id}
                    data-pinned={pinned ? "true" : "false"}
                    className={`ds-dock-btn${app.running ? " is-running" : ""}${app.is_foreground ? " is-active" : ""}${isDragging ? " is-dragging" : ""}`}
                    aria-label={app.display_name}
                    title={app.display_name}
                    aria-pressed={app.is_foreground}
                    draggable={false}
                    onPointerDown={(event) => onAppPointerDown(app, event)}
                    onPointerEnter={(event) => showPreviewSoon(app, event.currentTarget)}
                    onPointerLeave={schedulePreviewClose}
                    onContextMenu={(event) => openContextMenu(app, event)}
                    onClick={(event) => {
                      if (dockDrag.suppressClickRef.current) {
                        event.preventDefault();
                        return;
                      }
                      void launch(app.target_id);
                    }}
                  >
                    <ShellAppIcon targetId={app.target_id} exePath={app.exe_path} name={app.display_name} size={36} />
                    {app.running ? <span className="ds-run-dot" aria-hidden="true" /> : null}
                  </button>
                );
              })}
            </span>
          ) : null}
          {overflowApps.length > 0 ? (
            <>
              <span className="ds-divider" aria-hidden="true" />
              <button
                ref={overflowBtnRef}
                type="button"
                className="ds-island-btn ds-dock-more-btn"
                aria-label={`更多固定应用（${overflowApps.length} 个）`}
                title={`更多固定应用 · ${overflowApps.length} 个`}
                aria-haspopup="dialog"
                aria-controls="dsDockOverflow"
                aria-expanded={overflowVisible}
                onClick={toggleOverflow}
              >
                <ShellIcon name="chevUp" size={16} />
                <span className="ds-dov-badge" aria-hidden="true">{overflowApps.length}</span>
              </button>
            </>
          ) : null}
          <span className="ds-divider" aria-hidden="true" />
          <button
            type="button"
            className="ds-island-btn ds-searchbtn"
            aria-label={t("desktopShell.searchPlaceholder")}
            title={t("desktopShell.searchPlaceholder")}
            onClick={() => void openSearch()}
          >
            <ShellIcon name="search" />
          </button>
        </div>

        {shellCtxSpec ? (
          <ShellContextMenu
            ref={shellCtxRef}
            spec={shellCtxSpec}
            style={shellCtxStyle}
            onSelect={handleShellContextSelect}
          />
        ) : null}
        {overflowVisible ? (
          <DockOverflow
            ref={overflowPopRef}
            apps={overflowApps}
            style={overflowStyle}
            onLaunch={launchFromMenu}
            onContextMenu={openContextMenu}
          />
        ) : null}
        {previewApp ? (
          <DockHoverPreview
            ref={popRef}
            app={previewApp}
            style={popStyle}
            onFocusWindow={focusWindow}
            onPointerEnter={keepPreviewOpen}
            onPointerLeave={schedulePreviewClose}
          />
        ) : null}
        {contextApp ? (
          <DockContextMenu
            ref={popRef}
            app={contextApp}
            style={popStyle}
            onFocusWindow={focusWindow}
            onLaunch={launchFromMenu}
            onCloseWindows={closeWindows}
            onPointerEnter={handleWindowPointerEnter}
            onPointerLeave={handleWindowPointerLeave}
          />
        ) : null}
      </div>
    </div>
  );
}