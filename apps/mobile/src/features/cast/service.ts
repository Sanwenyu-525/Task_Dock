// 手机投屏的 JS 侧编排：换票据 → 拉系统授权 → 交给原生前台服务推流。
//
// 分工（docs/mobile/20-cast-streaming.md）：
// - 票据由桌面端签发（`POST /v1/cast/ticket`），手机端不参与端口推导与鉴权判定；
// - 帧采集、编码、TLS 推流全在原生层，JS 只读状态；
// - 这里不做任何「假装已连接」的降级：模块缺失、未配对、票据被拒都如实报错。

import {
  castStreamAvailable,
  getCastStatus,
  startCast,
  stopCast,
  type CastStatus,
} from "../../../modules/cast-stream";
import { loadConnection, loadOrCreateDeviceUid, readToken } from "../../db/syncConnection";
import { AppError, toAppError } from "../../lib/errors";
import { createSecureFetch } from "../../lib/sync/secureFetch";

import { castTicketUrl, parseCastTicket, resolveCastPin, type CastTicket } from "./ticket";

/** 3A 的目标帧率上限：长边 1280 + 5fps 是验收口径，桌面端给的上限只是护栏。 */
const TARGET_FPS = 5;
const REQUEST_TIMEOUT_MS = 15_000;

export interface CastPreparation {
  ticket: CastTicket;
  pin: string;
  host: string;
  deviceName: string;
  deviceUid: string;
}

/** 模块是否可用（iOS/未 prebuild/单测环境为 false）。 */
export function isCastAvailable(): boolean {
  return castStreamAvailable;
}

async function readErrorBody(response: { json: () => Promise<unknown> }): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown; error?: unknown };
    const text = typeof body?.message === "string" ? body.message : body?.error;
    return typeof text === "string" ? text : "";
  } catch {
    return "";
  }
}

/**
 * 向桌面端换取一次性投屏票据。
 *
 * 需要已配对：设备令牌走 Bearer，TLS 用配对时钉住的证书指纹校验。
 */
export async function requestCastTicket(signal?: AbortSignal): Promise<CastPreparation> {
  const connection = await loadConnection();
  if (!connection) {
    throw new AppError("validation", "尚未配对，请先扫描桌面端二维码");
  }
  const token = await readToken();
  if (!token) {
    throw new AppError("validation", "本机配对凭据已失效，请重新配对");
  }
  const url = castTicketUrl(connection.baseUrl);
  const fetchImpl = createSecureFetch({
    pin: connection.tlsFingerprint || null,
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: "{}",
    signal,
  });
  if (!response.ok) {
    const detail = await readErrorBody(response);
    if (response.status === 409) {
      throw new AppError(
        "validation",
        detail || "已有投屏会话在进行，请先在电脑上停止",
        undefined,
        "cast_busy",
      );
    }
    throw new AppError(
      "network",
      detail || `桌面端拒绝了投屏请求（HTTP ${response.status}）`,
      undefined,
      "cast_ticket_rejected",
    );
  }
  const ticket = parseCastTicket(await response.json());
  const pin = resolveCastPin(connection.tlsFingerprint, ticket.fingerprint);
  return {
    ticket,
    pin,
    host: connection.host,
    deviceName: connection.serverName || "电脑",
    deviceUid: await loadOrCreateDeviceUid(),
  };
}

/**
 * 开始投屏：换票据 → 弹系统屏幕采集授权 → 前台服务推流。
 *
 * 用户取消授权时抛 `ERR_CAST_PERMISSION_DENIED`，界面按「未开始」处理而不是报错红条。
 */
export async function startPhoneCast(signal?: AbortSignal): Promise<CastStatus> {
  if (!castStreamAvailable) {
    throw new AppError("validation", "当前构建未包含投屏模块，请安装新版安装包");
  }
  const prepared = await requestCastTicket(signal);
  try {
    return await startCast({
      host: prepared.host,
      port: prepared.ticket.port,
      pin: prepared.pin,
      ticket: prepared.ticket.ticket,
      deviceUid: prepared.deviceUid,
      deviceName: prepared.deviceName,
      targetFps: Math.min(TARGET_FPS, prepared.ticket.maxFps),
    });
  } catch (error) {
    throw toAppError(error, "validation");
  }
}

/** 停止投屏：与通知栏「停止」动作等价。 */
export async function stopPhoneCast(): Promise<void> {
  await stopCast();
}

export async function readCastStatus(): Promise<CastStatus> {
  return getCastStatus();
}

export { addCastStateListener, type CastStatus } from "../../../modules/cast-stream";