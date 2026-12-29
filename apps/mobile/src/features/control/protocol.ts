// 手机被控（3B）协议纯函数：签名载荷、桌面响应校验与错误文案。
//
// 与桌面端 `src-tauri/src/mobile_sync/control/protocol.rs` 保持逐字一致；
// 不依赖网络与原生模块，便于单测锁住字段顺序与严格校验。

import { AppError } from "../../lib/errors";
import { parseCastTicket, type CastTicket } from "../cast/ticket";

/** 受控模式固定申请的两个作用域，顺序与桌面端规范化顺序一致。 */
export const CONTROL_SCOPES = ["SCREEN_VIEW", "INPUT_TOUCH"] as const;

export type ControlScope = (typeof CONTROL_SCOPES)[number];

const HEX32 = /^[0-9a-f]{32}$/;

export function isHex32(value: unknown): value is string {
  return typeof value === "string" && HEX32.test(value);
}

/** 规范化 scopes：只接受白名单内、不重复的集合，返回桌面规范顺序。 */
export function normalizeControlScopes(raw: unknown): ControlScope[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > CONTROL_SCOPES.length) return null;
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || !(CONTROL_SCOPES as readonly string[]).includes(item)) return null;
    if (seen.has(item)) return null;
    seen.add(item);
  }
  return CONTROL_SCOPES.filter((scope) => seen.has(scope));
}

export function sameScopes(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** 会话请求签名载荷：`taskdock-control-v1|request|<device_uid>|<nonce>|<scopes>|<fingerprint>`。 */
export function buildControlRequestPayload(input: {
  deviceUid: string;
  nonce: string;
  scopes: readonly string[];
  fingerprint: string;
}): string {
  const deviceUid = input.deviceUid.trim();
  if (!deviceUid) {
    throw new AppError("validation", "设备标识缺失，无法发起远程控制", undefined, "invalid_identity");
  }
  if (!isHex32(input.nonce)) {
    throw new AppError("validation", "控制会话随机数不合法", undefined, "invalid_nonce");
  }
  const scopes = normalizeControlScopes(input.scopes);
  if (!scopes) {
    throw new AppError("validation", "控制作用域不合法", undefined, "invalid_scopes");
  }
  if (!isHex32(input.fingerprint)) {
    throw new AppError("validation", "设备身份指纹不合法", undefined, "invalid_identity");
  }
  return `taskdock-control-v1|request|${deviceUid}|${input.nonce}|${scopes.join(",")}|${input.fingerprint}`;
}

export interface ControlSessionInfo {
  sessionId: string;
  nonce: string;
  expiresAt: number;
  scopes: ControlScope[];
}

/** 严格校验 `POST /v1/control/session/request` 的响应。 */
export function parseControlSessionResponse(
  payload: unknown,
  expectedNonce: string,
  expectedScopes: readonly string[],
): ControlSessionInfo {
  if (!payload || typeof payload !== "object") {
    throw new AppError("validation", "桌面端返回的控制会话格式不正确", undefined, "invalid_response");
  }
  const value = payload as Record<string, unknown>;
  if (value.ok === false) {
    throw new AppError("validation", "桌面端拒绝了控制请求", undefined, "control_request_rejected");
  }
  if (!isHex32(value.session_id)) {
    throw new AppError("validation", "桌面端返回的控制会话 ID 不合法", undefined, "invalid_response");
  }
  if (value.nonce !== expectedNonce) {
    throw new AppError("validation", "桌面端返回的会话随机数不一致", undefined, "nonce_mismatch");
  }
  const scopes = normalizeControlScopes(value.scopes);
  if (!scopes || !sameScopes(scopes, expectedScopes)) {
    throw new AppError("validation", "桌面端返回的控制作用域不一致", undefined, "invalid_scopes");
  }
  const expiresAt = value.expires_at;
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= 0) {
    throw new AppError("validation", "桌面端返回的有效期不合法", undefined, "invalid_response");
  }
  return { sessionId: value.session_id, nonce: value.nonce, expiresAt, scopes };
}

