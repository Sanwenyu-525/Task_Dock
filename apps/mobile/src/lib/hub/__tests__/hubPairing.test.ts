// Personal Hub 手机端 P3 契约测试：canonical 向量、二维码校验、pairWithHub 编排与身份封装 fail-closed。
import { randomUUID } from "node:crypto";
import nacl from "tweetnacl";
import { decodeBase64, decodeUTF8, encodeBase64, encodeUTF8 } from "tweetnacl-util";
import { describe, expect, it, vi } from "vitest";

import { canonicalStringify, signablePayload } from "../canonical";
import { createDeviceIdentityApi, type DeviceIdentityApi } from "../identity";
import type { HubClient, HubPeer } from "../hubClient";
import {
  HubPairingError,
  pairWithHub,
  parseHubInvitation,
  toInvitationView,
  type HubPairingState,
} from "../pairing";
import { sha256Hex } from "../../sync/sha256";

const NOW = 1_800_000_000_000;

function base64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function buildInvitation(
  overrides: {
    now?: number;
    exp?: string;
    cp?: string;
    v?: number;
    extra?: Record<string, unknown>;
    tamperAfterSign?: (fields: Record<string, unknown>) => Record<string, unknown>;
  } = {},
): { qrPayload: string; claims: Record<string, unknown>; keyPair: nacl.SignKeyPair; hfp: string } {
  const seed = new Uint8Array(32).fill(0x01);
  const keyPair = nacl.sign.keyPair.fromSeed(seed);
  const hkp = encodeBase64(keyPair.publicKey);
  const hfp = sha256Hex(keyPair.publicKey).slice(0, 32);
  const claims: Record<string, unknown> = {
    v: overrides.v ?? 1,
    cp: overrides.cp ?? "https://hub.example.com",
    iid: randomUUID(),
    sec: encodeBase64(new Uint8Array(16).fill(0x07)),
    nonce: randomUUID(),
    exp: overrides.exp ?? new Date((overrides.now ?? NOW) + 5 * 60_000).toISOString(),
    hid: randomUUID(),
    hpk: hkp,
    hfp,
  };
  const signature = nacl.sign.detached(
    decodeUTF8(canonicalStringify(claims)),
    keyPair.secretKey,
  );
  const signed = { ...claims, sig: encodeBase64(signature) };
  const finalFields = overrides.tamperAfterSign
    ? overrides.tamperAfterSign({ ...signed })
    : signed;
  return {
    qrPayload: base64Url(decodeUTF8(JSON.stringify({ ...finalFields, ...overrides.extra }))),
    claims,
    keyPair,
    hfp,
  };
}

function fakeIdentity(hfp: string): DeviceIdentityApi & { ensureCalls: number } {
  const publicKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(0x01)).publicKey;
  return {
    ensureCalls: 0,
    async ensureIdentity() {
      this.ensureCalls += 1;
      return { deviceId: randomUUID(), publicKeyBase64: encodeBase64(publicKey), fingerprint: hfp };
    },
    async getIdentity() {
      return null;
    },
    async signPayload() {
      return encodeBase64(new Uint8Array(64));
    },
    async signCanonical() {
      return encodeBase64(new Uint8Array(64));
    },
    async getFingerprint() {
      return hfp;
    },
    async getProtectionLevel() {
      return "software" as const;
    },
    async deleteIdentity() {},
  };
}

function fakeClient(options: {
  statuses: Array<{ status: "awaiting_pc_approval" | "approved" | "rejected" | "expired"; peer?: HubPeer }>;
  ack?: { requestId: string; status: "awaiting_pc_approval"; expiresAt: string };
}): HubClient & { submits: Array<Record<string, unknown>> } {
  const submits: Array<Record<string, unknown>> = [];
  let index = 0;
  return {
    baseUrl: "https://hub.example.com",
    submits,
    async submitPairingRequest(input) {
      submits.push(input);
      return options.ack ?? {
        requestId: "req-1",
        status: "awaiting_pc_approval",
        expiresAt: new Date(NOW + 5 * 60_000).toISOString(),
      };
    },
    async getPairingStatus() {
      const next = options.statuses[Math.min(index, options.statuses.length - 1)];
      index += 1;
      return next;
    },
    async listRevocations() {
      return { revocations: [] };
    },
  };
}

describe("Personal Hub canonical JSON 与签名载荷", () => {
  it("与三端契约固定向量逐字节一致", () => {
    const input = { b: 1, a: "x", nested: { z: true, y: [3, 2, 1] } };
    expect(canonicalStringify(input)).toBe(
      '{"a":"x","b":1,"nested":{"y":[3,2,1],"z":true}}',
    );
    // 与云端 canonical.ts 的契约向量一致（键序、数组保序、剔除 undefined）。
    expect(canonicalStringify({ u: undefined, a: 1, n: null })).toBe('{"a":1,"n":null}');
    expect(signablePayload({ ...input, signature: "ignored" })).toBe(
      canonicalStringify(input),
    );
  });
});

