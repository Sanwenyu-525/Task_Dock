//! 桌面层窗口的默认态：右下角的状态胶囊（时钟、日期）与隐身按钮；隐身后只留恢复拉手。
//!
//! 本期只有这三样是真实可用的：搜索入口与「桌面舱」拉手随舱窗口一起接入。
//! 桌面不在前台时整页进入暂停态（`data-paused`）：停时钟、停过渡，只留静态一帧。
//! 根节点不挂任何点击处理：桌面空白处的点击落在这里就什么也不发生，原生行为不变。

import type { CSSProperties } from "react";
import { EyeOff } from "lucide-react";
import { useLocale } from "../hooks/useLocale";
import { desktopLayerSetHidden } from "../lib/bridge/desktopLayer";
import { reportError } from "../lib/errorReport";
import { useDesktopLayer } from "./useDesktopLayer";
import { useMinuteClock } from "./useMinuteClock";

/** 胶囊与屏幕右、下边缘的基础留白（CSS px），叠在工作区留白之上。 */
const EDGE_GAP = 12;

export default function DesktopLayer() {
  const { t, locale } = useLocale();
  const layer = useDesktopLayer();
  const active = layer.ready && layer.desktopForeground && !layer.hidden;
  const clock = useMinuteClock(active, locale);

  async function setHidden(next: boolean) {
    try {
      await desktopLayerSetHidden(next);
    } catch (error) {
      reportError(error, {
        operation: next ? t("desktopLayer.hide") : t("desktopLayer.restore"),
      });
    }
  }

  const style = {
    "--dl-right": `${layer.insets.right + EDGE_GAP}px`,
    "--dl-bottom": `${layer.insets.bottom + EDGE_GAP}px`,
  } as CSSProperties;

  return (
    <div
      className="dl-root"
      data-testid="desktop-layer"
      data-paused={layer.desktopForeground ? undefined : true}
      style={style}
      onContextMenu={(event) => event.preventDefault()}
    >
      {layer.hidden ? (
        <button
          type="button"
          className="dl-restore"
          data-testid="desktop-layer-restore"
          aria-label={t("desktopLayer.restore")}
          title={t("desktopLayer.restore")}
          onClick={() => void setHidden(false)}
        >
          <EyeOff size={14} aria-hidden="true" />
        </button>
      ) : (
        <div className="dl-cluster">
          <button
            type="button"
            className="dl-capsule dl-hide"
            data-testid="desktop-layer-hide"
            aria-label={t("desktopLayer.hide")}
            title={t("desktopLayer.hide")}
            onClick={() => void setHidden(true)}
          >
            <EyeOff size={14} aria-hidden="true" />
          </button>
          <div className="dl-capsule dl-status" data-testid="desktop-layer-status">
            <span className="dl-time">{clock.time}</span>
            <span className="dl-date">{clock.date}</span>
          </div>
        </div>
      )}
    </div>
  );
}
