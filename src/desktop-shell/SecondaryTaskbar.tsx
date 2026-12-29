//! 副屏任务栏窗口（`desktop-shell-secondary-<index>`）：横跨副屏底边的整宽任务栏。
//! 开始/搜索/任务视图、固定+已运行应用、快速设置/托盘/日历/显示桌面入口；
//! 共享浮层由后端按来源窗口 label 锚定到当前副屏。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellCloseMenu,
  desktopShellLaunch,
  desktopShellOpenMenu,
  desktopShellOpenPanel,
  desktopShellSetSecondaryStage,
  desktopShellSystemAction,
  desktopShellTogglePanel,
  type DesktopShellPanelName,
} from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import ShellAppIcon from "./ShellAppIcon";
import ShellIcon from "./shellIcons";
import { useElementSize } from "./useElementSize";
import { useIslandTooltip, islandTipStyle } from "./useIslandTooltip";
import { useShellData } from "./useShellData";
import { useShellTheme } from "./useShellTheme";
import { useActivePanel } from "./useActivePanel";

function StartGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
      <rect x="4" y="4" width="7.2" height="7.2" rx="2" />
      <rect x="12.8" y="4" width="7.2" height="7.2" rx="2" opacity=".7" />
      <rect x="4" y="13" width="7.2" height="7.2" rx="2" opacity=".7" />
      <rect x="12.8" y="13" width="7.2" height="7.2" rx="2" />
    </svg>
  );
}

function formatClock(now: Date, locale: string): { time: string; date: string } {
  const time = now.toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const date = now.toLocaleDateString(locale, {
    month: "numeric",
    day: "numeric",
    weekday: "short",
  });
  return { time, date };
}

