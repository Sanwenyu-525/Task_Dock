//! Dock 窗口（`desktop-shell-dock`）：居中液态浮岛 —— 开始钮 + 任务视图 + 固定/运行中应用
//! + 搜索入口；窗口不聚焦，点击不抢当前应用焦点。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellCloseMenu,
  desktopShellLaunch,
  desktopShellOpenMenu,
  desktopShellSetDockMetrics,
  desktopShellSystemAction,
  onDesktopShellMenuVisibility,
} from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import ShellAppIcon from "./ShellAppIcon";
import ShellIcon from "./shellIcons";
import { pickDockItems } from "./shellModel";
import { useShellData } from "./useShellData";
import { useShellBackdrop } from "./useShellMetrics";
import { useDockWave } from "./useDockWave";
import { useShellTheme } from "./useShellTheme";
import type { UnlistenFn } from "@tauri-apps/api/event";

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
  const backdrop = useShellBackdrop("dock");
  const pillRef = useRef<HTMLDivElement | null>(null);
  const appsRef = useRef<HTMLSpanElement | null>(null);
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

  // 常驻 Dock 定时刷新：Windows 任务栏固定项增删后无需打开菜单也能自动同步。
  // Rust 端按固定目录签名缓存，目录未变化时不会重复解析快捷方式。
  useEffect(() => {
    const timer = window.setInterval(() => {
      void refresh();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  // 胶囊尺寸上报：尺寸变化超过 0.5px 才通知 Rust 重排窗口，避免循环。
  useEffect(() => {
    const el = pillRef.current;
    if (!el) return;
    let raf = 0;
    let last = { w: 0, h: 0 };
    const report = () => {
      const rect = el.getBoundingClientRect();
      const width = Math.ceil(rect.width);
      const height = Math.ceil(rect.height);
      if (width <= 0 || height <= 0) return;
      if (Math.abs(width - last.w) < 0.5 && Math.abs(height - last.h) < 0.5) return;
      last = { w: width, h: height };
      void desktopShellSetDockMetrics(width, height).catch(() => {});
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
  }, [data?.dock.length, loading, error]);

  const toggleMenu = useCallback(async () => {
    try {
      if (menuOpen) await desktopShellCloseMenu();
      else await desktopShellOpenMenu(false);
    } catch {
      // 失败由 Rust 状态与事件兜底；Dock 不弹窗，保持安静降级。
    }
  }, [menuOpen]);

  const openSearch = useCallback(async () => {
    try {
      await desktopShellOpenMenu(true);
    } catch {
      // 同上：打开失败保持静默，不遮挡桌面。
    }
  }, []);

  const openTaskView = useCallback(() => {
    void desktopShellSystemAction("task_view").catch(() => {});
  }, []);

  const launch = useCallback(async (targetId: string) => {
    try {
      await desktopShellLaunch(targetId);
    } catch {
      // 启动错误在开始菜单内展示；Dock 点击由系统错误提示兜底（不打断桌面）。
    }
  }, []);

  const dockApps = data ? pickDockItems(data.dock) : [];
  useDockWave(appsRef, dockApps.length);

  return (
    <div className="ds-dock-window">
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
            {dockApps.map((app) => (
              <button
                key={app.target_id}
                type="button"
                className={`ds-dock-btn${app.running ? " is-running" : ""}${app.is_foreground ? " is-active" : ""}`}
                aria-label={app.display_name}
                title={app.display_name}
                aria-pressed={app.is_foreground}
                onClick={() => void launch(app.target_id)}
              >
                <ShellAppIcon targetId={app.target_id} exePath={app.exe_path} name={app.display_name} size={36} />
                {app.running ? <span className="ds-run-dot" aria-hidden="true" /> : null}
              </button>
            ))}
          </span>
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
    </div>
  );
}