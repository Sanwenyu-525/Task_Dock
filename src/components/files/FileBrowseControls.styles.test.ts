import { describe, expect, it } from "vitest";
import controlsCss from "./file-browse-controls.css?raw";
import tokensCss from "../../styles-tokens.css?raw";

const css = controlsCss.replace(/\/\*[\s\S]*?\*\//g, "");
const stage = /\.fw-file-browse-stage\s*\{([^}]*)\}/.exec(css)![1];
const compact = /@media \(max-width: 900px\)\s*\{\s*\.fw-file-browse-stage\s*\{([^}]*)\}/.exec(css)![1];
const narrow = /@media \(max-width: 720px\)\s*\{\s*\.fw-file-browse-stage\s*\{([^}]*)\}/.exec(css)![1];

describe("文件浏览舞台共享布局", () => {
  it("左右独立占位，中间正文可以收缩且不增加外层滚动裁剪", () => {
    expect(stage).toContain("display: flex");
    expect(stage).toContain("flex: 1 1 auto");
    expect(stage).toContain("min-width: 0");
    expect(stage).toContain("min-height: 0");
    expect(css).toMatch(/\.fw-file-browse-rail\s*\{[^}]*flex: 0 0 var\(--fw-file-browse-rail-safe\)/);
    expect(css).toMatch(/\.fw-file-browse-stage > :not\(\.fw-file-browse-rail\)\s*\{[^}]*min-width: 0/);
    expect(css).not.toMatch(/overflow:\s*hidden|position:\s*absolute/);
  });

  it("预览和编辑共用常规 40px、紧凑 32px 按钮与 56/44/40px 安全区", () => {
    for (const [token, value] of [["space-8", 32], ["space-6", 24], ["space-3", 12], ["space-2", 8]]) {
      expect(tokensCss).toContain(`--${token}: ${value}px`);
    }
    expect(stage).toContain("--fw-file-browse-rail-size: calc(var(--space-8) + var(--space-2))");
    expect(stage).toContain("--fw-file-browse-rail-safe: calc(var(--space-8) + var(--space-6))");
    expect(compact).toContain("--fw-file-browse-rail-size: var(--space-8)");
    expect(compact).toContain("--fw-file-browse-rail-safe: calc(var(--space-8) + var(--space-3))");
    expect(narrow).toContain("--fw-file-browse-rail-safe: calc(var(--space-8) + var(--space-2))");
  });
});
