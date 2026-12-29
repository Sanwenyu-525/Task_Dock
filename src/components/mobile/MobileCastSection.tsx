//! 手机投屏（3A）+ 远程控制（3B）：手机端 MediaProjection 推流，桌面端在这块面板里实时显示；
//! 受控会话激活后，画面覆盖一层输入面，把点击 / 长按 / 滑动 / 滚轮发给后端。
//!
//! 数据来源全部是后端真实状态，没有本地伪造：
//! - `mobile_cast_status` / `mobile_control_status` 读监听、投屏会话与受控会话快照；
//! - `mobile-cast-state` / `mobile-control-state` 事件推进状态；
//! - `mobile-cast-frame` 事件给最新一帧（data URL）与统计。
//!
//! 帧只在内存保留最后一份，停止或卸载组件即丢弃（docs/mobile/20 §9、22 号文档）。
//! 同一时刻只允许一个投屏或受控会话，第二个连接的票据申请会被桌面端以 409 拒绝。

import { useCallback } from "react";
import { ArrowLeft, Home, Layers, MonitorSmartphone, Power, Square } from "lucide-react";

import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import type { MobileControlInput, MobileControlKey } from "../../lib/contracts/models";
import { CAST_STALE_AFTER_MS, useMobileCastCore } from "./useMobileCastCore";
import { controlEndedReasonKind, type ControlEndedReason } from "./control/controlMapping";
import { MobileControlSurface } from "./control/MobileControlSurface";
import "./mobile-cast.css";

