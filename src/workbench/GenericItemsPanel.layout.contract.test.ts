//! 事项页高度填充契约（2026-12-21）。
//!
//! 背景：用户反馈「推进 → 写作事项」空态 / 数据少时页面按内容自然高度结束，
//! 窗口下半屏留下大面积空白。这里锁住「填满内容列剩余高度」的整条链路：
//!   .ws-items-page → .ws-items-layout → .ws-items-board → .ws-items-table → 空态 / 状态块
//! 同时锁住长列表不被压缩（flex-shrink: 0、行轨下限 min-content）与窄容器单列行轨，
//! 防止修复空态空白时把长列表压扁或把右侧概览栏一起拉高。
//!
//! jsdom 不做真实布局；像素与几何结论由浏览器通道验收，不在此文件冒充。

import { describe, expect, it } from "vitest";
import panelCss from "./ProjectWorkspacePanel.css?raw";

interface CssRule {
  selector: string;
  body: string;
  atStack: string[];
}

/** 剥掉注释后按花括号解析规则；@container 等 at-rule 作为上下文压栈。 */
function parseRules(css: string): CssRule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  let i = 0;
  const parseBlock = (atStack: string[]) => {
    let buf = "";
    while (i < src.length) {
      const ch = src[i];
      if (ch === "{") {
        const prelude = buf.trim().replace(/\s+/g, " ");
        buf = "";
        i += 1;
        if (prelude.startsWith("@")) {
          parseBlock([...atStack, prelude]);
          continue;
        }
        let body = "";
        let depth = 1;
        while (i < src.length && depth > 0) {
          if (src[i] === "{") depth += 1;
          else if (src[i] === "}") {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          }
          body += src[i];
          i += 1;
        }
        rules.push({ selector: prelude, body, atStack });
        continue;
      }
      if (ch === "}") {
        i += 1;
        return;
      }
      buf += ch;
      i += 1;
    }
  };
  parseBlock([]);
  return rules;
}

const rules = parseRules(panelCss);

function declaredValue(rule: CssRule, prop: string): string | null {
  let value: string | null = null;
  for (const part of rule.body.split(";")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    if (name !== prop) continue;
    value = part.slice(idx + 1).trim().replace(/\s+/g, " ");
  }
  return value;
}

function findRule(selector: string, condition: string | null = null): CssRule {
  const hit = rules.find(
    (rule) =>
      rule.selector.split(",").map((s) => s.trim()).includes(selector) &&
      (condition === null ? rule.atStack.length === 0 : rule.atStack.includes(condition)),
  );
  if (!hit) throw new Error(`缺少规则：${condition ? `@${condition} ` : ""}${selector}`);
  return hit;
}

const NARROW = "@container ui-page (max-width: 900px)";

describe("写作事项页填满内容列剩余高度", () => {
  it("页面根与布局吃满剩余高度，长列表仍按内容撑开不压缩", () => {
    const page = findRule(".ws-items-page");
    expect(declaredValue(page, "flex")).toBe("1 0 auto");

    const layout = findRule(".ws-items-layout");
    expect(declaredValue(layout, "flex")).toBe("1 0 auto");
    expect(declaredValue(layout, "align-items")).toBe("stretch");
    expect(declaredValue(layout, "grid-template-rows")).toBe("minmax(min-content, 1fr)");

    // 概览栏保持自然高度并吸顶，不随清单行拉长。
    const rail = findRule(".ws-items-rail");
    expect(declaredValue(rail, "align-self")).toBe("start");
    expect(declaredValue(rail, "position")).toBe("sticky");
  });

  it("清单卡与清单区同列拉伸，空态与块级状态块填满剩余高度", () => {
    const board = findRule(".ws-items-board");
    expect(declaredValue(board, "display")).toBe("flex");
    expect(declaredValue(board, "flex-direction")).toBe("column");

    const table = findRule(".ws-items-table");
    expect(declaredValue(table, "display")).toBe("flex");
    expect(declaredValue(table, "flex-direction")).toBe("column");
    expect(declaredValue(table, "flex")).toBe("1 0 auto");

    for (const selector of [
      ".ws-items-table > .ws-items-table-head",
      ".ws-items-table > .ws-items-group",
    ]) {
      expect(declaredValue(findRule(selector), "flex"), selector).toBe("0 0 auto");
    }
    for (const selector of [
      ".ws-items-table > .empty-state",
      ".ws-items-table > .ws-state--block",
    ]) {
      expect(declaredValue(findRule(selector), "flex"), selector).toBe("1 1 auto");
    }
  });

  it("窄容器单列时只有清单行吃满剩余高度，概览栏排在下方按内容高度显示", () => {
    const narrowLayout = findRule(".ws-items-layout", NARROW);
    expect(declaredValue(narrowLayout, "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(declaredValue(narrowLayout, "grid-template-rows")).toBe("minmax(min-content, 1fr) auto");
  });
});