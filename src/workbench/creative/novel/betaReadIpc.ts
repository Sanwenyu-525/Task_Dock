import { creativeInvoke } from "../ipc";

export interface BetaReadRound {
  id: string;
  projectId: string;
  exportId: string;
  reader: string;
  createdAt: string;
}

export interface BetaReadFeedback {
  id: string;
  projectId: string;
  roundId: string;
  chapterId: string | null;
  title: string;
  body: string;
  createdAt: string;
  issueId: string | null;
  issueAvailable: boolean;
  sourceAvailable: boolean;
}

export interface BetaReadSnapshot {
  rounds: BetaReadRound[];
  feedback: BetaReadFeedback[];
}

export interface BetaReadIssueSource {
  roundId: string;
  feedbackId: string;
  exportId: string;
  reader: string;
  chapterTitle: string;
  revisionNo: number | null;
}

export const novelBetaReadSnapshot = (projectId: string) =>
  creativeInvoke<BetaReadSnapshot>("novel_beta_read_snapshot", { projectId });
export const novelBetaReadRoundCreate = (projectId: string, exportId: string, reader: string) =>
  creativeInvoke<BetaReadRound>("novel_beta_read_round_create", { projectId, exportId, reader });
export const novelBetaReadFeedbackCreate = (projectId: string, roundId: string, chapterId: string | null, title: string, body: string) =>
  creativeInvoke<BetaReadFeedback>("novel_beta_read_feedback_create", { projectId, roundId, chapterId, title, body });
export const novelBetaReadFeedbackConvert = (projectId: string, feedbackId: string, reviewRoundId: string) =>
  creativeInvoke<{ issueId: string; created: boolean }>("novel_beta_read_feedback_convert", { projectId, feedbackId, reviewRoundId });
export const novelBetaReadIssueSource = (projectId: string, issueId: string) =>
  creativeInvoke<BetaReadIssueSource | null>("novel_beta_read_issue_source", { projectId, issueId });
