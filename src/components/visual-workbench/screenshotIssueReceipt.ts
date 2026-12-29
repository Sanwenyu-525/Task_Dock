/** Recover a confirmed issue ID after the separately idempotent evidence link fails. */
export interface ScreenshotReceipt {
  workspaceProjectId: string;
  documentId: string;
  planningProjectId: string;
  revision: number;
  version: number;
  issueId: string;
}
export const screenshotReceiptKey = (workspaceProjectId: string, documentId: string) =>
  "visual.screenshotIssue.receipt.v1." + JSON.stringify([workspaceProjectId, documentId]);

export function validScreenshotReceipt(value: unknown, workspaceProjectId: string, documentId: string): value is ScreenshotReceipt {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ScreenshotReceipt>;
  return item.workspaceProjectId === workspaceProjectId && item.documentId === documentId &&
    typeof item.planningProjectId === "string" && Boolean(item.planningProjectId.trim()) &&
    Number.isSafeInteger(item.revision) && (item.revision ?? -1) >= 0 &&
    Number.isSafeInteger(item.version) && (item.version ?? -1) >= 0 &&
    typeof item.issueId === "string" && Boolean(item.issueId.trim());
}

export function readScreenshotReceipt(key: string, workspaceProjectId: string, documentId: string): ScreenshotReceipt | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return validScreenshotReceipt(value, workspaceProjectId, documentId) ? value : null;
  } catch { return null; }
}

export function saveScreenshotReceipt(key: string, value: ScreenshotReceipt): boolean {
  try {
    const old = localStorage.getItem(key);
    const serialized = JSON.stringify(value);
    if (old && old !== serialized) return false;
    localStorage.setItem(key, serialized);
    return true;
  } catch { return false; }
}

export function clearScreenshotReceipt(key: string, value: ScreenshotReceipt): void {
  try {
    if (localStorage.getItem(key) === JSON.stringify(value)) localStorage.removeItem(key);
  } catch { /* Retrying an already-committed link returns the same row. */ }
}
