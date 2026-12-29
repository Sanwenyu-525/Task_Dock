//! Guard the novel project-wide page frame so switching modules never changes the page width.
import { describe, expect, it } from "vitest";
import panelSource from "./ProjectWorkspacePanel.tsx?raw";
import workbenchCss from "./workbench.css?raw";

describe("小说项目共用 1600px 外框", () => {
  it("小说项目整项目加 wb-project-novel；写作分组标记不再决定页宽", () => {
    expect(panelSource).toContain('${profile.kind === "novel" ? " wb-project-novel" : ""}');
    expect(panelSource).toContain('novelWritingGroup ? " wb-project-novel-writing"');
    expect(panelSource).toContain(
      'immersiveMode && profile.kind === "novel" && activeModule === "manuscript" ? " wb-project-focus-novel"',
    );
  });

  it("沉浸小说场景单独隐藏重复项目页头，场景三栏自己拥有页边距", () => {
    expect(panelSource).toContain('immersiveMode && profile.kind === "novel" && activeModule === "scenePlanning" ? " wb-project-focus-novel-scene"');
    expect(workbenchCss).toMatch(/\.wb-route > \.wb-project\.wb-project-immersive\.wb-project-focus-novel-scene\s*\{[^}]*max-width:\s*none/s);
    expect(workbenchCss).toMatch(/\.wb-project\.wb-project-focus-novel-scene \.wb-page-header\s*\{[^}]*display:\s*none/s);
    expect(workbenchCss).toMatch(/\.wb-project\.wb-project-immersive\.wb-project-focus-novel-scene > \.wb-project-main\s*\{[^}]*padding:\s*0/s);
  });

  it("小说项目统一 1600px，普通页仍限宽 1440px，窄窗自适应", () => {
    expect(workbenchCss).toMatch(/\.wb-project\s*\{[^}]*--wb-project-max-width:\s*1440px/s);
    expect(workbenchCss).toMatch(/\.wb-project\.wb-project-novel\s*\{[^}]*--wb-project-max-width:\s*1600px/s);
    expect(workbenchCss).not.toMatch(/\.wb-project\.wb-project-novel-writing\s*\{[^}]*--wb-project-max-width/s);
    expect(workbenchCss).toMatch(
      /\.wb-route > \.wb-project\s*\{[^}]*max-width:\s*min\(var\(--wb-project-max-width\),\s*100%\)/s,
    );
    expect(workbenchCss).not.toMatch(/\.wb-project\.wb-project-dev\s*\{[^}]*1600px/s);
  });

  it("小说项目各模块共用同一滚动条占位，切换模块不因滚动条重算中心", () => {
    expect(workbenchCss).toMatch(
      /\.tab-content-workspace:has\(> \.wb-project-novel\)\s*\{[^}]*scrollbar-gutter:\s*stable both-edges/s,
    );
    expect(workbenchCss).not.toMatch(/\.tab-content-workspace:has\(> \.wb-project-novel-writing\)/);
    expect(workbenchCss).not.toContain("wb-project-novel-manuscript");
  });
});