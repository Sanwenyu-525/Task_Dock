//! 批量重命名结果：失败/跳过逐条原因 + 未被报告覆盖的原始项。

import { useLocale } from "../../hooks/useLocale";
import type { FsOpReport } from "../../lib/bridge";

interface Props {
  result: FsOpReport;
  attemptedPaths: string[];
}

export default function BatchRenameResult({ result, attemptedPaths }: Props) {
  const { t } = useLocale();

  const basenameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const resultStatusLabel = (status: string) => {
    if (status === "ok") return t("fw.batch.resultOk");
    if (status === "partial") return t("fw.batch.resultPartial");
    if (status === "skipped") return t("fw.batch.resultSkipped");
    return t("fw.batch.resultFailedStatus");
  };
  const resultEntries = result.entries.slice(0, 100);
  const reportedSources = new Set(result.entries.map((entry) => entry.source.toLowerCase()));
  const unprocessed = attemptedPaths.filter((path) => !reportedSources.has(path.toLowerCase()));

  return (
    <div className="fw-batch-result" role="alert">
      <div className="fw-batch-result-title">
        {t("fw.batch.resultFailed", { ok: result.ok, failed: result.failed, skipped: result.skipped })}
      </div>
      <ul>
        {resultEntries.map((entry, index) => (
          <li key={`${entry.source}-${index}`} className={`is-${entry.status}`}>
            <span className="fw-batch-old">{basenameOf(entry.source)}</span>
            <span className="fw-batch-new">{entry.target ? basenameOf(entry.target) : "—"}</span>
            <span className="fw-batch-reason">
              {resultStatusLabel(entry.status)}
              {entry.reason ? `：${entry.reason}` : ""}
            </span>
          </li>
        ))}
        {unprocessed.map((path) => (
          <li key={`pending-${path}`} className="is-skipped">
            <span className="fw-batch-old">{basenameOf(path)}</span>
            <span className="fw-batch-new">—</span>
            <span className="fw-batch-reason">{t("fw.batch.unprocessed")}</span>
          </li>
        ))}
      </ul>
      {result.entries.length > resultEntries.length && (
        <p className="fw-batch-more">
          {t("fw.batch.previewLimited", { count: result.entries.length - resultEntries.length })}
        </p>
      )}
      <p className="fw-batch-recovery">{t("fw.batch.recovery")}</p>
    </div>
  );
}
