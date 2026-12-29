//! Dock 弹层窗口（`desktop-shell-dockpop`）：独立承载「更多固定应用」溢出菜单、
//! 跳转列表、悬停窗口预览与胶囊提示气泡。窗口尺寸固定为胶囊宽 × 最大弹层空间，
//! 常驻透明并默认鼠标穿透——可交互弹层打开时只渲染内容并放开鼠标事件，不再搬动
//! Dock 主窗顶边，避免窗口尺寸变化导致透明 WebView2 画面闪动 / 旧帧呈现。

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
  desktopShellLaunch,
  desktopShellSetDockPopInteractive,
  emitDesktopShellDockPopDismiss,
  emitDesktopShellDockPopHover,
  onDesktopShellDockPopSpec,
  type DesktopShellApp,
  type DockPopSpec,
} from "../lib/bridge";
import type { UnlistenFn } from "@tauri-apps/api/event";
import DockContextMenu from "./DockContextMenu";
import DockHoverPreview from "./DockHoverPreview";
import DockOverflow from "./DockOverflow";
import { clampPopoverLeft } from "./dockModel";
import { useElementSize } from "./useElementSize";
import { useIslandTooltip, islandTipStyle } from "./useIslandTooltip";
import { useShellTheme } from "./useShellTheme";

const PANEL_SELECTOR = ".ds-dock-overflow, .ds-dock-menu, .ds-dock-preview";

function specKey(spec: DockPopSpec | null): string {
  if (!spec) return "none";
  switch (spec.kind) {
    case "overflow":
      return `overflow:${spec.apps.map((app) => `${app.target_id}:${app.running ? 1 : 0}`).join(",")}`;
    case "context":
      return `context:${spec.app.target_id}:${(spec.app.windows ?? []).length}`;
    case "preview":
      return `preview:${spec.app.target_id}:${(spec.app.windows ?? [])
        .map((w) => `${w.hwnd}:${w.title}:${w.is_foreground ? 1 : 0}:${w.is_minimized ? 1 : 0}`)
        .join(",")}`;
    case "tooltip":
      return `tooltip:${spec.text}:${spec.anchorDx}:${spec.bottom}`;
  }
}

function isPanelTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return el.closest(PANEL_SELECTOR) !== null;
}

