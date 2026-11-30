//! 概览和目标写入，沿用专业工作台统一 IPC 出口。
import { creativeInvoke } from "../ipc";
import type { NovelOverviewStats } from "./types";

/** 近七天字段是更新章节的当前字数，不是字数增量。 */
export function novelOverviewStats(projectId: string) {
  return creativeInvoke<NovelOverviewStats>("novel_overview_stats", { projectId });
}

/** 0 清除目标；expectedRevision 来自开始编辑时的概览快照。 */
export function novelProjectGoalSave(projectId: string, targetWords: number, expectedRevision?: number) {
  return creativeInvoke<{ ok: true }>("novel_project_goal_save", {
    projectId, targetWords, expectedRevision,
  });
}
