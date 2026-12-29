import { useEffect, useRef, useState } from "react";
import type { CreativeModuleProps, CreativeNavigationTarget } from "../types";

type ObjectModule = "threads" | "timeline" | "scenePlanning" | "worldview" | "characters" | "storyPlanning";
type ObjectTargets = { [Module in ObjectModule]: Extract<CreativeNavigationTarget, { moduleId: Module }> };
type ObjectTarget<M extends ObjectModule> = ObjectTargets[M];

type Options<M extends ObjectModule> = Pick<CreativeModuleProps, "projectId" | "navigationRequest" | "onNavigationConsumed" | "navigateTo" | "onNotice"> & {
  moduleId: M;
  ready: boolean;
  blocked: boolean;
  selectedId: string | null;
  /** 从当前快照选定稳定 ID。找不到目标时保持现有选择并返回 null。 */
  locate: (target: ObjectTarget<M>) => string | null;
};

type Location<M extends ObjectModule> = {
  projectId: string;
  scope: object;
  selectionId: string;
  requestId: string;
  target: ObjectTarget<M>;
};

export function useContinuityObjectNavigation<M extends ObjectModule>({
  moduleId, projectId, navigationRequest, onNavigationConsumed, navigateTo, onNotice, ready, blocked, selectedId, locate,
}: Options<M>) {
  const consumed = useRef<string | null>(null);
  const scopeRef = useRef({ projectId });
  if (scopeRef.current.projectId !== projectId) scopeRef.current = { projectId };
  const scope = scopeRef.current;
  const [location, setLocation] = useState<Location<M> | null>(null);

  useEffect(() => {
    const request = navigationRequest;
    if (!request || request.target.moduleId !== moduleId || consumed.current === request.id) return;
    const fromFinding = "returnTo" in request.target && request.target.returnTo?.moduleId === "continuity";
    const consume = () => {
      consumed.current = request.id;
      onNavigationConsumed?.(request.id);
    };
    if (Date.now() - request.createdAt >= 20_000) {
      onNotice("info", fromFinding ? "定位请求已过期，请从连续性发现重新打开原记录。" : "定位请求已过期，请重新打开原记录。");
      consume();
      return;
    }
    if (blocked) {
      onNotice("info", fromFinding ? "当前记录有未完成的修改，请先处理后再打开连续性证据。" : "当前记录有未完成的修改，请先处理后再打开关联对象。");
      consume();
      return;
    }
    if (!ready) return;
    const target = request.target as ObjectTarget<M>;
    const selectionId = locate(target);
    if (selectionId === null) {
      onNotice("info", "当前项目已找不到这条关联记录。");
    } else {
      setLocation({ projectId, scope, selectionId, requestId: request.id, target });
    }
    consume();
  }, [moduleId, projectId, scope, navigationRequest, onNavigationConsumed, onNotice, ready, blocked, locate]);

  const activeLocation = location?.scope === scope && location.projectId === projectId && location.selectionId === selectedId ? location : null;
  const back = activeLocation && "returnTo" in activeLocation.target ? activeLocation.target.returnTo : undefined;
  return {
    activeLocation,
    returnToFinding: back?.moduleId === "continuity" && navigateTo ? () => navigateTo(back) : undefined,
    returnToOutline: back?.moduleId === "storyPlanning" && navigateTo ? () => navigateTo(back) : undefined,
    returnToWorldview: back?.moduleId === "worldview" && back.sceneReturn.projectId === projectId && navigateTo ? () => navigateTo(back) : undefined,
    returnToEvent: back?.moduleId === "timeline" && navigateTo ? () => navigateTo(back) : undefined,
  };
}
