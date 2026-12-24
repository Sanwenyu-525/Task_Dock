//! 开始菜单主页右栏「最近搜索」：紧凑标签，点击复用关键词，可一键清空。

import { useLocale } from "../hooks/useLocale";
import ShellIcon from "./shellIcons";

interface Props {
  history: string[];
  onPick: (keyword: string) => void;
  onClear: () => void;
}

export default function StartMenuHistory({ history, onPick, onClear }: Props) {
  const { t } = useLocale();
  if (history.length === 0) return null;
  return (
    <div className="ds-history">
      <div className="ds-sec">
        <span>{t("desktopShell.searchHistory")}</span>
        <button type="button" className="ds-link ds-history-clear" onClick={onClear}>
          {t("desktopShell.searchHistoryClear")}
        </button>
      </div>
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