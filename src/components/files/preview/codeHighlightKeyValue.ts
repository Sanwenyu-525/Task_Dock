//! 键值对格式的高亮：YAML / TOML / INI（键、值、注释分色）。

import type { HighlightCursor, SourceToken, TokenClass } from "./codeHighlightTypes";
import { pushToken } from "./codeHighlightScan";

// ── YAML / TOML / INI ───────────────────────────────────────────────────

const YAML_BOOL = new Set(["true", "false", "yes", "no", "on", "off", "null", "~"]);

export function scanKeyValue(line: string, language: "yaml" | "toml" | "ini", _cursor: HighlightCursor): SourceToken[] {
  const tokens: SourceToken[] = [];
  let i = 0;
  while (i < line.length && (line[i] === " " || line[i] === "\t")) i += 1;
  if (i >= line.length) return [{ text: line, cls: null }];
  if (i > 0) pushToken(tokens, line.slice(0, i), null);

  const rest = line.slice(i);
  const commentMarker = language === "ini" ? ";" : "#";
  if (rest.startsWith(commentMarker) || (language === "yaml" && rest.startsWith("#"))) {
    pushToken(tokens, rest, "comment");
    return tokens;
  }

  if (rest.startsWith("[") && (language === "toml" || language === "ini")) {
    const end = rest.indexOf("]");
    if (end > 0) {
      pushToken(tokens, rest.slice(0, end + 1), "tag");
      pushToken(tokens, rest.slice(end + 1), null);
      return tokens;
    }
  }

  const listMatch = /^-(\s|$)/.exec(rest);
  if (listMatch) {
    pushToken(tokens, "-", "markup");
    pushToken(tokens, rest.slice(1), null);
    return tokens;
  }

  // 键：第一个不在引号内的 `:`（YAML）或 `=`（TOML/INI）。
  const separator = language === "yaml" ? ":" : "=";
  let quote: string | null = null;
  let sepIndex = -1;
  for (let k = 0; k < rest.length; k += 1) {
    const ch = rest[k];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === separator) {
      sepIndex = k;
      break;
    }
    if (ch === commentMarker && (k === 0 || rest[k - 1] === " ")) break;
  }
  if (sepIndex <= 0) {
    pushToken(tokens, rest, null);
    return tokens;
  }

  pushToken(tokens, rest.slice(0, sepIndex).trimEnd(), "key");

  // 值部分再按字符串/数字/布尔细分：只做「整体识别」，不拆表达式。
  const valueStart = sepIndex + 1;
  const rawValue = rest.slice(valueStart);
  const trimmed = rawValue.trim();
  const leading = rawValue.length - rawValue.trimStart().length;
  // 分隔符 + 键值之间的空白：与键分开，保持「键 : 值」的原始间距。
  pushToken(tokens, rest.slice(sepIndex, valueStart) + rawValue.slice(0, leading), null);
  if (!trimmed) return tokens;

  const first = trimmed[0];
  let cls: TokenClass | null = null;
  if (first === '"' || first === "'") cls = "string";
  else if (YAML_BOOL.has(trimmed.toLowerCase())) cls = "boolean";
  else if (/^[-+]?\d/.test(trimmed)) cls = "number";

  // 值后的行内注释（YAML/TOML 的 ` #`、INI 的 ` ;`）：引号内的不算。
  let valueText = trimmed;
  let commentText = "";
  if (first !== '"' && first !== "'") {
    const marker = language === "ini" ? ";" : "#";
    for (let k = 0; k < trimmed.length; k += 1) {
      if (trimmed[k] === marker && (k === 0 || trimmed[k - 1] === " ")) {
        valueText = trimmed.slice(0, k).trimEnd();
        // 连同值后的空白一起交给注释 token，保证 token 拼回去仍是原文。
        commentText = trimmed.slice(valueText.length);
        break;
      }
    }
    if (valueText !== trimmed) {
      cls = /^[-+]?\d/.test(valueText) ? "number" : YAML_BOOL.has(valueText.toLowerCase()) ? "boolean" : null;
    }
  }

  if (valueText) {
    if (cls) pushToken(tokens, valueText, cls);
    else pushToken(tokens, valueText, null);
  }
  if (commentText) pushToken(tokens, commentText, "comment");
  return tokens;
}
