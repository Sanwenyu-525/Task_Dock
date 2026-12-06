//! 全 src CSS 规则与变量索引；只读源码，不把未知规则伪装成可视组件。
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const globalFile = (path) => /^src\/styles[^/]*\.css$|^src\/styles-ui\//.test(path);

export function cssModuleGroup(path) {
  const parts = path.split("/");
  if (globalFile(path)) return "ui";
  if (parts[1] === "components") return parts.length > 3 ? parts[2] : "components";
  if (parts[1] === "workbench" && parts[2] === "creative") return `creative/${parts[3]}`;
  return parts[1] ?? "other";
}

function categoryOf(declarations) {
  const groups = new Set();
  for (const { prop } of declarations) {
    if (/^(animation|transition)/.test(prop)) groups.add("motion");
    else if (/^(font|line-height|letter-spacing|text-)/.test(prop)) groups.add("typography");
    else if (/color|background|fill|stroke|opacity/.test(prop)) groups.add("color");
    else if (/^(display|position|width|height|min-|max-|margin|padding|gap|flex|grid|align|justify|inset|top|left|right|bottom|overflow)/.test(prop)) groups.add("layout");
    else groups.add("decoration");
  }
  return groups.size === 1 ? [...groups][0] : "mixed";
}

export function tokenCategory(name, value) {
  if (/radius|corner/.test(name)) return "radius";
  if (/shadow|elevation/.test(name)) return "shadow";
  if (/font|type|text-size|text-weight|leading|line-height|tracking/.test(name)) return "typography";
  if (/duration|ease|delay|transition/.test(name)) return "motion";
  if (/space|gap|pad|inset|margin|indent/.test(name)) return "spacing";
  if (/color|surface|bg|background|text|border|accent|fill|stroke|danger|success|warning|info/.test(name) || /^(#|rgb|hsl|color-mix|light-dark)/.test(value)) return "color";
  return "other";
}

function contextOf(node) {
  const context = [];
  for (let parent = node.parent; parent && parent.type !== "root"; parent = parent.parent) {
    context.unshift(parent.type === "atrule" ? `@${parent.name} ${parent.params}`.trim() : parent.selector);
  }
  return context;
}

const animationKeywords = new Set(["none", "initial", "inherit", "unset", "revert", "revert-layer", "infinite",
  "normal", "reverse", "alternate", "alternate-reverse", "forwards", "backwards", "both", "running", "paused",
  "ease", "linear", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end", "auto"]);

function animationReferences(declarations) {
  const names = new Set(), unresolved = new Set();
  for (const declaration of declarations) {
    if (!/^(?:-webkit-)?animation(?:-name)?$/.test(declaration.prop)) continue;
    for (const value of postcss.list.comma(declaration.value)) {
      const pieces = declaration.prop.endsWith("-name") ? [value] : postcss.list.space(value);
      const keywords = declaration.prop.endsWith("-name") ? new Set(["none", "initial", "inherit", "unset", "revert", "revert-layer"]) : animationKeywords;
      const candidates = pieces.filter(piece => !keywords.has(piece.toLowerCase())
        && !/^-?(?:\d*\.)?\d+(?:ms|s)?$/i.test(piece) && !piece.includes("("));
      if (candidates.length === 1 && /^(?:[-_a-zA-Z][\w-]*|"[^"\\]+"|'[^'\\]+')$/.test(candidates[0])) {
        names.add(candidates[0].replace(/^['"]|['"]$/g, ""));
      } else if (candidates.length || /var\s*\(/i.test(value)) unresolved.add(`动态或无法唯一解析：${value}`);
    }
  }
  return { names: [...names], unresolved: [...unresolved] };
}

/** 同名来源或条件不唯一时保留缺口，不根据文件距离猜测运行时最终 @keyframes。 */
export function attachAnimationDependencies(rules, keyframes, references) {
  const byName = new Map();
  for (const frame of keyframes) {
    const candidates = byName.get(frame.name) ?? [];
    candidates.push(frame); byName.set(frame.name, candidates);
  }
  const byRule = new Map(references.map(reference => [reference.id, reference]));
  return rules.map(rule => {
    const { keyframes: previousFrames, unresolvedAnimations: previousMissing, ...base } = rule;
    const reference = byRule.get(rule.id);
    if (!reference) return base;
    const found = [], unresolved = [...reference.unresolved];
    for (const name of reference.names) {
      const candidates = byName.get(name) ?? [];
      if (candidates.length === 1) found.push(candidates[0]);
      else unresolved.push(`${name}：${candidates.length ? "存在多个定义或条件，无法唯一确认" : "未登记 @keyframes"}`);
    }
    return { ...base, ...(found.length || !unresolved.length ? { keyframes: found } : {}),
      ...(unresolved.length ? { unresolvedAnimations: unresolved } : {}) };
  });
}

/** 按声明节点解析，保留主题/媒体查询上下文，不猜测 var() 的运行时值。 */
export function parseCssAssets(source, text) {
  const root = postcss.parse(text, { from: source });
  const rules = [];
  const tokens = [];
  const keyframes = [], animations = [];
  const scope = globalFile(source) ? "global" : "module";
  const moduleGroup = cssModuleGroup(source);
  const sourceHash = hash(text);
  const seen = new Map();
  root.walk((node) => {
    if (node.type !== "rule" && node.type !== "atrule") return;
    if (node.type === "atrule" && /^(?:-webkit-)?keyframes$/i.test(node.name)) {
      let css = node.toString();
      const context = contextOf(node);
      for (const condition of [...context].reverse()) css = `${condition} {\n${css}\n}`;
      keyframes.push({ name: node.params.replace(/^['"]|['"]$/g, ""), css, source, context });
    }
    const declarations = (node.nodes ?? []).filter((child) => child.type === "decl");
    if (!declarations.length) return;
    const context = contextOf(node);
    const selector = node.type === "rule" ? node.selector : `@${node.name} ${node.params}`.trim();
    const identity = `${context.join("|")}|${selector}`;
    const occurrence = seen.get(identity) ?? 0;
    seen.set(identity, occurrence + 1);
    const id = `taskdock:style:${source}#${hash(`${identity}|${occurrence}`).slice(0, 16)}`;
    const reference = animationReferences(declarations);
    if (declarations.some(declaration => /^(?:-webkit-)?animation(?:-name)?$/.test(declaration.prop))) animations.push({ id, ...reference });
    rules.push({
      id, name: selector, description: context.join(" → "), selector, selectors: node.selectors ?? [selector],
      source, scope, moduleGroup, category: categoryOf(declarations), context,
      lineStart: node.source.start.line, lineEnd: node.source.end?.line ?? node.source.start.line,
      sourceHash, declarations: declarations.map((decl) => `${decl.prop}: ${decl.value}${decl.important ? " !important" : ""};`).join("\n"),
      states: [], variants: [], sizes: [], demo: { element: "", text: "" },
      usage: "源码样式规则；未登记受控 DOM 场景，不自动执行或伪造视觉预览。",
      previewCapability: "metadata-only",
    });
    for (const decl of declarations.filter((decl) => decl.prop.startsWith("--"))) {
      const tokenSelector = [...context, selector].join(" → ");
      tokens.push({ name: decl.prop, value: decl.value, category: tokenCategory(decl.prop, decl.value),
        source, line: decl.source.start.line, selector: tokenSelector, scope, moduleGroup });
    }
  });
  return { rules: attachAnimationDependencies(rules, keyframes, animations), tokens, sourceHash, keyframes, animations };
}

export function discoverCssAssets(root = ROOT) {
  const files = [];
  const walk = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, item.name);
      if (item.name.startsWith(".") || /^(test|tests|__tests__|__mocks__|fixtures|mocks)$/.test(item.name)) continue;
      if (item.isDirectory()) {
        if (relative(root, path).replaceAll("\\", "/") === "src/components/component-library/preview") continue;
        walk(path);
      } else if (item.name.endsWith(".css")) files.push(path);
    }
  };
  walk(resolve(root, "src"));
  const results = files.map((file) => {
    const source = relative(root, file).replaceAll("\\", "/");
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    return { source, ...parseCssAssets(source, text) };
  });
  const tokenGroups = new Map();
  for (const token of results.flatMap((result) => result.tokens)) {
    // 全局 token 按名称归并主题值；局部变量按文件+选择器隔离，避免同名串值。
    const key = token.scope === "global" ? `global:${token.name}` : `${token.source}#${token.selector}#${token.name}`;
    const current = tokenGroups.get(key);
    const value = { selector: token.selector, value: token.value, source: token.source, line: token.line };
    if (current) {
      current.themeValues.push(value);
      if (token.source === "src/styles-tokens.css" && !/data-theme|data-preset|data-material/.test(token.selector)) {
        Object.assign(current, token);
      }
    } else tokenGroups.set(key, { ...token, id: `taskdock:token:${key}`, themes: [], themeValues: [value] });
  }
  const tokens = [...tokenGroups.values()].map((token) => ({ ...token,
    themes: [...new Set(token.themeValues.filter((value) => /data-theme|data-preset|data-material/.test(value.selector)).map((value) => value.selector))],
  })).sort((a, b) => a.id.localeCompare(b.id));
  const styleAssets = attachAnimationDependencies(results.flatMap(result => result.rules),
    results.flatMap(result => result.keyframes), results.flatMap(result => result.animations));
  return { styleAssets, tokens,
    inputHash: hash(results.map((result) => `${result.source}:${result.sourceHash}`).join("\n")), scannedFiles: results.length };
}

/** 已登记 DOM 样本仍可复制实际规则；上下文包装来自解析树，不复制另一套样式。 */
export function attachCuratedCss(curated, rules) {
  return curated.map((asset) => {
    const needle = asset.selector.split(":")[0];
    const matches = rules.filter((rule) => rule.source === asset.source && rule.selector.includes(needle));
    const keyframes = [...new Map(matches.flatMap(rule => rule.keyframes ?? [])
      .map(frame => [frame.source + "\n" + frame.css, frame])).values()];
    const unresolvedAnimations = [...new Set(matches.flatMap(rule => rule.unresolvedAnimations ?? []))];
    return { ...asset, sourceHash: matches[0]?.sourceHash,
      ...(matches.some(rule => rule.keyframes !== undefined) ? { keyframes } : {}), ...(unresolvedAnimations.length ? { unresolvedAnimations } : {}),
      declarations: matches.map((rule) => {
        let css = `${rule.selector} {\n${rule.declarations}\n}`;
        for (const context of [...rule.context].reverse()) css = `${context} {\n${css}\n}`;
        return css;
      }).join("\n\n"),
    };
  });
}
