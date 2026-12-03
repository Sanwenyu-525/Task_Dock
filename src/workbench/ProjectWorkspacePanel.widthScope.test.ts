//! 小说正文 1600px 页面帧作用域守卫。
//
// 只允许「小说项目 + 正文（manuscript）模块」拿到 `wb-project-novel-manuscript`；
// 小说概览、人物、世界观等仍走通用 1440px，不得因正文例外被整体放宽。

import { describe, expect, it } from "vitest";
import panelSource from "./ProjectWorkspacePanel.tsx?raw";
import workbenchCss from "./workbench.css?raw";

describe("MS-WIDTH-SCOPE：1600px 仅作用于正文模块", () => {
  it("根节点只在 novel + manuscript 时追加专用类，同时保留 wb-project-novel", () => {
    expect(panelSource).toContain('profile.kind === "novel" ? " wb-project-novel"');
    expect(panelSource).toContain(
      'profile.kind === "novel" && activeModule === "manuscript" ? " wb-project-novel-manuscript"',
    );
  });

  it("workbench.css 的两条 1600px 规则都挂在正文专用类上", () => {
    expect(workbenchCss).toContain(".wb-project.wb-project-novel-manuscript {");
    expect(workbenchCss).toContain(".wb-route > .wb-project.wb-project-novel-manuscript {");
    expect(workbenchCss).toMatch(
      /\.wb-project\.wb-project-novel-manuscript\s*\{[^}]*max-width:\s*1600px/s,
    );
    expect(workbenchCss).toMatch(
      /\.wb-route > \.wb-project\.wb-project-novel-manuscript\s*\{[^}]*max-width:\s*min\(1600px,\s*100%\)/s,
    );
  });

  it("裸 wb-project-novel 不再拥有 1600px 规则，通用页面仍是 1440px", () => {
    expect(workbenchCss).not.toMatch(
      /\.wb-project\.wb-project-novel\s*\{[^}]*max-width:\s*1600px/s,
    );
    expect(workbenchCss).not.toMatch(
      /\.wb-route > \.wb-project\.wb-project-novel\s*\{[^}]*1600px/s,
    );
    expect(workbenchCss).toMatch(
      /\.wb-project\s*\{[^}]*max-width:\s*1440px/s,
    );
    expect(workbenchCss).toMatch(
      /\.wb-route > \.wb-project\s*\{[^}]*max-width:\s*min\(1440px,\s*100%\)/s,
    );
  });
});
