//! 小说 Phase 1「故事企划 + 大纲」纯领域逻辑。
//!
//! 这里只放不依赖 React、Tauri、SQLite 的类型和校验/树操作，便于先锁定行为：
//! - 大纲树构建、孤儿/循环检测；
//! - 节点移动的祖先循环防护与兄弟排序；
//! - Story Brief / Outline 节点草稿校验。
//!
//! 后端表结构见 `docs/novel-workspace/ADR-NOVEL-007-大纲节点模型与章节弱引用.md`。
//! v102 已落库，UI 通过 `StoryPlanningPanel` 使用本模块；这里仍保持无 React/Tauri 依赖。

export const OUTLINE_NODE_KINDS = [
  "act",
  "arc",
  "plotline_ref",
  "beat",
  "chapter_ref",
  "scene_ref",
  "note",
] as const;

export type OutlineNodeKind = (typeof OUTLINE_NODE_KINDS)[number];

export const OUTLINE_NODE_KIND_LABELS: Record<OutlineNodeKind, string> = {
  act: "幕/阶段",
  arc: "结构弧",
  plotline_ref: "剧情线引用",
  beat: "情节节点",
  chapter_ref: "章节引用",
  scene_ref: "场景引用",
  note: "备注",
};

export const OUTLINE_NODE_STATUSES = [
  "planned",
  "drafting",
  "written",
  "revised",
  "dropped",
] as const;

export type OutlineNodeStatus = (typeof OUTLINE_NODE_STATUSES)[number];

export const OUTLINE_NODE_STATUS_LABELS: Record<OutlineNodeStatus, string> = {
  planned: "计划",
  drafting: "草稿",
  written: "已写",
  revised: "已修",
  dropped: "舍弃",
};

export const PLOTLINE_KINDS = [
  "main",
  "sub",
  "romance",
  "mystery",
  "character",
  "other",
] as const;

export type PlotlineKind = (typeof PLOTLINE_KINDS)[number];

export const PLOTLINE_KIND_LABELS: Record<PlotlineKind, string> = {
  main: "主线",
  sub: "支线",
  romance: "感情线",
  mystery: "悬念线",
  character: "人物线",
  other: "其他",
};

export const PLOTLINE_STATUSES = ["planned", "active", "resolved", "abandoned"] as const;

export type PlotlineStatus = (typeof PLOTLINE_STATUSES)[number];

export const PLOTLINE_STATUS_LABELS: Record<PlotlineStatus, string> = {
  planned: "计划",
  active: "进行中",
  resolved: "已收束",
  abandoned: "已放弃",
};

export const STORY_BRIEF_STATUSES = ["draft", "active", "locked"] as const;

export type StoryBriefStatus = (typeof STORY_BRIEF_STATUSES)[number];

export const STORY_BRIEF_STATUS_LABELS: Record<StoryBriefStatus, string> = {
  draft: "草稿",
  active: "当前基线",
  locked: "锁定参考",
};

export interface NovelStoryBrief {
  projectId: string;
  title: string;
  genre: string[];
  audience: string;
  premise: string;
  logline: string;
  theme: string;
  synopsis: string;
  tone: string;
  povStrategy: string;
  tense: string;
  plannedDeadline: string | null;
  constraints: string[];
  status: StoryBriefStatus;
  createdAt: string;
  updatedAt: string;
}

export type StoryBriefDraft = Omit<NovelStoryBrief, "projectId" | "createdAt" | "updatedAt">;