describe("Personal Hub 二维码解析", () => {
  it("合法二维码解析成功并保留原始字段", () => {
    const { qrPayload, claims, hfp } = buildInvitation();
    const invitation = parseHubInvitation(qrPayload, { now: () => NOW });
    expect(invitation).toMatchObject(claims);
    expect(invitation.hfp).toBe(hfp);
    expect(toInvitationView(invitation)).not.toHaveProperty("sec");
  });

  it("篡改字段后签名校验失败", () => {
    const { qrPayload } = buildInvitation({
      tamperAfterSign: (fields) => ({ ...fields, cp: "https://evil.example.com" }),
    });
    try {
      parseHubInvitation(qrPayload, { now: () => NOW });
      throw new Error("should fail");
    } catch (error) {
      expect(error).toBeInstanceOf(HubPairingError);
      expect((error as HubPairingError).code).toBe("QR_SIGNATURE_INVALID");
    }
  });

  it("过期二维码被拒绝（含刚好到期边界）", () => {
    const exp = new Date(NOW).toISOString();
    const { qrPayload } = buildInvitation({ exp });
    expect(() => parseHubInvitation(qrPayload, { now: () => NOW })).toThrowError(
      expect.objectContaining({ code: "QR_EXPIRED" }),
    );
  });

  it("不支持的版本、额外字段、非 HTTPS 地址均拒绝", () => {
    expect(() =>
      parseHubInvitation(buildInvitation({ v: 2 }).qrPayload, { now: () => NOW }),
    ).toThrowError(expect.objectContaining({ code: "VERSION_UNSUPPORTED" }));
    expect(() =>
      parseHubInvitation(buildInvitation({ extra: { grant: "x" } }).qrPayload, {
        now: () => NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: "QR_INVALID" }));
    expect(() =>
      parseHubInvitation(buildInvitation({ cp: "http://hub.example.com" }).qrPayload, {
        now: () => NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: "INSECURE_URL" }));
  });

  it("指纹与公钥不一致时拒绝", () => {
    const { qrPayload } = buildInvitation();
    const parsed = JSON.parse(encodeUTF8(decodeBase64(
      qrPayload.replace(/-/g, "+").replace(/_/g, "/") +
        "=".repeat((4 - (qrPayload.length % 4)) % 4),
    ))) as Record<string, unknown>;
    parsed.hfp = "0".repeat(32);
    // 重新用「不匹配的公钥/指纹」构造并签名（攻击者自洽但指纹规则不符）。
    const bad = base64Url(decodeUTF8(JSON.stringify({
      ...parsed,
      sig: encodeBase64(new Uint8Array(64)),
    })));
    expect(() => parseHubInvitation(bad, { now: () => NOW })).toThrowError(
      expect.objectContaining({ code: "QR_FINGERPRINT_MISMATCH" }),
    );
  });
});

