import { useEffect, useRef } from "react";
import type { CreativeModuleProps } from "../types";
import { useContinuityObjectNavigation } from "./useContinuityObjectNavigation";
import type { useSceneData } from "./useSceneData";
import type { useSceneEditor } from "./useSceneEditor";
import "./scenePlanningNavigation.css";

/** 场景详情的定位与焦点生命周期；编辑状态仍由原场景编辑器持有。 */
export function useScenePlanningNavigation({ projectId, data, editor, navigationRequest, onNavigationConsumed, navigateTo, onNotice, reveal }: {
  projectId: string;
  data: ReturnType<typeof useSceneData>;
  editor: ReturnType<typeof useSceneEditor>;
  reveal: () => void;
} & Pick<CreativeModuleProps, "navigationRequest" | "onNavigationConsumed" | "navigateTo" | "onNotice">) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focusedRequest = useRef("");
  const blocked = editor.dirty || editor.creating || editor.saving || editor.conflict || editor.movingChapter || Boolean(editor.deleteTarget);
  const worldOrigin = navigationRequest?.target.moduleId === "scenePlanning" && navigationRequest.target.returnTo?.moduleId === "worldview"
    ? navigationRequest.target.returnTo : undefined;
  const navigation = useContinuityObjectNavigation({
    moduleId: "scenePlanning", projectId, navigationRequest, onNavigationConsumed, navigateTo, onNotice,
    ready: data.coreLoaded && !data.coreLoading && data.coreError === null && (!worldOrigin || (data.auxLoaded && !data.auxLoading)),
    blocked, selectedId: editor.selectedId,
    locate: target => {
      const scene = editor.scenes.find(row => row.id === target.sceneId && row.projectId === projectId);
      if (!scene) return null;
      if (target.returnTo?.moduleId === "worldview") {
        const origin = target.returnTo;
        if (origin.sceneReturn.projectId !== projectId || origin.sceneReturn.sceneId !== scene.id ||
          data.auxErrors.chapters || !data.chapters.some(row => row.id === scene.chapterId && row.projectId === projectId) ||
          (scene.locationId !== origin.entryId && !data.links.some(link => link.projectId === projectId && link.sceneId === scene.id &&
            link.entityType === "worldview" && link.entityId === origin.entryId))) return null;
      }
      editor.selectScene(scene);
      reveal();
      return scene.id;
    },
  });

  useEffect(() => {
    const location = navigation.activeLocation;
    if (!location || location.target.sceneId !== editor.selectedId || focusedRequest.current === location.requestId || !titleRef.current) return;
    titleRef.current.focus({ preventScroll: true });
    titleRef.current.scrollIntoView({ block: "nearest" });
    focusedRequest.current = location.requestId;
  }, [navigation.activeLocation, editor.selectedId, data.auxLoaded]);

  const scene = editor.scenes.find(row => row.id === editor.selectedId && row.projectId === projectId);
  const openChapter = scene?.chapterId && navigateTo ? () => {
    if (blocked || data.coreLoading || data.coreError) return;
    const returnTo = navigation.activeLocation?.target ?? { moduleId: "scenePlanning" as const, sceneId: scene.id };
    navigateTo({ moduleId: "manuscript", chapterId: scene.chapterId, returnTo });
  } : undefined;
  return { ...navigation, titleRef, blocked, openChapter };
}
