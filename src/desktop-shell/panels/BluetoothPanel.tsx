//! 蓝牙设备面板：上方电量读取（SetupAPI 真正上报电量的设备），下方真实设备配对
//! （WinRT 枚举已配对 / 扫描附近设备、配对与取消配对；连接由 Windows 管理）。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellBluetoothListed,
  desktopShellBluetoothPair,
  desktopShellBluetoothSetConnected,
  desktopShellBluetoothUnpair,
  desktopShellSystemAction,
  type DesktopShellBluetoothDevice,
  type DesktopShellBluetoothListed,
} from "../../lib/bridge";
import ShellIcon from "../shellIcons";
import { useShellMetrics } from "../useShellMetrics";
import { bluetoothDeviceIcon } from "../shellDataModel";

export default function BluetoothPanel() {
  const { metrics, error, refresh } = useShellMetrics(5000);
  const devices = metrics?.bluetooth ?? [];

  const [btList, setBtList] = useState<DesktopShellBluetoothListed | null>(null);
  const [btLoading, setBtLoading] = useState(false);
  const [nearbyScanned, setNearbyScanned] = useState(false);
  const [btBusyId, setBtBusyId] = useState<string | null>(null);
  const [btNotice, setBtNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [btError, setBtError] = useState<string | null>(null);
  const aliveRef = useRef(true);

  const load = useCallback(async (nearby: boolean) => {
    setBtLoading(true);
    setBtError(null);
    try {
      const result = await desktopShellBluetoothListed(nearby);
      if (!aliveRef.current) return;
      setBtList(result);
      if (nearby) setNearbyScanned(true);
    } catch (cause) {
      if (aliveRef.current) setBtError(String(cause));
    } finally {
      if (aliveRef.current) setBtLoading(false);
    }
  }, []);

  // 首次打开只读已配对列表（快速）；附近设备由用户主动点击扫描。
  useEffect(() => {
    aliveRef.current = true;
    void load(false);
    return () => {
      aliveRef.current = false;
    };
  }, [load]);

  async function runPairAction(device: DesktopShellBluetoothDevice, action: "pair" | "unpair") {
    if (btBusyId) return;
    setBtBusyId(device.id);
    setBtNotice(null);
    setBtError(null);
    try {
      const result =
        action === "pair"
          ? await desktopShellBluetoothPair(device.id)
          : await desktopShellBluetoothUnpair(device.id);
      if (!aliveRef.current) return;
      setBtNotice({ ok: result.ok, message: result.message });
      await load(nearbyScanned);
    } catch (cause) {
      if (aliveRef.current) setBtError(String(cause));
    } finally {
      if (aliveRef.current) setBtBusyId(null);
    }
  }

  async function runConnectAction(device: DesktopShellBluetoothDevice) {
    if (btBusyId) return;
    setBtBusyId(device.id);
    setBtNotice(null);
    setBtError(null);
    try {
      const result = await desktopShellBluetoothSetConnected(device.id, !device.connected);
      if (!aliveRef.current) return;
      setBtNotice({ ok: result.ok, message: result.message });
      await load(nearbyScanned);
    } catch (cause) {
      if (aliveRef.current) setBtError(String(cause));
    } finally {
      if (aliveRef.current) setBtBusyId(null);
    }
  }

  const pairDevices = btList?.devices ?? [];
  const pairedCount = pairDevices.filter((item) => item.paired).length;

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
                  <b data-tip={device.name}>{device.name}</b>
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
      <section className="ds-bt-section" aria-label="蓝牙设备配对">
        <div className="ds-bt-sec-head">
          <span>
            设备配对
            <small>
              {pairedCount > 0 ? `已配对 ${pairedCount} 台` : "未枚举到已配对设备"}
            </small>
          </span>
          <button
            type="button"
            data-testid="ds-bt-scan"
            disabled={btLoading || btBusyId !== null}
            onClick={() => void load(true)}
          >
            {btLoading ? "正在扫描…" : nearbyScanned ? "重新扫描附近设备" : "扫描附近设备"}
          </button>
        </div>
        {btList?.message ? (
          <div className="ds-bt-note" role="status" data-testid="ds-bt-note">
            {btList.message}
          </div>
        ) : null}
        {pairDevices.length > 0 ? (
          <div className="ds-dev-list ds-bt-devices" data-testid="ds-bt-list">
            {pairDevices.map((device) => (
              <div key={device.id} className="ds-dev-row" data-testid="ds-bt-device">
                <span className="ds-dev-ic">
                  <ShellIcon name={bluetoothDeviceIcon(device.name)} size={18} />
                </span>
                <span className="ds-dev-info">
                  <b data-tip={device.name}>{device.name}</b>
                  <small>
                    {device.paired
                      ? device.can_connect
                        ? `已配对 · ${device.connected ? "已连接" : "未连接"}`
                        : "已配对 · BLE（系统按需连接）"
                      : "附近设备"} ·{" "}
                    {device.transport === "ble" ? "BLE" : "经典蓝牙"}
                  </small>
                </span>
                <span className="ds-bt-actions">
                  {device.can_connect ? (
                    <button
                      type="button"
                      className="ds-bt-act"
                      data-testid="ds-bt-device-connect"
                      disabled={btBusyId !== null}
                      onClick={() => void runConnectAction(device)}
                    >
                      {btBusyId === device.id
                        ? "处理中…"
                        : device.connected
                          ? "断开"
                          : "连接"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`ds-bt-act${device.paired ? " is-unpair" : ""}`}
                    data-testid="ds-bt-device-action"
                    disabled={
                      btBusyId !== null ||
                      (device.paired ? false : !device.can_pair)
                    }
                    onClick={() => void runPairAction(device, device.paired ? "unpair" : "pair")}
                  >
                    {btBusyId === device.id
                      ? "处理中…"
                      : device.paired
                        ? "取消配对"
                        : "配对"}
                  </button>
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="ds-bt-empty is-compact">
            <span>
              {btLoading
                ? "正在读取蓝牙设备…"
                : nearbyScanned
                  ? "未发现附近蓝牙设备"
                  : "暂无已配对蓝牙设备"}
            </span>
          </div>
        )}
        {btNotice ? (
          <div
            className={`ds-bt-notice${btNotice.ok ? " is-ok" : " is-error"}`}
            role="status"
            data-testid="ds-bt-notice"
          >
            {btNotice.message}
          </div>
        ) : null}
        {btError ? (
          <div className="ds-panel-error" role="alert" data-testid="ds-bt-error">
            {btError}
          </div>
        ) : null}
      </section>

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