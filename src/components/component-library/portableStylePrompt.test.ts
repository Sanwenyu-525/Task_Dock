// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StyleAssetMeta } from "../../lib/componentLibrary/manifestTypes";
import { styleToCatalog, tokenToCatalog, type CatalogToken } from "./catalogModel";
import { portableStylePrompt } from "./portableStylePrompt";

vi.mock("../../lib/componentLibrary/builtinCatalog.generated", () => ({
  BUILTIN_CATALOG: { tokens: [
    { name: "--accent", value: "#123456", scope: "global", selector: "@layer tokens → :root" },
    { name: "--accent-alias", value: "var(--accent)", scope: "global", selector: ":root" },
    { name: "--local-width", value: "999px", scope: "module" },
    { name: "--global-file-local", value: "777px", scope: "global", selector: "@layer base → .widget" },
  ] },
}));

function style(overrides: Partial<StyleAssetMeta> = {}) {
  return styleToCatalog({
    id: "style:example", name: "Example", description: "操作按钮", selector: ".example", source: "example.css",
    states: ["default", "hover", "disabled"], variants: [{ id: "primary", label: "主要", className: "primary" }],
    sizes: [{ id: "small", label: "小", className: "small" }], demo: { element: "button", text: "确认" },
    usage: "提交当前表单。", scope: "global", declarations: "color: var(--accent); padding: 8px;", ...overrides,
  });
}

function token(overrides: Partial<CatalogToken> = {}, sourceId = "builtin") {
  return tokenToCatalog({ name: "--example", value: "#123456", source: "theme.css", line: 1, category: "color",
    scope: "global", selector: ":root", ...overrides }, "token:example", sourceId);
}

afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });

