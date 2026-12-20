//! 右托盘岛（`desktop-shell-tray`）：纵向紧凑的蓝牙设备电量与磁盘/内存芯片、快速设置入口、
//! 切回原生任务栏、时钟日期与显示桌面；数据来自真实系统指标轮询。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  desktopShellRestoreNative,
  desktopShellSetIslandMetrics,
  desktopShellSetVolume,
  desktopShellSystemAction,
  desktopShellTogglePanel,
  type DesktopShellMetrics,
  type DesktopShellPanelName,
} from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import ShellIcon from "./shellIcons";
import ShellContextMenu from "./ShellContextMenu";
import { clampPopoverLeft } from "./dockModel";
import { runShellContextCommand } from "./shellContextActions";
import {
  buildShellContextSpec,
  type ShellContextItem,
  type ShellContextZone,
} from "./shellContextModel";
import { useActivePanel } from "./useActivePanel";
import { useShellBackdrop, useShellMetrics } from "./useShellMetrics";
import { useShellTheme } from "./useShellTheme";
import {
  batteryPercentLabel,
  clampPercent,
  formatClockDate,
  formatClockTime,
  primaryDisk,
} from "./shellDataModel";

function primaryBluetoothPercent(metrics: DesktopShellMetrics | null): number | null {
  if (!metrics) return null;
  const values = metrics.bluetooth
    .map((device) => device.battery)
    .filter((value): value is number => typeof value === "number");
  return values.length > 0 ? Math.max(...values) : null;
}

