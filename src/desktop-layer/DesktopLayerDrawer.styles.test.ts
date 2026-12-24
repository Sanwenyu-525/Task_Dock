//! 快速抽屉文件图标底板样式契约：抽屉复用 CabinFileIcon 的 `.dlc-file-icon`，
//! 但必须在抽屉文件格作用域内去掉圆角与背景，让图标直接落在抽屉底色上；
//! 桌面舱的共享 `.dlc-file-icon` 底色保持不变。

import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import { readCssSource } from "../test/readCssSource";

const drawerCss = readCssSource("src/desktop-layer/desktop-layer-drawer.css");

const SELECTOR = ".dld-root .dld-file .dlc-file-icon";

describe("快速抽屉文件图标底板", () => {
  it("抽屉文件格内的图标容器透明且无圆角", () => {
    const sheet = parse(drawerCss);
    const decls = new Map<string, string[]>();

    sheet.walkRules((rule) => {
      if (!rule.selectors.includes(SELECTOR)) return;
      rule.walkDecls((decl) => {
        const list = decls.get(decl.prop) ?? [];
        list.push(decl.value.trim());
        decls.set(decl.prop, list);
      });
    });

    expect(decls.get("background"), `${SELECTOR} 应声明透明背景`).toContain("transparent");
    expect(decls.get("border-radius"), `${SELECTOR} 应去掉圆角`).toContain("0");
  });
});