import { isRecord, isRevision, type DraftSlot } from "./issueDraftStorage";

type Values = {
  assignee: string; priority: string; tags: string[];
  deadline: string | null; severity: string | null; frequency: string | null;
};
export type FollowUpDraft = {
  revision: number;
  base: Values;
  edits: Values;
  tags: string;
  conflicts: (keyof Values)[];
  operationId?: string;
};

function validFields(value: unknown): value is Values {
  return isRecord(value) && typeof value.assignee === "string" && typeof value.priority === "string"
    && /^P[0-3]$/.test(value.priority) && Array.isArray(value.tags) && value.tags.every(tag => typeof tag === "string")
    && (value.deadline === null || typeof value.deadline === "string")
    && (value.severity === null || typeof value.severity === "string")
    && (value.frequency === null || typeof value.frequency === "string");
}

function validOperation(value: unknown) {
  return value === undefined || (typeof value === "string" && value.trim().length > 0 && value.length <= 128);
}

export function isFollowUpDraft(value: unknown): value is FollowUpDraft {
  return isRecord(value) && isRevision(value.revision) && validFields(value.base) && validFields(value.edits)
    && typeof value.tags === "string" && validOperation(value.operationId)
    && Array.isArray(value.conflicts) && value.conflicts.every(k =>
      ["assignee", "priority", "tags", "severity", "frequency", "deadline"].includes(k));
}

export type BatchTarget = { id: string; planId: string; revision: number };
export type BatchDraft = {
  targets: BatchTarget[];
  owner: string;
  priority: string;
  operationId?: string;
  filter: { kind: string; queue: string; severity: string; sort: string; query: string; page: number };
  filterOwner: string;
};

export function isBatchDraft(value: unknown): value is BatchDraft {
  if (!isRecord(value) || !Array.isArray(value.targets) || !isRecord(value.filter)) return false;
  const filter = value.filter;
  return value.targets.length > 0 && value.targets.length <= 40 &&
    value.targets.every(t => isRecord(t) && typeof t.id === "string" && !!t.id && typeof t.planId === "string" && !!t.planId && isRevision(t.revision))
    && new Set(value.targets.map(t => t.id)).size === value.targets.length
    && typeof value.owner === "string" && typeof value.priority === "string" && (!value.priority || /^P[0-3]$/.test(value.priority))
    && typeof value.filterOwner === "string" && validOperation(value.operationId)
    && ["kind","queue","severity","sort","query"].every(k => typeof filter[k] === "string") && isRevision(filter.page);
}

// Keep the same ID only for the original selection, revisions, and unmodified form.
export function preparePoolWrite<T extends { operationId?: string }>(slot: DraftSlot<T>, value: T, generated: string) {
  const previous = slot.saved;
  const same = previous && JSON.stringify({ ...previous, operationId: undefined }) === JSON.stringify(value);
  const operationId = same && previous.operationId || generated;
  if (!slot.write({ ...value, operationId })) throw new Error("未能保留本次请求，尚未提交。");
  return { operationId, clear: slot.receipt() };
}
