import { creativeInvoke } from "../ipc";

export interface NovelCandidate {
  noteId: string;
  sample: string;
  researchNoteIds: string[];
  status: "candidate" | "shelved" | "adopted";
  reason: string;
  projectId: string | null;
  revision: number;
  history: { status: "shelved" | "adopted"; reason: string }[];
}

export const getCandidate = (noteId: string) =>
  creativeInvoke<NovelCandidate | null>("novel_candidate_get", { noteId });

export const saveCandidate = (input: {
  noteId: string; sample: string; researchNoteIds: string[];
  status: "candidate" | "shelved"; reason: string; expectedRevision: number;
}) => creativeInvoke<NovelCandidate>("novel_candidate_save", input);

export const adoptCandidate = (input: {
  noteId: string; projectName: string; reason: string; expectedRevision: number;
}) => creativeInvoke<NovelCandidate>("novel_candidate_adopt", input);
