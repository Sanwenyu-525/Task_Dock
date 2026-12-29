// 已配对连接的本地存储：令牌进 SecureStore，其余非敏感元数据进 kv。
//
// 安全边界：
// - 令牌只存 SecureStore（Android Keystore 加密），绝不写 kv/SQLite 明文；
// - 元数据只含桌面端地址、设备名、实例 ID、指纹、时间与本机配对代号，不含配对码；
// - 解除配对必须同时删除令牌与元数据；任一步失败都要让上层可见。

import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

import { AppError } from "../lib/errors";
import { requestBackgroundPullScheduleSync } from "../lib/sync/backgroundPull";
import { connectionIdentityChanged } from "../lib/sync/connectionIdentity";
import { normalizeAddressMigration, verifyMigrationEndpoint } from "../lib/sync/addressMigration";
import type { SecureHttpNative } from "../lib/sync/secureFetch";

import { getDatabase } from "./database";
import { deleteSetting, getSetting, setSetting } from "./kv";
import { resetSyncState, resetNovelMirrorForDestination, holdNovelScopeQueue, saveSyncCursor } from "./sync";
import { markNovelIntakeStalePairInTx } from "./novelIntakeSubmissions";
import { NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination } from "../lib/sync/novelDraftDestination";

const META_KEY = "sync.connection.v1";
const TOKEN_KEY = "taskdock.sync.token.v1";
const DEVICE_UID_KEY = "device.uid.v1";

// 只串行配对变更和本机操作，防止校验通过后、完成写入前切换连接。网络等待不入队。
let queue = Promise.resolve();
let active = new AbortController();

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.then(() => undefined, () => undefined);
  return result;
}

/** 串行本机撤回记录与发送/配对提交；未配对时仍可处理本机数据。 */
export function withLocalConnectionQueue<T>(work: () => Promise<T>): Promise<T> {
  return enqueue(work);
}

export function connectionSignal(): AbortSignal {
  return active.signal;
}

function invalidateConnection(): void {
  // SecureStore 与 SQLite 无法覆盖在同一事务内。即使重配失败，也不能续用先前在途的请求。
  const previous = active;
  active = new AbortController();
  previous.abort();
}

function changeConnection<T>(write: () => Promise<T>, expected?: PairedConnection): Promise<T> {
  if (expected) {
    // 旧确认框也不能中止新连接的同步。先在队列中核对身份，确认后再取消。
    return withSyncConnection(connectionSignal(), expected, () => {
      invalidateConnection();
      return write();
    });
  }
  const result = enqueue(write);
  invalidateConnection();
  return result;
}

export interface PairedConnection {
  /** 桌面端地址，例如 https://192.168.1.10:47822（无尾斜杠；v1 旧记录为 http://） */
  baseUrl: string;
  host: string;
  port: number;
  serverName: string;
  deviceId: string;
  platform: string;
  instanceId: string;
  /** 桌面端实例展示指纹（8 位 hex，旧记录可能为空） */
  fingerprint: string;
  /**
   * 桌面端 TLS 证书 SPKI SHA-256（64 位小写 hex）。
   * v2 配对写入；空串 = 旧版记录或手动配对未观察到指纹（连接会按首用信任处理，
   * secureFetch 会在首次成功响应后由配对流程补钉）。
   */
  tlsFingerprint: string;
  pairedAt: string;
  /** 仅本机识别同一地址和授权反复配对，不参与鉴权。旧版元数据无此字段。 */
  pairingId?: string;
  /** 本机最后一次成功连接桌面端的时间（ISO） */
  lastSeenAt: string | null;
}

function parseMeta(raw: string | null): PairedConnection | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PairedConnection>;
    if (
      typeof value.baseUrl !== "string" ||
      // v1 遗留记录是 http://；v2 起新写 https://。两种都接受解析，
      // http:// 记录在实际请求层会被 secureFetch 拒绝并提示重新配对。
      !/^https?:\/\/.+:\d+$/.test(value.baseUrl) ||
      typeof value.host !== "string" ||
      typeof value.port !== "number" ||
      typeof value.serverName !== "string" ||
      typeof value.deviceId !== "string" ||
      !value.deviceId ||
      typeof value.pairedAt !== "string"
    ) {
      return null;
    }
    return {
      baseUrl: value.baseUrl,
      host: value.host,
      port: value.port,
      serverName: value.serverName,
      deviceId: value.deviceId,
      platform: typeof value.platform === "string" ? value.platform : "android",
      instanceId: typeof value.instanceId === "string" ? value.instanceId : "",
      fingerprint: typeof value.fingerprint === "string" ? value.fingerprint : "",
      tlsFingerprint: typeof value.tlsFingerprint === "string" ? value.tlsFingerprint : "",
      pairedAt: value.pairedAt,
      pairingId: typeof value.pairingId === "string" ? value.pairingId : undefined,
      lastSeenAt: typeof value.lastSeenAt === "string" ? value.lastSeenAt : null,
    };
  } catch {
    return null;
  }
}

