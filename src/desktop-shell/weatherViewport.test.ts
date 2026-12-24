import { describe, expect, it } from "vitest";
import { isWeatherCompactScreenWidth, WEATHER_COMPACT_MAX_WIDTH } from "./weatherViewport";

describe("天气岛屏幕宽度断点", () => {
  it("常规 24 寸宽度保持完整描述", () => {
    expect(isWeatherCompactScreenWidth(1638)).toBe(false);
    expect(isWeatherCompactScreenWidth(1920)).toBe(false);
  });

  it("13 寸 1366×768@125%（1093 CSS px）触发收窄", () => {
    expect(isWeatherCompactScreenWidth(1093)).toBe(true);
  });

  it("断点边界与无效宽度", () => {
    expect(isWeatherCompactScreenWidth(WEATHER_COMPACT_MAX_WIDTH)).toBe(true);
    expect(isWeatherCompactScreenWidth(WEATHER_COMPACT_MAX_WIDTH + 1)).toBe(false);
    expect(isWeatherCompactScreenWidth(0)).toBe(false);
    expect(isWeatherCompactScreenWidth(Number.NaN)).toBe(false);
  });
});