const CONTROL_REASON_KEYS: Record<ControlEndedReason, MessageKey> = {
  stopped: "mobileCast.control.reason.stopped",
  user_cancelled: "mobileCast.control.reason.user_cancelled",
  auth_cancelled: "mobileCast.control.reason.auth_cancelled",
  auth_timeout: "mobileCast.control.reason.auth_timeout",
  auth_failed: "mobileCast.control.reason.auth_failed",
  projection_denied: "mobileCast.control.reason.projection_denied",
  grant_expired: "mobileCast.control.reason.grant_expired",
  request_expired: "mobileCast.control.reason.request_expired",
  idle_timeout: "mobileCast.control.reason.idle_timeout",
  max_duration: "mobileCast.control.reason.max_duration",
  connection_closed: "mobileCast.control.reason.connection_closed",
  device_locked: "mobileCast.control.reason.device_locked",
  blocked_window: "mobileCast.control.reason.blocked_window",
  accessibility_unavailable: "mobileCast.control.reason.accessibility_unavailable",
  injection_failed: "mobileCast.control.reason.injection_failed",
  injection_cancelled: "mobileCast.control.reason.injection_cancelled",
  protocol_violation: "mobileCast.control.reason.protocol_violation",
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function MobileCastSection() {
  const { t } = useLocale();
  const {
    status,
    frame,
    endedError,
    loadError,
    stopping,
    staleSeconds,
    live,
    stop,
    control,
    controlError,
    sendControl,
    stopControl,
  } = useMobileCastCore({ subscribeControl: true });

  const session = status?.session ?? null;
  const disabled = status ? !status.enabled : false;

  const controlPhase = control?.phase ?? "idle";
  const controlPending = controlPhase === "waiting_auth" || controlPhase === "authorized";
  const controlEngaged = controlPending || controlPhase === "active";
  const controlActive = controlPhase === "active" && session?.mode === "control";
  const canControl = Boolean(controlActive && frame);
  const controlEnded = controlPhase === "ended";
  const showControl = control !== null && (controlEngaged || controlEnded || session?.mode === "control");
  // 受控激活时手机画面静止不重复发帧是正常行为（靠心跳保活），不提示「画面冻结」避免误导。
  const stale = live && !controlActive && staleSeconds >= CAST_STALE_AFTER_MS / 1000;

  const stateLabel = loadError
    ? t("mobileCast.errorHint", { error: loadError })
    : controlPhase === "waiting_auth"
      ? t("mobileCast.control.state.waitingAuth")
      : controlPhase === "authorized"
        ? t("mobileCast.control.state.authorized")
        : controlPhase === "active" && session?.mode === "control"
          ? t("mobileCast.control.state.active")
          : live
            ? t("mobileCast.state.live")
            : endedError
              ? t("mobileCast.state.ended")
              : controlEnded
                ? t("mobileCast.control.state.ended")
                : t("mobileCast.state.idle");

  const controlPhaseLabel =
    controlPhase === "waiting_auth"
      ? t("mobileCast.control.state.waitingAuth")
      : controlPhase === "authorized"
        ? t("mobileCast.control.state.authorized")
        : controlPhase === "active"
          ? t("mobileCast.control.state.active")
          : controlPhase === "ended"
            ? t("mobileCast.control.state.ended")
            : "";

  const reasonKind = controlEnded ? controlEndedReasonKind(control?.error) : "";
  const endedReasonText = reasonKind
    ? t(CONTROL_REASON_KEYS[reasonKind])
    : controlEnded && control?.error
      ? t("mobileCast.control.reason.unknown", { reason: control.error })
      : null;
  const endedReasonIsError = Boolean(
    controlEnded &&
      control?.error &&
      !["stopped", "user_cancelled"].includes(control.error),
  );

  const scopeLabel = (scope: string) =>
    scope === "SCREEN_VIEW"
      ? t("mobileCast.control.scopeScreen")
      : scope === "INPUT_TOUCH"
        ? t("mobileCast.control.scopeTouch")
        : scope;

  const handleSend = useCallback(
    (input: MobileControlInput) => {
      void sendControl(input);
    },
    [sendControl],
  );

  const sendKey = (key: MobileControlKey) => {
    void sendControl({ t: "key", key });
  };

  return (
    <div className="mobile-cast-section">
      <div className="mobile-cast-head">
        <div className="mobile-cast-head-copy">
          <h3 className="mobile-cast-title">
            <MonitorSmartphone size={16} aria-hidden="true" />
            {t("mobileTransfer.tabCast")}
          </h3>
          <p className="mobile-cast-state" data-live={live || controlActive ? "true" : "false"}>
            {stateLabel}
          </p>
        </div>
        {!controlEngaged ? (
          <button
            type="button"
            className="btn sm danger-ghost mobile-cast-stop"
            onClick={() => void stop()}
            disabled={!live || stopping}
          >
            <Square size={13} aria-hidden="true" />
            {stopping ? t("mobileCast.stopping") : t("mobileCast.stop")}
          </button>
        ) : null}
      </div>

      {disabled ? (
        <div className="mobile-cast-empty">
          <strong>{t("mobileCast.disabledTitle")}</strong>
          <p>{t("mobileCast.disabledHint")}</p>
        </div>
      ) : frame ? (
        <div className="mobile-cast-stage">
          <MobileControlSurface
            src={frame.data}
            alt={t("mobileTransfer.tabCast")}
            overlayLabel={t("mobileCast.control.overlayLabel")}
            enabled={canControl}
            onSend={handleSend}
          />
          {controlActive ? (
            <span className="mobile-cast-stage-mode">{t("mobileCast.control.state.active")}</span>
          ) : null}
          <span className="mobile-cast-stage-badge" data-stale={stale ? "true" : "false"}>
            {frame.width} × {frame.height} · {frame.fps.toFixed(1)} fps
          </span>
        </div>
      ) : (
        <div className="mobile-cast-empty">
          <strong>{t("mobileCast.waitingTitle")}</strong>
          <p>{t("mobileCast.waitingHint")}</p>
        </div>
      )}

      {showControl && control ? (
        <div className="mobile-cast-control" data-phase={control.phase}>
          <div className="mobile-cast-control-head">
            <span className="mobile-cast-control-title">{t("mobileCast.control.title")}</span>
            <span className="mobile-cast-control-phase" data-active={controlActive ? "true" : "false"}>
              {controlPhaseLabel}
            </span>
          </div>

          {control.scopes.length > 0 || controlEngaged || controlEnded ? (
            <dl className="mobile-cast-control-facts">
              <div>
                <dt>{t("mobileCast.control.scopesLabel")}</dt>
                <dd>
                  {control.scopes.length > 0
                    ? control.scopes.map(scopeLabel).join(" · ")
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>{t("mobileCast.control.inputsLabel")}</dt>
                <dd>{control.inputs_sent}</dd>
              </div>
            </dl>
          ) : null}

          {controlEngaged ? (
            <div className="mobile-cast-control-toolbar" role="toolbar" aria-label={t("mobileCast.control.title")}>
              <button
                type="button"
                className="btn sm"
                onClick={() => sendKey("BACK")}
                disabled={!canControl}
              >
                <ArrowLeft size={13} aria-hidden="true" />
                {t("mobileCast.control.keyBack")}
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => sendKey("HOME")}
                disabled={!canControl}
              >
                <Home size={13} aria-hidden="true" />
                {t("mobileCast.control.keyHome")}
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => sendKey("RECENTS")}
                disabled={!canControl}
              >
                <Layers size={13} aria-hidden="true" />
                {t("mobileCast.control.keyRecents")}
              </button>
              <button
                type="button"
                className="btn sm danger-ghost mobile-cast-control-disconnect"
                onClick={() => void stopControl()}
                disabled={stopping}
              >
                <Power size={13} aria-hidden="true" />
                {stopping ? t("mobileCast.stopping") : t("mobileCast.control.disconnect")}
              </button>
            </div>
          ) : null}

          {controlPending ? (
            <p className="mobile-cast-control-note">{t("mobileCast.control.pendingHint")}</p>
          ) : controlActive ? (
            <p className="mobile-cast-control-note">{t("mobileCast.control.activeHint")}</p>
          ) : null}
        </div>
      ) : null}

      {controlError ? (
        <p className="mobile-cast-note is-error">
          {t("mobileCast.control.errorHint", { error: controlError })}
        </p>
      ) : null}

      {endedReasonText ? (
        <p className={`mobile-cast-note ${endedReasonIsError ? "is-error" : ""}`}>{endedReasonText}</p>
      ) : null}

      {stale ? (
        <p className="mobile-cast-note is-warn">
          {t("mobileCast.staleHint", { seconds: staleSeconds })}
        </p>
      ) : null}

      {!stale && endedError && !showControl ? (
        <p className="mobile-cast-note is-error">
          {t("mobileCast.errorHint", { error: endedError })}
        </p>
      ) : null}

      <dl className="mobile-cast-facts">
        <div>
          <dt>{t("mobileCast.portLabel")}</dt>
          <dd>{status?.port ? String(status.port) : t("mobileCast.portNone")}</dd>
        </div>
        <div>
          <dt>{t("mobileCast.deviceLabel")}</dt>
          <dd>{session?.device_name ?? "—"}</dd>
        </div>
        <div>
          <dt>{t("mobileCast.fpsLabel")}</dt>
          <dd>{session ? `${session.fps.toFixed(1)} fps` : "—"}</dd>
        </div>
        <div>
          <dt>{t("mobileCast.framesLabel")}</dt>
          <dd>{session ? String(session.frames) : "—"}</dd>
        </div>
        <div>
          <dt>{t("mobileCast.bytesLabel")}</dt>
          <dd>{session ? formatBytes(session.bytes) : "—"}</dd>
        </div>
      </dl>

      <p className="mobile-cast-privacy">{t("mobileCast.privacyHint")}</p>
    </div>
  );
}