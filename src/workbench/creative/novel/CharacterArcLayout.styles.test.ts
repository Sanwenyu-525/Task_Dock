import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import arcCss from "./arcThreads.css?raw";

const sheet = parse(arcCss);

function declarations(selector: string, condition?: string) {
  const result = new Map<string, string>();
  sheet.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return;
    const parent = rule.parent;
    const atRoot = parent?.type === "root";
    const insideContainer = parent?.type === "atrule" && parent.name === "container" && parent.params === condition;
    if (condition === undefined ? !atRoot : !insideContainer) return;
    rule.walkDecls(({ prop, value }) => { result.set(prop, value); });
  });
  return result;
}

// 源样式合同：约束的是布局声明本身，不等同于浏览器实测。
describe("人物弧光 / 关系阶段两栏布局对齐约定", () => {
  it("两个子视图共用同一列模板并拉伸同行卡片等高", () => {
    expect(declarations(".novel-arc-root").get("--novel-arc-columns")).toBe("minmax(248px, 300px) minmax(0, 1fr)");
    for (const selector of [".novel-arc-workbench", ".novel-arc-root .novel-stage-layout"]) {
      const rule = declarations(selector);
      expect(rule.get("grid-template-columns")).toBe("var(--novel-arc-columns)");
      expect(rule.get("align-items")).toBe("stretch");
    }
    expect(declarations(".novel-arc-list-panel").get("max-height")).toBe("760px");
    expect(declarations(".novel-arc-journey-panel").get("max-height")).toBe("760px");
  });

  it("窄容器下两个子视图都降为单列并解除高度封顶", () => {
    for (const selector of [".novel-arc-workbench", ".novel-arc-root .novel-stage-layout"]) {
      const narrow = declarations(selector, "ui-page (max-width: 900px)");
      expect(narrow.get("grid-template-columns")).toBe("minmax(0, 1fr)");
    }
    for (const selector of [".novel-arc-list-panel", ".novel-arc-journey-panel"]) {
      const narrow = declarations(selector, "ui-page (max-width: 900px)");
      expect(narrow.get("max-height")).toBe("none");
    }
  });
});