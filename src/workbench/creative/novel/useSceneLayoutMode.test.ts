import { describe, expect, it } from "vitest";
import { parse } from "postcss";
import { sceneLayoutModeFromWidth } from "./useSceneLayoutMode";
import source from "./sceneBoardStage.css?raw";

describe("场景沉浸页框：三栏门槛与可用内容宽度", () => {
  it("仅新沉浸场景提三栏门槛40px：原型1320宽时实际工作区1118", () => {
    expect(sceneLayoutModeFromWidth(1077.9, false)).toBe("ctxDrawer");
    expect(sceneLayoutModeFromWidth(1078, false)).toBe("wide");
    expect(sceneLayoutModeFromWidth(1078, true)).toBe("ctxDrawer"); // 1280 实测
    expect(sceneLayoutModeFromWidth(1117.9, true)).toBe("ctxDrawer");
    expect(sceneLayoutModeFromWidth(1118, true)).toBe("wide");
    expect(sceneLayoutModeFromWidth(1398, true)).toBe("wide"); // 1600 实测
  });
  it("其他窄档门槛保持不变；960 实测工作区758仍双抽屉", () => {
    for (const scope of [false, true]) {
      expect(sceneLayoutModeFromWidth(858, scope)).toBe("ctxDrawer");
      expect(sceneLayoutModeFromWidth(857.9, scope)).toBe("dualDrawer");
      expect(sceneLayoutModeFromWidth(758, scope)).toBe("dualDrawer");
      expect(sceneLayoutModeFromWidth(520, scope)).toBe("dualDrawer");
      expect(sceneLayoutModeFromWidth(519.9, scope)).toBe("single");
    }
  });
  it("中档采用已决 data-layout 两列、目录224/右抽屉300；收起目录释放全宽", () => {
    const root = parse(source);
    function value(selector: string, prop: string) {
      let result: string | undefined;
      root.walkRules(rule => {
        if (rule.selectors.includes(selector)) rule.walkDecls(prop, d => { result = d.value; });
      });
      return result;
    }
    const mid = '.novel-scb-root[data-layout="ctxDrawer"] .novel-scb-layout';
    expect(value(mid, "grid-template-columns")).toBe("var(--scb-dir-w) minmax(0, 1fr)");
    expect(value(mid, "--scb-dir-w")).toBe("224px");
    expect(value(mid, "--scb-ctx-draw-w")).toBe("300px");
    expect(value('.wb-project-focus-novel-scene .novel-scb-root[data-layout="ctxDrawer"].is-tree-off .novel-scb-layout', "grid-template-columns")).toBe("minmax(0, 1fr)");
  });
});
