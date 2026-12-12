import { useEffect, useRef } from "react";
import type { CreativeModuleProps } from "../types";
import { emptyRoundDraft, type NovelReviewIssue, type NovelReviewRound, type NovelReviewRoundDraft, type NovelReviewSnapshot } from "./revisionsReview";
import type { NovelChapterSummary } from "./types";

type Options = Pick<CreativeModuleProps, "projectId" | "archived" | "navigationRequest" | "onNavigationConsumed" | "onNotice"> & {
  snapshot: NovelReviewSnapshot | null;
  chapters: readonly NovelChapterSummary[];
  chapterLabels: ReadonlyMap<string, string>;
  ready: boolean;
  blocked: boolean;
  onNewRound: (draft: NovelReviewRoundDraft) => void;
  onIssue: (issue: NovelReviewIssue, round: NovelReviewRound) => void;
};

/** 版本页只传章节 ID，等当前项目的目录就绪再生成草稿，不在导航时写入。 */
export function useReviewNavigation(options: Options) {
  const consumed = useRef<string | null>(null);
  useEffect(() => {
    const { navigationRequest: request, projectId, snapshot, onNotice } = options;
    if (!request || request.target.moduleId !== "review" || consumed.current === request.id) return;
    const target = request.target;
    const expired = Date.now() - request.createdAt >= 20_000;
    if (!expired && (!options.ready || !snapshot)) return;
    consumed.current = request.id;
    if (expired) {
      onNotice("info", "newRoundChapterId" in target ? "本章审校请求已过期，请从版本页重新打开。" : "审校问题定位请求已过期，请重新打开该问题。");
    } else if (options.blocked) {
      onNotice("info", "当前审校草稿已保留，请先保存或取消，再重新打开。");
    } else if ("newRoundChapterId" in target) {
      const chapter = options.chapters.find(row => row.id === target.newRoundChapterId && row.projectId === projectId);
      if (options.archived) onNotice("info", "项目已归档，无法新建审校轮次。");
      else if (!chapter) onNotice("info", "当前目录找不到该章节，请刷新后从版本页重新打开。");
      else {
        const label = options.chapterLabels.get(chapter.id) ?? chapter.title;
        const name = "审校 · " + label;
        options.onNewRound({ ...emptyRoundDraft(), scopeKind: "chapter", scopeChapterId: chapter.id,
          name: name.length <= 160 ? name : name.slice(0, 159).replace(/[\uD800-\uDBFF]$/, "") + "…" });
      }
    } else if (snapshot) {
      const issue = snapshot.issues.find(row => row.id === target.issueId && row.projectId === projectId);
      const round = issue && snapshot.rounds.find(row => row.id === issue.roundId && row.projectId === projectId);
      if (issue && round) options.onIssue(issue, round);
      else onNotice("info", "目标审校问题或所属轮次已不存在，无法定位。");
    }
    options.onNavigationConsumed?.(request.id);
  }, [options]);
}
