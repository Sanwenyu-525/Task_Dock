import { describe, expect, it } from "vitest";
import {
  buildOutlineTree,
  canMoveOutlineNode,
  moveOutlineNode,
  reorderOutlineSiblings,
  validateOutlineNodeDraft,
  validatePlotlineDraft,
  type PlotlineDraft,
  validateStoryBriefDraft,
  type NovelOutlineNode,
  type OutlineNodeDraft,
  type OutlineNodeKind,
  type StoryBriefDraft,
} from "./storyPlanning";

function node(
  id: string,
  parentId: string | null = null,
  sortOrder = 0,
  overrides: Partial<NovelOutlineNode> = {},
): NovelOutlineNode {
  return {
    id,
    projectId: "p1",
    parentId,
    nodeKind: "beat",
    title: id,
    summary: "",
    status: "planned",
    targetChapterId: null,
    sortOrder,
    createdAt: `2026-01-01T00:00:0${sortOrder}.000Z`,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const brief: StoryBriefDraft = {
  title: "  长夜  ",
  genre: [" 玄幻 ", "玄幻", "", "成长"],
  audience: " 青年 ",
  premise: " 一个少年 ",
  logline: "",
  theme: " 成长 ",
  synopsis: " 梗概 ",
  tone: "",
  povStrategy: "第三人称",
  tense: "过去时",
  plannedDeadline: "2027-06-30",
  constraints: [" 不写悲剧 ", ""],
  status: "draft",
};

describe("buildOutlineTree", () => {
  it("按兄弟排序构造多层树", () => {
    const result = buildOutlineTree([
      node("b", "a", 1),
      node("a", null, 0, { nodeKind: "act" }),
      node("c", "b", 0),
      node("d", null, 1),
    ]);
    expect(result.roots.map((item) => item.node.id)).toEqual(["a", "d"]);
    expect(result.roots[0].children.map((item) => item.node.id)).toEqual(["b"]);
    expect(result.roots[0].children[0].children[0]).toMatchObject({ depth: 2 });
    expect(result.orphanIds).toEqual([]);
    expect(result.cycleIds).toEqual([]);
  });

  it("父节点缺失时保留为孤儿根，不静默丢数据", () => {
    const result = buildOutlineTree([node("a", "missing")]);
    expect(result.roots.map((item) => item.node.id)).toEqual(["a"]);
    expect(result.orphanIds).toEqual(["a"]);
    expect(result.cycleIds).toEqual([]);
  });

  it("父链成环时根为空并报告环", () => {
    const result = buildOutlineTree([node("a", "b"), node("b", "a")]);
    expect(result.roots).toEqual([]);
    expect(result.cycleIds.sort()).toEqual(["a", "b"]);
  });
});

describe("canMoveOutlineNode", () => {
  it("拒绝自身、缺失父级和移动到后代", () => {
    const nodes = [node("a"), node("b", "a"), node("c", "b")];
    expect(canMoveOutlineNode(nodes, "a", "a")).toEqual({ ok: false, reason: "self-parent" });
    expect(canMoveOutlineNode(nodes, "a", "missing")).toEqual({
      ok: false,
      reason: "parent-missing",
    });
    expect(canMoveOutlineNode(nodes, "a", "c")).toEqual({ ok: false, reason: "cycle" });
    expect(canMoveOutlineNode(nodes, "a", null)).toEqual({ ok: true });
  });

  it("拒绝进入已有环的父链", () => {
    const nodes = [node("a", "b"), node("b", "a"), node("c")];
    expect(canMoveOutlineNode(nodes, "c", "a")).toEqual({
      ok: false,
      reason: "existing-cycle",
    });
  });
});

describe("moveOutlineNode", () => {
  it("跨父级移动后重排旧、新兄弟", () => {
    const nodes = [node("a"), node("b", "a", 0), node("c", "a", 1), node("d", "c", 0)];
    const result = moveOutlineNode(nodes, "d", "a", 0);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const moved = result.nodes.find((item) => item.id === "d");
    expect(moved).toMatchObject({ parentId: "a", sortOrder: 0 });
    expect(
      result.nodes
        .filter((item) => item.parentId === "a")
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((item) => item.id),
    ).toEqual(["d", "b", "c"]);
    expect(result.nodes.find((item) => item.id === "c")?.sortOrder).toBe(2);
  });

  it("同父级移动等同重排，位置越界时钳到末尾", () => {
    const nodes = [node("a", null, 0), node("b", null, 1), node("c", null, 2)];
    const result = moveOutlineNode(nodes, "a", null, 99);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.nodes
        .filter((item) => item.parentId === null)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((item) => item.id),
    ).toEqual(["b", "c", "a"]);
  });

  it("循环移动返回错误且不改数据", () => {
    const nodes = [node("a"), node("b", "a")];
    const result = moveOutlineNode(nodes, "a", "b", 0);
    expect(result).toEqual({ ok: false, reason: "cycle" });
    expect(nodes[0].parentId).toBeNull();
  });
});

describe("reorderOutlineSiblings", () => {
  it("完整集合重排成功", () => {
    const nodes = [node("a", null, 0), node("b", null, 1), node("c", "a")];
    const result = reorderOutlineSiblings(nodes, null, ["b", "a"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.nodes.find((item) => item.id === "b")?.sortOrder).toBe(0);
    expect(result.nodes.find((item) => item.id === "a")?.sortOrder).toBe(1);
    expect(result.nodes.find((item) => item.id === "c")?.sortOrder).toBe(0);
  });

  it("拒绝重复、缺失或跨父级 ID", () => {
    const nodes = [node("a", null, 0), node("b", null, 1), node("c", "a")];
    expect(reorderOutlineSiblings(nodes, null, ["a"])).toEqual({
      ok: false,
      reason: "invalid-set",
    });
    expect(reorderOutlineSiblings(nodes, null, ["a", "a"])).toEqual({
      ok: false,
      reason: "invalid-set",
    });
    expect(reorderOutlineSiblings(nodes, null, ["a", "c"])).toEqual({
      ok: false,
      reason: "invalid-set",
    });
  });
});

describe("validateStoryBriefDraft", () => {
  it("归一化标题、题材和约束", () => {
    const result = validateStoryBriefDraft(brief);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe("长夜");
    expect(result.value.genre).toEqual(["玄幻", "成长"]);
    expect(result.value.constraints).toEqual(["不写悲剧"]);
  });

  it("拒绝空标题、非法状态和无效日期", () => {
    const result = validateStoryBriefDraft({
      ...brief,
      title: " ",
      status: "unknown" as StoryBriefDraft["status"],
      plannedDeadline: "2027-02-31",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.title).toBeTruthy();
    expect(result.errors.status).toBeTruthy();
    expect(result.errors.plannedDeadline).toBeTruthy();
  });

  it("拒绝超量约束", () => {
    const result = validateStoryBriefDraft({
      ...brief,
      constraints: Array.from({ length: 51 }, (_, index) => `c${index}`),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.constraints).toBeTruthy();
  });
});

describe("validateOutlineNodeDraft", () => {
  const draft: OutlineNodeDraft = {
    parentId: "a",
    nodeKind: "beat",
    title: " 转折 ",
    summary: " 摘要 ",
    status: "planned",
    targetChapterId: null,
    sortOrder: 3,
  };

  it("归一化标题和摘要", () => {
    const result = validateOutlineNodeDraft(draft, "b");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe("转折");
    expect(result.value.summary).toBe("摘要");
  });

  it("拒绝空标题、非法类型和越界排序", () => {
    const result = validateOutlineNodeDraft(
      {
        ...draft,
        title: " ",
        nodeKind: "unknown" as OutlineNodeKind,
        sortOrder: -1,
      },
      "b",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.title).toBeTruthy();
    expect(result.errors.nodeKind).toBeTruthy();
    expect(result.errors.sortOrder).toBeTruthy();
  });

  it("拒绝将自身设为父级", () => {
    const result = validateOutlineNodeDraft({ ...draft, parentId: "b" }, "b");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.parentId).toBeTruthy();
  });
});

describe("剧情线 Unicode 字符数与Rust业务一致", () => {
  const draft: PlotlineDraft = {name:"🙂".repeat(200),kind:"main",status:"planned",sortOrder:0,coreQuestion:"🙂".repeat(2_000),summary:"🙂".repeat(20_000)};
  it("接受CLI可保存的200/2000/20000个Unicode字符并保持内容", () => {
    const result=validatePlotlineDraft(draft);
    expect(result.ok).toBe(true);
    if(result.ok) expect(result.value).toEqual(draft);
  });
  it("每个字段超出一个字符就拒绝", () => {
    const result=validatePlotlineDraft({...draft,name:draft.name+"🙂",coreQuestion:draft.coreQuestion+"🙂",summary:draft.summary+"🙂"});
    expect(result.ok).toBe(false);
    if(!result.ok) {
      expect(result.errors.name).toBeTruthy();
      expect(result.errors.coreQuestion).toBeTruthy();
      expect(result.errors.summary).toBeTruthy();
    }
  });
});
