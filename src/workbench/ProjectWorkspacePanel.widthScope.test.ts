//! Guard the shared writing shell without broadening the rest of the novel workspace.
import { describe, expect, it } from "vitest";
import panelSource from "./ProjectWorkspacePanel.tsx?raw";
import workbenchCss from "./workbench.css?raw";

describe("写作工作台共用 1600px 外框", () => {
  it("以小说写作分组决定外框，专注写作仍仅属于正文", () => {
    expect(panelSource).toContain('const novelWritingGroup = profile.kind === "novel" && activeGroup?.id === "manuscript";');
    expect(panelSource).toContain('novelWritingGroup ? " wb-project-novel-writing"');
    expect(panelSource).toContain(
      'immersiveMode && profile.kind === "novel" && activeModule === "manuscript" ? " wb-project-focus-novel"',
    );
  });

  it("共用同一宽度参数；普通页仍限宽 1440px，窄窗自适应", () => {
    expect(workbenchCss).toMatch(/\.wb-project\s*\{[^}]*--wb-project-max-width:\s*1440px/s);
    expect(workbenchCss).toMatch(
      /\.wb-project\.wb-project-novel-writing\s*\{[^}]*--wb-project-max-width:\s*1600px/s,
    );
    expect(workbenchCss).toMatch(
      /\.wb-route > \.wb-project\s*\{[^}]*max-width:\s*min\(var\(--wb-project-max-width\),\s*100%\)/s,
    );
    expect(workbenchCss).not.toMatch(/\.wb-project\.wb-project-novel\s*\{[^}]*1600px/s);
    expect(workbenchCss).toMatch(
      /\.tab-content-workspace:has\(> \.wb-project-novel-writing\)\s*\{[^}]*scrollbar-gutter:\s*stable both-edges/s,
    );
    expect(workbenchCss).not.toContain("wb-project-novel-manuscript");
  });
});
