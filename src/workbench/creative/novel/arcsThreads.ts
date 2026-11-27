//! 小说 Phase 3 纯领域逻辑：人物弧光 / 关系阶段 / Story Thread。
//!
//! 这里只做类型、标签、前端即时校验、筛选与分组；项目归属、目标存在性、
//! 角色→目标类型组合、每关系唯一当前阶段等硬约束由 Rust v106 事务校验。
//! 前端不得把「章节已有正文」推导成伏笔已回收，状态只能由作者显式保存。

import type { NovelChapterSummary, NovelCharacter, NovelCharacterRelation } from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import type { NovelScenePlan, NovelTimelineEvent } from "./timelineScene";

export const ARC_STATUSES = ["planned", "in_progress", "completed", "reversed", "abandoned"] as const;
export type ArcStatus = (typeof ARC_STATUSES)[number];

export const ARC_NODE_KINDS = ["setup", "turn", "crisis", "choice", "resolution", "other"] as const;
export type ArcNodeKind = (typeof ARC_NODE_KINDS)[number];

export const STAGE_RELATION_TYPES = [
  "family",
  "friend",
  "enemy",
  "mentor",
  "lover",
  "colleague",
  "other",
] as const;
export type StageRelationType = (typeof STAGE_RELATION_TYPES)[number];

export const THREAD_KINDS = ["foreshadow", "clue", "mystery", "unresolved"] as const;
export type ThreadKind = (typeof THREAD_KINDS)[number];

export const THREAD_STATUSES = [
  "planned",
  "planted",
  "active",
  "partially_resolved",
  "resolved",
  "abandoned",
] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const THREAD_LINK_ROLES = [
  "setup",
  "expected_payoff",
  "actual_payoff",
  "related",
  "evidence",
] as const;
export type ThreadLinkRole = (typeof THREAD_LINK_ROLES)[number];

export const THREAD_TARGET_TYPES = [
  "chapter",
  "scene",
  "character",
  "plotline",
  "timeline_event",
] as const;
export type ThreadTargetType = (typeof THREAD_TARGET_TYPES)[number];

export const ARC_STATUS_LABELS: Record<ArcStatus, string> = {
  planned: "计划",
  in_progress: "进行中",
  completed: "已完成",
  reversed: "已反转",
  abandoned: "已放弃",
};

export const ARC_NODE_KIND_LABELS: Record<ArcNodeKind, string> = {
  setup: "起点",
  turn: "转折",
  crisis: "危机",
  choice: "抉择",
  resolution: "收束",
  other: "其他",
};

export const STAGE_RELATION_TYPE_LABELS: Record<StageRelationType, string> = {
  family: "家人",
  friend: "朋友",
  enemy: "敌对",
  mentor: "师承",
  lover: "恋人",
  colleague: "同僚",
  other: "其他",
};

export const THREAD_KIND_LABELS: Record<ThreadKind, string> = {
  foreshadow: "伏笔",
  clue: "线索",
  mystery: "悬念",
  unresolved: "未收束剧情",
};

export const THREAD_STATUS_LABELS: Record<ThreadStatus, string> = {
  planned: "计划",
  planted: "已埋设",
  active: "活跃",
  partially_resolved: "部分回收",
  resolved: "已回收",
  abandoned: "已放弃",
};

export const THREAD_LINK_ROLE_LABELS: Record<ThreadLinkRole, string> = {
  setup: "设置位置",
  expected_payoff: "预期回收",
  actual_payoff: "实际回收",
  related: "相关对象",
  evidence: "证据",
};

export const THREAD_TARGET_TYPE_LABELS: Record<ThreadTargetType, string> = {
  chapter: "章节",
  scene: "场景",
  character: "人物",
  plotline: "剧情线",
  timeline_event: "时间事件",
};

export const THREAD_WARNING_LABELS: Record<string, string> = {
  invalid_link: "关联目标缺失",
  resolved_without_actual: "已回收但没有实际位置",
  expected_position_reached: "预期位置已有正文",
};

