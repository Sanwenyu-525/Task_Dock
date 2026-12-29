// secureFetch 注入链路测试：https 强制、pin 透传、取消映射、响应适配、TOFU 读取。
import { describe, expect, it, vi } from "vitest";

import { AppError } from "../../errors";
import { classifyTransferFailure } from "../transferError";
import {
  createLazyPinnedFetch,
  createSecureFetch,
  lastObservedServerFingerprint,
  resetSecureRequestIdForTest,
  type SecureHttpNative,
} from "../secureFetch";

function nativeFailure(code: string): Error {
  return Object.assign(new Error(`native ${code}`), { code });
}

function fakeNative(overrides: Partial<SecureHttpNative> = {}): SecureHttpNative & {
  requests: Array<Record<string, unknown>>;
} {
  const requests: Array<Record<string, unknown>> = [];
  return {
    requests,
    request: vi.fn(async (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body: string | null;
      timeoutMs: number;
      pin: string | null;
      requestId: number;
    }) => {
      requests.push({ ...options });
      return { status: 200, body: JSON.stringify({ ok: true }), observedFingerprint: null };
    }),
    cancel: vi.fn(),
    lastServerFingerprint: null,
    ...overrides,
  };
}

describe("createSecureFetch", () => {
  it("把原生结果适配成 HttpResponseLike（ok/status/json）", async () => {
    const native = fakeNative();
    const fetchImpl = createSecureFetch({ pin: "a".repeat(64) }, native);
    const response = await fetchImpl("https://192.168.1.10:47822/v1/ping", { method: "GET" });
    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("4xx/5xx 映射为 ok=false，body 原样可读", async () => {
    const native = fakeNative({
      request: async () => ({ status: 401, body: '{"error":"unauthorized"}', observedFingerprint: null }),
    });
    const response = await createSecureFetch({}, native)("https://host/v1/ping", {});
    expect(response.ok).toBe(false);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" });
  });

  it("拒绝 http:// URL（v1 遗留连接在客户端即被拦截，不再触网）", async () => {
    const native = fakeNative();
    const fetchImpl = createSecureFetch({}, native);
    await expect(fetchImpl("http://192.168.1.10:47822/v1/ping", {})).rejects.toMatchObject({
      kind: "validation",
    });
    expect(native.request).not.toHaveBeenCalled();
  });

  it("pin 原样传给原生层；空 pin 传 null", async () => {
    const pinned = fakeNative();
    await createSecureFetch({ pin: "A".repeat(64) }, pinned)("https://host/x", {});
    expect((pinned.requests[0] as { pin: string }).pin).toBe("a".repeat(64));

    const unpinned = fakeNative();
    await createSecureFetch({}, unpinned)("https://host/x", {});
    expect((unpinned.requests[0] as { pin: string | null }).pin).toBeNull();
  });

  it("非法 pin 在工厂即抛 validation（不触网）", () => {
    const native = fakeNative();
    expect(() => createSecureFetch({ pin: "短" }, native)).toThrow(AppError);
    expect(native.request).not.toHaveBeenCalled();
  });

  it("已 abort 的 signal 不发请求", async () => {
    const native = fakeNative();
    const controller = new AbortController();
    controller.abort();
    await expect(
      createSecureFetch({}, native)("https://host/x", { signal: controller.signal }),
    ).rejects.toMatchObject({ kind: "network" });
    expect(native.request).not.toHaveBeenCalled();
  });

  it("signal 取消会调用原生 cancel(requestId)", async () => {
    const native = fakeNative({
      request: (_options) =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error("cancelled")), 50);
        }),
    });
    const controller = new AbortController();
    const pending = createSecureFetch({}, native)("https://host/x", {
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: "network" });
    expect(native.cancel).toHaveBeenCalled();
  });

  it("即使原生排队取消不回调，JS 立即拒绝且不接纳迟到成功", async () => {
    let complete!: (result: { status: number; body: string; observedFingerprint: null }) => void;
    const native = fakeNative({
      request: () => new Promise(resolve => { complete = resolve; }),
      cancel: vi.fn(),
    });
    const controller = new AbortController();
    const pending = createSecureFetch({ pin: "a".repeat(64), timeoutMs: 30_000 }, native)(
      "https://host/v1/wait", { signal: controller.signal },
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    expect(native.cancel).toHaveBeenCalledTimes(1);
    complete({ status: 200, body: "{}", observedFingerprint: null });
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });

  it("请求头只透传字符串值", async () => {
    const native = fakeNative();
    await createSecureFetch({}, native)("https://host/x", {
      method: "POST",
      headers: { Authorization: "Bearer abc", "Content-Type": "application/json" },
      body: "{}",
    });
    const sent = native.requests[0] as { headers: Record<string, string>; body: string };
    expect(sent.headers).toEqual({ Authorization: "Bearer abc", "Content-Type": "application/json" });
    expect(sent.body).toBe("{}");
  });

  it.each([
    ["E_PIN_MISMATCH", "validation", "tls_pin_mismatch", "tls"],
    ["E_TLS_HANDSHAKE", "network", "tls_handshake", "tls"],
    ["E_REQUEST_TIMEOUT", "network", "request_timeout", "timeout"],
    ["E_NETWORK", "network", "offline", "offline"],
    ["E_CANCELLED", "network", "cancelled", "cancelled"],
    ["E_INSECURE_URL", "validation", "insecure_transport", "insecure"],
    ["E_UNKNOWN", "validation", "unknown", "unknown"],
  ] as const)(
    "原生 %s 映射为稳定的 JS 错误码与传输分类",
    async (nativeCode, kind, code, transferKind) => {
      const native = fakeNative({
        request: async () => {
          throw nativeFailure(nativeCode);
        },
      });
      let caught: unknown;
      try {
        await createSecureFetch({}, native)("https://host/x", {});
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ kind, code });
      const failure = classifyTransferFailure(caught);
      expect(failure.kind).toBe(transferKind);
      if (nativeCode === "E_UNKNOWN") {
        expect(failure.pending).toBe(false);
        expect(failure.retryable).toBe(false);
      }
    },
  );

  it("未知原生异常不会伪装成可重试离线", async () => {
    const native = fakeNative({
      request: async () => {
        throw new Error("unexpected native failure");
      },
    });
    await expect(createSecureFetch({}, native)("https://host/x", {})).rejects.toMatchObject({
      kind: "validation",
      code: "unknown",
    });
  });
});

