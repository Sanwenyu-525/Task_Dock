import { describe, expect, it } from "vitest";
import type { NovelCharacter, NovelCharacterRelation, NovelWorldviewEntry } from "../types";
import { edgeCurve, layoutNovelGraph } from "./novelGraph.layout";
import { graphEdgeOriginLabel, projectNovelGraph } from "./novelGraph.project";

const STAMP = "2026-12-04T00:00:00Z";
function character(id: string, faction = "", projectId = "scope"): NovelCharacter {
  return { id, projectId, name: id, aliases: "", tags: [], faction, status: "active", intro: "",
    appearance: "", background: "", motivation: "", notes: "", sortOrder: 0, createdAt: STAMP, updatedAt: STAMP };
}
function faction(id: string, name: string): NovelWorldviewEntry {
  return { id, projectId: "scope", name, kind: "faction", description: "", tags: [], sortOrder: 0, createdAt: STAMP, updatedAt: STAMP };
}
function relation(id: string, fromCharacterId = "a", toCharacterId = "b", projectId = "scope"): NovelCharacterRelation {
  return { id, projectId, fromCharacterId, toCharacterId, relationType: "friend", description: "first-hand", fromName: fromCharacterId,
    toName: toCharacterId, createdAt: STAMP, updatedAt: STAMP };
}

describe("projectNovelGraph", () => {
  it("namespaces colliding real ids without altering real entity ids or the relation direction", () => {
    const p = projectNovelGraph("scope", [character("a", " team "), character("b")], [faction("a", "team")], [relation("r")], true);
    expect(p.nodes.map(({ id, entityId }) => [id, entityId])).toEqual([["character:a", "a"], ["character:b", "b"], ["worldview:a", "a"]]);
    expect(p.edges).toMatchObject([
      { id: "relation:r", from: "character:a", to: "character:b", description: "first-hand" },
      { source: "faction", from: "character:a", to: "worldview:a" },
    ]);
  });

  it("retains parallel edges but does not construct foreign or dangling endpoints", () => {
    const p = projectNovelGraph("scope", [character("a"), character("b"), character("c", "", "foreign")], [faction("c", "other")],
      [relation("r1"), relation("r2"), relation("dangling", "a", "c"), relation("foreign", "a", "b", "foreign")], true);
    expect(p.edges.map(edge => edge.id)).toEqual(["relation:r1", "relation:r2"]);
    expect(p.unresolvedRelations).toBe(1);
    expect(p.nodes.some(n => n.id === "character:c")).toBe(false);
  });

  it("requires complete evidence and unique trimmed name for derived factions", () => {
    const c = [character("a", " hub ")], e = [faction("org1", "hub")];
    expect(projectNovelGraph("scope", c, e, [], false).edges).toHaveLength(0);
    expect(projectNovelGraph("scope", c, [...e, faction("org2", "hub ")], [], true)).toMatchObject({
      edges: [], ambiguousFactions: [{ name: "hub", count: 2 }],
    });
    expect(projectNovelGraph("scope", c, e, [], true).edges).toHaveLength(1);
  });

  it("uses stable faction IDs across duplicate names, renamed entries and truncated pages", () => {
    const bound = { ...character("a", "old free text"), factionEntryId: "org2", factionEntryName: "old name" };
    const entries = [faction("org1", "same"), faction("org2", "same")];
    const graph = projectNovelGraph("scope", [bound], entries, [], false);
    expect(graph.edges).toMatchObject([{ from: "character:a", to: "worldview:org2", evidence: "character.factionEntryId:a" }]);
    expect(graph.ambiguousFactions).toEqual([]);
    expect(projectNovelGraph("scope", [bound], [faction("org2", "renamed")], [], false).edges[0].id).toBe(graph.edges[0].id);
  });

  it("distinguishes persisted IDs from legacy missing-field inference without claiming how an ID was saved", () => {
    const rows = [
      { ...character("persisted", "team"), factionEntryId: "org1" },
      character("legacy", "team"),
      { ...character("text-only", "team"), factionEntryId: null },
    ];
    const graph = projectNovelGraph("scope", rows, [faction("org1", "team")], [], true);
    const saved = graph.edges.find((edge) => edge.from === "character:persisted")!;
    const inferred = graph.edges.find((edge) => edge.from === "character:legacy")!;
    expect(saved.inferred).toBe(false);
    expect(saved.description).toBe("依据人物档案中已保存的势力 ID 关联。");
    expect(graphEdgeOriginLabel(saved)).toBe("人物档案（已保存势力 ID）");
    expect(inferred.inferred).toBe(true);
    expect(graphEdgeOriginLabel(inferred)).toBe("人物档案（旧版文字推断，待确认）");
    expect(graph.edges).toHaveLength(2);
  });

  it("explicit null, deleted, foreign and non-faction IDs never fall back to a name match", () => {
    const entries = [faction("org1", "same"), { ...faction("foreign", "foreign"), projectId: "other" },
      { ...faction("location", "place"), kind: "location" as const }];
    const chars = [null, "deleted", "foreign", "location"].map((factionEntryId, i) => ({ ...character(String(i), "same"), factionEntryId }));
    expect(projectNovelGraph("scope", chars, entries, [], true).edges).toEqual([]);
  });

  it.each([100, 300, 500])("lays out %i nodes deterministically without overlap", (count) => {
    const rows = Array.from({ length: count }, (_, i) => character(String(i)));
    const links = rows.slice(1).map((row, i) => relation(String(i), String(i), row.id));
    const { nodes, edges } = projectNovelGraph("scope", rows, [], links, true);
    const start = performance.now();
    const grid = layoutNovelGraph(nodes, edges);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(grid.positions.size).toBe(count);
    expect(new Set([...grid.positions.values()].map(v => `${v.x}:${v.y}`)).size).toBe(count);
    expect(layoutNovelGraph([...nodes].reverse(), [...edges].reverse())).toEqual(grid);
  });

  it("creates distinguishable parallel curves and finite self links", () => {
    const a = { x: 50, y: 50 }, b = { x: 220, y: 50 };
    expect(edgeCurve(a, b, -20).d).not.toBe(edgeCurve(a, b, 20).d);
    expect(edgeCurve(a, a, 0).d).not.toMatch(/NaN|Infinity/);
  });
});
