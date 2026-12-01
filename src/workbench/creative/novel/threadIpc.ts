import { creativeInvoke } from "../ipc";
import type {
  NovelStoryThread,
  NovelStoryThreadLink,
  NovelStoryThreadSnapshot,
  StoryThreadDraft,
  StoryThreadLinkDraft,
} from "./arcsThreads";

/** 一次拉取 Thread、关联、状态历史与提醒；关联 invalid 由后端标记。 */
export function novelStoryThreadSnapshot(projectId: string) {
  return creativeInvoke<NovelStoryThreadSnapshot>("novel_story_thread_snapshot", {
    projectId,
  });
}

export function novelStoryThreadSave(
  projectId: string,
  draft: StoryThreadDraft,
  id?: string | null,
  expectedRevision?: number,
) {
  return creativeInvoke<NovelStoryThread>("novel_story_thread_save", {
    projectId,
    id: id ?? null,
    draft,
    expectedRevision,
  });
}

export function novelStoryThreadDelete(projectId: string, id: string, expectedRevision?: number) {
  return creativeInvoke<{ ok: true }>("novel_story_thread_delete", { projectId, id, expectedRevision });
}

export function novelStoryThreadLinksSet(
  projectId: string,
  threadId: string,
  links: StoryThreadLinkDraft[],
  expectedRevision?: number,
) {
  return creativeInvoke<NovelStoryThreadLink[]>("novel_story_thread_links_set", {
    projectId,
    threadId,
    links,
    expectedRevision,
  });
}
