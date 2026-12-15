// 文档扫描的四角几何：纯函数，不依赖 React / React Native / 原生模块。
//
// 为什么单独一层：透视校正的正确性全在「四个点是否正确、是否还能用」上，
// 一旦混进手势与原生调用就没法单测。原生侧只负责按这四个点做变换，
// 不做任何「猜角点」的补偿——判定不合格必须在拍照后立刻告诉用户重拍。

/** 源图像素坐标点（左上为原点，y 向下）。 */
export interface Point {
  x: number;
  y: number;
}

/** 已排序的四角：左上 / 右上 / 右下 / 左下，与原生 `setPolyToPoly` 的目标顺序一致。 */
export interface Quad {
  tl: Point;
  tr: Point;
  br: Point;
  bl: Point;
}

export type QuadReason = "point-count" | "degenerate" | "concave" | "too-small";

export type QuadCheck = { ok: true } | { ok: false; reason: QuadReason; message: string };

/** 允许的最小页面积占画面比例：再小就不是「拍一张纸」，而是误触。 */
export const MIN_QUAD_AREA_RATIO = 0.05;
/** 单条边最短像素：低于此值无法保证变换后不产生条纹。 */
export const MIN_EDGE_LENGTH = 8;
/** 默认四角的画面内缩比例，留出可拖动余量。 */
export const DEFAULT_QUAD_INSET = 0.04;

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function samePoint(a: Point, b: Point, epsilon = 0.5): boolean {
  return Math.abs(a.x - b.x) <= epsilon && Math.abs(a.y - b.y) <= epsilon;
}

/** 鞋带公式的有向面积：屏幕坐标系（y 向下）下为正是顺时针。 */
function signedArea(quad: Quad): number {
  const points = [quad.tl, quad.tr, quad.br, quad.bl];
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    sum += current.x * next.y - next.x * current.y;
  }
  return sum / 2;
}

/**
 * 把任意顺序的四个点整理成 tl/tr/br/bl。
 *
 * 只靠「x+y 最小是左上」在旋转 45° 以上或近梯形时会错判，所以先按质心角度排成环，
 * 再把「最靠左上」的那个点转到首位，最后用有向面积把环绕方向统一成顺时针。
 * 点数不是 4、或存在重合点时返回 null（宁可让用户重拍，也不要猜）。
 */
export function orderQuad(points: readonly Point[]): Quad | null {
  if (points.length !== 4) return null;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      if (samePoint(points[i], points[j])) return null;
    }
  }

  const cx = points.reduce((sum, point) => sum + point.x, 0) / 4;
  const cy = points.reduce((sum, point) => sum + point.y, 0) / 4;
  const ring = [...points].sort(
    (left, right) =>
      Math.atan2(left.y - cy, left.x - cx) - Math.atan2(right.y - cy, right.x - cx),
  );

  let start = 0;
  for (let index = 1; index < ring.length; index += 1) {
    if (ring[index].x + ring[index].y < ring[start].x + ring[start].y) start = index;
  }
  const rotated = [...ring.slice(start), ...ring.slice(0, start)];
  const candidate: Quad = {
    tl: rotated[0],
    tr: rotated[1],
    br: rotated[2],
    bl: rotated[3],
  };
  if (signedArea(candidate) >= 0) return candidate;
  // 逆时针：保持 tl 在首位，反转其余三个，得到 tl → tr → br → bl。
  return { tl: rotated[0], tr: rotated[3], br: rotated[2], bl: rotated[1] };
}

/** 四个角是否构成凸四边形（自交的「蝴蝶结」与凹陷都在这里被挡掉）。 */
export function isConvexQuad(quad: Quad): boolean {
  const points = [quad.tl, quad.tr, quad.br, quad.bl];
  let positive = false;
  let negative = false;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    const c = points[(index + 2) % points.length];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    if (cross > 0) positive = true;
    if (cross < 0) negative = true;
    if (positive && negative) return false;
  }
  return true;
}

/** 四边形面积（绝对值，与环绕方向无关）。 */
export function quadArea(quad: Quad): number {
  return Math.abs(signedArea(quad));
}

/** 四条边的长度：上与下、左与右分别对应变换后的宽与高。 */
export function quadEdgeLengths(quad: Quad): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  return {
    top: distance(quad.tl, quad.tr),
    right: distance(quad.tr, quad.br),
    bottom: distance(quad.bl, quad.br),
    left: distance(quad.tl, quad.bl),
  };
}

/**
 * 变换后的输出尺寸：宽取上下边的平均、高取左右边的平均。
 *
 * 不取「最大边」是有意的：透视严重时近端边会明显长于远端，
 * 按最大边输出会把远端拉伸得比实际更糊，还浪费像素。
 */
