// 已配对 Hub 的本机记录模型（P3 配对收口）：配对成功后手机需要记住「加入了哪台电脑」。
//
// 安全语义：
// - 只保存配对关系与可公开展示的身份元数据（Hub 设备 ID、显示名、指纹、公钥、控制面地址）；
// - 不保存任何私钥、令牌或会话密钥；
// - 能力固定为 DEVICE_PAIRED / HUB_DISCOVERY，永不包含 REMOTE_CONTROL；
// - 批准结果必须与二维码里的 Hub ID / 指纹一致，否则拒绝生成记录。
import { HubPairingError, type HubPairingResult } from "./pairing";

export const PAIRED_HUB_CAPABILITIES = ["DEVICE_PAIRED", "HUB_DISCOVERY"] as const;
export type PairedHubCapability = (typeof PAIRED_HUB_CAPABILITIES)[number];

export interface PairedHubRecord {
  hubDeviceId: string;
  displayName: string;
  deviceType: "windows-hub";
  identityFingerprint: string;
  identityPublicKey: string;
  controlPlaneUrl: string;
  invitationId: string;
  requestId: string;
  pairedAt: string;
  capabilities: PairedHubCapability[];
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FINGERPRINT_PATTERN = /^[0-9a-f]{32}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_DISPLAY_NAME = 64;
const MAX_URL_LENGTH = 1024;

function invalid(message: string): HubPairingError {
  return new HubPairingError("SERVER_INVALID", message);
}

export function isValidPairedHubRecord(value: unknown): value is PairedHubRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (typeof record.hubDeviceId !== "string" || !UUID_PATTERN.test(record.hubDeviceId)) return false;
  if (
    typeof record.displayName !== "string" ||
    record.displayName.length === 0 ||
    record.displayName.length > MAX_DISPLAY_NAME
  ) {
    return false;
  }
  if (record.deviceType !== "windows-hub") return false;
  if (
    typeof record.identityFingerprint !== "string" ||
    !FINGERPRINT_PATTERN.test(record.identityFingerprint)
  ) {
    return false;
  }
  if (
    typeof record.identityPublicKey !== "string" ||
    record.identityPublicKey.length === 0 ||
    record.identityPublicKey.length > 256 ||
    !BASE64_PATTERN.test(record.identityPublicKey)
  ) {
    return false;
  }
  if (
    typeof record.controlPlaneUrl !== "string" ||
    record.controlPlaneUrl.length === 0 ||
    record.controlPlaneUrl.length > MAX_URL_LENGTH ||
    !/^https:\/\//i.test(record.controlPlaneUrl)
  ) {
    return false;
  }
  if (typeof record.invitationId !== "string" || !UUID_PATTERN.test(record.invitationId)) return false;
  if (typeof record.requestId !== "string" || !UUID_PATTERN.test(record.requestId)) return false;
  if (typeof record.pairedAt !== "string" || !Number.isFinite(Date.parse(record.pairedAt))) return false;
  if (!Array.isArray(record.capabilities)) return false;
  const capabilities: unknown[] = record.capabilities;
  // 只接受固定能力集合，顺序不限；任何额外能力（尤其 REMOTE_CONTROL）都视为非法记录。
  if (capabilities.length !== PAIRED_HUB_CAPABILITIES.length) return false;
  return PAIRED_HUB_CAPABILITIES.every((capability) => capabilities.includes(capability));
}

/** 从批准的配对结果构造本机记录；只允许已批准且与二维码身份一致的 windows-hub。 */
export function pairedHubFromResult(result: HubPairingResult, pairedAtMs: number): PairedHubRecord {
  if (result.status !== "approved" || !result.peer) {
    throw invalid("配对尚未获得电脑批准");
  }
  const { invitation, peer } = result;
  if (!invitation || typeof invitation.hpk !== "string") {
    throw invalid("配对邀请缺少电脑身份公钥");
  }
  if (peer.deviceId !== invitation.hid || peer.identityFingerprint !== invitation.hfp) {
    throw invalid("电脑身份与二维码不一致");
  }
  if (peer.deviceType !== "windows-hub") {
    throw invalid("批准设备不是 Windows Personal Hub");
  }
  const pairedAt = new Date(pairedAtMs);
  if (!Number.isFinite(pairedAt.getTime())) {
    throw invalid("配对时间无效");
  }
  const record: PairedHubRecord = {
    hubDeviceId: peer.deviceId,
    displayName: peer.displayName.trim().slice(0, MAX_DISPLAY_NAME) || "电脑 Hub",
    deviceType: "windows-hub",
    identityFingerprint: peer.identityFingerprint.toLowerCase(),
    identityPublicKey: invitation.hpk,
    controlPlaneUrl: invitation.cp,
    invitationId: invitation.iid,
    requestId: result.requestId,
    pairedAt: pairedAt.toISOString(),
    capabilities: [...PAIRED_HUB_CAPABILITIES],
  };
  if (!isValidPairedHubRecord(record)) {
    throw invalid("配对结果字段不完整，无法保存本机记录");
  }
  return record;
}