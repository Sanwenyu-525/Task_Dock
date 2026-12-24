// 安全区（顶部状态栏 / 底部导航栏或手势条）解析的纯函数，不依赖 react-native 与原生模块。
export interface Insets {
  top: number;
  bottom: number;
}

export interface RawDimensions {
  isAndroid: boolean;
  screenHeight: number;
  windowHeight: number;
  statusBarHeight: number | null;
}

export interface NativeInsetsInput {
  top?: number | null;
  bottom?: number | null;
}

/**
 * 纯 JS 兜底：原生 WindowInsets 不可用时按 Dimensions 差值推算。
 * Android 15+ 强制 edge-to-edge 后 screen 与 window 恒相等，拿不到真实底部空隙，
 * 只能沿用旧兜底 24dp（这是保底行为，真实设备优先走原生值）。
 */
export function fallbackInsets({
  isAndroid,
  screenHeight,
  windowHeight,
  statusBarHeight,
}: RawDimensions): Insets {
  const top = isAndroid ? (statusBarHeight ?? 24) : 0;
  const raw = Math.round(screenHeight - windowHeight - top);
  const androidFallback = 24;
  const bottom = raw > 0 ? Math.min(raw, 48) : isAndroid ? androidFallback : 8;
  return { top, bottom };
}

function validInset(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * 原生值优先，缺失或非法时才回退兜底。
 * 注意 0 是合法值（例如 vivo 手势导航的系统底部 inset 就是 0），不能当成缺失处理。
 */
export function pickInsets(fallback: Insets, native: NativeInsetsInput | null | undefined): Insets {
  if (!native) return fallback;
  return {
    top: validInset(native.top) ? Math.round(native.top) : fallback.top,
    bottom: validInset(native.bottom) ? Math.round(native.bottom) : fallback.bottom,
  };
}