// 已配对 Hub 本机记录测试：真实 SQLite（node:sqlite harness）+ 纯构造函数。
// 覆盖：批准结果→记录、身份不一致拒绝、固定能力（永不 REMOTE_CONTROL）、坏数据忽略、
// 同 Hub 覆盖、多个 Hub 排序与上限、解除配对清理。
import { beforeEach, describe, expect, it } from "vitest";

import { closeDatabase, openDatabase } from "../database";
import {
  PAIRED_HUBS_SETTING_KEY,
  getPairedHub,
  listPairedHubs,
  removePairedHub,
  savePairedHub,
} from "../hubPairingStore";
import { deleteSetting, setSetting } from "../kv";
import type { HubPairingResult } from "../../lib/hub/pairing";
import {
  pairedHubFromResult,
  type PairedHubRecord,
} from "../../lib/hub/pairedHub";

const HUB_ID = "11111111-1111-4111-8111-111111111111";
const HUB_ID_2 = "22222222-2222-4222-8222-222222222222";
const INVITATION_ID = "33333333-3333-4333-8333-333333333333";
const REQUEST_ID = "44444444-4444-4444-8444-444444444444";
const FINGERPRINT = "0123456789abcdef0123456789abcdef";
const PEER_FINGERPRINT = "abcdef0123456789abcdef0123456789";
const PUBKEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";

function approvedResult(overrides: Partial<HubPairingResult> = {}): HubPairingResult {
  return {
    invitation: {
      v: 1,
      cp: "https://hub.example.com",
      iid: INVITATION_ID,
      nonce: "nonce",
      exp: new Date(Date.now() + 60_000).toISOString(),
      hid: HUB_ID,
      hpk: PUBKEY,
      hfp: FINGERPRINT,
      sig: "sig",
    },
    requestId: REQUEST_ID,
    status: "approved",
    peer: {
      deviceId: HUB_ID,
      displayName: "书房电脑",
      deviceType: "windows-hub",
      identityFingerprint: FINGERPRINT,
    },
    ...overrides,
  };
}

function storedRecord(overrides: Partial<PairedHubRecord> = {}): PairedHubRecord {
  return {
    ...pairedHubFromResult(approvedResult(), Date.UTC(2026, 11, 19, 10, 0, 0)),
    ...overrides,
  };
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
  await deleteSetting(PAIRED_HUBS_SETTING_KEY);
});

describe("pairedHubFromResult", () => {
  it("批准结果生成不含密钥的本机记录，能力固定为 DEVICE_PAIRED + HUB_DISCOVERY", () => {
    const record = pairedHubFromResult(approvedResult(), Date.UTC(2026, 11, 19, 10, 0, 0));
    expect(record.hubDeviceId).toBe(HUB_ID);
    expect(record.displayName).toBe("书房电脑");
    expect(record.deviceType).toBe("windows-hub");
    expect(record.identityFingerprint).toBe(FINGERPRINT);
    expect(record.identityPublicKey).toBe(PUBKEY);
    expect(record.controlPlaneUrl).toBe("https://hub.example.com");
    expect(record.invitationId).toBe(INVITATION_ID);
    expect(record.requestId).toBe(REQUEST_ID);
    expect(record.pairedAt).toBe("2026-12-19T10:00:00.000Z");
    expect(record.capabilities).toEqual(["DEVICE_PAIRED", "HUB_DISCOVERY"]);
    expect(record.capabilities).not.toContain("REMOTE_CONTROL");
    expect(JSON.stringify(record)).not.toContain("sec");
  });

  it("拒绝未批准、缺 peer、身份/指纹不一致或非 windows-hub 的结果", () => {
    expect(() => pairedHubFromResult(approvedResult({ status: "rejected" }), Date.now())).toThrow();
    expect(() => pairedHubFromResult(approvedResult({ peer: undefined }), Date.now())).toThrow();
    expect(() =>
      pairedHubFromResult(
        approvedResult({
          peer: {
            deviceId: HUB_ID,
            displayName: "书房电脑",
            deviceType: "windows-hub",
            identityFingerprint: PEER_FINGERPRINT,
          },
        }),
        Date.now(),
      ),
    ).toThrow();
    expect(() =>
      pairedHubFromResult(
        approvedResult({
          peer: {
            deviceId: HUB_ID,
            displayName: "Android",
            deviceType: "android",
            identityFingerprint: FINGERPRINT,
          },
        }),
        Date.now(),
      ),
    ).toThrow();
  });
});

describe("已配对 Hub 本机持久化", () => {
  it("保存后读回，并在同 Hub 再次配对时覆盖旧记录而非重复", async () => {
    const first = storedRecord();
    await savePairedHub(first);
    expect(await getPairedHub(HUB_ID)).toEqual(first);

    const refreshed = storedRecord({ displayName: "新电脑名", pairedAt: "2026-12-20T10:00:00.000Z" });
    await savePairedHub(refreshed);
    const hubs = await listPairedHubs();
    expect(hubs).toHaveLength(1);
    expect(hubs[0].displayName).toBe("新电脑名");
  });

  it("多个 Hub 按配对时间倒序保存，最多保留 8 台", async () => {
    const base = storedRecord();
    await savePairedHub({ ...base, hubDeviceId: HUB_ID_2, pairedAt: "2026-12-18T10:00:00.000Z" });
    await savePairedHub({ ...base, pairedAt: "2026-12-19T10:00:00.000Z" });
    expect((await listPairedHubs()).map((hub) => hub.hubDeviceId)).toEqual([HUB_ID, HUB_ID_2]);

    for (let i = 0; i < 10; i += 1) {
      const suffix = String(i).padStart(12, "0");
      await savePairedHub({
        ...base,
        hubDeviceId: `55555555-5555-4555-8555-${suffix}`,
        pairedAt: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
      });
    }
    expect((await listPairedHubs()).length).toBeLessThanOrEqual(8);
  });

  it("坏 JSON、非法记录与带 REMOTE_CONTROL 的记录不会被读入", async () => {
    await setSetting(PAIRED_HUBS_SETTING_KEY, "{not json");
    expect(await listPairedHubs()).toEqual([]);

    const valid = storedRecord();
    await setSetting(
      PAIRED_HUBS_SETTING_KEY,
      JSON.stringify([
        valid,
        { ...valid, hubDeviceId: HUB_ID_2, capabilities: ["DEVICE_PAIRED", "REMOTE_CONTROL"] },
        { ...valid, hubDeviceId: "not-uuid" },
      ]),
    );
    const hubs = await listPairedHubs();
    expect(hubs).toHaveLength(1);
    expect(hubs[0].hubDeviceId).toBe(HUB_ID);
  });

  it("savePairedHub 拒绝非法记录；removePairedHub 解除后不再读回", async () => {
    await expect(savePairedHub({ ...storedRecord(), hubDeviceId: "bad" })).rejects.toThrow();
    await savePairedHub(storedRecord());
    await removePairedHub(HUB_ID);
    expect(await getPairedHub(HUB_ID)).toBeNull();
    await removePairedHub(HUB_ID);
  });
});