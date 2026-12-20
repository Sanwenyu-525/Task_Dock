//! 胶囊 · 桌面面板：把「桌面壳层（替换 Windows 任务栏）」与「桌面层（桌面上的胶囊）」
//! 两个实验开关收进胶囊，随手开关与应急恢复，无需打开完整工作台设置。
//!
//! 约束：
//! - 胶囊被 Win32 区域裁剪，确认启用统一走面板内 `.cap-confirm` 条，不用全局 Dialog；
//! - 运行态只读后端 `*_status` 回读（useDesktopPanel），开关值在未回读前才回退设置期望值；
//! - 布局遵循胶囊面板刻度：PanelHead + .cap-list 卡片 + .cap-foot，
//!   两行/多段信息用 `.cap-card` 卡片而不是带阴影的自造容器。

import { ChevronRight, Eye, EyeOff, Layers, Monitor, RefreshCw, RotateCcw } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { useSettingsStore } from "../../store/useSettingsStore";
import { Switch } from "../ui";
import { PanelHead } from "./PanelKit";
import { useDesktopPanel } from "./DesktopLite.useDesktop";

export default function DesktopLite() {
  const { t } = useLocale();
  const panel = useDesktopPanel();
  const settings = useSettingsStore((s) => s.settings);
  const shell = panel.shellStatus;
  const layer = panel.layerStatus;

  const shellSupported = shell?.supported ?? true;
  const shellEnabled = shell?.enabled ?? Boolean(settings?.desktop_shell_enabled);
  const shellDesired = Boolean(settings?.desktop_shell_enabled) || Boolean(shell?.desired);
  const shellHookUnavailable = Boolean(shell?.enabled && shell.win_key_enabled && !shell.hook_active);
  const winKeyChecked = settings?.desktop_shell_win_key ?? shell?.win_key_enabled ?? true;
  const shellStateLabel = !shellSupported
    ? t("capsule.desktop.stateUnsupported")
    : !shell
      ? t("capsule.desktop.loading")
      : shellEnabled
        ? t("capsule.desktop.stateOn")
        : t("capsule.desktop.stateOff");
  const shellStateClass = !shellSupported
    ? "state-unknown"
    : shell?.last_error && !shellEnabled
      ? "state-failed"
      : shellEnabled
        ? "state-running"
        : "state-unknown";

  const layerSupported = layer?.supported ?? true;
  const layerEnabled = Boolean(layer?.enabled);
  const layerHidden = Boolean(layer?.hidden);
  const layerDegraded =
    !layerEnabled && (Boolean(layer?.desired) || Boolean(settings?.desktop_layer_enabled));
  const layerStateLabel = !layerSupported
    ? t("capsule.desktop.stateUnsupported")
    : !layer
      ? t("capsule.desktop.loading")
      : layerEnabled
        ? layerHidden
          ? t("capsule.desktop.stateHidden")
          : t("capsule.desktop.stateOn")
        : layerDegraded
          ? t("capsule.desktop.stateDegraded")
          : t("capsule.desktop.stateOff");
  const layerStateClass = !layerSupported
    ? "state-unknown"
    : layerDegraded
      ? "state-failed"
      : layerEnabled
        ? layerHidden
          ? "state-waiting"
          : "state-running"
        : "state-unknown";

  const confirmTitle =
    panel.confirm === "shell"
      ? t("capsule.desktop.confirmShellTitle")
      : t("capsule.desktop.confirmLayerTitle");
  const confirmDetail =
    panel.confirm === "shell"
      ? t("capsule.desktop.confirmShellDetail")
      : t("capsule.desktop.confirmLayerDetail");
  const confirmOk =
    panel.confirm === "shell"
      ? t("capsule.desktop.confirmShellOk")
      : t("capsule.desktop.confirmLayerOk");
  const confirmBusy = panel.confirm === "shell" ? panel.shellBusy : panel.layerBusy;

  return (
    <>
      <PanelHead
        title={t("capsule.desktop.title")}
        sub={t("capsule.desktop.sub")}
        actions={
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={t("capsule.desktop.refresh")}
            data-tip={t("capsule.desktop.refresh")}
            data-tip-placement="left"
            onClick={panel.refresh}
          >
            <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />
          </button>
        }
      />

      {panel.confirm ? (
        <div className="cap-desk-bar" role="region" aria-live="polite">
          <div
            className="cap-card cap-confirm"
            role="alertdialog"
            aria-label={confirmTitle}
            data-testid="capsule-desktop-confirm"
          >
            <p className="cap-confirm-text">
              {confirmTitle}
              <span>{confirmDetail}</span>
            </p>
            <div className="cap-confirm-actions">
              <button
                type="button"
                className="cap-mini is-primary"
                data-testid="capsule-desktop-confirm-ok"
                disabled={confirmBusy}
                onClick={panel.confirmPending}
              >
                {confirmOk}
              </button>
              <button
                type="button"
                className="cap-mini"
                data-testid="capsule-desktop-confirm-cancel"
                disabled={confirmBusy}
                onClick={panel.cancelConfirm}
              >
                {t("capsule.desktop.cancel")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="cap-list cap-desk-list">
        {/* ── 桌面壳层：替换 Windows 任务栏 ── */}
        <section
          className="cap-card cap-desk-card"
          data-testid="capsule-desktop-shell"
          aria-label={t("capsule.desktop.taskbarTitle")}
        >
          <div className="cap-desk-head">
            <span className="cap-desk-icon" aria-hidden="true">
              <Monitor size={16} strokeWidth={1.8} />
            </span>
            <div className="cap-desk-heading">
              <div className="cap-desk-title-line">
                <span className="cap-desk-title">{t("capsule.desktop.taskbarTitle")}</span>
                <span className="cap-desk-tag">{t("capsule.desktop.taskbarTag")}</span>
              </div>
              <p className="cap-desk-desc">{t("capsule.desktop.taskbarDesc")}</p>
            </div>
            <Switch
              checked={shellEnabled}
              disabled={panel.shellBusy || !shellSupported}
              ariaLabel={t("capsule.desktop.enableShell")}
              className="cap-desk-switch"
              onChange={panel.requestToggleShell}
            />
          </div>

          <div className="cap-desk-status-line">
            <span
              className={`cap-state ${shellStateClass}`}
              data-testid="capsule-desktop-shell-state"
            >
              {shellStateLabel}
            </span>
            {shellEnabled && shell ? (
              <span className="cap-desk-meta" data-testid="capsule-desktop-shell-meta">
                {t("capsule.desktop.shellReserved", { px: shell.reserved_height_px })}
                {" · "}
                {shell.hook_active
                  ? t("capsule.desktop.shellHookOn")
                  : t("capsule.desktop.shellHookOff")}
              </span>
            ) : null}
          </div>

          {panel.shellLoadError && !shell ? (
            <p className="cap-desk-note is-error">
              {t("capsule.desktop.statusFailed", { error: panel.shellLoadError })}
            </p>
          ) : null}
          {!shellSupported ? (
            <p className="cap-desk-note">{t("capsule.desktop.unsupportedShell")}</p>
          ) : null}
          {shell?.native_preview ? (
            <p className="cap-desk-note" data-testid="capsule-desktop-shell-preview">
              {t("capsule.desktop.shellPreview")}
            </p>
          ) : null}
          {shell?.crash_recovered ? (
            <p className="cap-desk-note" data-testid="capsule-desktop-shell-recovered">
              {t("capsule.desktop.recovered")}
            </p>
          ) : null}
          {shell?.last_error ? (
            <p
              className="cap-desk-note is-error"
              data-testid="capsule-desktop-shell-error"
            >
              {t("capsule.desktop.error", { error: shell.last_error })}
            </p>
          ) : null}

          {shellEnabled ? (
            <div className="cap-desk-subrow">
              <span className="cap-desk-sub-label">{t("capsule.desktop.winKey")}</span>
              <Switch
                checked={winKeyChecked}
                disabled={panel.shellBusy || shellHookUnavailable}
                ariaLabel={t("capsule.desktop.winKey")}
                className="cap-desk-switch"
                onChange={(next) => void panel.toggleWinKey(next)}
              />
            </div>
          ) : null}
          {shellEnabled || shellDesired ? (
            <div className="cap-desk-actions">
              <button
                type="button"
                className="cap-mini cap-desk-action"
                data-testid="capsule-desktop-shell-restore"
                disabled={panel.shellBusy}
                onClick={() => void panel.restoreNative()}
              >
                <RotateCcw size={12} aria-hidden="true" />
                {t("capsule.desktop.restoreNative")}
              </button>
            </div>
          ) : null}
        </section>

        {/* ── 桌面层：桌面上的胶囊 ── */}
        <section
          className="cap-card cap-desk-card"
          data-testid="capsule-desktop-layer"
          aria-label={t("capsule.desktop.layerTitle")}
        >
          <div className="cap-desk-head">
            <span className="cap-desk-icon" aria-hidden="true">
              <Layers size={16} strokeWidth={1.8} />
            </span>
            <div className="cap-desk-heading">
              <div className="cap-desk-title-line">
                <span className="cap-desk-title">{t("capsule.desktop.layerTitle")}</span>
                <span className="cap-desk-tag">{t("capsule.desktop.layerTag")}</span>
              </div>
              <p className="cap-desk-desc">{t("capsule.desktop.layerDesc")}</p>
            </div>
            <Switch
              checked={layerEnabled}
              disabled={panel.layerBusy || !layerSupported}
              ariaLabel={t("capsule.desktop.enableLayer")}
              className="cap-desk-switch"
              onChange={panel.requestToggleLayer}
            />
          </div>

          <div className="cap-desk-status-line">
            <span
              className={`cap-state ${layerStateClass}`}
              data-testid="capsule-desktop-layer-state"
            >
              {layerStateLabel}
            </span>
            {layerEnabled && layer ? (
              <span className="cap-desk-meta" data-testid="capsule-desktop-layer-meta">
                {layer.desktop_foreground
                  ? t("capsule.desktop.layerAttached")
                  : t("capsule.desktop.layerBackground")}
              </span>
            ) : null}
          </div>

          {panel.layerLoadError && !layer ? (
            <p className="cap-desk-note is-error">
              {t("capsule.desktop.statusFailed", { error: panel.layerLoadError })}
            </p>
          ) : null}
          {!layerSupported ? (
            <p className="cap-desk-note">{t("capsule.desktop.unsupportedLayer")}</p>
          ) : null}
          {layerDegraded ? (
            <p
              className="cap-desk-note is-error"
              data-testid="capsule-desktop-layer-degraded"
            >
              {t("capsule.desktop.layerDegraded", {
                error: layer?.last_error ?? t("capsule.desktop.stateDegraded"),
              })}
            </p>
          ) : null}
          {layerEnabled && layer && !layer.watcher_active ? (
            <p
              className="cap-desk-note"
              data-testid="capsule-desktop-layer-watcher-off"
            >
              {t("capsule.desktop.layerWatcherOff")}
            </p>
          ) : null}
          {layerEnabled && layer?.last_error ? (
            <p
              className="cap-desk-note is-error"
              data-testid="capsule-desktop-layer-error"
            >
              {t("capsule.desktop.error", { error: layer.last_error })}
            </p>
          ) : null}

          {layerEnabled ? (
            <div className="cap-desk-actions">
              <button
                type="button"
                className="cap-mini cap-desk-action"
                data-testid="capsule-desktop-layer-hidden"
                disabled={panel.layerBusy}
                aria-pressed={layerHidden}
                onClick={() => void panel.toggleLayerHidden(!layerHidden)}
              >
                {layerHidden ? (
                  <Eye size={12} aria-hidden="true" />
                ) : (
                  <EyeOff size={12} aria-hidden="true" />
                )}
                {layerHidden
                  ? t("capsule.desktop.showLayer")
                  : t("capsule.desktop.hideLayer")}
              </button>
            </div>
          ) : null}
        </section>
      </div>

      <div className="cap-foot">
        <span className="cap-foot-note" role="status" aria-live="polite">
          {panel.notice ?? t("capsule.desktop.footNote")}
        </span>
        <button type="button" className="cap-link" onClick={panel.openFull}>
          {t("capsule.desktop.openFull")}
          <ChevronRight size={12} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}