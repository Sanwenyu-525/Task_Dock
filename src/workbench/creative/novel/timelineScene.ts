//! 小说 Phase 2 纯领域逻辑：时间线事件 / 事件关系 / 叙事呈现 / 场景规划。
//!
//! 这里只做类型、标签、前端即时校验和分组排序；项目归属、锚点链、关系环、
//! 跨项目章节等硬约束仍由 Rust v103 命令事务校验。前端不得用本文件的校验结果
//! 代替后端拒绝，也不得把叙事顺序写进故事时间字段。

import type { NovelPlotline, NovelOutlineNode } from "./storyPlanning";

export const TIME_KINDS = ["absolute", "relative", "interval", "unknown"] as const;
export type TimeKind = (typeof TIME_KINDS)[number];

export const TIME_PRECISIONS = [
  "instant",
  "minute",
  "hour",
  "day",
  "month",
  "year",
  "era",
  "unknown",
] as const;
export type TimePrecision = (typeof TIME_PRECISIONS)[number];

export const EVENT_STATUSES = ["planned", "confirmed", "disputed", "cancelled"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const RELATION_TYPES = [
  "before",
  "after",
  "overlaps",
  "starts_with",
  "ends_with",
  "causes",
  "caused_by",
  "depends_on",
  "same_period",
] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const PRESENTATION_MODES = [
  "present",
  "flashback",
  "foreshadow",
  "report",
  "dream",
  "retelling",
] as const;
export type PresentationMode = (typeof PRESENTATION_MODES)[number];

export const DISCLOSURE_LEVELS = ["hint", "partial", "full"] as const;
export type DisclosureLevel = (typeof DISCLOSURE_LEVELS)[number];

export const SCENE_STATUSES = ["planned", "drafting", "written", "revised", "cut"] as const;
export type SceneStatus = (typeof SCENE_STATUSES)[number];

export const EVENT_LINK_ENTITY_TYPES = [
  "character",
  "worldview",
  "plotline",
  "outline_node",
] as const;
export type EventLinkEntityType = (typeof EVENT_LINK_ENTITY_TYPES)[number];

export const SCENE_LINK_ENTITY_TYPES = [
  "character",
  "plotline",
  "outline_node",
  "timeline_event",
] as const;
export type SceneLinkEntityType = (typeof SCENE_LINK_ENTITY_TYPES)[number];

export const TIME_KIND_LABELS: Record<TimeKind, string> = {
  absolute: "绝对时间",
  relative: "相对时间",
  interval: "时间区间",
  unknown: "时间未知",
};

export const TIME_PRECISION_LABELS: Record<TimePrecision, string> = {
  instant: "时刻",
  minute: "分钟",
  hour: "小时",
  day: "日",
  month: "月",
  year: "年",
  era: "纪元",
  unknown: "未指定精度",
};

export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  planned: "计划",
  confirmed: "已确认",
  disputed: "存疑",
  cancelled: "已取消",
};

export const RELATION_TYPE_LABELS: Record<RelationType, string> = {
  before: "早于",
  after: "晚于",
  overlaps: "时间重叠",
  starts_with: "同时开始",
  ends_with: "同时结束",
  causes: "导致",
  caused_by: "由…导致",
  depends_on: "依赖",
  same_period: "同一时期",
};

export const PRESENTATION_MODE_LABELS: Record<PresentationMode, string> = {
  present: "顺叙",
  flashback: "回忆",
  foreshadow: "伏笔",
  report: "转述",
  dream: "梦境",
  retelling: "复述",
};

export const DISCLOSURE_LEVEL_LABELS: Record<DisclosureLevel, string> = {
  hint: "暗示",
  partial: "部分披露",
  full: "完整披露",
};

export const SCENE_STATUS_LABELS: Record<SceneStatus, string> = {
  planned: "计划",
  drafting: "起草中",
  written: "已写",
  revised: "已修订",
  cut: "已删除",
};

export const EVENT_LINK_ENTITY_LABELS: Record<EventLinkEntityType, string> = {
  character: "人物",
  worldview: "世界观",
  plotline: "剧情线",
  outline_node: "大纲节点",
};

export const SCENE_LINK_ENTITY_LABELS: Record<SceneLinkEntityType, string> = {
  character: "人物",
  plotline: "剧情线",
  outline_node: "大纲节点",
  timeline_event: "时间事件",
};

