//! 快速设置面板：真实网络/蓝牙/电池概览 + 音量/亮度滑杆 + 打开对应 Windows 设置页。
//! Wi‑Fi / 蓝牙采用复合磁贴：左半区切开关，右半区进入详情子页（真实当前连接 / 设备电量）；
//! 进入子页时锁定主面板高度，保持共享浮层窗口尺寸不变。

import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  desktopShellSetBrightness,
  desktopShellSetRadio,
  desktopShellSetVolume,
  desktopShellSystemAction,
  type DesktopShellSystemAction,
} from "../../lib/bridge";
import ShellIcon, { type ShellIconName } from "../shellIcons";
import { useShellMetrics } from "../useShellMetrics";
import { describeBluetoothActive, useBluetoothActiveDevices } from "../useBluetoothActiveDevices";
import { batteryPercentLabel, formatRemainingMinutes } from "../shellDataModel";
import { BluetoothSubView } from "./QuickSubViews";
import WifiSubView from "./WifiSubView";
import AudioSubView from "./AudioSubView";
import PowerSubView from "./PowerSubView";
import MediaCard from "./MediaCard";
import VolumeMixer from "./VolumeMixer";
import {
  clearQuickPanelIntent,
  readQuickPanelIntent,
  type QuickSubKind,
} from "../quickPanelIntent";

interface TileProps {
  icon: ShellIconName;
  title: string;
  subtitle: string;
  on: boolean;
  onClick: () => void;
  disabled?: boolean;
}

function QuickTile({ icon, title, subtitle, on, onClick, disabled = false }: TileProps) {
  return (
    <button
      type="button"
      className={`ds-qs-tile${on ? " on" : ""}`}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="ds-qs-ic"><ShellIcon name={icon} /></span>
      <span className="ds-qs-txt"><b>{title}</b><small>{subtitle}</small></span>
    </button>
  );
}

interface SplitTileProps {
  icon: ShellIconName;
  title: string;
  subtitle: string;
  on: boolean;
  toggleDisabled?: boolean;
  onToggle: () => void;
  moreLabel: string;
  onMore: () => void;
}

function SplitTile({
  icon,
  title,
  subtitle,
  on,
  toggleDisabled = false,
  onToggle,
  moreLabel,
  onMore,
}: SplitTileProps) {
  return (
    <div className={`ds-qs-split${on ? " on" : ""}`}>
      <button
        type="button"
        className="ds-qs-tile"
        disabled={toggleDisabled}
        aria-pressed={on}
        onClick={onToggle}
      >
        <span className="ds-qs-ic"><ShellIcon name={icon} /></span>
        <span className="ds-qs-txt"><b>{title}</b><small>{subtitle}</small></span>
      </button>
      <button type="button" className="ds-qs-more" aria-label={moreLabel} onClick={onMore}>
        <ShellIcon name="chevRight" size={15} />
      </button>
    </div>
  );
}

