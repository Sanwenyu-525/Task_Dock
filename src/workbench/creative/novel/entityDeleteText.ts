import type { EntityDeletePreview } from "./entityIpc";
const LABELS: Record<string, string> = {
  relationsDeleted: "人物关系", arcsDeleted: "人物弧光", arcNodesDeleted: "弧光节点",
  relationStagesDeleted: "关系阶段", entityRefsDeleted: "章节出场引用", timelineLinksRemoved: "时间线参与关联",
  sceneLinksRemoved: "场景参与关联", scenePovDetached: "场景视角绑定", sceneLocationsDetached: "场景地点绑定",
  eventLocationsDetached: "事件地点绑定", weakThreadLinksPreserved: "保留的伏笔与线索弱引用",
  factionMembersDetached: "解除的人物势力关联（人物及原阵营文字保留）",
  weakContinuityEvidencePreserved: "保留的连续性证据", characterAdoptionsPreserved: "保留的人物调研记录",
  objectResearchPreserved: "保留的调研记录",
};
export function entityDeleteText(preview: EntityDeletePreview, noun: string): string {
  const labels = preview.impact.worldviewsDeleted > 0 ? { ...LABELS, sceneLinksRemoved: "场景设定关联" } : LABELS;
  const counts = Object.entries(labels).filter(([key]) => preview.impact[key] > 0)
    .map(([key, label]) => `${label} ${preview.impact[key]} 项`).join("；");
  return `删除“${preview.target.name}”的${noun}档案。${counts ? `影响：${counts}。` : "当前没有其他关联。"}章节与正文保留，弱引用证据保留；删除无法撤销。`;
}
