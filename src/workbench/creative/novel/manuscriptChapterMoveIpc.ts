import { creativeInvoke } from "../ipc";
import type { NovelChapterSummary } from "../../../lib/bridge";

export type ManuscriptChapterPlacement = { kind: "start" | "end" }
  | { kind: "before" | "after"; chapterId: string };

export type ManuscriptChapterMoveInput = {
  chapterId: string;
  destinationVolumeId: string | null;
  placement: ManuscriptChapterPlacement;
};

export type ManuscriptChapterMovePosition = {
  volumeId: string | null;
  volumeTitle: string | null;
  position: number;
  previousTitle: string | null;
  nextTitle: string | null;
};

export type ManuscriptChapterMovePreview = {
  previewHash: string;
  chapterTitle: string;
  from: ManuscriptChapterMovePosition;
  to: ManuscriptChapterMovePosition;
  impact: {
    outlineNodes: number;
    scenes: number;
    reviewIssuesLeavingScope: number;
    reviewIssuesReturningToScope: number;
    historicalExports: number;
  };
  changed: boolean;
};

export type ManuscriptChapterMoveResult = {
  chapter: NovelChapterSummary;
  placements: { id: string; volumeId: string | null; sortOrder: number }[];
};

export function novelChapterMovePreview(projectId: string, input: ManuscriptChapterMoveInput) {
  return creativeInvoke<ManuscriptChapterMovePreview>("novel_chapter_move_preview", { projectId, input });
}

export function novelChapterMoveApply(projectId: string, input: ManuscriptChapterMoveInput, previewHash: string) {
  return creativeInvoke<ManuscriptChapterMoveResult>("novel_chapter_move_apply", { projectId, input, previewHash });
}