export async function loadConnection(): Promise<PairedConnection | null> {
  return parseMeta(await getSetting(META_KEY));
}

export function isConnectionCancelled(error: unknown): boolean {
  return error instanceof AppError && error.kind === "validation" && error.code === "cancelled";
}

function connectionCancelled(): AppError {
  return new AppError("validation", "配对已变更，本次操作已取消", undefined, "cancelled");
}

/** expected 为空时获取本轮初始快照。后续操作在同一队列内复核落库身份并完成本地读写。 */
export function withSyncConnection<T>(
  signal: AbortSignal,
  expected: PairedConnection | null,
  use: (current: PairedConnection) => Promise<T>,
): Promise<T> {
  return enqueue(async () => {
    const current = await loadConnection();
    if (signal.aborted || (expected && (
      !current || connectionIdentityChanged(expected, current) ||
      expected.pairingId !== current.pairingId || expected.tlsFingerprint !== current.tlsFingerprint
    ))) {
      throw connectionCancelled();
    }
    if (!current) throw new AppError("validation", "尚未配对，请先扫描桌面端二维码");
    return use(current);
  });
}

/**
 * 安装级设备标识：首次配对生成，重新配对沿用同一个值；解除配对不清除。
 * 桌面端据此撤销同一台手机的旧授权，避免设备列表出现重复记录。
 * 卸载应用或清除数据后会重新生成，旧授权仍需在桌面端手动撤销。
 */
export async function loadOrCreateDeviceUid(): Promise<string> {
  const existing = (await getSetting(DEVICE_UID_KEY))?.trim();
  if (existing && /^[0-9a-zA-Z_-]{8,64}$/.test(existing)) return existing;
  const uid = Crypto.randomUUID();
  await setSetting(DEVICE_UID_KEY, uid);
  return uid;
}

export async function readToken(): Promise<string | null> {
  try {
    const token = await SecureStore.getItemAsync(TOKEN_KEY);
    return token && /^[0-9a-f]{64}$/i.test(token) ? token : null;
  } catch {
    // Keystore 不可用/数据损坏：按未配对处理，让用户重新配对，绝不回退明文存储。
    return null;
  }
}

export function saveConnection(input: {
  token: string;
  meta: Omit<PairedConnection, "lastSeenAt" | "pairingId">;
}): Promise<void> {
  return changeConnection(async () => {
    const previous = await loadConnection();
    const pairingId = Crypto.randomUUID();
    await SecureStore.setItemAsync(TOKEN_KEY, input.token);
    try {
      await getDatabase().withTransactionAsync(async () => {
        await setSetting(META_KEY, JSON.stringify({ ...input.meta, pairingId, lastSeenAt: null }));
        // 换桌面实例/地址/授权后旧增量游标不再适用：服务端变更序号按实例独立，
        // 沿用旧游标会让 pull 跳过新桌面端的早期变更（2026-11-13 真机实测）。
        const destination = novelDraftDestination(input.meta);
        const previousDestination = novelDraftDestination(previous);
        const mirrorDestination = await getSetting(NOVEL_MIRROR_DESTINATION_KEY);
        // 同一授权换地址：旧草稿仍合法；新实例/证书/授权：旧稿永久留本机，
        // 不能拿 B 的授权上传 A 的内容。镜像也不能冒充新对端的章节。
        if (previousDestination !== destination || !destination || mirrorDestination !== destination) {
          if (previousDestination !== destination || !destination) await holdNovelScopeQueue(getDatabase());
          // 摘录提交只发往入队时确认的电脑：电脑身份变化后旧目标失效，不自动改投。
          await markNovelIntakeStalePairInTx(getDatabase(), destination);
          await resetNovelMirrorForDestination(getDatabase(), destination);
          await saveSyncCursor("");
        } else if (connectionIdentityChanged(previous, input.meta)) {
          await saveSyncCursor("");
        }
      });
    } catch (error) {
      // 元数据写失败时清掉令牌，避免留下无法展示/无法解除的孤儿凭据。
      await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => undefined);
      throw error;
    }
    // 配对成功后按「后台仅拉取」开关决定是否注册周期任务（未开启时为无害空操作）。
    requestBackgroundPullScheduleSync();
  });
}


