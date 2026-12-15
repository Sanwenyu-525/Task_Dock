import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";

export interface ChapterGoalReadWindow {
  readonly projectId: string;
  readonly chapterId: string;
  takeChanged: () => boolean;
  close: () => void;
}

/** 正文读取开始至目标组件接管订阅之间，保留新目标提交；不持有正文。 */
export function openChapterGoalReadWindow(projectId: string, chapterId: string): ChapterGoalReadWindow {
  const seen = new Set(useAgentOperationsStore.getState().recent
    .filter(op => op.status === "committed").map(op => op.id));
  let changed = false;
  let active = true;
  const unsubscribe = useAgentOperationsStore.subscribe((state, previous) => {
    if (!active || state.recent === previous.recent) return;
    for (const op of state.recent) {
      if (op.status !== "committed" || seen.has(op.id)) continue;
      seen.add(op.id);
      if (op.projectId === projectId && op.resourceKind === "novel.chapter_goal" &&
        (!op.resourceId || op.resourceId === chapterId)) changed = true;
    }
    while (seen.size > 500) seen.delete(seen.values().next().value!);
  });
  return {
    projectId, chapterId,
    takeChanged: () => { const result = changed; changed = false; return result; },
    close: () => { if (active) { active = false; unsubscribe(); seen.clear(); } },
  };
}