export interface NovelOutlineNode {
  id: string;
  projectId: string;
  parentId: string | null;
  nodeKind: OutlineNodeKind;
  title: string;
  summary: string;
  status: OutlineNodeStatus;
  targetChapterId: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export type OutlineNodeDraft = Omit<
  NovelOutlineNode,
  "id" | "projectId" | "createdAt" | "updatedAt"
>;

export interface NovelPlotline {
  id: string;
  projectId: string;
  name: string;
  kind: PlotlineKind;
  coreQuestion: string;
  summary: string;
  status: PlotlineStatus;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export type PlotlineDraft = Omit<NovelPlotline, "id" | "projectId" | "createdAt" | "updatedAt">;

/** 节点 ↔ 剧情线关联（后端快照返回；删除任一实体由数据库级联清理）。 */
export interface NovelNodePlotlineLink {
  id: string;
  projectId: string;
  nodeId: string;
  plotlineId: string;
  createdAt: string;
}

/** 故事规划页一次加载的完整快照；不包含章节正文。 */
export type { NovelStoryPlanningSnapshot } from "./storyPlanningSnapshot";

/** 概览专用轻量摘要：不加载大纲树、剧情线与节点关联明细。 */
export interface NovelStoryPlanningSummary {
  brief: NovelStoryBrief | null;
  outlineNodes: number;
  plotlines: number;
}

export interface OutlineTreeNode {
  node: NovelOutlineNode;
  depth: number;
  children: OutlineTreeNode[];
}

export interface OutlineTreeResult {
  roots: OutlineTreeNode[];
  /** 父节点不存在的节点；为了不丢数据，它们仍作为根渲染并单独告警。 */
  orphanIds: string[];
  /** 父链成环、无法从根到达的节点；不渲染，交给数据修复。 */
  cycleIds: string[];
}

/** 按排序号、创建时间、ID 稳定排序。 */
function compareNode(a: NovelOutlineNode, b: NovelOutlineNode): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
  return a.id.localeCompare(b.id);
}

/** 把后端返回的扁平节点构造成树；孤儿作为根，环单独报告。 */
export function buildOutlineTree(nodes: readonly NovelOutlineNode[]): OutlineTreeResult {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const childrenByParent = new Map<string | null, NovelOutlineNode[]>();
  const orphanIds: string[] = [];

  for (const node of nodes) {
    const parentId = node.parentId;
    let key: string | null = parentId;
    if (parentId !== null && !byId.has(parentId)) {
      key = null;
      orphanIds.push(node.id);
    }
    const siblings = childrenByParent.get(key);
    if (siblings) siblings.push(node);
    else childrenByParent.set(key, [node]);
  }

  const built = new Set<string>();
  const cycleIds = new Set<string>();

  const walk = (
    node: NovelOutlineNode,
    depth: number,
    ancestors: ReadonlySet<string>,
  ): OutlineTreeNode => {
    built.add(node.id);
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(node.id);
    const children = (childrenByParent.get(node.id) ?? [])
      .slice()
      .sort(compareNode)
      .filter((child) => {
        if (ancestors.has(child.id)) {
          cycleIds.add(child.id);
          return false;
        }
        if (built.has(child.id)) return false;
        return true;
      })
      .map((child) => walk(child, depth + 1, nextAncestors));
    return { node, depth, children };
  };

  const roots = (childrenByParent.get(null) ?? [])
    .slice()
    .sort(compareNode)
    .map((node) => walk(node, 0, new Set<string>()));

  for (const node of nodes) {
    if (!built.has(node.id)) cycleIds.add(node.id);
  }

  return {
    roots,
    orphanIds: orphanIds.sort((a, b) => a.localeCompare(b)),
    cycleIds: [...cycleIds].sort((a, b) => a.localeCompare(b)),
  };
}

export type OutlineMoveError =
  | "node-missing"
  | "parent-missing"
  | "self-parent"
  | "cycle"
  | "existing-cycle";

export type OutlineMoveCheck =
  | { ok: true }
  | { ok: false; reason: OutlineMoveError };

/** 只判断是否允许移动，不修改数据。 */
export function canMoveOutlineNode(
  nodes: readonly NovelOutlineNode[],
  nodeId: string,
  newParentId: string | null,
): OutlineMoveCheck {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (!byId.has(nodeId)) return { ok: false, reason: "node-missing" };
  if (newParentId === null) return { ok: true };
  if (newParentId === nodeId) return { ok: false, reason: "self-parent" };
  if (!byId.has(newParentId)) return { ok: false, reason: "parent-missing" };

  const seen = new Set<string>();
  let current: string | null = newParentId;
  while (current !== null) {
    if (current === nodeId) return { ok: false, reason: "cycle" };
    if (seen.has(current)) return { ok: false, reason: "existing-cycle" };
    seen.add(current);
    current = byId.get(current)?.parentId ?? null;
  }
  return { ok: true };
}

export type OutlineMoveResult =
  | { ok: true; nodes: NovelOutlineNode[] }
  | { ok: false; reason: OutlineMoveError };

function sortSiblings(nodes: readonly NovelOutlineNode[], parentId: string | null) {
  return nodes
    .filter((node) => node.parentId === parentId)
    .slice()
    .sort(compareNode);
}

/**
 * 把节点移到新父级/新位置，返回新的节点数组。
 * 同一父级内移动等同于重排；旧/新父级的 `sortOrder` 会重排为 0..n。
 */
export function moveOutlineNode(
  nodes: readonly NovelOutlineNode[],
  nodeId: string,
  newParentId: string | null,
  newSortOrder: number,
): OutlineMoveResult {
  const check = canMoveOutlineNode(nodes, nodeId, newParentId);
  if (!check.ok) return check;

  const node = nodes.find((item) => item.id === nodeId);
  if (!node) return { ok: false, reason: "node-missing" };

  const oldParentId = node.parentId;
  const others = nodes.filter((item) => item.id !== nodeId);
  const moved: NovelOutlineNode = {
    ...node,
    parentId: newParentId,
    sortOrder: 0,
  };
  const updated = new Map<string, NovelOutlineNode>();

  if (oldParentId !== newParentId) {
    const oldSiblings = sortSiblings(others, oldParentId);
    oldSiblings.forEach((item, index) => {
      updated.set(item.id, { ...item, sortOrder: index });
    });
  }

  const targetSiblings = sortSiblings(others, newParentId);
  const insertAt = Math.max(0, Math.min(Math.trunc(newSortOrder), targetSiblings.length));
  const finalSiblings = [...targetSiblings];
  finalSiblings.splice(insertAt, 0, moved);
  finalSiblings.forEach((item, index) => {
    updated.set(item.id, { ...item, sortOrder: index });
  });

  const result = nodes
    .filter((item) => item.id !== nodeId)
    .map((item) => updated.get(item.id) ?? item);
  result.push(updated.get(nodeId) ?? moved);
  return { ok: true, nodes: result };
}

export type ReorderResult =
  | { ok: true; nodes: NovelOutlineNode[] }
  | { ok: false; reason: "invalid-set" };

/** 重排同一父级下的兄弟节点；orderedIds 必须完整且无重复。 */
export function reorderOutlineSiblings(
  nodes: readonly NovelOutlineNode[],
  parentId: string | null,
  orderedIds: readonly string[],
): ReorderResult {
  const siblings = sortSiblings(nodes, parentId);
  if (orderedIds.length !== siblings.length) return { ok: false, reason: "invalid-set" };

  const siblingIds = new Set(siblings.map((node) => node.id));
  const orderedSet = new Set(orderedIds);
  if (orderedSet.size !== orderedIds.length || orderedIds.some((id) => !siblingIds.has(id))) {
    return { ok: false, reason: "invalid-set" };
  }

  const order = new Map(orderedIds.map((id, index) => [id, index]));
  return {
    ok: true,
    nodes: nodes.map((node) =>
      node.parentId === parentId
        ? { ...node, sortOrder: order.get(node.id) ?? node.sortOrder }
        : node,
    ),
  };
}

export type FieldErrors<T extends string> = Partial<Record<T, string>>;

export type StoryBriefValidation =
  | { ok: true; value: StoryBriefDraft }
  | { ok: false; errors: FieldErrors<keyof StoryBriefDraft> };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function normalizeList(values: readonly string[], maxItems: number, maxItemLength: number) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
    .slice(0, maxItems)
    .map((value) => value.slice(0, maxItemLength));
}

