import type { WorkspaceResourceLink } from "../lib/bridge";
import { invokeCommand } from "../lib/errors";

export interface FileResearchPreview {
  title: string;
  text: string;
  sha256: string;
  truncated: boolean;
}

export interface FileResearchNoteInput {
  requestId: string;
  title: string;
  excerpt: string;
  observation: string;
  expectedSha256: string;
}

export interface FileResearchNoteResult {
  noteId: string;
  noteLinkId: string;
  title: string;
}

export interface FileResearchNoteSource {
  sourceLabel: string;
  sourceLink: WorkspaceResourceLink | null;
}

export function fileResearchPreview(projectId: string, sourceLinkId: string) {
  return invokeCommand<FileResearchPreview>("novel_file_research_preview", { projectId, sourceLinkId });
}

export function fileResearchNoteCreate(projectId: string, sourceLinkId: string, input: FileResearchNoteInput) {
  return invokeCommand<FileResearchNoteResult>("novel_file_research_note_create", { projectId, sourceLinkId, input });
}

export function readFileResearchNoteSource(projectId: string, noteId: string) {
  return invokeCommand<FileResearchNoteSource | null>("novel_file_research_note_source", { projectId, noteId });
}
