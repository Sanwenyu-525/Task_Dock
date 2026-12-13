//! 通用代码行扫描（C/JS/TS/Rust/Go/Python/Java/Shell/PowerShell/SQL 共用一套规则）。

import type { HighlightCursor, SourceToken, TokenClass } from "./codeHighlightTypes";
import type { Grammar } from "./codeHighlightGrammar";
import {
  MULTI_OPERATORS,
  isDigit,
  isIdentPart,
  isIdentStart,
  nextNonSpace,
  prevNonSpace,
  pushToken,
  readNumber,
  readString,
} from "./codeHighlightScan";

// ── 通用代码扫描 ────────────────────────────────────────────────────────

export function scanCode(line: string, grammar: Grammar, cursor: HighlightCursor): SourceToken[] {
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
      const terminator = grammar.block?.[1] ?? "*/";
      const end = line.indexOf(terminator, i);
      flushPlain();
      if (end < 0) {
        pushToken(tokens, line.slice(i), "comment");
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + terminator.length), "comment");
      cursor.inBlockComment = false;
      i = end + terminator.length;
      continue;
    }

    const rest = line.slice(i);

    if (grammar.block && rest.startsWith(grammar.block[0])) {
      // 不跳过起始符：下一轮从这里开始找结束符，token 才能包含完整的起始符。
      flushPlain();
      cursor.inBlockComment = true;
      continue;
    }

    const lineComment = grammar.lineComment.find((marker) => rest.startsWith(marker));
    if (lineComment) {
      // SQL 的 `--` 与 PowerShell 的 `#` 都可能在字符串外出现；字符串分支在前，不会被吞。
      flushPlain();
      pushToken(tokens, rest, "comment");
      return tokens;
    }

    const ch = line[i];

    if (grammar.quotes.includes(ch)) {
      flushPlain();
      const end = readString(line, i, ch);
      pushToken(tokens, line.slice(i, end), "string");
      i = end;
      continue;
    }

    if (isDigit(line.charCodeAt(i)) || (ch === "." && isDigit(line.charCodeAt(i + 1)))) {
      flushPlain();
      const end = readNumber(line, i);
      pushToken(tokens, line.slice(i, end), "number");
      i = end;
      continue;
    }

    if (isIdentStart(line.charCodeAt(i))) {
      const start = i;
      i += 1;
      while (i < line.length && isIdentPart(line.charCodeAt(i))) i += 1;
      const word = line.slice(start, i);
      const lookup = grammar.caseInsensitive ? word.toLowerCase() : word;
      let cls: TokenClass | null = null;
      if (grammar.keywords.has(lookup)) cls = "keyword";
      else if (grammar.booleans.has(lookup)) cls = "boolean";
      else if (grammar.types.has(lookup)) cls = "type";
      else {
        const after = nextNonSpace(line, i);
        const before = prevNonSpace(line, start);
        // 大写开头 → 类型（含 `new Foo()` 构造调用）；小写紧跟 `(` → 函数调用。
        if (/^[A-Z][A-Za-z0-9_$]*$/.test(word) && word.length > 1) cls = "type";
        else if (line[after] === "(") cls = "function";
        else if (before === ".") cls = "property";
      }
      flushPlain();
      if (cls) pushToken(tokens, word, cls);
      else plain += word;
      continue;
    }

    const operator = MULTI_OPERATORS.find((candidate) => rest.startsWith(candidate));
    if (operator) {
      flushPlain();
      pushToken(tokens, operator, "operator");
      i += operator.length;
      continue;
    }

    plain += ch;
    i += 1;
  }

  flushPlain();
  return tokens;
}
