import type { TaskExecutionWrite } from "../../../lib/developmentTaskExecution";

type Scope = Pick<TaskExecutionWrite, "workspaceProjectId" | "taskId">;
export const executionPendingKey = (scope: Scope) =>
  "development.taskExecution.pending.v1." + JSON.stringify(["local-ui", scope.workspaceProjectId, scope.taskId]);

const nonempty = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const exactKeys = (value: object, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const strings = (value: unknown) => Array.isArray(value) && value.length <= 50 && value.every(v => typeof v === "string" && [...v].length <= 500);

function valid(value: unknown, scope: Scope): value is TaskExecutionWrite {
  if (!value || typeof value !== "object" || !exactKeys(value, ["workspaceProjectId", "taskId", "operationId", "expectedTaskRevision", "action"])) return false;
  const request = value as Partial<TaskExecutionWrite>;
  if (request.workspaceProjectId !== scope.workspaceProjectId || request.taskId !== scope.taskId ||
      !nonempty(request.operationId) || !nonempty(request.expectedTaskRevision) || !request.action) return false;
  const action = request.action;
  if (typeof action !== "object") return false;
  if (action.kind === "assign") return exactKeys(action, ["kind", "agentRowId", "summary", "nextSteps"]) &&
    nonempty(action.agentRowId) && nonempty(action.summary) && [...action.summary].length <= 2000 &&
    strings(action.nextSteps) && action.nextSteps.length > 0 && action.nextSteps.every(nonempty);
  if (!["accept", "cancel", "complete", "report"].includes(action.kind) || !nonempty(action.handoffId) ||
      !Number.isSafeInteger(action.baseRevision) || action.baseRevision < 0) return false;
  if (action.kind !== "report") return exactKeys(action, ["kind", "handoffId", "baseRevision"]);
  return exactKeys(action, ["kind", "handoffId", "baseRevision", "result", "summary", "pendingItems", "completedItems", "filesChanged", "risks"]) &&
    ["partial", "blocked", "failed", "completed"].includes(action.result) && nonempty(action.summary) &&
    [...action.summary].length <= 4000 && [action.pendingItems, action.completedItems, action.filesChanged, action.risks].every(strings);
}

// Local WebView recovery journal. Never interpret a missing record as a negative server receipt.
export function readExecutionPending(scope: Scope): TaskExecutionWrite | null {
  const raw = localStorage.getItem(executionPendingKey(scope));
  if (raw === null) return null;
  const request: unknown = JSON.parse(raw);
  if (!valid(request, scope)) throw new Error("本地原请求无法核对，请保留记录并检查交接历史。");
  return request;
}

export function saveExecutionPending(request: TaskExecutionWrite): void {
  if (!valid(request, request)) throw new Error("原请求格式无效。");
  const key = executionPendingKey(request);
  const raw = JSON.stringify(request);
  const existing = localStorage.getItem(key);
  if (existing !== null && existing !== raw) throw new Error("已有未核对的原请求，请重新打开执行交接。");
  localStorage.setItem(key, raw);
  if (localStorage.getItem(key) !== raw) throw new Error("无法保存原请求，请重新打开执行交接。");
}

export function clearExecutionPending(request: TaskExecutionWrite): void {
  const key = executionPendingKey(request);
  if (localStorage.getItem(key) === JSON.stringify(request)) localStorage.removeItem(key);
}
