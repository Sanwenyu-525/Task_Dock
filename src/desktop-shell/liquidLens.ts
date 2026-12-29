//! 透明高亮液态玻璃的镜头位移场（v31 原型算法）。
//!
//! 按胶囊圆角矩形 SDF 计算内法线：中心保持中性灰（128），外缘向内产生位移；
//! R/G 通道分别编码 x/y 位移，供 SVG feDisplacementMap + 分通道色散使用。
//! 不依赖 `backdrop-filter: url()`，WebView2 / Chromium 均可用。

export type LiquidLensKind = "dock" | "weather" | "tray";

export interface LiquidLensSpec {
  /** SVG filter 的元素 id（每个壳层窗口只渲染一座对应岛屿）。 */
  id: string;
  /** 边缘折射带宽度（CSS px）。 */
  bezel: number;
  /** 边缘最大折射位移（CSS px）。 */
  offset: number;
  /** RGB 三通道位移差比例，形成细微色散。 */
  fringe: number;
}

export const LIQUID_LENS_SPECS: Record<LiquidLensKind, LiquidLensSpec> = {
  dock: { id: "dsLiquidLensDock", bezel: 18, offset: 15, fringe: 0.1 },
  weather: { id: "dsLiquidLensWeather", bezel: 12, offset: 8, fringe: 0.08 },
  tray: { id: "dsLiquidLensTray", bezel: 13, offset: 9, fringe: 0.08 },
};

/** 三通道位移强度；R 更外扩、B 更收拢，形成极窄色散边。 */
export function liquidLensScales(spec: LiquidLensSpec): { r: number; g: number; b: number } {
  const base = spec.offset * 2;
  return {
    r: Number((base * (1 + spec.fringe)).toFixed(2)),
    g: Number(base.toFixed(2)),
    b: Number((base * (1 - spec.fringe)).toFixed(2)),
  };
}

/** 生成与外层圆角矩形一致的 RGBA 位移贴图；省略 radius 保留旧胶囊形状。 */
export function computeLensMapData(width: number, height: number, bezel: number, radius?: number): Uint8ClampedArray {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const data = new Uint8ClampedArray(w * h * 4);
  const hx = w / 2;
  const hy = h / 2;
  // CSS 圆角在超过半边长度时同样夹紧；外观调节 12–30px 不改变折射强度。
  const maxRadius = Math.min(hx, hy);
  const r = radius !== undefined && Number.isFinite(radius)
    ? Math.min(maxRadius, Math.max(0, radius))
    : maxRadius;
  const band = Math.max(0, bezel);

  for (let y = 0; y < h; y++) {
    const py = y + 0.5 - hy;
    const ay = Math.abs(py);
    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - hx;
      const ax = Math.abs(px);
      const qx = ax - (hx - r);
      const qy = ay - (hy - r);
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const len = Math.hypot(ox, oy);
      const inset = -(len + Math.min(Math.max(qx, qy), 0) - r);
      let nx = 0;
      let ny = 0;
      let bend = 0;
      if (inset < band && band > 0) {
        if (qx > 0 && qy > 0 && len > 0) {
          nx = (px < 0 ? -1 : 1) * (qx / len);
          ny = (py < 0 ? -1 : 1) * (qy / len);
        } else if (qx > qy) {
          nx = px < 0 ? -1 : 1;
        } else {
          ny = py < 0 ? -1 : 1;
        }
        const t = Math.max(0, 1 - Math.max(inset, 0) / band);
        bend = Math.sin(t * Math.PI * 0.5);
      }
      const index = (y * w + x) * 4;
      data[index] = Math.round(128 - nx * bend * 127);
      data[index + 1] = Math.round(128 - ny * bend * 127);
      data[index + 2] = 128;
      data[index + 3] = 255;
    }
  }
  return data;
}

/** 用 canvas 把位移场编码为 data URL；无 2D canvas 的环境（如 jsdom）返回 null。 */
export function createLiquidLensMapUrl(width: number, height: number, bezel: number, radius?: number): string | null {
  if (typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof ctx.createImageData !== "function" || typeof ctx.putImageData !== "function") {
      return null;
    }
    const image = ctx.createImageData(canvas.width, canvas.height);
    image.data.set(computeLensMapData(canvas.width, canvas.height, bezel, radius));
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}