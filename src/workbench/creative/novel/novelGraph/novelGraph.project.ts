import { CHARACTER_STATUS_LABELS, RELATION_TYPE_LABELS, WORLDVIEW_KIND_LABELS, type CharacterStatus, type NovelCharacter, type NovelCharacterRelation, type NovelWorldviewEntry, type RelationType, type WorldviewKind } from "../types";

export type NarrativeNodeKind = "scene" | "timeline_event" | "outline_node" | "plotline" | "chapter";
export type GraphNodeKind = "character" | WorldviewKind | NarrativeNodeKind;
export type EdgeOrigin = "faction" | "relation" | "scene" | "timeline" | "story";
export interface GraphNode {
  id: string;
  entityId: string;
  kind: GraphNodeKind;
  label: string;
  sub: string;
  alias: string;
  tags: string[];
  faction: string;
  factionEntryId?: string | null;
  factionEntryName?: string | null;
  status: CharacterStatus | "";
  description: string;
}
export interface GraphEdge {
  id: string;
  source: EdgeOrigin;
  from: string;
  to: string;
  label: string;
  description: string;
  relationType?: RelationType;
  evidence?: string;
  /** 仅旧接口缺关联字段、在前端按唯一名称推断时为 true。 */
  inferred?: boolean;
}

const EDGE_ORIGIN_LABELS: Record<EdgeOrigin, string> = {
  faction: "人物档案（已保存势力 ID）", relation: "人物关系（登记）", scene: "场景规划",
  timeline: "故事时间线", story: "故事规划",
};
export function graphEdgeOriginLabel(edge: GraphEdge): string {
  return edge.source === "faction" && edge.inferred
    ? "人物档案（旧版文字推断，待确认）" : EDGE_ORIGIN_LABELS[edge.source];
}

export function projectNovelGraph(projectId: string, characters: NovelCharacter[], entries: NovelWorldviewEntry[], relations: NovelCharacterRelation[], factionsComplete: boolean) {
  const charactersById = new Map(characters.filter(c => c.projectId === projectId).map(c => [c.id, c]));
  const entriesById = new Map(entries.filter(e => e.projectId === projectId).map(e => [e.id, e]));
  const nodes: GraphNode[] = [
    ...Array.from(charactersById.values(), c => ({
      id: `character:${c.id}`, entityId: c.id, kind: "character" as const, label: c.name,
      sub: CHARACTER_STATUS_LABELS[c.status] ?? "", alias: c.aliases, tags: c.tags, faction: c.faction,
      factionEntryId: c.factionEntryId,
      factionEntryName: c.factionEntryId ? entriesById.get(c.factionEntryId)?.name ?? c.factionEntryName : c.factionEntryName,
      status: c.status, description: c.intro,
    })),
    ...Array.from(entriesById.values(), e => ({
      id: `worldview:${e.id}`, entityId: e.id, kind: e.kind, label: e.name,
      sub: WORLDVIEW_KIND_LABELS[e.kind], alias: "", tags: e.tags, faction: "", status: "" as const, description: e.description,
    })),
  ];
  const factions = new Map<string, string[]>();
  for (const e of entriesById.values()) {
    const name = e.name.trim();
    if (e.kind !== "faction" || !name) continue;
    const group = factions.get(name) ?? [];
    group.push(e.id);
    factions.set(name, group);
  }
  const ambiguousFactions = [...factions].filter(([name, group]) => group.length > 1
    && [...charactersById.values()].some((c) => c.factionEntryId === undefined && c.faction.trim() === name))
    .map(([name, group]) => ({ name, count: group.length }));
  const edges = new Map<string, GraphEdge>();
  let unresolvedRelations = 0;
  for (const r of relations) {
    if (r.projectId !== projectId) continue;
    if (!charactersById.has(r.fromCharacterId) || !charactersById.has(r.toCharacterId)) {
      unresolvedRelations++;
      continue;
    }
    const id = `relation:${r.id}`;
    edges.set(id, {
      id, source: "relation", from: `character:${r.fromCharacterId}`, to: `character:${r.toCharacterId}`,
      label: RELATION_TYPE_LABELS[r.relationType] ?? "其他", relationType: r.relationType, description: r.description,
    });
  }
  for (const c of charactersById.values()) {
    // 明确 ID 不依赖名称或全量唯一性；null 禁止回退到文字猜测。
    const legacy = c.factionEntryId === undefined;
    const group = legacy && factionsComplete ? factions.get(c.faction.trim()) : undefined;
    const target = legacy ? (group?.length === 1 ? group[0] : undefined) : c.factionEntryId;
    if (!target || entriesById.get(target)?.kind !== "faction") continue;
    const id = `faction:${c.id}:${target}`;
    edges.set(id, {
      id, source: "faction", from: `character:${c.id}`, to: `worldview:${target}`,
      label: "所属/成员", description: legacy ? "旧版接口缺少势力关联字段；仅按完整已加载设定中的唯一名称推断，关联待确认。" : "依据人物档案中已保存的势力 ID 关联。",
      evidence: legacy ? undefined : `character.factionEntryId:${c.id}`,
      inferred: legacy,
    });
  }
  return { nodes, edges: [...edges.values()], ambiguousFactions, unresolvedRelations };
}