describe("可移植样式契约", () => {
  it("携带完整规则、条件顺序、选择器结构和状态尺寸，不要求读取源码", () => {
    const prompt = portableStylePrompt(style({
      selector: ".panel > .example:hover", selectors: [".panel > .example:hover", ".panel > .example:focus-visible"],
      context: ["@layer components", "@media (max-width: 640px)"],
    })).join("\n");
    expect(prompt).toContain("@layer components {\n@media (max-width: 640px) {\n.panel > .example:hover {");
    expect(prompt).toContain("color: var(--accent); padding: 8px;");
    expect(prompt).toContain(".panel > .example:focus-visible");
    expect(prompt).toContain("hover、disabled");
    expect(prompt).toContain("主要 → .primary");
    expect(prompt).toContain("小 → .small");
    expect(prompt).toContain("--accent: #123456;");
    expect(prompt).not.toMatch(/读取源码|查看源码|真实宿主/);
  });

  it("简单类规则附可执行的结构示例并转义文本", () => {
    const prompt = portableStylePrompt(style({ demo: { element: "button", text: '<确认 & "保存">' } })).join("\n");
    expect(prompt).toContain('<div class="portable-component"><button class="example">&lt;确认 &amp; &quot;保存&quot;&gt;</button></div>');
  });

  it("输入框示例使用 placeholder，不生成 void 元素正文或结束标签", () => {
    const prompt = portableStylePrompt(style({ demo: { element: "input", text: '输入 "内容"' } })).join("\n");
    expect(prompt).toContain('<input class="example" placeholder="输入 &quot;内容&quot;">');
    expect(prompt).not.toContain("</input>");
  });

  it("内置全局变量可采用当前预览主题值，并明确只是一份主题快照", () => {
    const root = document.createElement("div");
    root.style.setProperty("--accent", "#fedcba");
    document.body.append(root);
    const prompt = portableStylePrompt(style(), root).join("\n");
    expect(prompt).toContain("--accent: #fedcba;");
    expect(prompt).toContain("当前内置预览主题快照");
    expect(prompt).toContain("其他主题按覆盖表或目标主题重新映射");
  });

  it("没有预览根时从轻目录闭合全局别名依赖", () => {
    const prompt = portableStylePrompt(style({ declarations: "background: var(--accent-alias);" })).join("\n");
    expect(prompt).toContain("--accent-alias: #123456;");
    expect(prompt).toContain("--accent: #123456;");
    expect(prompt).toContain("非所有主题生效值");
  });

  it("外部项目不读取本机主题，也不借用同名内置 Token", () => {
    const root = document.createElement("div");
    root.style.setProperty("--accent", "#fedcba");
    const getStyle = vi.spyOn(window, "getComputedStyle");
    const prompt = portableStylePrompt({ ...style(), sourceId: "external:app" }, root).join("\n");
    expect(getStyle).not.toHaveBeenCalled();
    expect(prompt).not.toContain("#fedcba");
    expect(prompt).not.toContain("#123456");
    expect(prompt).toContain("--accent：没有可证实的定义");
    expect(prompt).toContain("最终映射定义写入交付 CSS");
  });

  it("局部变量采用同条规则的定义，并拒绝从预览根猜测未知局部值", () => {
    const root = document.createElement("div");
    root.style.setProperty("--local-width", "888px");
    const prompt = portableStylePrompt(style({ scope: "module",
      declarations: "--accent: #abcdef; color: var(--accent); width: var(--local-width);",
    }), root).join("\n");
    expect(prompt).toContain("--accent: #abcdef;");
    expect(prompt).toContain("本规则局部定义");
    expect(prompt).toContain("不提升到组件根");
    expect(prompt).toContain("--local-width：没有可证实的定义");
    expect(prompt).not.toContain("888px");
    expect(prompt).not.toContain("999px");
  });

  it("外部嵌套 fallback 保持完整并列出每层未知依赖", () => {
    const prompt = portableStylePrompt({ ...style({
      declarations: "color: var(--missing, var(--secondary, rgb(10, 20, 30)));",
    }), sourceId: "external" }).join("\n");
    expect(prompt).toContain("var(--missing, var(--secondary, rgb(10, 20, 30)))");
    expect(prompt).toContain("var(--secondary, rgb(10, 20, 30))");
    expect(prompt).toContain("--secondary：没有可证实的定义");
  });

  it("全局文件内的局部 Token 不作为根主题依赖使用", () => {
    const root = document.createElement("div");
    root.style.setProperty("--global-file-local", "888px");
    const prompt = portableStylePrompt(style({ declarations: "width: var(--global-file-local);" }), root).join("\n");
    expect(prompt).toContain("--global-file-local：没有可证实的定义");
    expect(prompt).not.toContain("777px");
    expect(prompt).not.toContain("888px");
  });

  it("忽略字符串和注释里的 var()，保留含分号的字符串局部值", () => {
    const prompt = portableStylePrompt(style({
      declarations: 'content: "var(--not-a-variable)"; /* var(--comment) */ --label: "a;b"; content: var(--label);',
    })).join("\n");
    expect(prompt).toContain('--label: "a;b";');
    expect(prompt).not.toContain("--not-a-variable：");
    expect(prompt).not.toContain("--comment：");
  });

  it("metadata-only 缺少声明时给出目标实现步骤，不假造像素值", () => {
    const prompt = portableStylePrompt(style({
      declarations: undefined, previewCapability: "metadata-only", demo: { element: "", text: "" },
    })).join("\n");
    expect(prompt).toContain("当前仅有样式元数据");
    expect(prompt).toContain("最小 HTML");
    expect(prompt).toContain("采用目标项目主题补齐可运行 CSS");
    expect(prompt).not.toContain("#123456");
  });

  it("登记样本的完整规则不再套入重复选择器，动画步进与变量一起携带", () => {
    const rules = "@layer ui { .example { animation: pop 150ms ease; } .example:hover { opacity: .9; } }";
    const prompt = portableStylePrompt(style({ previewCapability: "display", declarations: rules,
      keyframes: [{ name: "pop", source: "example.css", context: ["@layer ui"],
        css: "@layer ui { @keyframes pop { from { color: var(--accent); opacity: 0; } to { opacity: 1; } } }" }],
    })).join("\n");
    expect(prompt).toContain("```css\n" + rules + "\n```");
    expect(prompt).not.toContain(".example {\n  @layer");
    expect(prompt).toContain("@keyframes pop");
    expect(prompt).toContain("from { color: var(--accent); opacity: 0; }");
    expect(prompt).toContain("--accent: #123456;");
    expect(prompt).not.toContain("需要目标项目提供的动画");
  });

  it("动态和外部缺失动画给出目标实现依赖，不猜测同名步进", () => {
    for (const asset of [style({ declarations: "animation: var(--animation);", unresolvedAnimations: ["动态：var(--animation)"] }),
      { ...style({ declarations: "animation: private-pop 120ms;" }), sourceId: "external" }]) {
      const prompt = portableStylePrompt(asset).join("\n");
      expect(prompt).toContain("需要目标项目提供的动画");
      expect(prompt).toContain("定义对应 @keyframes");
      expect(prompt).not.toContain("@keyframes private-pop {");
    }
  });

  it("animation none 无需补充关键帧，已扫描的空依赖也不反向猜测缺失", () => {
    for (const asset of [style({ declarations: "animation: none;" }),
      { ...style({ declarations: "animation-name: none !important;" }), sourceId: "external" },
      style({ declarations: "animation: inherit;", keyframes: [] })]) {
      expect(portableStylePrompt(asset).join("\n")).not.toContain("需要目标项目提供的动画");
    }
  });
});

