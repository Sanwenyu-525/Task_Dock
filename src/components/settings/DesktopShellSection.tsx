//! 桌面壳层设置区（挂在「窗口与快捷键」页）：
//! 启用开关（开启前确认）/ 运行状态 / 恢复原生任务栏 / Win 键唤起开关。
//! 运行时状态全部来自后端 `desktop_shell_status` 实时回读，不伪造。

import { useCallback, useEffect, useState } from "react";
import { Monitor, RotateCcw } from "lucide-react";
import { ConfirmDialog, Switch } from "../ui";
import {
  desktopShellIntegrationsStatus,
  desktopShellRequestPermission,
  desktopShellRestoreNative,
  desktopShellSetAutoHide,
  desktopShellSetEnabled,
  desktopShellSetWeatherCity,
  desktopShellStatus,
  desktopShellWeatherSettings,
  onDesktopShellIntegrationsChanged,
  onSettingsChanged,
  type DesktopShellIntegrationsStatus,
  type DesktopShellStatus,
  type PermissionState,
  type WeatherSettings,
} from "../../lib/bridge";
import { useSettingsStore } from "../../store/useSettingsStore";
import { reportError } from "../../lib/errorReport";
import { useLocale } from "../../hooks/useLocale";
import DesktopShellAppearanceSection from "./DesktopShellAppearanceSection";

