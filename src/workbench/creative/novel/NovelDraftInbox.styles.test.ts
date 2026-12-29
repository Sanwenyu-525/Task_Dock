import { describe, expect, it } from "vitest";
import { parse } from "postcss";
import source from "./novelDraftInbox.css?raw";
import tokens from "../../../styles-tokens.css?raw";

const css = parse(source);

function baseDeclarations(selector: string) {
  const declarations = new Map<string, string>();
  css.walkRules(rule => {
    if (rule.parent?.type === "root" && rule.selectors.includes(selector)) {
      rule.walkDecls(({ prop, value }) => { declarations.set(prop, value); });
    }
  });
  return declarations;
}

describe("小说待接收草稿：统一主原型布局 C/F", () => {
  it("复核标题与操作固定，普通对比只在正文窗口滚动，不制造第二条滚动链", () => {
    expect(baseDeclarations(".novel-inbox-detail").get("overflow")).toBe("hidden");
    expect(baseDeclarations(".novel-inbox-review-head").get("flex")).toBe("none");
    const doc = baseDeclarations(".novel-inbox-document");
    expect(doc.get("min-block-size")).toBe("0");
    expect(doc.get("overflow-y")).toBe("auto");
    expect(baseDeclarations(".novel-inbox-detail-actions").get("flex")).toBe("none");
    expect(baseDeclarations(".novel-inbox-compare-scroll").get("overflow")).toBe("visible");
    expect(baseDeclarations(".novel-inbox-compare-head").get("position")).toBe("sticky");
    expect(doc.get("background")).toBe("var(--surface-sunken)");
    expect(baseDeclarations(".novel-inbox-compare-row").get("border-radius")).toBe("var(--radius-card)");
    expect(baseDeclarations(".novel-inbox-compare-head").get("border-radius")).toBe("var(--radius-card)");
    // A declared CSS variable name can still be undefined at runtime. Resolve the
    // two visual surface tokens against the real shared source, not an invented token.
    const tokenNames = new Set<string>();
    parse(tokens).walkDecls(d => { tokenNames.add(d.prop); });
    expect(tokenNames.has("--radius-card")).toBe(true);
    expect(tokenNames.has("--surface-sunken")).toBe(true);
    expect(baseDeclarations(".novel-inbox-dialog").get("--novel-inbox-reading-font")).toContain("SimSun");
  });

  it("基线/电脑/手机三列共用模板，横向不足时只在对比区滚动", () => {
    const grid = "repeat(3, minmax(0, 1fr))";
    expect(baseDeclarations(".novel-merge-head").get("grid-template-columns")).toBe(grid);
    expect(baseDeclarations(".novel-merge-cells").get("grid-template-columns")).toBe(grid);
    expect(baseDeclarations(".novel-merge-grid").get("min-width")).toBe("780px");
    expect(baseDeclarations(".novel-merge-scroll").get("overflow")).toBe("auto");
    expect(baseDeclarations(".novel-merge-head").get("position")).toBe("sticky");
    expect(baseDeclarations(".novel-merge-seg").get("overflow")).toBe("hidden");
    expect(baseDeclarations(".novel-merge-seg").get("border-radius")).toBe("var(--radius-card)");
    expect(baseDeclarations(".novel-merge-summary").get("border-radius")).toBe("var(--radius-card)");
    expect(baseDeclarations(".novel-merge-seg.is-competing").get("border-color")).toBe("var(--color-warning-border)");
    expect(baseDeclarations(".novel-merge-actions").get("min-height")).toBe("66px");
    for (const side of ["computer", "phone"]) {
      expect(baseDeclarations(`.novel-merge-seg.is-competing .novel-merge-cell.is-${side}-changed`).get("background")).toBe("var(--color-warning-bg)");
    }
  });
});
