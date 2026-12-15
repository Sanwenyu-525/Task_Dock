import { Unlink } from "lucide-react";
import { InlineDisclosure } from "../../../../components/ui";
import type { EntityRef, RequirementTraceTarget, WorkItem } from "../../../../lib/developmentLifecycle";
import { LIFECYCLE_NATIVE_STATUS_LABELS } from "./lifecycleStatus";
import "./requirementImpact.css";

type Inspect = (ref: EntityRef, trigger: HTMLElement) => void;

export function RequirementImpact({ item, onInspect, compact = false }: {
  item: WorkItem;
  onInspect: Inspect;
  compact?: boolean;
}) {
  if (item.ref.kind !== "issue" || item.displayKind === "bug") return null;
  const trace = item.requirementTrace;
  if (!trace) return <p className="dwl-impact-note">功能与 Bug 关联暂不可用</p>;
  if (!trace.features.length && !trace.truncated) return <p className={compact ? "dwl-impact-note dwl-impact-empty-inline" : "dwl-impact-note"}>
    {compact && <Unlink size={12} aria-hidden="true" />}<span>尚未关联实现功能</span>
  </p>;

  function targetButton(target: RequirementTraceTarget) {
    const bug = target.ref.kind === "issue";
    const status = bug && target.status === "resolved" ? "已修复 · 待验证"
      : LIFECYCLE_NATIVE_STATUS_LABELS[target.status] ?? target.status;
    return <button type="button" className="dwl-impact-link"
      aria-label={`查看${bug ? " Bug" : "功能"}：${target.title}（${status}）`}
      onClick={event => onInspect(target.ref, event.currentTarget)}>
      <span>{target.title}</span>
      <span className="dwl-impact-state" data-status={target.status}>{status}</span>
    </button>;
  }

  function featureRow(feature: NonNullable<typeof trace>["features"][number]) {
    const visibleBugs = compact ? feature.bugs.slice(0, 2) : feature.bugs;
    return <li key={feature.ref.id} className="dwl-impact-feature">
      {targetButton(feature)}
      {feature.bugs.length ? <div className="dwl-impact-bugs">
        <span className="dwl-impact-bug-label">影响 Bug</span>
        <ul>{visibleBugs.map(bug => <li key={bug.ref.id}>{targetButton(bug)}</li>)}</ul>
        {visibleBugs.length < feature.bugs.length && <InlineDisclosure className="dwl-impact-more" title={`另 ${feature.bugs.length - visibleBugs.length} 条 Bug`}>
          <ul>{feature.bugs.slice(visibleBugs.length).map(bug => <li key={bug.ref.id}>{targetButton(bug)}</li>)}</ul>
        </InlineDisclosure>}
      </div> : <span className="dwl-impact-note">{trace?.truncated ? "当前结果未列出影响 Bug" : "暂无待跟进的关联 Bug"}</span>}
    </li>;
  }
  const features = [...trace.features].sort((a, b) => Number(b.bugs.length > 0) - Number(a.bugs.length > 0));
  const visibleFeatures = compact ? features.slice(0, 2) : features;
  return <div className="dwl-impact" role="group" aria-label={`${item.title}的功能与 Bug`}>
    <span className="dwl-impact-label">实现功能</span>
    <ul>{visibleFeatures.map(featureRow)}</ul>
    {visibleFeatures.length < features.length && <InlineDisclosure title={`另 ${features.length - visibleFeatures.length} 项功能`}>
      <ul>{features.slice(visibleFeatures.length).map(featureRow)}</ul>
    </InlineDisclosure>}
    {trace.truncated && <span className="dwl-impact-note">仅显示部分关联，可在关系图中继续查看。</span>}
  </div>;
}
