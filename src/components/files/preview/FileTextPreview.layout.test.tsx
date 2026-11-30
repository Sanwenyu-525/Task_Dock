/**
 * @vitest-environment jsdom
 *
 * 检查器文本预览布局契约（第三轮 D1/D2 修复）：
 * - 按检查器自身宽度（container `fw-inspector`）分行，280/360px 搜索框独占整行；
 * - 输入框内部至少保留 120px 可用宽度，计数/大小写/上一处/下一处在窄档换到第二行；
 * - 520/720px 尽量合并到一行；
 * - 文件信息头在检查器里压成两层（路径与 facts 同行，按剩余宽度截断）。
 *
 * jsdom 没有真实 flex/容器查询布局，这里锁住结构与 CSS 契约；真实宽度与正文高度
 * 由原生验收测量（docs/testing/files-workspace.md §26）。
 */

import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMocks = vi.hoisted(() => ({
  fsReadText: vi.fn(),
}));

vi.mock("../../../lib/bridge", () => bridgeMocks);
vi.mock("../../../lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string) => key,
  }),
}));

import FileTextPreview from "./FileTextPreview";

const css = readFileSync("src/components/files/preview/preview.css", "utf8");

function rule(selector: string): string {
  const start = css.indexOf(selector);
  expect(start).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

function containerBlock(width: number): string {
  const start = css.indexOf(`@container fw-inspector (max-width: ${width}px)`);
  expect(start).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error("unclosed container block");
}

beforeEach(() => {
  bridgeMocks.fsReadText.mockReset().mockResolvedValue({
    path: "D:\\docs\\README.md",
    size: 32,
    truncated: false,
    encoding: "UTF-8",
    content: "# 标题\n\n正文 **重点** 与搜索词 search-term",
  });
});

afterEach(cleanup);

describe("检查器文本工具栏：按自身宽度分行", () => {
  it("搜索排在工具栏末尾，窄档独占一行且输入区最小 120px", () => {
    const searchRule = rule(".fw-preview-pane .fw-preview-search {");
    expect(searchRule).toContain("order: 9");
    expect(searchRule).toContain("max-width: none");
    expect(rule(".fw-preview-pane .fw-preview-search .search-box {")).toContain("min-width: 120px");

    const narrow = containerBlock(460);
    // 容器查询选择器必须带 `.fw-preview-pane` 前缀：preview.css 后段仍有同选择的
    // 基础规则，特异度不足会让查询命中但样式被反压（原生 280px 已实测过）。
    expect(narrow).toContain(".fw-preview-pane .fw-preview-search {");
    expect(narrow).toContain("flex-basis: 100%");
    expect(narrow).not.toMatch(/(^|\n)\s*\.fw-preview-search\s*\{/);

    const narrowInput = containerBlock(340);
    expect(narrowInput).toContain(".fw-preview-pane .fw-preview-search .search-box {");
    expect(narrowInput).toContain("flex: 1 1 100%");

    // 520/720 宽档不再强制整行，和固定控件同排；不得用 !important 或叠选择器修层叠。
    const wide = css.slice(css.indexOf("@container fw-inspector (min-width: 461px)"));
    expect(wide).toContain(".fw-preview-pane .fw-preview-search {");
    expect(wide).toContain("flex-basis: 220px");
    expect(css).not.toContain("!important");
  });

  it("阅读/源码、搜索、字号、复制、换行、行号能力全部仍可触达", async () => {
    render(<FileTextPreview path="D:\\docs\\README.md" name="README.md" size={32} variant="panel" />);
    await waitFor(() => expect(screen.getByLabelText("fw.preview.find")).toBeTruthy());

    expect(screen.getByRole("button", { name: "fw.preview.md.reading" })).toBeTruthy();
    const source = screen.getByRole("button", { name: "fw.preview.md.source" });
    expect(source).toBeTruthy();
    // 换行/行号只在源码视图出现（阅读视图无可换行代码）；切到源码后仍完整保留。
    fireEvent.click(source);
    expect(screen.getByRole("button", { name: "fw.preview.wrap" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fw.preview.lineNumbers" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fw.preview.fontSmaller" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fw.preview.fontLarger" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fw.preview.copy" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fw.preview.prevMatch" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fw.preview.nextMatch" })).toBeTruthy();
  });

  it("文件头压成两层：路径与类型/大小/时间同行，由剩余宽度截断", () => {
    const meta = rule(
      '.fw-preview-pane .fw-file-head[data-variant="panel"] .fw-file-head-meta {',
    );
    expect(meta).toContain("flex-direction: row");
    expect(meta).toContain("flex-wrap: nowrap");
    const path = rule(
      '.fw-preview-pane .fw-file-head[data-variant="panel"] .fw-file-head-path {',
    );
    expect(path).toContain("flex: 1 1 6em");
    expect(path).toContain("min-width: 0");
  });
});
