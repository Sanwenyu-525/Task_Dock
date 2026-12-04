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
}

export function projectNovelGraph(projectId: string, characters: NovelCharacter[], entries: NovelWorldviewEntry[], relations: NovelCharacterRelation[], factionsComplete: boolean) {
  const charactersById = new Map(characters.filter(c => c.projectId === projectId).map(c => [c.id, c]));
  const entriesById = new Map(entries.filter(e => e.projectId === projectId).map(e => [e.id, e]));
  const nodes: GraphNode[] = [
    ...Array.from(charactersById.values(), c => ({
      id: `character:${c.id}`, entityId: c.id, kind: "character" as const, label: c.name,
      sub: CHARACTER_STATUS_LABELS[c.status] ?? "", alias: c.aliases, tags: c.tags, faction: c.faction,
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
  const ambiguousFactions = [...factions].filter(([, group]) => group.length > 1).map(([name, group]) => ({ name, count: group.length }));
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
  // In a truncated page an apparently unique faction cannot be proven unique.
  if (factionsComplete) for (const c of charactersById.values()) {
    const group = factions.get(c.faction.trim());
    if (group?.length !== 1) continue;
    const id = `faction:${c.id}:${group[0]}`;
    edges.set(id, {
      id, source: "faction", from: `character:${c.id}`, to: `worldview:${group[0]}`,
      label: "所属/成员", description: "由人物档案所属组织精确匹配派生。",
    });
  }
  return { nodes, edges: [...edges.values()], ambiguousFactions, unresolvedRelations };
}
