import { invokeCommand } from "./errors";

export interface GitReviewTarget {
  workspaceProjectId: string;
  taskId: string;
  handoffId?: string;
  reportId?: string;
}
export interface GitReviewSelection {
  target: GitReviewTarget;
  devProjectId: string;
  integrationTaskId: string;
}
export interface GitReviewRepository {
  devProjectId: string;
  name: string;
  rootPath: string;
}
export interface GitReviewCandidate {
  integrationTaskId: string;
  module: string;
  owner: string;
  fromCommit: string;
  toCommit: string;
  ledgerDigest: string;
}
export interface GitReviewSnapshot {
  target: GitReviewTarget;
  taskTitle: string;
  taskRevision: string;
  reportSummary: string | null;
  repository: GitReviewRepository;
  candidate: GitReviewCandidate;
  files: { status: string; path: string }[];
  filesTruncated: boolean;
}
export interface GitReviewReceipt {
  operationId: string;
  confirmedAt: string;
  snapshot: GitReviewSnapshot;
}
export interface GitReviewPage {
  target: GitReviewTarget;
  readOnly: boolean;
  repositories: GitReviewRepository[];
  selectedDevProjectId: string | null;
  candidates: GitReviewCandidate[];
  candidatesTruncated: boolean;
  candidatesSkipped: number;
  candidatesUnavailable: string | null;
  history: GitReviewReceipt[];
  historyTruncated: boolean;
}
export interface GitReviewPreview {
  snapshot: GitReviewSnapshot;
  previewToken: string;
  expiresAt: string;
}
export interface ConfirmGitReview {
  selection: GitReviewSelection;
  previewToken: string;
  operationId: string;
  confirmed: true;
}

export const readGitReviews = (request: { target: GitReviewTarget; devProjectId?: string }) =>
  invokeCommand<GitReviewPage>("development_lifecycle_git_reviews", { request });
export const previewGitReview = (selection: GitReviewSelection) =>
  invokeCommand<GitReviewPreview>("development_lifecycle_preview_git_review", { selection });
export const confirmGitReview = (request: ConfirmGitReview) =>
  invokeCommand<GitReviewReceipt>("development_lifecycle_confirm_git_review", { request });
