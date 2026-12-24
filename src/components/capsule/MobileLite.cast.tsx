//! 胶囊 · 手机互传 · 投屏沉浸预览（面板内二级视图，整面板显示最新一帧）。
//!
//! 340×440 面板最多只能给到约 184×408 的画面：用来确认「手机现在投的是什么」
//! 和实时/冻结状态，读正文要完整页——所以底部固定给「打开完整画面」深链
//! （工作台 mobile+cast 窗格），旁边保留「停止」。
//! 画面来自共享内核 `mobile/useMobileCastCore`（与完整页投屏面板同一份，
//! 胶囊侧节流到 ~2fps），状态文案/冻结提示/异常结束/停止全部走内核；本文件只排版。

import { ArrowUpRight, ChevronLeft, MonitorSmartphone, Square } from "lucide-react";

import { useLocale } from "../../hooks/useLocale";
import type { MobileCastCore } from "../mobile/useMobileCastCore";
import { PanelHead } from "./PanelKit";
import { castFrameTone } from "./MobileLite.compute";

export default function MobileLiteCast({
  cast,
  busy,
  onClose,
  onOpenFull,
  onStop,
}: {
  cast: MobileCastCore;
  busy: boolean;
  onClose: () => void;
  /** 深链到完整页投屏窗格（画面更大，正文可读）。 */
  onOpenFull: () => void;
  onStop: () => void;
}) {
  const { t } = useLocale();
  const session = cast.status?.session ?? null;
  const deviceName = session?.device_name ?? "";
  const tone = castFrameTone({
    live: cast.live,
    hasFrame: Boolean(cast.frame),
    staleSeconds: cast.staleSeconds,
  });
  const stale = tone === "frozen";

  const sub = session
    ? `${deviceName} · ${session.width}×${session.height} · ${Math.round(session.fps)} fps`
    : cast.live
      ? t("capsule.mobile.castWaiting")
      : t("capsule.mobile.castStopped");

  // 状态行只压在画面之外（面板自己的底色上）：不遮挡手机状态栏，深色主题下
  // 也不会把浅色文字压在手机画面的亮底上。没有帧时由舞台占位说明状态。
  const badge = cast.frame
    ? tone === "frozen"
      ? t("capsule.mobile.castFrozen")
      : `${cast.frame.width}×${cast.frame.height} · ${cast.frame.fps.toFixed(1)} fps`
    : null;

  return (
    <>
      <PanelHead
        title={t("mobileTransfer.tabCast")}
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

      <div className="cap-mobile-castview">
        {badge ? (
          <div className={`cap-mobile-caststat is-${tone}`}>
            <span className="cap-mobile-caststat-dot" aria-hidden="true" />
            <span>{badge}</span>
          </div>
        ) : null}
        <div className="cap-mobile-caststage">
          {cast.frame ? (
            <img
              className="cap-mobile-caststage-img"
              src={cast.frame.data}
              alt={deviceName ? `${t("mobileTransfer.tabCast")} · ${deviceName}` : t("mobileTransfer.tabCast")}
              draggable={false}
            />
          ) : (
            <span className="cap-mobile-caststage-empty">
              <MonitorSmartphone size={22} strokeWidth={1.6} aria-hidden="true" />
              <span>
                {cast.live ? t("capsule.mobile.castWaiting") : t("capsule.mobile.castStopped")}
              </span>
            </span>
          )}
        </div>

        {stale ? (
          <p className="cap-mobile-castnote is-warn">
            {t("mobileCast.staleHint", { seconds: cast.staleSeconds })}
          </p>
        ) : cast.endedError ? (
          <p className="cap-mobile-castnote is-error">
            {t("mobileCast.errorHint", { error: cast.endedError })}
          </p>
        ) : cast.loadError ? (
          <p className="cap-mobile-castnote is-error">{cast.loadError}</p>
        ) : null}

        <div className="cap-mobile-castfoot">
          <button type="button" className="cap-mini" onClick={onOpenFull}>
            <ArrowUpRight size={12} aria-hidden="true" />
            {t("capsule.mobile.castFull")}
          </button>
          <button
            type="button"
            className="cap-mini cap-confirm-danger"
            onClick={onStop}
            disabled={!cast.live || busy}
          >
            <Square size={11} aria-hidden="true" />
            {busy ? t("mobileCast.stopping") : t("capsule.mobile.castStop")}
          </button>
        </div>
      </div>
    </>
  );
}