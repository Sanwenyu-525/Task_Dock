import type { NovelChapterSummary } from "../../../lib/bridge";
import { creativeInvoke } from "../ipc";

/** 0 表示清除；目标版本独立于正文哈希，避免写目标时覆盖正文。 */
export function novelChapterGoalSave(projectId: string, chapterId: string, targetWords: number, expectedRevision: number) {
  return creativeInvoke<{ chapter: NovelChapterSummary }>("novel_chapter_goal_save", {
    projectId, chapterId, targetWords, expectedRevision,
  });
}
