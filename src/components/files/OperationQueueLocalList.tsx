//! 前端 IPC 批次行：只有开始/结束两态，如实标注「后端无安全取消通道」。

import { AlertTriangle, X } from "lucide-react";
import Spinner from "../ui/Spinner";
import { useLocale } from "../../hooks/useLocale";
import { QUEUE_CANCEL_SUPPORTED, type FileQueueEntry } from "../../lib/filesWorkspace/operationQueue";
import { EFFECT_KEY, localEntryTone } from "./operationQueueTones";

interface Props {
  entries: FileQueueEntry[];
  onDismiss: (id: string) => void;
}

export default function OperationQueueLocalList({ entries, onDismiss }: Props) {
  const { t } = useLocale();

  return (
    <>
      {entries.map((entry) => {
        const completed = entry.ok + entry.failed + entry.skipped + entry.partial;
        const remaining = Math.max(0, entry.total - completed);
        return (
          <div key={entry.id} className={`fw-op-queue-item${localEntryTone(entry)}`}>
            {entry.status === "running" ? (
              <Spinner size={12} aria-hidden="true" />
            ) : entry.failed > 0 || entry.status === "failed" ? (
              <AlertTriangle size={12} aria-hidden="true" />
            ) : null}
            <span className="fw-op-name">{t(EFFECT_KEY[entry.effect])}</span>
            <span className="fw-op-count">
              {t("fw.queue.progress", {
                completed: entry.status === "running" ? 0 : completed,
                total: entry.total,
              })}
            </span>
            <span className="fw-op-detail">
              {t("fw.queue.detail", {
                failed: entry.failed,
                skipped: entry.skipped,
                remaining: entry.status === "running" ? remaining : 0,
              })}
            </span>
            {entry.status !== "running" ? (
              <button type="button" className="fw-op-cancel fw-op-dismiss"
                aria-label={t("fw.queue.dismissResult")} data-tip={t("fw.queue.dismissResult")}
                onClick={() => onDismiss(entry.id)}>
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
            {entry.status === "running" && !QUEUE_CANCEL_SUPPORTED && (
              <span className="fw-op-no-cancel">{t("fw.queue.cancelUnsupported")}</span>
            )}
          </div>
        );
      })}
    </>
  );
}
