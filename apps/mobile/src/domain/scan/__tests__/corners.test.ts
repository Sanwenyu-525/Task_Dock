import { describe, expect, it } from "vitest";

import {
  clampQuadToImage,
  defaultQuad,
  denormalizeQuad,
  estimateOutputSize,
  isConvexQuad,
  normalizeQuad,
  orderQuad,
  quadArea,
  quadEdgeLengths,
  quadToFlatArray,
  validateQuad,
  type Point,
  type Quad,
} from "../corners";

const RECT: Quad = {
  tl: { x: 100, y: 100 },
  tr: { x: 300, y: 100 },
  br: { x: 300, y: 200 },
  bl: { x: 100, y: 200 },
};

describe("orderQuad", () => {
  it("任意顺序输入都整理成 左上/右上/右下/左下", () => {
    const shuffled: Point[] = [RECT.br, RECT.tl, RECT.bl, RECT.tr];
    expect(orderQuad(shuffled)).toEqual(RECT);
  });

  it("旋转成菱形的四角仍按顺时针排列", () => {
    const diamond: Point[] = [
      { x: 0, y: -100 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
      { x: -100, y: 0 },
    ];
    const quad = orderQuad(diamond);
    expect(quad).not.toBeNull();
    // 最靠左上的是 (0,-100)（x+y 最小）
    expect(quad!.tl).toEqual({ x: 0, y: -100 });
    expect(isConvexQuad(quad!)).toBe(true);
  });

  it("点数不是 4 时返回 null", () => {
    expect(orderQuad([RECT.tl, RECT.tr, RECT.br])).toBeNull();
    expect(orderQuad([...Object.values(RECT), { x: 10, y: 10 }])).toBeNull();
  });

  it("存在重合点时返回 null，不猜角点", () => {
    expect(orderQuad([RECT.tl, RECT.tl, RECT.br, RECT.bl])).toBeNull();
  });
});

describe("isConvexQuad", () => {
  it("矩形与梯形为凸", () => {
    expect(isConvexQuad(RECT)).toBe(true);
    expect(
      isConvexQuad({
        tl: { x: 20, y: 0 },
        tr: { x: 80, y: 10 },
        br: { x: 100, y: 90 },
        bl: { x: 0, y: 80 },
      }),
    ).toBe(true);
  });

  it("有一个角凹进去时判定为非凸", () => {
    expect(
      isConvexQuad({
        tl: { x: 0, y: 0 },
        tr: { x: 100, y: 0 },
        br: { x: 100, y: 100 },
        bl: { x: 70, y: 50 },
      }),
    ).toBe(false);
  });

  it("三点共线时判定为非凸", () => {
    expect(
      isConvexQuad({
        tl: { x: 0, y: 0 },
        tr: { x: 50, y: 0 },
        br: { x: 100, y: 0 },
        bl: { x: 0, y: 100 },
      }),
    ).toBe(false);
  });
});

describe("quadArea / quadEdgeLengths", () => {
  it("100×100 的矩形面积是 10000", () => {
    const square: Quad = {
      tl: { x: 0, y: 0 },
      tr: { x: 100, y: 0 },
      br: { x: 100, y: 100 },
      bl: { x: 0, y: 100 },
    };
    expect(quadArea(square)).toBeCloseTo(10000, 5);
  });

  it("面积与环绕方向无关", () => {
    const reversed: Quad = { tl: RECT.tl, tr: RECT.bl, br: RECT.br, bl: RECT.tr };
    expect(quadArea(reversed)).toBeCloseTo(quadArea(RECT), 5);
  });

  it("分别给出上下左右的边长", () => {
    expect(quadEdgeLengths(RECT)).toEqual({ top: 200, right: 100, bottom: 200, left: 100 });
  });
});

describe("estimateOutputSize", () => {
  it("宽取上下边均值、高取左右边均值", () => {
    expect(estimateOutputSize(RECT)).toEqual({ width: 200, height: 100 });
  });

  it("梯形按平均边计算，不被最长边撑大", () => {
    const trapezoid: Quad = {
      tl: { x: 0, y: 0 },
      tr: { x: 400, y: 0 },
      br: { x: 300, y: 100 },
      bl: { x: 100, y: 100 },
    };
    // top=400 bottom=200 → 宽 300；左右两腰各 100√2 ≈ 141.42 → 高 141
    expect(estimateOutputSize(trapezoid)).toEqual({ width: 300, height: 141 });
  });

  it("超过上限时等比缩小，长边不超过 maxDimension", () => {
    const huge: Quad = {
      tl: { x: 0, y: 0 },
      tr: { x: 10000, y: 0 },
      br: { x: 10000, y: 8000 },
      bl: { x: 0, y: 8000 },
    };
    const size = estimateOutputSize(huge, 4000);
    expect(size.width).toBe(4000);
    expect(size.height).toBe(3200);
  });

  it("退化到零也返回至少 1 像素", () => {
    const tiny: Quad = {
      tl: { x: 0, y: 0 },
      tr: { x: 1, y: 0 },
      br: { x: 1, y: 1 },
      bl: { x: 0, y: 1 },
    };
    expect(estimateOutputSize(tiny)).toEqual({ width: 1, height: 1 });
  });
});

describe("validateQuad", () => {
  const image = { imageWidth: 1000, imageHeight: 1000 };

  it("正常四角通过", () => {
    expect(
      validateQuad(
        {
          tl: { x: 50, y: 50 },
          tr: { x: 950, y: 50 },
          br: { x: 950, y: 950 },
          bl: { x: 50, y: 950 },
        },
        image,
      ),
    ).toEqual({ ok: true });
  });

  it("边过短时判为退化", () => {
    const result = validateQuad(
      {
        tl: { x: 10, y: 10 },
        tr: { x: 12, y: 10 },
        br: { x: 500, y: 500 },
        bl: { x: 10, y: 500 },
      },
      image,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("degenerate");
  });

  it("角点交叉自交时判为非凸", () => {
    const result = validateQuad(
      {
        tl: { x: 0, y: 0 },
        tr: { x: 1000, y: 0 },
        br: { x: 1000, y: 1000 },
        bl: { x: 700, y: 500 },
      },
      image,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("concave");
  });

  it("选中面积过小时判为太小", () => {
    const result = validateQuad(
      {
        tl: { x: 0, y: 0 },
        tr: { x: 50, y: 0 },
        br: { x: 50, y: 50 },
        bl: { x: 0, y: 50 },
      },
      image,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("too-small");
  });

  it("每个失败原因都带可执行的中文提示", () => {
    const result = validateQuad(
      {
        tl: { x: 0, y: 0 },
        tr: { x: 50, y: 0 },
        br: { x: 50, y: 50 },
        bl: { x: 0, y: 50 },
      },
      image,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message.length).toBeGreaterThan(6);
  });
});

describe("clampQuadToImage", () => {
  it("越界坐标夹回画面内并取整", () => {
    const clamped = clampQuadToImage(
      {
        tl: { x: -20, y: -5 },
        tr: { x: 2000, y: 3 },
        br: { x: 1200.6, y: 999 },
        bl: { x: 1, y: 1000 },
      },
      1080,
      1920,
    );
    expect(clamped.tl).toEqual({ x: 0, y: 0 });
    expect(clamped.tr).toEqual({ x: 1079, y: 3 });
    expect(clamped.br).toEqual({ x: 1079, y: 999 });
    expect(clamped.bl).toEqual({ x: 1, y: 1000 });
  });
});

describe("defaultQuad", () => {
  it("按内缩比例给出画面内的矩形", () => {
    const quad = defaultQuad(1000, 500, 0.1);
    expect(quad.tl).toEqual({ x: 100, y: 50 });
    expect(quad.br).toEqual({ x: 900, y: 450 });
  });

  it("内缩比例被夹在 0..0.4，避免把四角挤成一点", () => {
    const quad = defaultQuad(1000, 1000, 5);
    expect(quad.tl).toEqual({ x: 400, y: 400 });
    expect(isConvexQuad(quad)).toBe(true);
  });
});

describe("normalizeQuad / denormalizeQuad", () => {
  it("像素与归一化坐标可往返", () => {
    const quad: Quad = {
      tl: { x: 50, y: 25 },
      tr: { x: 150, y: 25 },
      br: { x: 150, y: 75 },
      bl: { x: 50, y: 75 },
    };
    const normalized = normalizeQuad(quad, 200, 100);
    expect(normalized.tl).toEqual({ x: 0.25, y: 0.25 });
    expect(denormalizeQuad(normalized, 200, 100)).toEqual(quad);
  });

  it("归一化时把越界值夹回 0..1", () => {
    const normalized = normalizeQuad(
      {
        tl: { x: -50, y: -50 },
        tr: { x: 400, y: 0 },
        br: { x: 400, y: 200 },
        bl: { x: 0, y: 200 },
      },
      200,
      100,
    );
    expect(normalized.tl).toEqual({ x: 0, y: 0 });
    expect(normalized.tr.x).toBe(1);
    expect(normalized.bl.y).toBe(1);
  });
});

describe("quadToFlatArray", () => {
  it("按 tl/tr/br/bl 顺序展开，供原生 setPolyToPoly 使用", () => {
    expect(quadToFlatArray(RECT)).toEqual([100, 100, 300, 100, 300, 200, 100, 200]);
  });
});