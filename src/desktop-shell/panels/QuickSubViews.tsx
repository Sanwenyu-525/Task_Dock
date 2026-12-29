//! 快速设置详情子页：实际蓝牙连接及可核实的电量；
//! 底部操作贴底，主面板高度由 QuickPanel 锁定，列表区内部滚动。
//! Wi‑Fi 网络子页位于 `WifiSubView.tsx`，共用本文件的 `SubHeader`。

import type { CSSProperties } from "react";
import type { BluetoothActiveView } from "../useBluetoothActiveDevices";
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
  active: BluetoothActiveView;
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
  active,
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
        <BluetoothActiveList view={active} radioOff={btOff} />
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
/** Shared connected-device region; pairing and nearby discovery stay separate. */
export function BluetoothActiveList({ view, radioOff = false }: { view: BluetoothActiveView; radioOff?: boolean }) {
  if (radioOff) return (
    <div className="ds-panel-empty ds-bt-empty">
      <strong>蓝牙已关闭</strong><span>打开蓝牙开关后，可查看设备连接情况。</span>
    </div>
  );
  if (view.coverage === "loading" || view.coverage === "disabled") return (
    <div className="ds-panel-empty ds-bt-empty" role="status"><strong>正在读取蓝牙连接状态…</strong></div>
  );
  if (view.coverage === "unavailable") return (
    <div className="ds-panel-empty ds-bt-empty" role="status">
      <strong>无法核实蓝牙连接状态</strong><span>{view.message ?? "请打开 Windows 蓝牙设置或刷新重试。"}</span>
    </div>
  );
  return (
    <>
      {view.coverage === "partial" ? <div className="ds-panel-note" role="status">
        {view.message ?? "部分蓝牙连接状态无法核实，仅显示已确认设备"}
      </div> : null}
      {view.devices.length === 0 ? (
        <div className="ds-panel-empty ds-bt-empty">
          <strong>{view.coverage === "complete" ? "无已连接蓝牙设备" : "尚无已核实的连接设备"}</strong>
          <span>已配对但未连接的设备可在 Windows 蓝牙设置中管理。</span>
        </div>
      ) : (
        <div className="ds-dev-list" aria-label="已确认连接的蓝牙设备">
          {view.devices.map((device) => {
            const level = device.battery;
            const tone = level == null ? "" : level <= 20 ? " low" : level <= 50 ? " mid" : "";
            return (
              <div key={device.transport + ":" + device.id} className="ds-dev-row">
                <span className="ds-dev-ic"><ShellIcon name={bluetoothDeviceIcon(device.name)} size={18} /></span>
                <span className="ds-dev-info">
                  <b data-tip={device.name}>{device.name}</b>
                  <small><i aria-hidden="true" />已连接 · {device.transport === "ble" ? "BLE" : "蓝牙"}</small>
                </span>
                <span className="ds-dev-batt">
                  {level != null ? (
                    <>
                      <span className={`ds-mini-batt${tone}`} style={{ "--p": `${level}%` } as CSSProperties} />
                      <b>{level}%</b>
                    </>
                  ) : <small className="ds-dev-nobatt">暂无可核实电量</small>}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
