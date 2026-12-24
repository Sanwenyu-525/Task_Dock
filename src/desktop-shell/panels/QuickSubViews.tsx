//! 快速设置详情子页：蓝牙设备电量（来自真实系统指标）；
//! 底部操作贴底，主面板高度由 QuickPanel 锁定，列表区内部滚动。
//! Wi‑Fi 网络子页位于 `WifiSubView.tsx`，共用本文件的 `SubHeader`。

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

export function SubHeader({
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
        <small data-tip={subtitle}>{subtitle}</small>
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
                    <b data-tip={device.name}>{device.name}</b>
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