export default function TrayIsland() {
  const { t } = useLocale();
  const { metrics, refresh } = useShellMetrics(5000);
  const activePanel = useActivePanel();
  const backdrop = useShellBackdrop("tray");
  const [now, setNow] = useState(() => new Date());
  const [volume, setVolume] = useState<number | null>(null);
  const [volumePulse, setVolumePulse] = useState(false);
  const [pillSize, setPillSize] = useState({ w: 0, h: 0 });
  const [ctxMenu, setCtxMenu] = useState<{ zone: ShellContextZone; anchorDx: number } | null>(null);
  const [ctxSize, setCtxSize] = useState({ w: 0, h: 0 });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const volumeBtnRef = useRef<HTMLButtonElement | null>(null);
  const ctxRef = useRef<HTMLDivElement | null>(null);
  const ctxCloseTimerRef = useRef<number | null>(null);
  const volumeStateRef = useRef<{ value: number | null; pending: number | null; ignoreUntil: number }>({
    value: null,
    pending: null,
    ignoreUntil: 0,
  });
  useShellTheme();

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // 系统指标轮询回填真实音量；滚轮调节后短时间内以本地值为准，避免旧轮询回弹。
  useEffect(() => {
    const next = metrics?.volume ?? null;
    if (next == null) return;
    if (volumeStateRef.current.pending != null || Date.now() < volumeStateRef.current.ignoreUntil) return;
    if (volumeStateRef.current.value === next) return;
    volumeStateRef.current.value = next;
    setVolume(next);
  }, [metrics?.volume]);

  // 托盘音量图标滚轮调节：上滚增大 / 下滚减小，每次 5%，合并 120ms 后写入系统音量。
  useEffect(() => {
    const el = volumeBtnRef.current;
    if (!el) return;
    let accum = 0;
    let commitTimer = 0;
    let pulseTimer = 0;
    const flush = () => {
      const target = volumeStateRef.current.pending;
      if (target == null) return;
      volumeStateRef.current.pending = null;
      volumeStateRef.current.ignoreUntil = Date.now() + 2500;
      void desktopShellSetVolume(target).catch(() => {
        volumeStateRef.current.ignoreUntil = 0;
      });
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (!event.deltaY) return;
      const base = volumeStateRef.current.pending ?? volumeStateRef.current.value;
      if (base == null) return;
      accum += event.deltaY;
      const steps = Math.trunc(accum / 100);
      if (steps === 0) return;
      accum -= steps * 100;
      const dir = steps < 0 ? 1 : -1;
      const next = Math.max(0, Math.min(100, base + dir * Math.abs(steps) * 5));
      if (next === base) return;
      volumeStateRef.current.value = next;
      volumeStateRef.current.pending = next;
      volumeStateRef.current.ignoreUntil = Date.now() + 2500;
      setVolume(next);
      setVolumePulse(true);
      window.clearTimeout(pulseTimer);
      pulseTimer = window.setTimeout(() => setVolumePulse(false), 900);
      window.clearTimeout(commitTimer);
      commitTimer = window.setTimeout(flush, 120);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      window.clearTimeout(commitTimer);
      window.clearTimeout(pulseTimer);
      if (volumeStateRef.current.pending != null) flush();
    };
  }, []);

  const disk = useMemo(() => primaryDisk(metrics?.disks ?? []), [metrics]);
  const memoryPercent = metrics ? clampPercent(metrics.memory.percent) : null;
  const btPercent = useMemo(() => primaryBluetoothPercent(metrics), [metrics]);
  const battery = metrics?.battery ?? null;
  const unread = metrics?.unread_notifications ?? 0;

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
  }, [metrics?.battery?.percent, btPercent, disk?.percent, memoryPercent]);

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
  const stageW = pillSize.w > 0 ? Math.max(pillSize.w, ctxOpen ? ctxW + 24 : 0) : 0;
  const stageH = pillSize.h > 0 ? pillSize.h + (ctxOpen && ctxH > 0 ? ctxH + 12 : 0) : 0;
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
    }, 260);
  }, [clearCtxCloseTimer]);

  useEffect(() => clearCtxCloseTimer, [clearCtxCloseTimer]);

  const openContext = useCallback((zone: ShellContextZone, event: ReactMouseEvent<HTMLElement>) => {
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
  }, [clearCtxCloseTimer]);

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

  const toggle = useCallback((panel: DesktopShellPanelName) => {
    void desktopShellTogglePanel(panel).catch(() => {});
  }, []);

  const restoreNative = useCallback(() => {
    void desktopShellRestoreNative().catch(() => {});
  }, []);

  const showDesktop = useCallback(() => {
    void desktopShellSystemAction("show_desktop").catch(() => {});
  }, []);

  const isActive = (panel: DesktopShellPanelName) => activePanel === panel;
  const network = metrics?.network;
  const networkLabel = network?.wifi_ssid
    ? `Wi‑Fi：${network.wifi_ssid}`
    : network?.connected
      ? "网络已连接"
      : "网络未连接";

  return (
    <div
      className="ds-window ds-tray-window"
      onPointerEnter={clearCtxCloseTimer}
      onPointerLeave={scheduleCtxClose}
      onPointerMove={handleWindowPointerMove}
    >
      <div ref={stageRef} className="ds-tray-stage" style={stageStyle}>
        <div
          ref={pillRef}
          className={`ds-island ds-tray${backdrop ? " has-backdrop" : ""}`}
          onContextMenu={(event) => {
            const target = event.target as HTMLElement | null;
            if (target && typeof target.closest === "function" && target.closest("button")) return;
            openContext("tray", event);
          }}
        >
        {backdrop ? (
          <>
            <div
              className="ds-island-backdrop ds-tray-backdrop"
              aria-hidden="true"
              style={{ backgroundImage: `url("${backdrop}")` }}
            />
            <div className="ds-island-tint" aria-hidden="true" />
          </>
        ) : null}
        <span className="ds-liquid-sheen" aria-hidden="true" />
        <button
          type="button"
          className="ds-island-btn ds-tray-btn"
          aria-label="托盘面板"
          title="显示托盘面板"
          aria-expanded={isActive("tray")}
          onClick={() => toggle("tray")}
          onContextMenu={(event) => openContext("tray", event)}
        >
          <ShellIcon name="chevUp" />
        </button>
        <button
          type="button"
          className="ds-island-btn ds-tray-btn ds-ime-btn"
          aria-label={`输入法：${metrics?.ime ?? "英"}`}
          title="输入法状态（点击打开输入法面板）"
          aria-expanded={isActive("ime")}
          onClick={() => toggle("ime")}
          onContextMenu={(event) => openContext("ime", event)}
        >
          {metrics?.ime ?? "英"}
        </button>
        <button
          type="button"
          className="ds-island-btn ds-tray-btn"
          aria-label={networkLabel}
          title={networkLabel}
          aria-expanded={isActive("quick")}
          onClick={() => toggle("quick")}
          onContextMenu={(event) => openContext("wifi", event)}
        >
          <ShellIcon name={network?.connected || network?.wifi_ssid ? "wifi" : "wifiOff"} />
        </button>
        <button
          ref={volumeBtnRef}
          type="button"
          className={`ds-island-btn ds-tray-btn ds-volume-btn${volumePulse ? " is-adjusted" : ""}`}
          aria-label={volume != null ? `音量 ${volume}%（滚轮调节）` : "音量与快速设置（滚轮调节）"}
          title={volume != null ? `音量 ${volume}%（滚轮调节）` : "音量与快速设置（滚轮调节）"}
          aria-expanded={isActive("quick")}
          onClick={() => toggle("quick")}
          onContextMenu={(event) => openContext("volume", event)}
        >
          <ShellIcon name="volume" />
        </button>
        {battery ? (
          <button
            type="button"
            className="ds-island-btn ds-tray-btn ds-battery-btn"
            aria-label={`电池 ${batteryPercentLabel(battery.percent)}`}
            title={battery.charging ? "电池充电中" : "电池"}
            aria-expanded={isActive("quick")}
            onClick={() => toggle("quick")}
            onContextMenu={(event) => openContext("battery", event)}
          >
            <ShellIcon name="battery" />
            <span>{batteryPercentLabel(battery.percent)}</span>
          </button>
        ) : null}

        <span className="ds-tray-sep" aria-hidden="true" />

        <button
          type="button"
          className={`ds-island-btn ds-tray-btn ds-tray-chip ds-bt-chip${isActive("bt") ? " is-active" : ""}`}
          aria-label="蓝牙设备电量"
          title={
            metrics && metrics.bluetooth.length > 0
              ? `蓝牙设备电量：${metrics.bluetooth
                  .map((device) => `${device.name} ${device.battery ?? "--"}%`)
                  .join("、")}`
              : "蓝牙设备电量（未发现支持电量读取的设备）"
          }
          aria-expanded={isActive("bt")}
          onClick={() => toggle("bt")}
          onContextMenu={(event) => openContext("bt", event)}
        >
          <span className="ds-chip-top">
            <ShellIcon name="bluetooth" size={12} />
            <span
              className={`ds-mini-batt${btPercent != null && btPercent <= 20 ? " low" : btPercent != null && btPercent <= 50 ? " mid" : ""}`}
              style={{ "--p": `${btPercent ?? 0}%` } as React.CSSProperties}
              aria-hidden="true"
            />
          </span>
          <span className="ds-chip-pct">{btPercent != null ? `${btPercent}%` : "--%"}</span>
        </button>

        <button
          type="button"
          className={`ds-island-btn ds-tray-btn ds-tray-chip ds-sysmon-chip${isActive("sysmon") ? " is-active" : ""}`}
          aria-label="磁盘与内存占用"
          title={
            disk && memoryPercent != null
              ? `磁盘 ${disk.letter} ${disk.percent}% · 内存 ${memoryPercent}%`
              : "磁盘与内存占用"
          }
          aria-expanded={isActive("sysmon")}
          onClick={() => toggle("sysmon")}
          onContextMenu={(event) => openContext("sysmon", event)}
        >
          <span className="ds-mono-row">
            <span className="ds-mini-ic"><ShellIcon name="disk" size={12} /></span>
            <span className="ds-mini-bar disk"><i style={{ width: `${disk?.percent ?? 0}%` }} /></span>
            <b>{disk ? `${disk.percent}%` : "--"}</b>
          </span>
          <span className="ds-mono-row">
            <span className="ds-mini-ic"><ShellIcon name="memory" size={12} /></span>
            <span className="ds-mini-bar"><i style={{ width: `${memoryPercent ?? 0}%` }} /></span>
            <b>{memoryPercent != null ? `${memoryPercent}%` : "--"}</b>
          </span>
        </button>

        <span className="ds-tray-sep" aria-hidden="true" />

        <button
          type="button"
          className="ds-island-btn ds-tray-btn ds-restore-btn"
          aria-label={t("desktopShell.restoreNative")}
          title={t("desktopShell.restoreNative")}
          onClick={restoreNative}
          onContextMenu={(event) => openContext("native", event)}
        >
          <ShellIcon name="windows" />
        </button>
        <button
          type="button"
          className="ds-island-btn ds-tray-btn ds-clock-btn"
          aria-label={`时间日期：${formatClockTime(now)} ${formatClockDate(now)}`}
          title="日历与通知"
          aria-expanded={isActive("cal")}
          onClick={() => toggle("cal")}
          onContextMenu={(event) => openContext("clock", event)}
        >
          <span className="ds-clock-time">{formatClockTime(now)}</span>
          <span className="ds-clock-date">{formatClockDate(now)}</span>
          {unread > 0 ? <span className="ds-bell-dot" aria-hidden="true" /> : null}
        </button>
        <button
          type="button"
          className="ds-show-desktop"
          aria-label="显示桌面"
          title="显示桌面"
          onClick={showDesktop}
          onContextMenu={(event) => openContext("desktop", event)}
        />
        <span className="ds-sr" role="status" aria-live="polite">
          {volumePulse && volume != null ? `音量 ${volume}%` : ""}
        </span>
        </div>
        {ctxSpec ? (
          <ShellContextMenu
            ref={ctxRef}
            spec={ctxSpec}
            style={ctxStyle}
            onSelect={handleCtxSelect}
            onPointerEnter={clearCtxCloseTimer}
            onPointerLeave={scheduleCtxClose}
          />
        ) : null}
      </div>
    </div>
  );
}