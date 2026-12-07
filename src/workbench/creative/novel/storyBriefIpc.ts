import { creativeInvoke } from "../ipc";
import type { NovelStoryBrief, StoryBriefDraft } from "./storyPlanning";

export type BriefAdoptionField = "audience" | "premise" | "synopsis";

export const BRIEF_ADOPTION_FIELDS: Record<BriefAdoptionField, string> = {
  audience: "目标读者",
  premise: "核心卖点",
  synopsis: "故事梗概",
};

export type BriefAdoptionDraft = {
  linkId: string;
  noteId: string;
  noteRevision: number;
  field: BriefAdoptionField;
  sourceExcerpts: string[];
  appliedText: string;
};

export type PendingBriefAdoption = BriefAdoptionDraft & { noteTitle: string };

export type BriefAdoption = BriefAdoptionDraft & {
  id: string;
  noteTitle: string;
  briefRevision: number;
  createdAt: string;
  sourceAvailable: boolean;
};

export type BriefAdoptionSource = { id: string; title: string; content: string; revision: number };

export function novelStoryBriefSave(projectId: string, draft: StoryBriefDraft, expectedRevision?: number) {
  return creativeInvoke<NovelStoryBrief>("novel_story_brief_save", { projectId, draft, expectedRevision });
}

export function novelStoryBriefSaveWithAdoptions(
  projectId: string, draft: StoryBriefDraft, expectedRevision: number, adoptions: BriefAdoptionDraft[],
) {
  return creativeInvoke<NovelStoryBrief>("novel_story_brief_save_with_adoptions", {
    projectId, draft, expectedRevision, adoptions,
  });
}

export function novelStoryBriefAdoptionsList(projectId: string, limit: number, offset: number) {
  return creativeInvoke<{ items: BriefAdoption[]; hasMore: boolean }>("novel_story_brief_adoptions_list", {
    projectId, limit, offset,
  });
}

export function novelStoryBriefAdoptionNote(projectId: string, adoptionId: string) {
  return creativeInvoke<BriefAdoptionSource>("novel_story_brief_adoption_note", { projectId, adoptionId });
}
