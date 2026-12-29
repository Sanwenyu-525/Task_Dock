//! 项目工作空间页宽一致性契约：同一项目内切换模块 Tab 不得改变页宽或居中位置。
//!
//! 背景（2026-12-20）：小说项目曾只有「写作工作台」组使用 1600px 页框，其余模块
//! 仍是 1440px，切换 Tab 时整页左右各缩进 80px。这里把「页宽只跟项目类型走、
//! 不跟当前模块 / 导航分组走」固化为静态守卫：任何新增的模块级宽度覆盖、
//! 按分组切换的页框变量、或只对部分模块生效的滚动条占位都会直接失败。
//!
//! jsdom 不做真实布局；真实视口度量另见 `scripts/acceptance/novel-overview-layout.mjs`。

import { describe, expect, it } from "vitest";
import panelSource from "./ProjectWorkspacePanel.tsx?raw";

interface CssRule {
  file: string;
  selector: string;
  body: string;
  atStack: string[];
}

const cssSources = import.meta.glob<string>("../**/*.css", {
  eager: true,
  query: "?raw",
  import: "default",
});

/** 剥掉注释后按花括号解析规则；@media / @container / @supports 作为上下文压栈。 */
function parseRules(file: string, css: string): CssRule[] {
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
        rules.push({ file, selector: prelude, body, atStack });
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

const allRules: CssRule[] = [];
for (const [file, css] of Object.entries(cssSources)) {
  if (file.includes("/componentLibrary/")) continue; // 生成产物不参与契约
  allRules.push(...parseRules(file, css));
}

function declarations(body: string): Array<[string, string]> {
  return body
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const idx = part.indexOf(":");
      if (idx < 0) return [part, ""] as [string, string];
      return [part.slice(0, idx).trim(), part.slice(idx + 1).trim()] as [string, string];
    });
}

function declaredValue(rule: CssRule, prop: string): string | null {
  const found = declarations(rule.body).find(([p]) => p === prop);
  return found ? found[1] : null;
}

/** 逗号分隔的每个选择器取最右侧复合选择器（真正被设样式的主体）。 */
function subjects(selector: string): string[] {
  return selector.split(",").map((part) => {
    const compounds = part.trim().split(/\s+|>|\+|~/).filter(Boolean);
    return compounds[compounds.length - 1] ?? "";
  });
}

const PROJECT_FRAME_SUBJECT = /\.wb-project(?![-\w])/;

describe("项目工作空间页宽一致性契约", () => {
  it("页宽变量只允许按项目类型声明：默认 1440px，小说整项目 1600px", () => {
    const varRules = allRules
      .filter((rule) => declaredValue(rule, "--wb-project-max-width") !== null)
      .map((rule) => ({
        file: rule.file.replace(/^\.\.\//, "").replace(/^\.\//, ""),
        selector: rule.selector,
        value: declaredValue(rule, "--wb-project-max-width"),
      }));
    expect(varRules).toEqual([
      { file: "workbench.css", selector: ".wb-project", value: "1440px" },
      { file: "workbench.css", selector: ".wb-project.wb-project-novel", value: "1600px" },
    ]);
  });

  it("直接作用于 .wb-project 页框的 width / max-width 只有已登记的整项目规则", () => {
    const allowed = new Set([
      ".wb-project | width: 100%",
      ".wb-project | max-width: var(--wb-project-max-width)",
      ".wb-route > .wb-project | max-width: min(var(--wb-project-max-width), 100%)",
      ".wb-project.wb-project-immersive | max-width: none",
      ".wb-route > .wb-project.wb-project-immersive.wb-project-focus-novel | max-width: none",
      // 同一沉浸写作框架只允许对正文与场景显式展开，不影响普通模块。
      ".wb-route > .wb-project.wb-project-immersive.wb-project-focus-novel-scene | max-width: none",
      ".wb-home, .wb-project | max-width: none",
    ]);
    const hits: string[] = [];
    for (const rule of allRules) {
      if (!subjects(rule.selector).some((subject) => PROJECT_FRAME_SUBJECT.test(subject))) continue;
      const width = declaredValue(rule, "width");
      const maxWidth = declaredValue(rule, "max-width");
      if (width !== null) hits.push(`${rule.selector} | width: ${width}`);
      if (maxWidth !== null) hits.push(`${rule.selector} | max-width: ${maxWidth}`);
    }
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.filter((hit) => !allowed.has(hit))).toEqual([]);
    // 禁止写作分组标记、模块 ID 或时间线等业务词参与页框宽度。
    const moduleWords = /novel-writing|manuscript|scene-planning|overview|characters|worldview|timeline|review|publish|progress|settings|story-planning|continuity/;
    for (const rule of allRules) {
      const touchesFrameWidth =
        declaredValue(rule, "--wb-project-max-width") !== null ||
        subjects(rule.selector).some((subject) => PROJECT_FRAME_SUBJECT.test(subject)) &&
          (declaredValue(rule, "width") !== null || declaredValue(rule, "max-width") !== null);
      if (!touchesFrameWidth) continue;
      expect(moduleWords.test(rule.selector), `模块级页宽覆盖：${rule.file} ${rule.selector}`).toBe(false);
    }
  });

  it("工作区宿主的滚动条占位按整个项目类型统一，不得只对部分模块生效", () => {
    const gutterRules = allRules
      .filter((rule) => declaredValue(rule, "scrollbar-gutter") !== null)
      .filter((rule) => /tab-content-workspace|\.wb-project-main/.test(rule.selector))
      .map((rule) => `${rule.selector} | ${declaredValue(rule, "scrollbar-gutter")}`);
    expect(new Set(gutterRules)).toEqual(
      new Set([
        '.wb-root:not([data-workspace-immersive="true"]) .tab-content-workspace:has(> .wb-project-novel) | stable both-edges',
      ]),
    );
  });

  it("页框类名只由项目类型与模式决定，不由当前分组决定", () => {
    const template = panelSource.match(/`wb-project ui-page-frame[^`]*`/)?.[0];
    expect(template).toBeTruthy();
    const tokens = Array.from(template!.matchAll(/wb-project-[a-z-]+/g)).map((m) => m[0]);
    expect(new Set(tokens)).toEqual(
      new Set([
        "wb-project-immersive",
        "wb-project-dev",
        "wb-project-novel",
        "wb-project-novel-writing",
        "wb-project-focus-novel",
        "wb-project-focus-novel-scene",
        "wb-project-novel-progress",
      ]),
    );
    // 分组变量只允许追加非宽度的分组标记；当前模块只允许出现在专注写作条件里。
    expect(template!).not.toContain("activeGroup");
    expect(template!).toContain('novelWritingGroup ? " wb-project-novel-writing" : ""');
    const activeModuleUses = template!.match(/activeModule/g) ?? [];
    expect(activeModuleUses).toHaveLength(2);
    expect(template!).toContain(
      'immersiveMode && profile.kind === "novel" && activeModule === "manuscript" ? " wb-project-focus-novel"',
    );
    expect(template!).toContain(
      'immersiveMode && profile.kind === "novel" && activeModule === "scenePlanning" ? " wb-project-focus-novel-scene"',
    );
    expect(panelSource).toMatch(/const novelProgressFlatPage =\s*immersiveMode\s*&& profile\.kind === "novel"\s*&& \(activeModule === "items" \|\| activeModule === "links"\);/);
  });
});