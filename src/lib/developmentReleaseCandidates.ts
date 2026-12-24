import { invokeCommand } from "./errors";

export interface DevelopmentReleaseCandidate {
  kind: "deliverable" | "build" | "item";
  /** Build references use the stable dws_task_links.id, not the display build number. */
  id: string;
  title: string;
  detail: string;
}

export interface DevelopmentReleaseCandidateRequest {
  workspaceProjectId: string;
  kind: DevelopmentReleaseCandidate["kind"];
  query?: string;
  limit?: number;
  cursor?: string;
}

export interface DevelopmentReleaseCandidatePage {
  items: DevelopmentReleaseCandidate[];
  total: number;
  nextCursor: string | null;
  readOnly: boolean;
}

export const queryDevelopmentReleaseCandidates = (request: DevelopmentReleaseCandidateRequest) =>
  invokeCommand<DevelopmentReleaseCandidatePage>("development_lifecycle_release_candidates", { request });