/** 校验并归一化 Story Brief 草稿；保存前调用。 */
export function validateStoryBriefDraft(draft: StoryBriefDraft): StoryBriefValidation {
  const errors: FieldErrors<keyof StoryBriefDraft> = {};
  const title = draft.title.trim();
  if (!title) errors.title = "作品名不能为空";
  if (title.length > 200) errors.title = "作品名最多 200 字";

  if (!STORY_BRIEF_STATUSES.includes(draft.status)) {
    errors.status = "企划状态不合法";
  }

  const synopsis = draft.synopsis.trim();
  if (synopsis.length > 100_000) errors.synopsis = "梗概最多 100000 字";
  if (draft.premise.trim().length > 1_000) errors.premise = "一句话创意最多 1000 字";
  if (draft.logline.trim().length > 1_000) errors.logline = "Logline 最多 1000 字";
  if (draft.theme.trim().length > 1_000) errors.theme = "主题最多 1000 字";
  if (draft.audience.trim().length > 200) errors.audience = "目标读者最多 200 字";
  if (draft.tone.trim().length > 200) errors.tone = "基调最多 200 字";
  if (draft.povStrategy.trim().length > 200) errors.povStrategy = "视角策略最多 200 字";
  if (draft.tense.trim().length > 200) errors.tense = "叙事时态最多 200 字";
  if (draft.plannedDeadline !== null && !isValidDate(draft.plannedDeadline)) {
    errors.plannedDeadline = "计划完成日期需为 YYYY-MM-DD";
  }
  if (draft.genre.length > 20) errors.genre = "题材最多 20 项";
  if (draft.constraints.length > 50) errors.constraints = "创作约束最多 50 项";

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      title,
      genre: normalizeList(draft.genre, 20, 50),
      audience: draft.audience.trim(),
      premise: draft.premise.trim(),
      logline: draft.logline.trim(),
      theme: draft.theme.trim(),
      synopsis,
      tone: draft.tone.trim(),
      povStrategy: draft.povStrategy.trim(),
      tense: draft.tense.trim(),
      plannedDeadline: draft.plannedDeadline,
      constraints: normalizeList(draft.constraints, 50, 200),
      status: draft.status,
    },
  };
}

