//! 收集箱快速收集的批量选择底部条（胶囊内）。
//!
//! 替换普通底栏（不叠加浮层），两行容纳计数/全选/退出与两个批量动作；
//! 是否可执行由父级按所选条目真实状态判定，本组件只展示与回调。

import { useLocale } from "../../hooks/useLocale";
import type { CaptureBatchKind } from "../../store/useCaptureStore";

interface InboxLiteBatchBarProps {
  selectedCount: number;
  totalCount: number;
  canHandled: boolean;
  canConvert: boolean;
  busy: boolean;
  onSelectAll: () => void;
  onExit: () => void;
  onRequest: (kind: CaptureBatchKind) => void;
}

export default function InboxLiteBatchBar({
  selectedCount,
  totalCount,
  canHandled,
  canConvert,
  busy,
  onSelectAll,
  onExit,
  onRequest,
}: InboxLiteBatchBarProps) {
  const { t } = useLocale();
  const hasSelection = selectedCount > 0;

  return (
    <div className="cap-batch-bar" role="region" aria-label={t("capsule.inbox.batchBarAria")}>
      <div className="cap-batch-row">
        <span className="cap-batch-count" role="status">
          {t("capsule.inbox.batchSelected", { count: selectedCount })}
        </span>
        <div className="cap-batch-tools">
          <button
            type="button"
            className="cap-mini"
            disabled={busy || totalCount === 0}
            onClick={onSelectAll}
          >
            {t("capsule.inbox.batchSelectAll")}
          </button>
          <button type="button" className="cap-mini" disabled={busy} onClick={onExit}>
            {t("capsule.inbox.batchExit")}
          </button>
        </div>
      </div>
      <div className="cap-batch-actions">
        <button
          type="button"
          className="cap-mini is-primary"
          disabled={busy || !hasSelection || !canHandled}
          onClick={() => onRequest("handled")}
        >
          {t("capsule.inbox.batchMarkHandled")}
        </button>
        <button
          type="button"
          className="cap-mini is-primary"
          disabled={busy || !hasSelection || !canConvert}
          onClick={() => onRequest("task")}
        >
          {t("capsule.inbox.batchConvertTask")}
        </button>
      </div>
    </div>
  );
}
