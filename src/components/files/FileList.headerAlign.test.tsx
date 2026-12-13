/**
 * @vitest-environment jsdom
 *
 * R13 Agent B：列表表头与数据行的对齐契约。
 * 2026-11-22 更正：用户确认全部左对齐——数据行时间/大小列不再右对齐，
 * 与表头同起点（Windows 11 风格）；表头列显式锚定轨道以承载拖拽手柄。
 * 结论：表头与行共用 --fw-col-* 同一套 grid 轨道；容器断点同步作用于两者。
 * jsdom 不计算像素，这里验证 DOM 结构与 CSS 声明契约，真实视觉待 B/C 通道。
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => cleanup());

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string) => key,
  }),
}));

import FileList, { type FileListProps } from "./FileList";
import type { FsEntry } from "../../lib/bridge";
import { readCssSource } from "../../test/readCssSource";

const css = readCssSource("src/components/files/files.css");

/** 取某个行首选择器规则块的声明体。 */
function ruleBlock(selectorPattern: RegExp): string | null {
  const match = selectorPattern.exec(css);
  if (!match) return null;
  const start = css.indexOf("{", match.index);
  const end = css.indexOf("}", start);
  return css.slice(start + 1, end);
}

/** 取某个行首选择器规则块（含选择器与声明体）。 */
function ruleText(selectorPattern: RegExp): string | null {
  const match = selectorPattern.exec(css);
  if (!match) return null;
  const open = css.indexOf("{", match.index);
  const end = css.indexOf("}", open);
  return css.slice(match.index, end + 1);
}

