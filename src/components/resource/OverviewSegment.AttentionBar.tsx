//! 概览分区 · 关注摘要（默认一行，按需展开明细）。
//!
//! 从 `OverviewSegment.tsx` 拆出；展开/收起状态由父级持有，本组件只渲染
//! 同一份真实读数推导出的关注项，DOM 顺序、class 与 aria 与拆分前一致。

import { AlertTriangle, CheckCircle2, ChevronDown } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { AttentionItem } from "./OverviewSegment.model";

interface AttentionBarProps {
  items: AttentionItem[];
  open: boolean;
  onToggle: () => void;
}

export default function AttentionBar({ items, open, onToggle }: AttentionBarProps) {
  const { t } = useLocale();

  return (
    <div
      className={`resource-attention${items.length > 0 ? " is-warn" : " is-ok"}${
        open ? " is-open" : ""
      }`}
      role="status"
    >
      {items.length > 0 ? (
        <AlertTriangle size={14} aria-hidden="true" />
      ) : (
        <CheckCircle2 size={14} aria-hidden="true" />
      )}
      <span className="resource-attention-text">
        {items.length > 0
          ? t(
              items.length === 1
                ? "resource.overview.attentionSummaryOne"
                : "resource.overview.attentionSummary",
              { count: items.length },
            )
          : t("resource.overview.attentionNone")}
      </span>
      {items.length > 0 && (
        <span className="resource-attention-names">
          {items
            .map((item) => item.name)
            .join(t("resource.overview.attentionSeparator"))}
        </span>
      )}
      {items.length > 0 && (
        <button
          type="button"
          className="resource-attention-toggle"
          aria-expanded={open}
          aria-label={t("resource.overview.attentionDetailAria")}
          onClick={onToggle}
        >
          {t(
            open
              ? "resource.overview.attentionCollapse"
              : "resource.overview.attentionExpand",
          )}
          <ChevronDown
            size={12}
            className={`resource-attention-chevron${open ? " is-open" : ""}`}
            aria-hidden="true"
          />
        </button>
      )}
      {items.length > 0 && open && (
        <ul className="resource-attention-detail">
          {items.map((item) => (
            <li key={item.key}>
              <span className={`resource-attention-dot is-${item.level}`} aria-hidden="true" />
              <span className="resource-attention-name">{item.name}</span>
              <span className={`resource-attention-status is-${item.level}`}>
                {item.status}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
