//! Markdown 源码高亮：标题/列表/引用/围栏/行内强调与链接。

import type { HighlightCursor, SourceToken } from "./codeHighlightTypes";
import { pushToken } from "./codeHighlightScan";

// ── Markdown 源码 ───────────────────────────────────────────────────────

export function scanMarkdownInline(text: string, tokens: SourceToken[]): void {
  let i = 0;
  let plain = "";
  const flush = () => {
    if (plain) {
      pushToken(tokens, plain, null);
      plain = "";
    }
  };

  while (i < text.length) {
    const rest = text.slice(i);
    if (rest.startsWith("`")) {
      const end = text.indexOf("`", i + 1);
      if (end > i) {
        flush();
        pushToken(tokens, text.slice(i, end + 1), "string");
        i = end + 1;
        continue;
      }
    }
    const pair = rest.startsWith("**") ? "**" : rest.startsWith("__") ? "__" : rest.startsWith("~~") ? "~~" : null;
    if (pair) {
      const end = text.indexOf(pair, i + 2);
      if (end > i) {
        flush();
        pushToken(tokens, text.slice(i, end + 2), pair === "~~" ? "strike" : "emphasis");
        i = end + 2;
        continue;
      }
    }
    if (rest.startsWith("*") || rest.startsWith("_")) {
      const marker = rest[0];
      const end = text.indexOf(marker, i + 1);
      if (end > i + 1) {
        flush();
        pushToken(tokens, text.slice(i, end + 1), "emphasis");
        i = end + 1;
        continue;
      }
    }
    const link = /^!?\[[^\]]*\]\([^)\s]*\)/.exec(rest);
    if (link) {
      flush();
      pushToken(tokens, link[0], "link");
      i += link[0].length;
      continue;
    }
    plain += text[i];
    i += 1;
  }
  flush();
}

export function scanMarkdownSource(line: string, _cursor: HighlightCursor): SourceToken[] {
  const tokens: SourceToken[] = [];
  const fence = /^(\s*)(```+|~~~+)(.*)$/.exec(line);
  if (fence) {
    pushToken(tokens, fence[1] + fence[2], "markup");
    if (fence[3]) pushToken(tokens, fence[3], "string");
    return tokens;
  }
  const heading = /^(\s*)(#{1,6})(\s+)(.*)$/.exec(line);
  if (heading) {
    pushToken(tokens, heading[1] + heading[2], "markup");
    pushToken(tokens, heading[3], null);
    scanMarkdownInline(heading[4], tokens);
    return tokens;
  }
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
    pushToken(tokens, line, "markup");
    return tokens;
  }
  const list = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/.exec(line);
  if (list) {
    pushToken(tokens, list[1] + list[2], "markup");
    pushToken(tokens, list[3], null);
    scanMarkdownInline(list[4], tokens);
    return tokens;
  }
  const quote = /^(\s*>+\s?)(.*)$/.exec(line);
  if (quote) {
    pushToken(tokens, quote[1], "markup");
    scanMarkdownInline(quote[2], tokens);
    return tokens;
  }
  scanMarkdownInline(line, tokens);
  return tokens;
}
