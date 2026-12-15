import type { IssueCreateResult } from "../../../lib/collab";
import type { LifecycleIssueInput, LifecycleIssuePreview } from "../../../lib/developmentLifecycle";
import { creativeInvoke } from "../ipc";

export interface FailureRef {
  workspaceProjectId: string;
  runId: string;
  assertionName: string;
}

interface BugTarget {
  bugId: string;
  planningProjectId: string;
}

export interface LinkedBug extends BugTarget {
  title: string;
  priority: string;
  revision: number;
  status: string;
  resolution: string;
  linkedAt: string;
  verification: { evidenceId: string; title: string; verifiedAt: string } | null;
}

interface LinkRequest extends BugTarget {
  failure: FailureRef;
  expectedRevision: number;
  operationId: string;
  confirmed: true;
}

interface FailureSource {
  failure: FailureRef;
  linkedAt: string;
  observedAt: string;
  devProjectId: string;
  buildId: string;
  commit: string;
  artifactName: string;
  artifactSha256: string;
  reportFile: string;
  reportSha256: string;
}

export const readFailureBugs = (failure: FailureRef) =>
  creativeInvoke<{ failure: FailureRef; bugs: LinkedBug[]; truncated: boolean; readOnly: boolean }>(
    "development_failure_bugs", { failure });
export const readBugFailures = (workspaceProjectId: string, bugId: string) =>
  creativeInvoke<BugTarget & { workspaceProjectId: string; sources: FailureSource[]; unavailable: number; truncated: boolean }>(
    "development_bug_failures", { workspaceProjectId, bugId });
export const linkFailureBug = (request: LinkRequest) =>
  creativeInvoke<BugTarget & { failure: FailureRef; linkedAt: string }>("development_failure_bug_link", { request });
export const previewFailureBug = (failure: FailureRef, planningProjectId: string, input: LifecycleIssueInput) =>
  creativeInvoke<LifecycleIssuePreview>("development_failure_bug_preview", { failure, planningProjectId, input });
export const createFailureBug = (failure: FailureRef, planningProjectId: string, input: LifecycleIssueInput,
  confirmation: { previewToken: string; confirmed: true }) =>
  creativeInvoke<IssueCreateResult>("development_failure_bug_create", { failure, planningProjectId, input, confirmation });
