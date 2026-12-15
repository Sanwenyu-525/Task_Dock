//! 图谱节点的展示标签与图标，供画布、列表和详情保持同一口径。
import {
  Box, BookOpen, CalendarDays, Clapperboard, GitBranch, ListTree,
  MapPin, Package, Shield, Sparkles, Users,
} from "lucide-react";
import { WORLDVIEW_KIND_LABELS } from "../types";
import type { GraphNode, GraphNodeKind, NarrativeNodeKind } from "./novelGraph.project";

export const NARRATIVE_LABELS: Record<NarrativeNodeKind, string> = {
  scene: "场景", timeline_event: "时间线事件", outline_node: "大纲节点", plotline: "剧情线", chapter: "章节",
};
export const KIND_ICONS: Record<GraphNodeKind, typeof Users> = {
  character: Users,
  faction: Shield,
  location: MapPin,
  event: CalendarDays,
  item: Package,
  ability: Sparkles,
  custom: Box,
  scene: Clapperboard,
  timeline_event: CalendarDays,
  outline_node: ListTree,
  plotline: GitBranch,
  chapter: BookOpen,
};

/** 节点类型的可读名称（无障碍名与详情共用）。 */
export function kindLabelOf(node: GraphNode): string {
  if (node.kind === "character") return "人物";
  return node.kind in NARRATIVE_LABELS
    ? NARRATIVE_LABELS[node.kind as NarrativeNodeKind]
    : WORLDVIEW_KIND_LABELS[node.kind as keyof typeof WORLDVIEW_KIND_LABELS];
}

/** 用已加载的业务信息区分同名实体，不把内部 ID 当作阅读线索。 */
export function nodeContext(node: GraphNode): string {
  if (node.kind === "character") {
    const identity = [node.alias.trim() ? `别名 ${node.alias.trim()}` : "",
      node.factionEntryId && node.factionEntryName?.trim() ? `关联势力 ${node.factionEntryName.trim()}` : "",
      node.faction.trim() ? `阵营文字 ${node.faction.trim()}` : ""].filter(Boolean).join(" · ");
    if (identity) return identity;
  }
  return node.description.trim().slice(0, 40) || node.tags.join("、");
}

/** 只有同类型同名节点补身份摘要；章节保留卷名，其他节点维持简洁。 */
export function nodeContexts(nodes: GraphNode[]): Map<string, string> {
  const key = (node: GraphNode) => `${node.kind}\0${node.label.trim()}`;
  const counts = new Map<string, number>();
  for (const node of nodes) counts.set(key(node), (counts.get(key(node)) ?? 0) + 1);
  return new Map(nodes.map(node => [node.id,
    node.kind === "chapter" || counts.get(key(node))! > 1 ? nodeContext(node) : "",
  ]));
}

export function KindIcon({ node, size = 15 }: { node: GraphNode; size?: number }) {
  const Icon = KIND_ICONS[node.kind];
  return (
    <span className="novel-graph-kind-icon" data-kind={node.kind} aria-hidden="true">
      <Icon size={size} />
    </span>
  );
}

export function PathNode({ node }: { node: GraphNode }) {
  return (
    <span className="novel-graph-path-node">
      <KindIcon node={node} size={12} />
      <span>{node.label}</span>
    </span>
  );
}
