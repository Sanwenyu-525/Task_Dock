//! CSS 静态规则与自定义属性发现；保留原始选择器和值，不推断运行时层叠结果。
import type { ExternalAssetMeta } from "./externalTypes";
import type { ScanFilePayload } from "./ipc";

export interface ParsedToken {
  tokenName: string;
  category: string;
  rawValue: string;
  themeName: string | null;
  selector: string;
  definitionKey: string;
  relativeFilePath: string;
  line: number | null;
  contentHash: string;
}

function tokenCategory(name: string, value: string): string {
  if (/radius|corner/.test(name)) return "radius";
  if (/shadow|elevation/.test(name)) return "shadow";
  if (/(font|type|text-size|text-weight|leading|line-height|tracking)/.test(name)) return "typography";
  if (/duration|ease|delay|transition/.test(name)) return "motion";
  if (/(space|gap|pad|inset|margin|indent)/.test(name)) return "spacing";
  if (/(color|surface|bg|background|text|border|accent|fill|stroke|danger|success|warning|info)/.test(name)
    || /^(#|rgb|hsl|color-mix)/.test(value)) return "color";
  return "other";
}

export function parseCssAssets(file: ScanFilePayload): { assets: ExternalAssetMeta[]; tokens: ParsedToken[]; errors: string[] } {
  const text = file.content.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  const assets: ExternalAssetMeta[] = [];
  const tokens: ParsedToken[] = [];
  const errors: string[] = [];
  const occurrences = new Map<string, number>();
  const lineAt = (offset: number) => text.slice(0, offset).split("\n").length;
  const uniqueKey = (key: string) => {
    const count = occurrences.get(key) ?? 0;
    occurrences.set(key, count + 1);
    return `${file.relativePath}#${key}#${count}`;
  };

  function walk(start: number, end: number, selector: string, conditions: string[], ruleOffset = start) {
    const declarations: Array<{ name: string; value: string; offset: number }> = [];
    let offset = start;
    let tokenStart = start;
    let quote = "";
    let parens = 0;
    const declaration = (until: number) => {
      const chunk = text.slice(tokenStart, until);
      const raw = chunk.trim();
      const match = raw.match(/^([\w-]+)\s*:\s*([\s\S]+)$/);
      if (match) declarations.push({ name: match[1], value: match[2].trim(), offset: tokenStart + Math.max(0, chunk.search(/\S/)) });
    };
    while (offset < end) {
      const char = text[offset];
      if (quote) {
        if (char === "\\") offset++;
        else if (char === quote) quote = "";
      } else if (char === '"' || char === "'") quote = char;
      else if (char === "(" || char === "[") parens++;
      else if (char === ")" || char === "]") parens--;
      else if (!parens && char === ";") {
        declaration(offset);
        tokenStart = offset + 1;
      } else if (!parens && char === "{") {
        const header = text.slice(tokenStart, offset).trim();
        const headerOffset = tokenStart + Math.max(0, text.slice(tokenStart, offset).search(/\S/));
        let close = offset + 1;
        let depth = 1;
        let innerQuote = "";
        for (; close < end && depth; close++) {
          const inner = text[close];
          if (innerQuote) {
            if (inner === "\\") close++;
            else if (inner === innerQuote) innerQuote = "";
          } else if (inner === '"' || inner === "'") innerQuote = inner;
          else if (inner === "{") depth++;
          else if (inner === "}") depth--;
        }
        if (depth) { errors.push(`${file.relativePath}:${lineAt(offset)}: CSS 规则缺少闭合括号`); break; }
        if (header.startsWith("@")) {
          walk(offset + 1, close - 1, selector, [...conditions, header], headerOffset);
        } else {
          const resolved = selector
            ? header.includes("&") ? header.replace(/&/g, selector) : `${selector} ${header}`
            : header;
          walk(offset + 1, close - 1, resolved, conditions, headerOffset);
        }
        offset = close - 1;
        tokenStart = close;
      }
      offset++;
    }
    declaration(end);
    if (!selector || declarations.length === 0) return;
    const context = conditions.join(" / ");
    for (const item of declarations.filter((item) => item.name.startsWith("--"))) {
      tokens.push({
        tokenName: item.name, category: tokenCategory(item.name, item.value), rawValue: item.value,
        themeName: selector === ":root" && !context ? null : [context, selector].filter(Boolean).join(" / "),
        selector, definitionKey: uniqueKey(`token:${context}:${selector}:${item.name}`),
        relativeFilePath: file.relativePath, line: lineAt(item.offset), contentHash: file.contentHash,
      });
    }
    if (!declarations.some((item) => !item.name.startsWith("--"))) return;
    const id = uniqueKey(`css:${context}:${selector}`);
    const states = [...new Set(selector.match(/:(hover|active|focus-visible|focus-within|focus|disabled|checked|selected)\b/g) ?? [])].map((state) => state.slice(1));
    const lineStart = lineAt(ruleOffset);
    const description = `CSS 规则 ${selector}${context ? `（${context}）` : ""}；静态定义，不代表最终层叠值。`;
    assets.push({
      id, sourceId: "", name: selector, exportName: "", exportKind: "unknown",
      relativeFilePath: file.relativePath, lineStart, lineEnd: lineAt(end),
      category: "unknown", categoryOrigin: "detected", description,
      props: [], propsTypeName: null, parseStatus: "complete", contentHash: file.contentHash,
      previewMode: "metadata_only", assetType: "style", moduleGroup: file.relativePath.split("/").slice(0, -1).join("/") || "root",
      layer: "primitive", visibility: "module", catalogScope: "design-system", reuseGroup: "style", catalogOrigin: "detected",
      aliases: [selector], exportNames: [], diagnostics: [], dependencyModules: [], usageLocations: [],
      style: { id, name: selector, description, selector, source: file.relativePath, states,
        declarations: declarations.map(item => `${item.name}: ${item.value};`).join("\n"), context: conditions, scope: "module",
        variants: [], sizes: [], demo: { element: "div", text: "" }, usage: "外部 CSS 规则仅作元数据展示；未推断 DOM、变体和尺寸。" },
    });
  }
  walk(0, text.length, "", []);
  return { assets, tokens, errors };
}
