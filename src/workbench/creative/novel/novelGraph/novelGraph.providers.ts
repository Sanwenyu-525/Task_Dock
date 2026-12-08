import {
  DISCLOSURE_LEVEL_LABELS,
  EVENT_STATUS_LABELS,
  PRESENTATION_MODE_LABELS,
  RELATION_TYPE_LABELS,
  SCENE_STATUS_LABELS,
  type NovelScenePlanningSnapshot,
  type NovelTimelineSnapshot,
} from "../timelineScene";
import type { NovelStoryPlanningSnapshot } from "../storyPlanningSnapshot";
import type { NovelChapterSummary } from "../types";
import type { GraphEdge, GraphNode, GraphNodeKind } from "./novelGraph.project";

export const NARRATIVE_SOURCES = ["scene", "timeline", "story", "chapter"] as const;
export type NarrativeSource = typeof NARRATIVE_SOURCES[number];
export interface NarrativeSourceData {
  scene: NovelScenePlanningSnapshot;
  timeline: NovelTimelineSnapshot;
  story: NovelStoryPlanningSnapshot;
  chapter: {
    chapters: NovelChapterSummary[]; truncated: boolean;
    volumes?: Array<{ id: string; projectId: string; title: string }>;
  };
}

type NarrativeKind = Extract<GraphNodeKind, "scene" | "timeline_event" | "outline_node" | "plotline" | "chapter">;
type NarrativeEdgeSource = Exclude<NarrativeSource, "chapter">;
type RefKind = NarrativeKind | "worldview" | "character";
const ref = (kind: RefKind, id: string) => kind + ":" + id;

/** Only real IDs from accepted project-scoped snapshots produce nodes or edges. */
export function projectNarrativeProviders(
  projectId: string,
  baseNodes: readonly GraphNode[],
  data: Partial<NarrativeSourceData>,
) {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const loaded = new Map(baseNodes.map((n) => [n.id, n]));
  let unresolved = 0;
  const belongs = (r: { projectId: string }) => r.projectId === projectId;
  const add = (kind: NarrativeKind, row: { id: string; projectId: string }, label: string, sub: string, description: string) => {
    if (!belongs(row)) return;
    const n: GraphNode = {
      id: ref(kind, row.id), entityId: row.id, kind, label, sub, description,
      alias: "", tags: [], faction: "", status: "",
    };
    nodes.set(n.id, n);
    loaded.set(n.id, n);
  };
  const edge = (source: NarrativeEdgeSource, key: string, from: string, to: string, label: string, description: string, evidence: string) => {
    if (!loaded.has(from) || !loaded.has(to)) {
      unresolved++;
      return;
    }
    const id = source + ":" + key;
    edges.set(id, { id, source, from, to, label, description, evidence });
  };
  const location = (source: "scene" | "timeline", id: string, from: string, loc: string) => {
    const to = ref("worldview", loc);
    if (loaded.get(to)?.kind !== "location") { unresolved++; return; }
    edge(source, "location:" + id, from, to, "发生地点", "", source + ".locationId:" + id);
  };

  for (const s of data.scene?.scenes ?? []) add("scene", s, s.title, SCENE_STATUS_LABELS[s.status], s.summary);
  for (const e of data.timeline?.events ?? []) add("timeline_event", e, e.title, EVENT_STATUS_LABELS[e.status], e.summary);
  for (const n of data.story?.nodes ?? []) add("outline_node", n, n.title, "大纲节点", n.summary);
  for (const p of data.story?.plotlines ?? []) add("plotline", p, p.name, "剧情线", p.summary || p.coreQuestion);
  // Limit chapter nodes to referenced endpoints (only summary metadata, never正文).
  const linkedChapters = new Set([
    ...(data.timeline?.presentations ?? []).filter(belongs).map(p => p.chapterId),
    ...(data.story?.nodes ?? []).filter(belongs).map(n => n.targetChapterId),
  ]);
  const volumeNames = new Map((data.chapter?.volumes ?? []).filter(belongs).map(v => [v.id, v.title]));
  for (const c of data.chapter?.chapters ?? []) {
    const context = c.volumeId === null ? "未分卷" : volumeNames.get(c.volumeId)?.trim() || "卷名暂未提供";
    if (linkedChapters.has(c.id)) add("chapter", c, c.title, "章节", context);
  }

  for (const s of data.scene?.scenes ?? []) {
    if (!belongs(s)) continue;
    const from = ref("scene", s.id);
    if (s.povCharacterId) edge("scene", "pov:" + s.id, from, ref("character", s.povCharacterId), "视角人物", "", "scene.povCharacterId:" + s.id);
    if (s.locationId) location("scene", s.id, from, s.locationId);
  }
  for (const l of data.scene?.links ?? []) {
    if (belongs(l)) edge("scene", "link:" + l.id, ref("scene", l.sceneId), ref(l.entityType, l.entityId), l.role || "场景关联", l.note, "NovelSceneLink:" + l.id);
  }
  for (const e of data.timeline?.events ?? []) {
    if (belongs(e) && e.locationId) location("timeline", e.id, ref("timeline_event", e.id), e.locationId);
  }
  for (const l of data.timeline?.eventLinks ?? []) {
    if (belongs(l)) edge("timeline", "link:" + l.id, ref("timeline_event", l.eventId), ref(l.entityType, l.entityId), l.role || "事件关联", l.note, "NovelEventLink:" + l.id);
  }
  for (const l of data.timeline?.relations ?? []) {
    if (belongs(l)) edge("timeline", "relation:" + l.id, ref("timeline_event", l.fromEventId), ref("timeline_event", l.toEventId), RELATION_TYPE_LABELS[l.relationType] ?? "事件关系", l.note, "NovelTimelineRelation:" + l.id);
  }
  for (const p of data.timeline?.presentations ?? []) {
    if (!belongs(p)) continue;
    const label = "叙事呈现 · " + PRESENTATION_MODE_LABELS[p.presentationMode];
    const description = [DISCLOSURE_LEVEL_LABELS[p.disclosureLevel], p.note].filter(Boolean).join(" · ");
    edge("timeline", "presentation:chapter:" + p.id, ref("timeline_event", p.eventId), ref("chapter", p.chapterId), label, description, "NovelEventPresentation:" + p.id);
    if (p.sceneId) edge("timeline", "presentation:scene:" + p.id, ref("timeline_event", p.eventId), ref("scene", p.sceneId), label, description, "NovelEventPresentation:" + p.id);
  }
  for (const n of data.story?.nodes ?? []) {
    if (!belongs(n)) continue;
    const from = ref("outline_node", n.id);
    if (n.parentId) edge("story", "parent:" + n.id, from, ref("outline_node", n.parentId), "上级大纲节点", "", "outline.parentId:" + n.id);
    if (n.targetChapterId) edge("story", "chapter:" + n.id, from, ref("chapter", n.targetChapterId), "目标章节", "", "outline.targetChapterId:" + n.id);
  }
  for (const l of data.story?.nodePlotlines ?? []) {
    if (belongs(l)) edge("story", "plotline:" + l.id, ref("outline_node", l.nodeId), ref("plotline", l.plotlineId), "关联剧情线", "", "NovelNodePlotlineLink:" + l.id);
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], unresolved };
}