/** 取完整的 @container 规则块（按花括号层级配对）。 */
function containerBlock(header: string): string {
  const start = css.indexOf(header);
  expect(start).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unclosed container block: ${header}`);
}

const entry: FsEntry = {
  name: "report.txt",
  kind: "file",
  ext: "txt",
  size: 1024,
  modifiedMs: 1,
  hidden: false,
  category: "text",
};

const baseProps: Omit<FileListProps, "entries" | "dirPath" | "viewMode"> = {
  selectedPaths: new Set(),
  activePath: null,
  dropTargetPath: null,
  thumbnails: false,
  onEntryPointerDown: vi.fn(),
  onEntryActivate: vi.fn(),
  onEntryContextMenu: vi.fn(),
  onBodyPointerDown: vi.fn(),
  onBodyContextMenu: vi.fn(),
};

describe("表头与行共用列定义（无需分别写百分比/固定 margin）", () => {
  it("共享 grid 规则同时覆盖 .fw-row 与 .fw-list-head", () => {
    expect(css).toMatch(/^\.fw-row,\s*\.fw-list-head\s*\{/m);
    const shared = ruleBlock(/^\.fw-row,\s*\.fw-list-head\s*\{/m);
    expect(shared).toContain("display: grid");
    expect(shared).toContain("grid-template-columns");
    for (const col of ["--fw-col-icon", "--fw-col-name", "--fw-col-time", "--fw-col-size", "--fw-col-type"]) {
      expect(shared).toContain(col);
    }
  });

  it("列宽变量只在一处 .fw-body.fw-list 定义", () => {
    expect(css).toMatch(/^\.fw-body\.fw-list\s*\{/m);
    const vars = ruleBlock(/^\.fw-body\.fw-list\s*\{/m);
    expect(vars).toContain("--fw-col-icon: 15px");
    expect(vars).toContain("--fw-col-name: minmax(0, 1fr)");
    expect(vars).toContain("--fw-col-time: 118px");
    expect(vars).toContain("--fw-col-size: 76px");
    expect(vars).toContain("--fw-col-type: 56px");
  });

  it("表头行尾留白线：与删除按钮右缘共线，标出纯空白起点", () => {
    const line = ruleBlock(/^\.fw-list-head::after\s*\{/m);
    expect(line).toBeTruthy();
    // 与行尾预留带同一起点：类型列右缘 = 空白区左边界。
    expect(line).toContain("right: var(--fw-trail-ghost)");
    expect(line).toContain("width: 1px");
    // 与列手柄分隔线同款：1px 细线、上下内缩、不可点击。
    expect(line).toContain("background: var(--border-strong)");
    expect(line).toContain("pointer-events: none");
    expect(line).not.toContain("grid-column");
  });
});

describe("对齐方向：表头与数据行全部左对齐（2026-11-22 用户确认）", () => {
  it("数据行时间/大小列不再右对齐（与表头同起点）", () => {
    for (const cls of ["fw-row-time", "fw-row-size"]) {
      const block = ruleBlock(new RegExp(`^\\.${cls}\\s*\\{`, "m"));
      expect(block, `missing .${cls} rule`).toBeTruthy();
      expect(block).not.toContain("justify-self: end");
      expect(block).not.toContain("text-align: right");
    }
  });

  it("表头列显式锚定轨道（列与行双双定位，手柄与列重叠同单元）", () => {
    // 名称表头跨「图标+名称」两轨，与文件行图标左缘对齐（不再渲染空图标格）。
    const nameAnchor = ruleText(/^\.fw-list-head \.fw-row-name\s*\{ grid-column: 1 \/ 3; grid-row: 1; \}/m);
    expect(nameAnchor, "missing header anchor for .fw-row-name").toBeTruthy();
    for (const [cls, track] of [
      [".fw-row-time", 3],
      [".fw-row-size", 4],
      [".fw-row-type", 5],
    ] as const) {
      // 一行式锚定规则：选择器后直接跟 grid-column 声明，避免匹配到更早的同选择器规则。
      // grid-row: 1 缺失时手柄占据第 1 行的列单元，auto 布局会把后续表头挤到隐式
      // 第 2 行（2026-11-22 真机回归：表头拆成两行、首行被叠加内容遮挡）。
      const block = ruleText(new RegExp(`^\\.fw-list-head \\${cls}\\s*\\{ grid-column: ${track}; grid-row: 1; \\}`, "m"));
      expect(block, `missing header anchor (column+row) for ${cls}`).toBeTruthy();
    }
  });

  it("名称列与类型列在数据行保持左对齐（省略号不影响起始位置）", () => {
    const name = ruleBlock(/^\.fw-row-name\s*\{/m);
    expect(name).toContain("overflow: hidden");
    expect(name).toContain("text-overflow: ellipsis");
    expect(name).not.toContain("justify-self: end");
    const type = ruleBlock(/^\.fw-row-type\s*\{/m);
    expect(type).toContain("text-overflow: ellipsis");
    expect(type).not.toContain("justify-self: end");
  });

  it("表头复用行单元格 class，且与数据行共享同一套列单元格", () => {
    const { container } = render(
      <FileList {...baseProps} entries={[entry]} dirPath="D:\\align" viewMode="list" />,
    );
    const head = container.querySelector<HTMLElement>(".fw-list-head")!;
    const row = container.querySelector<HTMLElement>(".fw-row")!;
    expect(head).toBeTruthy();
    expect(row).toBeTruthy();
    // 表头不渲染独立图标格（名称表头跨图标+名称两轨）。
    expect(head.querySelector(".fw-row-icon")).toBeNull();
    expect(row.querySelector(".fw-row-icon")).toBeTruthy();
    for (const cls of ["fw-row-name", "fw-row-time", "fw-row-size", "fw-row-type"]) {
      expect(head.querySelector(`.${cls}`), `head missing .${cls}`).toBeTruthy();
      expect(row.querySelector(`.${cls}`), `row missing .${cls}`).toBeTruthy();
    }
  });
});

describe("窄栏断点：表头与行同步收敛，横向滚动同源", () => {
  it("560/440/360 断点同时改写 .fw-row 与 .fw-list-head 的列轨道", () => {
    for (const width of ["560px", "440px", "360px"]) {
      const block = containerBlock(`@container (max-width: ${width})`);
      expect(block, `missing @container ${width}`).toMatch(/\.fw-row,\s*\.fw-list-head\s*\{/);
    }
  });

  it("次要列在断点里成对隐藏，避免表头与行错位", () => {
    const b560 = containerBlock("@container (max-width: 560px)");
    expect(b560).toContain(".fw-row-type");
    expect(b560).toContain(".fw-list-head .fw-row-type");
    const b440 = containerBlock("@container (max-width: 440px)");
    expect(b440).toContain(".fw-row-size");
    expect(b440).toContain(".fw-list-head .fw-row-size");
  });

  it("表头是滚动容器 .fw-body 的第一个子元素，横向滚动与行天然同源", () => {
    const { container } = render(
      <FileList {...baseProps} entries={[entry]} dirPath="D:\\scroll" viewMode="list" />,
    );
    const body = container.querySelector<HTMLElement>(".fw-body")!;
    expect(body.firstElementChild?.classList.contains("fw-list-head")).toBe(true);
    expect(body.scrollLeft).toBe(0);
  });
});
