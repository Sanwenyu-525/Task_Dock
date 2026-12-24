// 远程动作通道的 JS 侧编排：提交 → 轮询状态。
//
// 分工（docs/mobile/21-remote-actions.md）：
// - 白名单与参数校验在本地先做一遍（省一次往返，也避免把明显错误的请求发出去）；
// - 桌面端是唯一权威：它拒绝就是拒绝，手机端不重试、不猜；
// - 不做「假装成功」的降级：失败必须把桌面端给的错误码与原因带上去。

import { loadConnection, readToken } from "../../db/syncConnection";
import { AppError, toAppError } from "../../lib/errors";
import { createSecureFetch } from "../../lib/sync/secureFetch";

import type {
  ActionCatalog,
  ActionRecord,
  SubmitActionInput,
  SubmitActionResult,
} from "./types";
import {
  actionStatusUrl,
  actionsUrl,
  buildActionBody,
  catalogUrl,
  isTerminalStatus,
  parseCatalog,
  parseStatusResult,
  parseSubmitResult,
} from "./validate";

const REQUEST_TIMEOUT_MS = 15_000;
/** 轮询间隔：动作大多是秒级，1 秒一次足够且不吵。 */
const POLL_INTERVAL_MS = 1_000;
/** 轮询总预算：工作流可能跑几分钟，但手机不该无限等。 */
const POLL_TIMEOUT_MS = 120_000;

async function readError(response: {
  status: number;
  json: () => Promise<unknown>;
}): Promise<{ code: string; message: string }> {
  try {
    const body = (await response.json()) as { error?: unknown; message?: unknown };
    return {
      code: typeof body?.error === "string" ? body.error : "",
      message: typeof body?.message === "string" ? body.message : "",
    };
  } catch {
    return { code: "", message: "" };
  }
}

async function authorizedFetch(path: "actions" | "status" | "catalog", actionId?: string) {
  const connection = await loadConnection();
  if (!connection) {
    throw new AppError("validation", "尚未配对，请先扫描桌面端二维码");
  }
  const token = await readToken();
  if (!token) {
    throw new AppError("validation", "本机配对凭据已失效，请重新配对");
  }
  const url =
    path === "catalog"
      ? catalogUrl(connection.baseUrl)
      : path === "actions"
        ? actionsUrl(connection.baseUrl)
        : actionStatusUrl(connection.baseUrl, actionId ?? "");
  const fetchImpl = createSecureFetch({
    pin: connection.tlsFingerprint || null,
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  return { fetchImpl, url, token };
}

/**
 * 读取桌面端的远程动作目录（工作流 / 场景的 id 与展示字段）。
 *
 * 只读 GET，不走加密信封（与 `/v1/actions` 同一套 TLS + 设备令牌信任边界）；
 * 目录里没有业务正文、路径或步骤参数。
 */
export async function fetchCatalog(signal?: AbortSignal): Promise<ActionCatalog> {
  const { fetchImpl, url, token } = await authorizedFetch("catalog");
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!response.ok) {
    const { code, message } = await readError(response);
    if (response.status === 503) {
      throw new AppError(
        "network",
        message || "桌面端暂时无法提供远程动作目录（手机接入可能已关闭）",
        undefined,
        "action_unavailable",
      );
    }
    throw new AppError(
      "network",
      message || `读取桌面端目录失败（HTTP ${response.status}）`,
      undefined,
      code || "catalog_failed",
    );
  }
  return parseCatalog(await response.json());
}

/**
 * 提交一个白名单动作。
 *
 * 桌面端返回 202 表示已受理；429 表示被限流（带重试秒数）；
 * 400/503 表示拒绝，错误码原样带出。
 */
export async function submitAction(
  input: SubmitActionInput,
  signal?: AbortSignal,
): Promise<SubmitActionResult> {
  const body = buildActionBody(input);
  const { fetchImpl, url, token } = await authorizedFetch("actions");
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const { code, message } = await readError(response);
    if (response.status === 429) {
      throw new AppError(
        "network",
        message || "操作过于频繁，请稍后重试",
        undefined,
        "action_rate_limited",
      );
    }
    if (response.status === 503) {
      throw new AppError(
        "network",
        message || "桌面端暂时无法执行动作（手机接入可能已关闭）",
        undefined,
        "action_unavailable",
      );
    }
    throw new AppError(
      "validation",
      message || `桌面端拒绝了该动作（HTTP ${response.status}）`,
      undefined,
      code || "action_rejected",
    );
  }
  return parseSubmitResult(await response.json());
}

/** 查询单个动作状态。 */
export async function readAction(actionId: string, signal?: AbortSignal): Promise<ActionRecord> {
  const { fetchImpl, url, token } = await authorizedFetch("status", actionId);
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!response.ok) {
    const { message } = await readError(response);
    throw new AppError(
      "network",
      message || `查询动作状态失败（HTTP ${response.status}）`,
      undefined,
      "action_status_failed",
    );
  }
  return parseStatusResult(await response.json());
}

/** 轮询到终态（或超时/取消）。超时抛 `action_timeout`，不返回 running 冒充结果。 */
export async function waitForAction(
  actionId: string,
  options: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
): Promise<ActionRecord> {
  const timeoutMs = options.timeoutMs ?? POLL_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
  const deadline = Date.now() + timeoutMs;
  let last: ActionRecord | null = null;
  while (Date.now() < deadline) {
    const record = await readAction(actionId, options.signal);
    last = record;
    if (isTerminalStatus(record.status)) return record;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, intervalMs);
      const onAbort = () => {
        cleanup();
        clearTimeout(timer);
        reject(new AppError("network", "已取消等待", undefined, "cancelled"));
      };
      const cleanup = () => options.signal?.removeEventListener("abort", onAbort);
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  throw new AppError(
    "network",
    last ? `动作仍在执行（${last.type}），请稍后查看` : "等待动作结果超时",
    undefined,
    "action_timeout",
  );
}

/** 提交并等到结果：界面里「点一下看结果」用这个。 */
export async function runAction(
  input: SubmitActionInput,
  signal?: AbortSignal,
): Promise<ActionRecord> {
  const result = await submitAction(input, signal);
  // 幂等复用的记录可能已经是终态，不必再轮询。
  if (isTerminalStatus(result.action.status)) return result.action;
  return waitForAction(result.action.id, { signal });
}

/** 四个动作的类型化包装（调用方不必记住参数形状）。 */
export async function runWorkflow(
  workflowId: string,
  idempotencyKey?: string,
): Promise<ActionRecord> {
  return runAction({ type: "workflow.run", id: workflowId, idempotencyKey });
}

export async function cancelWorkflow(
  workflowId: string,
  idempotencyKey?: string,
): Promise<ActionRecord> {
  return runAction({ type: "workflow.cancel", id: workflowId, idempotencyKey });
}

export async function launchScenario(
  scenarioId: string,
  idempotencyKey?: string,
): Promise<ActionRecord> {
  return runAction({ type: "scenario.launch", id: scenarioId, idempotencyKey });
}

export async function pushClipboard(text: string, idempotencyKey?: string): Promise<ActionRecord> {
  return runAction({ type: "clipboard.push", payload: { text }, idempotencyKey });
}

export function describeActionFailure(record: ActionRecord): string {
  if (record.status === "succeeded") return "";
  return record.reason || record.error || "桌面端未执行该动作";
}

export { toAppError };