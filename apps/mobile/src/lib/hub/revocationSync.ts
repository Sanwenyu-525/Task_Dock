// 已配对 Hub 撤销状态同步（P3 撤销收口）：重连时拉取云端撤销列表，本地解除已撤销关系。
//
// 语义：
// - `POST /v1/revocations/list` 本身需要本机签名；设备已被撤销时服务端返回 403 DEVICE_REVOKED，
//   这同样说明本机与对应电脑的配对关系已失效，应立即移除本机记录；
// - 网络失败 / 5xx 等只记录失败，不误删本地配对关系，下次重试；
// - 每台 Hub 独立控制面，互不影响；只移除云端正报告本机 deviceId 被撤销的 Hub。
import { toHubApiError, type HubClient } from "./hubClient";
import type { DeviceIdentityApi } from "./identity";
import type { PairedHubRecord } from "./pairedHub";

export interface SyncPairedHubRevocationsOptions {
  hubs: PairedHubRecord[];
  identity: DeviceIdentityApi;
  createClient: (baseUrl: string) => HubClient;
  removeHub: (hubDeviceId: string) => Promise<void>;
}

export interface RevocationSyncFailure {
  hubDeviceId: string;
  code: string;
}

export interface SyncPairedHubRevocationsResult {
  checked: number;
  revokedHubIds: string[];
  failures: RevocationSyncFailure[];
}

export async function syncPairedHubRevocations(
  options: SyncPairedHubRevocationsOptions,
): Promise<SyncPairedHubRevocationsResult> {
  const result: SyncPairedHubRevocationsResult = { checked: 0, revokedHubIds: [], failures: [] };
  if (options.hubs.length === 0) return result;

  let identity: Awaited<ReturnType<DeviceIdentityApi["getIdentity"]>>;
  try {
    identity = await options.identity.getIdentity();
  } catch (error) {
    const apiError = toHubApiError(error);
    result.failures.push({ hubDeviceId: "*", code: apiError.code });
    return result;
  }
  if (!identity) {
    result.failures.push({ hubDeviceId: "*", code: "IDENTITY_UNAVAILABLE" });
    return result;
  }

  for (const hub of options.hubs) {
    result.checked += 1;
    let shouldRemove = false;
    try {
      const client = options.createClient(hub.controlPlaneUrl);
      const { revocations } = await client.listRevocations();
      shouldRemove = revocations.some((record) => record.deviceId === identity.deviceId);
    } catch (error) {
      const apiError = toHubApiError(error);
      if (apiError.code === "DEVICE_REVOKED") {
        shouldRemove = true;
      } else {
        result.failures.push({ hubDeviceId: hub.hubDeviceId, code: apiError.code });
        continue;
      }
    }

    if (!shouldRemove) continue;
    try {
      await options.removeHub(hub.hubDeviceId);
      result.revokedHubIds.push(hub.hubDeviceId);
    } catch (error) {
      const apiError = toHubApiError(error);
      result.failures.push({ hubDeviceId: hub.hubDeviceId, code: apiError.code });
    }
  }
  return result;
}