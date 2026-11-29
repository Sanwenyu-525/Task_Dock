import { describe, expect, it } from "vitest";
import {
  PREVIEW_LIST_MIN_WIDTH,
  PREVIEW_PANE_MAX_RATIO,
  PREVIEW_STACK_BREAKPOINT,
  shouldStackPreviewPane,
} from "./previewLayout";

describe("shouldStackPreviewPane", () => {
  it("检查器最小宽度 + 列表最小宽度构成并排门槛", () => {
    expect(PREVIEW_STACK_BREAKPOINT).toBe(280 + PREVIEW_LIST_MIN_WIDTH);
    expect(PREVIEW_STACK_BREAKPOINT).toBe(620);
  });

  it.each([320, 400, 527, 619])("%ipx 放不下并排，改为底部内嵌", (width) => {
    expect(shouldStackPreviewPane(width)).toBe(true);
  });

  it.each([620, 900, 1200])("%ipx 可并排，不改变现有布局", (width) => {
    expect(shouldStackPreviewPane(width)).toBe(false);
  });

  it("宽度未实测（0 / jsdom）不误判为窄窗格", () => {
    expect(shouldStackPreviewPane(0)).toBe(false);
  });

  it("检查器占窗格宽度上限为 45%，宽窗格也为文件列表留出主体空间", () => {
    expect(PREVIEW_PANE_MAX_RATIO).toBe(0.45);
  });
});
