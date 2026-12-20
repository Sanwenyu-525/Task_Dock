import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import { readCssSource } from "../../test/readCssSource";

const filesCss = readCssSource("src/components/files/files.css");
import { shelfCss } from "../../test/shelfCssSource";

describe("拖入保存成功的动效约定", () => {
  it("列表闪烁和选中使用同一个可视边界，不覆盖行尾空白", () => {
    const sheet = parse(filesCss);
    let sharedInset = "";
    sheet.walkRules((rule) => {
      if (rule.selectors.includes(".fw-row::before") &&
          rule.selectors.includes('.fw-row[data-fw-drop-saved="true"]::after')) {
        rule.walkDecls("inset", ({ value }) => { sharedInset = value; });
      }
    });
    expect(sharedInset).toContain("var(--fw-trail-ghost)");
  });

  it.each([
    { css: filesCss, selector: '.fw-row[data-fw-drop-saved="true"]::after', name: "fw-drop-saved" },
    { css: filesCss, selector: '.fw-cell[data-fw-drop-saved="true"]', name: "fw-drop-saved" },
    { css: shelfCss, selector: '.shelf-item[data-shelf-drop-saved="true"]', name: "shelf-drop-saved" },
  ])("$selector 正常亮两次，减少动态时保留静态描边", ({ css, selector, name }) => {
    const sheet = parse(css);
    let baseAnimation = "";
    let baseOutline = "";
    let reducedAnimation = "";
    const reducedOutlineOverrides: string[] = [];
    sheet.walkRules((rule) => {
      if (!rule.selectors.includes(selector)) return;
      if (rule.parent?.type === "root") {
        rule.walkDecls("animation", ({ value }) => { baseAnimation = value; });
        rule.walkDecls("outline", ({ value }) => { baseOutline = value; });
      } else if (rule.parent?.type === "atrule" && rule.parent.name === "media" &&
          rule.parent.params === "(prefers-reduced-motion: reduce)") {
        rule.walkDecls("animation", ({ value }) => { reducedAnimation = value; });
        rule.walkDecls(/^outline(?:-color|-style|-width)?$/, ({ value }) => {
          reducedOutlineOverrides.push(value);
        });
      }
    });
    expect(baseAnimation.split(/\s+/)).toEqual([name, "360ms", "ease-out", "2"]);
    expect(baseOutline).toBe("2px solid var(--color-success)");
    expect(reducedAnimation).toBe("none");
    expect(reducedOutlineOverrides).toEqual([]);
  });
});