export interface ControlTicketInfo {
  ticket: CastTicket;
  sessionId: string;
  scopes: ControlScope[];
}

/** 严格校验 `POST /v1/control/session/ticket` 的响应：票据 + 控制绑定。 */
export function parseControlTicketResponse(
  payload: unknown,
  expectedSessionId: string,
  expectedScopes: readonly string[],
): ControlTicketInfo {
  const ticket = parseCastTicket(payload);
  if (!payload || typeof payload !== "object") {
    throw new AppError("validation", "桌面端返回的受控票据格式不正确", undefined, "invalid_response");
  }
  const control = (payload as Record<string, unknown>).control;
  if (!control || typeof control !== "object") {
    throw new AppError("validation", "桌面端返回的受控票据缺少控制绑定", undefined, "invalid_response");
  }
  const record = control as Record<string, unknown>;
  if (record.session_id !== expectedSessionId) {
    throw new AppError("validation", "受控票据绑定的会话不一致", undefined, "session_mismatch");
  }
  const scopes = normalizeControlScopes(record.scopes);
  if (!scopes || !sameScopes(scopes, expectedScopes)) {
    throw new AppError("validation", "受控票据授予的作用域不一致", undefined, "invalid_scopes");
  }
  return { ticket, sessionId: expectedSessionId, scopes };
}

export type GateStateName =
  | "IDLE"
  | "REQUEST_RECEIVED"
  | "IDENTITY_VERIFIED"
  | "LOCAL_AUTH_REQUIRED"
  | "LOCAL_AUTHENTICATING"
  | "LOCAL_AUTH_SUCCESS"
  | "PERMISSION_GRANTED"
  | "SESSION_ESTABLISHING"
  | "SESSION_ACTIVE"
  | "SESSION_EXPIRED"
  | "SESSION_REVOKED"
  | "SESSION_FAILED";

export function isTerminalGateState(state: string | null | undefined): boolean {
  return state === "SESSION_EXPIRED" || state === "SESSION_REVOKED" || state === "SESSION_FAILED";
}

const CONTROL_ERROR_MESSAGES: Record<string, string> = {
  control_disabled: "电脑端手机接入未开启，请先在电脑上开启手机接入",
  control_busy: "电脑端已有投屏或控制会话，请稍后再试",
  cast_busy: "电脑端已有投屏或控制会话，请稍后再试",
  busy: "电脑端已有投屏或控制会话，请稍后再试",
  invalid_signature: "桌面端校验设备签名失败，请确认设备身份后重试",
  invalid_identity: "桌面端不认识这台设备的身份，请重新配对后再试",
  invalid_nonce: "控制会话随机数无效，请重试",
  invalid_scopes: "控制权限范围无效，请重新发起",
  invalid_request: "控制请求格式无效，请重新发起",
  session_not_found: "控制会话不存在或已结束，请重新发起",
  session_expired: "控制会话已过期，请重新发起",
  request_expired: "控制请求已过期，请重新发起",
  grant_invalid: "本机认证授权无效，请重新发起",
  grant_expired: "本机认证授权已过期，请重新发起",
  grant_scope_mismatch: "本机认证授权范围不一致，请重新发起",
  grant_consumed: "本机认证授权已被使用，请重新发起",
  cancel_not_allowed: "控制会话已建立，请在电脑或手机上断开",
  unauthorized: "本机配对凭据已失效，请重新配对",
};

export function controlErrorMessage(code: string, fallback?: string): string {
  return CONTROL_ERROR_MESSAGES[code] || fallback || `远程控制失败（${code || "unknown"}）`;
}

/** 本机认证取消/失败/超时 → 桌面 cancel 接口支持的标准原因。 */
export function authCancelReason(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ERR_LOCAL_AUTH_CANCELLED") return "auth_cancelled";
  if (code === "ERR_LOCAL_AUTH_TIMEOUT") return "auth_timeout";
  if (code === "ERR_LOCAL_AUTH_UNSUPPORTED" || code === "ERR_LOCAL_AUTH_NO_CREDENTIAL") {
    return "unsupported";
  }
  return "auth_failed";
}