export interface NovelCharacterArc {
  id: string;
  projectId: string;
  characterId: string;
  characterName: string;
  title: string;
  premise: string;
  initialBelief: string;
  initialGoal: string;
  innerFlaw: string;
  keyChallenge: string;
  finalState: string;
  status: ArcStatus;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface CharacterArcDraft {
  characterId: string;
  title: string;
  premise: string;
  initialBelief: string;
  initialGoal: string;
  innerFlaw: string;
  keyChallenge: string;
  finalState: string;
  status: ArcStatus;
  sortOrder: number;
}

export interface NovelCharacterArcNode {
  id: string;
  projectId: string;
  arcId: string;
  title: string;
  nodeKind: ArcNodeKind;
  description: string;
  chapterId: string | null;
  sceneId: string | null;
  timelineEventId: string | null;
  outlineNodeId: string | null;
  chapterTitle: string;
  sceneTitle: string;
  timelineEventTitle: string;
  outlineNodeTitle: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface CharacterArcNodeDraft {
  title: string;
  nodeKind: ArcNodeKind;
  description: string;
  chapterId: string | null;
  sceneId: string | null;
  timelineEventId: string | null;
  outlineNodeId: string | null;
  sortOrder: number;
}

export interface NovelRelationStage {
  id: string;
  projectId: string;
  relationId: string;
  fromName: string;
  toName: string;
  label: string;
  relationType: StageRelationType;
  changeReason: string;
  chapterId: string | null;
  sceneId: string | null;
  startEventId: string | null;
  endEventId: string | null;
  chapterTitle: string;
  sceneTitle: string;
  startEventTitle: string;
  endEventTitle: string;
  effectiveFrom: string;
  effectiveTo: string;
  isCurrent: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface RelationStageDraft {
  label: string;
  relationType: StageRelationType;
  changeReason: string;
  chapterId: string | null;
  sceneId: string | null;
  startEventId: string | null;
  endEventId: string | null;
  effectiveFrom: string;
  effectiveTo: string;
  isCurrent: boolean;
  sortOrder: number;
}

export interface NovelCharacterArcSnapshot {
  arcs: NovelCharacterArc[];
  nodes: NovelCharacterArcNode[];
  relationStages: NovelRelationStage[];
}

export interface NovelStoryThread {
  id: string;
  projectId: string;
  threadKind: ThreadKind;
  title: string;
  description: string;
  status: ThreadStatus;
  importance: number;
  expectedPayoff: string;
  actualPayoff: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoryThreadDraft {
  threadKind: ThreadKind;
  title: string;
  description: string;
  status: ThreadStatus;
  importance: number;
  expectedPayoff: string;
  actualPayoff: string;
  statusReason: string;
}

export interface NovelStoryThreadLink {
  id: string;
  projectId: string;
  threadId: string;
  role: ThreadLinkRole;
  targetType: ThreadTargetType;
  targetId: string;
  targetName: string;
  invalid: boolean;
  note: string;
  createdAt: string;
}

export interface StoryThreadLinkDraft {
  role: ThreadLinkRole;
  targetType: ThreadTargetType;
  targetId: string;
  note: string;
}

export interface NovelStoryThreadStatusEntry {
  id: string;
  projectId: string;
  threadId: string;
  fromStatus: string;
  toStatus: string;
  reason: string;
  chapterId: string | null;
  sceneId: string | null;
  timelineEventId: string | null;
  chapterTitle: string;
  sceneTitle: string;
  timelineEventTitle: string;
  changedAt: string;
}

export interface NovelStoryThreadWarning {
  threadId: string;
  kind: string;
  message: string;
  linkId: string | null;
}

export interface NovelStoryThreadSnapshot {
  threads: NovelStoryThread[];
  links: NovelStoryThreadLink[];
  statusHistory: NovelStoryThreadStatusEntry[];
  warnings: NovelStoryThreadWarning[];
}

export interface ArcFieldErrors {
  characterId?: string;
  title?: string;
  nodeTitle?: string;
  label?: string;
  effectiveRange?: string;
  threadTitle?: string;
  statusReason?: string;
}

export const EMPTY_ARC_DRAFT: CharacterArcDraft = {
  characterId: "",
  title: "",
  premise: "",
  initialBelief: "",
  initialGoal: "",
  innerFlaw: "",
  keyChallenge: "",
  finalState: "",
  status: "planned",
  sortOrder: 0,
};

export function arcDraftFrom(arc: NovelCharacterArc): CharacterArcDraft {
  return {
    characterId: arc.characterId,
    title: arc.title,
    premise: arc.premise,
    initialBelief: arc.initialBelief,
    initialGoal: arc.initialGoal,
    innerFlaw: arc.innerFlaw,
    keyChallenge: arc.keyChallenge,
    finalState: arc.finalState,
    status: arc.status,
    sortOrder: arc.sortOrder,
  };
}

export function emptyArcDraft(characterId: string, sortOrder = 0): CharacterArcDraft {
  return { ...EMPTY_ARC_DRAFT, characterId, sortOrder };
}

export function emptyArcNodeDraft(sortOrder = 0): CharacterArcNodeDraft {
  return {
    title: "",
    nodeKind: "turn",
    description: "",
    chapterId: null,
    sceneId: null,
    timelineEventId: null,
    outlineNodeId: null,
    sortOrder,
  };
}

export function arcNodeDraftFrom(node: NovelCharacterArcNode): CharacterArcNodeDraft {
  return {
    title: node.title,
    nodeKind: node.nodeKind,
    description: node.description,
    chapterId: node.chapterId,
    sceneId: node.sceneId,
    timelineEventId: node.timelineEventId,
    outlineNodeId: node.outlineNodeId,
    sortOrder: node.sortOrder,
  };
}

export function emptyStageDraft(sortOrder = 0): RelationStageDraft {
  return {
    label: "",
    relationType: "friend",
    changeReason: "",
    chapterId: null,
    sceneId: null,
    startEventId: null,
    endEventId: null,
    effectiveFrom: "",
    effectiveTo: "",
    isCurrent: false,
    sortOrder,
  };
}

export function stageDraftFrom(stage: NovelRelationStage): RelationStageDraft {
  return {
    label: stage.label,
    relationType: stage.relationType,
    changeReason: stage.changeReason,
    chapterId: stage.chapterId,
    sceneId: stage.sceneId,
    startEventId: stage.startEventId,
    endEventId: stage.endEventId,
    effectiveFrom: stage.effectiveFrom,
    effectiveTo: stage.effectiveTo,
    isCurrent: stage.isCurrent,
    sortOrder: stage.sortOrder,
  };
}

export function emptyThreadDraft(): StoryThreadDraft {
  return {
    threadKind: "foreshadow",
    title: "",
    description: "",
    status: "planned",
    importance: 3,
    expectedPayoff: "",
    actualPayoff: "",
    statusReason: "",
  };
}

export function threadDraftFrom(thread: NovelStoryThread): StoryThreadDraft {
  return {
    threadKind: thread.threadKind,
    title: thread.title,
    description: thread.description,
    status: thread.status,
    importance: thread.importance,
    expectedPayoff: thread.expectedPayoff,
    actualPayoff: thread.actualPayoff,
    statusReason: "",
  };
}

export function validateArcDraft(draft: CharacterArcDraft): ArcFieldErrors {
  const errors: ArcFieldErrors = {};
  if (!draft.characterId) errors.characterId = "请选择弧光所属人物";
  if (!draft.title.trim()) errors.title = "弧光名称不能为空";
  if (!Number.isInteger(draft.sortOrder) || draft.sortOrder < 0) {
    errors.title = "弧光顺序必须是非负整数";
  }
  return errors;
}

export function validateArcNodeDraft(draft: CharacterArcNodeDraft): ArcFieldErrors {
  const errors: ArcFieldErrors = {};
  if (!draft.title.trim()) errors.nodeTitle = "节点标题不能为空";
  if (!Number.isInteger(draft.sortOrder) || draft.sortOrder < 0) {
    errors.nodeTitle = "节点顺序必须是非负整数";
  }
  return errors;
}

export function validateStageDraft(draft: RelationStageDraft): ArcFieldErrors {
  const errors: ArcFieldErrors = {};
  if (!draft.label.trim()) errors.label = "阶段名称不能为空";
  if (!Number.isInteger(draft.sortOrder) || draft.sortOrder < 0) {
    errors.label = "阶段顺序必须是非负整数";
  }
  if (draft.effectiveFrom.trim() && draft.effectiveTo.trim()) {
    // 自由文本时间不解析成日期，只要求两端不能完全一致（方向由 sortOrder 决定）。
    if (draft.effectiveFrom.trim() === draft.effectiveTo.trim()) {
      errors.effectiveRange = "有效起点与终点不能完全相同";
    }
  }
  return errors;
}

export function validateThreadDraft(draft: StoryThreadDraft): ArcFieldErrors {
  const errors: ArcFieldErrors = {};
  if (!draft.title.trim()) errors.threadTitle = "条目标题不能为空";
  if (!Number.isInteger(draft.importance) || draft.importance < 1 || draft.importance > 5) {
    errors.threadTitle = "重要度必须是 1 到 5";
  }
  if (draft.statusReason.trim().length > 500) {
    errors.statusReason = "状态说明不能超过 500 个字符";
  }
  return errors;
}

/** 角色允许的目标类型：设置/预期/实际回收只指向章节或场景。 */
export function threadTargetTypesForRole(role: ThreadLinkRole): ThreadTargetType[] {
  if (role === "setup" || role === "expected_payoff" || role === "actual_payoff") {
    return ["chapter", "scene"];
  }
  if (role === "related") return ["character", "plotline", "timeline_event"];
  return ["chapter", "scene", "timeline_event"];
}

export function filterStoryThreads(
  threads: NovelStoryThread[],
  kind: ThreadKind | "all",
  status: ThreadStatus | "all",
  query: string,
): NovelStoryThread[] {
  const needle = query.trim().toLowerCase();
  return threads.filter((thread) => {
    if (kind !== "all" && thread.threadKind !== kind) return false;
    if (status !== "all" && thread.status !== status) return false;
    if (!needle) return true;
    return `${thread.title} ${thread.description} ${thread.expectedPayoff}`
      .toLowerCase()
      .includes(needle);
  });
}

export function warningsForThread(
  warnings: NovelStoryThreadWarning[],
  threadId: string,
): NovelStoryThreadWarning[] {
  return warnings.filter((warning) => warning.threadId === threadId);
}

export function statusHistoryForThread(
  history: NovelStoryThreadStatusEntry[],
  threadId: string,
): NovelStoryThreadStatusEntry[] {
  return history
    .filter((entry) => entry.threadId === threadId)
    .sort((a, b) => b.changedAt.localeCompare(a.changedAt));
}

/** 由已加载对象解析目标名称；后端返回 targetName 时优先使用后端结果。 */
export function resolveThreadTargetLabel(
  link: StoryThreadLinkDraft & { targetName?: string },
  context: {
    chapters: NovelChapterSummary[];
    scenes: NovelScenePlan[];
    characters: NovelCharacter[];
    plotlines: NovelPlotline[];
    events: NovelTimelineEvent[];
  },
): string {
  if (link.targetName) return link.targetName;
  if (link.targetType === "chapter") {
    return context.chapters.find((item) => item.id === link.targetId)?.title ?? `章节 ${link.targetId.slice(0, 8)}`;
  }
  if (link.targetType === "scene") {
    return context.scenes.find((item) => item.id === link.targetId)?.title ?? `场景 ${link.targetId.slice(0, 8)}`;
  }
  if (link.targetType === "character") {
    return context.characters.find((item) => item.id === link.targetId)?.name ?? `人物 ${link.targetId.slice(0, 8)}`;
  }
  if (link.targetType === "plotline") {
    return context.plotlines.find((item) => item.id === link.targetId)?.name ?? `剧情线 ${link.targetId.slice(0, 8)}`;
  }
  return context.events.find((item) => item.id === link.targetId)?.title ?? `时间事件 ${link.targetId.slice(0, 8)}`;
}

export function relationLabel(relation: NovelCharacterRelation): string {
  return `${relation.fromName} → ${relation.toName}`;
}

export function outlineNodeLabels(nodes: NovelOutlineNode[]): Array<{ id: string; name: string }> {
  return nodes.map((node) => ({ id: node.id, name: node.title }));
}
