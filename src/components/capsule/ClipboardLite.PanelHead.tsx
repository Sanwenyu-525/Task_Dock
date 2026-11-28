//! 从 `ClipboardLite.tsx` 拆出：面板标题区（含暂停 / 恢复按钮）与监听状态行。
//!
//! 纯展示 + 回调：状态值由主骨架传入，本组件不订阅 store、不写设置键。
//! 监听关闭 / 配置异常 ≠ 已暂停：六态各自成文，不合并。

import { Loader2, Pause, Play } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { PanelHead } from "./PanelKit";
import type { MonitorInfo } from "./ClipboardLite.compute";

interface ClipboardLitePanelHeadProps {
  title: string;
  sub: string;
  paused: boolean;
  pausePending: boolean;
  pauseUnavailable: boolean;
  monitor: string;
  monitorInfo: MonitorInfo;
  onTogglePause: () => void;
  onRecheckMonitor: () => void;
}

export default function ClipboardLitePanelHead({
  title,
  sub,
  paused,
  pausePending,
  pauseUnavailable,
  monitor,
  monitorInfo,
  onTogglePause,
  onRecheckMonitor,
}: ClipboardLitePanelHeadProps) {
  const { t } = useLocale();

  return (
    <>
      <PanelHead
        title={title}
        sub={sub}
        actions={
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={
              paused ? t("capsule.clipboard.resumeAria") : t("capsule.clipboard.pauseAria")
            }
            aria-pressed={paused}
            data-tip={
              pauseUnavailable
                ? t("capsule.clipboard.pauseUnavailableTip")
                : paused
                  ? t("capsule.clipboard.resumeAria")
                  : t("capsule.clipboard.pauseAria")
            }
            data-tip-placement="bottom"
            aria-disabled={pausePending || pauseUnavailable}
            disabled={pauseUnavailable}
            onClick={() => void onTogglePause()}
          >
            {pausePending ? (
              <Loader2 size={15} strokeWidth={2} className="spin" aria-hidden="true" />
            ) : paused ? (
              <Play size={15} strokeWidth={2} aria-hidden="true" />
            ) : (
              <Pause size={15} strokeWidth={2} aria-hidden="true" />
            )}
          </button>
        }
      />

      {/* 监听运行状态（clipboardStatus 派生，独立于列表错误；unknown 可重查。
          模块关闭/配置异常 ≠ 已暂停：六态各自成文，不合并。） */}
      <div className="cap-summary" role="status">
        <span
          className={`cap-state-dot${monitorInfo.tone === "none" ? "" : ` tone-${monitorInfo.tone}`}`}
          aria-hidden="true"
        />
        <span>{t("capsule.clipboard.monitorLine", { state: t(`capsule.clipboard.${monitorInfo.key}`) })}</span>
        {monitor === "unknown" && (
          <button
            type="button"
            className="cap-link"
            aria-label={t("capsule.clipboard.monitorRecheckAria")}
            onClick={() => void onRecheckMonitor()}
          >
            {t("capsule.clipboard.monitorRecheck")}
          </button>
        )}
      </div>
    </>
  );
}
