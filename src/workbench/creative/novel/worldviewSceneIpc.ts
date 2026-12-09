import { creativeInvoke } from "../ipc";

export interface WorldviewSceneReference {
  sceneId: string;
  sceneTitle: string;
  chapterId: string;
  chapterTitle: string;
  volumeTitle: string | null;
  primaryLocation: boolean;
  linked: boolean;
  role: string;
  note: string;
}

export interface WorldviewSceneReferencesResult {
  scenes: WorldviewSceneReference[];
  total: number;
}

/** 主地点与显式设定关联由服务端合并，同一场景只计一次；每页 25 条。 */
export function novelWorldviewSceneReferences(projectId: string, worldviewId: string, offset = 0) {
  return creativeInvoke<WorldviewSceneReferencesResult>("novel_scene_planning_snapshot", {
    projectId, worldviewId, offset,
  });
}