export default function SecondaryTaskbar() {
  const { t, locale } = useLocale();
  const { data, refresh } = useShellData();
  const activePanel = useActivePanel();
  const menuOpen = activePanel === "menu";
  const [now, setNow] = useState(() => new Date());
  const clock = formatClock(now, locale);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  useShellTheme();
  // 主题化提示气泡：气泡高度上报给 Rust 向上临时扩展窗口，任务栏条带本身底边锚定不动。
  const tooltip = useIslandTooltip({ scopeRef: barRef, stageRef });
  const barSize = useElementSize(barRef, []);
  const tipStyle = islandTipStyle(tooltip.tip, tooltip.size, barSize.w);
  const barStyle = barSize.h > 0 ? { height: barSize.h } : undefined;

  useEffect(() => {
    void desktopShellSetSecondaryStage(tooltip.extraH).catch(() => {});
  }, [tooltip.extraH]);

  useEffect(
    () => () => {
      void desktopShellSetSecondaryStage(0).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    if (menuOpen) void refresh();
  }, [menuOpen, refresh]);

  // 已运行应用窗口变化：与主屏 Dock 一致每 5 秒刷新一次，并由后端 apps-changed 事件即时触发。
  useEffect(() => {
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 20000);
    return () => window.clearInterval(timer);
  }, []);

  const toggleMenu = useCallback(async (focusSearch: boolean) => {
    try {
      if (menuOpen && !focusSearch) await desktopShellCloseMenu();
      else await desktopShellOpenMenu(focusSearch);
    } catch {
      // 桌面壳层未启用或浮层窗口不存在时保持静默，不打断桌面。
    }
  }, [menuOpen]);

  const launch = useCallback(async (targetId: string) => {
    try {
      await desktopShellLaunch(targetId);
    } catch {
      // 启动错误由系统错误提示兜底。
    }
  }, []);

  const togglePanel = useCallback(async (panel: DesktopShellPanelName) => {
    try {
      await desktopShellTogglePanel(panel);
    } catch {
      // 同上：错误不打断副屏任务栏。
    }
  }, []);

  const runSystemAction = useCallback(async (action: "task_view" | "show_desktop") => {
    try {
      await desktopShellSystemAction(action);
    } catch {
      // 系统动作失败时静默兜底。
    }
  }, []);

  const apps = data?.dock ?? [];
  return (
    <div className="ds2-root">
      <div ref={stageRef} className="ds2-stage">
        <div ref={barRef} className="ds2-bar" style={barStyle} role="toolbar" aria-label={t("desktopShell.secondaryToolbar")}>
        <div className="ds2-left">
          <button
            type="button"
            className={`ds2-btn ds2-start${menuOpen ? " is-active" : ""}`}
            aria-label={t("desktopShell.startMenu")}
            aria-expanded={menuOpen}
            data-tip={t("desktopShell.startMenu")}
            onClick={() => void toggleMenu(false)}
          >
            <StartGlyph />
          </button>
          <button
            type="button"
            className="ds2-btn"
            aria-label={t("desktopShell.taskView")}
            data-tip={t("desktopShell.taskView")}
            onClick={() => void runSystemAction("task_view")}
          >
            <ShellIcon name="taskview" size={18} />
          </button>
          <button
            type="button"
            className={`ds2-search${activePanel === "search" ? " is-lit" : ""}`}
            aria-label={t("desktopShell.searchPlaceholder")}
            aria-expanded={activePanel === "search"}
            data-tip={t("desktopShell.searchPlaceholder")}
            onClick={() => void desktopShellOpenPanel("search").catch(() => {})}
          >
            <ShellIcon name="search" size={15} />
            <span>{t("desktopShell.searchPanelTitle")}</span>
          </button>
          <span className="ds2-divider" aria-hidden="true" />
          <div className="ds2-apps">
            {apps.map((app) => (
              <button
                key={app.target_id}
                type="button"
                className={`ds2-app${app.running ? " is-running" : ""}${app.is_foreground ? " is-active" : ""}`}
                aria-label={app.display_name}
                data-tip={app.display_name}
                aria-pressed={app.is_foreground}
                onClick={() => void launch(app.target_id)}
              >
                <ShellAppIcon
                  targetId={app.target_id}
                  exePath={app.exe_path}
                  appKey={app.app_user_model_id}
                  name={app.display_name}
                  size={26}
                />
                {app.running ? <span className="ds2-run-dot" aria-hidden="true" /> : null}
              </button>
            ))}
          </div>
        </div>
        <div className="ds2-right">
          <button
            type="button"
            className={`ds2-btn${activePanel === "quick" ? " is-lit" : ""}`}
            aria-label={t("desktopShell.secondaryQuick")}
            aria-expanded={activePanel === "quick"}
            data-tip={t("desktopShell.secondaryQuick")}
            onClick={() => void togglePanel("quick")}
          >
            <ShellIcon name="wifi" size={18} />
          </button>
          <button
            type="button"
            className={`ds2-btn${activePanel === "tray" ? " is-lit" : ""}`}
            aria-label={t("desktopShell.secondaryTray")}
            aria-expanded={activePanel === "tray"}
            data-tip={t("desktopShell.secondaryTray")}
            onClick={() => void togglePanel("tray")}
          >
            <ShellIcon name="tray" size={18} />
          </button>
          <button
            type="button"
            className={`ds2-clock${activePanel === "cal" ? " is-lit" : ""}`}
            aria-label={t("desktopShell.secondaryCalendar")}
            aria-expanded={activePanel === "cal"}
            data-tip={t("desktopShell.secondaryCalendar")}
            onClick={() => void togglePanel("cal")}
          >
            <span className="ds2-time">{clock.time}</span>
            <span className="ds2-date">{clock.date}</span>
          </button>
          <button
            type="button"
            className="ds2-showdesktop"
            aria-label={t("desktopShell.secondaryShowDesktop")}
            data-tip={t("desktopShell.secondaryShowDesktop")}
            onClick={() => void runSystemAction("show_desktop")}
          >
            <span aria-hidden="true" />
          </button>
        </div>
      </div>
        {tooltip.tip ? (
          <div ref={tooltip.tipRef} className="ds-island-tip" role="tooltip" style={tipStyle}>
            {tooltip.tip.text}
          </div>
        ) : null}
      </div>
    </div>
  );
}