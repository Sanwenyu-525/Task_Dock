/**
 * @vitest-environment jsdom
 *
 * 检查器文本预览布局契约（Tab 行合并版）：
 * - 文档级工具（模式 / 换行·行号 / 字号 / 复制）由 `FileTextPreview` portal 到 Tab 行右端，
 *   不再单独占内容区首行；
 * - 搜索与编码/大小同排：搜索拿剩余宽度、输入区保底 120px，元信息不压缩、放不下整块换行；
 * - 文件信息头在检查器里压成两层（路径与 facts 同行，按剩余宽度截断）。
 *
 * jsdom 没有真实 flex 布局，这里锁住结构与 CSS 契约；真实宽度与正文高度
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

describe("检查器文本工具栏：与 Tab 同行、搜索与元信息同排", () => {
  it("工具栏在 Tab 行不再自带首行边框/内边距，搜索与元信息合并成一行", () => {
    // 工具栏由 `FileTextPreview` portal 进 Tab 行宿主：这里只锁「归 Tab 行管」的紧凑样式。
    const toolbar = rule(".fw-preview-pane-tabs .fw-preview-toolbar {");
    expect(toolbar).toContain("padding: 0");
    expect(toolbar).toContain("border-bottom: 0");
    expect(toolbar).toContain("background: transparent");

    // 搜索与编码/大小同排：搜索吃剩余宽度，输入区保底 120px；元信息整块换行而不是截断。
    const status = rule(".fw-preview-pane .fw-preview-text-status {");
    expect(status).toContain("flex-wrap: wrap");
    expect(rule(".fw-preview-pane .fw-preview-text-status .fw-preview-search {")).toContain("max-width: none");
    expect(
      rule(".fw-preview-pane .fw-preview-text-status .fw-preview-search .search-box {"),
    ).toContain("min-width: 120px");
    expect(rule(".fw-preview-pane .fw-preview-text-status .fw-preview-text-meta {")).toContain("flex-wrap: nowrap");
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
