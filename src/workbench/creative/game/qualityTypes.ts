//! 对象测试与验收契约：只包含事实模型、枚举和显示标签，原 types.ts 保留兼容出口。
import type { GameContentDesignVersionStatus, GameTestResult } from "./types";
import type { GameArtifactCheck, GameArtifactStatus } from "./artifactCheck";

/** W5a 对象测试用例：绑定对象与可选已批准设计版本；运行只追加。 */
export type GameContentTestCaseStatus = "active" | "archived";

export interface GameContentTestCase {
  automationKind?: "manual" | "artifact_sha256";
  id: string;
  projectId: string;
  objectId: string;
  designVersionId: string | null;
  designVersionNo: number | null;
  designVersionStatus: GameContentDesignVersionStatus | null;
  title: string;
  precondition: string;
  steps: string;
  expected: string;
  platform: string;
  mandatory: boolean;
  status: GameContentTestCaseStatus;
  revision: number;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface GameContentTestCaseList {
  cases: GameContentTestCase[];
  total: number;
}

export interface GameContentTestCaseInput {
  projectId: string;
  objectId: string;
  caseId?: string | null;
  expectedRevision?: number | null;
  designVersionId?: string | null;
  title: string;
  precondition?: string | null;
  steps: string;
  expected: string;
  platform?: string | null;
  mandatory?: boolean;
  note?: string | null;
}

export type GameTestRunSource = "manual" | "automated" | "imported";

export interface GameContentTestRun {
  artifactCheck?: GameArtifactCheck | null;
  trust?: "manual" | "imported" | "controlled" | "legacy_unverified";
  executionRequestId?: string | null;
  executorId?: string | null;
  externalSource?: string | null;
  externalRecordId?: string | null;
  id: string;
  projectId: string;
  objectId: string;
  caseId: string;
  caseTitle: string;
  caseRevision: number;
  caseMandatory: boolean;
  designVersionId: string | null;
  designVersionNo: number | null;
  designVersionStatus: GameContentDesignVersionStatus | null;
  buildId: string;
  buildExists: boolean;
  buildTarget: string | null;
  buildStatus: string | null;
  result: GameTestResult;
  actualResult: string;
  evidenceAssetId: string | null;
  evidenceAssetName: string | null;
  evidenceAssetPath: string | null;
  evidenceAssetStatus: "available" | "missing" | null;
  evidenceTimecode: string;
  source: GameTestRunSource;
  executedBy: string;
  executedAt: string;
  environment: string;
  itemId: string | null;
  itemTitle: string | null;
  itemStatus: string | null;
  itemExists: boolean;
  note: string;
  createdAt: string;
}

export interface GameContentTestRunList {
  runs: GameContentTestRun[];
  total: number;
}

export interface GameContentTestRunInput {
  projectId: string;
  objectId: string;
  caseId: string;
  expectedCaseRevision: number;
  buildId: string;
  result: GameTestResult;
  actualResult?: string | null;
  evidenceAssetId?: string | null;
  evidenceTimecode?: string | null;
  source?: GameTestRunSource;
  executedBy?: string | null;
  executedAt: string;
  environment?: string | null;
  itemId?: string | null;
  note?: string | null;
}

export const GAME_TEST_RUN_SOURCES: ReadonlyArray<{
  value: GameTestRunSource;
  label: string;
}> = [
  { value: "manual", label: "人工执行" },
  { value: "automated", label: "自动化执行" },
  { value: "imported", label: "外部导入" },
];

/** W5b：对象级验收门禁状态。waived 不计为 pass；P0 不允许豁免。 */
export type GameAcceptanceGateStatus =
  | "pass"
  | "fail"
  | "blocked"
  | "not_tested"
  | "stale"
  | "waived";

export type GameAcceptanceConclusion = "approved" | "rejected";
export type GameAcceptanceBlockerSeverity = "P0" | "P1" | "P2" | "P3";
export type GameAcceptanceBlockerStatus = "open" | "resolved";
export type GameAcceptanceWaiverTarget = "test_case" | "blocker";

export interface GameAcceptanceGateCase {
  caseId: string;
  title: string;
  mandatory: boolean;
  caseRevision: number;
  designVersionId: string | null;
  designVersionNo: number | null;
  status: GameAcceptanceGateStatus;
  reason: string;
  runId: string | null;
  runResult: GameTestResult | null;
  runCaseRevision: number | null;
  runDesignVersionId: string | null;
  runExecutedAt: string | null;
  evidenceAssetId: string | null;
  evidenceAssetName: string | null;
  evidenceStatus: GameArtifactStatus;
  waiverId: string | null;
  waiverExpiresAt: string | null;
}

export interface GameAcceptanceGateBlocker {
  id: string;
  severity: GameAcceptanceBlockerSeverity;
  title: string;
  status: "open" | "waived";
  reason: string;
  itemId: string | null;
  itemTitle: string | null;
  itemExists: boolean;
  waiverId: string | null;
  waiverExpiresAt: string | null;
}

export interface GameAcceptanceGateWaiver {
  id: string;
  targetType: GameAcceptanceWaiverTarget;
  targetId: string;
  reason: string;
  approvedBy: string;
  expiresAt: string;
}

export interface GameAcceptanceGateSummary {
  totalCases: number;
  mandatoryTotal: number;
  optionalTotal: number;
  pass: number;
  fail: number;
  blocked: number;
  notTested: number;
  stale: number;
  waived: number;
  p0Open: number;
  p1Open: number;
  p1Waived: number;
}

export interface GameAcceptanceGateSnapshot {
  schemaVersion: number;
  objectId: string;
  designVersionId: string;
  buildId: string;
  computedAt: string;
  status: GameAcceptanceGateStatus;
  approvable: boolean;
  reasons: string[];
  cases: GameAcceptanceGateCase[];
  blockers: GameAcceptanceGateBlocker[];
  waivers: GameAcceptanceGateWaiver[];
  summary: GameAcceptanceGateSummary;
}

export interface GameAcceptanceDecision {
  id: string;
  projectId: string;
  objectId: string;
  designVersionId: string;
  designVersionNo: number | null;
  designVersionStatus: GameContentDesignVersionStatus | null;
  buildId: string;
  buildExists: boolean;
  buildTarget: string | null;
  buildStatus: string | null;
  conclusion: GameAcceptanceConclusion;
  gateStatus: GameAcceptanceGateStatus;
  scope: string;
  rationale: string;
  decidedBy: string;
  decidedAt: string;
  gateSummary: GameAcceptanceGateSummary;
  reasons: string[];
  snapshotValid: boolean;
  currentValid?: boolean;
  invalidReasons?: string[];
  releaseCount: number;
  createdAt: string;
}

export interface GameAcceptanceBlocker {
  id: string;
  projectId: string;
  objectId: string;
  severity: GameAcceptanceBlockerSeverity;
  title: string;
  detail: string;
  itemId: string | null;
  itemTitle: string | null;
  itemStatus: string | null;
  itemExists: boolean;
  status: GameAcceptanceBlockerStatus;
  resolution: string;
  resolvedAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface GameAcceptanceWaiverRecord {
  id: string;
  projectId: string;
  objectId: string;
  targetType: GameAcceptanceWaiverTarget;
  targetId: string;
  targetTitle: string | null;
  targetExists: boolean;
  reason: string;
  approvedBy: string;
  expiresAt: string;
  active: boolean;
  revokedAt: string | null;
  createdAt: string;
}

export interface GameReleaseRef {
  id: string;
  projectId: string;
  objectId: string;
  decisionId: string;
  releaseName: string;
  channel: string;
  url: string;
  note: string;
  createdAt: string;
}

export interface GameAcceptanceOverview {
  selectedDesignVersionId: string | null;
  selectedBuildId: string | null;
  gate: GameAcceptanceGateSnapshot | null;
  decisions: GameAcceptanceDecision[];
  blockers: GameAcceptanceBlocker[];
  waivers: GameAcceptanceWaiverRecord[];
  releaseRefs: GameReleaseRef[];
}

export interface GameAcceptanceDecisionInput {
  projectId: string;
  objectId: string;
  designVersionId: string;
  buildId: string;
  conclusion: GameAcceptanceConclusion;
  scope?: string;
  rationale: string;
  decidedBy: string;
  decidedAt?: string;
}

export interface GameAcceptanceBlockerInput {
  projectId: string;
  objectId: string;
  blockerId?: string | null;
  expectedRevision?: number | null;
  severity: GameAcceptanceBlockerSeverity;
  title: string;
  detail?: string;
  itemId?: string | null;
  status?: GameAcceptanceBlockerStatus;
  resolution?: string;
}

export interface GameAcceptanceWaiverInput {
  projectId: string;
  objectId: string;
  targetType: GameAcceptanceWaiverTarget;
  targetId: string;
  reason: string;
  approvedBy: string;
  expiresAt: string;
}

export interface GameReleaseRefInput {
  projectId: string;
  objectId: string;
  decisionId: string;
  releaseName: string;
  channel?: string;
  url?: string;
  note?: string;
}

export const GAME_ACCEPTANCE_GATE_STATUSES: ReadonlyArray<{
  value: GameAcceptanceGateStatus;
  label: string;
}> = [
  { value: "pass", label: "通过" },
  { value: "fail", label: "失败" },
  { value: "blocked", label: "阻塞" },
  { value: "not_tested", label: "未测试" },
  { value: "stale", label: "结果过期" },
  { value: "waived", label: "已豁免" },
];

export const GAME_ACCEPTANCE_CONCLUSIONS: ReadonlyArray<{
  value: GameAcceptanceConclusion;
  label: string;
}> = [
  { value: "approved", label: "批准" },
  { value: "rejected", label: "拒绝" },
];

export const GAME_ACCEPTANCE_BLOCKER_SEVERITIES: ReadonlyArray<{
  value: GameAcceptanceBlockerSeverity;
  label: string;
  hint: string;
}> = [
  { value: "P0", label: "P0", hint: "数据丢失、泄露、崩溃或核心不可用，阻止发布且不可豁免" },
  { value: "P1", label: "P1", hint: "主要功能或严重仓库/数据风险，默认阻止，可显式豁免" },
  { value: "P2", label: "P2", hint: "边界、次要错误或文档偏差，不阻断发布" },
  { value: "P3", label: "P3", hint: "低风险体验或格式问题，不阻断发布" },
];

export function gameAcceptanceGateStatusLabel(value: string): string {
  return GAME_ACCEPTANCE_GATE_STATUSES.find((row) => row.value === value)?.label ?? value;
}

export function gameAcceptanceConclusionLabel(value: string): string {
  return GAME_ACCEPTANCE_CONCLUSIONS.find((row) => row.value === value)?.label ?? value;
}

export function gameAcceptanceBlockerSeverityLabel(value: string): string {
  return GAME_ACCEPTANCE_BLOCKER_SEVERITIES.find((row) => row.value === value)?.label ?? value;
}

export function gameAcceptanceWaiverTargetLabel(value: string): string {
  return value === "test_case" ? "测试用例" : value === "blocker" ? "阻断项" : value;
}

export function gameTestRunSourceLabel(value: string): string {
  return GAME_TEST_RUN_SOURCES.find((row) => row.value === value)?.label ?? value;
}

export function gameContentTestCaseStatusLabel(value: string): string {
  return value === "archived" ? "已归档" : "启用";
}
