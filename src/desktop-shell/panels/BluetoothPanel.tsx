//! 蓝牙设备电量面板：列出真正在设备属性里上报电量的蓝牙设备（SetupAPI）。

import { desktopShellSystemAction } from "../../lib/bridge";
import ShellIcon from "../shellIcons";
import { useShellMetrics } from "../useShellMetrics";
import { bluetoothDeviceIcon } from "../shellDataModel";

export default function BluetoothPanel() {
  const { metrics, error, refresh } = useShellMetrics(5000);
  const devices = metrics?.bluetooth ?? [];

  return (
    <section className="ds-panel ds-bt-panel" role="dialog" aria-label="蓝牙设备与电量">
      <div className="ds-pop-head">
        <span className="ds-pop-title">蓝牙设备</span>
        <span className="ds-pop-sub">
          {devices.length > 0 ? `${devices.length} 台设备上报电量 · 实时读取` : "读取本机蓝牙设备属性"}
        </span>
      </div>
      {devices.length === 0 ? (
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
                      <span className={`ds-mini-batt${tone}`} style={{ "--p": `${level}%` } as React.CSSProperties} />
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
      <div className="ds-bt-foot">
        <span>低电量无系统弹窗时仍可在此查看</span>
        <button type="button" onClick={() => void refresh().catch(() => {})}>刷新</button>
        <button type="button" onClick={() => void desktopShellSystemAction("open_bluetooth_settings").catch(() => {})}>
          <ShellIcon name="gear" size={14} /> 蓝牙设置
        </button>
      </div>
      {error ? <div className="ds-panel-error" role="alert">{error}</div> : null}
    </section>
  );
}