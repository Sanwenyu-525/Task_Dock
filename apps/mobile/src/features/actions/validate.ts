// 远程动作的纯函数：URL 拼接、请求体校验、响应解析（无网络、无原生依赖，可单测）。
//
// 严格拒绝而不是「尽量修补」：动作会在桌面上真的执行，猜出来的目标 ID 或
// 状态只会让用户看到「以为成功了」的假象。

import { AppError } from "../../lib/errors";

import type {
  ActionRecord,
  ActionStatus,
  ActionType,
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

/** 由已配对连接的 baseUrl 拼出动作端点；尾斜杠统一去掉。 */
export function actionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+:\d+$/.test(trimmed)) {
    throw new AppError("validation", "桌面端连接地址不合法，请重新扫码配对");
  }
  return `${trimmed}/v1/actions`;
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

/** 是否已经进入终态（不再轮询）。 */
export function isTerminalStatus(status: ActionStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "rejected";
}