import { ConfirmDialog } from "../../../components/ui";
import type { TimelineDeleteImpact, TimelineResourceGroup } from "./timelineIpc";
const labels = { "timeline-event": "事件", "timeline-relation": "事件关系", "event-presentation": "叙事呈现" };
export function TimelineDeleteConfirm({ preview, group, onCancel, onConfirm }: {
  preview: TimelineDeleteImpact | null; group: TimelineResourceGroup; onCancel: () => void; onConfirm: () => void;
}) {
  const impact = preview?.impact;
  return <ConfirmDialog open={Boolean(preview)} danger title={group === "timeline-event" ? "删除时间线事件？" : `删除${labels[group]}？`} confirmLabel={`删除${labels[group]}`} onCancel={onCancel} onConfirm={onConfirm}
    detail={impact ? <>{`${preview?.target.title ? `“${preview.target.title}”：` : ""}将删除 ${impact.eventsDeleted} 个事件、${impact.relationsDeleted} 条关系、${impact.presentationsDeleted} 条呈现及 ${impact.eventLinksRemoved} 条事件关联；解除 ${impact.arcNodesDetached} 个弧光节点、${impact.relationStagesDetached} 个关系阶段和 ${impact.threadHistoryDetached} 条状态历史的引用。保留 ${impact.weakSceneLinksPreserved} 条场景弱关联、${impact.weakThreadLinksPreserved} 条伏笔弱关联及所有章节正文、成长文字和历史证据。`}
      {(impact.objectResearchPreserved ?? 0) > 0 && `另有 ${impact.objectResearchPreserved} 条调研记录保留，可从时间线调研历史回看。`}</> : undefined} />;
}
