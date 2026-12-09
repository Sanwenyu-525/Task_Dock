import { SCENE_STATUSES, type ScenePlanDraft, type TimelineFieldErrors } from "./timelineScene";
export function validateSceneDraft(draft: ScenePlanDraft): TimelineFieldErrors {
  const errors: TimelineFieldErrors = {};
  if (!draft.chapterId.trim()) errors.chapter = "请选择章节";
  if (!draft.title.trim()) errors.title = "场景标题不能为空";
  if (Array.from(draft.title.trim()).length > 160) errors.title = "场景标题最多 160 字符";
  if (Array.from(draft.summary.trim()).length > 4000) errors.summary = "场景摘要最多 4000 字符";
  if (Array.from(draft.preconditions.trim()).length > 2000) errors.preconditions = "前置条件最多 2000 字符";
  for (const [label, text, limit] of [
    ["场景目的", draft.sceneGoal, 2000], ["冲突", draft.conflict, 2000], ["结果", draft.outcome, 2000],
    ["故事时间说明", draft.storyTimeRef, 160], ["起始情绪", draft.emotionalStart, 160], ["结束情绪", draft.emotionalEnd, 160],
  ] as const) {
    if (Array.from(text.trim()).length > limit) errors.note = `${label}最多 ${limit} 字符`;
  }
  if (!Number.isInteger(draft.sortOrder) || draft.sortOrder < 0 || draft.sortOrder > 1_000_000) errors.presentationOrder = "场景排序必须在 0 到 1000000 之间";
  if (!Number.isInteger(draft.targetWordCount) || draft.targetWordCount < 0 || draft.targetWordCount > 100_000) errors.presentationOrder = "预计字数必须在 0 到 100000 之间";
  if (!SCENE_STATUSES.includes(draft.status)) errors.note = "场景状态无效";
  return errors;
}
