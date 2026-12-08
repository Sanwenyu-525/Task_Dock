import { creativeInvoke } from "../ipc";
import type { ThreadKind, ThreadLinkRole, ThreadStatus } from "./arcsThreads";

export interface ThreadChapterLocation {
  threadId: string;
  threadTitle: string;
  threadKind: ThreadKind;
  status: ThreadStatus;
  linkId: string;
  role: ThreadLinkRole;
  targetType: "chapter" | "scene";
  targetId: string;
  targetName: string;
  chapterId: string;
}

type Scope = { chapterId: string; linkId?: never } | { linkId: string; chapterId?: never };

export async function readThreadLocations(projectId: string, scope: Scope) {
  const result = await creativeInvoke<{ locations?: ThreadChapterLocation[] }>("novel_story_thread_snapshot", { projectId, ...scope });
  if (!Array.isArray(result.locations)) throw new Error("当前桌面版本未提供伏笔的章节位置，请更新后重试。");
  return { locations: result.locations };
}
