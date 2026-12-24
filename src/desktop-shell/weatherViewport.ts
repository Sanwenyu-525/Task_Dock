//! 天气岛屏幕宽度断点：原型在窗口宽度 ≤1180px 时隐藏描述并把天气胶囊收窄到 112px。
//! 桌面壳里天气岛是独立窗口，window.innerWidth 恒为胶囊宽度，因此按逻辑屏幕宽度判断。

export const WEATHER_COMPACT_MAX_WIDTH = 1180;

export function isWeatherCompactScreenWidth(width: number): boolean {
  return Number.isFinite(width) && width > 0 && width <= WEATHER_COMPACT_MAX_WIDTH;
}
