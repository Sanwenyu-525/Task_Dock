import "./continuityOrderEvidence.css";
import type { NovelContinuityEvidence, NovelContinuityFinding } from "./continuity";
import { partitionIntervalEvidence } from "./ContinuityIntervalEvidence";
import { ContinuityObjectLink } from "./ContinuityObjectNavigation";

type TimelineFinding = Pick<NovelContinuityFinding, "ruleId" | "ruleVersion" | "targetType" | "targetId" | "targetLabel" | "evidence">;

export function partitionTimelineEvidence(finding: TimelineFinding) {
  const { interval, other } = partitionIntervalEvidence(finding);
  const order: NovelContinuityEvidence[] = [];
  if (finding.ruleId !== "timeline.hard_order_violation") return { interval, order, other };
  const rest: NovelContinuityEvidence[] = [];
  for (const item of other) {
    if (item.refType === "timeline_relation" || item.refType === "timeline_event") order.push(item);
    else rest.push(item);
  }
  return { interval, order, other: rest };
}

// 同名事件按证据角色区分，不从标题或数组顺序推断方向。
function orderPair(items: NovelContinuityEvidence[], version: number) {
  if (version !== 2 || items.length !== 3) return null;
  const relation = items.find(item => item.refType === "timeline_relation" && item.role === "relation");
  const from = items.find(item => item.refType === "timeline_event" && item.role === "from_event");
  const to = items.find(item => item.refType === "timeline_event" && item.role === "to_event");
  const direction = relation?.excerpt === "before" ? "早于" : relation?.excerpt === "after" ? "晚于" : null;
  if (!direction || !relation?.refId || !from?.refId || !to?.refId || from.refId === to.refId || !from.excerpt || !to.excerpt) return null;
  return { relation, direction, from, to };
}

export function ContinuityOrderEvidence({ items, version, openObjects = false }: {
  items: NovelContinuityEvidence[];
  version: number;
  openObjects?: boolean;
}) {
  const pair = orderPair(items, version);
  const rows = pair ? [pair.from, pair.to] : items;
  return <article className="novel-cnt-evidence-card novel-cnt-order" aria-label="硬性顺序证据">
    <header>
      <span className="novel-badge">{pair ? pair.relation.label || "硬约束关系" : "原始摘录"}</span>
      {pair && <strong className="novel-cnt-evidence-label">起点事件必须{pair.direction}终点事件</strong>}
      {pair && openObjects && <ContinuityObjectLink refType={pair.relation.refType} refId={pair.relation.refId} />}
    </header>
    {rows.map((item, index) => {
      const role = pair ? (item === pair.from ? "起点事件" : "终点事件") : "原始摘录";
      return <div key={item.id} className="novel-cnt-order-row" role="group" aria-label={role}>
        <div className="novel-cnt-order-value">
          <strong className="novel-cnt-evidence-label">{pair && `${role} · `}{item.label || item.refId}</strong>
          <p>{pair && <span>开始时间 </span>}<span>{item.excerpt || "暂无可展示片段。"}</span></p>
        </div>
        {openObjects && rows.findIndex(row => row.refType === item.refType && row.refId === item.refId) === index &&
          <ContinuityObjectLink refType={item.refType} refId={item.refId} />}
      </div>;
    })}
  </article>;
}
