import { beforeEach, describe, expect, it, vi } from "vitest";

const networkMock = vi.hoisted(() => ({
  available: true,
  getNetworkState: vi.fn(),
}));

vi.mock("../../../modules/network-state", () => ({
  get networkStateAvailable() {
    return networkMock.available;
  },
  default: {
    getNetworkState: networkMock.getNetworkState,
  },
}));

const {
  isNovelShelfOffline,
  readNovelNetworkState,
  readNovelShelfOffline,
} = await import("../novelOffline");

describe("novelOffline", () => {
  beforeEach(() => {
    networkMock.available = true;
    networkMock.getNetworkState.mockReset();
  });

  it("网络明确为 none 时判定离线，即使没有同步失败", () => {
    networkMock.getNetworkState.mockReturnValue({
      metered: false,
      type: "none",
    });

    expect(readNovelNetworkState()).toEqual({ metered: false, type: "none" });
    expect(isNovelShelfOffline(0, "none")).toBe(true);
    expect(readNovelShelfOffline(0)).toBe(true);
  });

  it("wifi/蜂窝等可用网络且无同步失败时判定在线", () => {
    networkMock.getNetworkState.mockReturnValue({
      metered: true,
      type: "cellular",
    });

    expect(readNovelNetworkState()).toEqual({ metered: true, type: "cellular" });
    expect(isNovelShelfOffline(0, "cellular")).toBe(false);
    expect(readNovelShelfOffline(0)).toBe(false);
  });

  it("网络可用但存在同步失败时仍判定离线", () => {
    networkMock.getNetworkState.mockReturnValue({
      metered: false,
      type: "wifi",
    });

    expect(isNovelShelfOffline(2, "wifi")).toBe(true);
    expect(readNovelShelfOffline(2)).toBe(true);
  });

  it("原生 getNetworkState 抛错时降级 unknown，并保留同步失败信号", () => {
    networkMock.getNetworkState.mockImplementation(() => {
      throw new Error("network module unavailable");
    });

    expect(readNovelNetworkState()).toEqual({ metered: null, type: "unknown" });
    expect(readNovelShelfOffline(0)).toBe(false);
    expect(readNovelShelfOffline(1)).toBe(true);
  });

  it("模块缺失时降级 unknown，同步失败仍可触发离线态", () => {
    networkMock.available = false;

    expect(readNovelNetworkState()).toEqual({ metered: null, type: "unknown" });
    expect(readNovelShelfOffline(0)).toBe(false);
    expect(readNovelShelfOffline(3)).toBe(true);
  });

  it("原生返回非法结构时不崩溃，并回退同步失败判断", () => {
    networkMock.getNetworkState.mockReturnValue(null);

    expect(readNovelNetworkState()).toEqual({ metered: null, type: "unknown" });
    expect(readNovelShelfOffline(0)).toBe(false);

    networkMock.getNetworkState.mockReturnValue({ metered: "yes" });
    expect(readNovelNetworkState()).toEqual({ metered: null, type: "unknown" });
    expect(readNovelShelfOffline(1)).toBe(true);
  });
});
