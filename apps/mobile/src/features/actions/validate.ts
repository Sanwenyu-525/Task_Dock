// 远程动作的纯函数：URL 拼接、请求体校验、响应解析（无网络、无原生依赖，可单测）。
//
// 严格拒绝而不是「尽量修补」：动作会在桌面上真的执行，猜出来的目标 ID 或
// 状态只会让用户看到「以为成功了」的假象。

import { AppError } from "../../lib/errors";

import type {
  ActionCatalog,
  ActionRecord,
  ActionStatus,
  ActionType,
  CatalogScenario,
  CatalogWorkflow,
  SubmitActionInput,
  SubmitActionResult,
} from "./types";

/** 白名单。桌面端 `ActionKind::parse` 用同一份清单，两边必须一致。 */
export const ACTION_TYPES: readonly ActionType[] = [
  "workflow.run",
  "workflow.cancel",
  "scenario.launch",
  "clipboard.push",
] as const;

const ACTION_TYPE_SET = new Set<string>(ACTION_TYPES);
const STATUS_SET = new Set<string>(["running", "succeeded", "failed", "rejected"]);
const ACTION_ID_PATTERN = /^[0-9a-f]{32}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_TARGET_CHARS = 128;
const MAX_PUSH_CHARS = 100_000;
const MAX_CATALOG_NAME_CHARS = 200;

/** 已配对连接的根地址：只接受 https 且带端口的形状，尾斜杠统一去掉。 */
function normalizedBase(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+:\d+$/.test(trimmed)) {
    throw new AppError("validation", "桌面端连接地址不合法，请重新扫码配对");
  }
  return trimmed;
}

/** 由已配对连接的 baseUrl 拼出动作端点；尾斜杠统一去掉。 */
export function actionsUrl(baseUrl: string): string {
  return `${normalizedBase(baseUrl)}/v1/actions`;
}

/** 远程动作目录地址（与动作端点同源）。 */
export function catalogUrl(baseUrl: string): string {
  return `${normalizedBase(baseUrl)}/v1/catalog`;
}

/** 动作状态查询地址。 */
export function actionStatusUrl(baseUrl: string, actionId: string): string {
  if (!ACTION_ID_PATTERN.test(actionId)) {
    throw new AppError("validation", "动作 ID 不合法");
  }
  return `${actionsUrl(baseUrl)}/${actionId}`;
}

/** 幂等键格式校验（与桌面端 `valid_idempotency_key` 同规则）。 */
export function isValidIdempotencyKey(key: string): boolean {
  return IDEMPOTENCY_KEY_PATTERN.test(key);
}

/** 目标 ID 校验：非空、≤128 字符、不含控制字符。 */
export function isValidTarget(id: string): boolean {
  const trimmed = id.trim();
  if (!trimmed || trimmed.length > MAX_TARGET_CHARS) return false;
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f]/.test(trimmed);
}

function requireTarget(type: ActionType, id: string | undefined): string {
  const trimmed = (id ?? "").trim();
  if (!isValidTarget(trimmed)) {
    throw new AppError("validation", `${type} 需要一个合法的目标 ID（≤128 字符）`);
  }
  return trimmed;
}

/**
 * 构造请求体。与桌面端 `parse_request` 的规则对齐：
 * - workflow.* / scenario.launch：必须带 id，且不允许 payload；
 * - clipboard.push：不允许 id，payload.text 为 1–10 万字符。
 */
export function buildActionBody(input: SubmitActionInput): Record<string, unknown> {
  if (!ACTION_TYPE_SET.has(input.type)) {
    throw new AppError("validation", `不支持的动作类型：${String(input.type)}`);
  }
  const body: Record<string, unknown> = { type: input.type };

  if (input.type === "clipboard.push") {
    if (input.id !== undefined && input.id !== "") {
      throw new AppError("validation", "clipboard.push 不接受目标 ID，文本请放在 payload.text");
    }
    const text = input.payload?.text;
    if (typeof text !== "string" || text.length === 0) {
      throw new AppError("validation", "推送的文本不能为空");
    }
    if (text.length > MAX_PUSH_CHARS) {
      throw new AppError("validation", `推送的文本超过 ${MAX_PUSH_CHARS} 字符上限`);
    }
    body.payload = { text };
  } else {
    body.id = requireTarget(input.type, input.id);
    if (input.payload !== undefined) {
      throw new AppError("validation", `${input.type} 不接受 payload`);
    }
  }

  if (input.idempotencyKey !== undefined) {
    if (!isValidIdempotencyKey(input.idempotencyKey)) {
      throw new AppError("validation", "幂等键必须是 8–64 位字母/数字/下划线/连字符");
    }
    body.idempotency_key = input.idempotencyKey;
  }
  return body;
}

