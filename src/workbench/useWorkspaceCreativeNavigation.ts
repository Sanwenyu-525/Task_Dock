import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceModuleId } from "../workspace/workspaceProfiles";
import type { CreativeNavigationRequest, CreativeNavigationTarget, ManuscriptReturnTarget } from "./creative/types";

type ProjectScope = { id: string | null };
type ManuscriptOrigin = { projectId: string; chapterId: string; target: ManuscriptReturnTarget };
export type ManuscriptObjectActions = Partial<Omit<ReturnType<typeof manuscriptObjectNavigation>, "issueReturn">>;

/** 从本章进入其他对象时保留可返回的来源，换章后不携带上一个对象。 */
export function manuscriptObjectNavigation(projectId: string,
  source: ManuscriptOrigin | null,
  navigate: (target: CreativeNavigationTarget) => void,
  setOrigin?: (origin: ManuscriptOrigin) => void) {
  const origin = source?.projectId === projectId ? source : null;
  const returnTarget = origin?.target.moduleId === "review"
    ? { moduleId: "review" as const, issueId: origin.target.issueId } : origin?.target;
  return {
    onOpenEntity: (fromChapterId: string, type: "character" | "worldview", id: string) => navigate(type === "character"
      ? { moduleId: "characters", characterId: id, fromChapterId } : { moduleId: "worldview", entryId: id, fromChapterId }),
    onOpenThreadLink: (fromChapterId: string, threadLinkId: string) => navigate({ moduleId: "threads", threadLinkId, fromChapterId }),
    onOpenOutlineNode: (fromChapterId: string, outlineNodeId: string) => navigate({ moduleId: "storyPlanning", outlineNodeId, fromChapterId }),
    onOpenReviewIssue: (issueId: string) => navigate({ moduleId: "review", issueId }),
    // 正文内定位只更新返回对象，不切模块、重载章节或重复应用选区。
    onLocateReviewIssue: setOrigin && ((chapterId: string, issueId: string) =>
      setOrigin({ projectId, chapterId, target: { moduleId: "review", issueId } })),
    onOpenRevisions: (chapterId: string) => navigate({ moduleId: "revisions", chapterId,
      ...(origin?.chapterId === chapterId ? { returnTo: returnTarget } : {}) }),
    issueReturn: origin && returnTarget ? { ...origin, onReturn: () => navigate(returnTarget) } : undefined,
  };
}

/** 工作空间内的一次性对象定位请求，不写布局或全局状态。 */
export function useWorkspaceCreativeNavigation(
  projectId: string | null,
  switchModule: (moduleId: WorkspaceModuleId, stillCurrent?: () => boolean, settingsSection?: "devProject", persist?: boolean) => Promise<boolean>,
  openManuscriptChapter: (chapterId: string, returnTo: ManuscriptReturnTarget) => void,
) {
  const [scopedRequest, setScopedRequest] = useState<{ scope: ProjectScope; request: CreativeNavigationRequest } | null>(null);
  const activeScope = useRef<ProjectScope>({ id: projectId });
  if (activeScope.current.id !== projectId) activeScope.current = { id: projectId };
  const scope = activeScope.current;
  const creativeNavigation = scopedRequest?.scope === scope ? scopedRequest.request : null;
  const requestSequence = useRef(0);

  // 只接受当前请求，避免迟到的消费或失败清掉后续请求。
  const consumeCreativeNavigation = useCallback((requestId: string) => {
    setScopedRequest((current) => (current?.request.id === requestId ? null : current));
  }, []);

  const navigateToCreative = useCallback((target: CreativeNavigationTarget) => {
    if (!scope.id || scope !== activeScope.current) return;
    const source = target.moduleId === "scenePlanning" && target.returnTo?.moduleId === "worldview"
      ? target.returnTo.sceneReturn : target.moduleId === "worldview" ? target.sceneReturn : undefined;
    if (source && (source.projectId !== scope.id ||
      (target.moduleId === "scenePlanning" && source.sceneId !== target.sceneId))) return;
    const temporary = Boolean(source);
    const sequence = ++requestSequence.current;
    if (target.moduleId === "manuscript") {
      setScopedRequest(null);
      openManuscriptChapter(target.chapterId, target.returnTo);
      return;
    }
    const createdAt = Date.now();
    const id = `${createdAt.toString(36)}-${sequence}`;
    // 先登记对象，目标模块挂载时即可读取。离开守卫拒绝切换时撤回请求。
    setScopedRequest({ scope, request: { id, target, createdAt } });
    const stillCurrent = () => scope === activeScope.current && requestSequence.current === sequence;
    const switching = temporary
      ? switchModule(target.moduleId, stillCurrent, undefined, false)
      : switchModule(target.moduleId, stillCurrent);
    void switching.then((switched) => {
      if (!switched) consumeCreativeNavigation(id);
    });
  }, [consumeCreativeNavigation, openManuscriptChapter, scope, switchModule]);

  // 目标不存在或未挂载时，请求最多保留 20 秒。
  useEffect(() => {
    if (!creativeNavigation) return;
    const { id, createdAt } = creativeNavigation;
    const timer = window.setTimeout(() => consumeCreativeNavigation(id), Math.max(0, 20_000 - (Date.now() - createdAt)));
    return () => window.clearTimeout(timer);
  }, [consumeCreativeNavigation, creativeNavigation]);

  return { creativeNavigation, navigateToCreative, consumeCreativeNavigation };
}
