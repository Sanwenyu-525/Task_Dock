import { readFileSync } from "node:fs";
import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import { readCssSource } from "../test/readCssSource";
import { isBareRootSelector } from "../../scripts/entryCssScope.mjs";

describe("副屏任务栏入口 CSS 隔离", () => {
  it("将只适用于副屏窗口的根节点尺寸、裁剪和透明背景限定在入口", () => {
    const sheet = parse(readCssSource("src/desktop-shell/desktop-shell-secondary.css"));
    const props = new Set(["width", "height", "margin", "padding", "overflow", "background"]);
    const offenders: string[] = [];
    sheet.walkRules((rule) => {
      if (!rule.selectors.some(isBareRootSelector)) return;
      rule.walkDecls((decl) => {
        if (props.has(decl.prop)) offenders.push(`${rule.selector}: ${decl.prop}`);
      });
    });
    expect(offenders).toEqual([]);
    const entry = readFileSync("desktop-shell-secondary.html", "utf8");
    expect(entry).toMatch(/<html[^>]*class="[^"]*\bds2-window\b/);
    const root = sheet.nodes.find((node) => node.type === "rule" &&
      node.selectors.includes("html.ds2-window #root"));
    expect(root?.type).toBe("rule");
    if (root?.type !== "rule") throw new Error("副屏根布局规则缺失");
    expect(root.selectors).toEqual(["html.ds2-window", "html.ds2-window body", "html.ds2-window #root"]);
    expect(root.nodes.filter((node) => node.type === "decl").map((node) => node.prop)).toEqual(expect.arrayContaining([...props]));
  });
});
