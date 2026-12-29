//! Dock 窗口（`desktop-shell-dock`）：居中液态浮岛 —— 开始钮 + 任务视图 + 主区固定/运行中应用
//! + 「更多固定应用」溢出菜单 + 搜索入口；窗口不聚焦，点击不抢当前应用焦点。
//! 交互：固定项可拖拽重排、按原生已确认余宽收进溢出菜单、悬停展示窗口预览、右键打开跳转列表。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  desktopLayerCloseCabin,
  desktopLayerOpenCabin,
  desktopLayerStatus,
  desktopShellAutoHideGet,
  desktopShellCloseAppWindows,
  desktopShellCloseMenu,
  desktopShellLaunch,
  desktopShellOpenMenu,
  desktopShellOpenPanel,
  desktopShellOpenTaskView,
  desktopShellSetDockMetrics,
  desktopShellSystemAction,
  emitDesktopShellDockPopSpec,
  onDesktopLayerCabin,
  onDesktopShellDockPopDismiss,
  onDesktopShellDockPopHover,
  onDesktopShellMenuVisibility,
  shelfStats,
  type DesktopShellApp,
  type DockPopSpec,
} from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import DockContextMenu from "./DockContextMenu";
import ShellContextMenu from "./ShellContextMenu";
import { clampPopoverLeft, dockBackdropSizeCss, dockOverflowLabel, dockViewportFits, isPinnedDockApp, sortDockByOrder, splitDockForDisplay } from "./dockModel";
import { DEFAULT_DOCK_LAYOUT_METRICS, dockSlots, readDockLayoutMetrics } from "./dockLayoutMetrics";
import { useDockWidthBudget } from "./useDockWidthBudget";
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
import { useElementSize } from "./useElementSize";
import { useGlassSpotlight } from "./useGlassSpotlight";
import { IslandGlass } from "./IslandGlass";
import { useIslandTooltip } from "./useIslandTooltip";
import { useShellBackdropSample } from "./useShellMetrics";
import { useShellData } from "./useShellData";
import { usePinnedOrder } from "./usePinnedOrder";
import { pinOrderHint } from "./pinOrderHints";
import { useShellTheme } from "./useShellTheme";
import { useShellAppearance } from "./useShellAppearance";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { confirmedPanelSession, newerPanelTransition, panelTransitionSeq } from "./panelSession";

const PREVIEW_DELAY_MS = 300;
const PREVIEW_CLOSE_DELAY_MS = 160;
const MENU_CLOSE_DELAY_MS = 260;

function StartGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M3.6 5.2 10.7 4v7.3H3.6zM11.9 3.8 20.5 2.5v8.8h-8.6zM3.6 12.7h7.1V20L3.6 18.8zM11.9 12.7h8.6v8.8l-8.6-1.3z" />
    </svg>
  );
}

/** 桌面舱入口图标：四分区面板，对应桌面层 / 四分区 / 暂存托盘。 */
function CabinGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="7" height="9" x="3" y="3" rx="1" />
      <rect width="7" height="5" x="14" y="3" rx="1" />
      <rect width="7" height="9" x="14" y="12" rx="1" />
      <rect width="7" height="5" x="3" y="16" rx="1" />
    </svg>
  );
}

