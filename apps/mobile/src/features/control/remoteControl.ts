// 手机被控（3B）JS 编排：检查门禁 → 申请会话 → 本机认证 → 换受控票据 → 录屏授权 → 推流+控制。
//
// 安全边界（docs/mobile/22-android-remote-control.md）：
// - JS 只推进到 grant 签名；PERMISSION_GRANTED 及之后的迁移由原生 cast-stream 在真实系统回调后推进；
// - 任一阶段失败都 best-effort 通知桌面 cancel（仅待认证阶段有效）、把本地门禁收敛到终态并 reset；
// - 不伪造授权、不接受跳过本机认证的降级。

import * as Crypto from "expo-crypto";

import {
  castStreamAvailable,
  getCastStatus,
  startCast,
  stopCast,
  type CastStatus,
} from "../../../modules/cast-stream";
import {
  getInputCapability,
  inputControlAvailable,
  openAccessibilitySettings,
} from "../../../modules/input-control";
import {
  abortControlSession,
  beginControlRequest,
  finalizeGrant,
  getGateSnapshot,
  getLocalAuthCapability,
  localAuthAvailable,
  requestDeviceCredential,
  resetControlSession,
  verifySessionIdentity,
} from "../../../modules/local-auth";
import { loadConnection, loadOrCreateDeviceUid, readToken } from "../../db/syncConnection";
import { AppError, describeError, toAppError } from "../../lib/errors";
import { ensureIdentity, signPayload } from "../../lib/hub/identity";
import { createSecureFetch } from "../../lib/sync/secureFetch";

import { resolveCastPin } from "../cast/ticket";
import {
  CONTROL_SCOPES,
  authCancelReason,
  buildControlRequestPayload,
  controlErrorMessage,
  isHex32,
  isTerminalGateState,
  normalizeControlScopes,
  parseControlSessionResponse,
  parseControlTicketResponse,
  sameScopes,
} from "./protocol";

const TARGET_FPS = 5;
const REQUEST_TIMEOUT_MS = 15_000;
const ZERO_SESSION_ID = "00000000000000000000000000000000";
const SAFE_CANCEL_REASONS = new Set([
  "auth_cancelled",
  "auth_timeout",
  "auth_failed",
  "unsupported",
  "projection_denied",
  "user_cancelled",
  "client_error",
]);

export interface RemoteControlReadiness {
  castAvailable: boolean;
  inputModuleAvailable: boolean;
  localAuthSupported: boolean;
  localAuthReason: string | null;
  accessibilityEnabled: boolean;
  serviceConnected: boolean;
  ready: boolean;
  blocker:
    | "cast_unavailable"
    | "local_auth_unsupported"
    | "accessibility_disabled"
    | "accessibility_disconnected"
    | null;
}

export interface RemoteControlStarted {
  sessionId: string;
  status: CastStatus;
}

