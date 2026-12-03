//! 时间线即时校验：前端仅提示，归属与图约束仍由同事务后端强制执行。
import type { TimelineEventDraft, NovelTimelineEvent, TimelineFieldErrors, TimelineRelationDraft, EventPresentationDraft } from "./timelineScene";

/** 即时校验：只拦截明显空值/组合矛盾；关系环、项目归属由后端判定。 */
export function validateTimelineEventDraft(
  draft: TimelineEventDraft,
  allEvents: NovelTimelineEvent[],
): TimelineFieldErrors {
  const errors: TimelineFieldErrors = {};
  if (!draft.title.trim()) errors.title = "事件标题不能为空";
  if (Array.from(draft.title.trim()).length > 160) errors.title = "事件标题最多160字";
  if (Array.from(draft.summary.trim()).length > 4000) errors.summary = "事件简介最多4000字";
  if (Array.from(draft.startValue.trim()).length > 160) errors.startValue = "起始时间最多160字";
  if (Array.from(draft.endValue.trim()).length > 160) errors.endValue = "结束时间最多160字";
  if (Array.from(draft.relativeOffset.trim()).length > 160) errors.relativeOffset = "相对偏移最多160字";
  if (Array.from(draft.calendarRef.trim()).length > 120) errors.calendarRef = "历法最多120字";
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
  if (Array.from(draft.note.trim()).length > 1000) errors.note = "备注最多1000字";
  return errors;
}

export function validatePresentationDraft(draft: EventPresentationDraft): TimelineFieldErrors {
  const errors: TimelineFieldErrors = {};
  if (!draft.chapterId) errors.chapter = "请选择呈现章节";
  if (!Number.isInteger(draft.presentationOrder) || draft.presentationOrder < 0 || draft.presentationOrder > 1_000_000) {
    errors.presentationOrder = "叙事顺序必须是0到1000000之间的整数";
  }
  if (Array.from(draft.note.trim()).length > 1000) errors.note = "备注最多1000字";
  return errors;
}
