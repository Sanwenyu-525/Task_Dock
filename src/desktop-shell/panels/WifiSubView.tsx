//! 快速设置 Wi‑Fi 详情子页：当前连接 + 可用网络列表 + 连接（开放/已保存/密码）。
//! 数据来自 Windows 原生 WLAN API（`desktop_shell_wifi_networks` /
//! `desktop_shell_wifi_connect`）；列表按已连接、已保存、信号排序，扫描失败如实提示。
//! 刷新时保留旧列表并在上方显示扫描条，结束后显示「上次扫描 刚刚 / N 秒前」；
//! 未保存的 WPA3‑Personal / 企业 802.1X / WEP 网络在该行下方指引到 Wi‑Fi 设置。

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  desktopShellWifiConnect,
  desktopShellWifiNetworks,
  type DesktopShellMetrics,
  type DesktopShellWifiNetwork,
  type DesktopShellWifiNetworks,
} from "../../lib/bridge";
import ShellIcon from "../shellIcons";
import { SubHeader } from "./QuickSubViews";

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
  onChanged?: () => void;
  errorText: string | null;
}

type UnsupportedSecurityKind = "wpa3" | "enterprise" | "wep";

const UNSUPPORTED_NOTICE_TITLE = "企业认证与 WPA3 首次连接请使用 Wi‑Fi 设置";
const UNSUPPORTED_NOTICE_DETAIL: Record<UnsupportedSecurityKind, string> = {
  wpa3: "WPA3‑Personal 需要在系统设置里完成首次配对，此处暂不支持直接连接。",
  enterprise: "该网络需要企业 / 802.1X 认证，请在 Wi‑Fi 设置中连接。",
  wep: "该网络使用旧式 WEP 加密，请在 Wi‑Fi 设置中连接。",
};

/**
 * 纯函数：未保存的 WPA3‑Personal / 企业 802.1X / WEP 不在子页内连接，指引到 Wi‑Fi 设置
 * （对齐 wifi.rs `profile_kind`：这些加密方式无法由本应用创建配置）。已保存的网络直接连接。
 */
export function unsupportedSecurityKind(
  net: Pick<DesktopShellWifiNetwork, "secured" | "security" | "has_profile">,
): UnsupportedSecurityKind | null {
  if (!net.secured || net.has_profile) return null;
  const security = net.security ?? "";
  if (security.includes("WPA3")) return "wpa3";
  if (security.includes("企业")) return "enterprise";
  if (security === "WEP") return "wep";
  return null;
}

/** 纯函数：上次扫描相对时间（刚刚 / N 秒前 / N 分钟前）。 */
export function formatScanAgo(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (seconds < 5) return "刚刚";
  if (seconds < 60) return `${seconds} 秒前`;
  return `${Math.floor(seconds / 60)} 分钟前`;
}

function signalTone(signal: number): "high" | "mid" | "low" {
  if (signal >= 70) return "high";
  if (signal >= 40) return "mid";
  return "low";
}

