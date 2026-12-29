//! 开始菜单主页右栏「最近搜索」：紧凑标签，点击复用关键词，可一键清空。

import { useLocale } from "../hooks/useLocale";
import ShellIcon from "./shellIcons";
import SearchHistoryErrors from "./SearchHistoryErrors";

interface Props {
  history: string[];
  reading: boolean;
  readFailed: boolean;
  recordFailed: boolean;
  clearing: boolean;
  clearFailed: boolean;
  onRetryRead: () => void;
  onRetryRecord: () => void;
  onPick: (keyword: string) => void;
  onClear: () => void;
}

export default function StartMenuHistory({
  history, reading, readFailed, recordFailed, clearing, clearFailed, onRetryRead, onRetryRecord, onPick, onClear,
}: Props) {
  const { t } = useLocale();
  if (history.length === 0 && !clearFailed && !readFailed && !recordFailed) return null;
  return (
    <div className="ds-history" aria-busy={clearing || reading}>
      <div className="ds-sec">
        <span>{t("desktopShell.searchHistory")}</span>
        {history.length > 0 || clearFailed ? (
          <button type="button" className="ds-link ds-history-clear" disabled={clearing} onClick={onClear}>
            {t("desktopShell.searchHistoryClear")}
          </button>
        ) : null}
      </div>
      {clearFailed ? <div className="ds-error" role="alert">{t("desktopShell.searchHistoryClearFailed")}</div> : null}
      <SearchHistoryErrors readFailed={readFailed} recordFailed={recordFailed} disabled={clearing || reading}
        onRetryRead={onRetryRead} onRetryRecord={onRetryRecord} t={t} />
      <div className="ds-history-chips" role="group" aria-label={t("desktopShell.searchHistory")}>
        {history.map((term) => (
          <button
            key={term}
            type="button"
            className="ds-history-chip"
            data-tip={term}
            onClick={() => onPick(term)}
          >
            <ShellIcon name="search" size={12} />
            <span>{term}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
