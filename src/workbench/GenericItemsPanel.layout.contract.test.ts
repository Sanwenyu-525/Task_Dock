/**
 * @vitest-environment node
 */
//! 写作事项页布局契约（round37 统一原型）：
//! 主栏白卡 + 右栏概览白卡铺满剩余高度，主栏内部滚动；看板表头与行同为 4 列；
//! 分组进度条为无节点圆点的胶囊；快速新增输入/按钮 32px、图标无方底；
//! 窄容器（ui-page ≤1100px，映射原型视口 1319px）右栏变抽屉、遮罩显隐；
//! 右栏宽度档位 292/300/310。只静态读取 CSS 文本，不渲染组件。

import { describe, expect, it } from "vitest";
import css from "./ProjectWorkspacePanel.css?raw";

/** 在给定 CSS 文本中，从某个选择器第一次出现处提取平衡花括号内的声明体。 */
function ruleIn(text: string, selector: string): string {
  const at = text.indexOf(selector);
  if (at < 0) throw new Error(`未找到选择器：${selector}`);
  const open = text.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  throw new Error(`选择器花括号不平衡：${selector}`);
}

const segmentStart = css.indexOf("/* ── 推进 · 写作事项页");
const segmentEnd = css.indexOf("/* 该段已迁出：见 ProjectSettingsPanel.css */", segmentStart);
const segment = css.slice(segmentStart, segmentEnd);

function ruleBody(selector: string): string {
  return ruleIn(segment, selector);
}

/** 提取 @container 查询块整体（含查询头与体），限定在本页段内。 */
function containerBlock(query: string): string {
  const at = segment.indexOf(query);
  if (at < 0) throw new Error(`未找到容器查询：${query}`);
  const open = segment.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < segment.length; i += 1) {
    if (segment[i] === "{") depth += 1;
    else if (segment[i] === "}") {
      depth -= 1;
      if (depth === 0) return segment.slice(at, i + 1);
    }
  }
  throw new Error(`容器查询花括号不平衡：${query}`);
}

function decl(body: string, property: string): string | null {
  const re = new RegExp(`${property}\\s*:\\s*([^;]+)`, "i");
  const match = body.match(re);
  return match ? match[1].trim().replace(/\s+/g, " ") : null;
}

