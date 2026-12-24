import { describe, expect, it } from "vitest";

import { fallbackInsets, pickInsets } from "../insetsResolve";

describe("安全区解析", () => {
  it("Android edge-to-edge 下 screen 与 window 相等时沿用旧兜底 24dp（原生不可用路径）", () => {
    expect(
      fallbackInsets({ isAndroid: true, screenHeight: 800, windowHeight: 800, statusBarHeight: 36 }),
    ).toEqual({ top: 36, bottom: 24 });
  });

  it("Android 非 edge-to-edge 下按屏幕与窗口高度差推算底部空隙，封顶 48dp", () => {
    expect(
      fallbackInsets({ isAndroid: true, screenHeight: 800, windowHeight: 740, statusBarHeight: 24 }),
    ).toEqual({ top: 24, bottom: 36 });
    expect(
      fallbackInsets({ isAndroid: true, screenHeight: 800, windowHeight: 700, statusBarHeight: 24 }),
    ).toEqual({ top: 24, bottom: 48 });
  });

  it("Android 无状态栏高度时顶部按 24dp 兜底；iOS 底部按 8dp 兜底", () => {
    expect(
      fallbackInsets({ isAndroid: true, screenHeight: 800, windowHeight: 776, statusBarHeight: null }),
    ).toEqual({ top: 24, bottom: 24 });
    expect(
      fallbackInsets({ isAndroid: false, screenHeight: 844, windowHeight: 844, statusBarHeight: null }),
    ).toEqual({ top: 0, bottom: 8 });
  });

  it("原生底部 inset 为 0 是合法值（vivo 手势条不占系统 inset），不能被兜底覆盖", () => {
    expect(pickInsets({ top: 36, bottom: 24 }, { top: 36, bottom: 0 })).toEqual({ top: 36, bottom: 0 });
  });

  it("原生三键导航 48dp 时直接采用原生值", () => {
    expect(pickInsets({ top: 36, bottom: 24 }, { top: 36, bottom: 48 })).toEqual({
      top: 36,
      bottom: 48,
    });
  });

  it("原生值缺失或非法时按字段回退兜底", () => {
    const fallback = { top: 36, bottom: 24 };
    expect(pickInsets(fallback, null)).toEqual(fallback);
    expect(pickInsets(fallback, undefined)).toEqual(fallback);
    expect(pickInsets(fallback, { top: null, bottom: Number.NaN })).toEqual(fallback);
    expect(pickInsets(fallback, { top: -1, bottom: Number.POSITIVE_INFINITY })).toEqual(fallback);
  });

  it("原生 dp 小数取整", () => {
    expect(pickInsets({ top: 36, bottom: 24 }, { top: 35.6, bottom: 0.4 })).toEqual({
      top: 36,
      bottom: 0,
    });
  });
});