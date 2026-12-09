import { evidenceTypeLabel, type NovelContinuityEvidence, type NovelContinuityFinding } from "./continuity";
import { ContinuityObjectLink } from "./ContinuityObjectNavigation";

type IntervalFinding = Pick<NovelContinuityFinding, "ruleId" | "ruleVersion" | "targetType" | "targetId" | "targetLabel" | "evidence">;

/** 时间区间的起止值都来自同一事件；其他证据仍按各自的对象展示。 */
export function partitionIntervalEvidence(finding: IntervalFinding) {
  const interval: NovelContinuityEvidence[] = [];
  if (finding.ruleId !== "timeline.interval_end_before_start" || finding.targetType !== "timeline_event" || !finding.targetId) {
    return { interval, other: finding.evidence };
  }
  const other: NovelContinuityEvidence[] = [];
  for (const item of finding.evidence) {
    if (item.refType === "timeline_event" && item.refId === finding.targetId) interval.push(item);
    else other.push(item);
  }
  return { interval, other };
}

export function ContinuityIntervalEvidence({ finding, items, openEvent = false }: {
  finding: IntervalFinding;
  items: NovelContinuityEvidence[];
  openEvent?: boolean;
}) {
  const title = items.find(item => item.label)?.label || finding.targetLabel || finding.targetId;
  // 旧版合并摘录以及无角色的证据保留原文。仅对明确标记的起止值排序。
  const rows = items.map(item => {
    if (finding.ruleVersion >= 2 && item.role === "interval_start") return { item, label: "开始时间", order: 0 };
    if (finding.ruleVersion >= 2 && item.role === "interval_end") return { item, label: "结束时间", order: 1 };
    return { item, label: "原始摘录", order: 2 };
  }).sort((a, b) => a.order - b.order);
  return <article className="novel-cnt-evidence-card" aria-label={`证据 ${title}`}>
    <header>
      <span className="novel-badge">{evidenceTypeLabel(finding.targetType)}</span>
      <span className="novel-cnt-evidence-label">{title}</span>
    </header>
    {rows.map(({ item, label }) => (
      <div key={item.id} role="group" aria-label={label}>
        <strong className="novel-cnt-evidence-label">{label}</strong>
        {item.label && item.label !== title && <p>{item.label}</p>}
        <p>{item.excerpt || "暂无可展示片段。"}</p>
      </div>
    ))}
    {openEvent && <ContinuityObjectLink refType="timeline_event" refId={finding.targetId} />}
  </article>;
}