describe("写作事项页 round37 双白卡布局", () => {
  it("页面根：flex 填充、min-height:0、主栏+右栏两列与 12px 间距", () => {
    const body = ruleBody(".ws-items-page {");
    expect(decl(body, "flex")).toBe("1 1 auto");
    expect(decl(body, "min-height")).toBe("0");
    expect(decl(body, "display")).toBe("grid");
    expect(decl(body, "gap")).toBe("var(--space-3)");
    expect(decl(body, "grid-template-columns")).toBe(
      "minmax(0, 1fr) var(--ws-items-rail-w)",
    );
    expect(decl(body, "position")).toBe("relative");
    expect(decl(body, "--ws-items-rail-w")).toBe("292px");
  });

  it("右栏宽度档位：≥1560 为 310，1400–1559 为 300", () => {
    const wide = containerBlock("@container ui-page (min-width: 1560px)");
    expect(decl(ruleIn(wide, ".ws-items-page {"), "--ws-items-rail-w")).toBe("310px");

    const mid = containerBlock(
      "@container ui-page (min-width: 1400px) and (max-width: 1559px)",
    );
    expect(decl(ruleIn(mid, ".ws-items-page {"), "--ws-items-rail-w")).toBe("300px");
  });

  it("主栏白卡：16 圆角、发丝边框、轻阴影、纵向 flex 且 overflow hidden", () => {
    const body = ruleBody(".ws-items-main {");
    expect(decl(body, "display")).toBe("flex");
    expect(decl(body, "flex-direction")).toBe("column");
    expect(decl(body, "min-height")).toBe("0");
    expect(decl(body, "overflow")).toBe("hidden");
    expect(decl(body, "background")).toBe("var(--color-bg-surface)");
    expect(decl(body, "border-radius")).toBe("var(--ws-items-card-radius)");
    expect(decl(body, "border")).toContain("var(--ws-items-hair)");
    expect(decl(body, "box-shadow")).toBe("var(--shadow-raised)");
  });

  it("主栏主体内部滚动，页头固定；页头标题与窄屏开关存在", () => {
    const body = ruleBody(".ws-items-main-body {");
    expect(decl(body, "flex")).toBe("1 1 auto");
    expect(decl(body, "min-height")).toBe("0");
    expect(decl(body, "overflow-y")).toBe("auto");

    const head = ruleBody(".ws-items-main-head {");
    expect(decl(head, "min-height")).toBe("46px");
    expect(decl(head, "border-bottom")).toContain("var(--ws-items-hair)");

    const title = ruleBody(".ws-items-main-head h1 {");
    expect(decl(title, "font-size")).toBe("16px");
    expect(decl(title, "font-weight")).toBe("650");
  });

  it("看板是独立白卡，看板头与筛选区存在", () => {
    const board = ruleBody(".ws-items-board {");
    expect(decl(board, "background")).toBe("var(--color-bg-surface)");
    expect(decl(board, "border-radius")).toBe("var(--radius-card)");
    expect(decl(board, "border")).toContain("var(--ws-items-hair)");
    expect(decl(board, "display")).toBe("flex");
    expect(decl(board, "flex-direction")).toBe("column");

    const filters = ruleBody(".ws-items-filters {");
    expect(decl(filters, "display")).toBe("flex");
    expect(decl(filters, "gap")).toBe("var(--space-1-5)");
  });

  it("表头与数据行共用同一条 4 列模板（事项/状态/更新/操作），没有阶段列", () => {
    // 表头与行的网格声明在同一条逗号选择器规则里。
    const grid = ruleBody(".ws-items-table-head,");
    const expected = "minmax(0, 1fr) 78px 82px 30px";
    expect(decl(grid, "grid-template-columns")).toBe(expected);
    const tracks = expected.match(/minmax\([^)]*\)|[\d.]+px/g);
    expect(tracks).toHaveLength(4);
    // 表头另有独立的内边距/底色规则。
    const headPadding = ruleBody(".ws-items-table-head {");
    expect(decl(headPadding, "padding")).toContain("var(--space-3)");
  });

  it("分组进度条是 72×5 胶囊并由内部 i 填充，且没有节点伪元素", () => {
    const prog = ruleBody(".ws-items-group-prog {");
    expect(decl(prog, "width")).toBe("72px");
    expect(decl(prog, "height")).toBe("5px");
    expect(decl(prog, "border-radius")).toBe("var(--radius-pill)");
    expect(decl(prog, "overflow")).toBe("hidden");

    const fill = ruleBody(".ws-items-group-prog > i {");
    expect(decl(fill, "display")).toBe("block");
    expect(decl(fill, "height")).toBe("100%");
    expect(decl(fill, "background")).toBe("var(--accent)");

    expect(segment).not.toMatch(/\.ws-items-group-prog::before/);
    expect(segment).not.toMatch(/\.ws-items-group-mark/);
  });

  it("快速新增：标题/阶段输入与添加按钮 32px，裸图标无方底", () => {
    const title = ruleBody(".ws-items-quick-form .ws-items-title {");
    expect(decl(title, "height")).toBe("32px");
    expect(decl(title, "border-radius")).toBe("var(--radius-control)");

    const stage = ruleBody(".ws-items-quick-form .ws-items-stage {");
    expect(decl(stage, "height")).toBe("32px");

    const add = ruleBody(".ws-items-add {");
    expect(decl(add, "height")).toBe("32px");
    expect(decl(add, "border-radius")).toBe("var(--radius-control)");

    const icon = ruleBody(".ws-items-quick-ic {");
    expect(decl(icon, "background")).toBeNull();
    expect(decl(icon, "border")).toBeNull();
    expect(decl(icon, "padding")).toBeNull();
    expect(decl(icon, "color")).toBe("var(--color-text-muted)");
  });

  it("右栏白卡与三张侧卡；状态点/胶囊/阶段条/待推进行样式齐备", () => {
    const rail = ruleBody(".ws-items-rail {");
    expect(decl(rail, "display")).toBe("flex");
    expect(decl(rail, "flex-direction")).toBe("column");
    expect(decl(rail, "overflow")).toBe("hidden");
    expect(decl(rail, "border-radius")).toBe("var(--ws-items-card-radius)");

    const side = ruleBody(".ws-items-side-card {");
    expect(decl(side, "border-radius")).toBe("var(--radius-card)");
    expect(decl(side, "border")).toContain("var(--ws-items-hair)");

    const donut = ruleBody(".ws-items-donut {");
    expect(decl(donut, "width")).toBe("64px");
    expect(decl(donut, "height")).toBe("64px");
    expect(decl(donut, "border-radius")).toBe("50%");

    expect(segment).toContain(".ws-items-work-stats");
    expect(segment).toContain(".ws-items-stage-bar");
    expect(segment).toContain(".ws-items-focus-row");
    expect(segment).toContain('.ws-items-status-btn[data-status="blocked"]');
    expect(segment).toContain('.ws-items-status-btn[data-status="done"]');
  });

  it("窄容器（≤1100px）：单列、开关出现、右栏绝对抽屉与遮罩按 data-rail-open 显隐", () => {
    const narrow = containerBlock("@container ui-page (max-width: 1100px)");
    expect(narrow).toContain("grid-template-columns: minmax(0, 1fr)");

    const toggle = ruleIn(narrow, ".ws-items-rail-toggle {");
    expect(decl(toggle, "display")).toBe("inline-flex");

    const rail = ruleIn(narrow, ".ws-items-rail {");
    expect(decl(rail, "position")).toBe("absolute");
    expect(decl(rail, "top")).toBe("0");
    expect(decl(rail, "right")).toBe("0");
    expect(decl(rail, "bottom")).toBe("0");
    expect(decl(rail, "width")).toBe("min(292px, 86%)");
    expect(decl(rail, "display")).toBe("none");

    const openRail = ruleIn(
      narrow,
      '.ws-items-page[data-rail-open="true"] .ws-items-rail {',
    );
    expect(decl(openRail, "display")).toBe("flex");

    const scrim = ruleIn(
      narrow,
      '.ws-items-page[data-rail-open="true"] .ws-items-rail-scrim {',
    );
    expect(decl(scrim, "display")).toBe("block");

    const scrimBase = ruleBody(".ws-items-rail-scrim {");
    expect(decl(scrimBase, "position")).toBe("absolute");
  });

  it("宽容器：概览开关默认隐藏，遮罩默认不显示，右栏为静态网格列", () => {
    const toggle = ruleBody(".ws-items-rail-toggle {");
    expect(decl(toggle, "display")).toBe("none");

    const scrim = ruleBody(".ws-items-rail-scrim {");
    expect(decl(scrim, "display")).toBe("none");

    const rail = ruleBody(".ws-items-rail {");
    expect(decl(rail, "position")).toBeNull();
  });

  it("旧结构选择器已移除，且段内不写死十六进制颜色", () => {
    expect(segment).not.toContain(".ws-items-layout");
    expect(segment).not.toContain(".ws-item-status-chip");
    expect(segment).not.toContain(".ws-items-group-mark");
    expect(segment).not.toContain(".ws-items-goal-link");
    expect(segment).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe("写作事项页像素级收口（2026-12-25）", () => {
  it("筛选下拉对齐原型 .pi-select：12px/18px、padding 0 24 0 8、箭头绝对定位右 8 居中", () => {
    const root = ruleBody('.ws-items-page[data-kind="novel"] {');
    expect(decl(root, "--ws-items-select-pr")).toBe("24px");
    expect(decl(root, "--ws-items-select-lh")).toBe("18px");
    expect(decl(root, "--ws-items-select-caret-right")).toBe("8px");

    const trigger = ruleBody(
      '.ws-items-page[data-kind="novel"] .ws-items-filters .ui-select-trigger {',
    );
    expect(decl(trigger, "position")).toBe("relative");
    expect(decl(trigger, "padding")).toBe("0 var(--ws-items-select-pr) 0 var(--ws-items-select-pl)");
    expect(decl(trigger, "font-size")).toBe("var(--font-size-caption)");
    expect(decl(trigger, "line-height")).toBe("var(--ws-items-select-lh)");

    const caret = ruleBody(
      '.ws-items-page[data-kind="novel"] .ws-items-filters .ui-select-trigger .ui-select-caret {',
    );
    expect(decl(caret, "position")).toBe("absolute");
    expect(decl(caret, "right")).toBe("var(--ws-items-select-caret-right)");
    expect(decl(caret, "top")).toBe("calc(50% - var(--ws-items-select-caret) / 2)");
  });

  it("卡片阴影：主卡/右栏用原型两层 --ms-card-shadow，内层卡片用单层轻投影，深色主题单独覆盖", () => {
    const root = ruleBody('.ws-items-page[data-kind="novel"] {');
    expect(decl(root, "--ws-items-card-shadow")).toBe(
      "0 1px 2px rgba(15, 23, 42, 0.05), 0 14px 36px -16px rgba(15, 23, 42, 0.16)",
    );
    expect(decl(root, "--ws-items-tile-shadow")).toBe("0 1px 2px rgba(15, 23, 42, 0.06)");

    const dark = ruleBody('[data-theme="dark"] .ws-items-page[data-kind="novel"] {');
    expect(decl(dark, "--ws-items-card-shadow")).toBe(
      "0 1px 2px rgba(0, 0, 0, 0.35), 0 18px 44px -20px rgba(0, 0, 0, 0.65)",
    );
    expect(decl(dark, "--ws-items-tile-shadow")).toBe("0 1px 2px rgba(0, 0, 0, 0.4)");

    expect(
      decl(ruleBody('.ws-items-page[data-kind="novel"] .ws-items-main {'), "box-shadow"),
    ).toBe("var(--ws-items-card-shadow)");
    expect(
      decl(ruleBody('.ws-items-page[data-kind="novel"] .ws-items-rail {'), "box-shadow"),
    ).toBe("var(--ws-items-card-shadow)");
    expect(
      decl(ruleBody('.ws-items-page[data-kind="novel"] .ws-items-quick,'), "box-shadow"),
    ).toBe("var(--ws-items-tile-shadow)");
  });

  it("归档只读：快速新增两个输入框的禁用态对齐原型 .st-input:disabled（沉底/三级文字/不降透明度）", () => {
    const disabled = ruleBody(
      '.ws-items-page[data-kind="novel"] .ws-items-quick-form .ws-items-title:disabled,',
    );
    expect(decl(disabled, "background")).toBe("var(--surface-sunken)");
    expect(decl(disabled, "color")).toBe("var(--text-tertiary)");
    expect(decl(disabled, "cursor")).toBe("not-allowed");
    expect(decl(disabled, "opacity")).toBe("1");
    // 同一条规则同时覆盖标题与阶段两个输入。
    expect(segment).toContain(
      '.ws-items-page[data-kind="novel"] .ws-items-quick-form .ws-items-stage:disabled {',
    );
  });
});
