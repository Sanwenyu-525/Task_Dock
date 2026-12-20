//! Dock 弹层窗口（`desktop-shell-dockpop`）：独立承载「更多固定应用」溢出菜单与
//! 从溢出菜单打开的跳转列表。窗口尺寸固定为胶囊宽 × 最大弹层空间，常驻透明并默认
//! 鼠标穿透——打开弹层只渲染内容并放开鼠标事件，不再搬动 Dock 窗口顶边，
//! 避免窗口上移时旧帧被 DWM 呈现在新位置（任务栏瞬间上跳）。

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
import DockOverflow from "./DockOverflow";
import { clampPopoverLeft } from "./dockModel";
import { useElementSize } from "./useElementSize";
import { useIslandTooltip, islandTipStyle } from "./useIslandTooltip";
import { useShellTheme } from "./useShellTheme";

const PANEL_SELECTOR = ".ds-dock-overflow, .ds-dock-menu";

function specKey(spec: DockPopSpec | null): string {
  if (!spec) return "none";
  if (spec.kind === "overflow") {
    return `overflow:${spec.apps.map((app) => `${app.target_id}:${app.running ? 1 : 0}`).join(",")}`;
  }
  return `context:${spec.app.target_id}:${(spec.app.windows ?? []).length}`;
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
  useEffect(() => {
    const interactive = view !== null;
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
  const stageSize = useElementSize(stageRef, []);
  // 弹层窗口固定尺寸，提示气泡直接复用地毯式舞台提示；弹层收起时暂停以清掉残留提示。
  const tooltip = useIslandTooltip({ scopeRef: stageRef, stageRef, paused: view === null });
  const tipStyle = islandTipStyle(tooltip.tip, tooltip.size, stageSize.w);
  const stageW = view && view.stageW > 0 ? view.stageW : 0;
  const popW = view ? panelSize.w : 0;
  let panelStyle: CSSProperties | undefined;
  if (view) {
    if (stageW > 0 && popW > 0) {
      panelStyle = { left: clampPopoverLeft(stageW, popW, view.anchorDx), bottom: 0 };
    } else {
      panelStyle = { left: "50%", bottom: 0, transform: "translateX(-50%)" };
    }
  }

  const launch = useCallback(
    (app: DesktopShellApp) => {
      dismiss();
      void desktopShellLaunch(app.target_id).catch(() => {});
    },
    [dismiss],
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
            onLaunch={launch}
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
        ) : null}
        {tooltip.tip ? (
          <div ref={tooltip.tipRef} className="ds-island-tip" role="tooltip" style={tipStyle}>
            {tooltip.tip.text}
          </div>
        ) : null}
      </div>
    </div>
  );
}