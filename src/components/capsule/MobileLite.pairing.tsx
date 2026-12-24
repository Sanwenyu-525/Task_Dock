//! 胶囊 · 手机互传 · 配对子视图（面板内二级页，不弹 Dialog）。
//!
//! 会话生命周期（探测服务 → 生成配对码 → 倒计时 → 轮询配对结果 → 重新生成 →
//! 取消）全部来自共享内核 `mobile/useMobilePairingCore`，与全局配对弹层
//! `MobilePairingDialog` 同一份实现；这里只做 340×440 面板内的紧凑排版：
//! 小尺寸二维码（黑模块白底，不随主题反色）、6 位配对码、倒计时、重新生成、
//! 服务未开启时的「开启并生成配对码」、配对成功态。
//!
//! 卸载（返回 / 关闭面板 / 切走）时取消服务端会话，避免配对码在后台继续有效。

import { useEffect } from "react";
import { CheckCircle2, ChevronLeft, XCircle } from "lucide-react";
import Spinner from "../ui/Spinner";
import { useLocale } from "../../hooks/useLocale";
import { formatStamp, platformLabel } from "../mobile/mobileSyncCore";
import { useMobilePairingCore } from "../mobile/useMobilePairingCore";
import { shortFingerprint } from "./MobileLite.compute";
import { PanelHead } from "./PanelKit";

export default function MobileLitePairing({
  onClose,
  onOpenFull,
}: {
  onClose: () => void;
  onOpenFull: () => void;
}) {
  const { t } = useLocale();
  const { phase, offer, paired, error, busy, regenerating, remaining, qr, enableAndPair, regenerate, retry, cancel } =
    useMobilePairingCore(true);

  // 面板关闭（X）或切走会卸载本视图：取消会话，避免配对码在后台继续有效。
  useEffect(() => () => cancel(), [cancel]);

  const sub = paired
    ? t("settings.mobileSync.pairSuccess")
    : phase === "disabled"
      ? t("capsule.mobile.disabled")
      : phase === "error"
        ? t("capsule.mobile.startFailed")
        : phase === "ready" && offer
          ? `${offer.server_name} · ${offer.lan_ip}:${offer.port}`
          : t("capsule.mobile.loading");

  return (
    <>
      <PanelHead
        title={t("settings.mobileSync.pairTitle")}
        sub={sub}
        back={
          <button
            type="button"
            className="cap-iconbtn cap-head-back-btn"
            aria-label={t("capsule.mobile.back")}
            data-tip={t("capsule.mobile.back")}
            data-tip-placement="bottom"
            onClick={onClose}
          >
            <ChevronLeft size={16} strokeWidth={2.1} aria-hidden="true" />
          </button>
        }
      />

      <div className="cap-list cap-mobile-pair">
        {paired ? (
          <div className="cap-mobile-pairdone" role="status">
            <CheckCircle2 size={30} aria-hidden="true" />
            <strong>{t("settings.mobileSync.pairSuccess")}</strong>
            <p>{t("settings.mobileSync.pairSuccessDetail", { name: paired.name })}</p>
            <span className="cap-mobile-pairmeta">
              {platformLabel(paired.platform)} · {formatStamp(paired.paired_at)}
            </span>
            <button type="button" className="cap-mini" onClick={onClose}>
              {t("settings.mobileSync.pairDone")}
            </button>
          </div>
        ) : phase === "disabled" ? (
          <div className="cap-mobile-pairbox">
            <p className="cap-mobile-pairhint">{t("settings.mobileSync.disabledHint")}</p>
            <div className="cap-mobile-pairbtns">
              <button
                type="button"
                className="cap-mini"
                onClick={() => void enableAndPair()}
                disabled={busy}
              >
                {busy
                  ? t("settings.mobileSync.statusStarting")
                  : t("settings.mobileSync.enableAndPair")}
              </button>
              <button type="button" className="cap-mini" onClick={onOpenFull}>
                {t("capsule.mobile.openFull")}
              </button>
            </div>
          </div>
        ) : phase === "error" ? (
          <div className="cap-mobile-pairbox">
            <p className="cap-mobile-pairerror" role="alert">
              <XCircle size={13} aria-hidden="true" />
              {t("settings.mobileSync.startFailed", { error: error ?? "" })}
            </p>
            <div className="cap-mobile-pairbtns">
              <button type="button" className="cap-mini" onClick={retry}>
                {t("settings.mobileSync.retry")}
              </button>
              <button type="button" className="cap-mini" onClick={onOpenFull}>
                {t("capsule.mobile.openFull")}
              </button>
            </div>
          </div>
        ) : phase === "starting" || phase === "loading" ? (
          <div className="cap-mobile-pairbox">
            <span className="cap-mobile-pairstart">
              <Spinner size={14} aria-hidden="true" />
              {phase === "starting"
                ? t("settings.mobileSync.serviceStarting")
                : t("settings.mobileSync.statusStarting")}
            </span>
            <span className="cap-mobile-pairhint">{t("settings.mobileSync.firewallNote")}</span>
          </div>
        ) : offer && qr ? (
          <div className="cap-mobile-pairbox">
            {remaining > 0 ? (
              <div key={offer.code} className="cap-mobile-qr">
                <svg
                  viewBox={`0 0 ${qr.size} ${qr.size}`}
                  width={132}
                  height={132}
                  role="img"
                  aria-label={t("settings.mobileSync.pairTitle")}
                  shapeRendering="crispEdges"
                >
                  <rect width={qr.size} height={qr.size} fill="#fff" />
                  <path d={qr.path} fill="#000" />
                </svg>
              </div>
            ) : null}
            <p className="cap-mobile-pairhint">{t("settings.mobileSync.pairScanHint")}</p>
            <span className="cap-mobile-pairhint">{t("settings.mobileSync.pairCodeLabel")}</span>
            <div className="cap-mobile-code" aria-label={offer.code} aria-live="polite">
              {offer.code}
            </div>
            <span
              className={
                remaining > 0 ? "cap-mobile-countdown" : "cap-mobile-countdown is-expired"
              }
            >
              {remaining > 0
                ? t("settings.mobileSync.pairExpires", { seconds: remaining })
                : t("settings.mobileSync.pairExpired")}
            </span>
            <div className="cap-mobile-pairmeta">
              <span>{offer.server_name}</span>
              <span>
                {t("settings.mobileSync.pairNetwork", {
                  address: `${offer.lan_ip}:${offer.port}`,
                })}
              </span>
              <span data-tip={offer.fingerprint}>
                {t("settings.mobileSync.fingerprint")}: {shortFingerprint(offer.fingerprint)}
              </span>
            </div>
            {error ? (
              <p className="cap-mobile-pairerror" role="alert">
                <XCircle size={13} aria-hidden="true" />
                {error}
              </p>
            ) : null}
            <div className="cap-mobile-pairbtns">
              <button
                type="button"
                className="cap-mini"
                onClick={regenerate}
                disabled={regenerating}
                aria-busy={regenerating}
              >
                {regenerating
                  ? t("settings.mobileSync.pairRegenerating")
                  : t("settings.mobileSync.pairRegenerate")}
              </button>
              <button type="button" className="cap-mini" onClick={onClose}>
                {t("settings.mobileSync.pairCancel")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}