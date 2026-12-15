//! 从 `ClipboardLite.tsx` 拆出：分段筛选条 + 搜索输入框。
//!
//! 纯展示 + 回调；搜索防抖由主骨架的查询 hook 负责，本组件只回传输入值。

import { Star } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { SearchField } from "../ui";
import { Segmented, type SegOption } from "./PanelKit";
import type { ClipboardLiteFilter } from "./ClipboardLite.compute";

interface ClipboardLiteFilterBarProps {
  filter: ClipboardLiteFilter;
  options: readonly SegOption<ClipboardLiteFilter>[];
  onFilterChange: (value: ClipboardLiteFilter) => void;
  searchInput: string;
  onSearchInputChange: (value: string) => void;
  favoriteOnly: boolean;
  onToggleFavoriteOnly: () => void;
}

export default function ClipboardLiteFilterBar({
  filter,
  options,
  onFilterChange,
  searchInput,
  onSearchInputChange,
  favoriteOnly,
  onToggleFavoriteOnly,
}: ClipboardLiteFilterBarProps) {
  const { t } = useLocale();

  return (
    <>
      <Segmented
        label={t("capsule.clipboard.filterAria")}
        options={options}
        value={filter}
        onChange={onFilterChange}
      />

      <div className="cap-clip-search-row">
        <SearchField
          value={searchInput}
          onChange={onSearchInputChange}
          placeholder={t("capsule.clipboard.searchPlaceholder")}
          ariaLabel={t("capsule.clipboard.searchAria")}
          clearLabel={t("capsule.clipboard.searchClear")}
          size="compact"
          className="cap-search ui-search--capsule"
        />
        <button
          type="button"
          className={`cap-iconbtn cap-fav-toggle${favoriteOnly ? " is-active" : ""}`}
          aria-label={t(
            favoriteOnly ? "capsule.clipboard.favoriteOnlyExit" : "capsule.clipboard.favoriteOnly",
          )}
          aria-pressed={favoriteOnly}
          data-tip={t(
            favoriteOnly ? "capsule.clipboard.favoriteOnlyExit" : "capsule.clipboard.favoriteOnly",
          )}
          onClick={onToggleFavoriteOnly}
        >
          <Star
            size={15}
            strokeWidth={favoriteOnly ? 0 : 2}
            fill={favoriteOnly ? "currentColor" : "none"}
            aria-hidden="true"
          />
        </button>
      </div>
    </>
  );
}
