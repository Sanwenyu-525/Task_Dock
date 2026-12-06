//! 当前知识库的标题、文档统计、返回入口与用途说明；只呈现已有数据。

import { ArrowLeft } from "lucide-react";
import type { KnowledgeBase } from "../../../lib/bridge";
import type { Translator } from "./shared";

interface KnowledgeListHeaderProps {
  t: Translator;
  base: KnowledgeBase;
  totalLabel: string;
  searchMode: boolean;
  onBackToNav: () => void;
}

export default function KnowledgeListHeader({ t, base, totalLabel, searchMode, onBackToNav }: KnowledgeListHeaderProps) {
  return (
    <>
      <div className="cap-col-head">
        <span className="cap-ellipsis">{base.name}</span>
        <span className="cap-inline">
          <span className={`cap-muted kb-doc-total${searchMode ? " is-search" : ""}`}>
            {totalLabel}
          </span>
          <button type="button" className="btn xs kb-back" onClick={onBackToNav}>
            <ArrowLeft size={12} aria-hidden="true" /> {t("cap.kb.backToNav")}
          </button>
        </span>
      </div>

      <div className="kb-overview">
        {base.description.trim() ? (
          <p className="cap-muted kb-description" data-tip={base.description}>
            {base.description}
          </p>
        ) : null}
        <details className="kb-usage">
          <summary>{t("cap.kb.usage.title")}</summary>
          <p className="cap-muted">{t("cap.kb.usage.hint")}</p>
        </details>
      </div>
    </>
  );
}
