//! 快速设置详情子页：Wi‑Fi 当前连接 / 蓝牙设备电量，均来自真实系统指标；
//! 底部操作贴底，主面板高度由 QuickPanel 锁定，列表区内部滚动。

import type { CSSProperties } from "react";
import type { DesktopShellMetrics } from "../../lib/bridge";
import ShellIcon from "../shellIcons";
import { bluetoothDeviceIcon } from "../shellDataModel";

interface SubHeaderProps {
  title: string;
  subtitle: string;
  onBack: () => void;
  switchOn?: boolean;
  switchLabel?: string;
  switchDisabled?: boolean;
  onToggle?: () => void;
}

function SubHeader({
  title,
  subtitle,
  onBack,
  switchOn = false,
  switchLabel,
  switchDisabled = false,
  onToggle,
}: SubHeaderProps) {
  return (
    <header className="ds-qs-subhead">
      <button type="button" className="ds-qs-back" aria-label="返回快速设置" onClick={onBack}>
        <ShellIcon name="chevLeft" size={16} />
      </button>
      <span className="ds-qs-subtitle">
        <b>{title}</b>
        <small title={subtitle}>{subtitle}</small>
      </span>
      {onToggle ? (
        <button
          type="button"
          role="switch"
          className={`ds-qs-switch${switchOn ? " on" : ""}`}
          aria-checked={switchOn}
          aria-label={switchLabel}
          disabled={switchDisabled}
          onClick={onToggle}
        >
          <i aria-hidden="true" />
        </button>
      ) : null}
    </header>
  );
}

interface WifiSubProps {
  onBack: () => void;
  subtitle: string;
  wifiOn: boolean;
  wifiSupported: boolean;
  radioReady: boolean;
  airplaneOn: boolean;
  busy: boolean;
  network: DesktopShellMetrics["network"] | undefined;
  onToggle: () => void;
  onSettings: () => void;
  onRefresh: () => void;
  errorText: string | null;
}

export function WifiSubView({
  onBack,
  subtitle,
  wifiOn,
  wifiSupported,
  radioReady,
  airplaneOn,
  busy,
  network,
  onToggle,
  onSettings,
  onRefresh,
  errorText,
}: WifiSubProps) {
  const wifiOff = wifiSupported && !wifiOn;
  const airplaneBlocked = radioReady && airplaneOn && !wifiOn;
  return (
    <div className="ds-qs-sub" aria-label="Wi‑Fi 网络">
      <SubHeader
        title="Wi‑Fi"
        subtitle={subtitle}
        onBack={onBack}
        switchOn={wifiOn}
        switchLabel="Wi‑Fi 开关"
        switchDisabled={busy}
        onToggle={wifiSupported ? onToggle : undefined}
      />
      <div className="ds-qs-subbody">
        {wifiOff ? (
          <div className="ds-panel-empty ds-bt-empty">
            <strong>Wi‑Fi 已关闭</strong>
            <span>打开右上角开关后，可连接 Windows 中的可用网络。</span>
          </div>
        ) : airplaneBlocked ? (
          <div className="ds-panel-empty ds-bt-empty">
            <strong>飞行模式已开启</strong>
            <span>关闭飞行模式后，Wi‑Fi 才能连接网络。</span>
          </div>
        ) : network?.wifi_ssid ? (
          <div className="ds-qs-net-card">
            <span className="ds-qs-net-ic" aria-hidden="true"><ShellIcon name="wifi" size={18} /></span>
            <span className="ds-qs-net-info">
              <b title={network.wifi_ssid}>{network.wifi_ssid}</b>
              <small>已连接 · 当前网络</small>
            </span>
            <span className="ds-qs-net-tag">在线</span>
          </div>
        ) : network?.connected ? (
          <div className="ds-qs-net-card">
            <span className="ds-qs-net-ic" aria-hidden="true"><ShellIcon name="wifi" size={18} /></span>
            <span className="ds-qs-net-info">
              <b>有线网络</b>
              <small>网络已连接 · 当前未使用 Wi‑Fi</small>
            </span>
            <span className="ds-qs-net-tag">在线</span>
          </div>
        ) : (
          <div className="ds-panel-empty ds-bt-empty">
            <strong>未连接到 Wi‑Fi 网络</strong>
            <span>可打开 Windows 网络设置查看并连接可用网络。</span>
          </div>
        )}
        <div className="ds-panel-note">
          {wifiSupported
            ? "可用网络列表与连接由 Windows 管理；当前连接状态实时读取。"
            : "当前环境无法读取或控制 Wi‑Fi 开关；请在 Windows 网络设置中查看可用网络。"}
        </div>
      </div>
      <footer className="ds-qs-subfoot">
        <button type="button" className="ds-qs-link" onClick={onSettings}>Wi‑Fi 设置</button>
        <button type="button" className="ds-qs-link" onClick={onRefresh}>刷新</button>
      </footer>
      {errorText ? <div className="ds-panel-error" role="alert">{errorText}</div> : null}
    </div>
  );
}