/** 解析单条动作记录；任何字段不合规都抛错，不返回半成品。 */
export function parseActionRecord(payload: unknown): ActionRecord {
  if (!payload || typeof payload !== "object") {
    throw new AppError("network", "桌面端返回的动作记录格式不正确");
  }
  const value = payload as Record<string, unknown>;
  const id = value.id;
  const type = value.type;
  const status = value.status;

  if (typeof id !== "string" || !ACTION_ID_PATTERN.test(id)) {
    throw new AppError("network", "桌面端返回的动作 ID 不合法");
  }
  if (typeof type !== "string" || !ACTION_TYPE_SET.has(type)) {
    throw new AppError("network", "桌面端返回的动作类型不在白名单内");
  }
  if (typeof status !== "string" || !STATUS_SET.has(status)) {
    throw new AppError("network", "桌面端返回的动作状态不合法");
  }

  const record: ActionRecord = {
    id,
    type: type as ActionType,
    status: status as ActionStatus,
    createdAt: typeof value.created_at === "string" ? value.created_at : "",
  };
  if (value.result && typeof value.result === "object") {
    record.result = value.result as Record<string, unknown>;
  }
  if (typeof value.error === "string" && value.error) record.error = value.error;
  if (typeof value.reason === "string" && value.reason) record.reason = value.reason;
  if (typeof value.finished_at === "string") record.finishedAt = value.finished_at;
  return record;
}

/** 解析提交响应（`{ action, deduplicated }`）。 */
export function parseSubmitResult(payload: unknown): SubmitActionResult {
  if (!payload || typeof payload !== "object") {
    throw new AppError("network", "桌面端返回的受理结果格式不正确");
  }
  const value = payload as Record<string, unknown>;
  return {
    action: parseActionRecord(value.action),
    deduplicated: value.deduplicated === true,
  };
}

/** 解析状态查询响应（`{ action }`）。 */
export function parseStatusResult(payload: unknown): ActionRecord {
  if (!payload || typeof payload !== "object") {
    throw new AppError("network", "桌面端返回的动作状态格式不正确");
  }
  const value = payload as Record<string, unknown>;
  return parseActionRecord(value.action);
}

/** 非负整数计数（缺失或类型不对返回 null，由调用方决定是否严格拒绝）。 */
function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/** 解析单条工作流目录项；字段不全就拒绝，不显示半条记录。 */
export function parseCatalogWorkflow(payload: unknown): CatalogWorkflow {
  if (!payload || typeof payload !== "object") {
    throw new AppError("network", "桌面端返回的工作流目录格式不正确");
  }
  const value = payload as Record<string, unknown>;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const stepCount = readCount(value.step_count);
  if (!isValidTarget(id) || !name || name.length > MAX_CATALOG_NAME_CHARS) {
    throw new AppError("network", "桌面端返回的工作流目录缺少合法的 ID 或名称");
  }
  if (typeof value.enabled !== "boolean" || stepCount === null) {
    throw new AppError("network", "桌面端返回的工作流目录缺少启用状态或步骤数");
  }
  return {
    id,
    name,
    description: typeof value.description === "string" ? value.description : "",
    enabled: value.enabled,
    stepCount,
  };
}

/** 解析单条场景目录项（应用路径 / 网址不会下发，只读计数）。 */
export function parseCatalogScenario(payload: unknown): CatalogScenario {
  if (!payload || typeof payload !== "object") {
    throw new AppError("network", "桌面端返回的场景目录格式不正确");
  }
  const value = payload as Record<string, unknown>;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const appCount = readCount(value.app_count);
  const urlCount = readCount(value.url_count);
  const folderCount = readCount(value.folder_count);
  if (!isValidTarget(id) || !name || name.length > MAX_CATALOG_NAME_CHARS) {
    throw new AppError("network", "桌面端返回的场景目录缺少合法的 ID 或名称");
  }
  if (appCount === null || urlCount === null || folderCount === null) {
    throw new AppError("network", "桌面端返回的场景目录缺少条目计数");
  }
  const scenario: CatalogScenario = { id, name, appCount, urlCount, folderCount };
  if (typeof value.icon === "string" && value.icon.trim()) scenario.icon = value.icon.trim();
  return scenario;
}

/** 解析目录响应（`{ workflows: [...], scenarios: [...] }`）。 */
export function parseCatalog(payload: unknown): ActionCatalog {
  if (!payload || typeof payload !== "object") {
    throw new AppError("network", "桌面端返回的远程动作目录格式不正确");
  }
  const value = payload as Record<string, unknown>;
  if (!Array.isArray(value.workflows) || !Array.isArray(value.scenarios)) {
    throw new AppError("network", "桌面端返回的远程动作目录缺少 workflows / scenarios");
  }
  return {
    workflows: value.workflows.map(parseCatalogWorkflow),
    scenarios: value.scenarios.map(parseCatalogScenario),
  };
}

let idempotencyCounter = 0;

/**
 * 为一次用户点击生成幂等键（8–64 位字母/数字/下划线/连字符）。
 * 同一次点击内的网络重试必须复用同一个键；用户再次点击则换新键。
 */
export function newIdempotencyKey(now: number = Date.now()): string {
  idempotencyCounter = (idempotencyCounter + 1) % 0xffff;
  const time = Math.floor(now).toString(36);
  const noise = Math.random().toString(36).slice(2, 10).replace(/[^a-z0-9]/g, "");
  const counter = idempotencyCounter.toString(36);
  const key = `${time}-${noise}-${counter}`;
  return isValidIdempotencyKey(key) ? key : `${key}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 是否已经进入终态（不再轮询）。 */
export function isTerminalStatus(status: ActionStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "rejected";
}