describe("可移植设计 Token", () => {
  it("携带基础定义、条件主题覆盖和使用策略", () => {
    const prompt = portableStylePrompt(token({ themeValues: [{
      selector: '@layer tokens → :root[data-theme="dark"]', value: "#abcdef", source: "theme.css", line: 10,
    }] })).join("\n");
    expect(prompt).toContain(":root {\n  --example: #123456;");
    expect(prompt).toContain('@layer tokens {\n:root[data-theme="dark"] {\n  --example: #abcdef;');
    expect(prompt).toContain("使用 var(--example)");
    expect(prompt).toContain("目标项目实际主题开关");
  });

  it("闭合 Token 的别名与主题覆盖依赖", () => {
    const prompt = portableStylePrompt(token({ value: "var(--accent)", themeValues: [{
      selector: ':root[data-theme="dark"]', value: "var(--missing, rgb(1, 2, 3))", source: "theme.css", line: 2,
    }] })).join("\n");
    expect(prompt).toContain("--example 的闭合值为 #123456");
    expect(prompt).toContain("--accent: #123456;");
    expect(prompt).toContain("var(--missing, rgb(1, 2, 3))");
    expect(prompt).toContain("--missing：没有可证实的定义");
    expect(prompt).not.toMatch(/\.portable-component\s*\{[^}]*--example:/);
  });

  it("当前主题快照不在组件根重复定义选中 Token 以免遮住主题覆盖", () => {
    const root = document.createElement("div");
    root.style.setProperty("--example", "#fedcba");
    const prompt = portableStylePrompt(token({ themeValues: [{
      selector: ':root[data-theme="dark"]', value: "#abcdef", source: "theme.css", line: 2,
    }] }), root).join("\n");
    expect(prompt).toContain("--example 的闭合值为 #fedcba");
    expect(prompt).toContain(':root[data-theme="dark"] {\n  --example: #abcdef;');
    expect(prompt).toContain("不在组件根重复声明");
    expect(prompt).not.toMatch(/\.portable-component\s*\{[^}]*--example:/);
  });

  it("未知局部依赖及循环不无限递归或伪造已解析值", () => {
    const prompt = portableStylePrompt(token({ scope: "module", selector: ".widget", value: "var(--example)" })).join("\n");
    expect(prompt).toContain(".widget {\n  --example: var(--example);");
    expect(prompt).toContain("引用尚未闭合");
    expect(prompt).not.toContain("可直接使用的依赖值");
  });

  it("循环定义中的 fallback 不会被误当成有效自定义属性值", () => {
    const prompt = portableStylePrompt(token({ value: "var(--example, red)" })).join("\n");
    expect(prompt).toContain("引用尚未闭合");
    expect(prompt).not.toContain("--example: red;");
    expect(prompt).not.toContain("可直接使用的依赖值");
  });

  it("外部 Token 保留已登记值，不采样同名本机值或内部别名", () => {
    const root = document.createElement("div");
    root.style.setProperty("--example", "#fedcba");
    const prompt = portableStylePrompt(token({ value: "var(--accent)" }, "external"), root).join("\n");
    expect(prompt).toContain("--example: var(--accent);");
    expect(prompt).toContain("--accent：没有可证实的定义");
    expect(prompt).not.toContain("#fedcba");
    expect(prompt).not.toContain("#123456");
  });

  it("未登记作用域的 Token 不伪称全局，且有独立定义位置", () => {
    const prompt = portableStylePrompt(token({ scope: undefined, selector: undefined })).join("\n");
    expect(prompt).toContain("作用域未登记");
    expect(prompt).toContain(".portable-component {\n  --example: #123456;");
  });

  it("全局文件中的局部 Token 使用自身定义而非根上的同名值", () => {
    const root = document.createElement("div");
    root.style.setProperty("--example", "#fedcba");
    const prompt = portableStylePrompt(token({ selector: "@layer base → .widget" }), root).join("\n");
    expect(prompt).toContain("局部或条件选择器定义");
    expect(prompt).toContain("--example: #123456;");
    expect(prompt).toContain("不在组件根重复声明");
    expect(prompt).not.toContain("#fedcba");
  });
});
