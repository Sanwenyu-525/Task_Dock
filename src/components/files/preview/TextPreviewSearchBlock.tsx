//! 文本预览的搜索行：关键字、大小写、命中计数与上下定位。
//!
//! 只渲染已传入的命中数，不做匹配计算——扫描范围由主组件的 \`findTextMatches\` 负责。

import { CaseSensitive, Minus, Plus } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import SearchField from "../../ui/SearchField";

interface Props {
  query: string;
  onQueryChange: (next: string) => void;
  caseSensitive: boolean;
  onToggleCase: () => void;
  matchCount: number;
  /** -1 表示未定位；展示时加 1。 */
  activeIndex: number;
  onStep: (direction: 1 | -1) => void;
}

export default function TextPreviewSearchBlock(props: Props) {
  const { query, onQueryChange, caseSensitive, onToggleCase, matchCount, activeIndex, onStep } = props;
  const { t } = useLocale();

  return (
<div className="fw-preview-search">
  <SearchField
    value={query}
    onChange={onQueryChange}
    placeholder={t("fw.preview.findPlaceholder")}
    ariaLabel={t("fw.preview.find")}
    clearLabel={t("fw.preview.findClear")}
    size="compact"
    onKeyDown={(event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        onStep(event.shiftKey ? -1 : 1);
      }
    }}
  />
  <span className="fw-preview-search-count" aria-live="polite">
    {query.trim().length === 0
      ? null
      : matchCount > 0
        ? t("fw.preview.matchCount", {
            index: activeIndex + 1,
            total: matchCount,
          })
        : t("fw.preview.noMatch")}
  </span>
  <button
    type="button"
    className={`fw-icon-btn fw-preview-case${caseSensitive ? " is-on" : ""}`}
    aria-label={t("fw.preview.caseSensitive")}
    aria-pressed={caseSensitive}
    data-tip={t("fw.preview.caseSensitiveHint")}
    onClick={onToggleCase}
  >
    <CaseSensitive size={14} aria-hidden="true" />
  </button>
  <button
    type="button"
    className="fw-icon-btn"
    aria-label={t("fw.preview.prevMatch")}
    data-tip={t("fw.preview.prevMatch")}
    disabled={matchCount === 0}
    onClick={() => onStep(-1)}
  >
    <Minus size={13} aria-hidden="true" />
  </button>
  <button
    type="button"
    className="fw-icon-btn"
    aria-label={t("fw.preview.nextMatch")}
    data-tip={t("fw.preview.nextMatch")}
    disabled={matchCount === 0}
    onClick={() => onStep(1)}
  >
    <Plus size={13} aria-hidden="true" />
  </button>
</div>
  );
}
