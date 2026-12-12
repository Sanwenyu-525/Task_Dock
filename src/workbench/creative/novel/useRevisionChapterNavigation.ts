import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CreativeModuleProps, ManuscriptReturnTarget } from "../types";
import type { RevisionData } from "./useRevisionData";
import { readManuscriptResume } from "./useManuscriptResume";

type ManuscriptIssueReturnContext = {
  projectId: string;
  chapterId: string;
  target: ManuscriptReturnTarget;
  fromComparison?: boolean;
};

const REVIEW_RETURN = "taskdock.novel.manuscript.reviewReturn";

function takeReviewReturn(projectId: string): ManuscriptIssueReturnContext | null {
  try {
    const raw = window.sessionStorage.getItem(REVIEW_RETURN);
    if (!raw) return null;
    window.sessionStorage.removeItem(REVIEW_RETURN);
    const saved = JSON.parse(raw);
    if (saved?.projectId !== projectId || typeof saved.chapterId !== "string" || !saved.chapterId ||
      typeof saved.issueId !== "string" || !saved.issueId.trim() ||
      readManuscriptResume(projectId)?.chapterId !== saved.chapterId) return null;
    return { projectId, chapterId: saved.chapterId, target: { moduleId: "review", issueId: saved.issueId } };
  } catch {
    return null;
  }
}

/** 仅给同一窗口的正文重载保留问题入口，选区仍由停笔位置恢复，不重放证据定位。 */
export function useProjectManuscriptIssueReturn(projectId: string | null, manuscriptActive = false) {
  const [issueReturn, setIssueReturn] = useState<ManuscriptIssueReturnContext | null>(null);
  const previousProject = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (previousProject.current === projectId) return;
    previousProject.current = projectId;
    setIssueReturn(projectId ? takeReviewReturn(projectId) : null);
  }, [projectId]);

  useLayoutEffect(() => {
    if (!manuscriptActive || !projectId || issueReturn?.projectId !== projectId || issueReturn.target.moduleId !== "review") return;
    const { chapterId, target: { issueId } } = issueReturn;
    const preserve = () => {
      if (readManuscriptResume(projectId)?.chapterId !== chapterId) return;
      try {
        window.sessionStorage.setItem(REVIEW_RETURN, JSON.stringify({ projectId, chapterId, issueId }));
      } catch {
        // 会话存储不可用不阻断正常编辑和离开。
      }
    };
    window.addEventListener("pagehide", preserve);
    return () => window.removeEventListener("pagehide", preserve);
  }, [projectId, manuscriptActive, issueReturn]);

  // 旧模块保存完成时，新问题可能已在等待离开确认；只清理切换发起时的来源。
  const clearOrigin = useCallback(() => {
    setIssueReturn(current => current === issueReturn ? null : current);
  }, [issueReturn]);
  return [issueReturn, setIssueReturn, clearOrigin] as const;
}

type Options = Pick<CreativeModuleProps, "projectId" | "navigationRequest" | "onNavigationConsumed" | "onNotice"> & {
  data: Pick<RevisionData, "initialLoaded" | "loadError" | "chapters" | "chapterId" | "list" |
    "selectedId" | "compareId" | "diff" | "setChapterId" | "setSelectedId" | "setCompareId">;
  blocked: boolean;
};

/** 一次性章节定位与原问题往返共用作用域；主动换章后不复活旧问题。 */
export function useRevisionChapterNavigation({ projectId, navigationRequest, onNavigationConsumed, onNotice, data, blocked }: Options) {
  const { initialLoaded, loadError, chapters, chapterId, list, selectedId, compareId, diff, setChapterId, setSelectedId, setCompareId } = data;
  const [collapsedVolumes, setCollapsedVolumes] = useState<Set<string>>(new Set());
  const [chapterQuery, setChapterQuery] = useState("");
  const [consumedNavigationId, setConsumedNavigationId] = useState<string | null>(null);
  const [manuscriptReturn, setManuscriptReturn] = useState<ManuscriptIssueReturnContext | null>(null);
  const comparisonRef = useRef<HTMLElement>(null);
  const comparisonFocus = useRef<{ requestId: string; projectId: string; chapterId: string; beforeId: string; afterId: string | null } | null>(null);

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
      if (!hasVersion(comparison.beforeId) || (comparison.afterId !== null && !hasVersion(comparison.afterId))) {
        onNotice("info", "复核记录中的版本已不可用，无法打开原对比。");
        consume(); return;
      }
      setSelectedId(comparison.beforeId); setCompareId(comparison.afterId);
      comparisonFocus.current = { requestId: request.id, projectId, chapterId: chapter.id, ...comparison };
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

  useLayoutEffect(() => {
    const pending = comparisonFocus.current;
    if (!pending || pending.requestId !== consumedNavigationId) return;
    if (pending.projectId !== projectId || pending.chapterId !== chapterId) { comparisonFocus.current = null; return; }
    // 消费请求时版本差异仍在读取；等目标版本的内容完成布局，再进行一次滚动与对焦。
    if (!diff || selectedId !== pending.beforeId || compareId !== pending.afterId) return;
    const section = comparisonRef.current;
    if (!section) return;
    comparisonFocus.current = null;
    section.scrollIntoView?.({ block: "start", inline: "nearest", behavior: "instant" });
    section.focus({ preventScroll: true });
  }, [chapterId, consumedNavigationId, projectId, selectedId, compareId, diff]);

  const sourceTarget = manuscriptReturn?.projectId === projectId && manuscriptReturn.chapterId === chapterId
    ? manuscriptReturn.target : null;
  const comparisonReturn = manuscriptReturn?.fromComparison ? sourceTarget : null;
  return { collapsedVolumes, setCollapsedVolumes, chapterQuery, setChapterQuery,
    consumedNavigationId, sourceTarget, comparisonReturn, comparisonRef };
}
