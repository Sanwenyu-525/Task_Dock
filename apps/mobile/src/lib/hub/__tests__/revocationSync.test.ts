// 已配对 Hub 撤销同步测试：撤销列表命中 / 403 DEVICE_REVOKED / 网络失败不误删 / 多 Hub 隔离。
import { describe, expect, it, vi } from "vitest";

import type { HubClient, RevocationListResult } from "../hubClient";
import { HubApiError } from "../hubClient";
import type { DeviceIdentityApi } from "../identity";
import type { PairedHubRecord } from "../pairedHub";
import { syncPairedHubRevocations } from "../revocationSync";

const DEVICE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HUB_ID = "11111111-1111-4111-8111-111111111111";
const HUB_ID_2 = "22222222-2222-4222-8222-222222222222";
const OTHER_DEVICE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function hub(overrides: Partial<PairedHubRecord> = {}): PairedHubRecord {
  return {
    hubDeviceId: HUB_ID,
    displayName: "书房电脑",
    deviceType: "windows-hub",
    identityFingerprint: "0123456789abcdef0123456789abcdef",
    identityPublicKey: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
    controlPlaneUrl: "https://hub.example.com",
    invitationId: "33333333-3333-4333-8333-333333333333",
    requestId: "44444444-4444-4444-8444-444444444444",
    pairedAt: "2026-12-19T10:00:00.000Z",
    capabilities: ["DEVICE_PAIRED", "HUB_DISCOVERY"],
    ...overrides,
  };
}

function identityOf(deviceId: string | null = DEVICE_ID): DeviceIdentityApi {
  return {
    async ensureIdentity() {
      throw new Error("not used");
    },
    async getIdentity() {
      if (!deviceId) return null;
      return {
        deviceId,
        publicKeyBase64: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
        fingerprint: "0123456789abcdef0123456789abcdef",
        protectionLevel: "software",
      } as never;
    },
  } as unknown as DeviceIdentityApi;
}

function clientWith(behavior: () => Promise<RevocationListResult>): HubClient {
  return {
    baseUrl: "https://hub.example.com",
    async submitPairingRequest() {
      throw new Error("not used");
    },
    async getPairingStatus() {
      throw new Error("not used");
    },
    listRevocations: behavior,
  };
}

describe("syncPairedHubRevocations", () => {
  it("撤销列表包含本机 deviceId 时移除对应 Hub 本机记录", async () => {
    const removeHub = vi.fn(async () => {});
    const result = await syncPairedHubRevocations({
      hubs: [hub()],
      identity: identityOf(),
      createClient: () =>
        clientWith(async () => ({
          revocations: [{ deviceId: DEVICE_ID, reason: "user_revoked", revokedAt: "2026-12-19T11:00:00.000Z" }],
        })),
      removeHub,
    });
    expect(result).toEqual({ checked: 1, revokedHubIds: [HUB_ID], failures: [] });
    expect(removeHub).toHaveBeenCalledWith(HUB_ID);
  });

  it("列表只有其他设备被撤销时不解除本机配对", async () => {
    const removeHub = vi.fn(async () => {});
    const result = await syncPairedHubRevocations({
      hubs: [hub()],
      identity: identityOf(),
      createClient: () =>
        clientWith(async () => ({
          revocations: [
            { deviceId: OTHER_DEVICE, reason: "user_revoked", revokedAt: "2026-12-19T11:00:00.000Z" },
          ],
        })),
      removeHub,
    });
    expect(result.revokedHubIds).toEqual([]);
    expect(result.failures).toEqual([]);
    expect(removeHub).not.toHaveBeenCalled();
  });

  it("撤销列表请求返回 403 DEVICE_REVOKED 时也移除本机记录", async () => {
    const removeHub = vi.fn(async () => {});
    const result = await syncPairedHubRevocations({
      hubs: [hub()],
      identity: identityOf(),
      createClient: () =>
        clientWith(async () => {
          throw new HubApiError("DEVICE_REVOKED", "设备已撤销", 403);
        }),
      removeHub,
    });
    expect(result.revokedHubIds).toEqual([HUB_ID]);
    expect(removeHub).toHaveBeenCalledWith(HUB_ID);
  });

  it("网络失败不误删配对记录，并记录失败码", async () => {
    const removeHub = vi.fn(async () => {});
    const result = await syncPairedHubRevocations({
      hubs: [hub()],
      identity: identityOf(),
      createClient: () =>
        clientWith(async () => {
          throw new HubApiError("NETWORK", "无法连接");
        }),
      removeHub,
    });
    expect(result.revokedHubIds).toEqual([]);
    expect(result.failures).toEqual([{ hubDeviceId: HUB_ID, code: "NETWORK" }]);
    expect(removeHub).not.toHaveBeenCalled();
  });

  it("多 Hub 隔离：一台已撤销、一台网络失败，只移除已撤销那台", async () => {
    const removeHub = vi.fn(async () => {});
    const result = await syncPairedHubRevocations({
      hubs: [
        hub(),
        hub({ hubDeviceId: HUB_ID_2, displayName: "办公室电脑", controlPlaneUrl: "https://hub2.example.com" }),
      ],
      identity: identityOf(),
      createClient: (baseUrl) =>
        clientWith(async () => {
          if (baseUrl === "https://hub.example.com") {
            return {
              revocations: [
                { deviceId: DEVICE_ID, reason: "user_revoked", revokedAt: "2026-12-19T11:00:00.000Z" },
              ],
            };
          }
          throw new HubApiError("TIMEOUT", "超时");
        }),
      removeHub,
    });
    expect(result.checked).toBe(2);
    expect(result.revokedHubIds).toEqual([HUB_ID]);
    expect(result.failures).toEqual([{ hubDeviceId: HUB_ID_2, code: "TIMEOUT" }]);
    expect(removeHub).toHaveBeenCalledTimes(1);
    expect(removeHub).toHaveBeenCalledWith(HUB_ID);
  });

  it("无本机身份时不做网络请求，交回 IDENTITY_UNAVAILABLE；空列表直接返回", async () => {
    const createClient = vi.fn();
    const result = await syncPairedHubRevocations({
      hubs: [hub()],
      identity: identityOf(null),
      createClient,
      removeHub: vi.fn(async () => {}),
    });
    expect(createClient).not.toHaveBeenCalled();
    expect(result).toEqual({
      checked: 0,
      revokedHubIds: [],
      failures: [{ hubDeviceId: "*", code: "IDENTITY_UNAVAILABLE" }],
    });

    const empty = await syncPairedHubRevocations({
      hubs: [],
      identity: identityOf(),
      createClient,
      removeHub: vi.fn(async () => {}),
    });
    expect(empty).toEqual({ checked: 0, revokedHubIds: [], failures: [] });
    expect(createClient).not.toHaveBeenCalled();
  });
});