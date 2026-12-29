/** 本机持久化目的地，不是网络字段或鉴权凭据。IP/端口变化不改变授权。 */
export function novelDraftDestination(connection: {
  baseUrl: string;
  instanceId: string;
  deviceId: string;
  tlsFingerprint: string;
} | null | undefined): string | null {
  if (!connection || !connection.baseUrl.startsWith("https://") ||
      !connection.deviceId || typeof connection.instanceId !== "string" ||
      !/^[0-9a-f]{64}$/i.test(connection.tlsFingerprint)) return null;
  return JSON.stringify([connection.instanceId, connection.deviceId, connection.tlsFingerprint.toLowerCase()]);
}

/** 信封旧版没有 destination，绝不认领或通过当前连接发送。 */
export function storedNovelDraftDestination(payload: string): string | null {
  try {
    const record = JSON.parse(payload) as { destination?: unknown };
    return validNovelDraftDestination(record.destination);
  } catch {
    return null;
  }
}

export function validNovelDraftDestination(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const tuple: unknown = JSON.parse(value);
    if (!Array.isArray(tuple) || tuple.length !== 3 ||
        typeof tuple[0] !== "string" ||
        typeof tuple[1] !== "string" || !tuple[1] ||
        typeof tuple[2] !== "string" || !/^[0-9a-f]{64}$/.test(tuple[2]) ||
        JSON.stringify(tuple) !== value) return null;
    return value;
  } catch {
    return null;
  }
}

export const NOVEL_MIRROR_DESTINATION_KEY = "novel.mirrorDestination.v1";
