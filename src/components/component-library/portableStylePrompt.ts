import { BUILTIN_CATALOG } from "../../lib/componentLibrary/builtinCatalog.generated";
import type { DesignTokenMeta } from "../../lib/componentLibrary/manifestTypes";
import type { CatalogAsset, CatalogToken } from "./catalogModel";
import type { AssetPromptQuality } from "./promptRules";

type VariableCall = { start: number; end: number; name: string; fallback?: string };
let globalTokens: Map<string, DesignTokenMeta> | undefined;

function builtinToken(name: string): DesignTokenMeta | undefined {
  // 轻目录已由工作台加载；只建一次索引，不读取详情分片或扫描样式表。
  globalTokens ??= new Map(BUILTIN_CATALOG.tokens.filter(rootScoped)
    .map(token => [token.name, token]));
  return globalTokens.get(name);
}

/** 只分割顶层分隔符，保留函数、引号与嵌套 fallback 中的逗号/分号。 */
function splitValue(value: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0, quote = "";
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "\\") { index++; continue; }
    if (quote) { if (char === quote) quote = ""; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === "/" && value[index + 1] === "*") {
      const end = value.indexOf("*/", index + 2);
      if (end < 0) break;
      index = end + 1; continue;
    }
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (!depth && char === separator) { parts.push(value.slice(start, index)); start = index + 1; }
  }
  return [...parts, value.slice(start)];
}

function rootScoped(token: Pick<CatalogToken, "scope" | "selector">): boolean {
  // 全局 CSS 文件也可能在 .widget 上定义局部属性，scope 字段不足以证明它继承自根。
  const selector = token.selector?.split(/\s+→\s+/).pop();
  return token.scope === "global" && Boolean(selector) && splitValue(selector!, ",").every(part =>
    /^(?::root|html)(?:\[[^\]]*\]|:[\w-]+(?:\([^)]*\))?|\.[\w-]+|#[\w-]+)*$/.test(part.trim()));
}

function variableCalls(value: string): VariableCall[] {
  const calls: VariableCall[] = [];
  let quote = "";
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "\\") { index++; continue; }
    if (quote) { if (char === quote) quote = ""; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === "/" && value[index + 1] === "*") {
      const end = value.indexOf("*/", index + 2);
      if (end < 0) break;
      index = end + 1; continue;
    }
    if (value.slice(index, index + 4).toLowerCase() !== "var(" || /[\w-]/.test(value[index - 1] ?? "")) continue;
    let depth = 1, end = index + 4, innerQuote = "";
    for (; end < value.length && depth; end++) {
      const inner = value[end];
      if (inner === "\\") { end++; continue; }
      if (innerQuote) { if (inner === innerQuote) innerQuote = ""; continue; }
      if (inner === "/" && value[end + 1] === "*") {
        const commentEnd = value.indexOf("*/", end + 2);
        if (commentEnd < 0) break;
        end = commentEnd + 1; continue;
      }
      if (inner === '"' || inner === "'") innerQuote = inner;
      else if (inner === "(") depth++;
      else if (inner === ")") depth--;
    }
    if (depth) continue;
    const [name, ...fallback] = splitValue(value.slice(index + 4, end - 1), ",");
    if (/^--[^\s,()]+$/.test(name.trim())) calls.push({
      start: index, end, name: name.trim(), ...(fallback.length ? { fallback: fallback.join(",").trim() } : {}),
    });
    index = end - 1;
  }
  return calls;
}

