/**
 * @vitest-environment jsdom
 */
//! 阅读宽度轻提示：空列挂载、宽度不足、宽度足够三分支。

import { describe, expect, it } from "vitest";
import { describeReadingWidth } from "./readingWidth";

describe("describeReadingWidth", () => {
  it("正文列未挂载时提示切回正文后生效", () => {
    expect(describeReadingWidth("wide", 0)).toBe("宽屏：928px 行宽，切回正文后生效");
    expect(describeReadingWidth("comfort", 0)).toBe("舒适：736px 行宽，切回正文后生效");
  });

  it("宽屏不足 928px 时提示实际行宽与约字数，并说明已按可用宽度铺满", () => {
    const message = describeReadingWidth("wide", 700);
    expect(message).toContain("当前窗口下正文列最宽 700px");
    expect(message).toContain("约 43 字/行"); // 700 / 16 = 43.75 → 43
    expect(message).toContain("928px 行宽需要更宽的正文卡");
    expect(message).toContain("已按可用宽度铺满");
  });

  it("舒适档不足 736px 时同样给出实际行宽", () => {
    const message = describeReadingWidth("comfort", 600);
    expect(message).toContain("最宽 600px");
    expect(message).toContain("约 37 字/行"); // 600 / 16 = 37.5 → 37
    expect(message).toContain("736px 行宽需要更宽的正文卡");
  });

  it("宽度足够时给出行宽与约字数", () => {
    expect(describeReadingWidth("wide", 928)).toBe("宽屏：行宽 928px，约 58 字/行");
    expect(describeReadingWidth("comfort", 736)).toBe("舒适：行宽 736px，约 46 字/行");
  });
});
