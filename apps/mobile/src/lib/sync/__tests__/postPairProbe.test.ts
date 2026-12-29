// 配对成功后的首次连通性探测：真实 /v1/ping 决定「在线/离线」，绝不伪造在线。
import { beforeEach, describe, expect, it, vi } from "vitest";

import { closeDatabase, openDatabase } from "../../../db/database";
import {
  clearConnection,
  loadConnection,
  readToken,
  saveConnection,
  type PairedConnection,
} from "../../../db/syncConnection";
import { __resetLinkState, getLinkState, hydrateLinkState, reportLinkUnpaired } from "../linkState";
import {
  probeConnectionAfterPairing,
} from "../postPairProbe";
import type { FetchLike, HttpResponseLike } from "../pairClient";

const page = vi.hoisted(() => ({
  fetch: vi.fn<FetchLike>(),
  createSecureFetch: vi.fn(),
}));

vi.mock("../secureFetch", () => ({
  createSecureFetch: (...args: unknown[]) => {
    page.createSecureFetch(...args);
    return page.fetch;
  },
  lastObservedServerFingerprint: () => null,
}));

const TOKEN = "b".repeat(64);
const TLS_FP = "c".repeat(64);

function meta(overrides: Partial<Parameters<typeof saveConnection>[0]["meta"]> = {}) {
  return {
    baseUrl: "https://192.168.1.20:47822",
    host: "192.168.1.20",
    port: 47822,
    serverName: "TaskDock-Desktop",
    deviceId: "device-1",
    platform: "android",
    instanceId: "instance-1",
    fingerprint: "abcd1234",
    tlsFingerprint: TLS_FP,
    pairedAt: "2026-12-26T07:00:00Z",
    ...overrides,
  };
}

const pingOk: HttpResponseLike = {
  ok: true,
  status: 200,
  json: async () => ({ ok: true, server_name: "TaskDock-Desktop", device_id: "device-1" }),
};
const unauthorized: HttpResponseLike = {
  ok: false,
  status: 401,
  json: async () => ({ error: "unauthorized" }),
};

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

async function savedConnection(): Promise<PairedConnection> {
  await saveConnection({ token: TOKEN, meta: meta() });
  await hydrateLinkState();
  const connection = await loadConnection();
  if (!connection) throw new Error("测试连接未落库");
  return connection;
}

beforeEach(async () => {
  vi.resetAllMocks();
  __resetLinkState();
  await closeDatabase();
  await openDatabase();
  await clearConnection();
});

describe("配对后自动探测", () => {
  it("ping 成功：在线 + 刷新本机 lastSeenAt，ping 请求带新令牌与指纹", async () => {
    const connection = await savedConnection();
    page.fetch.mockResolvedValueOnce(pingOk);

    const result = await probeConnectionAfterPairing(connection);

    expect(result).toEqual({ online: true });
    expect(getLinkState()).toMatchObject({
      authorization: "paired",
      connection: "online",
      lastFailure: null,
      lastError: null,
    });
    expect(page.createSecureFetch).toHaveBeenCalledWith({ pin: TLS_FP }, null);
    expect(page.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = page.fetch.mock.calls[0];
    expect(url).toBe("https://192.168.1.20:47822/v1/ping");
    expect(init.method).toBe("GET");
    expect(init.headers?.Authorization).toBe(`Bearer ${TOKEN}`);
    const after = await loadConnection();
    expect(after?.lastSeenAt).toBeTruthy();
  });

  it("网络不可达：授权保持已配对、连接=离线，凭据不删除", async () => {
    const connection = await savedConnection();
    page.fetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const result = await probeConnectionAfterPairing(connection);

    expect(result.online).toBe(false);
    expect(result.message).toContain("无法连接桌面端");
    expect(getLinkState()).toMatchObject({
      authorization: "paired",
      connection: "offline",
      lastFailure: "offline",
    });
    expect(await readToken()).toBe(TOKEN);
    expect((await loadConnection())?.lastSeenAt).toBeNull();
  });

  it("401：授权失效但凭据保留，不把失败写成在线", async () => {
    const connection = await savedConnection();
    page.fetch.mockResolvedValueOnce(unauthorized);

    const result = await probeConnectionAfterPairing(connection);

    expect(result.online).toBe(false);
    expect(getLinkState().authorization).toBe("auth_invalid");
    expect(getLinkState().connection).not.toBe("online");
    expect(await readToken()).toBe(TOKEN);
    expect((await loadConnection())?.lastSeenAt).toBeNull();
  });

  it("缺少已固定 TLS 指纹：fail-closed，不发请求", async () => {
    await saveConnection({ token: TOKEN, meta: meta({ tlsFingerprint: "" }) });
    await hydrateLinkState();
    const connection = await loadConnection();

    const result = await probeConnectionAfterPairing(connection!);

    expect(result.online).toBe(false);
    expect(page.fetch).not.toHaveBeenCalled();
    expect(getLinkState()).toMatchObject({
      authorization: "security_error",
      connection: "untrusted",
    });
  });

  it("探测期间解除配对：迟到结果被丢弃，不把未配对状态改回在线", async () => {
    const connection = await savedConnection();
    const response = pending<HttpResponseLike>();
    page.fetch.mockReturnValueOnce(response.promise);

    const probe = probeConnectionAfterPairing(connection);
    await vi.waitFor(() => expect(page.fetch).toHaveBeenCalledTimes(1));
    expect(getLinkState().connection).toBe("checking");

    await clearConnection();
    reportLinkUnpaired();
    response.resolve(pingOk);

    await expect(probe).resolves.toEqual({ online: false });
    expect(getLinkState()).toMatchObject({ authorization: "unpaired", connection: "unknown" });
    expect(await loadConnection()).toBeNull();
  });
});