export default function DesktopShellSection() {
  const { t } = useLocale();
  const settings = useSettingsStore((s) => s.settings);
  const [status, setStatus] = useState<DesktopShellStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmEnable, setConfirmEnable] = useState(false);
  const [integrations, setIntegrations] = useState<DesktopShellIntegrationsStatus | null>(null);
  const [weatherSettings, setWeatherSettings] = useState<WeatherSettings | null>(null);
  const [cityInput, setCityInput] = useState("");
  const [citySaving, setCitySaving] = useState(false);
  const [autoHideBusy, setAutoHideBusy] = useState(false);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await desktopShellStatus());
    } catch (error) {
      reportError(error, { operation: "desktop_shell_status" });
    }
  }, []);

  const refreshExtras = useCallback(async () => {
    try {
      const [nextIntegrations, nextWeather] = await Promise.all([
        desktopShellIntegrationsStatus(),
        desktopShellWeatherSettings(),
      ]);
      setIntegrations(nextIntegrations);
      setWeatherSettings(nextWeather);
      setCityInput((prev) => (prev === "" ? nextWeather.city ?? "" : prev));
    } catch (error) {
      reportError(error, { operation: "desktop_shell_integrations_status" });
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    void refreshExtras();
  }, [refreshStatus, refreshExtras]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onDesktopShellIntegrationsChanged(() => {
      void refreshExtras();
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [refreshExtras]);

  const permissionLabel = (state: PermissionState | undefined): string => {
    switch (state) {
      case "allowed":
        return "已允许";
      case "denied":
        return "已拒绝";
      case "unspecified":
        return "未授权";
      default:
        return "不可用";
    }
  };

  async function requestPermission(kind: "notifications" | "calendar" | "location" | "radios") {
    try {
      await desktopShellRequestPermission(kind);
      await refreshExtras();
    } catch (error) {
      reportError(error, { operation: `desktop_shell_request_permission:${kind}` });
      await refreshExtras();
    }
  }

  async function saveCity(city: string | null) {
    if (citySaving) return;
    setCitySaving(true);
    try {
      const next = await desktopShellSetWeatherCity(city);
      setWeatherSettings(next);
      setCityInput(next.city ?? "");
    } catch (error) {
      reportError(error, { operation: "desktop_shell_set_weather_city" });
    } finally {
      setCitySaving(false);
    }
  }

  // 从 Dock 的「切回原生任务栏」按钮或其它窗口改动壳层设置时，重新回读运行态，
  // 避免设置页停留在旧的「运行中」状态。
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onSettingsChanged((payload) => {
      if (
        payload.keys.some(
          (key) =>
            key === "desktop_shell_enabled" ||
            key === "desktop_shell_win_key" ||
            key === "desktop_shell_auto_hide",
        )
      ) {
        void refreshStatus();
      }
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [refreshStatus]);

  const supported = status?.supported ?? true;
  const enabled = status?.enabled ?? Boolean(settings?.desktop_shell_enabled);
  const desired = Boolean(settings?.desktop_shell_enabled) || Boolean(status?.desired);
  const hookUnavailable = Boolean(status?.enabled && status.win_key_enabled && !status.hook_active);
  const winKeyChecked = settings?.desktop_shell_win_key ?? status?.win_key_enabled ?? true;
  const autoHideChecked = status?.auto_hide_enabled ?? false;

  async function applyEnabled(next: boolean) {
    setBusy(true);
    try {
      const result = await desktopShellSetEnabled(next);
      setStatus(result);
      await useSettingsStore.getState().load();
    } catch (error) {
      reportError(error, {
        operation: next ? t("settings.desktopShell.enable") : t("settings.desktopShell.restore"),
      });
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  }

  async function restoreNative() {
    setBusy(true);
    try {
      const result = await desktopShellRestoreNative();
      setStatus(result);
      await useSettingsStore.getState().load();
    } catch (error) {
      reportError(error, { operation: t("settings.desktopShell.restore") });
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  }

  async function toggleWinKey(next: boolean) {
    setBusy(true);
    try {
      await useSettingsStore.getState().update({ desktop_shell_win_key: next });
      await refreshStatus();
    } catch (error) {
      reportError(error, { operation: t("settings.desktopShell.winKey") });
    } finally {
      setBusy(false);
    }
  }

  async function toggleAutoHide(next: boolean) {
    setAutoHideBusy(true);
    try {
      await desktopShellSetAutoHide(next);
      await refreshStatus();
    } catch (error) {
      reportError(error, { operation: t("settings.desktopShell.autoHide") });
      await refreshStatus();
    } finally {
      setAutoHideBusy(false);
    }
  }

  function onToggleEnable(next: boolean) {
    if (busy || !supported) return;
    if (next) {
      setConfirmEnable(true);
    } else {
      void applyEnabled(false);
    }
  }

  return (
    <div className="desktop-shell-section" data-testid="desktop-shell-section">
      <div className="setting-row">
        <span>
          <Monitor size={12} aria-hidden="true" /> {t("settings.desktopShell.title")}
          <span className="chip" style={{ marginLeft: 6 }}>{t("settings.desktopShell.badge")}</span>
        </span>
        <Switch
          checked={enabled}
          disabled={busy || !supported}
          ariaLabel={t("settings.desktopShell.enable")}
          onChange={onToggleEnable}
        />
      </div>
      <div className="setting-note">{t("settings.desktopShell.desc")}</div>
      {!supported ? (
        <div className="setting-note" data-testid="desktop-shell-unsupported">
          {t("settings.desktopShell.unsupported")}
        </div>
      ) : null}
      <div className="setting-note" data-testid="desktop-shell-status">
        <strong>{t("settings.desktopShell.status")}</strong>
        {" · "}
        {status?.enabled
          ? t("settings.desktopShell.stateOn", { px: status.reserved_height_px })
          : t("settings.desktopShell.stateOff")}
        {status?.enabled
          ? ` · ${status.hook_active ? t("settings.desktopShell.hookOn") : t("settings.desktopShell.hookOff")}`
          : ""}
        {status?.native_preview ? " · 正在预览原生任务栏" : ""}
      </div>
      <div className="setting-note" data-testid="desktop-shell-integrations">
        <strong>系统集成</strong>
        {" · "}
        {integrations
          ? integrations.packaged
            ? `已打包${integrations.package_name ? `（${integrations.package_name}）` : ""}`
            : "未打包（MSIX/稀疏包身份未注册）"
          : "读取中…"}
        {integrations ? (
          <>
            {" · "}通知：{permissionLabel(integrations.notifications)}
            {" · "}本地日历：{permissionLabel(integrations.calendar)}
            {" · "}定位：{permissionLabel(integrations.location)}
            {" · "}无线电：{permissionLabel(integrations.radios)}
          </>
        ) : null}
      </div>
      {integrations && !integrations.packaged ? (
        <div className="setting-note">
          当前未以 MSIX/稀疏包运行：系统通知镜像、Windows 本地日历、Radio 真实开关与系统定位不可用，其余 v2 能力不受影响。
        </div>
      ) : null}
      {integrations?.packaged ? (
        <div className="setting-note" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" className="btn sm" onClick={() => void requestPermission("notifications")}>授权通知</button>
          <button type="button" className="btn sm" onClick={() => void requestPermission("calendar")}>授权本地日历</button>
          <button type="button" className="btn sm" onClick={() => void requestPermission("location")}>授权定位</button>
          <button type="button" className="btn sm" onClick={() => void requestPermission("radios")}>授权无线电</button>
        </div>
      ) : null}
      <div className="setting-row">
        <span>天气回退城市（自动定位失败时）</span>
        <span style={{ display: "inline-flex", gap: 6 }}>
          <input
            type="text"
            value={cityInput}
            placeholder="留空 = 自动定位"
            disabled={citySaving}
            onChange={(event) => setCityInput(event.target.value)}
            style={{ width: 130 }}
          />
          <button
            type="button"
            className="btn sm"
            disabled={citySaving}
            onClick={() => void saveCity(cityInput.trim() ? cityInput.trim() : null)}
          >
            保存
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={citySaving || !weatherSettings?.city}
            onClick={() => void saveCity(null)}
          >
            恢复自动
          </button>
        </span>
      </div>
      <div className="setting-note">
        {weatherSettings?.city
          ? `当前手动城市：${weatherSettings.city}（天气改用该城市，不再读取系统定位）`
          : `当前为自动定位（Windows 定位授权：${permissionLabel(weatherSettings?.location_status)}）`}
      </div>
      {status?.crash_recovered ? (
        <div className="setting-note" data-testid="desktop-shell-recovered">
          {t("settings.desktopShell.stateRecovered")}
        </div>
      ) : null}
      {status?.last_error ? (
        <div
          className="setting-note"
          data-testid="desktop-shell-error"
          style={{ color: "var(--danger, #dc2626)" }}
        >
          {t("settings.desktopShell.stateError", { error: status.last_error })}
        </div>
      ) : null}
      <div className="setting-row">
        <span>{t("settings.desktopShell.winKey")}</span>
        <Switch
          checked={winKeyChecked}
          disabled={busy || !status?.enabled || hookUnavailable}
          ariaLabel={t("settings.desktopShell.winKey")}
          onChange={(v) => void toggleWinKey(v)}
        />
      </div>
      <div className="setting-note">{t("settings.desktopShell.winKeyDesc")}</div>
      <DesktopShellAppearanceSection />
      <div className="setting-row">
        <span>{t("settings.desktopShell.autoHide")}</span>
        <Switch
          checked={autoHideChecked}
          disabled={busy || autoHideBusy || !status?.enabled}
          ariaLabel={t("settings.desktopShell.autoHide")}
          onChange={(v) => void toggleAutoHide(v)}
        />
      </div>
      <div className="setting-note">{t("settings.desktopShell.autoHideDesc")}</div>
      {/* 未启用且无待恢复状态时整块隐藏：只留标题会让右侧空着像缺了按钮，
          且 Ctrl+Win+T / 看护进程说明只在壳层运行时有意义。 */}
      {(status?.enabled || desired) ? (
        <>
          <div className="setting-row">
            <span>{t("settings.desktopShell.emergency")}</span>
            <button
              type="button"
              className="btn sm"
              data-testid="desktop-shell-restore"
              disabled={busy}
              onClick={() => void restoreNative()}
            >
              <RotateCcw size={12} aria-hidden="true" /> {t("settings.desktopShell.restore")}
            </button>
          </div>
          <div className="setting-note">{t("settings.desktopShell.emergencyDesc")}</div>
        </>
      ) : null}

      <ConfirmDialog
        open={confirmEnable}
        title={t("settings.desktopShell.confirmEnableTitle")}
        detail={t("settings.desktopShell.confirmEnableDetail")}
        confirmLabel={t("settings.desktopShell.confirmEnable")}
        cancelLabel={t("settings.desktopShell.cancel")}
        busy={busy}
        onConfirm={() => {
          setConfirmEnable(false);
          void applyEnabled(true);
        }}
        onCancel={() => setConfirmEnable(false)}
      />
    </div>
  );
}