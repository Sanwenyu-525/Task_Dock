import { describe, expect, it } from "vitest";
import { deriveOutlineProgress, filterOutlineProgress } from "./outlineProgress";
import type { OutlineProgressNode, OutlineProgressSnapshot } from "./outlineProgressIpc";

function node(id: string, overrides: Partial<OutlineProgressNode> = {}): OutlineProgressNode {
  return { id, parentId: null, nodeKind: "chapter_ref", title: id, status: "planned", targetChapterId: null, sortOrder: 0, ...overrides };
}
function snapshot(overrides: Partial<OutlineProgressSnapshot> = {}): OutlineProgressSnapshot {
  return { projectId: "p1", outlineRevision: 3, volumes: [{ id: "v1", title: "第一卷", sortOrder: 0 }],
    chapters: [
      { id: "c1", title: "第一章 起点", volumeId: "v1", volumeTitle: "第一卷", wordCount: 20, sortOrder: 0 },
      { id: "c2", title: "第二章 空稿", volumeId: "v1", volumeTitle: "第一卷", wordCount: 0, sortOrder: 1 },
      { id: "c12", title: "第十二章 海岸", volumeId: null, volumeTitle: null, wordCount: 7, sortOrder: 0 },
    ], nodes: [], ...overrides };
}

describe("大纲计划与正文事实对照", () => {
  it("结构不算待建章，当前任意类型的正文关联有效；同章多节点不会重复计算全书字数", () => {
    const result = deriveOutlineProgress(snapshot({ nodes: [
      node("structure", { nodeKind: "act" }),
      node("wait"), node("draft", { targetChapterId: "c2" }),
      node("scene", { nodeKind: "scene_ref", targetChapterId: "c1" }),
      node("duplicate", { targetChapterId: "c1", status: "written" }),
    ] }));
    expect(result.counts).toEqual({ unbound: 1, empty: 1, written: 2, unplanned: 1 });
    expect(result.structuralNodes).toBe(1);
    expect(result.activePlans).toBe(4);
    expect(result.totalChapters).toBe(3);
    expect(result.totalWords).toBe(27);
    expect(result.writtenChapters).toBe(2);
    expect(result.rows.map((row) => row.id)).toEqual(["node:scene", "node:duplicate", "node:draft", "chapter:c12", "node:wait"]);
  });

  it("舍弃计划不充当有效关联，保留仅有关联舍弃节点的实际章和可回溯节点", () => {
    const result = deriveOutlineProgress(snapshot({ nodes: [node("drop", { status: "dropped", targetChapterId: "c1" })] }));
    expect(result.activePlans).toBe(0);
    expect(result.counts.unplanned).toBe(3);
    expect(result.rows[0].droppedNodes.map((item) => item.id)).toEqual(["drop"]);
    expect(result.droppedPlans).toBe(1);
  });

  it("识别人工标记和实际空稿/正文不一致，保留原有状态而不自动定稿", () => {
    const source = snapshot({ nodes: [
      node("planned-written", { targetChapterId: "c1" }),
      node("written-empty", { status: "written", targetChapterId: "c2" }),
      node("revised-unbound", { status: "revised" }),
      node("drafting-written", { status: "drafting", targetChapterId: "c12" }),
      node("missing", { targetChapterId: "deleted" }),
    ] });
    const before = JSON.stringify(source);
    const result = deriveOutlineProgress(source);
    expect(result.issueCount).toBe(4);
    expect(result.rows.find((row) => row.node?.id === "drafting-written")?.issues).toEqual([]);
    expect(result.rows.find((row) => row.node?.id === "missing")?.issues).toContain("关联的章节已不存在");
    expect(JSON.stringify(source)).toBe(before);
  });

  it("中文章号、单独数字、标题及父节点路径都可搜索，卷筛选保留作品顺序", () => {
    const result = deriveOutlineProgress(snapshot({ nodes: [node("root", { nodeKind: "act", title: "港口" }),
      node("bound", { parentId: "root", title: "抵达", targetChapterId: "c12" })] }));
    const filters = { kind: "all", volume: "all", onlyIssues: false } as const;
    for (const query of ["12", "第12章", "第十二章", "海岸", "港口"]) {
      expect(filterOutlineProgress(result.rows, { ...filters, query }).map((row) => row.id)).toEqual(["node:bound"]);
    }
    expect(filterOutlineProgress(result.rows, { ...filters, query: "1" }).map((row) => row.id)).toEqual(["chapter:c1"]);
    expect(filterOutlineProgress(result.rows, { ...filters, query: "", volume: "volume:v1" }).map((row) => row.chapter!.id)).toEqual(["c1", "c2"]);
    expect(filterOutlineProgress(result.rows, { ...filters, query: "", volume: "unfiled" }).map((row) => row.chapter!.id)).toEqual(["c12"]);
  });

  it("章序按实际章节确定，多节点、筛选和未分卷不改变位置", () => {
    const { rows } = deriveOutlineProgress(snapshot({ nodes: [
      node("a", { targetChapterId: "c1" }), node("b", { targetChapterId: "c1" }),
      node("unbound", { title: "全书2" }),
    ] }));
    const find = (query: string, volume = "all") => filterOutlineProgress(rows, {
      query, volume, kind: "all", onlyIssues: false,
    }).map(row => row.id);
    expect(find("全书1")).toEqual(["node:a", "node:b"]);
    expect(find("全书第２章")).toEqual(["chapter:c2"]);
    expect(find("卷内第二章", "volume:v1")).toEqual(["chapter:c2"]);
    expect(find("全书3", "unfiled")).toEqual(["chapter:c12"]);
    expect(find("卷内1", "unfiled")).toEqual([]);
    expect(find("3")).toEqual([]);
    expect(find("12")).toEqual(["chapter:c12"]);
  });

  it("有环父链不挂死；待建章计划可单独筛选", () => {
    const result = deriveOutlineProgress(snapshot({ nodes: [node("a", { parentId: "b" }), node("b", { parentId: "a", nodeKind: "arc" })] }));
    const rows = filterOutlineProgress(result.rows, { kind: "unbound", volume: "unbound", onlyIssues: false, query: "" });
    expect(rows.map((row) => row.path)).toEqual([["b"]]);
    expect(filterOutlineProgress(result.rows, { kind: "unbound", volume: "unbound", onlyIssues: false, query: "无匹配标题" })).toEqual([]);
  });
});
