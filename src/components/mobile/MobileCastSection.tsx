//! 手机投屏（3A）：手机端 MediaProjection 推流，桌面端在这块面板里实时显示。
//!
//! 数据来源全部是后端真实状态，没有本地伪造：
//! - `mobile_cast_status` 命令读监听/会话快照（面板挂载与停止后各读一次）；
//! - `mobile-cast-state` 事件切 live / ended；
//! - `mobile-cast-frame` 事件给最新一帧（data URL）与统计。
//!
//! 帧只在内存保留最后一份，停止或卸载组件即丢弃（docs/mobile/20 §9）。
//! 同一时刻只允许一个投屏会话，第二个连接的票据申请会被桌面端以 409 拒绝。
//!
//! 2026-12-16：状态/事件/停止抽到共享内核 `useMobileCastCore`，胶囊面板
//! （`capsule/MobileLite` 的投屏会话行）共用同一份；本文件只负责投屏页排版。

import { MonitorSmartphone, Square } from "lucide-react";

import { useLocale } from "../../hooks/useLocale";
import { CAST_STALE_AFTER_MS, useMobileCastCore } from "./useMobileCastCore";
import "./mobile-cast.css";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function MobileCastSection() {
  const { t } = useLocale();
  const { status, frame, endedError, loadError, stopping, staleSeconds, live, stop } =
    useMobileCastCore();

  const session = status?.session ?? null;
  const stale = live && staleSeconds >= CAST_STALE_AFTER_MS / 1000;
  const disabled = status ? !status.enabled : false;

  const stateLabel = loadError
    ? t("mobileCast.errorHint", { error: loadError })
    : live
      ? t("mobileCast.state.live")
      : endedError
        ? t("mobileCast.state.ended")
        : t("mobileCast.state.idle");

  return (
    <div className="mobile-cast-section">
      <div className="mobile-cast-head">
        <div className="mobile-cast-head-copy">
          <h3 className="mobile-cast-title">
            <MonitorSmartphone size={16} aria-hidden="true" />
            {t("mobileTransfer.tabCast")}
          </h3>
          <p className="mobile-cast-state" data-live={live ? "true" : "false"}>
            {stateLabel}
          </p>
        </div>
        <button
          type="button"
          className="btn sm danger-ghost mobile-cast-stop"
          onClick={() => void stop()}
          disabled={!live || stopping}
        >
          <Square size={13} aria-hidden="true" />
          {stopping ? t("mobileCast.stopping") : t("mobileCast.stop")}
        </button>
      </div>

      {disabled ? (
        <div className="mobile-cast-empty">
          <strong>{t("mobileCast.disabledTitle")}</strong>
          <p>{t("mobileCast.disabledHint")}</p>
        </div>
      ) : frame ? (
        <div className="mobile-cast-stage">
          <img src={frame.data} alt={t("mobileTransfer.tabCast")} />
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

      {stale ? (
        <p className="mobile-cast-note is-warn">
          {t("mobileCast.staleHint", { seconds: staleSeconds })}
        </p>
      ) : null}

      {!stale && endedError ? (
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