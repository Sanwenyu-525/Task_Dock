//! 预览主题作用域适配器。
//!
//! 生产主题规则以 `:root[data-theme=...]` 定义；预览不能改写根节点，否则同一页面
//! 无法并存明暗实例，也会污染用户主题。这里从已加载的真实 CSSOM 中读取规则，
//! 把 `:root` 限定到 `.cl-preview-theme-scope`，不手写第二套 Token。
//!
//! 只在浏览器文档环境执行；样式表读取失败时静默降级（预览仍可用应用当前 Token，
//! 但不会伪造主题值）。

import { useEffect, useState } from "react";

const SCOPE_CLASS = "cl-preview-theme-scope";
const STYLE_ID = "cl-preview-theme-scope-style";

let installed = false;

function scopeSelector(selector: string): string {
  return selector.replace(/:root/g, `.${SCOPE_CLASS}`);
}

function collectRules(rules: CSSRuleList, out: string[]) {
  for (const rule of Array.from(rules)) {
    const styleRule = rule as CSSStyleRule;
    if (typeof styleRule.selectorText === "string" && styleRule.selectorText.includes(":root")) {
      out.push(`${scopeSelector(styleRule.selectorText)}{${styleRule.style.cssText}}`);
      continue;
    }
    const layerRule = rule as CSSLayerBlockRule;
    if (layerRule.cssRules && typeof layerRule.name === "string") {
      const nested: string[] = [];
      collectRules(layerRule.cssRules, nested);
      if (nested.length) out.push(`@layer ${layerRule.name}{${nested.join("\n")}}`);
      continue;
    }
    const mediaRule = rule as CSSMediaRule;
    if (mediaRule.media && mediaRule.cssRules) {
      const nested: string[] = [];
      collectRules(mediaRule.cssRules, nested);
      if (nested.length) out.push(`@media ${mediaRule.media.mediaText}{${nested.join("\n")}}`);
      continue;
    }
    const supportsRule = rule as CSSSupportsRule;
    if (supportsRule.conditionText && supportsRule.cssRules) {
      const nested: string[] = [];
      collectRules(supportsRule.cssRules, nested);
      if (nested.length) out.push(`@supports ${supportsRule.conditionText}{${nested.join("\n")}}`);
    }
  }
}

/** 一次性安装真实主题规则的预览作用域副本。 */
export function installPreviewThemeScope(): void {
  if (installed || typeof document === "undefined") return;
  const rules: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      collectRules(sheet.cssRules, rules);
    } catch {
      // 跨域样式表不可读；跳过，不影响本地应用样式。
    }
  }
  if (!rules.length) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.dataset.previewThemeScope = "true";
  style.textContent = rules.join("\n");
  document.head.appendChild(style);
  installed = true;
}

/** 应用主题变化订阅；只读取根属性，不写入。 */
export function useAppTheme(): "light" | "dark" {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const read = () => setTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

export function appThemeAttributes(): Record<string, string> {
  if (typeof document === "undefined") return {};
  const dataset = document.documentElement.dataset;
  const attrs: Record<string, string> = {
    // 未显式写 preset 时，生产主题按 dream-gradient 浅色首帧初始化；预览必须复现同一契约。
    "data-preset": dataset.preset || "dream-gradient",
  };
  for (const key of ["material", "glass-render"] as const) {
    if (dataset[key]) attrs[`data-${key}`] = dataset[key] as string;
  }
  return attrs;
}

export { SCOPE_CLASS };