/** 生成 16 字节随机 nonce（32 位小写 hex）；用系统安全随机源。 */
export function randomControlNonce(): string {
  const bytes = Crypto.getRandomBytes(16);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function getRemoteControlReadiness(): Promise<RemoteControlReadiness> {
  const castAvailable = castStreamAvailable;
  const inputModuleAvailable = inputControlAvailable && localAuthAvailable;
  const [localAuth, input] = await Promise.all([
    localAuthAvailable ? getLocalAuthCapability() : Promise.resolve(null),
    inputControlAvailable ? getInputCapability() : Promise.resolve(null),
  ]);
  const localAuthSupported = Boolean(localAuth?.supported);
  const localAuthReason = localAuth?.reason ?? (localAuthAvailable ? null : "module_unavailable");
  const accessibilityEnabled = Boolean(input?.accessibilityEnabled);
  const serviceConnected = Boolean(input?.serviceConnected);
  let blocker: RemoteControlReadiness["blocker"] = null;
  if (!castAvailable || !inputModuleAvailable) blocker = "cast_unavailable";
  else if (!localAuthSupported) blocker = "local_auth_unsupported";
  else if (!accessibilityEnabled) blocker = "accessibility_disabled";
  else if (!serviceConnected) blocker = "accessibility_disconnected";
  return {
    castAvailable,
    inputModuleAvailable,
    localAuthSupported,
    localAuthReason,
    accessibilityEnabled,
    serviceConnected,
    ready: blocker === null,
    blocker,
  };
}

/** 把阻塞原因翻成可直接展示的指引文案；ready 时返回 null。 */
export function describeReadinessBlocker(readiness: RemoteControlReadiness): string | null {
  if (readiness.ready) return null;
  switch (readiness.blocker) {
    case "cast_unavailable":
      return "当前安装包不含投屏或控制模块（iOS 与 Web 不支持），请使用新版 Android 安装包";
    case "local_auth_unsupported":
      if (readiness.localAuthReason === "no_device_credential") {
        return "本机还没有设置锁屏密码或图案，无法验证本机认证";
      }
      if (readiness.localAuthReason === "api_too_low") {
        return "当前 Android 版本过低（需要 Android 9 及以上），无法验证锁屏凭据";
      }
      return "当前设备不支持系统锁屏凭据验证，无法发起远程控制";
    case "accessibility_disabled":
      return "请先在系统设置里开启「TaskDock 远程控制」无障碍服务";
    case "accessibility_disconnected":
      return "无障碍服务尚未连接，请重新开启「TaskDock 远程控制」";
    default:
      return null;
  }
}

export async function openRemoteControlAccessibilitySettings(): Promise<boolean> {
  return openAccessibilitySettings();
}

async function postControl(
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const connection = await loadConnection();
  if (!connection) {
    throw new AppError("validation", "尚未配对，请先扫描桌面端二维码", undefined, "not_paired");
  }
  const token = await readToken();
  if (!token) {
    throw new AppError("validation", "本机配对凭据已失效，请重新配对", undefined, "unauthorized");
  }
  const base = connection.baseUrl.replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+:\d+$/.test(base)) {
    throw new AppError("validation", "桌面端连接地址不合法，请重新扫码配对", undefined, "invalid_base_url");
  }
  const fetchImpl = createSecureFetch({
    pin: connection.tlsFingerprint || null,
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  const response = await fetchImpl(`${base}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const record =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const code =
      typeof record.error === "string"
        ? record.error
        : typeof record.code === "string"
          ? record.code
          : `http_${response.status}`;
    const detail = typeof record.message === "string" ? record.message : "";
    throw new AppError(
      response.status >= 500 ? "network" : "validation",
      controlErrorMessage(code, detail || `桌面端拒绝了请求（HTTP ${response.status}）`),
      undefined,
      code,
    );
  }
  return payload;
}

async function cancelRemoteSession(sessionId: string, reason: string): Promise<void> {
  const safeReason = SAFE_CANCEL_REASONS.has(reason) ? reason : "client_error";
  try {
    await postControl("/v1/control/session/cancel", {
      session_id: sessionId,
      reason: safeReason,
    });
  } catch {
    // 桌面端可能已结束或已进入活动态：取消是 best-effort，不覆盖主错误。
  }
}

async function settleGateAfterFailure(sessionId: string | null, reason: string): Promise<void> {
  const safeReason = SAFE_CANCEL_REASONS.has(reason) ? reason : "client_error";
  try {
    let snapshot = await getGateSnapshot();
    if (snapshot && snapshot.state !== "IDLE" && !isTerminalGateState(snapshot.state)) {
      const target = sessionId ?? snapshot.sessionId ?? ZERO_SESSION_ID;
      await abortControlSession(target, safeReason).catch(() => {});
      snapshot = await getGateSnapshot();
    }
    if (snapshot && isTerminalGateState(snapshot.state)) {
      await resetControlSession().catch(() => {});
    }
  } catch {
    // 门禁收敛失败不覆盖主错误；下次发起前还会再尝试 reset 终态。
  }
}

function toNativeAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const rawCode = (error as { code?: unknown } | null)?.code;
  const code = typeof rawCode === "string" && rawCode ? rawCode : undefined;
  return new AppError("validation", describeError(error) || "远程控制没有开始", error, code);
}

function reasonForFailure(error: AppError, phase: "request" | "auth" | "ticket" | "cast"): string {
  if (phase === "auth" && error.code) return authCancelReason(error);
  if (error.code === "ERR_CAST_PERMISSION_DENIED") return "projection_denied";
  if (error.code === "ERR_LOCAL_AUTH_CANCELLED") return "auth_cancelled";
  if (error.code === "ERR_LOCAL_AUTH_TIMEOUT") return "auth_timeout";
  if (error.code === "ERR_LOCAL_AUTH_UNSUPPORTED" || error.code === "ERR_LOCAL_AUTH_NO_CREDENTIAL") {
    return "unsupported";
  }
  return "client_error";
}

/**
 * 发起受控会话：手机端主动发起 → 桌面校验身份签名 → 系统锁屏凭据认证 → 签 grant → 换受控票据
 * → 系统录屏授权 → 原生 cast-stream v2 握手 → 推流并接收桌面控制帧。
 */
export async function startRemoteControl(signal?: AbortSignal): Promise<RemoteControlStarted> {
  if (!castStreamAvailable || !inputControlAvailable || !localAuthAvailable) {
    throw new AppError("validation", "当前构建未包含完整的远程控制模块，请安装新版安装包", undefined, "module_unavailable");
  }
  const readiness = await getRemoteControlReadiness();
  if (!readiness.ready) {
    throw new AppError(
      "validation",
      describeReadinessBlocker(readiness) || "远程控制当前不可用",
      undefined,
      readiness.blocker ?? "not_ready",
    );
  }
  // 上一轮已结束（终态）先复位；如果还有未结束的会话则明确提示。
  let gate = await getGateSnapshot();
  if (gate && gate.state !== "IDLE") {
    if (isTerminalGateState(gate.state)) {
      await resetControlSession().catch(() => {});
      gate = await getGateSnapshot();
    } else {
      throw new AppError("validation", "已有远程控制会话在进行中，请先断开或等待结束", undefined, "control_busy");
    }
  }

  let phase: "request" | "auth" | "ticket" | "cast" = "request";
  let sessionId: string | null = null;
  let remoteCreated = false;
  try {
    const identity = await ensureIdentity();
    const deviceUid = await loadOrCreateDeviceUid();
    const sessionNonce = randomControlNonce();
    await beginControlRequest(sessionNonce, deviceUid, [...CONTROL_SCOPES]);
    const signText = buildControlRequestPayload({
      deviceUid,
      nonce: sessionNonce,
      scopes: CONTROL_SCOPES,
      fingerprint: identity.fingerprint,
    });
    const signature = await signPayload(signText);
    const rawSession = await postControl(
      "/v1/control/session/request",
      {
        scopes: [...CONTROL_SCOPES],
        session_nonce: sessionNonce,
        device_uid: deviceUid,
        identity_public_key: identity.publicKeyBase64,
        identity_fingerprint: identity.fingerprint,
        signature,
      },
      signal,
    );
    const candidateId =
      rawSession && typeof rawSession === "object"
        ? (rawSession as Record<string, unknown>).session_id
        : null;
    if (isHex32(candidateId)) {
      sessionId = candidateId;
      remoteCreated = true;
    }
    const session = parseControlSessionResponse(rawSession, sessionNonce, CONTROL_SCOPES);
    sessionId = session.sessionId;
    remoteCreated = true;

    await verifySessionIdentity(session.sessionId);
    phase = "auth";
    const credential = await requestDeviceCredential("允许电脑控制本机", session.sessionId);
    const grantSignature = await signPayload(credential.payload);
    const signedGrant = await finalizeGrant(session.sessionId, grantSignature);
    phase = "ticket";
    const rawTicket = await postControl(
      "/v1/control/session/ticket",
      { session_id: session.sessionId, grant: signedGrant },
      signal,
    );
    const authorized = parseControlTicketResponse(rawTicket, session.sessionId, CONTROL_SCOPES);
    // 以桌面返回为准再确认一次授权作用域（parseControlTicketResponse 已严格校验）。
    if (!sameScopes(authorized.scopes, CONTROL_SCOPES)) {
      throw new AppError("validation", "受控票据授予的作用域不一致", undefined, "invalid_scopes");
    }
    const connection = await loadConnection();
    if (!connection) {
      throw new AppError("validation", "尚未配对，请先扫描桌面端二维码", undefined, "not_paired");
    }
    const pin = resolveCastPin(connection.tlsFingerprint || "", authorized.ticket.fingerprint);
    phase = "cast";
    const status = await startCast({
      host: connection.host,
      port: authorized.ticket.port,
      pin,
      ticket: authorized.ticket.ticket,
      deviceUid,
      deviceName: connection.serverName || "电脑",
      targetFps: Math.min(TARGET_FPS, authorized.ticket.maxFps),
      sessionId: session.sessionId,
      scopes: [...authorized.scopes],
    });
    return { sessionId: session.sessionId, status };
  } catch (error) {
    const appError = toNativeAppError(error);
    const reason = reasonForFailure(appError, phase);
    if (sessionId && remoteCreated) {
      await cancelRemoteSession(sessionId, reason);
    }
    await settleGateAfterFailure(sessionId, reason);
    throw appError;
  }
}

/** 停止远程控制：停止投屏/控制通道与通知，收敛本地门禁到终态并复位。 */
export async function stopRemoteControl(sessionId?: string): Promise<void> {
  const before = await getGateSnapshot().catch(() => null);
  await stopCast();
  const snapshot = await getGateSnapshot().catch(() => null);
  if (snapshot && snapshot.state !== "IDLE" && !isTerminalGateState(snapshot.state)) {
    const target = sessionId ?? snapshot.sessionId ?? before?.sessionId ?? ZERO_SESSION_ID;
    await abortControlSession(target, "user_cancelled").catch(() => {});
  }
  const after = await getGateSnapshot().catch(() => null);
  if (after && isTerminalGateState(after.state)) {
    await resetControlSession().catch(() => {});
  }
}

/** 页面看到终态（已结束/已失败/已撤销/已过期）时复位本地门禁，准备下一次发起。 */
export async function resetFinishedControlSession(): Promise<boolean> {
  const snapshot = await getGateSnapshot().catch(() => null);
  if (!snapshot) return false;
  if (isTerminalGateState(snapshot.state)) {
    await resetControlSession().catch(() => {});
    return true;
  }
  return false;
}

export { getCastStatus, normalizeControlScopes, toAppError };
export type { CastStatus };
export type { GateStateName } from "./protocol";