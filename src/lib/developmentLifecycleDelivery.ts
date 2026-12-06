import { invokeCommand } from "./errors";
import type { EntityRef, LifecycleRequest } from "./developmentLifecycle";

export interface LifecycleRoadmapRow {
  id: string; kind: "phase" | "milestone" | "feature" | "task"; title: string;
  planningProjectId: string | null; startAt: string | null; dueAt: string | null;
  dependsOn: { id: string; title: string }[];
}
export const queryLifecycleRoadmap = (request: LifecycleRequest) =>
  invokeCommand<{ rows: LifecycleRoadmapRow[]; total: number; truncated: boolean }>("development_lifecycle_roadmap", { request });

export interface LifecycleEvidence {
  kind: string; id: string; title: string; subjectId: string; at: string; detail: string; available: boolean;
}
export interface LifecycleCriterionResult {
  criterion: string; verdict: "pass" | "fail" | "blocked" | "waived"; evidenceKind: string; evidenceId: string; note: string;
}
export interface LifecycleQuality {
  featureId: string; title: string; revision: number; criteria: string; criteriaVersion: string; scopeVersion: string;
  codeSnapshot: string | null; evidence: LifecycleEvidence[]; truncated: boolean; readOnly: boolean; unavailableSources: string[];
  history: { id: string; featureRevision: number; criteriaVersion: string; codeSnapshot: string | null;
    results: (LifecycleCriterionResult & { evidenceTitle?: string })[]; actor: string; at: string; current: boolean }[];
}
export const queryLifecycleQuality = (workspaceProjectId: string, featureId: string) =>
  invokeCommand<LifecycleQuality>("development_lifecycle_quality", { workspaceProjectId, featureId });
export interface LifecycleQualityQueue {
  features: { ref: EntityRef; title: string; nativeStatus: { namespace: string; value: string; label: string };
    qualityState: "unrecorded" | "current" | "stale"; lastAt: string | null }[];
  total: number; truncated: boolean;
}
export const queryLifecycleQualityQueue = (request: LifecycleRequest) =>
  invokeCommand<LifecycleQualityQueue>("development_lifecycle_quality_queue", { request });
export const acceptLifecycleFeature = (workspaceProjectId: string, featureId: string, input: {
  operationId: string; expectedRevision: number; criteriaVersion: string; scopeVersion: string;
  codeSnapshot: string; results: LifecycleCriterionResult[];
}) => invokeCommand<string>("development_lifecycle_accept", { workspaceProjectId, featureId, input });

export type LifecycleReleaseKind = "feature" | "bug" | "deliverable" | "build";
export interface LifecycleReleaseItem { kind: LifecycleReleaseKind; id: string; title: string; detail: string;
  trace: { kind: string; id: string; title: string; detail: string }[] }
export interface LifecycleRelease {
  id: string; version: string; targetDate: string | null; notes: string; knownIssues: string; revision: number;
  status: "draft" | "published" | "withdrawn"; items: LifecycleReleaseItem[];
  events: { kind: string; target: string; method: string; evidence: string; actor: string; at: string }[];
  retros: { problem: string; cause: string; action: string; issueId: string | null; planningProjectId: string | null; at: string }[];
}
export interface LifecycleReleases {
  releases: LifecycleRelease[]; deliverables: { id: string; title: string; detail: string }[];
  builds: { id: string; title: string; detail: string }[]; truncated: boolean; readOnly: boolean; nextBeforeId: string | null;
}
export type LifecycleReleaseAction =
  | { kind: "create"; operationId: string; version: string; targetDate: string | null; notes: string; knownIssues: string;
      items: { kind: LifecycleReleaseKind; id: string }[] }
  | { kind: "edit"; operationId: string; releaseId: string; expectedRevision: number; version: string;
      targetDate: string | null; notes: string; knownIssues: string; items: { kind: LifecycleReleaseKind; id: string }[] }
  | { kind: "publish" | "withdraw"; operationId: string; releaseId: string; expectedRevision: number;
      target: string; method: string; evidence: string }
  | { kind: "feedback"; operationId: string; releaseId: string; expectedRevision: number; planningProjectId: string;
      problem: string; cause: string; action: string; issueKind: "bug" | "improvement" };
export const queryLifecycleReleases = (workspaceProjectId: string, options: { releaseId?: string; beforeId?: string } = {}) =>
  invokeCommand<LifecycleReleases>("development_lifecycle_releases", { workspaceProjectId, ...options });
export const writeLifecycleRelease = (workspaceProjectId: string, action: LifecycleReleaseAction) =>
  invokeCommand<string>("development_lifecycle_write_release", { workspaceProjectId, action });