export default function QuickPanel() {
  const { metrics, error, refresh } = useShellMetrics(5000);
  const [volume, setVolume] = useState(50);
  const [brightness, setBrightness] = useState(50);
  const [volumeTouched, setVolumeTouched] = useState(false);
  const [brightnessTouched, setBrightnessTouched] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [radioBusy, setRadioBusy] = useState<string | null>(null);
  const [initialIntent] = useState(() => readQuickPanelIntent());
  const [sub, setSub] = useState<QuickSubKind | null>(initialIntent?.sub ?? null);
  const [lockedHeight, setLockedHeight] = useState<number | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    clearQuickPanelIntent();
  }, []);

  useEffect(() => {
    if (!metrics) return;
    if (!volumeTouched && metrics.volume != null) setVolume(metrics.volume);
    if (!brightnessTouched && metrics.brightness != null) setBrightness(metrics.brightness);
  }, [metrics, volumeTouched, brightnessTouched]);

  const runAction = (action: DesktopShellSystemAction) => {
    setActionError(null);
    void desktopShellSystemAction(action).catch((cause) => setActionError(String(cause)));
  };

  const commitVolume = () => {
    setVolumeTouched(true);
    void desktopShellSetVolume(volume).catch((cause) => setActionError(String(cause)));
  };
  const commitBrightness = () => {
    setBrightnessTouched(true);
    void desktopShellSetBrightness(brightness).catch((cause) => setActionError(String(cause)));
  };

  const toggleRadio = (kind: "wifi" | "bluetooth" | "airplane", next: boolean) => {
    if (radioBusy) return;
    setActionError(null);
    setRadioBusy(kind);
    void desktopShellSetRadio(kind, next)
      .then(() => refresh())
      .catch((cause) => {
        setActionError(String(cause));
        return refresh();
      })
      .finally(() => setRadioBusy(null));
  };

  const openSub = (kind: QuickSubKind) => {
    const el = panelRef.current;
    const height = el ? Math.ceil(el.offsetHeight) : 0;
    if (height > 0) setLockedHeight(height);
    setActionError(null);
    setSub(kind);
  };
  const closeSub = () => {
    setSub(null);
    setLockedHeight(null);
  };

  const network = metrics?.network;
  const radios = metrics?.radios;
  const radioReady = Boolean(radios?.available);
  const wifiSupported = radioReady && Boolean(radios?.wifi_supported);
  const bluetoothSupported = radioReady && Boolean(radios?.bluetooth_supported);
  const networkWifiOn = Boolean(network?.wifi_ssid || network?.connected);
  const wifiOn = wifiSupported ? Boolean(radios?.wifi) : networkWifiOn;
  const wifiSub = wifiSupported
    ? radios?.airplane
      ? "飞行模式已开启"
      : radios?.wifi
        ? network?.wifi_ssid ?? "已开启"
        : "已关闭"
    : network?.wifi_ssid ?? (networkWifiOn ? "已连接" : "打开系统设置");
  const bluetoothEnabled = !(bluetoothSupported && !radios?.bluetooth)
    && radioBusy !== "bluetooth" && radioBusy !== "airplane";
  const { view: activeBluetooth, refresh: refreshBluetooth } = useBluetoothActiveDevices(bluetoothEnabled);
  const bluetoothOn = bluetoothSupported ? Boolean(radios?.bluetooth) : activeBluetooth.devices.length > 0;
  const bluetoothSub = bluetoothSupported && !radios?.bluetooth
    ? "已关闭"
    : describeBluetoothActive(activeBluetooth);
  const airplaneOn = radioReady ? Boolean(radios?.airplane) : false;
  const airplaneSub = radioReady
    ? airplaneOn
      ? "已开启"
      : "已关闭"
    : "不可用 · 打开设置";
  const battery = metrics?.battery ?? null;
  const powerSubtitle = !battery
    ? "未检测到电池 · 打开电源方案"
    : battery.charging
      ? "充电中 · 打开电源方案"
      : battery.on_ac
        ? "接通电源 · 打开电源方案"
        : "电池供电 · 打开电源方案";
  const volumeAvailable = metrics?.volume != null;
  const brightnessAvailable = metrics?.brightness != null;
  const shownVolume = volumeAvailable || volumeTouched ? volume : null;
  const shownBrightness = brightnessAvailable || brightnessTouched ? brightness : null;
  const errorText = actionError ?? error;

  const wifiToggle = () =>
    wifiSupported ? toggleRadio("wifi", !wifiOn) : runAction("open_wifi_settings");
  const bluetoothToggle = () =>
    bluetoothSupported
      ? toggleRadio("bluetooth", !bluetoothOn)
      : runAction("open_bluetooth_settings");

  return (
    <section
      ref={panelRef}
      className={`ds-panel ds-quick-panel${sub ? " sub-open" : ""}`}
      style={lockedHeight != null ? { height: `${lockedHeight}px` } : undefined}
      role="dialog"
      aria-label={
        sub === "wifi"
          ? "Wi‑Fi 网络"
          : sub === "bt"
            ? "蓝牙设备"
            : sub === "audio"
              ? "声音输出"
              : sub === "power"
                ? "电源与电池"
                : "快速设置"
      }
    >
      {sub === "wifi" ? (
        <WifiSubView
          onBack={closeSub}
          subtitle={wifiSub}
          wifiOn={wifiOn}
          wifiSupported={wifiSupported}
          radioReady={radioReady}
          airplaneOn={airplaneOn}
          busy={radioBusy !== null}
          network={network}
          onToggle={wifiToggle}
          onSettings={() => runAction("open_wifi_settings")}
          onRefresh={() => void refresh()}
          onChanged={() => void refresh()}
          errorText={errorText}
        />
      ) : sub === "bt" ? (
        <BluetoothSubView
          onBack={closeSub}
          subtitle={bluetoothSub}
          bluetoothOn={bluetoothOn}
          bluetoothSupported={bluetoothSupported}
          busy={radioBusy !== null}
          active={activeBluetooth}
          onToggle={bluetoothToggle}
          onSettings={() => runAction("open_bluetooth_settings")}
          onRefresh={() => { void refresh(); refreshBluetooth(); }}
          errorText={errorText}
        />
      ) : sub === "audio" ? (
        <AudioSubView
          onBack={closeSub}
          onSettings={() => runAction("open_sound_settings")}
          errorText={errorText}
        />
      ) : sub === "power" ? (
        <PowerSubView
          onBack={closeSub}
          onSettings={() => runAction("open_battery_settings")}
          errorText={errorText}
          battery={battery}
        />
      ) : (
        <>
          <MediaCard />
          <div className="ds-qs-grid">
            <SplitTile
              icon={wifiOn ? "wifi" : "wifiOff"}
              title="Wi‑Fi"
              subtitle={wifiSub}
              on={wifiOn}
              toggleDisabled={radioBusy !== null || (radioReady && !wifiSupported)}
              onToggle={wifiToggle}
              moreLabel="查看 Wi‑Fi 网络列表"
              onMore={() => openSub("wifi")}
            />
            <SplitTile
              icon="bluetooth"
              title="蓝牙"
              subtitle={bluetoothSub}
              on={bluetoothOn}
              toggleDisabled={radioBusy !== null || (radioReady && !bluetoothSupported)}
              onToggle={bluetoothToggle}
              moreLabel="查看蓝牙设备列表"
              onMore={() => openSub("bt")}
            />
            <QuickTile
              icon="plane"
              title="飞行模式"
              subtitle={airplaneSub}
              on={airplaneOn}
              disabled={radioBusy !== null}
              onClick={() =>
                radioReady ? toggleRadio("airplane", !airplaneOn) : runAction("open_airplane_settings")
              }
            />
            <QuickTile
              icon="battery"
              title="电源与电池"
              subtitle={powerSubtitle}
              on={false}
              onClick={() => openSub("power")}
            />
          </div>

          <label className={`ds-qs-slider${shownBrightness == null ? " is-disabled" : ""}`}>
            <ShellIcon name="sun" />
            <input
              type="range"
              min={0}
              max={100}
              value={shownBrightness ?? 0}
              disabled={!brightnessAvailable && !brightnessTouched}
              style={{ "--fill": `${shownBrightness ?? 0}%` } as CSSProperties}
              aria-label="亮度"
              onChange={(event) => setBrightness(Number(event.target.value))}
              onPointerUp={commitBrightness}
              onKeyUp={commitBrightness}
              onBlur={commitBrightness}
            />
            <span>{shownBrightness != null ? `${shownBrightness}%` : "--"}</span>
          </label>
          {metrics && !brightnessAvailable ? (
            <div className="ds-qs-hint">当前显示器不支持系统亮度控制</div>
          ) : null}

          <div className="ds-qs-sliderrow">
            <label className={`ds-qs-slider${shownVolume == null ? " is-disabled" : ""}`}>
              <ShellIcon name="volume" />
              <input
                type="range"
                min={0}
                max={100}
                value={shownVolume ?? 0}
                disabled={!volumeAvailable && !volumeTouched}
                style={{ "--fill": `${shownVolume ?? 0}%` } as CSSProperties}
                aria-label="音量"
                onChange={(event) => setVolume(Number(event.target.value))}
                onPointerUp={commitVolume}
                onKeyUp={commitVolume}
                onBlur={commitVolume}
              />
              <span>{shownVolume != null ? `${shownVolume}%` : "--"}</span>
            </label>
            <button
              type="button"
              className="ds-qs-slider-more"
              aria-label="选择声音输出设备"
              data-tip="声音输出设备"
              onClick={() => openSub("audio")}
            >
              <ShellIcon name="chevRight" size={15} />
            </button>
          </div>

          <VolumeMixer defaultOpen={Boolean(initialIntent?.mixer)} />

          <div className="ds-qs-footer">
            <button
              type="button"
              className="ds-qs-batt ds-qs-batt-btn"
              aria-label="打开电源与电池"
              data-tip="电源与电池"
              onClick={() => openSub("power")}
            >
              <ShellIcon name="battery" size={18} />
              <span className="ds-qs-batt-txt">
                {battery
                  ? `${batteryPercentLabel(battery.percent)}${battery.charging ? " · 充电中" : ""}${battery.minutes_remaining ? ` · ${formatRemainingMinutes(battery.minutes_remaining)}` : ""}`
                  : "未检测到系统电池"}
              </span>
              <ShellIcon name="chevRight" size={14} />
            </button>
            <span className="ds-qs-actions">
              <button type="button" className="ds-island-btn" data-tip="刷新系统状态" aria-label="刷新系统状态" onClick={() => void refresh()}>
                <ShellIcon name="restart" size={15} />
              </button>
              <button type="button" className="ds-island-btn" data-tip="所有设置" aria-label="所有设置" onClick={() => runAction("open_all_settings")}>
                <ShellIcon name="gear" size={16} />
              </button>
            </span>
          </div>
          {errorText ? <div className="ds-panel-error" role="alert">{errorText}</div> : null}
        </>
      )}
    </section>
  );
}