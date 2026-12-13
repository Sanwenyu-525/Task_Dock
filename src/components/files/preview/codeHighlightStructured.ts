//! 结构化格式的高亮：JSON/JSONC、CSS/SCSS、HTML/XML。
//!
//! 这三种格式的跨行状态（标签内、块注释、花括号深度）都由调用方持有的 cursor 承载。

import type { HighlightCursor, SourceToken } from "./codeHighlightTypes";
import {
  isDigit,
  isIdentPart,
  isIdentStart,
  nextNonSpace,
  pushToken,
  readNumber,
  readString,
} from "./codeHighlightScan";

// ── JSON / JSONC ────────────────────────────────────────────────────────

export function scanJson(line: string, cursor: HighlightCursor): SourceToken[] {
  const tokens: SourceToken[] = [];
  let i = 0;
  let plain = "";
  const flushPlain = () => {
    if (plain) {
      pushToken(tokens, plain, null);
      plain = "";
    }
  };

  while (i < line.length) {
    if (cursor.inBlockComment) {
      const end = line.indexOf("*/", i);
      flushPlain();
      if (end < 0) {
        pushToken(tokens, line.slice(i), "comment");
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + 2), "comment");
      cursor.inBlockComment = false;
      i = end + 2;
      continue;
    }
    const rest = line.slice(i);
    if (rest.startsWith("/*")) {
      flushPlain();
      cursor.inBlockComment = true;
      continue;
    }
    if (rest.startsWith("//")) {
      flushPlain();
      pushToken(tokens, rest, "comment");
      return tokens;
    }
    const ch = line[i];
    if (ch === '"') {
      flushPlain();
      const end = readString(line, i, '"');
      const text = line.slice(i, end);
      const after = nextNonSpace(line, end);
      pushToken(tokens, text, line[after] === ":" ? "key" : "string");
      i = end;
      continue;
    }
    if (isDigit(line.charCodeAt(i)) || ch === "-") {
      flushPlain();
      const end = readNumber(line, i + (ch === "-" ? 1 : 0));
      pushToken(tokens, line.slice(i, end), "number");
      i = end;
      continue;
    }
    if (isIdentStart(line.charCodeAt(i))) {
      const start = i;
      i += 1;
      while (i < line.length && isIdentPart(line.charCodeAt(i))) i += 1;
      const word = line.slice(start, i);
      flushPlain();
      if (word === "true" || word === "false" || word === "null") pushToken(tokens, word, "boolean");
      else plain += word;
      continue;
    }
    plain += ch;
    i += 1;
  }
  flushPlain();
  return tokens;
}

// ── CSS ─────────────────────────────────────────────────────────────────

