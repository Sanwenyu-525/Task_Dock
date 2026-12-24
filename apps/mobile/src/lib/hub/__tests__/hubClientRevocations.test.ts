// HubClient 撤销列表端点测试：POST /v1/revocations/list 的签名体、since 可选传递、
// 响应校验与 403 DEVICE_REVOKED 错误映射。
import { describe, expect, it, vi } from "vitest";

import type { DeviceIdentityApi } from "../identity";
import { createHubClient } from "../hubClient";

const DEVICE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function identity(deviceId: string): DeviceIdentityApi {
  return {
    async ensureIdentity() {
      return { deviceId, publicKeyBase64: "k", fingerprint: "f" } as never;
    },
    async getIdentity() {
      return { deviceId, publicKeyBase64: "k", fingerprint: "f" } as never;
    },
    async signPayload(payload: string) {
      return `signed:${payload.length}`;
    },
    async signCanonical() {
      return "sig";
    },
    async getFingerprint() {
      return "0123456789abcdef0123456789abcdef";
    },
    async getProtectionLevel() {
      return "software";
    },
    async deleteIdentity() {},
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("HubClient.listRevocations", () => {
  it("签名 POST /v1/revocations/list 并返回解析后的撤销记录", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        ok: true,
        revocations: [
          { deviceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", reason: "user_revoked", revokedAt: "2026-12-19T11:00:00.000Z" },
        ],
      }),
    );
    const client = createHubClient({
      baseUrl: "https://hub.example.com/",
      identity: identity(DEVICE_ID),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => Date.UTC(2026, 11, 19, 12, 0, 0),
      newNonce: () => "nonce-1",
    });

    const result = await client.listRevocations({ since: "2026-12-19T10:00:00.000Z" });
    expect(result.revocations).toHaveLength(1);
    expect(result.revocations[0]).toMatchObject({ reason: "user_revoked" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://hub.example.com/v1/revocations/list");
    expect(init.method).toBe("POST");
    const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(sent.deviceId).toBe(DEVICE_ID);
    expect(sent.since).toBe("2026-12-19T10:00:00.000Z");
    expect(sent.timestamp).toBe("2026-12-19T12:00:00.000Z");
    expect(sent.nonce).toBe("nonce-1");
    const signature = sent.signature;
    expect(typeof signature).toBe("string");
    expect(String(signature).startsWith("signed:")).toBe(true);
  });

  it("响应缺少 revocations 或字段非法时抛 SERVER_INVALID", async () => {
    const client = createHubClient({
      baseUrl: "https://hub.example.com",
      identity: identity(DEVICE_ID),
      fetchImpl: (async () => jsonResponse(200, { ok: true, revocations: [{ deviceId: 1 }] })) as unknown as typeof fetch,
    });
    await expect(client.listRevocations()).rejects.toMatchObject({
      name: "HubApiError",
      code: "SERVER_INVALID",
    });
  });

  it("403 DEVICE_REVOKED 映射为稳定错误码", async () => {
    const client = createHubClient({
      baseUrl: "https://hub.example.com",
      identity: identity(DEVICE_ID),
      fetchImpl: (async () =>
        jsonResponse(403, {
          ok: false,
          error: { code: "DEVICE_REVOKED", message: "device revoked" },
        })) as unknown as typeof fetch,
    });
    await expect(client.listRevocations()).rejects.toMatchObject({
      name: "HubApiError",
      code: "DEVICE_REVOKED",
      status: 403,
    });
  });
});