export type OutlineNodeValidation =
  | { ok: true; value: OutlineNodeDraft }
  | { ok: false; errors: FieldErrors<keyof OutlineNodeDraft> };

const MAX_SORT_ORDER = 1_000_000;

export type PlotlineValidation =
  | { ok: true; value: PlotlineDraft }
  | { ok: false; errors: FieldErrors<keyof PlotlineDraft> };

/** 校验并归一化剧情线草稿；关联节点的合法性由后端再次校验。 */
export function validatePlotlineDraft(draft: PlotlineDraft): PlotlineValidation {
  const errors: FieldErrors<keyof PlotlineDraft> = {};
  const name = draft.name.trim();
  if (!name) errors.name = "剧情线名称不能为空";
  if (Array.from(name).length > 200) errors.name = "剧情线名称最多 200 字";
  if (Array.from((draft.coreQuestion ?? "").trim()).length > 2_000) {
    errors.coreQuestion = "核心问题最多 2000 字";
  }
  if (Array.from((draft.summary ?? "").trim()).length > 20_000) {
    errors.summary = "剧情线摘要最多 20000 字";
  }
  if (!PLOTLINE_KINDS.includes(draft.kind)) errors.kind = "剧情线类型不合法";
  if (!PLOTLINE_STATUSES.includes(draft.status)) errors.status = "剧情线状态不合法";
  if (
    !Number.isInteger(draft.sortOrder) ||
    draft.sortOrder < 0 ||
    draft.sortOrder > MAX_SORT_ORDER
  ) {
    errors.sortOrder = "排序号需为 0..1000000 的整数";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      kind: draft.kind,
      coreQuestion: (draft.coreQuestion ?? "").trim(),
      summary: (draft.summary ?? "").trim(),
      status: draft.status,
      sortOrder: draft.sortOrder,
    },
  };
}

/** 校验并归一化 Outline 节点草稿；循环校验由 `moveOutlineNode` 负责。 */
export function validateOutlineNodeDraft(
  draft: OutlineNodeDraft,
  nodeId?: string,
): OutlineNodeValidation {
  const errors: FieldErrors<keyof OutlineNodeDraft> = {};
  const title = draft.title.trim();
  if (!title) errors.title = "标题不能为空";
  if (Array.from(title).length > 200) errors.title = "标题最多 200 字";
  if (Array.from(draft.summary.trim()).length > 20_000) errors.summary = "摘要最多 20000 字";

  if (!OUTLINE_NODE_KINDS.includes(draft.nodeKind)) {
    errors.nodeKind = "节点类型不合法";
  }
  if (!OUTLINE_NODE_STATUSES.includes(draft.status)) {
    errors.status = "节点状态不合法";
  }
  if (
    !Number.isInteger(draft.sortOrder) ||
    draft.sortOrder < 0 ||
    draft.sortOrder > MAX_SORT_ORDER
  ) {
    errors.sortOrder = "排序号需为 0..1000000 的整数";
  }
  if (draft.parentId !== null && nodeId !== undefined && draft.parentId === nodeId) {
    errors.parentId = "节点不能以自身为父级";
  }
  if (draft.targetChapterId !== null && draft.targetChapterId.trim() === "") {
    errors.targetChapterId = "目标章节 ID 不能为空串";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      parentId: draft.parentId,
      nodeKind: draft.nodeKind,
      title,
      summary: draft.summary.trim(),
      status: draft.status,
      targetChapterId: draft.targetChapterId,
      sortOrder: draft.sortOrder,
    },
  };
}
