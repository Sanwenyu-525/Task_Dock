//! 手机配对弹层（全局唯一实例）。
//!
//! 入口：
//! - 标题栏「配对新设备」快捷按钮（完整/紧凑模式，任何页面可直达）；
//! - 左侧导航「手机互传」→ 配对新设备。
//!
//! 行为约束：
//! - 打开后先探测服务；未开启时提供「一键开启并继续」，不在设置页之间来回跳；
//! - 服务启动有上限（12s），端口占用/未检测到局域网时给出可操作错误与设置入口；
//! - 成功后每 1s 轮询一次配对状态（单飞）；关闭/成功即停止并取消会话；
//! - 配对成功的次要动作「查看已配对设备」复用设置分区定位，不在弹层里复制设备列表；
//! - 二维码始终黑模块白底，不随主题反色；过期后隐藏二维码，只保留重新生成；
//! - 关闭时广播变更事件，让设置分区刷新状态与设备列表。
//!
//! 2026-12-16：会话生命周期（探测/倒计时/轮询/重新生成/取消）抽到共享内核
//! `useMobilePairingCore`，胶囊内嵌配对视图（`capsule/MobileLite.pairing`）共用；
//! 本文件只负责抽屉式 Dialog 的排版与导航动作。

import { useCallback } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import Spinner from "../ui/Spinner";
import { applyMode } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { isWorkbenchHost } from "../../lib/windowHost";
import { useUiStore } from "../../store/useUiStore";
import { closeMobilePairing, useMobilePairingOpen } from "../../lib/mobilePairing";
import { Dialog } from "../ui/Dialog";
import { fingerprintLabel, formatStamp, platformLabel } from "./mobileSyncCore";
import { useMobilePairingCore } from "./useMobilePairingCore";

export default function MobilePairingDialog() {
  const open = useMobilePairingOpen();
  const { t } = useLocale();
  const { phase, offer, paired, error, busy, regenerating, remaining, qr, enableAndPair, regenerate, retry, cancel } =
    useMobilePairingCore(open);

  const close = useCallback(() => {
    cancel();
    closeMobilePairing();
  }, [cancel]);

  const openSettings = useCallback(() => {
    close();
    // 手机互传已从设置页提到左侧导航：配对完成后直接落到功能页，而不是设置分组。
    useUiStore.getState().setTab("mobile");
    // 工作台窗口本身就是完整功能宿主：不能借用 applyMode 去改主窗口的形态。
    if (!isWorkbenchHost()) void applyMode("full");
  }, [close]);

  const footer = paired ? (
    <>
      <button className="btn" onClick={openSettings}>
        {t("settings.mobileSync.viewDevices")}
      </button>
      <button className="btn primary" onClick={close} data-autofocus>
        {t("settings.mobileSync.pairDone")}
      </button>
    </>
  ) : (
    <>
      {phase === "ready" || phase === "error" ? (
        <button
          className="btn"
          onClick={phase === "error" ? retry : regenerate}
          disabled={regenerating}
          aria-busy={regenerating}
        >
          {phase === "ready"
            ? regenerating
              ? t("settings.mobileSync.pairRegenerating")
              : t("settings.mobileSync.pairRegenerate")
            : t("settings.mobileSync.retry")}
        </button>
      ) : null}
      <button className="btn" onClick={close}>
        {t("settings.mobileSync.pairCancel")}
      </button>
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("settings.mobileSync.pairTitle")}
      size="md"
      dismissOnScrim={false}
      footer={footer}
    >
      {paired ? (
        <div className="mobile-sync-success">
          <CheckCircle2 size={34} aria-hidden="true" />
          <strong>{t("settings.mobileSync.pairSuccess")}</strong>
          <p>{t("settings.mobileSync.pairSuccessDetail", { name: paired.name })}</p>
          <span className="mobile-sync-device-meta">
            {platformLabel(paired.platform)} · {formatStamp(paired.paired_at)}
          </span>
        </div>
      ) : phase === "disabled" ? (
        <div className="mobile-sync-pair">
          <p className="mobile-sync-hint">{t("settings.mobileSync.disabledHint")}</p>
          <div className="btn-row">
            <button
              className="btn primary"
              onClick={() => void enableAndPair()}
              disabled={busy}
            >
              {busy
                ? t("settings.mobileSync.statusStarting")
                : t("settings.mobileSync.enableAndPair")}
            </button>
            <button className="btn" onClick={openSettings}>
              {t("settings.mobileSync.openSettings")}
            </button>
          </div>
        </div>
      ) : phase === "error" ? (
        <div className="mobile-sync-pair">
          <div className="mobile-sync-error" role="alert">
            <XCircle size={13} aria-hidden="true" />
            {t("settings.mobileSync.startFailed", { error: error ?? "" })}
          </div>
          <button className="btn" onClick={openSettings}>
            {t("settings.mobileSync.openSettings")}
          </button>
        </div>
      ) : phase === "starting" || phase === "loading" ? (
        <div className="mobile-sync-pair">
          <span className="mobile-sync-starting">
            <Spinner size={14} aria-hidden="true" />
            {phase === "starting"
              ? t("settings.mobileSync.serviceStarting")
              : t("settings.mobileSync.statusStarting")}
          </span>
          <span className="mobile-sync-hint">{t("settings.mobileSync.firewallNote")}</span>
        </div>
      ) : offer && qr ? (
        <div className="mobile-sync-pair">
          {remaining > 0 ? (
            <div key={offer.code} className="mobile-sync-qr">
              <svg
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                width={176}
                height={176}
                role="img"
                aria-label={t("settings.mobileSync.pairTitle")}
                shapeRendering="crispEdges"
              >
                <rect width={qr.size} height={qr.size} fill="#fff" />
                <path d={qr.path} fill="#000" />
              </svg>
            </div>
          ) : null}
          <p className="mobile-sync-hint">{t("settings.mobileSync.pairScanHint")}</p>
          <span className="mobile-sync-hint">{t("settings.mobileSync.pairCodeLabel")}</span>
          <div className="mobile-sync-code" aria-label={offer.code} aria-live="polite">
            {offer.code}
          </div>
          <span
            className={
              remaining > 0 ? "mobile-sync-countdown" : "mobile-sync-countdown is-expired"
            }
          >
            {remaining > 0
              ? t("settings.mobileSync.pairExpires", { seconds: remaining })
              : t("settings.mobileSync.pairExpired")}
          </span>
          <div className="mobile-sync-pair-meta">
            <span>{offer.server_name}</span>
            <span>
              {t("settings.mobileSync.pairNetwork", {
                address: `${offer.lan_ip}:${offer.port}`,
              })}
            </span>
            <span>
              {t("settings.mobileSync.fingerprint")}: {fingerprintLabel(offer.fingerprint)}
            </span>
          </div>
          {error ? (
            <div className="mobile-sync-error" role="alert">
              <XCircle size={13} aria-hidden="true" /> {error}
            </div>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}