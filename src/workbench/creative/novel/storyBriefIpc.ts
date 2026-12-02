import { creativeInvoke } from "../ipc";
import type { NovelStoryBrief, StoryBriefDraft } from "./storyPlanning";

export function novelStoryBriefSave(projectId: string, draft: StoryBriefDraft, expectedRevision?: number) {
  return creativeInvoke<NovelStoryBrief>("novel_story_brief_save", { projectId, draft, expectedRevision });
}
