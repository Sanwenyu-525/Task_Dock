//! 共享浮层窗口（`desktop-shell-menu`）：按 `desktop-shell://panel` 事件渲染开始菜单或
//! 快速设置 / 日历通知 / 托盘面板 / 蓝牙设备 / 系统资源 / 天气面板，并上报内容尺寸。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellCloseMenu,
  desktopShellSetFlyoutMetrics,
  desktopShellStatus,
  onDesktopShellPanel,
  type DesktopShellPanelName,
} from "../lib/bridge";
import { useShellTheme } from "./useShellTheme";
import { useFloatingTooltip, FloatingTooltip } from "./FloatingTooltip";
import StartMenuApp from "./StartMenuApp";
import QuickPanel from "./panels/QuickPanel";
import CalendarPanel from "./panels/CalendarPanel";
import TrayPanelList from "./panels/TrayPanelList";
import BluetoothPanel from "./panels/BluetoothPanel";
import SysmonPanel from "./panels/SysmonPanel";
import WeatherPanel from "./panels/WeatherPanel";
import ImePanel from "./panels/ImePanel";
import SearchPanel from "./panels/SearchPanel";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { confirmedPanelSession, newerPanelTransition, panelTransitionSeq, type PanelSessionGuard } from "./panelSession";

interface FlyoutState {
  panel: DesktopShellPanelName | null;
  seq: number;
  sessionId: string | null;
  focusSearch: boolean;
}

function renderPanel(state: FlyoutState, session: PanelSessionGuard) {
  switch (state.panel) {
    case "menu":
      return <StartMenuApp key={`menu-${state.seq}`} focusSearchOnMount={state.focusSearch} session={session} />;
    case "quick":
      return <QuickPanel key={`quick-${state.seq}`} />;
    case "cal":
      return <CalendarPanel key={`cal-${state.seq}`} />;
    case "tray":
      return <TrayPanelList key={`tray-${state.seq}`} />;
    case "bt":
      return <BluetoothPanel key={`bt-${state.seq}`} />;
    case "sysmon":
      return <SysmonPanel key={`sysmon-${state.seq}`} />;
    case "weather":
      return <WeatherPanel key={`weather-${state.seq}`} />;
    case "ime":
      return <ImePanel key={`ime-${state.seq}`} />;
    case "search":
      return <SearchPanel key={`search-${state.seq}`} focusSearchOnMount={state.focusSearch} session={session} />;
    default:
      return null;
  }
}

export default function FlyoutApp() {
  const [state, setState] = useState<FlyoutState>({ panel: null, seq: 0, sessionId: null, focusSearch: false });
  const currentRef = useRef(state);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useShellTheme();
  // 主题化提示气泡：开始菜单与各面板内的截断文本 / 图标按钮统一走 `data-tip`。
  const tooltip = useFloatingTooltip({ scopeRef: rootRef, resetKey: `${state.panel ?? ""}:${state.seq}` });

  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    let eventSeen = false;
    let lastTransition: string | null = null;
    const sync = (panel: DesktopShellPanelName | null, sessionId: unknown, seq: unknown, focusSearch: boolean) => {
      const transition = panelTransitionSeq(seq);
      if (!newerPanelTransition(lastTransition, transition)) return false;
      lastTransition = transition;
      const next = {
        panel,
        seq: currentRef.current.seq + 1,
        sessionId: panel ? confirmedPanelSession(sessionId, transition) : null,
        focusSearch,
      };
      // 事件已发生却尚未卸载旧 React 树时，旧 Promise 也必须失去关闭资格。
      currentRef.current = next;
      setState(next);
      return true;
    };
    const syncInitial = () => {
      if (!alive || eventSeen) return;
      void desktopShellStatus()
        .then((status) => {
          if (!alive || (eventSeen && panelTransitionSeq(status.panel_transition_seq) === null)) return;
          const active = (status.active_panel as DesktopShellPanelName | null) ?? null;
          sync(active, status.active_panel_session, status.panel_transition_seq, active === "menu" || active === "search");
        })
        .catch(() => {});
    };
    // 先监听后回读。旧/重复转换（包括旧 close）不重挂新会话。
    void onDesktopShellPanel((payload) => {
      if (!alive) return;
      if (sync(payload.open ? payload.panel : null, payload.sessionId, payload.transitionSeq, Boolean(payload.focusSearch))) {
        eventSeen = true;
      }
    }).then((fn) => {
      if (alive) {
        unlisten = fn;
        syncInitial();
      } else fn();
    }).catch(syncInitial);
    return () => {
      alive = false;
      currentRef.current = { ...currentRef.current, panel: null, sessionId: null, seq: currentRef.current.seq + 1 };
      unlisten?.();
    };
  }, []);

  const close = useCallback(() => {
    const current = currentRef.current;
    if (!current.panel || current.seq !== state.seq) return;
    void (current.sessionId ? desktopShellCloseMenu(current.sessionId) : desktopShellCloseMenu()).catch(() => {});
  }, [state.seq]);

  // 浮层内容尺寸上报：内容变化后通知 Rust 按当前面板锚点重排窗口。
  useEffect(() => {
    const el = rootRef.current;
    // 开始菜单自行上报自然内容高度；这里再上报被视口压缩的高度会覆盖该请求。
    // Search viewport size is owned by Rust; reporting the constrained DOM size
    // would feed it back into the native window and progressively shrink it.
    if (!el || !state.panel || state.panel === "menu" || state.panel === "search") return;
    let raf = 0;
    let last = { w: 0, h: 0 };
    const report = () => {
      if (currentRef.current.seq !== state.seq || currentRef.current.panel !== state.panel) return;
      const rect = el.getBoundingClientRect();
      const width = Math.ceil(rect.width);
      const height = Math.ceil(rect.height);
      if (width <= 0 || height <= 0) return;
      if (Math.abs(width - last.w) < 0.5 && Math.abs(height - last.h) < 0.5) return;
      last = { w: width, h: height };
      void desktopShellSetFlyoutMetrics(width, height).catch(() => {});
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(report);
    });
    observer.observe(el);
    report();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [state.panel, state.seq]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // 面板内输入框 / 局部控件已消费 Esc（如搜索面板先清空关键词）时不再关闭整个浮层。
      if (event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    const onBlur = () => close();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [close]);

  return (
    <>
      <div
        className={`ds-flyout-root${state.panel ? ` has-panel panel-${state.panel}` : ""}`}
        ref={rootRef}
        onPointerDown={(event) => {
          if (event.target === rootRef.current) close();
        }}
      >
        {renderPanel(state, { sessionId: state.sessionId, isCurrent: () => currentRef.current.seq === state.seq && currentRef.current.panel === state.panel })}
      </div>
      <FloatingTooltip state={tooltip} />
    </>
  );
}
