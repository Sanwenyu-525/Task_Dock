import { creativeInvoke } from "../ipc";

export interface WorldviewSceneReference {
  sceneId: string;
  sceneTitle: string;
  chapterId: string;
  chapterTitle: string;
  /** 旧宿主未回传可用性时只展示历史关联，不能确认定位。 */
  chapterAvailable?: boolean;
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

/** 旧版宿主可能忽略 outlineNodeId 并返回全书快照，必须核对回显后再展示。 */
export async function novelOutlineSceneReferences(projectId: string, outlineNodeId: string, offset = 0) {
  const result = await creativeInvoke<WorldviewSceneReferencesResult & { outlineNodeId: string }>(
    "novel_scene_planning_snapshot", { projectId, outlineNodeId, offset },
  );
  if (result?.outlineNodeId !== outlineNodeId) {
    throw new Error("未能核对大纲节点，请确认桌面端支持按节点读取场景后重试。");
  }
  if (!Number.isSafeInteger(result.total) || result.total < 0 || !Array.isArray(result.scenes)
    || result.scenes.some(row => typeof row?.sceneId !== "string" || !row.sceneId || typeof row.chapterId !== "string" || !row.chapterId
      || typeof row.sceneTitle !== "string" || typeof row.chapterTitle !== "string" || (row.volumeTitle !== null && typeof row.volumeTitle !== "string")
      || row.linked !== true || row.primaryLocation !== false || typeof row.role !== "string" || typeof row.note !== "string")) {
    throw new Error("大纲关联场景返回不完整，请重试。");
  }
  return result;
}
