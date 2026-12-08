import { useMemo } from "react";
import { Combobox, type SelectOption } from "../../../components/ui";
import { buildChapterOptions, type VolumeLabelSource } from "./chapterLabels";
import { matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";
import { roundScopeText, type NovelReviewIssue, type NovelReviewRound } from "./revisionsReview";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";

/** 创建、编辑、筛选及问题回显共用卷章标签，选择仍以章节 ID 为准。 */
export function useReviewChapterOptions(
  chapters: readonly NovelChapterSummary[],
  volumes: readonly VolumeLabelSource[],
  issues: readonly NovelReviewIssue[],
) {
  const chapterOptions = useMemo(() => {
    const knownIds = new Set(volumes.map(volume => volume.id));
    const missingIds = new Set(chapters.flatMap(chapter => chapter.volumeId && !knownIds.has(chapter.volumeId) ? [chapter.volumeId] : []));
    const labelVolumes = [
      ...volumes.map(volume => ({ ...volume, title: volume.title.trim() || "未命名卷" })),
      ...[...missingIds].map(id => ({ id, title: "所属卷暂不可用", sortOrder: Number.MAX_SAFE_INTEGER })),
    ];
    return buildChapterOptions(chapters, labelVolumes).map(chapter => ({ value: chapter.id, label: chapter.label }));
  }, [chapters, volumes]);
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

export function ReviewChapterPicker({ options, emptyLabel, ...props }: {
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder: string;
  disabled?: boolean;
  emptyLabel?: string;
}) {
  return <Combobox {...props}
    pageSize={50}
    options={emptyLabel ? [{ value: "", label: emptyLabel }, ...options] : options}
    searchPlaceholder="输入卷名、章号或章节标题"
    emptyText="没有匹配的章节"
    filter={(option, query) => matchesChapterSearch(option.label, normalizeChapterSearch(query))}
  />;
}
