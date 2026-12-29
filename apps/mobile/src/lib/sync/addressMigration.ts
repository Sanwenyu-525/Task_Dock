// Address migration is not pairing: verify the existing trust anchor and
// authorization at the candidate endpoint; never TOFU, re-pair, or mutate data.
import { AppError } from "../errors";
import { MOBILE_API_VERSION, normalizeTlsFingerprint, type DesktopAddress } from "./pairing";
import { createSecureFetch, type SecureHttpNative } from "./secureFetch";

const IPV4 = /^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$/;
const DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** Bare host[:port] or explicit HTTPS, always canonical HTTPS output. A
 * missing port preserves the current paired port. No path or user info,
 * implicit numeric IPv4 rewrites, queries, fragments or IPv6 aliases. */
export function normalizeAddressMigration(raw: string, currentPort: number): DesktopAddress | null {
  const text = raw.trim();
  const match = /^(?:https:\/\/)?([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?$/i.exec(text);
  if (!match) return null;
  const host = match[1].toLowerCase();
  const port = match[2] ? Number(match[2]) : currentPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || host.length > 253) return null;
  if (IPV4.test(host)) {
    if (host.split(".").some(part => Number(part) > 255)) return null;
  } else {
    const labels = host.split(".");
    const last = labels[labels.length - 1];
    // WHATWG URL may reinterpret an all-numeric/hex ending as an IPv4
    // shorthand (including octal/hex/short forms); reject, don't reinterpret.
    if (labels.some(label => !DNS_LABEL.test(label)) || /^(?:[0-9]+|0x[0-9a-f]+)$/i.test(last)) return null;
  }
  return { host, port, baseUrl: `https://${host}:${port}` };
}

type Identity = { instanceId: string; deviceId: string; tlsFingerprint: string };

/** Verified candidate ping; no persistence, no linkState writes and no token
 * output. Native injection is solely for synthetic tests of the pinned route. */
export async function verifyMigrationEndpoint(
  address: DesktopAddress, identity: Identity, token: string, signal: AbortSignal,
  native?: SecureHttpNative,
): Promise<void> {
  const pin = normalizeTlsFingerprint(identity.tlsFingerprint);
  const canonical = normalizeAddressMigration(address.baseUrl, address.port);
  if (!canonical || canonical.baseUrl !== address.baseUrl || canonical.host !== address.host || canonical.port !== address.port) {
    throw new AppError("validation", "新地址格式不正确", undefined, "invalid_address");
  }
  if (!pin || !/^[A-Za-z0-9]{8,64}$/.test(identity.instanceId) || !identity.deviceId || !/^[0-9a-f]{64}$/i.test(token)) {
    throw new AppError("validation", "当前配对缺少完整身份或信任指纹，不能直接更新地址", undefined, "migration_unverified_pair");
  }
  if (signal.aborted) throw new AppError("validation", "连接已变更，本次操作取消", undefined, "cancelled");

  // Service stays TLS-only and pins the original SPKI even at a new address.
  // No fetch override or first-use trust fallback.
  const response = await createSecureFetch({ pin, timeoutMs: 5_000 }, native ?? null)(
    `${address.baseUrl}/v1/ping`, {
      method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${token}` }, signal,
    },
  );
  if (signal.aborted) throw new AppError("validation", "连接已变更，本次操作取消", undefined, "cancelled");
  if (response.status === 401 || response.status === 403) {
    throw new AppError("validation", "新地址未通过原有设备授权，原连接保持不变", undefined, "candidate_unauthorized");
  }
  if (!response.ok) {
    throw new AppError("network", "新地址未返回有效连接结果，原连接保持不变", undefined, "candidate_unavailable");
  }
  let value: unknown;
  try { value = await response.json(); }
  catch { throw new AppError("validation", "新地址返回无法核验的身份信息", undefined, "candidate_identity_mismatch"); }
  if (signal.aborted) throw new AppError("validation", "连接已变更，本次操作取消", undefined, "cancelled");
  const body = value as Record<string, unknown> | null;
  if (!body || Array.isArray(body) || body.ok !== true || body.api_version !== MOBILE_API_VERSION ||
      body.device_id !== identity.deviceId || body.instance_id !== identity.instanceId) {
    throw new AppError("validation", "新地址不是当前已配对桌面实例，原连接保持不变", undefined, "candidate_identity_mismatch");
  }
}