function NetworkRow({
  net,
  connecting,
  disabled,
  expanded,
  password,
  onPasswordChange,
  onRequestPassword,
  onCancelPassword,
  onSubmitPassword,
  onConnect,
  notice,
  onRequestNotice,
  onOpenSettings,
}: {
  net: DesktopShellWifiNetwork;
  connecting: boolean;
  disabled: boolean;
  expanded: boolean;
  password: string;
  onPasswordChange: (value: string) => void;
  onRequestPassword: () => void;
  onCancelPassword: () => void;
  onSubmitPassword: (event: FormEvent<HTMLFormElement>) => void;
  onConnect: () => void;
  notice: UnsupportedSecurityKind | null;
  onRequestNotice: () => void;
  onOpenSettings: () => void;
}) {
  const unsupported = unsupportedSecurityKind(net);
  const needsPassword = net.secured && !net.has_profile && !unsupported;
  const actionLabel = connecting ? "连接中…" : "连接";
  return (
    <div className={`ds-wifi-item${net.connected ? " is-connected" : ""}${expanded || notice ? " is-expanded" : ""}`}>
      <div className="ds-wifi-row" data-tip={!net.connected && !net.connectable ? "该网络当前不可连接" : undefined}>
        <span className={`ds-wifi-ic tone-${signalTone(net.signal)}`} aria-hidden="true">
          <ShellIcon name={net.secured ? "lock" : "wifi"} size={17} />
        </span>
        <span className="ds-wifi-info">
          <b data-tip={net.ssid}>{net.ssid}</b>
          <small>
            <i className="ds-wifi-signal" aria-hidden="true">{net.signal}%</i>
            {net.security}
            {net.has_profile ? " · 已保存" : ""}
          </small>
        </span>
        {net.connected ? (
          <span className="ds-wifi-tag">已连接</span>
        ) : (
          <button
            type="button"
            className="ds-wifi-action"
            disabled={disabled || !net.connectable}
            aria-label={`连接 ${net.ssid}`}
            onClick={unsupported ? onRequestNotice : needsPassword ? onRequestPassword : onConnect}
          >
            {actionLabel}
          </button>
        )}
      </div>
      {expanded && !net.connected ? (
        <form className="ds-wifi-form" onSubmit={onSubmitPassword}>
          <input
            type="password"
            value={password}
            autoFocus
            aria-label={`${net.ssid} 密码`}
            placeholder="输入 Wi‑Fi 密码（8–63 位）"
            onChange={(event) => onPasswordChange(event.target.value)}
          />
          <button type="submit" className="ds-wifi-submit" disabled={disabled}>
            {actionLabel}
          </button>
          <button type="button" className="ds-wifi-cancel" disabled={disabled} onClick={onCancelPassword}>
            取消
          </button>
        </form>
      ) : null}
      {notice && !net.connected ? (
        <div className="ds-wifi-notice" role="status">
          <span className="ds-wifi-notice-ic" aria-hidden="true"><ShellIcon name="lock" size={14} /></span>
          <span className="ds-wifi-notice-txt">
            <b>{UNSUPPORTED_NOTICE_TITLE}</b>
            <small>{UNSUPPORTED_NOTICE_DETAIL[notice]}</small>
          </span>
          <button type="button" className="ds-wifi-notice-link" disabled={disabled} onClick={onOpenSettings}>
            打开 Wi‑Fi 设置
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default function WifiSubView({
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
  onChanged,
  errorText,
}: WifiSubProps) {
  const wifiOff = wifiSupported && !wifiOn;
  const airplaneBlocked = radioReady && airplaneOn && !wifiOn;
  const active = !wifiOff && !airplaneBlocked;
  const [state, setState] = useState<DesktopShellWifiNetworks | null>(null);
  const [loading, setLoading] = useState(false);
  const [netError, setNetError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [passwordSsid, setPasswordSsid] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [notice, setNotice] = useState<{ ssid: string; kind: UnsupportedSecurityKind } | null>(null);
  const [scannedAt, setScannedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async (scan: boolean) => {
    setLoading(true);
    setNetError(null);
    try {
      const next = await desktopShellWifiNetworks(scan);
      setState(next);
      if (!next.available && next.message) setNetError(next.message);
      else setScannedAt(Date.now());
    } catch (cause) {
      setNetError(String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) {
      void load(true);
    } else {
      setState(null);
      setNetError(null);
      setPasswordSsid(null);
      setPassword("");
      setNotice(null);
      setScannedAt(null);
    }
  }, [active, load, wifiOn]);

  // 「上次扫描 N 秒前」每 5 秒刷新相对时间，不重新请求网络列表。
  useEffect(() => {
    if (!active || scannedAt == null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [active, scannedAt]);

  const connect = async (net: DesktopShellWifiNetwork, pwd?: string) => {
    if (connecting) return;
    setConnecting(net.ssid);
    setNetError(null);
    setNotice(null);
    try {
      await desktopShellWifiConnect(net.ssid, pwd ?? null);
      setPasswordSsid(null);
      setPassword("");
      onChanged?.();
      await load(false);
    } catch (cause) {
      setNetError(String(cause));
    } finally {
      setConnecting(null);
    }
  };

  const submitPassword = (net: DesktopShellWifiNetwork) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password.length < 8 || password.length > 63) {
      setNetError("Wi‑Fi 密码长度需为 8–63 个字符");
      return;
    }
    void connect(net, password);
  };

  // 未保存的 WPA3‑Personal / 企业 802.1X / WEP：不展开密码框、不调用连接，
  // 在该行下方给出指引与「打开 Wi‑Fi 设置」链接（对齐原型 v20 与 wifi.rs profile_kind）。
  const requestNotice = (net: DesktopShellWifiNetwork) => {
    if (connecting) return;
    const kind = unsupportedSecurityKind(net);
    if (!kind) return;
    setPasswordSsid(null);
    setPassword("");
    setNetError(null);
    setNotice({ ssid: net.ssid, kind });
  };

  const networks = state?.networks ?? [];
  const scanAgo = scannedAt != null ? formatScanAgo(now - scannedAt) : "";
  const shownError = errorText ?? netError;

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
      <div className="ds-qs-subbody ds-wifi-body">
        {wifiOff ? (
          <div className="ds-panel-empty ds-bt-empty">
            <strong>Wi‑Fi 已关闭</strong>
            <span>打开右上角开关后，可查看并连接可用网络。</span>
          </div>
        ) : airplaneBlocked ? (
          <div className="ds-panel-empty ds-bt-empty">
            <strong>飞行模式已开启</strong>
            <span>关闭飞行模式后，Wi‑Fi 才能连接网络。</span>
          </div>
        ) : (
          <>
            {network?.wifi_ssid ? (
              <div className="ds-qs-net-card">
                <span className="ds-qs-net-ic" aria-hidden="true"><ShellIcon name="wifi" size={18} /></span>
                <span className="ds-qs-net-info">
                  <b data-tip={network.wifi_ssid}>{network.wifi_ssid}</b>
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
              <div className="ds-panel-empty ds-bt-empty ds-wifi-offline">
                <strong>未连接到 Wi‑Fi 网络</strong>
                <span>选择下方可用网络进行连接。</span>
              </div>
            )}

            <div className="ds-wifi-head">
              <span>可用网络</span>
              <small>
                {loading
                  ? "正在扫描…"
                  : `${networks.length} 个${scanAgo ? ` · 上次扫描 ${scanAgo}` : ""}`}
              </small>
            </div>
            {loading && networks.length > 0 ? (
              <div className="ds-wifi-scanbar" role="status">正在扫描附近的 Wi‑Fi 网络…</div>
            ) : null}
            {loading && networks.length === 0 ? (
              <div className="ds-wifi-state" role="status">正在扫描附近的 Wi‑Fi 网络…</div>
            ) : null}
            {!loading && !netError && state?.available && networks.length === 0 ? (
              <div className="ds-wifi-state">未发现可用网络，可点击「刷新」重新扫描。</div>
            ) : null}
            {networks.length > 0 ? (
              <div className="ds-wifi-list">
                {networks.map((net) => (
                  <NetworkRow
                    key={net.ssid}
                    net={net}
                    connecting={connecting === net.ssid}
                    disabled={connecting !== null || busy}
                    expanded={passwordSsid === net.ssid}
                    password={password}
                    onPasswordChange={setPassword}
                    onRequestPassword={() => {
                      setPasswordSsid(net.ssid);
                      setPassword("");
                      setNetError(null);
                      setNotice(null);
                    }}
                    onCancelPassword={() => {
                      setPasswordSsid(null);
                      setPassword("");
                      setNetError(null);
                    }}
                    onSubmitPassword={submitPassword(net)}
                    onConnect={() => void connect(net)}
                    notice={notice && notice.ssid === net.ssid ? notice.kind : null}
                    onRequestNotice={() => requestNotice(net)}
                    onOpenSettings={onSettings}
                  />
                ))}
              </div>
            ) : null}
            <div className="ds-panel-note">
              {wifiSupported
                ? "网络列表来自 Windows WLAN 扫描；已保存网络直接连接，WPA/WPA2‑Personal 新网络输入密码后连接。企业认证与 WPA3 首次连接请使用 Wi‑Fi 设置。"
                : "当前环境无法读取或控制 Wi‑Fi 开关；请在 Windows 网络设置中查看可用网络。"}
            </div>
          </>
        )}
      </div>
      <footer className="ds-qs-subfoot">
        <button type="button" className="ds-qs-link" onClick={onSettings}>Wi‑Fi 设置</button>
        <button
          type="button"
          className="ds-qs-link"
          disabled={loading}
          onClick={() => {
            onRefresh();
            if (active) void load(true);
          }}
        >
          刷新
        </button>
      </footer>
      {shownError ? <div className="ds-panel-error" role="alert">{shownError}</div> : null}
    </div>
  );
}