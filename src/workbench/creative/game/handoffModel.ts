//! W6 交接区的纯函数与草稿模型；不依赖 React，不执行 IPC。

import type { WorkspaceItem } from "../../../lib/bridge";
import type {
  GameContentDesignVersion,
  GameDeliveryReport,
  GameDeliveryResult,
  GameDeliveryVerificationOutcome,
  GameHandoff,
  GameHandoffContextSnapshot,
} from "./types";

export interface HandoffCreateDraft {
  taskItemId: string;
  designVersionId: string;
  targetAgentId: string;
  summary: string;
  goals: string;
  nonGoals: string;
  allowedScope: string;
  acceptanceCriteria: string;
  forbiddenActions: string;
  contextBudget: string;
  authorizedRefIds: string[];
  createdBy: string;
}

export interface DeliveryDraft {
  result: GameDeliveryResult;
  summary: string;
  completedItems: string;
  changedFiles: string;
  commitRefs: string;
  testCommands: string;
  testResults: string;
  evidence: string;
  unverifiedScope: string;
  deviations: string;
  risks: string;
  rollbackPlan: string;
  submittedBy: string;
}

export interface VerifyDraft {
  outcome: GameDeliveryVerificationOutcome;
  note: string;
  verifiedBy: string;
}

export function newRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `handoff-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function formatTime(value: string): string {
  if (!value) return "未记录时间";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString("zh-CN", { hour12: false });
}

export function statusTone(status: string): string {
  switch (status) {
    case "verified":
      return "verified";
    case "rejected":
      return "rejected";
    case "delivered":
      return "delivered";
    case "cancelled":
      return "cancelled";
    default:
      return "ready";
  }
}

export function contextOf(handoff: GameHandoff): GameHandoffContextSnapshot | null {
  const snapshot = handoff.contextSnapshot;
  if (!snapshot || typeof snapshot !== "object") return null;
  return snapshot;
}

export function defaultCreateDraft(
  approvedVersions: GameContentDesignVersion[],
  items: WorkspaceItem[],
): HandoffCreateDraft {
  const active = items.filter((item) => item.status !== "archived");
  return {
    taskItemId: active[0]?.id ?? "",
    designVersionId: approvedVersions[0]?.id ?? "",
    targetAgentId: "",
    summary: "",
    goals: "",
    nonGoals: "",
    allowedScope: "",
    acceptanceCriteria: "",
    forbiddenActions: "",
    contextBudget: "8000",
    authorizedRefIds: [],
    createdBy: "本地交接人",
  };
}

export function defaultDeliveryDraft(handoff: GameHandoff): DeliveryDraft {
  return {
    result: "completed",
    summary: "",
    completedItems: "",
    changedFiles: "",
    commitRefs: "",
    testCommands: "",
    testResults: "",
    evidence: "",
    unverifiedScope: "无",
    deviations: "",
    risks: "",
    rollbackPlan: "",
    submittedBy: handoff.targetAgentId || "本地执行者",
  };
}

export function defaultVerifyDraft(report: GameDeliveryReport | null): VerifyDraft {
  return {
    outcome: "verified",
    note: "",
    verifiedBy: report?.submittedBy === "本地验收人" ? "第二验收人" : "本地验收人",
  };
}