export function scanCss(line: string, cursor: HighlightCursor): SourceToken[] {
  const tokens: SourceToken[] = [];
  let i = 0;
  let plain = "";
  const flushPlain = () => {
    if (plain) {
      pushToken(tokens, plain, null);
      plain = "";
    }
  };

  while (i < line.length) {
    if (cursor.inBlockComment) {
      const end = line.indexOf("*/", i);
      flushPlain();
      if (end < 0) {
        pushToken(tokens, line.slice(i), "comment");
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + 2), "comment");
      cursor.inBlockComment = false;
      i = end + 2;
      continue;
    }
    const rest = line.slice(i);
    if (rest.startsWith("/*")) {
      flushPlain();
      cursor.inBlockComment = true;
      continue;
    }
    const ch = line[i];

    if (ch === '"' || ch === "'") {
      flushPlain();
      const end = readString(line, i, ch);
      pushToken(tokens, line.slice(i, end), "string");
      i = end;
      continue;
    }

    if (ch === "#" && /[0-9a-fA-F]/.test(line[i + 1] ?? "")) {
      flushPlain();
      let end = i + 1;
      while (end < line.length && /[0-9a-fA-F]/.test(line[end])) end += 1;
      pushToken(tokens, line.slice(i, end), "number");
      i = end;
      continue;
    }

    if (isDigit(line.charCodeAt(i))) {
      flushPlain();
      let end = readNumber(line, i);
      while (end < line.length && /[a-zA-Z%]/.test(line[end])) end += 1;
      pushToken(tokens, line.slice(i, end), "number");
      i = end;
      continue;
    }

    if (ch === "@" && isIdentStart(line.charCodeAt(i + 1))) {
      flushPlain();
      let end = i + 1;
      while (end < line.length && isIdentPart(line.charCodeAt(end))) end += 1;
      pushToken(tokens, line.slice(i, end), "keyword");
      i = end;
      continue;
    }

    if (isIdentStart(line.charCodeAt(i))) {
      const start = i;
      i += 1;
      while (i < line.length && isIdentPart(line.charCodeAt(i))) i += 1;
      const word = line.slice(start, i);
      const after = nextNonSpace(line, i);
      flushPlain();
      if (line[after] === ":" && cursor.depth > 0) pushToken(tokens, word, "property");
      else if (line[after] === "{" || cursor.depth === 0) pushToken(tokens, word, "selector");
      else plain += word;
      continue;
    }

    if (ch === "{") {
      cursor.depth += 1;
      plain += ch;
      i += 1;
      continue;
    }
    if (ch === "}") {
      cursor.depth = Math.max(0, cursor.depth - 1);
      plain += ch;
      i += 1;
      continue;
    }

    plain += ch;
    i += 1;
  }
  flushPlain();
  return tokens;
}

// ── HTML / XML ──────────────────────────────────────────────────────────

export function scanHtml(line: string, cursor: HighlightCursor): SourceToken[] {
  const tokens: SourceToken[] = [];
  let i = 0;
  let plain = "";
  const flushPlain = () => {
    if (plain) {
      pushToken(tokens, plain, null);
      plain = "";
    }
  };

  while (i < line.length) {
    if (cursor.inBlockComment) {
      const end = line.indexOf("-->", i);
      flushPlain();
      if (end < 0) {
        pushToken(tokens, line.slice(i), "comment");
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + 3), "comment");
      cursor.inBlockComment = false;
      i = end + 3;
      continue;
    }

    const rest = line.slice(i);
    if (rest.startsWith("<!--")) {
      // 与代码块注释一致：起始符留给下一轮一起输出，避免丢字符。
      flushPlain();
      cursor.inBlockComment = true;
      continue;
    }

    const ch = line[i];

    if (cursor.inTag) {
      if (ch === ">") {
        cursor.inTag = false;
        plain += ch;
        i += 1;
        continue;
      }
      if (ch === "/" && line[i + 1] === ">") {
        cursor.inTag = false;
        plain += "/>";
        i += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        flushPlain();
        const end = readString(line, i, ch);
        pushToken(tokens, line.slice(i, end), "string");
        i = end;
        continue;
      }
      if (isIdentStart(line.charCodeAt(i))) {
        const start = i;
        i += 1;
        while (i < line.length && (isIdentPart(line.charCodeAt(i)) || line[i] === "-" || line[i] === ":")) {
          i += 1;
        }
        flushPlain();
        pushToken(tokens, line.slice(start, i), "attr");
        continue;
      }
      plain += ch;
      i += 1;
      continue;
    }

    if (ch === "<") {
      const next = line[i + 1];
      if (next === "!" || next === "?" || next === "/" || isIdentStart(line.charCodeAt(i + 1))) {
        flushPlain();
        let j = i + 1;
        if (next === "/" || next === "!" || next === "?") j += 1;
        const nameStart = j;
        while (j < line.length && (isIdentPart(line.charCodeAt(j)) || line[j] === "-" || line[j] === ":")) j += 1;
        const name = line.slice(nameStart, j);
        plain += line.slice(i, nameStart);
        flushPlain();
        if (name) pushToken(tokens, name, "tag");
        i = j;
        cursor.inTag = true;
        continue;
      }
    }

    plain += ch;
    i += 1;
  }

  flushPlain();
  return tokens;
}
