//! 从 `ClipboardLite.tsx` 拆出：列表容器（错误条 / 各类空态 / 截图组行 / 条目行）。
//!
//! 纯展示 + 回调；可见性模型由主骨架派生后传入，本组件不判断数据范围一致性。

import { Clipboard, Star } from "lucide-react";
import type { RefObject } from "react";
import type { ClipboardGroup, ClipboardItem } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import type { ClipboardLiteView } from "./ClipboardLiteViews";
import { EmptyState } from "./PanelKit";
import ClipboardLiteGroupRow from "./ClipboardLite.GroupRow";
import ClipboardLiteItemRow from "./ClipboardLite.ItemRow";

interface ClipboardLiteListBodyProps {
  listRef: RefObject<HTMLDivElement | null>;
  dataError: boolean;
  items: ClipboardItem[] | null;
  dataReady: boolean;
  empty: boolean;
  trulyEmpty: boolean;
  search: string;
  favoriteOnly: boolean;
  groups: ClipboardGroup[];
  showGroups: boolean;
  covers: Record<string, string>;
  list: ClipboardItem[];
  copiedId: string | null;
  busyId: string | null;
  onRefreshCurrent: () => void;
  onOpenFull: () => void;
  onShowAll: () => void;
  onOpenView: (view: ClipboardLiteView) => void;
  onPasteGroup: (group: ClipboardGroup) => void;
  onCopyGroup: (group: ClipboardGroup) => void;
  onCopyItem: (id: string) => void;
  onCopySwitch: (item: ClipboardItem) => void;
  onToggleFlag: (item: ClipboardItem, flag: "favorite" | "pinned") => void;
  onRequestDelete: (item: ClipboardItem) => void;
}

export default function ClipboardLiteListBody({
  listRef,
  dataError,
  items,
  dataReady,
  empty,
  trulyEmpty,
  search,
  favoriteOnly,
  groups,
  showGroups,
  covers,
  list,
  copiedId,
  busyId,
  onRefreshCurrent,
  onOpenFull,
  onShowAll,
  onOpenView,
  onPasteGroup,
  onCopyGroup,
  onCopyItem,
  onCopySwitch,
  onToggleFlag,
  onRequestDelete,
}: ClipboardLiteListBodyProps) {
  const { t } = useLocale();

  return (
    <div className="cap-list" ref={listRef} tabIndex={-1}>
      {/* 错误优先于空态：有旧数据 → 旧列表 + 可重试错误条；无数据 → 错误空态 */}
      {dataError && items !== null && dataReady && (
        <div className="cap-item cap-error-row" role="alert">
          <span className="cap-error-text">{t("capsule.panel.staleText")}</span>
          <button
            type="button"
            className="cap-mini"
            aria-label={t("capsule.clipboard.retryRowAria")}
            onClick={() => void onRefreshCurrent()}
          >
            {t("common.retry")}
          </button>
        </div>
      )}

      {dataError && (items === null || !dataReady) && (
        <EmptyState
          icon={<Clipboard size={22} strokeWidth={1.6} aria-hidden="true" />}
          text={t("capsule.clipboard.emptyError")}
          actionLabel={t("common.retry")}
          onAction={() => void onRefreshCurrent()}
        />
      )}

      {!dataError && !dataReady && (
        <EmptyState
          icon={<Clipboard size={22} strokeWidth={1.6} aria-hidden="true" />}
          text={t("common.loading")}
        />
      )}

      {/* 仅看收藏的空态与全库为空分开：不把「没有收藏」说成「剪贴板为空」 */}
      {empty && favoriteOnly && (
        <EmptyState
          icon={<Star size={20} strokeWidth={1.6} aria-hidden="true" />}
          text={t(
            search.trim()
              ? "capsule.clipboard.emptyFavoriteSearch"
              : "capsule.clipboard.emptyFavorite",
          )}
          actionLabel={t("capsule.clipboard.showAll")}
          onAction={onShowAll}
        />
      )}

      {empty && !favoriteOnly && trulyEmpty && !search.trim() && (
        <EmptyState
          icon={<Clipboard size={22} strokeWidth={1.6} aria-hidden="true" />}
          text={t("capsule.clipboard.emptyAll")}
          actionLabel={t("capsule.clipboard.openFull")}
          onAction={onOpenFull}
        />
      )}

      {empty && !favoriteOnly && trulyEmpty && Boolean(search.trim()) && (
        <EmptyState
          icon={<Clipboard size={22} strokeWidth={1.6} aria-hidden="true" />}
          text={t("capsule.clipboard.emptySearch")}
        />
      )}

      {empty && !favoriteOnly && !trulyEmpty && !search.trim() && (
        <EmptyState
          icon={<Clipboard size={22} strokeWidth={1.6} aria-hidden="true" />}
          text={t("capsule.clipboard.emptyFiltered")}
        />
      )}

      {showGroups &&
        groups.map((g) => {
          const coverItems = (g.cover_items ?? []).slice(0, 3);
          const legacyCover = coverItems.length === 0 ? covers[g.id] : undefined;
          return (
            <ClipboardLiteGroupRow
              key={g.id}
              group={g}
              legacyCover={legacyCover}
              copiedId={copiedId}
              onPreview={(group) => onOpenView({ kind: "group", group })}
              onPaste={onPasteGroup}
              onCopy={onCopyGroup}
            />
          );
        })}

      {dataReady &&
        list.map((it) => (
          <ClipboardLiteItemRow
            key={it.id}
            item={it}
            copiedId={copiedId}
            busy={busyId === it.id}
            onOpenView={onOpenView}
            onCopy={onCopyItem}
            onCopySwitch={onCopySwitch}
            onToggleFlag={onToggleFlag}
            onRequestDelete={onRequestDelete}
          />
        ))}
    </div>
  );
}
