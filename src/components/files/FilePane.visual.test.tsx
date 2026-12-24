/**
 * @vitest-environment jsdom
 *
 * R10 Agent C：视觉修复的 DOM/CSS 契约测试。
 * jsdom 不做真实排版，无法证明像素对齐；这里只验证「契约」：
 * - 搜索框内层 input 的焦点样式被 files.css 局部清掉，容器 :focus-within 保留唯一一层；
 * - 筛选条改为不换行的单行，不再预留多行高度；
 * - 空窗格顶部操作区 .fw-pane-tabbar-actions 已有正式 CSS，可去掉内联样式；
 * - 操作区关闭按钮的 focus-visible 焦点环清晰且内缩（不被标签栏裁切）；
 * - 标签 Tooltip 由全局 portal + fixed 定位承载，不会被窗格边界裁切。
 * 真实视觉像素待 B/C 通道真机验收。
 *
 * 2026-12-05：Tooltip 的 portal 断言改为**行为验证**。旧断言把 Popover 的
 * `createPortal(...)` 参数写成一条正则，Popover 增加「预览宿主 portalTarget」回退后
 * 必然失配；改断言又会让「遮罩优先 / body 兜底」失去约束。现在把落点解析抽成
 * `resolveOverlayPortal` 纯函数，直接对真实 DOM 节点断言三种回退与优先级。
 */

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import Popover from "../ui/Popover";
import { OverlayPortalContext } from "../ui/overlay";
import { readCssSource } from "../../test/readCssSource";

const css = readCssSource("src/components/files/files.css");
const tooltipLayerSrc = readFileSync("src/components/ui/TooltipLayer.tsx", "utf8");
const tooltipPositionSrc = readFileSync("src/components/ui/tooltipPosition.ts", "utf8");
const popoverSrc = readFileSync("src/components/ui/Popover.tsx", "utf8");

/** 取首个匹配选择器规则块的声明体（不含注释与花括号）。 */
function ruleBlock(selectorPattern: RegExp): string | null {
  const match = selectorPattern.exec(css);
  if (!match) return null;
  const start = css.indexOf("{", match.index);
  const end = css.indexOf("}", start);
  return css.slice(start + 1, end);
}

