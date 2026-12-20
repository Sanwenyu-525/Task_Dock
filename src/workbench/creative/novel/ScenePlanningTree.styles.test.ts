import { parse, type Root } from "postcss";
import { describe, expect, it } from "vitest";
import { readCssSource } from "../../../test/readCssSource";
import sceneCss from "./sceneBoard.css?raw";

// novel.css 已拆为只做 @import 的聚合入口，按生产导入顺序展开后再解析。
const novelCss = readCssSource("src/workbench/creative/novel/novel.css");
const scene = parse(sceneCss);
const novel = parse(novelCss);
const actions = ".novel-scb-row-actions";
const row = ".novel-scb-tree-row-wrap";
const fineHover = "(hover: hover) and (pointer: fine)";
const coarse = "(any-pointer: coarse)";

function declarations(sheet: Root, selector: string, condition?: string, atRule = "media") {
  const result = new Map<string, string>();
  sheet.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return;
    const parent = rule.parent;
    if (condition === undefined ? parent?.type !== "root" :
      parent?.type !== "atrule" || parent.name !== atRule || parent.params !== condition) return;
    rule.walkDecls(({ prop, value }) => { result.set(prop, value); });
  });
  return result;
}

describe("场景目录操作列的源样式约定", () => {
  it("长标题可断行，操作保留独立的同行空间", () => {
    expect(declarations(scene, row).get("display")).toBe("flex");
    const title = declarations(scene, ".novel-scb-row-text .novel-scb-row-name");
    expect(title.get("white-space")).toBe("normal");
    expect(title.get("overflow-wrap")).toBe("anywhere");
    const column = declarations(scene, actions);
    expect(column.get("display")).toBe("inline-flex");
    expect(column.get("flex")).toBe("0 0 auto");
    expect(column.get("position") ?? "static").toBe("static");
  });

  it("精细指针悬停及键盘进入整行时都使操作显现并可命中", () => {
    const hidden = declarations(scene, `${row} > ${actions}`, fineHover);
    expect(hidden.get("opacity")).toBe("0");
    expect(hidden.get("pointer-events")).toBe("none");
    for (const state of [":hover", ":focus-within"]) {
      const revealed = declarations(scene, `${row}${state} > ${actions}`, fineHover);
      expect(revealed.get("opacity")).toBe("1");
      expect(revealed.get("pointer-events")).toBe("auto");
    }
  });

  it("有任意粗指针时触屏显示覆盖精细指针隐藏规则", () => {
    const selector = `${row} > ${actions}`;
    const revealed = declarations(scene, selector, coarse);
    expect(revealed.get("opacity")).toBe("1");
    expect(revealed.get("pointer-events")).toBe("auto");

    const mediaOrder: string[] = [];
    scene.walkRules((rule) => {
      if (rule.selectors.includes(selector) && rule.parent?.type === "atrule" && rule.parent.name === "media") {
        mediaOrder.push(rule.parent.params);
      }
    });
    expect(mediaOrder.indexOf(coarse)).toBeGreaterThan(mediaOrder.indexOf(fineHover));
  });

  it("操作列和共享图标按钮的局部声明不添加动画或过渡", () => {
    const motion: string[] = [];
    for (const sheet of [scene, novel]) {
      sheet.walkRules((rule) => {
        if (!rule.selectors.some((selector) => selector.includes(actions) || selector.includes(".novel-icon-btn"))) return;
        rule.walkDecls(/^(animation|transition)(-|$)/, ({ prop, value }) => { motion.push(`${prop}: ${value}`); });
      });
    }
    // 源合同：这些选择器没有动画声明；不是浏览器媒体特性或系统偏好的实测。
    expect(motion).toEqual([]);
  });
});

it("只有空态场景网格承接剩余高度，摘要仍保持自然高度", () => {
  const layout = ".novel-scb-layout";
  const emptyLayout = declarations(scene, `${layout}:has(.novel-scb-empty)`);
  expect(emptyLayout.get("flex")).toBe("1 0 auto");
  expect(emptyLayout.has("min-height")).toBe(false);
  expect(declarations(scene, layout).has("flex")).toBe(false);
  expect(declarations(scene, ".novel-scb-empty").get("min-height")).toBe("0");
  expect(declarations(scene, ".novel-scb-aside").get("align-self")).toBe("start");
});

it("目录树独立滚动，多栏借网格行余量，单栏限高不依赖视口", () => {
  const rail = ".novel-scb-rail";
  const tree = ".novel-scb-tree";
  const railTree = `${rail} > ${tree}`;
  expect(declarations(scene, rail).get("align-self")).toBe("stretch");
  expect(declarations(scene, `${rail} > *`).get("flex-shrink")).toBe("0");
  expect(declarations(scene, tree).get("overflow-y")).toBe("auto");
  expect(declarations(scene, railTree).get("contain")).toBe("size");
  expect(declarations(scene, railTree).get("flex")).toBe("1 1 0");
  expect(declarations(scene, railTree).get("min-block-size")).toBe("var(--novel-scb-tree-min-block-size)");
  expect(declarations(scene, railTree, "ui-page (max-width: 760px)", "container").get("flex"))
    .toBe("0 0 var(--novel-scb-tree-narrow-block-size)");

  scene.walkRules((rule) => {
    if (!rule.selectors.some((selector) => [rail, tree, railTree].includes(selector))) return;
    rule.walkDecls(({ value }) => {
      expect(value).not.toMatch(/\d(?:d|l|s)?v(?:h|b)\b/);
    });
  });
});
