import { useCallback, useRef, type Dispatch, type SetStateAction } from "react";
import type { CreativeNoticeKind } from "../types";
import type { ManuscriptIssueReturn } from "./ManuscriptChapterNavigation";
import type { NovelChapterSummary } from "./types";
import { readManuscriptResume } from "./useManuscriptResume";

interface Entry {
  initialChapterId?: string | null;
  onInitialChapterApplied?: () => void;
  issueReturn?: ManuscriptIssueReturn;
  onNotice: (kind: CreativeNoticeKind, message: string) => void;
}

/** 显式导航只消费一次；刷新目录时保留当前选择，普通进入优先恢复本机停笔章。 */
export function useManuscriptChapterEntry(projectId: string, entry: Entry) {
  const latest = useRef(entry);
  latest.current = entry;
  const applied = useRef(false);
  const initialFocusRef = useRef(Boolean(entry.initialChapterId));
  const selectFromDirectory = useCallback((chapters: NovelChapterSummary[], selected: string | null,
    setSelected: Dispatch<SetStateAction<string | null>>, preserveCurrent?: (chapterId: string) => boolean) => {
    const { initialChapterId, issueReturn, onNotice, onInitialChapterApplied } = latest.current;
    const requested = applied.current ? null : initialChapterId;
    if (requested) {
      applied.current = true;
      const chapter = chapters.find(row => row.id === requested && row.projectId === projectId);
      if (!chapter && issueReturn?.chapterId === requested && issueReturn.target.moduleId === "review" &&
        issueReturn.target.evidenceLocation) {
        onInitialChapterApplied?.();
        onNotice("info", "证据关联章已不在当前目录，已返回审校问题。");
        issueReturn.onReturn();
        return;
      }
      if (!chapter && issueReturn?.chapterId === requested &&
        (issueReturn.target.moduleId === "storyPlanning" || issueReturn.target.moduleId === "publish")) {
        onInitialChapterApplied?.();
        onNotice("info", issueReturn.target.moduleId === "publish" ? "原章已不在当前目录，已返回试读反馈。" : "progress" in issueReturn.target
          ? "当前目录已找不到该章节，已返回进度对照。"
          : "当前目录已找不到大纲关联的章节，已返回来源节点。");
        issueReturn.onReturn();
        return;
      }
      const origin = issueReturn?.target.moduleId;
      if (!chapter && issueReturn?.chapterId === requested &&
        (origin === "threads" || origin === "characterArcs" || origin === "characters" || origin === "worldview")) {
        onInitialChapterApplied?.();
        onNotice("info", origin === "characterArcs"
          ? "当前目录已找不到弧光节点关联的章节，请重新核对。"
          : origin === "threads" ? "当前目录已找不到这条伏笔关联的章节，请重新核对位置。"
            : "当前目录已找不到来源章节，已返回档案。");
        issueReturn.onReturn();
        return;
      }
      setSelected(chapter?.id ?? chapters[0]?.id ?? null);
      onInitialChapterApplied?.();
      return;
    }
    const rememberedId = readManuscriptResume(projectId)?.chapterId;
    const remembered = chapters.find(row => row.projectId === projectId && row.id === rememberedId);
    if (!selected && remembered) initialFocusRef.current = true;
    setSelected(current => current && (chapters.some(chapter => chapter.id === current) || preserveCurrent?.(current))
      ? current : remembered?.id ?? chapters[0]?.id ?? null);
  }, [projectId]);
  return { initialFocusRef, selectFromDirectory };
}
