//! 外观参数模型：默认值、clamp 区间、容错解码与透明度映射。

import { describe, expect, it } from "vitest";
import {
  alphaFromClarity,
  appearanceFromJson,
  DEFAULT_APPEARANCE,
  normalizeAppearance,
} from "./shellAppearanceModel";

describe("shellAppearanceModel 默认值", () => {
  it("对齐原型 v5/v6：clarity 82 / blur 38 / radius 20 / 波浪开 / gain 46", () => {
    expect(DEFAULT_APPEARANCE).toEqual({
      version: 1,
      clarity: 82,
      blur: 38,
      radius: 20,
      wave_enabled: true,
      wave_gain: 46,
      dock_position: "center",
    });
  });
});

describe("normalizeAppearance 区间收敛", () => {
  it("越界取值收敛到上下限，布尔原样保留", () => {
    const normalized = normalizeAppearance({
      clarity: 10,
      blur: 90,
      radius: 40,
      wave_enabled: false,
      wave_gain: 5,
      dock_position: "left",
    });
    expect(normalized.clarity).toBe(25);
    expect(normalized.blur).toBe(64);
    expect(normalized.radius).toBe(30);
    expect(normalized.wave_gain).toBe(20);
    expect(normalized.wave_enabled).toBe(false);
    expect(normalized.dock_position).toBe("left");
  });

  it("缺失字段回默认，非法数值回默认", () => {
    const normalized = normalizeAppearance({ clarity: NaN });
    expect(normalized.clarity).toBe(DEFAULT_APPEARANCE.clarity);
    expect(normalized.blur).toBe(DEFAULT_APPEARANCE.blur);
    expect(normalized.radius).toBe(DEFAULT_APPEARANCE.radius);
    expect(normalized.wave_enabled).toBe(true);
    expect(normalized.wave_gain).toBe(46);
    expect(normalized.dock_position).toBe("center");
  });

  it("Dock 位置非法值回默认居中", () => {
    const bogus = { dock_position: "top" } as unknown as Partial<import("./shellAppearanceModel").ShellAppearance>;
    expect(normalizeAppearance(bogus).dock_position).toBe("center");
    expect(normalizeAppearance({ dock_position: "right" }).dock_position).toBe("right");
  });
});

describe("appearanceFromJson 容错解码", () => {
  it("非对象 / 数组 / 空值回默认", () => {
    expect(appearanceFromJson(null)).toEqual(DEFAULT_APPEARANCE);
    expect(appearanceFromJson("bad")).toEqual(DEFAULT_APPEARANCE);
    expect(appearanceFromJson([1, 2])).toEqual(DEFAULT_APPEARANCE);
  });

  it("部分字段缺失逐项回默认，类型不符回默认", () => {
    const decoded = appearanceFromJson({ clarity: 60, wave_enabled: "yes" });
    expect(decoded.clarity).toBe(60);
    expect(decoded.blur).toBe(DEFAULT_APPEARANCE.blur);
    expect(decoded.wave_enabled).toBe(true);
    expect(decoded.dock_position).toBe("center");
  });

  it("Dock 位置从 JSON 解码，非法值回默认", () => {
    expect(appearanceFromJson({ dock_position: "left" }).dock_position).toBe("left");
    expect(appearanceFromJson({ dock_position: "bottom" }).dock_position).toBe("center");
  });

  it("字符串数字按 clamp 解析，损坏字段回默认", () => {
    const decoded = appearanceFromJson({
      clarity: "high",
      blur: 5,
      radius: 99,
      wave_gain: 80,
    });
    expect(decoded.clarity).toBe(DEFAULT_APPEARANCE.clarity);
    expect(decoded.blur).toBe(10);
    expect(decoded.radius).toBe(30);
    expect(decoded.wave_gain).toBe(70);
  });
});

describe("alphaFromClarity 透明度映射", () => {
  it("对齐原型：透明度越高底色越通透（25 → 0.45、82 → 0.108、100 → 0）", () => {
    expect(alphaFromClarity(25)).toBeCloseTo(0.45, 3);
    expect(alphaFromClarity(82)).toBeCloseTo(0.108, 3);
    expect(alphaFromClarity(100)).toBeCloseTo(0, 3);
    expect(alphaFromClarity(82)).toBeLessThan(alphaFromClarity(25));
    expect(alphaFromClarity(82)).toBeGreaterThan(alphaFromClarity(100));
  });
});
