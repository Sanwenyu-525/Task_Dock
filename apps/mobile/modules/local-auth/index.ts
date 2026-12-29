// 手机端本机认证门禁的 JS 边界（本地 Expo 模块 `modules/local-auth`）。
//
// 安全边界：JS 只能推进「请求 → 身份确认 → 系统设备凭据验证 → grant 签名」；
// 录屏授权通过（PERMISSION_GRANTED）及之后的会话状态迁移由原生 cast-stream 在真实
// 系统回调后调用 RemoteSessionGate，JS 无法把会话直接标记为受控中。
// 原生不可用（旧构建 / 非 Android / 单测）时 fail-closed，不伪造认证结果或授权。
import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

export type SessionGateState =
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

export interface GateSnapshot {
  state: SessionGateState;
  sessionId: string | null;
  scopes: string[];
  error: string | null;
  grantExpiresAt: number | null;
  grantReady: boolean;
  grantConsumed: boolean;
  createdAt: number | null;
  requestExpiresAt: number | null;
  sessionStartedAt: number | null;
  sessionMaxUntil: number | null;
  lastActivityAt: number | null;
}

export interface LocalAuthGrant {
  grant_id: string;
  session_id: string;
  session_nonce: string;
  device_uid: string;
  scopes: string[];
  auth_method: "device_credential";
  issued_at: number;
  expires_at: number;
  signature: string;
}

export interface LocalAuthCapability {
  supported: boolean;
  deviceSecure: boolean;
  reason: string | null;
  authMethod: "device_credential";
  apiLevel: number;
}

export interface LocalAuthResult {
  grant: LocalAuthGrant;
  /** UTF-8 签名载荷（`taskdock-control-v1|grant|...`），交 device-identity 签名。 */
  payload: string;
}

declare class LocalAuthNativeModule extends NativeModule<{
  onSessionState: (snapshot: GateSnapshot) => void;
}> {
  getCapabilityAsync(): Promise<LocalAuthCapability>;
  getSessionStateAsync(): Promise<GateSnapshot>;
  beginControlRequestAsync(
    sessionNonce: string,
    deviceUid: string,
    scopes: string[]
  ): Promise<GateSnapshot>;
  verifySessionIdentityAsync(sessionId: string): Promise<GateSnapshot>;
  requestDeviceCredentialAsync(reason: string, sessionId: string): Promise<LocalAuthResult>;
  finalizeGrantAsync(sessionId: string, signatureBase64: string): Promise<LocalAuthGrant>;
  getGrantAsync(sessionId: string): Promise<LocalAuthGrant>;
  cancelLocalAuthAsync(): Promise<GateSnapshot>;
  abortSessionAsync(sessionId: string, reason: string): Promise<GateSnapshot>;
  resetSessionAsync(): Promise<GateSnapshot>;
}

const native = requireOptionalNativeModule<LocalAuthNativeModule>("LocalAuth");

export const localAuthAvailable = native != null;

function unavailable(): Error {
  return new Error("当前构建未包含本机认证模块，请安装新版安装包");
}

export async function getLocalAuthCapability(): Promise<LocalAuthCapability> {
  if (!native) {
    return {
      supported: false,
      deviceSecure: false,
      reason: "module_unavailable",
      authMethod: "device_credential",
      apiLevel: 0,
    };
  }
  try {
    return await native.getCapabilityAsync();
  } catch {
    return {
      supported: false,
      deviceSecure: false,
      reason: "unsupported",
      authMethod: "device_credential",
      apiLevel: 0,
    };
  }
}

export async function getGateSnapshot(): Promise<GateSnapshot | null> {
  if (!native) return null;
  try {
    return await native.getSessionStateAsync();
  } catch {
    return null;
  }
}

export async function beginControlRequest(
  sessionNonce: string,
  deviceUid: string,
  scopes: string[]
): Promise<GateSnapshot> {
  if (!native) throw unavailable();
  return native.beginControlRequestAsync(sessionNonce, deviceUid, scopes);
}

export async function verifySessionIdentity(sessionId: string): Promise<GateSnapshot> {
  if (!native) throw unavailable();
  return native.verifySessionIdentityAsync(sessionId);
}

export async function requestDeviceCredential(
  reason: string,
  sessionId: string
): Promise<LocalAuthResult> {
  if (!native) throw unavailable();
  return native.requestDeviceCredentialAsync(reason, sessionId);
}

export async function finalizeGrant(
  sessionId: string,
  signatureBase64: string
): Promise<LocalAuthGrant> {
  if (!native) throw unavailable();
  return native.finalizeGrantAsync(sessionId, signatureBase64);
}

export async function getGrantForHandshake(sessionId: string): Promise<LocalAuthGrant> {
  if (!native) throw unavailable();
  return native.getGrantAsync(sessionId);
}

export async function cancelLocalAuth(): Promise<GateSnapshot | null> {
  if (!native) return null;
  try {
    return await native.cancelLocalAuthAsync();
  } catch {
    return getGateSnapshot();
  }
}

/** 结束待认证或活动会话（断开控制 / 用户取消）。 */
export async function abortControlSession(
  sessionId: string,
  reason: string
): Promise<GateSnapshot> {
  if (!native) throw unavailable();
  return native.abortSessionAsync(sessionId, reason);
}

/** 回到 IDLE：只允许在 IDLE 或终态调用。 */
export async function resetControlSession(): Promise<GateSnapshot> {
  if (!native) throw unavailable();
  return native.resetSessionAsync();
}

export function addGateStateListener(
  listener: (snapshot: GateSnapshot) => void
): { remove: () => void } {
  if (!native) return { remove: () => {} };
  const subscription = native.addListener("onSessionState", listener);
  return { remove: () => subscription.remove() };
}

export default native;