describe("搜索框：只保留容器一层焦点反馈", () => {
  it("容器 :focus-within 的强调色边框仍在", () => {
    const container = ruleBlock(/\.fw-searchbox:focus-within\s*\{/);
    expect(container).toBeTruthy();
    expect(container).toContain("border-color: var(--accent)");
  });

  it("内层 input 的 :focus / :focus-visible 清掉 box-shadow、outline、border", () => {
    const focus = ruleBlock(
      /\.fw-searchbox input:focus,\s*\.fw-searchbox input:focus-visible\s*\{/,
    );
    expect(focus).toBeTruthy();
    expect(focus).toContain("box-shadow: none");
    expect(focus).toContain("outline: none");
    expect(focus).toContain("border: none");
  });

  it("覆写是无 @layer 的组件样式，优先级高于 theme/ui 层（无需改 styles-ui 豁免清单）", () => {
    // files.css 顶层不能出现 @layer，否则无层优先级优势消失，双层边框会复现。
    expect(css).not.toMatch(/^\s*@layer\s/m);
    // 主题层仍在，证明只做局部覆写而非全局删焦点样式。
    const themesCss = readFileSync("src/styles-themes.css", "utf8");
    expect(themesCss).toContain("input:focus");
    expect(themesCss).toContain("box-shadow: var(--control-shadow-focus)");
  });
});

describe("筛选条：单行紧凑，不预留多行空白", () => {
  it(".fw-filter-bar 不换行、横向滚动、无 max-height 多行预留", () => {
    const bar = ruleBlock(/\.fw-filter-bar\s*\{/);
    expect(bar).toBeTruthy();
    expect(bar).toContain("flex-wrap: nowrap");
    expect(bar).toContain("overflow-x: auto");
    expect(bar).not.toContain("max-height");
    // 仍固定在列表上方，不参与 .fw-body 纵向虚拟滚动。
    expect(bar).toContain("flex: 0 0 auto");
  });

  it("chip 不被压缩，横向滚动条不额外撑高", () => {
    const chip = ruleBlock(/\.fw-filter-chip\s*\{/);
    expect(chip).toContain("flex: 0 0 auto");
    expect(css).toMatch(/\.fw-filter-bar::-webkit-scrollbar\s*\{\s*display:\s*none/);
  });
});

describe("空窗格操作区与关闭按钮", () => {
  it(".fw-pane-tabbar-actions 提供 margin-left:auto 等正式样式", () => {
    const actions = ruleBlock(/\.fw-pane-tabbar-actions\s*\{/);
    expect(actions).toBeTruthy();
    expect(actions).toContain("margin-left: auto");
    expect(actions).toContain("display: flex");
    expect(actions).toContain("gap: 2px");
  });

  it("关闭按钮 hover 背景与 focus-visible 焦点环均具备，且焦点环内缩不被裁切", () => {
    const hover = ruleBlock(/\.fw-icon-btn:hover:not\(:disabled\)\s*\{/);
    expect(hover).toContain("background: var(--surface-hover)");

    const focus = ruleBlock(/\.fw-pane-tabbar-actions \.fw-icon-btn:focus-visible\s*\{/);
    expect(focus).toBeTruthy();
    expect(focus).toContain("outline: 2px solid var(--accent)");
    expect(focus).toContain("outline-offset: -2px");
  });

  it("默认态低调：图标按钮为透明底、次要色，不抢注意力", () => {
    const base = ruleBlock(/\.fw-icon-btn\s*\{/);
    expect(base).toContain("background: transparent");
    expect(base).toContain("color: var(--text-secondary)");
  });
});

describe("标签 Tooltip 不被窗格边界裁切", () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
  });

  /** 渲染一个打开状态的 Popover，返回浮层外壳（portal 后的真实节点）。 */
  function mountPopover(anchorParent: HTMLElement | null, portalTarget: HTMLElement | null = null) {
    const anchor = document.createElement("button");
    anchor.textContent = "anchor";
    (anchorParent ?? document.body).appendChild(anchor);
    const popover = (
      <Popover open onOpenChange={() => {}} anchorRef={{ current: anchor }}>
        tip
      </Popover>
    );
    render(
      portalTarget ? (
        <OverlayPortalContext.Provider value={portalTarget}>{popover}</OverlayPortalContext.Provider>
      ) : (
        popover
      ),
    );
    const host = document.querySelector<HTMLElement>(".ui-popover-host");
    expect(host).not.toBeNull();
    return host!;
  }

  it("TooltipLayer 走 layer=null：瞬时提示不参与 Escape 弹层栈", () => {
    expect(tooltipLayerSrc).toMatch(/layer=\{null\}/);
  });

  it("Popover 浮层仍是 fixed 定位（viewport 坐标，不随窗格滚动偏移）", async () => {
    const host = mountPopover(document.body);
    // floating-ui 在挂载后的测量里写入 strategy；jsdom 没有排版，只能等它写完。
    await waitFor(() => expect(host.style.position).toBe("fixed"));
  });

  it("portal 优先级：对话框遮罩 → 预览宿主目标 → body", () => {
    // 先确认 Popover 的落点确实由这个纯函数决定，避免函数变成没有调用方的死代码。
    // 这里只匹配标识符与调用点，不再把参数形态写死成正则（旧断言就是那样失配的）。
    expect(popoverSrc).toContain("resolveOverlayPortal");
    expect(popoverSrc).toMatch(/createPortal\(content,\s*resolveOverlayPortal\(/);

    // ① 锚点在 body：没有任何上层目标时挂到 body。
    expect(mountPopover(document.body).parentElement).toBe(document.body);
    cleanup();
    document.body.innerHTML = "";

    // ② 锚点在对话框遮罩内：必须挂进遮罩，否则 --z-menu(900) 会压在对话框之下。
    const mask = document.createElement("div");
    mask.className = "ui-dialog-mask";
    document.body.appendChild(mask);
    expect(mountPopover(mask).parentElement).toBe(mask);
    cleanup();
    document.body.innerHTML = "";

    // ③ 有合法的预览宿主目标（组件库预览的主题作用域节点）：挂进该节点。
    const previewHost = document.createElement("div");
    document.body.appendChild(previewHost);
    expect(mountPopover(document.body, previewHost).parentElement).toBe(previewHost);
    cleanup();
    document.body.innerHTML = "";

    // ④ 两者同时存在时遮罩优先：锚点所在对话框的层叠上下文不能被预览宿主截走。
    const bothMask = document.createElement("div");
    bothMask.className = "ui-dialog-mask";
    document.body.appendChild(bothMask);
    const bothTarget = document.createElement("div");
    document.body.appendChild(bothTarget);
    expect(mountPopover(bothMask, bothTarget).parentElement).toBe(bothMask);
  });

  it("定位做视口边缘收敛，气泡不会溢出窗口", () => {
    // 2026-12-16：定位纯函数与边缘内边距拆到 tooltipPosition（TooltipLayer 只做托管与渲染）。
    expect(tooltipLayerSrc).toContain("computeTooltipPosition");
    expect(tooltipPositionSrc).toContain("VIEWPORT_PADDING");
  });
});

describe("任务队列状态配色（语义 Token，2026-11-29 验收）", () => {
  it("结果色只落在类型名与状态图标上，且只用 --color-success/--color-error/--color-warning", () => {
    expect(css).toMatch(
      /\.fw-op-queue-item\.has-success \.fw-op-name,\s*\.fw-op-queue-item\.has-success > svg\s*\{[^}]*var\(--color-success\)/,
    );
    expect(css).toMatch(
      /\.fw-op-queue-item\.has-error \.fw-op-name,\s*\.fw-op-queue-item\.has-error > svg\s*\{[^}]*var\(--color-error\)/,
    );
    expect(css).toMatch(
      /\.fw-op-queue-item\.has-warning \.fw-op-name,\s*\.fw-op-queue-item\.has-warning > svg\s*\{[^}]*var\(--color-warning\)/,
    );
  });

  it("不再整行染红：队列项级 has-error 整行 color 规则已移除（其余区块的既有 --danger 用法不属本项范围）", () => {
    // 旧规则 `.fw-op-queue-item.has-error { color: var(--danger, #e5484d) }` 让
    // 「复制」等类型名整项变红；现在结果色只走上面的 name/svg 作用域规则。
    expect(css).not.toMatch(/\.fw-op-queue-item\.has-error\s*\{\s*color/);
    // 队列区块内不允许再出现未定义变量回退的写法。
    const queueStart = css.indexOf(".fw-op-queue {");
    const queueSection = css.slice(queueStart, css.indexOf("/* 布局编辑提示条"));
    expect(queueSection).not.toContain("var(--danger");
    expect(queueSection).not.toContain("#e5484d");
  });
});
