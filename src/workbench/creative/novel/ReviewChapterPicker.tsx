import { useMemo } from "react";
export { NovelChapterPicker as ReviewChapterPicker } from "./NovelChapterPicker";
import { buildTimelineChapterOptions, type VolumeLabelSource } from "./chapterLabels";
import { roundScopeText, type NovelReviewIssue, type NovelReviewRound } from "./revisionsReview";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";

/** 创建、编辑、筛选及问题回显共用卷章标签，选择仍以章节 ID 为准。 */
export function useReviewChapterOptions(
  chapters: readonly NovelChapterSummary[],
  volumes: readonly VolumeLabelSource[],
  issues: readonly NovelReviewIssue[],
) {
  const chapterOptions = useMemo(() => buildTimelineChapterOptions(chapters, volumes)
    .map(chapter => ({ value: chapter.id, label: chapter.label })), [chapters, volumes]);
  const chapterLabels = useMemo(() => new Map(chapterOptions.map(option => [option.value, option.label])), [chapterOptions]);
  const chapterFilterOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const issue of issues) {
      if (issue.chapterId && !seen.has(issue.chapterId)) {
        seen.set(issue.chapterId, chapterLabels.get(issue.chapterId) ?? (issue.chapterTitle || "章节已不可用"));
      }
    }
    return [...seen].map(([value, label]) => ({ value, label }));
  }, [issues, chapterLabels]);
  return { chapterOptions, chapterLabels, chapterFilterOptions };
}

/** 轮次侧栏与当前范围沿用选择器标签；无效历史范围仍由领域规则说明。 */
export function reviewRoundScopeText(round: NovelReviewRound, chapterLabels: ReadonlyMap<string, string>, scenes: readonly NovelScenePlan[]) {
  const chapterId = round.scopeChapterId ?? scenes.find(scene => scene.id === round.scopeSceneId)?.chapterId;
  const label = chapterLabels.get(chapterId ?? "");
  return roundScopeText(label ? { ...round, scopeChapterTitle: label } : round);
}
