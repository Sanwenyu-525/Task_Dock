import { describe, expect, it } from "vitest";
import { readCssSource } from "../../../test/readCssSource";

// comic.css 已拆为只做 @import 的聚合入口，按生产导入顺序展开后再断言。
const css = readCssSource("src/workbench/creative/comic/comic.css");

describe("漫剧响应式契约", () => {
  it("不在容器宿主上自引用 container-type，避免断点失效", () => {
    expect(css).not.toMatch(/container-type\s*:/);
  });

  it("960px 以下分镜降为两栏并让检查器整行置底", () => {
    expect(css).toContain("@container ui-page (max-width: 960px)");
    const block = css.slice(css.indexOf("@container ui-page (max-width: 960px)"));
    expect(block).toContain("grid-template-columns: 200px minmax(0, 1fr)");
    expect(block).toContain("grid-template-rows: minmax(280px, 1fr) minmax(240px, 42%)");
    expect(block).toContain(".comic-shots-inspector");
    expect(block).toContain("grid-column: 1 / -1");
  });

  it("分镜表在窄容器按百分比分配 8 列", () => {
    const block = css.slice(css.indexOf("@container ui-page (max-width: 960px)"));
    for (let column = 1; column <= 8; column += 1) {
      expect(block).toContain(`.comic-shots-table th:nth-child(${column}) { width:`);
    }
  });

  it("600px 以下保留单列降级", () => {
    const block = css.slice(css.indexOf("@container ui-page (max-width: 600px)", css.indexOf("comic-shots-grid")));
    expect(block).toContain(".comic-shots-grid");
    expect(block).toContain("grid-template-columns: minmax(0, 1fr)");
  });
});