interface BtSubProps {
  onBack: () => void;
  subtitle: string;
  bluetoothOn: boolean;
  bluetoothSupported: boolean;
  busy: boolean;
  devices: DesktopShellMetrics["bluetooth"];
  onToggle: () => void;
  onSettings: () => void;
  onRefresh: () => void;
  errorText: string | null;
}

export function BluetoothSubView({
  onBack,
  subtitle,
  bluetoothOn,
  bluetoothSupported,
  busy,
  devices,
  onToggle,
  onSettings,
  onRefresh,
  errorText,
}: BtSubProps) {
  const btOff = bluetoothSupported && !bluetoothOn;
  return (
    <div className="ds-qs-sub" aria-label="蓝牙设备">
      <SubHeader
        title="蓝牙"
        subtitle={subtitle}
        onBack={onBack}
        switchOn={bluetoothOn}
        switchLabel="蓝牙开关"
        switchDisabled={busy}
        onToggle={bluetoothSupported ? onToggle : undefined}
      />
      <div className="ds-qs-subbody">
        {btOff ? (
          <div className="ds-panel-empty ds-bt-empty">
            <strong>蓝牙已关闭</strong>
            <span>打开右上角开关后，可查看设备连接情况。</span>
          </div>
        ) : devices.length === 0 ? (
          <div className="ds-panel-empty ds-bt-empty">
            <strong>未发现支持电量上报的蓝牙设备</strong>
            <span>请确认蓝牙设备已连接并在 Windows 设置中显示电量；部分旧设备不支持电量属性。</span>
          </div>
        ) : (
          <div className="ds-dev-list">
            {devices.map((device) => {
              const level = device.battery;
              const tone = level == null ? "" : level <= 20 ? " low" : level <= 50 ? " mid" : "";
              return (
                <div key={device.id} className="ds-dev-row">
                  <span className="ds-dev-ic"><ShellIcon name={bluetoothDeviceIcon(device.name)} size={18} /></span>
                  <span className="ds-dev-info">
                    <b title={device.name}>{device.name}</b>
                    <small><i aria-hidden="true" />已连接 · 蓝牙</small>
                  </span>
                  <span className="ds-dev-batt">
                    {level != null ? (
                      <>
                        <span className={`ds-mini-batt${tone}`} style={{ "--p": `${level}%` } as CSSProperties} />
                        <b>{level}%</b>
                      </>
                    ) : (
                      <small className="ds-dev-nobatt">不支持电量读取</small>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {!bluetoothSupported ? (
          <div className="ds-panel-note">
            当前环境无法读取或控制蓝牙开关；请在 Windows 蓝牙设置中连接和管理设备。
          </div>
        ) : null}
      </div>
      <footer className="ds-qs-subfoot">
        <button type="button" className="ds-qs-link" onClick={onSettings}>蓝牙设置</button>
        <button type="button" className="ds-qs-link" onClick={onRefresh}>刷新</button>
      </footer>
      {errorText ? <div className="ds-panel-error" role="alert">{errorText}</div> : null}
    </div>
  );
}