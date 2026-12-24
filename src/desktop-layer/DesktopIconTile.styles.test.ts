//! 桌面层图标底板样式契约：`.dli-item .dlc-file-icon` 不再携带常驻半透明圆角底板，
//! 即规则块内不允许出现常驻 background / box-shadow / border-radius；图标直接落在壁纸上。
//! 仅解析 desktop-layer.css 源码，cabin 文件视图复用的 .dlc-file-icon 样式不在本契约范围。

import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import { readCssSource } from "../test/readCssSource";

const desktopLayerCss = readCssSource("src/desktop-layer/desktop-layer.css");

const SELECTOR = ".dli-item .dlc-file-icon";

const BOX_PROPS = [
  "background",
  "background-color",
  "box-shadow",
  "border-radius",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-left-radius",
  "border-bottom-right-radius",
];

describe("桌面层图标底板", () => {
  it("图标容器不再带常驻背景、描边阴影与圆角底板", () => {
    const sheet = parse(desktopLayerCss);
    const matched: string[][] = [];

    sheet.walkRules((rule) => {
      // 精确匹配基础规则；`.dlc-file-icon.is-folder` 等色调变体与 `.dlc-file-icon img` 子规则不计入。
      if (!rule.selectors.includes(SELECTOR)) return;
      const props: string[] = [];
      rule.walkDecls((decl) => { props.push(decl.prop); });
      matched.push(props);
    });

    expect(matched, `缺少基础规则：${SELECTOR}`).not.toHaveLength(0);
    for (const props of matched) {
      for (const prop of BOX_PROPS) {
        expect(props, `${SELECTOR} 不应再声明 ${prop}`).not.toContain(prop);
      }
    }
  });
});
