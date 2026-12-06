import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceModuleId } from "../workspace/workspaceProfiles";
import type { CreativeNavigationRequest, CreativeNavigationTarget, ManuscriptIssueReturnTarget } from "./creative/types";

/** 工作空间内的一次性对象定位请求，不写布局或全局状态。 */
export function useWorkspaceCreativeNavigation(
  projectId: string | null,
  switchModule: (moduleId: WorkspaceModuleId) => Promise<boolean>,
  openManuscriptChapter: (chapterId: string, returnTo: ManuscriptIssueReturnTarget) => void,
) {
  const [creativeNavigation, setCreativeNavigation] = useState<CreativeNavigationRequest | null>(null);
  const requestSequence = useRef(0);

  // 只接受当前请求，避免迟到的消费或失败清掉后续请求。
  const consumeCreativeNavigation = useCallback((requestId: string) => {
    setCreativeNavigation((current) => (current?.id === requestId ? null : current));
  }, []);

  const navigateToCreative = useCallback((target: CreativeNavigationTarget) => {
    if (target.moduleId === "manuscript") {
      openManuscriptChapter(target.chapterId, target.returnTo);
      return;
    }
    const createdAt = Date.now();
    const id = `${createdAt.toString(36)}-${++requestSequence.current}`;
    // 先登记对象，目标模块挂载时即可读取。离开守卫拒绝切换时撤回请求。
    setCreativeNavigation({ id, target, createdAt });
    void switchModule(target.moduleId).then((switched) => {
      if (!switched) consumeCreativeNavigation(id);
    });
  }, [consumeCreativeNavigation, openManuscriptChapter, switchModule]);

  useEffect(() => {
    setCreativeNavigation(null);
  }, [projectId]);

  // 目标不存在或未挂载时，请求最多保留 20 秒。
  useEffect(() => {
    if (!creativeNavigation) return;
    const { id, createdAt } = creativeNavigation;
    const timer = window.setTimeout(() => consumeCreativeNavigation(id), Math.max(0, 20_000 - (Date.now() - createdAt)));
    return () => window.clearTimeout(timer);
  }, [consumeCreativeNavigation, creativeNavigation]);

  return { creativeNavigation, navigateToCreative, consumeCreativeNavigation };
}
