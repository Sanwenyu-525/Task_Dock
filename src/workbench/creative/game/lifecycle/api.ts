import { creativeInvoke } from "../../ipc";
import type { ReleaseScopeGate } from "./releaseScopeApi";

export const evidenceLabels = {
  brief: "立项简报", design: "设计基线", build: "构建记录", test: "测试结果",
  release_plan: "发布计划", release_receipt: "发布回执", operations: "运营复盘", feedback: "反馈",
} as const;
export type EvidenceKind = keyof typeof evidenceLabels;
export type Stage = "concept" | "pre_production" | "prototype" | "vertical_slice" | "production"
  | "alpha" | "beta" | "release" | "live_ops" | "retired";

export interface Requirement {
  kind: string;
  label: string;
  met: boolean;
  reason: string;
  evidenceIds: string[];
  blockers?: { id: string; objectId: string; objectTitle: string; title: string; severity: "P0" | "P1" }[];
}
export interface Gate {
  nextStage: Stage | null;
  ready: boolean;
  reviewLabel: string;
  requirements: Requirement[];
  releaseScope?: ReleaseScopeGate;
}
export interface Evidence {
  id: string;
  stage: Stage;
  iteration: number;
  kind: EvidenceKind;
  title: string;
  details: string;
  source: string;
  referenceId: string | null;
  occurredAt: string;
  recordedAt: string;
  recordedBy: string;
  version: string | null;
  channel: string | null;
  rollbackPlan: string | null;
  artifactRef: string | null;
  artifactSha256: string | null;
}
export interface Activity {
  revision: number;
  type: "evidence_recorded" | "stage_approved" | "changes_requested" | "release_approved" | "iteration_started";
  fromStage: Stage;
  toStage: Stage;
  iteration: number;
  reason: string;
  actor: string;
  createdAt: string;
  evidenceId: string | null;
  feedbackId: string | null;
  itemId: string | null;
  gate: Gate | null;
}
export interface Lifecycle {
  projectId: string;
  stage: Stage;
  iteration: number;
  revision: number;
  readOnly: boolean;
  stages: { id: Stage; label: string }[];
  gate: Gate;
  evidence: Evidence[];
  activity: Activity[];
}
export type RecordEvidence = {
  type: "record_evidence";
  kind: EvidenceKind;
  title: string;
  details: string;
  source: string;
  referenceId?: string;
  occurredAt?: string;
  version?: string;
  channel?: string;
  rollbackPlan?: string;
  artifactRef?: string;
  artifactSha256?: string;
};
export type LifecycleAction = RecordEvidence
  | { type: "review_stage"; decision: "approve" | "revise"; reason: string }
  | { type: "start_iteration"; targetStage: Stage; reason: string; feedbackId?: string; itemId?: string };

export const getLifecycle = (projectId: string) =>
  creativeInvoke<Lifecycle>("game_lifecycle_get", { projectId });
export const applyLifecycle = (projectId: string, expectedRevision: number, action: LifecycleAction,
  scopeExpectation?: { scopeId: string; scopeRevision: number }) =>
  creativeInvoke<Lifecycle>("game_lifecycle_apply", { projectId, expectedRevision, action, ...(scopeExpectation ? { scopeExpectation } : {}) });
export interface JournalPage {
  activity: Activity[];
  evidence: Evidence[];
  nextBeforeRevision: number | null;
}
export const getOlderActivity = (projectId: string, beforeRevision: number) =>
  creativeInvoke<JournalPage>("game_lifecycle_history", { projectId, beforeRevision });

export function stageLabel(data: Lifecycle, stage: Stage) {
  return data.stages.find((s) => s.id === stage)?.label ?? stage;
}

export function isEvidenceKind(value: string): value is EvidenceKind {
  return Object.hasOwn(evidenceLabels, value);
}
