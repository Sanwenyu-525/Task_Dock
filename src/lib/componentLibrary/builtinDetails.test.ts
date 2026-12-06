import { beforeEach, describe, expect, it, vi } from "vitest";

const { load } = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("./builtinDetailLoaders.generated", () => ({
  BUILTIN_DETAIL_LOADERS: new Proxy({}, { get: () => load }),
}));

beforeEach(() => {
  vi.resetModules();
  load.mockReset();
});

describe("详情分片请求生命周期", () => {
  it("并发与后续读取共用同一分片，按资产类型和 ID 返回完整条目", async () => {
    const asset = { id: "asset", name: "Asset", props: [{ name: "requiredValue", required: true }] };
    let finish!: (value: unknown) => void;
    load.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { loadBuiltinDetail } = await import("./builtinDetails");
    const first = loadBuiltinDetail("react-component", "asset");
    const second = loadBuiltinDetail("react-component", "asset");
    expect(load).toHaveBeenCalledTimes(1);
    finish({ BUILTIN_DETAILS: { assets: [asset], styleAssets: [], hooks: [], tokens: [] } });
    expect(await first).toBe(asset);
    expect(await second).toBe(asset);
    expect(await loadBuiltinDetail("react-component", "asset")).toBe(asset);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("失败请求不污染缓存，下一次选择可重试", async () => {
    load.mockRejectedValueOnce(new Error("网络中断"))
      .mockResolvedValueOnce({ BUILTIN_DETAILS: { assets: [], styleAssets: [], hooks: [{ id: "hook", signature: "(): void" }], tokens: [] } });
    const { loadBuiltinDetail } = await import("./builtinDetails");
    await expect(loadBuiltinDetail("hook", "hook")).rejects.toThrow("网络中断");
    await expect(loadBuiltinDetail("hook", "hook")).resolves.toEqual({ id: "hook", signature: "(): void" });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
