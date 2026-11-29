//! 概览分区 · 环形主卡（磁盘 / 内存两张复用）。
//!
//! 从 `OverviewSegment.tsx` 拆出；卡片头部药丸、小环、已用/剩余/总量三行与
//! 底部跳转按钮的 DOM 结构、class 与 aria 与拆分前一致；点击行为由父级传入。

import { ArrowUpRight, HardDrive } from "lucide-react";
import type { UsageMetric } from "../../lib/resourceMetrics";
import { UsageRing } from "./charts";
import type { FactRow } from "./OverviewSegment.model";

interface ChartCardProps {
  /** 卡片标题文案（已按 locale 解析）。 */
  title: string;
  /** 副标题（主盘：卷名 · 类型）；内存卡无副标题，不传则不渲染副标题行。 */
  subject?: string;
  /** 副标题 Tooltip；不传则副标题不挂 data-tip。 */
  subjectTip?: string;
  /** 标题 Tooltip（内存卡标题自带 tip）；不传则标题不挂 data-tip。 */
  titleTip?: string;
  usage: UsageMetric;
  valueText: string | null;
  statusText: string;
  ariaLabel: string;
  facts: FactRow[];
  pending: boolean;
  noReading: boolean;
  reading: string;
  unavailable: string;
  footerLabel: string;
  onFooterClick: () => void;
}

export default function ChartCard({
  title,
  subject,
  subjectTip,
  titleTip,
  usage,
  valueText,
  statusText,
  ariaLabel,
  facts,
  pending,
  noReading,
  reading,
  unavailable,
  footerLabel,
  onFooterClick,
}: ChartCardProps) {
  return (
    <article className={`resource-hero-card is-${usage.level}`}>
      <header className="resource-hero-head">
        <div className="resource-hero-heading">
          <span
            className="resource-hero-title"
            {...(titleTip !== undefined ? { "data-tip": titleTip } : {})}
          >
            {title}
          </span>
          {subject !== undefined && (
            <span className="resource-hero-subject" data-tip={subjectTip}>
              {subject}
            </span>
          )}
        </div>
        <span className={`resource-status-pill is-${usage.anomaly ? "unknown" : usage.level}`}>
          {statusText}
        </span>
      </header>
      <div className="resource-hero-body">
        <UsageRing
          compact
          usedPercent={usage.usedPercent}
          level={usage.level}
          title={title}
          valueText={valueText}
          statusText={statusText}
          ariaLabel={ariaLabel}
        />
        <dl className="resource-hero-facts">
          {facts.map((fact) => (
            <div key={fact.key}>
              <dt>{fact.label}</dt>
              <dd>{pending || noReading ? (pending ? reading : unavailable) : fact.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <footer className="resource-hero-foot">
        <button
          type="button"
          className="resource-hero-link"
          onClick={onFooterClick}
        >
          <HardDrive size={12} aria-hidden="true" />
          {footerLabel}
          <ArrowUpRight size={12} aria-hidden="true" />
        </button>
      </footer>
    </article>
  );
}
