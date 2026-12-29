/**
 * @vitest-environment jsdom
 */
//! 推进组共享样式契约：归档黄条类名收敛到小说作用域（`.wb-novel-progress-banner`），
//! 确认弹窗 novel 变体的底栏次级规则排除 `.primary`，保证非 danger 确认按钮仍是主按钮。

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import NovelProgressArchiveBanner, { NOVEL_CONFIRM_VARIANT } from "./NovelProgressParity";
import parityCss from "./novelProgressParity.css?raw";

afterEach(cleanup);

describe("NovelProgressArchiveBanner", () => {
  it("使用小说作用域类名 wb-novel-progress-banner(-module)，不再暴露通用 ws-progress-banner", () => {
    const { container } = render(<NovelProgressArchiveBanner module="items" />);
    const banner = screen.getByTestId("items-archive-banner");
    expect(banner.className).toBe("wb-novel-progress-banner wb-novel-progress-banner-items");
    expect(container.querySelector(".ws-progress-banner")).toBeNull();
    expect(parityCss).not.toContain(".ws-progress-banner");
    expect(parityCss).toContain(".wb-novel-progress-banner {");
    expect(parityCss).toContain(".wb-novel-progress-banner-links {");
    expect(NOVEL_CONFIRM_VARIANT).toBe("novel");
  });
});

describe("ConfirmDialog novel 变体 CSS 契约（M-4）", () => {
  it("底栏统一白底/次级规则排除 .primary，主按钮保留共享主按钮样式，危险按钮规则不动", () => {
    // 通用次级规则与 hover 均限定 :not(.primary)。
    expect(parityCss).toContain(
      ".ui-dialog-mask.ui-confirm-novel .ui-dialog.ui-confirm-novel .ui-dialog-foot > button:not(.primary) {",
    );
    expect(parityCss).toContain(
      ".ui-dialog-mask.ui-confirm-novel .ui-dialog.ui-confirm-novel .ui-dialog-foot > button:not(.primary):hover:not(:disabled) {",
    );
    // 不存在不带 :not(.primary) 的通用 button 规则去覆盖主按钮表面。
    expect(parityCss).not.toMatch(
      /\.ui-dialog-foot > button\s*\{[^}]*background:\s*var\(--btn-secondary-face\)/,
    );

    // 主按钮：借用原型小尺寸，并显式补齐共享主按钮「悬浮胶囊」表面。
    // 真实页面未分层的 `button { background: none; color: inherit; border: 0 }` reset 会盖掉
    // `@layer components` 的 `.btn.primary` 表面，仅设尺寸会导致透明底/继承色（验收 B 实测），
    // 所以这里必须包含表面、文字、描边环、圆角、字重与 hover/active。
    const primary =
      parityCss.match(
        /\.ui-dialog-mask\.ui-confirm-novel \.ui-dialog\.ui-confirm-novel \.ui-dialog-foot > button\.primary\s*\{([^}]*)\}/,
      )?.[1] ?? "";
    expect(primary).toContain("min-height: var(--ws-cf-btn-h)");
    expect(primary).toContain("padding: 0 var(--ws-cf-btn-pad-x)");
    expect(primary).toContain("gap: var(--ws-cf-btn-gap)");
    expect(primary).toContain("font-size: var(--ws-cf-btn-fs)");
    expect(primary).toContain("background: var(--surface-raised)");
    expect(primary).toContain("color: var(--accent)");
    expect(primary).toContain("font-weight: var(--font-weight-semibold)");
    expect(primary).toContain("border-radius: var(--radius-pill)");
    expect(primary).toContain("border: 1px solid transparent");
    expect(primary).toContain("box-shadow: var(--ws-cf-primary-ring)");
    expect(primary).toContain("--ws-cf-primary-ring: 0 0 0 1px var(--border-subtle), var(--elev-1)");

    const primaryHover =
      parityCss.match(
        /\.ui-dialog-mask\.ui-confirm-novel \.ui-dialog\.ui-confirm-novel \.ui-dialog-foot > button\.primary:hover:not\(:disabled\)\s*\{([^}]*)\}/,
      )?.[1] ?? "";
    expect(primaryHover).toContain("background: var(--surface-raised)");
    expect(primaryHover).toContain("color: var(--accent)");
    expect(primaryHover).toContain("box-shadow: var(--ws-cf-primary-ring-hover)");
    expect(primaryHover).toContain("transform: var(--ws-cf-primary-lift)");
    expect(parityCss).toContain(
      "--ws-cf-primary-ring-hover: 0 0 0 1px var(--border-strong), var(--elev-3)",
    );
    // 主按钮不借用次级白底/危险红。
    expect(primary).not.toContain("--btn-secondary-face");
    expect(primary).not.toContain("--color-error");
    expect(primaryHover).not.toContain("--color-error");

    // 危险按钮外观规则保持原样（默认描边红、hover 实心红），且不命中 :not(.primary) 次级规则。
    expect(parityCss).toContain(
      ".ui-dialog-mask.ui-confirm-novel .ui-dialog.ui-confirm-novel .ui-dialog-foot > button.danger {",
    );
    expect(parityCss).toContain("background: var(--color-error);");
  });
});