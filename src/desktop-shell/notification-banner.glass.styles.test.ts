//! 静态守卫：通知窗16 DIP安全边距内用短投影，保留液态玻璃材质。
//! 原生透明窗口与截图验收必须另行进行，不能用本测试替代。
import { describe, expect, it } from "vitest";
import { parseCssRules } from "../../scripts/entryCssScope.mjs";
import css from "./desktop-shell-banner.css?raw";
import entry from "./banner-main.tsx?raw";

const rules = parseCssRules(css);
const declarations = (selector: string) =>
  Object.fromEntries(rules.find((rule) => rule.selector === selector)?.declarations ?? []);

describe("NotificationBanner glass contract", () => {
  it("keeps the inset margin and short semantic shadow local to the banner", () => {
    expect(entry).toContain('import "../windowControlStyles"');
    expect(declarations(".ds-banner-root")).toMatchObject({
      padding: "var(--space-4)",
      "--ds-banner-shadow": "var(--elev-2), inset 0 1px 0 var(--ds-line)",
    });
    expect(declarations(".ds-banner-card")).toMatchObject({
      "box-shadow": "var(--ds-banner-shadow)",
    });
    expect(declarations(".ds-banner-card:focus-visible")).toMatchObject({
      "box-shadow": "var(--ds-banner-shadow)",
      "outline-color": "var(--ds-accent)",
    });
    expect(declarations(".ds-banner-card")["box-shadow"]).not.toContain("--ds-panel-shadow");
  });

  it("does not replace the glass material, blur, adjustable radius or etched rim", () => {
    expect(declarations(".ds-banner-card")).toMatchObject({
      background: "var(--ds-glass-streak), var(--ds-panel-bg)",
      "border-radius": "calc(var(--ds-glass-radius, 20px) - 2px)",
      "backdrop-filter": "blur(var(--ds-glass-blur, 38px)) saturate(190%) brightness(1.05)",
    });
    expect(declarations(".ds-banner-card::after")).toMatchObject({
      background: "var(--ds-panel-rim)",
      "pointer-events": "none",
    });
  });
});