export interface NovelTimelineEvent {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  timeKind: TimeKind;
  startValue: string;
  endValue: string;
  timePrecision: TimePrecision;
  calendarRef: string;
  relativeAnchorEventId: string | null;
  relativeOffset: string;
  locationId: string | null;
  status: EventStatus;
  createdAt: string;
  updatedAt: string;
}

export interface TimelineEventDraft {
  title: string;
  summary: string;
  timeKind: TimeKind;
  startValue: string;
  endValue: string;
  timePrecision: TimePrecision;
  calendarRef: string;
  relativeAnchorEventId: string | null;
  relativeOffset: string;
  locationId: string | null;
  status: EventStatus;
}

export interface NovelTimelineRelation {
  id: string;
  projectId: string;
  fromEventId: string;
  toEventId: string;
  relationType: RelationType;
  hardConstraint: boolean;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface TimelineRelationDraft {
  fromEventId: string;
  toEventId: string;
  relationType: RelationType;
  hardConstraint: boolean;
  note: string;
}

export interface NovelEventLink {
  id: string;
  projectId: string;
  eventId: string;
  entityType: EventLinkEntityType;
  entityId: string;
  role: string;
  note: string;
  createdAt: string;
}

export interface EventLinkDraft {
  entityType: EventLinkEntityType;
  entityId: string;
  role: string;
  note: string;
}

export interface NovelEventPresentation {
  id: string;
  projectId: string;
  eventId: string;
  chapterId: string;
  sceneId: string | null;
  presentationOrder: number;
  presentationMode: PresentationMode;
  disclosureLevel: DisclosureLevel;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface EventPresentationDraft {
  eventId: string;
  chapterId: string;
  sceneId: string | null;
  presentationOrder: number;
  presentationMode: PresentationMode;
  disclosureLevel: DisclosureLevel;
  note: string;
}

export interface NovelTimelineSnapshot {
  events: NovelTimelineEvent[];
  relations: NovelTimelineRelation[];
  presentations: NovelEventPresentation[];
  eventLinks: NovelEventLink[];
}

export interface NovelScenePlan {
  id: string;
  projectId: string;
  chapterId: string;
  title: string;
  summary: string;
  sortOrder: number;
  sceneGoal: string;
  conflict: string;
  outcome: string;
  povCharacterId: string | null;
  locationId: string | null;
  storyTimeRef: string;
  targetWordCount: number;
  emotionalStart: string;
  emotionalEnd: string;
  status: SceneStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ScenePlanDraft {
  chapterId: string;
  title: string;
  summary: string;
  sortOrder: number;
  sceneGoal: string;
  conflict: string;
  outcome: string;
  povCharacterId: string | null;
  locationId: string | null;
  storyTimeRef: string;
  targetWordCount: number;
  emotionalStart: string;
  emotionalEnd: string;
  status: SceneStatus;
}

export interface NovelSceneLink {
  id: string;
  projectId: string;
  sceneId: string;
  entityType: SceneLinkEntityType;
  entityId: string;
  role: string;
  note: string;
  createdAt: string;
}

export interface SceneLinkDraft {
  entityType: SceneLinkEntityType;
  entityId: string;
  role: string;
  note: string;
}

export interface NovelScenePlanningSnapshot {
  scenes: NovelScenePlan[];
  links: NovelSceneLink[];
}

export type TimelineFieldErrors = Partial<
  Record<
    | "title"
    | "startValue"
    | "endValue"
    | "relativeAnchor"
    | "relativeOffset"
    | "location"
    | "chapter"
    | "presentationOrder"
    | "fromEvent"
    | "toEvent",
    string
  >
>;

export const EMPTY_EVENT_DRAFT: TimelineEventDraft = {
  title: "",
  summary: "",
  timeKind: "unknown",
  startValue: "",
  endValue: "",
  timePrecision: "unknown",
  calendarRef: "",
  relativeAnchorEventId: null,
  relativeOffset: "",
  locationId: null,
  status: "planned",
};

export function emptyEventDraft(): TimelineEventDraft {
  return { ...EMPTY_EVENT_DRAFT };
}

export function emptySceneDraft(chapterId: string, sortOrder = 0): ScenePlanDraft {
  return {
    chapterId,
    title: "",
    summary: "",
    sortOrder,
    sceneGoal: "",
    conflict: "",
    outcome: "",
    povCharacterId: null,
    locationId: null,
    storyTimeRef: "",
    targetWordCount: 0,
    emotionalStart: "",
    emotionalEnd: "",
    status: "planned",
  };
}

export function eventDraftFrom(event: NovelTimelineEvent): TimelineEventDraft {
  return {
    title: event.title,
    summary: event.summary,
    timeKind: event.timeKind,
    startValue: event.startValue,
    endValue: event.endValue,
    timePrecision: event.timePrecision,
    calendarRef: event.calendarRef,
    relativeAnchorEventId: event.relativeAnchorEventId,
    relativeOffset: event.relativeOffset,
    locationId: event.locationId,
    status: event.status,
  };
}

export function sceneDraftFrom(scene: NovelScenePlan): ScenePlanDraft {
  return {
    chapterId: scene.chapterId,
    title: scene.title,
    summary: scene.summary,
    sortOrder: scene.sortOrder,
    sceneGoal: scene.sceneGoal,
    conflict: scene.conflict,
    outcome: scene.outcome,
    povCharacterId: scene.povCharacterId,
    locationId: scene.locationId,
    storyTimeRef: scene.storyTimeRef,
    targetWordCount: scene.targetWordCount,
    emotionalStart: scene.emotionalStart,
    emotionalEnd: scene.emotionalEnd,
    status: scene.status,
  };
}

/** 即时校验：只拦截明显空值/组合矛盾；关系环、项目归属由后端判定。 */
export function validateTimelineEventDraft(
  draft: TimelineEventDraft,
  allEvents: NovelTimelineEvent[],
): TimelineFieldErrors {
  const errors: TimelineFieldErrors = {};
  if (!draft.title.trim()) errors.title = "事件标题不能为空";
  if (draft.timeKind === "absolute") {
    if (!draft.startValue.trim()) {
      errors.startValue = "绝对时间必须填写起始时间";
    } else if (draft.timePrecision === "unknown") {
      errors.startValue = "请选择有效的时间精度";
    }
  }
  if (draft.timeKind === "interval") {
    if (!draft.startValue.trim()) errors.startValue = "区间时间必须填写开始";
    if (!draft.endValue.trim()) errors.endValue = "区间时间必须填写结束";
  }
  if (draft.timeKind === "relative") {
    if (!draft.relativeAnchorEventId) {
      errors.relativeAnchor = "相对时间必须选择锚点事件";
    } else if (!allEvents.some((event) => event.id === draft.relativeAnchorEventId)) {
      errors.relativeAnchor = "锚点事件不在当前项目";
    }
    if (!draft.relativeOffset.trim()) {
      errors.relativeOffset = "请填写相对偏移（如「三天后」）";
    } else if (draft.timePrecision === "unknown") {
      errors.relativeOffset = "请选择有效的时间精度";
    }
  }
  if (draft.timeKind === "unknown") {
    if (
      draft.startValue.trim() ||
      draft.endValue.trim() ||
      draft.relativeAnchorEventId ||
      draft.relativeOffset.trim()
    ) {
      errors.startValue = "未知时间不应填写时间值、锚点或偏移";
    }
  }
  return errors;
}

export function validateTimelineRelationDraft(draft: TimelineRelationDraft): TimelineFieldErrors {
  const errors: TimelineFieldErrors = {};
  if (!draft.fromEventId) errors.fromEvent = "请选择关系起点事件";
  if (!draft.toEventId) errors.toEvent = "请选择关系终点事件";
  if (draft.fromEventId && draft.fromEventId === draft.toEventId) {
    errors.toEvent = "事件不能与自己建立关系";
  }
  return errors;
}

export function validatePresentationDraft(draft: EventPresentationDraft): TimelineFieldErrors {
  const errors: TimelineFieldErrors = {};
  if (!draft.chapterId) errors.chapter = "请选择呈现章节";
  if (!Number.isInteger(draft.presentationOrder) || draft.presentationOrder < 0) {
    errors.presentationOrder = "叙事顺序必须是非负整数";
  }
  return errors;
}

export function validateSceneDraft(draft: ScenePlanDraft): TimelineFieldErrors {
  const errors: TimelineFieldErrors = {};
  if (!draft.chapterId) errors.chapter = "请选择章节";
  if (!draft.title.trim()) errors.title = "场景标题不能为空";
  if (!Number.isInteger(draft.sortOrder) || draft.sortOrder < 0) {
    errors.presentationOrder = "场景排序必须是非负整数";
  }
  if (
    !Number.isInteger(draft.targetWordCount) ||
    draft.targetWordCount < 0 ||
    draft.targetWordCount > 100_000
  ) {
    errors.presentationOrder = "预计字数必须在 0 到 100000 之间";
  }
  return errors;
}

/** 时间标签：不精确/未知时间只描述语义，不伪造日期刻度。 */
export function eventTimeLabel(
  event: NovelTimelineEvent,
  anchorTitle?: string | null,
): string {
  const precision =
    event.timePrecision === "unknown" ? "" : ` · ${TIME_PRECISION_LABELS[event.timePrecision]}`;
  switch (event.timeKind) {
    case "absolute":
      return `${event.startValue}${precision}`;
    case "interval":
      return `${event.startValue} → ${event.endValue}${precision}`;
    case "relative":
      return `${event.relativeOffset || "未填写偏移"}${
        anchorTitle ? ` · 相对「${anchorTitle}」` : " · 锚点缺失"
      }${precision}`;
    default:
      return "时间未知";
  }
}

export interface TimelineGroup {
  kind: TimeKind;
  label: string;
  events: NovelTimelineEvent[];
}

/** 按时间类型分组，避免把「某年春季/战争初期/未知」强塞进精确日期轴。 */
export function groupTimelineEvents(events: NovelTimelineEvent[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  for (const kind of TIME_KINDS) {
    const items = events.filter((event) => event.timeKind === kind);
    if (items.length === 0) continue;
    items.sort((a, b) => {
      if (kind === "absolute" || kind === "interval") {
        // 故事时间值是自由文本（「第一年冬」「战争初期」），只做稳定字面排序，
        // 不用本地化拼音/日期解析伪造真实时间轴。
        if (a.startValue !== b.startValue) {
          return a.startValue < b.startValue ? -1 : 1;
        }
        return a.createdAt.localeCompare(b.createdAt);
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    groups.push({ kind, label: TIME_KIND_LABELS[kind], events: items });
  }
  return groups;
}

export function sortScenesForChapter(scenes: NovelScenePlan[], chapterId: string): NovelScenePlan[] {
  return scenes
    .filter((scene) => scene.chapterId === chapterId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
}

export function sceneChapterScenes(
  snapshot: NovelScenePlanningSnapshot,
  chapterId: string,
): NovelScenePlan[] {
  return sortScenesForChapter(snapshot.scenes, chapterId);
}

/** 当前事件相对锚点链上的祖先集合，用于详情里提示「锚点还依赖谁」。 */
export function anchorChain(
  eventId: string,
  events: NovelTimelineEvent[],
): NovelTimelineEvent[] {
  const byId = new Map(events.map((event) => [event.id, event]));
  const chain: NovelTimelineEvent[] = [];
  const seen = new Set<string>([eventId]);
  let cursor = byId.get(eventId)?.relativeAnchorEventId ?? null;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const event = byId.get(cursor);
    if (!event) break;
    chain.push(event);
    cursor = event.relativeAnchorEventId;
  }
  return chain;
}

/** 生成可读的关联对象标签；找不到时保留 ID 并明确提示缺失。 */
export function entityLabel(
  entityType: EventLinkEntityType | SceneLinkEntityType,
  entityId: string,
  context: {
    characters: Array<{ id: string; name: string }>;
    locations: Array<{ id: string; name: string }>;
    worldviews: Array<{ id: string; name: string; kind: string }>;
    plotlines: NovelPlotline[];
    outlineNodes: NovelOutlineNode[];
    events: NovelTimelineEvent[];
  },
): string {
  if (entityType === "character") {
    return context.characters.find((item) => item.id === entityId)?.name ?? `人物 ${entityId.slice(0, 8)}`;
  }
  if (entityType === "worldview") {
    return (
      context.worldviews.find((item) => item.id === entityId)?.name ??
      `世界观条目 ${entityId.slice(0, 8)}`
    );
  }
  if (entityType === "plotline") {
    return (
      context.plotlines.find((item) => item.id === entityId)?.name ??
      `剧情线 ${entityId.slice(0, 8)}`
    );
  }
  if (entityType === "outline_node") {
    return (
      context.outlineNodes.find((item) => item.id === entityId)?.title ??
      `大纲节点 ${entityId.slice(0, 8)}`
    );
  }
  return (
    context.events.find((item) => item.id === entityId)?.title ??
    `时间事件 ${entityId.slice(0, 8)}`
  );
}
