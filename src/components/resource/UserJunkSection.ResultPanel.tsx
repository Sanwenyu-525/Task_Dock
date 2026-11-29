//! 从 UserJunkSection 拆出的清理结果面板：总体成功/部分/失败摘要与逐类别结果明细。
//! 只渲染已完成的执行报告；不触发任何 IPC。

import type { ResourceJunkExecutionReport } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import { CATEGORY_INFO, errorKey } from "./UserJunkSection.junkModel";

export interface UserJunkResultPanelProps {
  report: ResourceJunkExecutionReport;
}

export default function UserJunkResultPanel({ report }: UserJunkResultPanelProps) {
  const { t } = useLocale();
  const categoryName = (category: ResourceJunkExecutionReport["categories"][number]["category"]) =>
    t(CATEGORY_INFO[category].title);

  return (
    <section
      className="panel-block resource-cleanup-result"
      aria-live="polite"
      aria-labelledby="resource-junk-result-title"
    >
      <h3 id="resource-junk-result-title">{t("resource.junk.resultTitle")}</h3>
      <p>
        {report.status === "success"
          ? t("resource.junk.resultSuccess", {
              bytes: formatBytes(report.totalFreedBytes),
              files: report.totalDeletedFiles,
            })
          : report.status === "partial"
            ? t("resource.junk.resultPartial", {
                bytes: formatBytes(report.totalFreedBytes),
                files: report.totalDeletedFiles,
              })
            : t("resource.junk.resultFailed")}
      </p>
      <ul>
        {report.categories.map((result) => (
          <li key={result.category}>
            <strong>{categoryName(result.category)}</strong>
            {` · ${t("settings.resourceCleanup.status." + result.status as MessageKey)}`}
            {` · ${t("resource.junk.freed", { bytes: formatBytes(result.freedBytes) })}`}
            {` · ${t("settings.resourceCleanup.deleted", { count: result.deletedFiles })}`}
            {` · ${t("settings.resourceCleanup.skipped", { count: result.skippedFiles })}`}
            {` · ${t("settings.resourceCleanup.failed", { count: result.failedFiles })}`}
            {result.errorCode && (
              <span className="resource-cleanup-error">
                {" · "}
                {t(errorKey(result.errorCode))}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
