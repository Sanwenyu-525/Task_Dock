//! 桌面舱搜索结果面板：按分类分组展示现有 global_search 结果，支持鼠标悬停同步高亮。

import {
  GLOBAL_SEARCH_CATEGORY_LABELS,
  type GlobalSearchCategory,
  type GlobalSearchGroup,
} from "../../lib/globalSearchBridge";
import type { useLocale } from "../../hooks/useLocale";
import { searchResultSubtitle } from "./cabinModel";
import CabinResultIcon from "./CabinResultIcon";

interface Props {
  groups: GlobalSearchGroup[];
  resultCount: number;
  activeIndex: number;
  loading: boolean;
  error: string | null;
  query: string;
  t: ReturnType<typeof useLocale>["t"];
  onHover: (index: number) => void;
  onChoose: (index: number) => void;
}

function categoryLabel(category: string): string {
  return GLOBAL_SEARCH_CATEGORY_LABELS[category as GlobalSearchCategory] ?? category;
}

export default function CabinSearchResults({
  groups,
  resultCount,
  activeIndex,
  loading,
  error,
  query,
  t,
  onHover,
  onChoose,
}: Props) {
  if (!query.trim()) {
    return (
      <div className="dlc-search-panel is-hint" data-testid="desktop-layer-cabin-search-hint">
        <p>{t("desktopLayer.cabin.searchHint")}</p>
        <small>{t("desktopLayer.cabin.searchShortcuts")}</small>
      </div>
    );
  }
  if (loading && resultCount === 0) {
    return (
      <div className="dlc-search-panel is-hint">
        <p>{t("desktopLayer.cabin.searching")}</p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="dlc-search-panel is-hint">
        <p className="is-error">{t("desktopLayer.cabin.searchError")}：{error}</p>
      </div>
    );
  }
  if (resultCount === 0) {
    return (
      <div className="dlc-search-panel is-hint">
        <p>{t("desktopLayer.cabin.searchEmpty")}</p>
        <small>{t("desktopLayer.cabin.searchHint")}</small>
      </div>
    );
  }

  let offset = 0;
  return (
    <div
      className="dlc-search-panel"
      data-testid="desktop-layer-cabin-search-results"
      role="listbox"
      aria-label={t("desktopLayer.cabin.results")}
    >
      {groups.map((group) => {
        const start = offset;
        offset += group.items.length;
        return (
          <section key={group.category} className="dlc-result-group">
            <h3>
              <span>{categoryLabel(group.category)}</span>
              {group.has_more && <small>{t("desktopLayer.cabin.more")}</small>}
            </h3>
            {group.items.map((item, index) => {
              const flatIndex = start + index;
              return (
                <button
                  key={`${item.category}:${item.id}`}
                  type="button"
                  role="option"
                  aria-selected={flatIndex === activeIndex}
                  className={`dlc-result-row${flatIndex === activeIndex ? " on" : ""}`}
                  data-testid={`desktop-layer-cabin-result-${flatIndex}`}
                  onMouseEnter={() => onHover(flatIndex)}
                  onClick={() => onChoose(flatIndex)}
                >
                  <CabinResultIcon item={item} />
                  <span className="dlc-result-text">
                    <b>{item.title}</b>
                    <small>{searchResultSubtitle(item)}</small>
                  </span>
                  <span className="dlc-result-cat">{categoryLabel(item.category)}</span>
                </button>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}