//! 两种壳层历史视图共用的失败提示：不透出后端具体错误或失败关键词。
import type { useLocale } from "../hooks/useLocale";

interface Props {
  readFailed: boolean;
  recordFailed: boolean;
  disabled: boolean;
  onRetryRead: () => void;
  onRetryRecord: () => void;
  t: ReturnType<typeof useLocale>["t"];
}

export default function SearchHistoryErrors({ readFailed, recordFailed, disabled, onRetryRead, onRetryRecord, t }: Props) {
  return <>
    {readFailed ? (
      <div className="ds-search-error" role="alert">
        <span>{t("desktopShell.searchHistoryReadFailed")}</span>
        <button type="button" className="ds-link" disabled={disabled} onClick={onRetryRead}>
          {t("desktopShell.searchHistoryRetryRead")}
        </button>
      </div>
    ) : null}
    {recordFailed ? (
      <div className="ds-search-error" role="alert">
        <span>{t("desktopShell.searchHistoryRecordFailed")}</span>
        <button type="button" className="ds-link" disabled={disabled} onClick={onRetryRecord}>
          {t("desktopShell.searchHistoryRetryRecord")}
        </button>
      </div>
    ) : null}
  </>;
}