export default function DockPop() {
  useShellTheme();
  const [view, setView] = useState<DockPopSpec | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const tipViewRef = useRef<HTMLDivElement | null>(null);
  const lastHoverRef = useRef<boolean | null>(null);
  const interactiveRef = useRef(false);

  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    void onDesktopShellDockPopSpec((spec) => {
      if (alive) setView(spec);
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  // 弹层内容出现/消失时切换窗口鼠标穿透，并通知 Rust 是否参与自动隐藏判定。
  // 工具气泡视图保持穿透：只有可交互弹层（溢出 / 跳转列表 / 预览卡）放开窗口事件，
  // 避免气泡把整块透明弹层窗变为可交互挡住桌面点击。
  useEffect(() => {
    const interactive = view !== null && view.kind !== "tooltip";
    if (interactiveRef.current === interactive) return;
    interactiveRef.current = interactive;
    if (!interactive) lastHoverRef.current = null;
    void desktopShellSetDockPopInteractive(interactive).catch(() => {});
  }, [view]);

  const reportHover = useCallback((inside: boolean) => {
    if (lastHoverRef.current === inside) return;
    lastHoverRef.current = inside;
    void emitDesktopShellDockPopHover(inside).catch(() => {});
  }, []);

  const dismiss = useCallback(() => {
    setView(null);
    void emitDesktopShellDockPopDismiss().catch(() => {});
  }, []);

  useEffect(() => {
    if (!view) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      dismiss();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view, dismiss]);

  const panelSize = useElementSize(panelRef, [specKey(view)], { resetWhenEmpty: true });
  // 由 Dock 直接下发的工具气泡：单独实测宽高定位，不改变窗口几何、不参与交互上报。
  const tipViewSize = useElementSize(tipViewRef, [specKey(view)], { resetWhenEmpty: true });
  const stageSize = useElementSize(stageRef, []);
  // 弹层窗口固定尺寸，面板内条目提示复用地毯式舞台提示；弹层收起时暂停以清掉残留提示。
  const tooltip = useIslandTooltip({ scopeRef: stageRef, stageRef, paused: view === null });
  const tipStyle = islandTipStyle(tooltip.tip, tooltip.size, stageSize.w);
  const stageW = view && view.stageW > 0 ? view.stageW : 0;
  const popW = view ? panelSize.w : 0;
  let panelStyle: CSSProperties | undefined;
  if (view && view.kind !== "tooltip") {
    if (stageW > 0 && popW > 0) {
      panelStyle = { left: clampPopoverLeft(stageW, popW, view.anchorDx), bottom: 0 };
    } else {
      panelStyle = { left: "50%", bottom: 0, transform: "translateX(-50%)" };
    }
  }
  let tipViewStyle: CSSProperties | undefined;
  if (view?.kind === "tooltip") {
    // 未测量首帧用隐藏居中占位避免跳位；测量后按锚点中心夹在舞台内。
    if (stageW > 0 && tipViewSize.w > 0) {
      tipViewStyle = { left: clampPopoverLeft(stageW, tipViewSize.w, view.anchorDx), bottom: view.bottom };
    } else {
      tipViewStyle = { left: "50%", bottom: view.bottom, transform: "translateX(-50%)", visibility: "hidden" };
    }
  }

  const launch = useCallback(
    (app: DesktopShellApp) => {
      dismiss();
      void desktopShellLaunch(app.target_id).catch(() => {});
    },
    [dismiss],
  );

  const launchIcon = useCallback(
    (app: DesktopShellApp) => {
      dismiss();
      void desktopShellLaunch(app.target_id, undefined, {
        running: app.running, windows: app.windows ?? [],
      }).catch(() => {});
    }, [dismiss],
  );

  const focusWindow = useCallback(
    (_app: DesktopShellApp, hwnd: number) => {
      dismiss();
      void desktopShellLaunch(`running:hwnd:${hwnd}`).catch(() => {});
    },
    [dismiss],
  );

  const closeWindows = useCallback(
    (app: DesktopShellApp, hwnd: number | null) => {
      dismiss();
      void desktopShellCloseAppWindows(app.target_id, hwnd).catch(() => {});
    },
    [dismiss],
  );

  const openContextMenu = useCallback(
    (app: DesktopShellApp, event: ReactMouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (!view || view.kind !== "overflow") return;
      const rect = event.currentTarget.getBoundingClientRect();
      // 窗口与 Dock 胶囊同宽同中心：以窗口中心等价于以胶囊中心为锚点。
      const anchorDx = rect.left + rect.width / 2 - window.innerWidth / 2;
      setView({ kind: "context", app, anchorDx, stageW: view.stageW });
    },
    [view],
  );

  const handleRootPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      reportHover(isPanelTarget(event.target));
    },
    [reportHover],
  );

  const panelPointerEnter = useCallback(() => reportHover(true), [reportHover]);
  const panelPointerLeave = useCallback(() => reportHover(false), [reportHover]);

  return (
    <div
      className="ds-dockpop-window"
      onPointerMove={handleRootPointerMove}
      onContextMenu={(event) => {
        if (!isPanelTarget(event.target)) event.preventDefault();
      }}
    >
      <div className="ds-dockpop-stage" ref={stageRef}>
        {view?.kind === "overflow" ? (
          <DockOverflow
            ref={panelRef}
            apps={view.apps}
            style={panelStyle}
            onLaunch={launchIcon}
            onContextMenu={openContextMenu}
            onPointerEnter={panelPointerEnter}
            onPointerLeave={panelPointerLeave}
          />
        ) : view?.kind === "context" ? (
          <DockContextMenu
            ref={panelRef}
            app={view.app}
            style={panelStyle}
            onFocusWindow={focusWindow}
            onLaunch={launch}
            onCloseWindows={closeWindows}
            onPointerEnter={panelPointerEnter}
            onPointerLeave={panelPointerLeave}
          />
        ) : view?.kind === "preview" ? (
          <DockHoverPreview
            ref={panelRef}
            app={view.app}
            style={panelStyle}
            onFocusWindow={focusWindow}
            onPointerEnter={panelPointerEnter}
            onPointerLeave={panelPointerLeave}
          />
        ) : null}
        {view?.kind === "tooltip" ? (
          <div ref={tipViewRef} className="ds-island-tip" role="tooltip" style={tipViewStyle}>
            {view.text}
          </div>
        ) : null}
        {view?.kind !== "tooltip" && tooltip.tip ? (
          <div ref={tooltip.tipRef} className="ds-island-tip" role="tooltip" style={tipStyle}>
            {tooltip.tip.text}
          </div>
        ) : null}
      </div>
    </div>
  );
}