describe("Personal Hub 配对编排 pairWithHub", () => {
  it("等待 PC 批准 → 批准 → 校验电脑指纹并返回 peer；不把 secret 交给 UI", async () => {
    const { qrPayload, claims, hfp } = buildInvitation();
    const identity = fakeIdentity(hfp);
    const peer: HubPeer = {
      deviceId: String(claims.hid),
      displayName: "My PC",
      deviceType: "windows-hub",
      identityFingerprint: hfp,
    };
    const client = fakeClient({
      statuses: [{ status: "awaiting_pc_approval" }, { status: "approved", peer }],
    });
    const states: HubPairingState[] = [];
    const audit = vi.fn();
    const result = await pairWithHub({
      qrPayload,
      identity,
      deviceName: "Pixel 8",
      createClient: () => client,
      onState: (state) => states.push(state),
      now: () => NOW,
      sleep: async () => {},
      audit,
    });

    expect(result.status).toBe("approved");
    expect(result.peer).toEqual(peer);
    expect(result.invitation).not.toHaveProperty("sec");
    expect(identity.ensureCalls).toBe(1);
    expect(client.submits).toHaveLength(1);
    expect(client.submits[0]).toMatchObject({
      invitationId: claims.iid,
      invitationSecret: claims.sec,
      displayName: "Pixel 8",
    });
    expect(states.map((s) => s.phase)).toEqual([
      "verified",
      "submitting",
      "awaiting_pc_approval",
      "awaiting_pc_approval",
      "approved",
    ]);
    // 任何 UI 状态都不携带邀请 secret。
    for (const state of states) {
      if ("invitation" in state && state.invitation) {
        expect(state.invitation).not.toHaveProperty("sec");
      }
    }
  });

  it("批准返回的电脑指纹与二维码不一致时安全终止（SERVER_INVALID）", async () => {
    const { qrPayload, claims, hfp } = buildInvitation();
    const identity = fakeIdentity(hfp);
    const client = fakeClient({
      statuses: [
        {
          status: "approved",
          peer: {
            deviceId: String(claims.hid),
            displayName: "MITM",
            deviceType: "windows-hub",
            identityFingerprint: "f".repeat(32),
          },
        },
      ],
    });
    await expect(
      pairWithHub({
        qrPayload,
        identity,
        deviceName: "Pixel 8",
        createClient: () => client,
        now: () => NOW,
        sleep: async () => {},
        audit: () => {},
      }),
    ).rejects.toMatchObject({ code: "SERVER_INVALID" });
  });

  it("电脑拒绝返回 rejected；到达截止时间返回 expired", async () => {
    const { qrPayload, hfp } = buildInvitation();
    const rejected = await pairWithHub({
      qrPayload,
      identity: fakeIdentity(hfp),
      deviceName: "Pixel 8",
      createClient: () => fakeClient({ statuses: [{ status: "rejected" }] }),
      now: () => NOW,
      sleep: async () => {},
      audit: () => {},
    });
    expect(rejected.status).toBe("rejected");

    let tick = NOW;
    const expired = await pairWithHub({
      qrPayload,
      identity: fakeIdentity(hfp),
      deviceName: "Pixel 8",
      createClient: () => fakeClient({ statuses: [{ status: "awaiting_pc_approval" }] }),
      now: () => tick,
      sleep: async (ms) => {
        tick += ms;
      },
      pollIntervalMs: 60_000,
      audit: () => {},
    });
    expect(expired.status).toBe("expired");
  });

  it("设备身份不可用时不提交配对申请（fail-closed）", async () => {
    const { qrPayload, hfp } = buildInvitation();
    const identity = fakeIdentity(hfp);
    identity.getIdentity = async () => null;
    identity.ensureIdentity = async () => {
      throw new Error("keystore unavailable");
    };
    const client = fakeClient({ statuses: [{ status: "awaiting_pc_approval" }] });
    await expect(
      pairWithHub({
        qrPayload,
        identity,
        deviceName: "Pixel 8",
        createClient: () => client,
        now: () => NOW,
        audit: () => {},
      }),
    ).rejects.toMatchObject({ code: "IDENTITY_UNAVAILABLE" });
    expect(client.submits).toHaveLength(0);
  });
});

describe("Personal Hub 设备身份 JS 封装 fail-closed", () => {
  it("原生模块缺失时明确失败，绝不伪造密钥", async () => {
    const api = createDeviceIdentityApi(null);
    await expect(api.ensureIdentity()).rejects.toMatchObject({ code: "identity_unavailable" });
    await expect(api.signPayload("x")).rejects.toMatchObject({ code: "identity_unavailable" });
  });

  it("原生返回的指纹与公钥不一致时拒绝；合法时返回规范化身份", async () => {
    const keyPair = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(1));
    const publicKeyBase64 = encodeBase64(keyPair.publicKey);
    const fingerprint = sha256Hex(keyPair.publicKey).slice(0, 32).toUpperCase();
    const baseNative = {
      async ensureIdentity() {
        return { deviceId: "d-1", publicKeyBase64, fingerprint };
      },
      async getIdentity() {
        return null;
      },
      async sign() {
        return encodeBase64(new Uint8Array(64));
      },
      async getProtectionLevel() {
        return "tee" as const;
      },
      async deleteIdentity() {},
    };
    const api = createDeviceIdentityApi(baseNative);
    const identity = await api.ensureIdentity();
    expect(identity.fingerprint).toBe(fingerprint.toLowerCase());
    expect((await api.signPayload("payload")).length).toBeGreaterThan(0);

    const badFingerprint = createDeviceIdentityApi({
      ...baseNative,
      async ensureIdentity() {
        return { deviceId: "d-1", publicKeyBase64, fingerprint: "0".repeat(32) };
      },
    });
    await expect(badFingerprint.ensureIdentity()).rejects.toMatchObject({
      code: "identity_invalid",
    });

    const badSignature = createDeviceIdentityApi({
      ...baseNative,
      async sign() {
        return encodeBase64(new Uint8Array(32));
      },
    });
    await expect(badSignature.signPayload("payload")).rejects.toMatchObject({
      code: "identity_invalid",
    });
  });
});