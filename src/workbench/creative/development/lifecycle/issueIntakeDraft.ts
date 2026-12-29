import { EMPTY_ISSUE_DRAFT, ISSUE_KIND_LABEL, type IssueDraft } from "../../../../components/collab/IssueFields";
import { isRecord, replaceDraft } from "./issueDraftStorage";

export interface SavedIntake {
  planId: string;
  draft: IssueDraft;
  requestId: string;
  scope?: string;
  pending?: boolean;
}

export function isIssueDraft(value: unknown): value is IssueDraft {
  return isRecord(value) && Object.keys(EMPTY_ISSUE_DRAFT).every(k => typeof value[k] === "string")
    && typeof value.kind === "string" && Object.hasOwn(ISSUE_KIND_LABEL, value.kind)
    && typeof value.priority === "string" && /^P[0-3]$/.test(value.priority);
}

export function intakeKey(root: string, bug: boolean) {
  return "development.intake.v1." + JSON.stringify([root, bug]);
}

export function readIntake(key: string | null, bug: boolean) {
  let raw: string | null = null;
  let saved: SavedIntake | null = null;
  if (key) {
    try {
      raw = localStorage.getItem(key);
      const value = raw && JSON.parse(raw);
      // 早期保存的草稿没有负责人和影响范围。
      if (value?.draft) value.draft = { assignee: "", impact: "", ...value.draft };
      if (value && typeof value.planId === "string" && typeof value.requestId === "string" && value.requestId.trim()
        && (value.scope === undefined || value.scope === key) && (value.pending === undefined || typeof value.pending === "boolean")
        && isIssueDraft(value.draft) && (value.draft.kind === "bug") === bug) saved = value;
    } catch { /* 浏览器禁用存储时仍可正常录入。 */ }
  }
  return { raw, saved };
}

// 保存或删除前检查最近读取的副本，避免覆盖其他窗口的新草稿。
export function updateIntake(key: string, expected: string | null, value: SavedIntake | null) {
  return replaceDraft(key, expected, value ? JSON.stringify(value) : null);
}