function sameAddressMigrationSnapshot(expected: PairedConnection, current: PairedConnection): boolean {
  return !connectionIdentityChanged(expected, current) && expected.host === current.host &&
    expected.port === current.port && expected.pairingId === current.pairingId &&
    expected.pairedAt === current.pairedAt && expected.tlsFingerprint === current.tlsFingerprint;
}

/** Explicit same-device address update. No re-pairing or resets. The old
 * address remains authoritative until the exact pinned/authenticated probe
 * succeeds and the address-only SQLite CAS commits. */
export async function migrateConnectionAddress(
  expected: PairedConnection, rawAddress: string,
  options: { native?: SecureHttpNative } = {},
): Promise<PairedConnection> {
  const signal = connectionSignal();
  const { connection, token } = await withSyncConnection(signal, expected, async current => {
    if (!sameAddressMigrationSnapshot(expected, current)) throw connectionCancelled();
    const token = await readToken();
    if (!token || !current.baseUrl.startsWith("https://")) {
      throw new AppError("validation", "当前连接缺少有效凭据，不能直接更新地址", undefined, "migration_unverified_pair");
    }
    return { connection: current, token };
  });
  const candidate = normalizeAddressMigration(rawAddress, connection.port);
  if (!candidate) throw new AppError("validation", "请输入有效的 HTTPS 主机与端口", undefined, "invalid_address");
  // Network wait is outside the local connection queue. Candidate failures
  // never mark the existing connection offline/revoked or change credentials.
  await verifyMigrationEndpoint(candidate, connection, token, signal, options.native);

  return withSyncConnection(signal, connection, async current => {
    if (!sameAddressMigrationSnapshot(connection, current) || await readToken() !== token || signal.aborted) {
      throw connectionCancelled();
    }
    if (current.baseUrl === candidate.baseUrl && current.host === candidate.host && current.port === candidate.port) {
      return current; // same exact address already verified; no writes or churn.
    }
    // Keep every existing metadata field (including unknown future fields).
    // Single exact-row CAS; don't invoke saveConnection() or any mirror/cursor
    // reset because device id, instance, token, pin and pairing generation
    // have all been verified unchanged. Network endpoint != data destination.
    const raw = await getSetting(META_KEY);
    const persisted = parseMeta(raw);
    if (!raw || !persisted || !sameAddressMigrationSnapshot(connection, persisted) || signal.aborted) {
      throw connectionCancelled();
    }
    const next = JSON.stringify({ ...JSON.parse(raw), ...candidate });
    await getDatabase().withTransactionAsync(async () => {
      if (signal.aborted) throw connectionCancelled();
      const result = await getDatabase().runAsync("UPDATE kv SET value = ? WHERE key = ? AND value = ?", [next, META_KEY, raw]);
      if (result.changes !== 1 || signal.aborted) throw connectionCancelled();
    });
    // Commit is durable. Abort old in-flight rounds only now. A competing
    // queued pairing may already have advanced the signal; don't cancel it.
    if (signal === connectionSignal()) invalidateConnection();
    return { ...persisted, ...candidate };
  });
}

export function touchConnection(
  at: string,
  expected?: PairedConnection,
  signal = connectionSignal(),
): Promise<void> {
  const touch = (meta: PairedConnection) => setSetting(META_KEY, JSON.stringify({ ...meta, lastSeenAt: at }));
  if (expected) return withSyncConnection(signal, expected, touch);
  return enqueue(async () => {
    const meta = await loadConnection();
    if (meta && !signal.aborted) await touch(meta);
  });
}

async function deleteConnection(): Promise<void> {
  const results = await Promise.allSettled([
    SecureStore.deleteItemAsync(TOKEN_KEY),
    deleteSetting(META_KEY),
  ]);
  const failure = results.find((result) => result.status === "rejected");
  if (failure && failure.status === "rejected") throw failure.reason;
  // 解除/清空配对后注销后台周期任务（开关保留，重新配对会自动恢复注册）。
  requestBackgroundPullScheduleSync();
}

export function clearConnection(): Promise<void> {
  return changeConnection(deleteConnection);
}

type UnpairResult =
  | { signal: AbortSignal; reset: true }
  | { signal: AbortSignal; reset: false; error: unknown };

/** 只有用户显式确认解除时才重置同步状态，期间新配对须排在清理之后。 */
export function unpairConnection(expected: PairedConnection): Promise<UnpairResult> {
  return changeConnection<UnpairResult>(async () => {
    const signal = connectionSignal();
    try {
      await deleteConnection();
    } catch (error) {
      if (signal.aborted) throw connectionCancelled();
      throw error;
    }
    try {
      await resetSyncState();
      return { signal, reset: true };
    } catch (error) {
      return { signal, reset: false, error };
    }
  }, expected);
}
