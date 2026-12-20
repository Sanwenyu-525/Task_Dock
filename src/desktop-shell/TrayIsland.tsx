//! 右托盘岛（`desktop-shell-tray`）：纵向紧凑的蓝牙设备电量与磁盘/内存芯片、快速设置入口、
//! 切回原生任务栏、时钟日期与显示桌面；数据来自真实系统指标轮询。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  desktopShellRestoreNative,
  desktopShellSetVolume,
  desktopShellSystemAction,
  desktopShellTogglePanel,
  type DesktopShellMetrics,
  type DesktopShellPanelName,
} from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import ShellIcon from "./shellIcons";
import { useActivePanel } from "./useActivePanel";
import { useIslandMetrics, useShellBackdrop, useShellMetrics } from "./useShellMetrics";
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
  const { metrics } = useShellMetrics(5000);
  const activePanel = useActivePanel();
  const backdrop = useShellBackdrop("tray");
  const [now, setNow] = useState(() => new Date());
  const [volume, setVolume] = useState<number | null>(null);
  const [volumePulse, setVolumePulse] = useState(false);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const volumeBtnRef = useRef<HTMLButtonElement | null>(null);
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
  useIslandMetrics(pillRef, [metrics?.battery?.percent, btPercent, disk?.percent, memoryPercent]);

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
    <div className="ds-window ds-tray-window">
      <div ref={pillRef} className={`ds-island ds-tray${backdrop ? " has-backdrop" : ""}`}>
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
        >
          <ShellIcon name="chevUp" />
        </button>
        <button
          type="button"
          className="ds-island-btn ds-tray-btn ds-ime-btn"
          aria-label={`输入法：${metrics?.ime ?? "英"}`}
          title="输入法状态（点击打开快速设置）"
          aria-expanded={isActive("quick")}
          onClick={() => toggle("quick")}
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
        />
        <span className="ds-sr" role="status" aria-live="polite">
          {volumePulse && volume != null ? `音量 ${volume}%` : ""}
        </span>
      </div>
    </div>
  );
}