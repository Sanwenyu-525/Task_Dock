//! 同步摘要条：逐卷给出「条目数 / 新增 / 更新 / 移除」与错误码，可手动关闭。
//!
//! 摘要只在最近一轮同步后出现；结果不影响列表可用性，因此是独立的一行提示而非弹窗。

import type { RecycleSyncSummary } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";

export interface RecycleSyncSummaryBarProps {
  summary: RecycleSyncSummary | null;
  onClose: () => void;
}

export default function RecycleSyncSummaryBar({ summary, onClose }: RecycleSyncSummaryBarProps) {
  const { t } = useLocale();
  return (
    <>
      {summary && (summary?.volumes.length ?? 0) > 0 && (
        <div className="rc-sync-summary" role="status">
          {(summary?.volumes ?? []).map((v) => (
            <span key={v.volume}>
              {v.volume}: {v.items} · +{v.added} ~{v.updated} -{v.removed}
              {v.errorCode ? ` · ${v.errorCode}` : ""}
            </span>
          ))}
          <button type="button" className="btn sm" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      )}
    </>
  );
}