function rule(selector: string, declarations: string, context: string[] = []): string {
  return context.reduceRight((body, condition) => `${condition} {\n${body}\n}`, `${selector} {\n  ${declarations}\n}`);
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function variablePrompt(asset: CatalogAsset, values: string[], root?: Element | null): string[] {
  const local = new Map<string, string>();
  for (const declaration of splitValue(asset.style?.declarations ?? "", ";")) {
    const match = declaration.replace(/\/\*[\s\S]*?\*\//g, "").match(/^\s*(--[^\s:]+)\s*:\s*([\s\S]+)$/);
    if (match) local.set(match[1], match[2].trim());
  }
  const definitions = new Map<string, { value: string; origin: string }>();
  const pending = [...values], visited = new Set<string>();
  const references = new Map<string, Set<string>>();
  const live = asset.sourceId === "builtin" && root ? root.ownerDocument.defaultView?.getComputedStyle(root) : undefined;
  while (pending.length) {
    for (const call of variableCalls(pending.pop()!)) {
      if (call.fallback !== undefined) {
        const fallbacks = references.get(call.name) ?? new Set<string>();
        fallbacks.add(call.fallback); references.set(call.name, fallbacks);
        pending.push(call.fallback);
      } else if (!references.has(call.name)) references.set(call.name, new Set());
      if (visited.has(call.name)) continue;
      visited.add(call.name);
      const selected = asset.token?.name === call.name ? asset.token : undefined;
      const registered = asset.sourceId === "builtin" ? builtinToken(call.name) : undefined;
      const isGlobal = selected ? rootScoped(selected) : Boolean(registered);
      const current = !local.has(call.name) && isGlobal ? live?.getPropertyValue(call.name).trim() : "";
      const value = local.get(call.name) ?? (selected ? selected.value : registered?.value);
      if (current || value) {
        definitions.set(call.name, { value: current || value!, origin: local.has(call.name) ? "本规则局部定义"
          : current ? "当前内置预览主题快照" : selected ? "条目登记定义" : "内置轻目录登记值（非所有主题生效值）" });
        pending.push(current || value!);
      }
    }
  }
  function resolve(value: string, path: Set<string>): string | null {
    let result = "", offset = 0;
    for (const call of variableCalls(value)) {
      const definition = definitions.get(call.name);
      // 自定义属性循环本身无效，循环内的 fallback 不能把这份定义变成有效值。
      if (definition && path.has(call.name)) return null;
      const replacement = definition && !path.has(call.name)
        ? resolve(definition.value, new Set([...path, call.name]))
        : call.fallback !== undefined ? resolve(call.fallback, path) : null;
      if (replacement === null) return null;
      result += value.slice(offset, call.start) + replacement;
      offset = call.end;
    }
    return result + value.slice(offset);
  }
  if (!references.size) return [];
  const lines = ["变量移植：下面的定义与回退随提示词一起交付。保留局部作用域；将全局依赖收进目标组件根，或映射到目标项目同语义 Token。"];
  const resolved: string[] = [];
  for (const [name, fallbacks] of references) {
    const definition = definitions.get(name);
    if (definition) {
      lines.push(`${name}: ${definition.value}；来源：${definition.origin}。`);
      const value = resolve(definition.value, new Set([name]));
      if (value !== null && !local.has(name) && asset.token?.name !== name) {
        resolved.push(`  ${name}: ${value};`);
      }
      else if (value !== null) lines.push(`${name} 的闭合值为 ${value}；${asset.token?.name === name
        ? "这是当前主题参考值，定义仍按原选择器及主题覆盖表放置，不在组件根重复声明，以免遮住主题切换。"
        : "定义仍放在原局部或条件选择器内，不提升到组件根。"}`);
      else lines.push(`${name} 的引用尚未闭合：按下述缺失变量映射后再输出最终定义，不能只复制未定义的 var()。`);
    } else {
      lines.push(`${name}：没有可证实的定义。${fallbacks.size ? "未定义时可保留完整回退 " + [...fallbacks].map(value => `var(${name}, ${value})`).join("、") + "。" : "没有内置回退。"}在目标组件根为它选择接受该属性值类型的目标主题 Token 或明确字面值，并把最终映射定义写入交付 CSS。`);
    }
  }
  if (resolved.length) lines.push("可直接使用的依赖值（当前主题快照仅用于当前主题；其他主题按覆盖表或目标主题重新映射）：\n```css\n.portable-component {\n" + resolved.join("\n") + "\n}\n```");
  lines.push("嵌套 var() 回退须整体保留，不能截在第一个逗号或右括号；循环引用、缺失值和未知主题覆盖必须改成目标主题的明确映射，不猜测原项目数值。");
  return lines;
}

function tokenRule(token: CatalogToken, selector: string, value: string): string {
  const conditions = selector.split(/\s+→\s+/);
  const target = conditions.pop() || ".portable-component";
  return rule(target, `${token.name}: ${value};`, conditions);
}

/** 提供给没有原项目源码的实现者；只依赖选中详情、轻目录与可选的内置主题快照。 */
export function portableStylePrompt(asset: CatalogAsset, root?: Element | null, quality: AssetPromptQuality = 2): string[] {
  const lines: string[] = [];
  if (asset.style) {
    const style = asset.style;
    const declarations = style.declarations?.trim();
    // 已登记样本的 declarations 历史上承载整组完整规则，不能再套一层选择器。
    const css = style.previewCapability === "display" && declarations?.includes("{") ? declarations
      : rule(style.selector, declarations || "/* 此条目未登记声明；按以下用途与目标主题补齐实现。 */", style.context);
    lines.push("可迁移 CSS 契约：\n```css\n" + css + "\n```",
    "选择器使用结构：" + (style.selectors?.length ? style.selectors : [style.selector]).join("；") + "。保留后代、直接子级、同元素类、属性与伪类关系；可统一改名，并把所有规则放在目标组件的隔离容器下。媒体/容器/支持条件须保留原嵌套顺序。",
    `用途：${asset.description || "按资产名称和选择器所表达的界面职责实现。"}`);
    if (style.states.length) lines.push((quality === 1 ? "已登记状态名称：" : "状态契约：") + style.states.join("、") + "。按对应伪类、属性或状态类触发，交付能切换这些状态的示例。");
    for (const [label, options] of [["变体", style.variants], ["尺寸", style.sizes]] as const) {
      if (options.length) lines.push(label + "：" + options.map(option => `${option.label} → ${option.className ? "." + option.className + "（加到主体元素）" : "基础样式"}`).join("；"));
    }
    if (style.states.length || style.variants.length || style.sizes.length) lines.push(quality === 1
      ? "只有名称登记的状态、变体或尺寸，不代表已核实原始样式。"
      : "上述状态、变体或尺寸只有名称登记时，用目标主题补齐对应规则并说明补足项，不将基础声明假称为全部状态的原始样式。");
    if (style.demo.element && /^[a-z][a-z0-9-]*$/.test(style.demo.element) && /^\.[\w-]+$/.test(style.selector)) {
      const element = style.demo.element;
      const attributes = `class="${style.selector.slice(1)}"`;
      const sample = element === "input" ? `<input ${attributes} placeholder="${escapeHtml(style.demo.text)}">`
        : /^(?:area|base|br|col|embed|hr|img|link|meta|param|source|track|wbr)$/.test(element) ? `<${element} ${attributes}>`
        : `<${element} ${attributes}>${escapeHtml(style.demo.text)}</${element}>`;
      lines.push(`最小结构示例（外层承载移植变量）：\n\`\`\`html\n<div class="portable-component">${sample}</div>\n\`\`\``);
    } else lines.push("结构示例要求：用上述完整选择器关系生成最小 HTML；伪元素用 CSS 实现，伪类/属性状态在演示中提供触发方式，不把复杂选择器直接塞进 class 属性。");
    if (!style.declarations?.trim()) lines.push("当前仅有样式元数据，无法声称还原未提供的像素值。直接依据已给用途、状态和选择器结构，采用目标项目主题补齐可运行 CSS 与最小 HTML，并列明补足的设计值；不依赖原项目文件或运行环境。");
    for (const animation of style.keyframes ?? []) lines.push(`动画依赖 ${animation.name}（保留原始外层条件）：\n\`\`\`css\n${animation.css}\n\`\`\``);
    const missingAnimations = style.unresolvedAnimations ?? [];
    const legacyAnimation = [...(declarations ?? "").matchAll(/(?:^|[;{}])\s*(?:-webkit-)?animation(?:-name)?\s*:\s*([^;{}]+)/gi)]
      .some(match => !/^none(?:\s*!important)?$/i.test(match[1].trim()));
    if (missingAnimations.length || (legacyAnimation && style.keyframes === undefined && style.unresolvedAnimations === undefined)) {
      lines.push("需要目标项目提供的动画：" + (missingAnimations.join("；") || "条目包含 animation 声明，但未登记可确认的 @keyframes")
        + "。在目标项目定义对应 @keyframes 或映射到已有等效动画，明确起止状态、时长和减少动态效果的行为；不要只复制私有动画名。");
    }
    lines.push(...variablePrompt(asset, [style.declarations ?? "", ...(style.keyframes ?? []).map(animation => animation.css)], root));
  }
  if (asset.token) {
    const token = asset.token;
    const selector = token.selector || ".portable-component";
    lines.push(`设计 Token：${token.name}；值 ${token.value}；类别 ${token.category}；${rootScoped(token) ? "全局根定义" : token.selector || token.scope === "module" ? "局部或条件选择器定义，迁移时保留实际作用域" : "作用域未登记，先限定在目标组件根"}。`,
      "已登记定义：\n```css\n" + tokenRule(token, selector, token.value) + "\n```",
      `使用方式：在接受该值类型的 CSS 属性中使用 var(${token.name})；先复制定义或明确映射为目标项目同语义 Token，不能仅复制变量名。`);
    for (const override of token.themeValues ?? []) lines.push("已登记主题覆盖：\n```css\n" + tokenRule(token, override.selector, override.value) + "\n```");
    lines.push("主题迁移：将上述主题/预设选择器映射到目标项目实际主题开关，保留条件与优先顺序。未列出的主题值未登记，按目标主题明确补齐，不能推断与基础值相同。");
    lines.push(...variablePrompt(asset, [`var(${token.name})`, ...(token.themeValues ?? []).map(override => override.value)], root));
  }
  return lines;
}
