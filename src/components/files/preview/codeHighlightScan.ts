//! 逐字符扫描原语：字符分类、字符串/数字读取、token 合并与多字符运算符表。
//!
//! 全部分支保持单遍扫描、不含逐字符正则，热点路径（每行一次）不额外分配。

import type { TokenClass, SourceToken } from "./codeHighlightTypes";

// ── 字符分类（避免逐字符正则，热点路径保持单遍扫描）─────────────────────

export function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

export function isIdentStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  );
}

export function isIdentPart(code: number): boolean {
  return isIdentStart(code) || isDigit(code);
}

export function pushToken(tokens: SourceToken[], text: string, cls: TokenClass | null): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.cls === cls) last.text += text;
  else tokens.push({ text, cls });
}

/** 多字符运算符：只收录「有语义辨识度」的，单字符 `=`/`+` 等留给正文色。 */
export const MULTI_OPERATORS = [
  "===",
  "!==",
  ">>>",
  "=>",
  "->",
  "::",
  "??",
  "&&",
  "||",
  "==",
  "!=",
  "<=",
  ">=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "|>",
  "?.",
  "...",
];

/** 字符串读取：支持反斜杠转义；不跨行（每行独立扫描）。 */
export function readString(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return line.length;
}

export function readNumber(line: string, start: number): number {
  let i = start;
  if (line[i] === "0" && (line[i + 1] === "x" || line[i + 1] === "X" || line[i + 1] === "b" || line[i + 1] === "B")) {
    i += 2;
    while (i < line.length && (isDigit(line.charCodeAt(i)) || /[a-fA-F_]/.test(line[i]))) i += 1;
    return i;
  }
  while (i < line.length && (isDigit(line.charCodeAt(i)) || line[i] === "_")) i += 1;
  if (line[i] === "." && isDigit(line.charCodeAt(i + 1))) {
    i += 1;
    while (i < line.length && (isDigit(line.charCodeAt(i)) || line[i] === "_")) i += 1;
  }
  if (line[i] === "e" || line[i] === "E") {
    const sign = line[i + 1] === "+" || line[i + 1] === "-" ? 1 : 0;
    if (isDigit(line.charCodeAt(i + 1 + sign))) {
      i += 1 + sign;
      while (i < line.length && isDigit(line.charCodeAt(i))) i += 1;
    }
  }
  return i;
}

export function prevNonSpace(line: string, index: number): string {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (line[i] !== " " && line[i] !== "\t") return line[i];
  }
  return "";
}

export function nextNonSpace(line: string, index: number): number {
  let i = index;
  while (i < line.length && (line[i] === " " || line[i] === "\t")) i += 1;
  return i;
}
