import { useLocale } from "../../hooks/useLocale";
import { needsTransferReview } from "../../lib/crossTab/transferSelection";
import type { BatchEntry } from "../../lib/crossTab/types";

function statusLabel(entry: BatchEntry) {
  if (entry.status === "sent") return "transfer.status.sent";
  if (entry.code === "FS_OP_CANCELLED") return "transfer.status.cancelled";
  if (needsTransferReview(entry.code)) return "transfer.status.verify";
  return entry.status === "skipped" ? "transfer.optionSkip" : "transfer.status.failed";
}

export default function TransferBatchEntries({ entries }: { entries: BatchEntry[] }) {
  const { t } = useLocale();
  return (
    <div className="tp-report">
      <ul className="tp-batch-entries">
        {entries.map((entry, index) => (
          <li key={`${entry.itemId}-${index}`} className={`is-${entry.status}`}>
            <span className="tp-batch-entry-label" data-tip={entry.label}>
              {entry.label}
            </span>
            <span className={`tp-status is-${entry.status === "skipped" ? "expired" : entry.status}`}>
              {t(statusLabel(entry))}
            </span>
            {entry.status === "sent" && entry.target && (
              <span className="tp-batch-entry-msg">{entry.target}</span>
            )}
            {entry.message && <span className="tp-batch-entry-msg">{entry.message}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
