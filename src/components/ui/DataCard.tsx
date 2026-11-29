//! 指标 / 数据卡（2026-11-29，UI 治理 §5.4）。
//!
//! 标题（label）+ 数值（value）+ 描述（description）+ 状态（tone）+ 入口（action）
//! + 加载态（loading）。只做布局与语义，不持有业务状态；未知值由调用方显示
//! 「暂未提供」或保持 undefined（本组件渲染 `—`），不得用 0 冒充未知。
//!
//! 既有 `.overview-card` 是任务 / 概览页的横向统计条，不具备标题、描述与入口契约；
//! 新页面统一用本组件，旧页面按改造任务迁移，不做全仓批量替换。

import type { ReactNode } from "react";

export type DataCardTone = "default" | "accent" | "success" | "warning" | "danger" | "muted";

export interface DataCardProps {
  /** 指标标题（例如「总字数」）。 */
  label: ReactNode;
  /** 指标数值；不传时渲染 `—`，加载中渲染骨架。 */
  value?: ReactNode;
  /** 口径、时间范围或来源说明。 */
  description?: ReactNode;
  /** 状态色调；只改语义色，不替代文字表达。 */
  tone?: DataCardTone;
  /** 下钻 / 查看入口；没有真实目标时不要传。 */
  action?: ReactNode;
  /** 加载中：渲染骨架并标记 aria-busy，不渲染数值。 */
  loading?: boolean;
  /** 加载中的读屏文案。 */
  loadingLabel?: string;
  className?: string;
  testId?: string;
}

export default function DataCard({
  label,
  value,
  description,
  tone = "default",
  action,
  loading = false,
  loadingLabel = "加载中",
  className,
  testId,
}: DataCardProps) {
  return (
    <div
      className={`ui-data-card${className ? ` ${className}` : ""}`}
      data-tone={tone}
      aria-busy={loading || undefined}
      data-testid={testId}
    >
      <div className="ui-data-card__head">
        <span className="ui-data-card__label">{label}</span>
        {action ? <span className="ui-data-card__action">{action}</span> : null}
      </div>
      {loading ? (
        <>
          <span className="ui-data-card__skeleton" aria-hidden="true" />
          <span className="sr-only">{loadingLabel}</span>
        </>
      ) : (
        <span className="ui-data-card__value">{value ?? "—"}</span>
      )}
      {description ? <span className="ui-data-card__description">{description}</span> : null}
    </div>
  );
}
