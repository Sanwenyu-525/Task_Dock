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
  it("长标题单行省略，操作浮层绝对定位不参与布局，默认隐藏不挤压标题", () => {
    const wrap = declarations(scene, row);
    expect(wrap.get("display")).toBe("flex");
    expect(wrap.get("flex-wrap")).toBe("nowrap");
    expect(wrap.get("position")).toBe("relative");
    const title = declarations(scene, ".novel-scb-row-text .novel-scb-row-name");
    expect(title.get("white-space")).toBe("nowrap");
    expect(title.get("overflow")).toBe("hidden");
    expect(title.get("text-overflow")).toBe("ellipsis");
    expect(declarations(scene, `${row} .novel-scb-tree-row`).get("width")).toBe("auto");
    const column = declarations(scene, actions);
    expect(column.get("display")).toBe("inline-flex");
    expect(column.get("flex")).toBe("0 0 auto");
    expect(column.get("position")).toBe("absolute");
    // 浮层默认不可见、不可点；悬停 / 聚焦 / 选中态由 hover/focus-within/:has 规则点亮。
    expect(column.get("opacity")).toBe("0");
    expect(column.get("pointer-events")).toBe("none");
    const selectedActions = declarations(scene, `${row} > ${actions}`);
    expect(selectedActions.has("flex")).toBe(false);
    expect(selectedActions.has("justify-content")).toBe(false);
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

it("场景行固定 54px；选中态为品牌描边 + 同色外环，白底不铺品牌色", () => {
  const sceneRow = declarations(scene, ".novel-scb-scenes .novel-scb-tree-row");
  expect(sceneRow.get("height")).toBe("54px");
  const selected = declarations(scene, ".novel-scb-tree-row.is-selected");
  expect(selected.get("background")).toBe("var(--surface-raised)");
  expect(selected.has("border-color")).toBe(true);
  expect(selected.get("box-shadow")).toContain("0 0 0 1px");
});

it("只有空态场景网格承接剩余高度，三栏同行等高拉伸", () => {
  const layout = ".novel-scb-layout";
  const emptyLayout = declarations(scene, `${layout}:has(.novel-scb-empty)`);
  expect(emptyLayout.get("flex")).toBe("1 0 auto");
  expect(emptyLayout.has("min-height")).toBe(false);
  expect(declarations(scene, layout).has("flex")).toBe(false);
  expect(declarations(scene, ".novel-scb-empty").get("min-height")).toBe("0");
  expect(declarations(scene, ".novel-scb-aside").get("align-self")).toBe("stretch");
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
  // 仅停靠单列限高；抽屉态（960 最小窗口的 dualDrawer 目录抽屉）保留 flex:1 1 0 吃满抽屉。
  expect(declarations(scene, `${rail}:not(.is-drawer) > ${tree}`, "ui-page (max-width: 760px)", "container").get("flex"))
    .toBe("0 0 var(--novel-scb-tree-narrow-block-size)");
  expect(declarations(scene, railTree, "ui-page (max-width: 760px)", "container").has("flex")).toBe(false);
  expect(declarations(scene, `${rail}.is-drawer > ${tree}`, "ui-page (max-width: 760px)", "container").has("flex")).toBe(false);

  scene.walkRules((rule) => {
    if (!rule.selectors.some((selector) => [rail, tree, railTree].includes(selector))) return;
    rule.walkDecls(({ value }) => {
      expect(value).not.toMatch(/\d(?:d|l|s)?v(?:h|b)\b/);
    });
  });
});