describe("请求 ID 与取消隔离", () => {
  function controlledNative() {
    const pending = new Map<
      number,
      { resolve: (value: { status: number; body: string; observedFingerprint: string | null }) => void; reject: (error: unknown) => void }
    >();
    const native: SecureHttpNative & {
      requests: Array<{ requestId: number }>;
      pending: typeof pending;
    } = {
      requests: [],
      pending,
      request: (options) => {
        native.requests.push({ requestId: options.requestId });
        return new Promise((resolve, reject) => {
          pending.set(options.requestId, { resolve, reject });
        });
      },
      cancel: vi.fn((requestId: number) => {
        pending.get(requestId)?.reject(nativeFailure("E_CANCELLED"));
      }),
      lastServerFingerprint: null,
    };
    return native;
  }

  it("两个独立 Fetch 实例的请求 ID 不同（不能各自从 1 开始）", async () => {
    resetSecureRequestIdForTest();
    const native = controlledNative();
    const syncClient = createSecureFetch({}, native);
    const fileClient = createSecureFetch({}, native);

    const first = syncClient("https://host/v1/changes", {});
    const second = fileClient("https://host/v1/files", {});
    const ids = native.requests.map((item) => item.requestId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);

    native.pending.get(ids[0])?.resolve({ status: 200, body: "{}", observedFingerprint: null });
    native.pending.get(ids[1])?.resolve({ status: 200, body: "{}", observedFingerprint: null });
    await Promise.all([first, second]);
  });

  it("取消 A 只影响 A，B 继续成功", async () => {
    const native = controlledNative();
    const clientA = createSecureFetch({}, native);
    const clientB = createSecureFetch({}, native);
    const controllerA = new AbortController();

    const requestA = clientA("https://host/a", { signal: controllerA.signal });
    const requestB = clientB("https://host/b", {});
    const [idA, idB] = native.requests.map((item) => item.requestId);
    expect(idA).not.toBe(idB);

    controllerA.abort();
    await expect(requestA).rejects.toMatchObject({ code: "cancelled" });
    expect(native.cancel).toHaveBeenCalledTimes(1);
    expect(native.cancel).toHaveBeenCalledWith(idA);
    // B 仍未决，没有被 A 的取消波及
    expect(native.pending.has(idB)).toBe(true);

    native.pending.get(idB)?.resolve({ status: 200, body: '{"ok":1}', observedFingerprint: null });
    await expect(requestB).resolves.toMatchObject({ ok: true, status: 200 });
  });

  it("快速完成后再次请求不会复用或残留 ID", async () => {
    resetSecureRequestIdForTest();
    const native = fakeNative();
    const client = createSecureFetch({}, native);
    await client("https://host/a", {});
    await client("https://host/b", {});
    const ids = native.requests.map((item) => (item as { requestId: number }).requestId);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe("createLazyPinnedFetch", () => {
  it("首次请求解析 pin 并缓存（loadPin 只调用一次）", async () => {
    const native = fakeNative();
    const loadPin = vi.fn(async () => "b".repeat(64));
    const fetchImpl = createLazyPinnedFetch(loadPin, native);
    await fetchImpl("https://host/a", {});
    await fetchImpl("https://host/b", {});
    expect(loadPin).toHaveBeenCalledTimes(1);
    expect((native.requests[0] as { pin: string }).pin).toBe("b".repeat(64));
    expect((native.requests[1] as { pin: string }).pin).toBe("b".repeat(64));
  });

  it("loadPin 失败时缓存失效：下次请求会重试解析", async () => {
    const native = fakeNative();
    let attempts = 0;
    const loadPin = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("db closed");
      return "c".repeat(64);
    });
    const fetchImpl = createLazyPinnedFetch(loadPin, native);
    await expect(fetchImpl("https://host/a", {})).rejects.toBeInstanceOf(AppError);
    await expect(fetchImpl("https://host/a", {})).resolves.toMatchObject({ status: 200 });
    expect(attempts).toBe(2);
  });
});

describe("lastObservedServerFingerprint", () => {
  it("读取原生层观察到的指纹（TOFU 落库用）", () => {
    const native = fakeNative({ lastServerFingerprint: "d".repeat(64) });
    expect(lastObservedServerFingerprint(native)).toBe("d".repeat(64));
  });

  it("无原生模块时返回 null 而不是抛错", () => {
    expect(lastObservedServerFingerprint(null)).toBeNull();
  });
});
