import { useEffect, useRef, useState } from "react";
import type { CreativeModuleProps, ManuscriptIssueReturnTarget } from "../types";
import type { NovelChapterSummary } from "./types";
import type { RevisionData } from "./useRevisionData";

type ManuscriptIssueReturnContext = {
  projectId: string;
  chapterId: string;
  target: ManuscriptIssueReturnTarget;
  fromComparison?: boolean;
};

/** 壳层保留当前问题的正文入口；切项目时丢弃，模块清理由导航事务决定。 */
export function useProjectManuscriptIssueReturn(projectId: string | null) {
  const [issueReturn, setIssueReturn] = useState<ManuscriptIssueReturnContext | null>(null);
  useEffect(() => { setIssueReturn(null); }, [projectId]);
  return [issueReturn, setIssueReturn] as const;
}

interface VolumeGroup {
  volumeId: string | null;
  title: string;
  chapters: NovelChapterSummary[];
}

/** 章节按卷归组，卷对象缺失时落到「未分卷」。 */
export function groupRevisionChaptersByVolume(
  chapters: NovelChapterSummary[],
  volumes: Array<{ id: string; title: string }>,
): VolumeGroup[] {
  const titleOf = new Map(volumes.map((volume) => [volume.id, volume.title]));
  const groups = new Map<string | null, VolumeGroup>();
  for (const chapter of chapters) {
    const key = chapter.volumeId;
    const existing = groups.get(key);
    if (existing) {
      existing.chapters.push(chapter);
    } else {
      const title = key ? titleOf.get(key) ?? "未分卷" : "未分卷";
      groups.set(key, { volumeId: key, title, chapters: [chapter] });
    }
  }
  return [...groups.values()];
}

type Options = Pick<CreativeModuleProps, "projectId" | "navigationRequest" | "onNavigationConsumed" | "onNotice"> & {
  data: Pick<RevisionData, "initialLoaded" | "loadError" | "chapters" | "chapterId" | "list" |
    "setChapterId" | "setSelectedId" | "setCompareId">;
  blocked: boolean;
};

/** 一次性章节定位与原问题往返共用作用域；主动换章后不复活旧问题。 */
export function useRevisionChapterNavigation({ projectId, navigationRequest, onNavigationConsumed, onNotice, data, blocked }: Options) {
  const { initialLoaded, loadError, chapters, chapterId, list, setChapterId, setSelectedId, setCompareId } = data;
  const [collapsedVolumes, setCollapsedVolumes] = useState<Set<string>>(new Set());
  const [chapterQuery, setChapterQuery] = useState("");
  const [consumedNavigationId, setConsumedNavigationId] = useState<string | null>(null);
  const [manuscriptReturn, setManuscriptReturn] = useState<ManuscriptIssueReturnContext | null>(null);
  const comparisonRef = useRef<HTMLElement>(null);
  const comparisonFocus = useRef<{ requestId: string; projectId: string; chapterId: string } | null>(null);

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
    if (!chapter) {
      onNotice("info", "目标章节已不存在或不属于当前项目，无法查看版本。");
      consume(); return;
    }
    const comparison = request.target.comparison;
    if (comparison) {
      // 切章会清空版本选项，必须等目标章节的版本清单返回后再应用这对版本。
      if (chapterId !== chapter.id) { setChapterId(chapter.id); return; }
      if (!list) return;
      const hasVersion = (id: string) => list.revisions.some(row => row.id === id &&
        row.projectId === projectId && row.chapterId === chapter.id);
      if (!hasVersion(comparison.beforeId) || !hasVersion(comparison.afterId)) {
        onNotice("info", "复核记录中的版本已不可用，无法打开原对比。");
        consume(); return;
      }
      setSelectedId(comparison.beforeId); setCompareId(comparison.afterId);
      comparisonFocus.current = { requestId: request.id, projectId, chapterId: chapter.id };
    } else {
      setChapterId(chapter.id); setCompareId(null);
    }
    setChapterQuery(""); setCollapsedVolumes(new Set());
    if (request.target.returnTo) setManuscriptReturn({
      projectId, chapterId: chapter.id, target: request.target.returnTo, fromComparison: Boolean(comparison),
    });
    consume();
  }, [navigationRequest, consumedNavigationId, initialLoaded, loadError, blocked, chapters, projectId, chapterId,
    list, setChapterId, setSelectedId, setCompareId, onNotice, onNavigationConsumed]);

  useEffect(() => {
    const pending = comparisonFocus.current;
    if (!pending || pending.requestId !== consumedNavigationId) return;
    comparisonFocus.current = null;
    const section = comparisonRef.current;
    if (!section || pending.projectId !== projectId || pending.chapterId !== chapterId) return;
    section.scrollIntoView?.({ block: "start", inline: "nearest" });
    section.focus({ preventScroll: true });
  }, [chapterId, consumedNavigationId, projectId]);

  const comparisonReturn = manuscriptReturn?.fromComparison && manuscriptReturn.projectId === projectId &&
    manuscriptReturn.chapterId === chapterId ? manuscriptReturn.target : null;
  return { collapsedVolumes, setCollapsedVolumes, chapterQuery, setChapterQuery,
    consumedNavigationId, manuscriptReturn, comparisonReturn, comparisonRef };
}