export default function Dock() {
  const { t } = useLocale();
  const { data, loading, error, refresh } = useShellData();
  const [menuOpen, setMenuOpen] = useState(false);
  const [stageFits, setStageFits] = useState(true);
  const budget = useDockWidthBudget();
  const [layoutMetrics, setLayoutMetrics] = useState(DEFAULT_DOCK_LAYOUT_METRICS);
  const menuSessionRef = useRef<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [contextId, setContextId] = useState<string | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [shellCtx, setShellCtx] = useState<{ zone: ShellContextZone; anchorDx: number } | null>(null);
  const [autoHide, setAutoHide] = useState(false);
  const [cabinOpen, setCabinOpen] = useState(false);
  const [shelfTotal, setShelfTotal] = useState(0);
  const [overflowDx, setOverflowDx] = useState(0);
  const [anchorDx, setAnchorDx] = useState(0);
  const sampledBackdrop = useShellBackdropSample("dock", `${budget.state}:${budget.width}`);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const appsRef = useRef<HTMLSpanElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const overflowBtnRef = useRef<HTMLButtonElement | null>(null);
  const shellCtxRef = useRef<HTMLDivElement | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const previewCloseTimerRef = useRef<number | null>(null);
  const contextCloseTimerRef = useRef<number | null>(null);
  useShellTheme();
  const appearance = useShellAppearance();
  const backdropSize = appearance.dock_position === "center" ? dockBackdropSizeCss(sampledBackdrop, window.devicePixelRatio) : null;
  const backdrop = backdropSize ? sampledBackdrop?.url ?? null : null;
  useGlassSpotlight(pillRef);

  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    let transition: string | null = null;
    void onDesktopShellMenuVisibility((payload) => {
      if (!alive) return;
      const seq = panelTransitionSeq(payload.transitionSeq);
      if (!newerPanelTransition(transition, seq)) return;
      transition = seq;
      menuSessionRef.current = payload.open ? confirmedPanelSession(payload.sessionId, seq) : null;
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

  // 读取自动隐藏开关当前值，供右键菜单勾选态展示；切换后由动作回调回读。
  useEffect(() => {
    let alive = true;
    void desktopShellAutoHideGet()
      .then((value) => {
        if (alive) setAutoHide(Boolean(value));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // 桌面舱入口：回读初始开合态并跟随全局 `desktop-layer://cabin` 事件同步，
  // 失焦收起 / 托盘热键 / 桌面层搜索入口打开时 Dock 按钮都保持真实状态。
  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    void desktopLayerStatus()
      .then((status) => {
        if (alive) setCabinOpen(Boolean(status?.cabin_open));
      })
      .catch(() => {});
    void onDesktopLayerCabin((event) => {
      if (alive) setCabinOpen(event.open);
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const refreshShelfCount = useCallback(() => {
    void shelfStats()
      .then((stats) => setShelfTotal(Number(stats?.total) || 0))
      .catch(() => {});
  }, []);

  // 常驻 Dock 定时刷新：固定项增删与已运行应用窗口变化后无需打开菜单也能同步。
  // Rust 端固定目录按签名缓存；运行中窗口枚举轻量（可见顶层窗口）。
  useEffect(() => {
    refreshShelfCount();
    const timer = window.setInterval(() => {
      void refresh();
      refreshShelfCount();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [refresh, refreshShelfCount]);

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

  const pinOrder = usePinnedOrder("dock", data, refresh, !error);
  const orderHint = pinOrderHint(data, "dock", pinOrder.enabled, !error && !pinOrder.readFailed);
  const apps = sortDockByOrder(data?.dock ?? [], pinOrder.order);
  const pinnedCount = apps.filter(isPinnedDockApp).length;
  const slots = dockSlots(budget.width, layoutMetrics, pinnedCount, apps.length - pinnedCount, backdropSize?.width);
  const dragScope = JSON.stringify([pinOrder.scope, slots.fixed, slots.running]);
  const dockDrag = useDockDrag({ apps, appsRef, disabled: !pinOrder.enabled, scope: dragScope, onReorder: pinOrder.submit });
  const allDockApps = dockDrag.orderedApps;
  const { visible: dockApps, overflow: overflowApps } = splitDockForDisplay(allDockApps, slots.fixed, slots.running);
  const overflowLabel = dockOverflowLabel(overflowApps);
  const overflowVisible = overflowOpen && overflowApps.length > 0;
  // 主题化提示气泡：作用域覆盖 Dock 舞台（胶囊 + 本地跳转列表 / 右键菜单）；
  // 预览 / 右键菜单 / 溢出菜单打开时只抑制胶囊上的提示（让位给弹层），弹层内条目仍可提示。
  // Dock 内命中的气泡统一下发到独立 dockpop 固定窗口渲染，不扩展 Dock 舞台。
  const popoverOpen = Boolean(contextId || previewId || shellCtx || overflowVisible);
  const tooltip = useIslandTooltip({
    scopeRef: stageRef,
    stageRef,
    paused: dockDrag.draggingId !== null,
    suppressed: (anchor) => popoverOpen && anchor.closest(".ds-dock-pill") !== null,
  });
  useDockWave(
    appsRef,
    dockApps.length,
    dockDrag.draggingId !== null,
    appearance.wave_enabled,
    appearance.wave_gain,
  );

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

  // 胶囊尺寸测量：舞台高度 = 胶囊 + 本地跳转列表 / 任务栏菜单展开区域，并上报给 Rust 重排窗口。
  const pillSize = useElementSize(pillRef, [dockApps.length, overflowApps.length, loading, error, pinOrder.failed, orderHint]);
  useLayoutEffect(() => {
    const pill = pillRef.current;
    if (!pill) return;
    setLayoutMetrics((old) => {
      const next = readDockLayoutMetrics(pill, old);
      return old.chrome === next.chrome && old.overflow === next.overflow && old.pitch === next.pitch ? old : next;
    });
  }, [dockApps.length, overflowApps.length, pillSize.w, pinOrder.failed, orderHint]);

  const contextApp = contextId ? allDockApps.find((app) => app.target_id === contextId) ?? null : null;
  const previewApp = previewId ? allDockApps.find((app) => app.target_id === previewId) ?? null : null;

  // 跳转列表 / 任务栏菜单仍渲染在 Dock 本地并计入舞台；悬停预览与胶囊气泡已迁至独立 dockpop
  // 固定尺寸窗口，不再扩展 Dock 舞台宽高，避免指针划过时反复缩放透明 WebView2 主窗导致画面闪烁。
  const popSize = useElementSize(popRef, [contextApp?.target_id], { resetWhenEmpty: true });

  const shellCtxSize = useElementSize(shellCtxRef, [shellCtx?.zone], { resetWhenEmpty: true });

  const popOpen = Boolean(contextApp);
  const shellCtxOpen = shellCtx !== null;
  const popW = popOpen ? popSize.w : 0;
  const popH = popOpen ? popSize.h : 0;
  const shellCtxW = shellCtxOpen ? shellCtxSize.w : 0;
  const shellCtxH = shellCtxOpen ? shellCtxSize.h : 0;
  // 溢出菜单 / 悬停预览 / 胶囊气泡均渲染在独立 Dock 弹层窗口（固定尺寸），不参与 Dock 舞台扩展。
  const stageW =
    pillSize.w > 0
      ? Math.max(pillSize.w, popOpen ? popW + 24 : 0, shellCtxOpen ? shellCtxW + 24 : 0)
      : 0;
  const extraH = Math.max(
    popOpen && popH > 0 ? popH + 12 : 0,
    shellCtxOpen && shellCtxH > 0 ? shellCtxH + 12 : 0,
  );
  const stageH = pillSize.h > 0 ? pillSize.h + extraH : 0;

  // 透明 WebView 边缘不是胶囊可用宽高；裁切一帧也会把真实圆角变成直角。
  // 同时读取实际 pill 与 stage，避免测量 state 还没更新时把新增加的图标裁断。
  const checkStageFit = useCallback(() => {
    const stage = stageRef.current;
    const pill = pillRef.current;
    const frame = stage?.parentElement;
    if (!stage || !pill || !frame) return true;
    const stageRect = stage.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    const width = Math.max(stageRect.width, pillRect.width);
    const height = Math.max(stageRect.height, pillRect.height);
    // 未测到布局时等待测量（jsdom 无 layout；真正验证须提供有尺寸的 viewport）。
    if (width <= 0 || height <= 0) return true;
    const style = window.getComputedStyle(frame);
    const pad = (value: string, fallback: number) => {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    const horizontal = pad(style.paddingLeft, 24) + pad(style.paddingRight, 24);
    const vertical = pad(style.paddingTop, 24) + pad(style.paddingBottom, 8);
    const fits = dockViewportFits(window.innerWidth, window.innerHeight, width, height, horizontal, vertical);
    setStageFits((previous) => previous === fits ? previous : fits);
    return fits;
  }, []);

  // 在浏览器绘制前判断，不通过更改液态玻璃圆角/滤镜掩盖原生窗口裁边。
  useLayoutEffect(() => { checkStageFit(); });

  const reportEpoch = useRef(0);
  useEffect(() => {
    if (stageW <= 0 || stageH <= 0) return;
    let alive = true;
    let pending = false;
    const report = () => {
      if (!alive || pending) return;
      pending = true;
      const epoch = ++reportEpoch.current;
      void desktopShellSetDockMetrics(stageW, stageH).then(() => {
        if (alive && epoch === reportEpoch.current) checkStageFit();
      }).catch(() => {}).finally(() => { pending = false; });
    };
    report();
    // 启用时后端可重置为初始尺寸；每次 native resize 重新检查实际布局。
    const ensureFit = () => {
      if (!checkStageFit()) report();
    };
    window.addEventListener("resize", ensureFit);
    document.addEventListener("visibilitychange", ensureFit);
    // 原生定位未确认且没有 resize 回调时，低频重报当前尺寸；已适配 / 隐窗不额外写。
    const retry = window.setInterval(() => {
      if (document.visibilityState === "visible" && !checkStageFit()) report();
    }, 1500);
    return () => {
      alive = false;
      ++reportEpoch.current;
      window.clearInterval(retry);
      window.removeEventListener("resize", ensureFit);
      document.removeEventListener("visibilitychange", ensureFit);
    };
  }, [stageW, stageH, checkStageFit]);

  // 弹层内容签名：目标/名称/运行态/窗口清单（hwnd+标题+前台+最小化）+ 锚点 + 胶囊宽，
  // 避免 2s 轮询刷新把相同预览 / 气泡重复重发；签名不变则不下发。
  const overflowAppsKey = overflowApps
    .map((app) => `${app.target_id}:${isPinnedDockApp(app) ? 1 : 0}:${app.running ? 1 : 0}:${app.is_foreground ? 1 : 0}:${app.windows?.length ?? 0}`)
    .join("|");
  const previewSpecKey = previewApp
    ? [
        previewApp.target_id,
        previewApp.display_name,
        previewApp.running ? 1 : 0,
        previewApp.is_foreground ? 1 : 0,
        (previewApp.windows ?? [])
          .map((w) => `${w.hwnd}:${w.title}:${w.is_foreground ? 1 : 0}:${w.is_minimized ? 1 : 0}`)
          .join("|"),
        anchorDx,
        pillSize.w,
      ].join("|")
    : null;
  const tooltipSpecKey = tooltip.tip
    ? [tooltip.tip.text, tooltip.tip.anchorDx, tooltip.tip.above, stageW, pillSize.h].join("|")
    : null;

  // 统一下发 dockpop 内容：溢出菜单优先，其次悬停预览，再次胶囊气泡（本地跳转列表 / 任务栏菜单内条目气泡也走弹层窗）；
  // 关闭时发 null 让弹层窗清空并恢复鼠标穿透。
  const lastPopSpecKeyRef = useRef<string | null>(null);
  useEffect(() => {
    let spec: DockPopSpec | null = null;
    let specKey = "none";
    if (overflowVisible) {
      spec = { kind: "overflow", apps: overflowApps, anchorDx: overflowDx, stageW: pillSize.w };
      specKey = `overflow:${overflowAppsKey}:${overflowDx}:${pillSize.w}`;
    } else if (previewApp && previewSpecKey) {
      spec = { kind: "preview", app: previewApp, anchorDx, stageW: pillSize.w };
      specKey = `preview:${previewSpecKey}`;
    } else if (tooltipSpecKey && tooltip.tip) {
      // dockpop 舞台底边在胶囊顶边上方 10px：气泡 bottom 相对 dockpop 舞台底边换算。
      spec = {
        kind: "tooltip",
        text: tooltip.tip.text,
        anchorDx: tooltip.tip.anchorDx,
        stageW,
        bottom: tooltip.tip.above - (pillSize.h + 10),
      };
      specKey = `tooltip:${tooltipSpecKey}`;
    }
    if (lastPopSpecKeyRef.current === specKey) return;
    lastPopSpecKeyRef.current = specKey;
    void emitDesktopShellDockPopSpec(spec).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    overflowVisible,
    overflowAppsKey,
    overflowDx,
    pillSize.w,
    pillSize.h,
    stageW,
    previewApp,
    previewSpecKey,
    tooltipSpecKey,
    tooltip.tip,
  ]);

  let popStyle: CSSProperties | undefined;
  if (popOpen) {
    if (pillSize.w > 0 && popW > 0) {
      popStyle = { left: clampPopoverLeft(stageW, popW, anchorDx), bottom: pillSize.h + 10 };
    } else {
      popStyle = { left: "50%", bottom: (pillSize.h || 56) + 10, transform: "translateX(-50%)" };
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
  const shellCtxSpec = shellCtx ? buildShellContextSpec(shellCtx.zone, null, autoHide) : null;
  const stageStyle: CSSProperties = {
    ...(pillSize.w > 0 ? { width: stageW, height: stageH } : {}),
    ...(stageFits ? {} : { visibility: "hidden" }),
  };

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
      if (menuOpen) {
        const token = menuSessionRef.current;
        if (token) await desktopShellCloseMenu(token);
        else await desktopShellCloseMenu();
      }
      else await desktopShellOpenMenu(false);
    } catch {
      // 失败由 Rust 状态与事件兜底；Dock 不弹窗，保持安静降级。
    }
  }, [menuOpen, closePopovers]);

  const openSearch = useCallback(async () => {
    closePopovers();
    try {
      await desktopShellOpenPanel("search");
    } catch {
      // 同上：打开失败保持静默，不遮挡桌面。
    }
  }, [closePopovers]);

  const toggleCabin = useCallback(async () => {
    closePopovers();
    try {
      if (cabinOpen) await desktopLayerCloseCabin();
      else await desktopLayerOpenCabin(false);
      refreshShelfCount();
    } catch {
      // 桌面层未启用 / 未挂载时保持静默降级，由设置页与托盘入口说明原因。
      setCabinOpen(false);
    }
  }, [cabinOpen, closePopovers, refreshShelfCount]);

  const openTaskView = useCallback(() => {
    closePopovers();
    void (async () => {
      try {
        await desktopShellOpenTaskView();
      } catch {
        // 自绘任务视图不可用时回退原生 Win+Tab 系统动作。
        try {
          await desktopShellSystemAction("task_view");
        } catch {
          // 保持静默降级，不遮挡桌面。
        }
      }
    })();
  }, [closePopovers]);

  const launch = useCallback(
    async (targetId: string, dockApp?: DesktopShellApp) => {
      closePopovers();
      try {
        if (dockApp) await desktopShellLaunch(targetId, undefined, {
          running: dockApp.running, windows: dockApp.windows ?? [],
        });
        else await desktopShellLaunch(targetId);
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
      void runShellContextCommand(item.action, { refreshMetrics: refresh })
        .then(() => {
          if (item.action?.type === "autohide") {
            desktopShellAutoHideGet().then(setAutoHide).catch(() => {});
          }
        })
        .catch(() => {});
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

  // Dock 弹层窗口事件：指针进入弹层面板则取消菜单收起与预览关闭计时，离开则重新计时；
  // 弹层自行收起（Esc / 动作执行）时同步清掉本地预览与溢出态，保证下次悬停可再次打开。
  useEffect(() => {
    let alive = true;
    let unlistenHover: UnlistenFn | undefined;
    let unlistenDismiss: UnlistenFn | undefined;
    void onDesktopShellDockPopHover(({ hovering }) => {
      if (!alive) return;
      if (hovering) {
        clearContextCloseTimer();
        keepPreviewOpen();
        return;
      }
      if (previewId) schedulePreviewClose();
      if (overflowOpen) scheduleContextClose();
    }).then((fn) => {
      if (alive) unlistenHover = fn;
      else fn();
    });
    void onDesktopShellDockPopDismiss(() => {
      if (!alive) return;
      clearPreviewTimers();
      setPreviewId(null);
      setOverflowOpen(false);
    }).then((fn) => {
      if (alive) unlistenDismiss = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlistenHover?.();
      unlistenDismiss?.();
    };
  }, [
    previewId,
    overflowOpen,
    clearContextCloseTimer,
    keepPreviewOpen,
    schedulePreviewClose,
    scheduleContextClose,
    clearPreviewTimers,
  ]);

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
      <div ref={stageRef} className="ds-dock-stage" style={stageStyle}>
        <div
          className={`ds-island ds-dock-pill${backdrop ? " has-backdrop" : ""}${dockDrag.draggingId ? " ds-pin-dragging" : ""}`}
          ref={pillRef}
          data-budget-state={budget.state}
          data-capacity-mode={slots.mode}
          role="toolbar"
          aria-label={t("desktopShell.startMenu")}
        >
          <div className="ds-dock-glass" aria-hidden="true">
            <IslandGlass kind="dock" backdrop={backdrop} pillRef={pillRef} backdropSizeCss={backdropSize ?? undefined} />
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
            data-tip={t("desktopShell.taskView")}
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
                const wins = Math.min(3, Math.max(1, app.windows?.length ?? 1));
                return (
                  <button
                    key={app.target_id}
                    type="button"
                    data-dock-id={app.target_id}
                    data-pinned={pinned ? "true" : "false"}
                    data-wins={app.running ? wins : undefined}
                    className={`ds-dock-btn${app.running ? " is-running" : ""}${app.is_foreground ? " is-active" : ""}${isDragging ? " is-dragging" : ""}`}
                    aria-label={app.display_name}
                    data-tip={app.display_name}
                    aria-pressed={app.is_foreground}
                    aria-grabbed={isDragging ? true : undefined}
                    style={dockDrag.getButtonStyle(app.target_id)}
                    draggable={false}
                    onPointerDown={(event) => onAppPointerDown(app, event)}
                    onPointerEnter={(event) => showPreviewSoon(app, event.currentTarget)}
                    onPointerLeave={schedulePreviewClose}
                    onContextMenu={(event) => openContextMenu(app, event)}
                    onClick={(event) => {
                      if (dockDrag.suppressClickRef.current) {
                        dockDrag.suppressClickRef.current = false;
                        event.preventDefault();
                        return;
                      }
                      void launch(app.target_id, app);
                    }}
                  >
                    <ShellAppIcon targetId={app.target_id} exePath={app.exe_path} appKey={app.app_user_model_id} name={app.display_name} size={36} />
                    {app.running ? <span className="ds-run-dot" aria-hidden="true" /> : null}
                  </button>
                );
              })}
            </span>
          ) : null}
          {pinOrder.failed || orderHint ? (
            <button
              type="button"
              className="ds-island-btn ds-dock-order-notice"
              aria-label={t(pinOrder.failed ? "desktopShell.pinOrderSaveFailed" : orderHint!)}
              data-tip={t(pinOrder.failed ? "desktopShell.pinOrderSaveFailed" : orderHint!)}
              onClick={() => { pinOrder.dismissError(); void refresh(); }}
            >
              <ShellIcon name={pinOrder.failed || orderHint !== "desktopShell.pinOrderFallback" ? "bell" : "pin"} size={14} />
              <span>{t(pinOrder.failed ? "desktopShell.pinOrderFailedShort" : orderHint === "desktopShell.pinOrderFallback" ? "desktopShell.pinOrderFallbackShort" : "desktopShell.pinOrderReadOnlyShort")}</span>
            </button>
          ) : null}
          {pinOrder.failed ? <span className="ds-sr" role="alert">{t("desktopShell.pinOrderSaveFailed")}</span> : null}
          {overflowApps.length > 0 ? (
            <>
              <span className="ds-divider" aria-hidden="true" />
              <button
                ref={overflowBtnRef}
                type="button"
                className="ds-dock-more-btn"
                aria-label={`${overflowLabel}（${overflowApps.length} 个）`}
                data-tip={`${overflowLabel} · ${overflowApps.length} 个`}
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
            data-tip={t("desktopShell.searchPlaceholder")}
            onClick={() => void openSearch()}
          >
            <ShellIcon name="search" />
          </button>
          <button
            type="button"
            className={`ds-island-btn ds-cabin-btn${cabinOpen ? " is-open" : ""}`}
            data-testid="desktop-shell-cabin-btn"
            aria-label={
              cabinOpen
                ? t("desktopShell.closeDesktopCabin")
                : t("desktopShell.openDesktopCabin")
            }
            aria-pressed={cabinOpen}
            data-tip={
              cabinOpen
                ? t("desktopShell.closeDesktopCabin")
                : t("desktopShell.openDesktopCabin")
            }
            onClick={() => void toggleCabin()}
          >
            <span className="ds-cabin-ic" aria-hidden="true">
              <CabinGlyph />
            </span>
            {shelfTotal > 0 ? (
              <span
                className="ds-cabin-badge"
                data-testid="desktop-shell-cabin-badge"
                aria-label={t("desktopShell.shelfCount", { count: shelfTotal })}
              >
                {shelfTotal > 99 ? "99+" : shelfTotal}
              </span>
            ) : null}
            <span className="ds-cabin-dot" aria-hidden="true" />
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