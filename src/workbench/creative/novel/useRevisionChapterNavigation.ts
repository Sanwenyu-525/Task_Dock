import { useEffect, useState } from "react";
import type { CreativeModuleProps, ManuscriptIssueReturnTarget } from "../types";
import type { RevisionData } from "./useRevisionData";

type ManuscriptIssueReturnContext = {
  projectId: string;
  chapterId: string;
  target: ManuscriptIssueReturnTarget;
};

/** 壳层保留当前问题的正文入口；切项目时丢弃，模块清理由导航事务决定。 */
export function useProjectManuscriptIssueReturn(projectId: string | null) {
  const [issueReturn, setIssueReturn] = useState<ManuscriptIssueReturnContext | null>(null);
  useEffect(() => { setIssueReturn(null); }, [projectId]);
  return [issueReturn, setIssueReturn] as const;
}

type Options = Pick<CreativeModuleProps, "projectId" | "navigationRequest" | "onNavigationConsumed" | "onNotice"> & {
  data: Pick<RevisionData, "initialLoaded" | "loadError" | "chapters" | "chapterId" | "setChapterId" | "setCompareId">;
  blocked: boolean;
};

/** 一次性章节定位与原问题往返共用作用域；主动换章后不复活旧问题。 */
export function useRevisionChapterNavigation({ projectId, navigationRequest, onNavigationConsumed, onNotice, data, blocked }: Options) {
  const { initialLoaded, loadError, chapters, chapterId, setChapterId, setCompareId } = data;
  const [collapsedVolumes, setCollapsedVolumes] = useState<Set<string>>(new Set());
  const [chapterQuery, setChapterQuery] = useState("");
  const [consumedNavigationId, setConsumedNavigationId] = useState<string | null>(null);
  const [manuscriptReturn, setManuscriptReturn] = useState<ManuscriptIssueReturnContext | null>(null);

  useEffect(() => { setCollapsedVolumes(new Set()); setChapterQuery(""); }, [projectId]);
  useEffect(() => {
    setManuscriptReturn(current => current?.projectId === projectId && current.chapterId === chapterId ? current : null);
  }, [projectId, chapterId]);

  useEffect(() => {
    const request = navigationRequest;
    if (!request || request.target.moduleId !== "revisions" || consumedNavigationId === request.id) return;
    setManuscriptReturn(null);
    const consume = () => { setConsumedNavigationId(request.id); onNavigationConsumed?.(request.id); };
    if (Date.now() - request.createdAt >= 20_000) {
      onNotice("info", "章节版本定位请求已过期，请从正文重新打开。");
      consume(); return;
    }
    if (!initialLoaded || loadError) return;
    if (blocked) {
      onNotice("info", "当前快照操作已保留，请先完成或取消，再重新打开目标章节。");
      consume(); return;
    }
    const targetChapterId = request.target.chapterId;
    const chapter = chapters.find((row) => row.id === targetChapterId && row.projectId === projectId);
    if (chapter) {
      setChapterQuery(""); setCollapsedVolumes(new Set()); setChapterId(chapter.id); setCompareId(null);
      if (request.target.returnTo) setManuscriptReturn({ projectId, chapterId: chapter.id, target: request.target.returnTo });
    } else onNotice("info", "目标章节已不存在或不属于当前项目，无法查看版本。");
    consume();
  }, [navigationRequest, consumedNavigationId, initialLoaded, loadError, blocked, chapters, projectId,
    setChapterId, setCompareId, onNotice, onNavigationConsumed]);

  return { collapsedVolumes, setCollapsedVolumes, chapterQuery, setChapterQuery, consumedNavigationId, manuscriptReturn };
}
