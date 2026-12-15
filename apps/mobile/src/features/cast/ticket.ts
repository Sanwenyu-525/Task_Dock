// 投屏票据的纯函数（无网络、无原生依赖，可单测）。
//
// 票据来自桌面端 `POST /v1/cast/ticket`，是 60 秒有效、单次使用的 32 位小写 hex。
// 桌面端 `cast::protocol::is_valid_ticket` 用同一套规则校验，两边必须保持一致。

import { AppError } from "../../lib/errors";

export interface CastTicket {
  /** 桌面端投屏端口（= 手机接入端口 + 1，由桌面端推导，手机端不自己算） */
  port: number;
  ticket: string;
  /** 票据有效期（秒），桌面端固定 60 */
  expiresIn: number;
  /** 桌面端证书 SPKI SHA-256（64 位小写 hex），与配对时固定的一致 */
  fingerprint: string;
  /** 桌面端允许的最大帧率 */
  maxFps: number;
}

const TICKET_PATTERN = /^[0-9a-f]{32}$/;
const SPKI_PATTERN = /^[0-9a-f]{64}$/;

/** 由已配对连接的 baseUrl 拼出票据端点；尾斜杠统一去掉。 */
export function castTicketUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+:\d+$/.test(trimmed)) {
    throw new AppError("validation", "桌面端连接地址不合法，请重新扫码配对");
  }
  return `${trimmed}/v1/cast/ticket`;
}

/**
 * 校验并归一化票据响应。
 *
 * 严格拒绝不合法字段而不是「尽量修补」：票据直接决定能否拿到屏幕帧，
 * 拿到一个猜出来的端口或短票据只会让投屏在原生层静默失败。
 */
export function parseCastTicket(payload: unknown): CastTicket {
  if (!payload || typeof payload !== "object") {
    throw new AppError("validation", "桌面端返回的投屏票据格式不正确");
  }
  const value = payload as Record<string, unknown>;
  const port = value.port;
  const ticket = value.ticket;
  const expiresIn = value.expires_in;
  const fingerprint = value.fingerprint;
  const maxFps = value.max_fps;

  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AppError("validation", "桌面端返回的投屏端口不合法");
  }
  if (typeof ticket !== "string" || !TICKET_PATTERN.test(ticket)) {
    throw new AppError("validation", "桌面端返回的投屏票据不合法");
  }
  if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new AppError("validation", "桌面端返回的票据有效期不合法");
  }
  const pin = typeof fingerprint === "string" ? fingerprint.toLowerCase() : "";
  if (pin && !SPKI_PATTERN.test(pin)) {
    throw new AppError("validation", "桌面端返回的证书指纹不合法");
  }
  const fps =
    typeof maxFps === "number" && Number.isFinite(maxFps) && maxFps >= 1
      ? Math.min(10, Math.floor(maxFps))
      : 5;

  return { port, ticket, expiresIn, fingerprint: pin, maxFps: fps };
}

/**
 * 选择会话实际使用的证书指纹。
 *
 * 已配对连接里钉住的 pin 优先：它是用户扫码时确认过的值。
 * 只有旧记录没有 pin（首用信任）时才退回桌面端本次响应里的指纹，
 * 两者都没有就拒绝开始 —— 投屏不接受「不校验证书」。
 */
export function resolveCastPin(pairedPin: string, ticketPin: string): string {
  const candidate = (pairedPin || ticketPin).toLowerCase();
  if (!SPKI_PATTERN.test(candidate)) {
    throw new AppError(
      "validation",
      "缺少桌面端证书指纹，请重新扫码配对后再投屏",
      undefined,
      "cast_pin_missing",
    );
  }
  return candidate;
}