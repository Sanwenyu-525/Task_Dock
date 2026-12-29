//! 桌面层设置区（挂在「窗口与快捷键」页）：启用开关（开启前确认）、运行状态、隐身/显示。
//! 运行时状态全部来自后端 `desktop_layer_status` 实时回读，不伪造。

import { useCallback, useEffect, useRef, useState } from "react";
import { Eye, EyeOff, Layers, MonitorCog } from "lucide-react";
import { ConfirmDialog, Switch } from "../ui";
import {
  desktopLayerOpenCabin,
  desktopLayerSetEnabled,
  desktopLayerSetHidden,
  desktopLayerSetTakeOverIcons,
  desktopLayerStatus,
  type DesktopLayerStatus,
} from "../../lib/bridge";
import { useSettingsStore } from "../../store/useSettingsStore";
import { reportError } from "../../lib/errorReport";
import { useLocale } from "../../hooks/useLocale";

export default function DesktopLayerSection() {
  const { t } = useLocale();
  const settings = useSettingsStore((s) => s.settings);
  const [status, setStatus] = useState<DesktopLayerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmEnable, setConfirmEnable] = useState(false);
  const [confirmTakeOver, setConfirmTakeOver] = useState(false);
  const [confirmLegacy, setConfirmLegacy] = useState<string | null>(null);
  const takeoverInFlight = useRef(false);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await desktopLayerStatus());
    } catch (error) {
      reportError(error, { operation: "desktop_layer_status" });
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const supported = status?.supported ?? true;
  const enabled = Boolean(status?.enabled);
  const takeOverIcons = Boolean(status?.take_over_icons);
  const recovery = status?.icons_recovery ?? null;
  const takeOverDesired = recovery ? takeOverIcons : takeOverIcons || Boolean(settings?.desktop_layer_take_over_icons);
  // 期望开着但没挂上 = 退化形态：窗口不显示，原因如实给出。
  const degraded = !enabled && (Boolean(status?.desired) || Boolean(settings?.desktop_layer_enabled));

  const stateText = enabled
    ? status?.hidden
      ? `${t("settings.desktopLayer.stateOn")} · ${t("settings.desktopLayer.stateHidden")}`
      : t("settings.desktopLayer.stateOn")
    : degraded
      ? t("settings.desktopLayer.stateDegraded", { error: status?.last_error ?? "" })
      : t("settings.desktopLayer.stateOff");

  async function applyEnabled(next: boolean) {
    setBusy(true);
    try {
      setStatus(await desktopLayerSetEnabled(next));
      await useSettingsStore.getState().load();
    } catch (error) {
      reportError(error, { operation: t("settings.desktopLayer.enable") });
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  }

  async function toggleHidden(next: boolean) {
    setBusy(true);
    try {
      setStatus(await desktopLayerSetHidden(next));
    } catch (error) {
      reportError(error, {
        operation: next ? t("settings.desktopLayer.hide") : t("settings.desktopLayer.show"),
      });
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  }

  async function openCabin() {
    setBusy(true);
    try {
      setStatus(await desktopLayerOpenCabin(false));
    } catch (error) {
      reportError(error, { operation: t("settings.desktopLayer.openCabin") });
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  }

  async function applyTakeOver(next: boolean, acknowledgement?: string) {
    if (takeoverInFlight.current) return;
    takeoverInFlight.current = true;
    setBusy(true);
    try {
      setStatus(await (acknowledgement === undefined
        ? desktopLayerSetTakeOverIcons(next)
        : desktopLayerSetTakeOverIcons(next, acknowledgement)));
      await useSettingsStore.getState().load();
    } catch (error) {
      reportError(error, { operation: t("settings.desktopLayer.takeOver") });
      await refreshStatus();
      // Backend may have saved the off intent even if restoration failed.
      await useSettingsStore.getState().load();
    } finally {
      takeoverInFlight.current = false;
      setBusy(false);
    }
  }

  function onToggleTakeOver(next: boolean) {
    if (busy || !supported || !enabled || recovery) return;
    if (next) setConfirmTakeOver(true);
    else void applyTakeOver(false);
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
    <div className="desktop-layer-section" data-testid="desktop-layer-section">
      <div className="setting-row">
        <span>
          <Layers size={12} aria-hidden="true" /> {t("settings.desktopLayer.title")}
          <span className="chip" style={{ marginLeft: 6 }}>{t("settings.desktopLayer.badge")}</span>
        </span>
        <Switch
          checked={enabled}
          disabled={busy || !supported}
          ariaLabel={t("settings.desktopLayer.enable")}
          onChange={onToggleEnable}
        />
      </div>
      <div className="setting-note">{t("settings.desktopLayer.desc")}</div>
      {!supported ? (
        <div className="setting-note" data-testid="desktop-layer-unsupported">
          {t("settings.desktopLayer.unsupported")}
        </div>
      ) : null}
      <div className="setting-note" data-testid="desktop-layer-status">
        <strong>{t("settings.desktopLayer.status")}</strong>
        {" · "}
        {stateText}
      </div>
      {degraded ? (
        <div className="setting-row" data-testid="desktop-layer-degraded">
          <span>{t("settings.desktopLayer.degradedHint")}</span>
          <span style={{ display: "inline-flex", gap: 6 }}>
            <button
              type="button"
              className="btn sm"
              data-testid="desktop-layer-open-cabin"
              disabled={busy}
              onClick={() => void openCabin()}
            >
              {t("settings.desktopLayer.openCabin")}
            </button>
            <button
              type="button"
              className="btn sm"
              data-testid="desktop-layer-turn-off"
              disabled={busy}
              onClick={() => void applyEnabled(false)}
            >
              {t("settings.desktopLayer.turnOff")}
            </button>
          </span>
        </div>
      ) : null}
      {enabled && !status?.watcher_active ? (
        <div className="setting-note" data-testid="desktop-layer-watcher-off">
          {t("settings.desktopLayer.watcherOff")}
        </div>
      ) : null}
      {enabled ? (
        <div className="setting-row" data-testid="desktop-layer-toggle-hidden">
          <span>{status?.hidden ? t("settings.desktopLayer.stateHidden") : t("settings.desktopLayer.hide")}</span>
          <button
            type="button"
            className="btn sm"
            data-testid="desktop-layer-toggle-hidden-btn"
            disabled={busy}
            onClick={() => void toggleHidden(!status?.hidden)}
          >
            {status?.hidden ? (
              <Eye size={12} aria-hidden="true" />
            ) : (
              <EyeOff size={12} aria-hidden="true" />
            )}{" "}
            {status?.hidden ? t("settings.desktopLayer.show") : t("settings.desktopLayer.hide")}
          </button>
        </div>
      ) : null}

      <div className="setting-row" data-testid="desktop-layer-takeover-row">
        <span>
          <MonitorCog size={12} aria-hidden="true" /> {t("settings.desktopLayer.takeOver")}
        </span>
        <Switch
          checked={takeOverDesired}
          disabled={busy || !supported || !enabled || Boolean(recovery)}
          ariaLabel={t("settings.desktopLayer.takeOver")}
          onChange={onToggleTakeOver}
        />
      </div>
      <div className="setting-note">{t("settings.desktopLayer.takeOverDesc")}</div>
      {!enabled && !recovery ? (
        <div className="setting-note" data-testid="desktop-layer-takeover-need-layer">
          {t("settings.desktopLayer.takeOverNeedLayer")}
        </div>
      ) : null}
      <div className="setting-note" data-testid="desktop-layer-takeover-status">
        {recovery ? (
          <strong>{t("settings.desktopLayer.recoveryPending")}</strong>
        ) : takeOverIcons ? (
          t("settings.desktopLayer.takeOverOn")
        ) : status?.icons_last_error ? (
          t("settings.desktopLayer.takeOverError", { error: status.icons_last_error })
        ) : (
          t("settings.desktopLayer.takeOverOff")
        )}
      </div>
      {recovery && supported ? (
        <>
          {status?.icons_last_error ? <div className="setting-note settings-error" role="status">{status.icons_last_error}</div> : null}
          {recovery.kind === "legacy_ready" ? (
            <div className="setting-row" data-testid="desktop-layer-legacy-recovery">
              <span>{t("settings.desktopLayer.legacyCheck")}</span>
              <button type="button" className="btn sm ghost" disabled={busy}
                onClick={() => setConfirmLegacy(recovery.fingerprint)}>
                {t("settings.desktopLayer.legacyConfirm")}
              </button>
            </div>
          ) : (
            <div className="setting-row" data-testid="desktop-layer-recovery-retry-row">
              <span>{t(recovery.kind === "legacy_blocked" ? "settings.desktopLayer.legacyBlocked" : "settings.desktopLayer.recoveryRetryHint")}</span>
              <button type="button" className="btn sm ghost" disabled={busy}
                data-testid="desktop-layer-recovery-retry"
                onClick={() => void applyTakeOver(false)}>
                {t(recovery.kind === "legacy_blocked" ? "settings.desktopLayer.recoveryRecheck" : "settings.desktopLayer.recoveryRetry")}
              </button>
            </div>
          )}
        </>
      ) : null}
      {enabled && !takeOverIcons && !recovery ? (
        <div className="setting-note" data-testid="desktop-layer-overlay-hint">
          {t("settings.desktopLayer.overlayHint")}
        </div>
      ) : null}
      {!recovery ? (
        <div className="setting-note" data-testid="desktop-layer-takeover-pending">
          {t("settings.desktopLayer.takeOverPending")}
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmLegacy !== null}
        title={t("settings.desktopLayer.legacyConfirmTitle")}
        detail={t("settings.desktopLayer.legacyConfirmDetail")}
        confirmLabel={t("settings.desktopLayer.legacyArchive")}
        cancelLabel={t("settings.desktopLayer.cancel")}
        busy={busy}
        onConfirm={() => {
          const acknowledgement = confirmLegacy;
          setConfirmLegacy(null);
          if (!busy && acknowledgement && recovery?.kind === "legacy_ready" && recovery.fingerprint === acknowledgement) {
            void applyTakeOver(false, acknowledgement);
          }
        }}
        onCancel={() => setConfirmLegacy(null)}
      />
      <ConfirmDialog
        open={confirmEnable}
        title={t("settings.desktopLayer.confirmEnableTitle")}
        detail={t("settings.desktopLayer.confirmEnableDetail")}
        confirmLabel={t("settings.desktopLayer.confirmEnable")}
        cancelLabel={t("settings.desktopLayer.cancel")}
        busy={busy}
        onConfirm={() => {
          setConfirmEnable(false);
          void applyEnabled(true);
        }}
        onCancel={() => setConfirmEnable(false)}
      />
      <ConfirmDialog
        open={confirmTakeOver}
        title={t("settings.desktopLayer.confirmTakeOverTitle")}
        detail={t("settings.desktopLayer.confirmTakeOverDetail")}
        confirmLabel={t("settings.desktopLayer.confirmTakeOver")}
        cancelLabel={t("settings.desktopLayer.cancel")}
        busy={busy}
        onConfirm={() => {
          setConfirmTakeOver(false);
          void applyTakeOver(true);
        }}
        onCancel={() => setConfirmTakeOver(false)}
      />
    </div>
  );
}
