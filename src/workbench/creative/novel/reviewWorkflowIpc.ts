import { creativeInvoke } from "../ipc";
import type { ReviewIssueStatus } from "./revisionsReview";

export type ReviewWorkflowAction = "start" | "manual_review" | "reopen";
export type ReviewWorkflowKind = "revision_started" | "manual_review_passed" | "manual_review_failed" | "reopened";
export type ReviewWorkflowOutcome = "passed" | "failed";
export type ReviewVerificationState = "unreviewed" | "in_progress" | "failed" | "passed" | "stale" | "manual_fixed";
export type ReviewWorkflowEvidence = {
  chapterId: string;
  chapterTitle: string;
  chapterRevision: number;
  contentSha256: string;
  revisionId: string;
  revisionNo: number;
};
export type ReviewWorkflowCurrentEvidence = Omit<ReviewWorkflowEvidence, "revisionId" | "revisionNo"> & {
  revisionId: string | null;
  revisionNo: number | null;
  willCreateSnapshot: boolean;
};
export type ReviewWorkflowContinuityObservation = {
  observationId: string;
  findingId: string;
  runId: string;
  baselineId: string;
  sequence: number;
  outcome: "matched" | "not_matched";
  coverage: "structured_rules";
  ruleId: string;
  ruleVersion: number;
  ruleTitle: string;
  createdAt: string;
  createdBy: string;
};
export type ReviewWorkflowContext = {
  version: 1;
  cycleNo: number;
  assigneeLabel: string | null;
  actorKind: string;
  actorLabel: string;
  before: ReviewWorkflowEvidence | null;
  after: ReviewWorkflowEvidence | null;
  outcome: ReviewWorkflowOutcome | null;
  continuityObservation?: ReviewWorkflowContinuityObservation | null;
};
export type ReviewWorkflowEntry = {
  id: string;
  kind: ReviewWorkflowKind;
  fromStatus: ReviewIssueStatus;
  toStatus: ReviewIssueStatus;
  reason: string;
  changedAt: string;
  context: ReviewWorkflowContext;
  beforeAvailable: boolean;
  afterAvailable: boolean;
  afterMatchesCurrent: boolean;
};
export type ReviewWorkflowSnapshot = {
  projectId: string;
  issueId: string;
  issueRevision: number;
  issueStatus: ReviewIssueStatus;
  currentCycleNo: number;
  activeCycleNo: number | null;
  verificationState: ReviewVerificationState;
  assigneeLabel: string | null;
  currentEvidence: ReviewWorkflowCurrentEvidence | null;
  entries: ReviewWorkflowEntry[];
};
type IssueInput = { issueId: string; expectedIssueRevision: number; requestId: string; confirm: true };
type ChapterInput = { chapterId: string; expectedChapterRevision: number; expectedContentSha256: string };
export type ReviewWorkflowStartInput = IssueInput & ChapterInput & { assigneeLabel?: string; reason: string };
export type ReviewWorkflowReviewInput = IssueInput & ChapterInput & { cycleNo: number; outcome: ReviewWorkflowOutcome; conclusion: string; observationId?: string | null };
export type ReviewWorkflowReopenInput = IssueInput & { assigneeLabel?: string; reason: string };
export type ReviewWorkflowActionResult = {
  issueId: string;
  issueRevision: number;
  historyId: string;
  cycleNo: number;
  kind: ReviewWorkflowKind;
  fromStatus: ReviewIssueStatus;
  toStatus: ReviewIssueStatus;
  context: ReviewWorkflowContext;
};

export const novelReviewWorkflowSnapshot = (projectId: string, issueId: string) =>
  creativeInvoke<ReviewWorkflowSnapshot>("novel_review_workflow_snapshot", { projectId, issueId });
export const novelReviewWorkflowEvidence = (projectId: string, issueId: string) =>
  creativeInvoke<ReviewWorkflowCurrentEvidence | null>("novel_review_workflow_evidence", { projectId, issueId });
export const novelReviewWorkflowStart = (projectId: string, input: ReviewWorkflowStartInput) =>
  creativeInvoke<ReviewWorkflowActionResult>("novel_review_workflow_start", { projectId, input });
export const novelReviewWorkflowReview = (projectId: string, input: ReviewWorkflowReviewInput) =>
  creativeInvoke<ReviewWorkflowActionResult>("novel_review_workflow_review", { projectId, input });
export const novelReviewWorkflowReopen = (projectId: string, input: ReviewWorkflowReopenInput) =>
  creativeInvoke<ReviewWorkflowActionResult>("novel_review_workflow_reopen", { projectId, input });
