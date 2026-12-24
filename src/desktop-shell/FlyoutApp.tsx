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

interface FlyoutState {
  panel: DesktopShellPanelName | null;
  seq: number;
  focusSearch: boolean;
}

function renderPanel(state: FlyoutState) {
  switch (state.panel) {
    case "menu":
      return <StartMenuApp key={`menu-${state.seq}`} focusSearchOnMount={state.focusSearch} />;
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
      return <SearchPanel key={`search-${state.seq}`} focusSearchOnMount={state.focusSearch} />;
    default:
      return null;
  }
}

export default function FlyoutApp() {
  const [state, setState] = useState<FlyoutState>({ panel: null, seq: 0, focusSearch: false });
  const rootRef = useRef<HTMLDivElement | null>(null);
  useShellTheme();
  // 主题化提示气泡：开始菜单与各面板内的截断文本 / 图标按钮统一走 `data-tip`。
  const tooltip = useFloatingTooltip({ scopeRef: rootRef, resetKey: `${state.panel ?? ""}:${state.seq}` });

  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    void desktopShellStatus()
      .then((status) => {
        if (!alive) return;
        const active = (status.active_panel as DesktopShellPanelName | null) ?? null;
        if (active) {
          setState((prev) => ({
            panel: active,
            seq: prev.seq + 1,
            focusSearch: active === "menu" || active === "search",
          }));
        }
      })
      .catch(() => {});
    void onDesktopShellPanel((payload) => {
      if (!alive) return;
      if (!payload.open || !payload.panel) {
        setState((prev) => ({ ...prev, panel: null }));
        return;
      }
      setState((prev) => ({
        panel: payload.panel,
        seq: prev.seq + 1,
        focusSearch: Boolean(payload.focusSearch),
      }));
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const close = useCallback(() => {
    void desktopShellCloseMenu().catch(() => {});
  }, []);

  // 浮层内容尺寸上报：内容变化后通知 Rust 按当前面板锚点重排窗口。
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !state.panel) return;
    let raf = 0;
    let last = { w: 0, h: 0 };
    const report = () => {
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
        {renderPanel(state)}
      </div>
      <FloatingTooltip state={tooltip} />
    </>
  );
}