export function estimateOutputSize(
  quad: Quad,
  maxDimension = 4000,
): { width: number; height: number } {
  const edges = quadEdgeLengths(quad);
  const rawWidth = (edges.top + edges.bottom) / 2;
  const rawHeight = (edges.left + edges.right) / 2;
  const longest = Math.max(rawWidth, rawHeight);
  const scale = longest > maxDimension ? maxDimension / longest : 1;
  return {
    width: Math.max(1, Math.round(rawWidth * scale)),
    height: Math.max(1, Math.round(rawHeight * scale)),
  };
}

/** 把四角夹回画面内：拖动与旋转后可能越界，原生侧不接受负坐标。 */
export function clampQuadToImage(
  quad: Quad,
  imageWidth: number,
  imageHeight: number,
): Quad {
  const maxX = Math.max(0, imageWidth - 1);
  const maxY = Math.max(0, imageHeight - 1);
  const clampPoint = (point: Point): Point => ({
    x: Math.min(maxX, Math.max(0, Math.round(point.x))),
    y: Math.min(maxY, Math.max(0, Math.round(point.y))),
  });
  return {
    tl: clampPoint(quad.tl),
    tr: clampPoint(quad.tr),
    br: clampPoint(quad.br),
    bl: clampPoint(quad.bl),
  };
}

/**
 * 判定这四个角能否用于透视校正。
 *
 * 顺序即用户可见提示的优先级：先看是否退化（边太短，说明四角被拖到一起），
 * 再看凹凸（自交会让变换产生镜像折叠），最后看面积（太小等于没拍到纸）。
 */
export function validateQuad(
  quad: Quad,
  options: {
    imageWidth: number;
    imageHeight: number;
    minAreaRatio?: number;
  },
): QuadCheck {
  const edges = quadEdgeLengths(quad);
  const shortest = Math.min(edges.top, edges.right, edges.bottom, edges.left);
  if (shortest < MIN_EDGE_LENGTH) {
    return {
      ok: false,
      reason: "degenerate",
      message: "四个角靠得太近，请把角点拖到纸张的四个角上",
    };
  }
  if (!isConvexQuad(quad)) {
    return {
      ok: false,
      reason: "concave",
      message: "角点交叉了，请按「左上 → 右上 → 右下 → 左下」的顺序摆放",
    };
  }
  const total = Math.max(1, options.imageWidth * options.imageHeight);
  const ratio = quadArea(quad) / total;
  const minRatio = options.minAreaRatio ?? MIN_QUAD_AREA_RATIO;
  if (ratio < minRatio) {
    return {
      ok: false,
      reason: "too-small",
      message: "选中的区域太小，请重新选择纸张范围",
    };
  }
  return { ok: true };
}

/** 默认四角：按内缩比例取画面内的矩形，用户在此基础上拖到纸边。 */
export function defaultQuad(
  imageWidth: number,
  imageHeight: number,
  inset = DEFAULT_QUAD_INSET,
): Quad {
  const ratio = Math.min(0.4, Math.max(0, inset));
  const left = imageWidth * ratio;
  const top = imageHeight * ratio;
  const right = imageWidth * (1 - ratio);
  const bottom = imageHeight * (1 - ratio);
  return {
    tl: { x: left, y: top },
    tr: { x: right, y: top },
    br: { x: right, y: bottom },
    bl: { x: left, y: bottom },
  };
}

/** 归一化到 0..1，供展示层按显示尺寸摆放四个把手；越界值会被夹回。 */
export function normalizeQuad(
  quad: Quad,
  imageWidth: number,
  imageHeight: number,
): Quad {
  const scaleX = imageWidth > 0 ? imageWidth : 1;
  const scaleY = imageHeight > 0 ? imageHeight : 1;
  const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
  const convert = (point: Point): Point => ({
    x: clamp01(point.x / scaleX),
    y: clamp01(point.y / scaleY),
  });
  return {
    tl: convert(quad.tl),
    tr: convert(quad.tr),
    br: convert(quad.br),
    bl: convert(quad.bl),
  };
}

/** 归一化坐标还原为源图像素坐标（原生调用前的最后一步）。 */
export function denormalizeQuad(
  quad: Quad,
  imageWidth: number,
  imageHeight: number,
): Quad {
  const convert = (point: Point): Point => ({
    x: point.x * imageWidth,
    y: point.y * imageHeight,
  });
  return {
    tl: convert(quad.tl),
    tr: convert(quad.tr),
    br: convert(quad.br),
    bl: convert(quad.bl),
  };
}

/** 四个角按 tl/tr/br/bl 展开成扁平数组：[tl.x, tl.y, tr.x, tr.y, ...] */
export function quadToFlatArray(quad: Quad): [number, number, number, number, number, number, number, number] {
  return [
    quad.tl.x,
    quad.tl.y,
    quad.tr.x,
    quad.tr.y,
    quad.br.x,
    quad.br.y,
    quad.bl.x,
    quad.bl.y,
  ];
}